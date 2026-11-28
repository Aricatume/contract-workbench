const DB_NAME='contract-workbench-browser-v1';
// Version 2 prevents a pre-CAS bundle (which opens version 1) from writing over
// a revisioned workspace. Payload version 1 remains backward compatible.
const DB_VERSION=2;
const EMPTY=()=>({version:1,documents:[],jobs:[],packets:[]});
export function withoutCredentials(value) {
  if (Array.isArray(value)) return value.map(withoutCredentials);
  if (value && typeof value==='object') return Object.fromEntries(Object.entries(value).filter(([key])=>!['apikey','api_key','authorization','access_token','token','secret'].includes(key.toLowerCase())).map(([key,item])=>[key,withoutCredentials(item)]));
  return value;
}
const conflict = () => Object.assign(new Error('Проект изменён в другой вкладке. Эта запись отменена, сохранённые данные не заменены. Скачайте несохранённые результаты или JSON проекта, затем перезагрузите страницу и проверьте актуальную версию.'), {status:409,code:'WORKSPACE_REVISION_CONFLICT'});
function recordRevision(record) {
  const revision=record&&typeof record==='object'&&Object.hasOwn(record,'storageRevision')?record.storageRevision:0;
  if(!Number.isSafeInteger(revision)||revision<0)throw new Error('Повреждена версия хранилища. Сохранённые данные оставлены без изменений.');
  return revision;
}
const storageFailure = () => Object.assign(new Error('Изменения не сохранены в браузере. Проверьте свободное место и разрешение хранилища; скачайте результат.'), {status:507});

/** The revision comparison and put share ONE readwrite transaction. Separate
 * read/put transactions would allow two tabs to overwrite the same revision. */
export function createIndexedDbWorkspaceAdapter({indexedDB:factory=globalThis.indexedDB,dbName=DB_NAME}={}) {
  function openDatabase() {
    return new Promise((resolve,reject)=>{
      const req=factory.open(dbName,DB_VERSION);let rejected=false;
      req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('workspace'))req.result.createObjectStore('workspace');};
      req.onsuccess=()=>{if(rejected)req.result.close();else resolve(req.result);};
      req.onerror=()=>reject(new Error('Браузер не разрешил открыть локальное хранилище.'));
      req.onblocked=()=>{rejected=true;reject(new Error('Закройте другие вкладки приложения для обновления хранилища.'));};
    });
  }
  async function read() {
    const db=await openDatabase();
    try{return await new Promise((resolve,reject)=>{
      const tx=db.transaction('workspace','readonly'),request=tx.objectStore('workspace').get('current');let value;
      request.onsuccess=()=>{value=request.result;};tx.oncomplete=()=>resolve(value);tx.onabort=tx.onerror=()=>reject(storageFailure());
    });}finally{db.close();}
  }
  async function replace(value,expectedRevision) {
    const db=await openDatabase();
    try{return await new Promise((resolve,reject)=>{
      const tx=db.transaction('workspace','readwrite'),store=tx.objectStore('workspace'),request=store.get('current');let nextRevision,failure;
      request.onsuccess=()=>{
        try{
          const current=recordRevision(request.result);
          if(expectedRevision!==undefined&&current!==expectedRevision)throw conflict();
          if(current===Number.MAX_SAFE_INTEGER)throw new Error('Достигнут предел версии хранилища. Данные оставлены без изменений.');
          nextRevision=current+1;store.put({...value,storageRevision:nextRevision},'current');
        }catch(error){failure=error;tx.abort();}
      };
      tx.oncomplete=()=>resolve(nextRevision);
      tx.onabort=tx.onerror=()=>reject(failure||storageFailure());
    });}finally{db.close();}
  }
  return {read,write:(value,expectedRevision)=>{
    if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0)return Promise.reject(new Error('Для записи нужна прочитанная версия хранилища.'));
    return replace(value,expectedRevision);
  },clear:expectedRevision=>replace(EMPTY(),expectedRevision)};
}
const blockedWrite = () => Object.assign(new Error('Запись заблокирована: сохранённый проект ещё не прочитан или чтение завершилось ошибкой. Перезагрузите страницу для повторного чтения либо явно очистите рабочее место. Прежние данные не заменены.'), {code:'WORKSPACE_WRITE_BLOCKED'});

