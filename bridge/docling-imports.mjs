// Node-owned conversion receipts and archives. No public key/config endpoint.
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,renameSync,unlinkSync,openSync,closeSync,fsyncSync,chmodSync} from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {createDoclingClient,normalizeDoclingOptions,DOCLING_LIMITS} from './docling-client.mjs';
import {importDoclingDocument} from '../core/document-ingestion.js';

const hash=x=>createHash('sha256').update(x).digest('hex');
const fail=(code,message,details={})=>Object.assign(new Error(message),{code,...details});
const publicPending=p=>p?{...(p.undrainedJobId?{jobId:p.undrainedJobId}:{}),...(p.submissionUncertain?{submissionUncertain:true}:{}),mayStillBeRunning:true}:null;
function atomic(path,value){
  const temporary=path+'.'+randomUUID()+'.tmp';let fd;
  try{fd=openSync(temporary,'wx',0o600);writeFileSync(fd,JSON.stringify(value));fsyncSync(fd);closeSync(fd);fd=null;renameSync(temporary,path);const dir=openSync(dirname(path),'r');try{fsyncSync(dir);}finally{closeSync(dir);}}
  catch{if(fd!==null&&fd!==undefined)closeSync(fd);try{unlinkSync(temporary);}catch{}throw fail('DOCLING_STORAGE','Не удалось сохранить состояние импорта. Новая отправка не разрешена.');}
}
function privateJson(path,maxBytes=65536){const data=readFileSync(path);if(data.length>maxBytes)throw fail('DOCLING_PROFILE','Локальная конфигурация слишком велика.');return JSON.parse(data.toString('utf8'));}
function acquireLock(directory){
  const path=join(directory,'import-owner.lock'),identity={pid:process.pid,nonce:randomUUID()};
  for(let attempt=0;attempt<2;attempt++)try{writeFileSync(path,JSON.stringify(identity),{flag:'wx',mode:0o600});return ()=>{try{const found=privateJson(path);if(found.nonce===identity.nonce)unlinkSync(path);}catch{}};}catch(cause){
    if(cause.code!=='EEXIST')throw fail('DOCLING_STORAGE','Не удалось защитить профиль импорта.');
    let owner;try{owner=privateJson(path);}catch{throw fail('DOCLING_PROFILE_LOCKED','Блокировка профиля повреждена; автоматический сброс запрещён.');}
    if(!Number.isSafeInteger(owner.pid)||owner.pid<1)throw fail('DOCLING_PROFILE_LOCKED','Некорректная блокировка профиля.');
    try{process.kill(owner.pid,0);throw fail('DOCLING_PROFILE_LOCKED','Этот профиль импорта уже использует другой помощник.');}catch(error){if(error.code!=='ESRCH')throw error;}
    unlinkSync(path);
  }
  throw fail('DOCLING_PROFILE_LOCKED','Профиль импорта занят.');
}
export function createDoclingImports({profileDirectory,clientOptions={},importDocument=importDoclingDocument}={}){
  if(typeof profileDirectory!=='string'||!profileDirectory)throw fail('DOCLING_PROFILE','Явно укажите профиль Docling.');
  const directory=resolve(profileDirectory);let connection,key;
  try{connection=privateJson(join(directory,'connection.json'));if(connection.protocol!=='contract-docling-service/1'||typeof connection.keyFile!=='string'||resolve(connection.keyFile)!==join(directory,'api-key'))throw Error();key=readFileSync(connection.keyFile,'utf8').trim();if(!/^[a-f0-9]{64}$/.test(key))throw Error();}
  catch{throw fail('DOCLING_PROFILE','Не удалось прочитать закрытое подключение Docling. Сначала запустите локальный конвертер для этого профиля.');}
  mkdirSync(join(directory,'imports'),{recursive:true,mode:0o700});chmodSync(join(directory,'imports'),0o700);
  const release=acquireLock(directory),receiptPath=join(directory,'import-pending.json'),binding=hash(connection.endpoint+'\n'+key);
  let record=null,active=false,closing=false,activeController=null,activeDone=null;
  try{record=privateJson(receiptPath);if(!record||record.protocol!=='contract-docling-pending/1'||record.binding!==binding||!Object.hasOwn(record,'pending')||Object.keys(record).some(k=>!['protocol','binding','pending','updatedAt'].includes(k))||typeof record.updatedAt!=='string'||!Number.isFinite(Date.parse(record.updatedAt)))throw Error();}catch(error){if(error.code!=='ENOENT'){release();throw fail('DOCLING_PENDING_INVALID','Сохранённое состояние импорта нельзя проверить. Новая отправка запрещена.');}}
  let client;try{client=createDoclingClient({...clientOptions,baseUrl:connection.endpoint,apiKey:key,initialPending:record?.pending??null});}catch(error){release();throw error;}
  const persist=pending=>{const next={protocol:'contract-docling-pending/1',binding,pending,updatedAt:new Date().toISOString()};atomic(receiptPath,next);record=next;};
  const capabilities=()=>({configured:true,serviceReachability:'not_checked',pending:publicPending(record?.pending),limits:{inputBytes:DOCLING_LIMITS.inputBytes},...(connection.versions?{versions:Object.fromEntries(['serve','docling','core'].filter(k=>typeof connection.versions[k]==='string'&&/^[0-9]+(?:\.[0-9]+){1,3}$/.test(connection.versions[k])).map(k=>[k,connection.versions[k]]))}:{})});
  const notify=(fn,event)=>{try{fn?.(event);}catch{}};
  async function convert({bytes,filename,options={},signal,onProgress}={}){
    if(closing||active)throw fail('DOCLING_BUSY','Импорт уже выполняется или помощник завершает работу.');
    if(record?.pending)throw fail('DOCLING_PENDING_JOB','Ранее отправленное задание ещё не подтверждено завершённым.',{pending:publicPending(record.pending)});
    if(!(bytes instanceof Uint8Array)||bytes.length<1||bytes.length>DOCLING_LIMITS.inputBytes||typeof filename!=='string'||filename.length>180||/[\\/\x00-\x1f\x7f]/.test(filename)||! /\.(pdf|png|jpe?g|tiff?)$/i.test(filename))throw fail('DOCLING_INPUT','Для этого импорта нужен PDF или изображение до 12 МиБ без пути в имени. DOCX откройте обычным импортом.');
    const input=Uint8Array.from(bytes),source={name:filename,bytes:input.length,sha256:hash(input)},normalized=normalizeDoclingOptions(options);
    if(signal?.aborted)throw fail('DOCLING_CANCELLED','Импорт отменён до отправки файла.');
    persist({submissionUncertain:true,source,mayStillBeRunning:true});active=true;activeController=new AbortController();let resolveDone;activeDone=new Promise(r=>resolveDone=r);let storageFailed=false;
    const abort=()=>activeController?.abort();signal?.addEventListener('abort',abort,{once:true});
    try{
      const converted=await client.convertFile({bytes:input,filename,options,signal:activeController.signal,onProgress:update=>{
        if(update.jobId&&record?.pending?.undrainedJobId!==update.jobId)try{persist({undrainedJobId:update.jobId,source,mayStillBeRunning:true});}catch{storageFailed=true;activeController.abort();}
        notify(onProgress,update);
      }});
      if(storageFailed)throw fail('DOCLING_STORAGE','Состояние импорта не сохранено; результат не применяется.');
      const archiveId=randomUUID(),archive=join(directory,'imports',archiveId);mkdirSync(archive,{mode:0o700});
      const writeExact=(name,data)=>{const fd=openSync(join(archive,name),'wx',0o600);try{writeFileSync(fd,data);fsyncSync(fd);}finally{closeSync(fd);}};
      try{writeExact('source.bin',input);writeExact('result.json',Buffer.from(converted.rawResultText,'utf8'));}catch{throw fail('DOCLING_STORAGE','Не удалось сохранить исходный файл и ответ извлекателя. Импорт не применён.');}
      const receipt={protocol:'contract-docling-receipt/1',archiveId,source:converted.source,engine:converted.engine,job:converted.job,rawResultSha256:converted.rawResultSha256,options:normalized,createdAt:new Date().toISOString()};atomic(join(archive,'receipt.json'),receipt);
      let document;try{document=await importDocument(converted.rawResultText,{sourceFileHash:source.sha256,filename,extractorVersion:'docling/'+converted.engine.versions.docling+';docling-core/'+converted.engine.versions['docling-core'],options:normalized});}
      catch(cause){const detail=typeof cause.code==='string'&&/^DOCLING_[A-Z_]+$/.test(cause.code)&&typeof cause.message==='string'?cause.message.slice(0,800):'Неподдержанный результат.';throw fail(cause.code||'DOCLING_ADAPTER','Результат извлекателя не прошёл проверку импорта: '+detail+' Исходник и raw JSON сохранены в локальном профиле.',{receipt});}
      if(activeController.signal.aborted)throw fail('DOCLING_CANCELLED','Импорт отменён; полученный документ не применяется.',{drained:true});
      persist(null);return {document,receipt};
    }catch(cause){
      try{persist(client.pending());}catch{storageFailed=true;}
      if(storageFailed)throw fail('DOCLING_STORAGE','Не удалось сохранить конечное состояние импорта; повторная отправка заблокирована.',{pending:publicPending(record?.pending)});
      if(record?.pending)cause.pending=publicPending(record.pending);throw cause;
    }finally{signal?.removeEventListener('abort',abort);active=false;activeController=null;resolveDone();activeDone=null;}
  }
  async function drain({onProgress}={}){
    if(closing||active)throw fail('DOCLING_BUSY','Локальный импорт занят.');active=true;let resolveDone;activeDone=new Promise(r=>resolveDone=r);
    try{const result=await client.drainPending({onProgress});persist(null);return result;}catch(cause){try{persist(client.pending()||record?.pending);}catch{throw fail('DOCLING_STORAGE','Не удалось сохранить состояние ожидания.');}if(record?.pending)cause.pending=publicPending(record.pending);throw cause;}
    finally{active=false;resolveDone();activeDone=null;}
  }
  async function close(){closing=true;activeController?.abort();if(activeDone)await activeDone;release();}
  return {convert,drain,capabilities,pending:()=>publicPending(record?.pending),close};
}