/** Gate writes until this instance has loaded the prior state, or explicitly cleared it.
 * The injected adapter is also used for controlled failure/interleaving tests.
 */
export function createWorkspaceStore(adapter=createIndexedDbWorkspaceAdapter()) {
  // Injected adapters implement the same atomic write(value, expectedRevision)
  // and clear(expectedRevision), returning the committed revision number.
  const {read,write,clear}=adapter;
  let writeAllowed=false, generation=0, queue=Promise.resolve(), retainedPackets=[], revision, lastConflict=null;
  const writeBlock=()=>lastConflict||blockedWrite();
  const noteFailure=error=>{if(error?.status===409){writeAllowed=false;lastConflict=error;}throw error;};
  const acceptRevision=next=>{
    if(!Number.isSafeInteger(next)||next<1||(revision!==undefined&&next!==revision+1)){
      writeAllowed=false;throw new Error('Хранилище не подтвердило версию записи. Скачайте несохранённые данные и перезагрузите страницу.');
    }
    revision=next;
  };
  const serial=operation=>{
    const pending=queue.then(operation);
    queue=pending.catch(()=>{});
    return pending;
  };
  async function loadWorkspace() {
    writeAllowed=false;
    const attempt=++generation;
    return serial(async()=>{
      try {
        const stored=await read();
        // Only an absent IndexedDB key is an empty workspace. Falsy stored values
        // such as null/false/0 are corrupt records, not permission to overwrite them.
        const data=stored===undefined?EMPTY():structuredClone(stored);
        if (!data||typeof data!=='object'||Array.isArray(data)||data.version!==1||!Array.isArray(data.documents)||!Array.isArray(data.jobs)||(data.packets!==undefined&&!Array.isArray(data.packets))) throw new Error('Формат сохранённого проекта не распознан. Данные оставлены без изменений.');
        const loadedRevision=recordRevision(stored);
        data.packets ??= [];
        for (const job of data.jobs) {
          if (!job||typeof job!=='object'||Array.isArray(job)) throw new Error('Формат сохранённой обработки не распознан. Данные оставлены без изменений.');
          if (['queued','running','stopping'].includes(job.status)) { job.status='interrupted';job.error='Вкладка закрылась до завершения. Сохранённые фрагменты доступны; продолжение требует нового запуска.'; }
        }
        if (attempt!==generation) throw Object.assign(new Error('Результат чтения заменён более новой загрузкой или очисткой. Данные не записаны.'), {code:'WORKSPACE_LOAD_SUPERSEDED'});
        writeAllowed=true;lastConflict=null;revision=loadedRevision;
        retainedPackets=structuredClone(data.packets);
        return data;
      } catch (error) {
        if (attempt===generation) writeAllowed=false;
        throw error;
      }
    });
  }
  async function saveWorkspace({documents,jobs,packets}) {
    // Check at submission, not just when the queued write reaches IndexedDB.
    if (!writeAllowed) throw writeBlock();
    if (!Array.isArray(documents)||!Array.isArray(jobs)||(packets!==undefined&&!Array.isArray(packets))) throw new Error('Некорректное состояние проекта.');
    const attempt=generation;
    const value=withoutCredentials({version:1,documents,jobs,...(packets===undefined?{}:{packets})});
    return serial(async()=>{
      if (!writeAllowed||attempt!==generation) throw writeBlock();
      const saved={...value,packets:value.packets??structuredClone(retainedPackets)};
      try { acceptRevision(await write(saved,revision)); } catch(error) { noteFailure(error); }
      retainedPackets=structuredClone(saved.packets);
    });
  }
  async function clearWorkspace() {
    writeAllowed=false;
    const attempt=++generation;
    return serial(async()=>{
      try { acceptRevision(await clear(revision)); } catch(error) { noteFailure(error); }
      retainedPackets=[];lastConflict=null;
      // A later load/clear owns its own authorization; this successful clear must
      // not accidentally authorize writes while the later operation is pending.
      if (attempt===generation) writeAllowed=true;
    });
  }
  return {loadWorkspace,saveWorkspace,clearWorkspace};
}

const workspaceStore=createWorkspaceStore();
export const loadWorkspace=()=>workspaceStore.loadWorkspace();
export const saveWorkspace=value=>workspaceStore.saveWorkspace(value);
export const clearWorkspace=()=>workspaceStore.clearWorkspace();
