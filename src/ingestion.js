import {validateDoclingDocument} from '../core/document-ingestion.js';

export const DEFAULT_INGESTION_URL='http://127.0.0.1:4381';
const MAX_FILE_BYTES=12*1024*1024,MAX_REPLY_BYTES=48*1024*1024;
const copy=value=>structuredClone(value);
const error=(message,code='INGESTION_ERROR')=>Object.assign(new Error(message),{code});
const localName=name=>String(name).replaceAll('\\','/').split('/').at(-1);
const abort=signal=>signal?.throwIfAborted();
export function validateIngestionConnection({baseUrl=DEFAULT_INGESTION_URL,token=''}={}){
 let url;try{url=new URL(baseUrl);}catch{throw error('Укажите адрес локального помощника.');}
 if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost'].includes(url.hostname)||url.username||url.password||url.hash||url.search||url.pathname!=='/')throw error('Разрешён только localhost или 127.0.0.1 без пути и параметров.');
 if(typeof token!=='string'||!/^[a-f0-9]{64}$/i.test(token.trim()))throw error('Нужен токен подключения из 64 шестнадцатеричных символов.');
 return {baseUrl:url.origin,token:token.trim()};
}
export function ingestionRoute(file,mode='builtin'){
 const ext=String(file?.name||'').match(/\.[^.]+$/)?.[0].toLowerCase();
 if(['.docx','.txt','.md'].includes(ext))return 'builtin';
 if(ext==='.pdf')return mode==='docling'?'docling':'builtin';
 if(['.png','.jpg','.jpeg','.tif','.tiff'].includes(ext)){
  if(mode==='docling')return 'docling';
  throw error('Для изображения выберите локальный Docling и подключите помощника.');
 }
 throw error('Поддерживаются DOCX, TXT, MD, PDF; изображения PNG/JPEG/TIFF — через локальный Docling. Старый DOC сначала сохраните как DOCX.');
}
export async function sourceFileSha256(file){
 if(!file||typeof file.arrayBuffer!=='function'||!Number.isFinite(file.size)||file.size<=0||file.size>MAX_FILE_BYTES)throw error('Нужен непустой файл не больше 12 МБ.');
 const bytes=await file.arrayBuffer();if(bytes.byteLength!==file.size||bytes.byteLength>MAX_FILE_BYTES)throw error('Размер исходного файла изменился.');
 return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
}
function safeServiceError(status,code){
 const messages={401:'Токен не принят. Подключите помощника заново.',403:'Этот сайт не разрешён локальным помощником.',409:'Предыдущее распознавание ещё может выполняться. Проверьте подключение позже.',413:'Файл или ответ превышает допустимый размер.',503:'Локальный Docling не настроен или недоступен.'};
 const causes={DOCLING_STATUS_UNKNOWN:'Распознаватель больше не знает это задание. Завершение подтвердить нельзя; повторная отправка заблокирована. Проверьте состояние локального сервиса.',DOCLING_UNSUPPORTED:'Результат содержит неподдерживаемую структуру. Автоматически пропускать её нельзя.',DOCLING_SCHEMA:'Структура ответа распознавателя не принята.',DOCLING_COVERAGE:'Не все элементы результата удалось связать с извлечённым текстом.',DOCLING_BOUNDS:'В извлечении есть неподтверждённые границы страниц или ячеек.',DOCLING_OVERLAP:'Границы извлечённых ячеек пересекаются неоднозначно.',DOCLING_PENDING_JOB:'Предыдущая отправка не подтверждена. Помощник сохраняет блокировку; новая отправка не выполнена.',DOCLING_BUSY:'Помощник уже обрабатывает файл. Дождитесь завершения.'};
 return error(([401,403,413].includes(status)?messages[status]:causes[code]||messages[status])||'Локальное извлечение не принято. Исходник не добавлен; другой распознаватель не запускался.',typeof code==='string'&&/^[A-Z0-9_]{1,100}$/.test(code)?code:'INGESTION_REMOTE');
}
async function readStream(response,limit,onLine){
 const length=Number(response.headers.get('content-length'));
 if(Number.isFinite(length)&&length>limit){await response.body?.cancel();throw error('Ответ помощника слишком велик.','INGESTION_LIMIT');}
 if(!response.body)throw error('Помощник вернул пустой ответ.');
 const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let total=0,pending='';
 try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>limit)throw error('Ответ помощника слишком велик.','INGESTION_LIMIT');pending+=decoder.decode(value,{stream:true});if(onLine){let at;while((at=pending.indexOf('\n'))>=0){const line=pending.slice(0,at);pending=pending.slice(at+1);if(line.trim())await onLine(line);}}}pending+=decoder.decode();if(onLine){if(pending.trim())await onLine(pending);return;}return pending;}
 catch(e){await reader.cancel().catch(()=>{});throw e;}finally{reader.releaseLock();}
}

/** Pairing credential is a private closure, never part of document or preferences. */
export function createIngestionClient({fetchFn=globalThis.fetch,validateDocument=validateDoclingDocument}={}){
 let connection=null,epoch=0;
 const forget=()=>{connection=null;epoch++;};
 const send=async(config,path,options)=>fetchFn(config.baseUrl+path,{...options,headers:{...options.headers,Authorization:'Bearer '+config.token},mode:'cors',credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'});
 async function connect(settings,{signal}={}){
  const config=validateIngestionConnection(settings);forget();const current=epoch;abort(signal);
  let response;try{response=await send(config,'/companion/capabilities',{method:'GET',signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(20000)])});}catch{abort(signal);throw error('Помощник недоступен. Проверьте его запуск, адрес и разрешение браузера для локальной сети.');}
  if(!response.ok){await response.body?.cancel();throw safeServiceError(response.status);}
  let data;try{data=JSON.parse(await readStream(response,65536));}catch{throw error('Ответ возможностей помощника не принят.');}
  abort(signal);if(current!==epoch)throw error('Настройки подключения изменились.');
  if(data?.protocol!=='contract-companion/1'||data.capabilities?.docling!==true||data.docling?.configured!==true)throw error('У этого помощника локальный Docling не настроен. Встроенный импорт не подставлялся.');
  connection={...config,pending:Boolean(data.docling.pending)};
  return {baseUrl:config.baseUrl,pending:copy(data.docling.pending||null),configured:true};
 }
 async function importFile(file,{signal,onProgress,options={}}={}){
  const config=connection&&{...connection},current=epoch;abort(signal);
  if(!config)throw error('Сначала явно подключите локальный помощник.');
  if(config.pending)throw safeServiceError(409);
  if(ingestionRoute(file,'docling')!=='docling')throw error('Этот формат читается встроенным импортом.');
  const sourceHash=await sourceFileSha256(file);abort(signal);
  if(current!==epoch)throw error('Подключение изменилось; файл не отправлен.');
  if(!options||Object.keys(options).some(k=>k!=='do_ocr')||('do_ocr'in options&&typeof options.do_ocr!=='boolean'))throw error('Неподдерживаемые параметры импорта.');
  const form=new FormData();form.append('file',file);form.append('options',JSON.stringify(options));
  let response;try{response=await send(config,'/documents/import',{method:'POST',body:form,signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(365000)])});}catch{abort(signal);throw error('Связь с помощником прервалась. Распознавание на компьютере ещё может завершаться; повторной отправки не было.');}
  if(!response.ok){await response.body?.cancel();if(response.status===409&&connection)connection.pending=true;throw safeServiceError(response.status);}
  if(!response.headers.get('content-type')?.toLowerCase().includes('application/x-ndjson')){await response.body?.cancel();throw error('Ожидался поток результата извлечения.');}
  let terminal=null;
  await readStream(response,MAX_REPLY_BYTES,async line=>{
   abort(signal);let item;try{item=JSON.parse(line);}catch{throw error('Некорректная запись потока извлечения.');}
   if(terminal)throw error('После результата получена лишняя запись.');
   if(item?.type==='progress'){
    if(line.length>65536||!item.update||typeof item.update!=='object')throw error('Некорректный прогресс извлечения.');
    // Never show arbitrary backend text or echoed credentials.
    onProgress?.({phase:typeof item.update.phase==='string'?item.update.phase.slice(0,80):'processing'});
   }else if(item?.type==='result'||item?.type==='error')terminal=item;
   else throw error('Неизвестная запись потока извлечения.');
  });
  abort(signal);if(current!==epoch)throw error('Подключение изменилось; результат не принят.');
  if(!terminal)throw error('Поток завершился без результата.');
  if(terminal.type==='error'){if(terminal.pending&&connection)connection.pending=true;throw safeServiceError(terminal.pending?409:0,terminal.code);}
  const doc=validateDocument(terminal.document),artifact=doc.sourceArtifacts?.[0];
  if(!artifact||artifact.sourceFileSha256!==sourceHash||artifact.filename!==localName(file.name))throw error('Результат относится к другому исходному файлу.','INGESTION_BINDING');
  const receipt=terminal.receipt;
  if(receipt?.protocol!=='contract-docling-receipt/1'||receipt.source?.sha256!==sourceHash||receipt.source?.name!==localName(file.name)||receipt.source?.bytes!==file.size)throw error('Квитанция извлечения не соответствует исходному файлу.','INGESTION_BINDING');
  return {document:copy(doc),receipt:copy(receipt),sourceHash};
 }
 async function checkPending({signal}={}){
  const config=connection&&{...connection},current=epoch;abort(signal);if(!config)throw error('Сначала явно подключите локальный помощник.');
  let response;try{response=await send(config,'/documents/import/drain',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(130000)])});}catch{abort(signal);throw error('Проверка завершения прервана. Помощник ещё может ожидать прежнюю задачу; новый файл не отправлялся.');}
  let value;try{value=JSON.parse(await readStream(response,65536));}catch{throw error('Ответ проверки завершения не принят.');}
  abort(signal);if(current!==epoch)throw error('Подключение изменилось; ответ не принят.');
  if(!response.ok)throw safeServiceError(response.status,value?.code);
  if(value?.drained!==true)throw error('Помощник не подтвердил завершение предыдущей задачи.');
  connection.pending=false;return {drained:true};
 }
 return {connect,importFile,checkPending,forget,isConnected:()=>Boolean(connection)};
}

/** One-page-at-a-time local preview; no remote URL or embedded PDF object. */
export async function mountOriginalPreview(container,file,{signal}={}){
 const dom=container.ownerDocument,notice=dom.createElement('p');notice.className='field-hint';container.replaceChildren(notice);abort(signal);
 if(/\.pdf$/i.test(file.name)){
  const {getDocument,GlobalWorkerOptions}=await import('pdfjs-dist/build/pdf.mjs');
  GlobalWorkerOptions.workerSrc=new URL('./pdf.worker.min.mjs',dom.baseURI).href;
  const loading=getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,cMapUrl:new URL('./cmaps/',dom.baseURI).href,cMapPacked:true,standardFontDataUrl:new URL('./standard_fonts/',dom.baseURI).href});
  const originalUrl=URL.createObjectURL(file),open=dom.createElement('a');open.textContent='Открыть оригинал крупнее';open.href=originalUrl;open.target='_blank';open.rel='noopener noreferrer';open.className='button quiet';container.append(open);
  let pdf,task,epoch=0;const dispose=()=>{epoch++;task?.cancel();URL.revokeObjectURL(originalUrl);open.removeAttribute('href');void loading.destroy().catch(()=>{});};signal?.addEventListener('abort',dispose,{once:true});
  try{pdf=await loading.promise;abort(signal);if(pdf.numPages>150)throw error('Предпросмотр ограничен 150 страницами.');
   const select=dom.createElement('select'),canvas=dom.createElement('canvas');select.setAttribute('aria-label','Страница исходного PDF');
   for(let i=1;i<=pdf.numPages;i++){const option=dom.createElement('option');option.value=String(i);option.textContent='Страница '+i;select.append(option);}container.append(select,canvas);
   const draw=async()=>{const current=++epoch;task?.cancel();const page=await pdf.getPage(Number(select.value)||1);if(current!==epoch||signal?.aborted)return;const base=page.getViewport({scale:1}),viewport=page.getViewport({scale:Math.min(1.5,1100/base.width,1500/base.height)});canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);task=page.render({canvasContext:canvas.getContext('2d'),viewport});try{await task.promise;if(current===epoch)notice.textContent='Локальное изображение исходного PDF. Сверьте строки и значения.';}catch(e){if(e.name!=='RenderingCancelledException')notice.textContent='Страница не отрисована. Откройте исходник отдельно.';}};
   select.addEventListener('change',()=>{void draw();});await draw();return dispose;
  }catch(e){dispose();throw e;}
 }
 if(/\.(png|jpe?g)$/i.test(file.name)){
  const url=URL.createObjectURL(file),img=dom.createElement('img'),open=dom.createElement('a');img.alt='Исходное изображение '+file.name;img.src=url;open.href=url;open.target='_blank';open.rel='noopener noreferrer';open.className='button quiet';open.textContent='Открыть оригинал крупнее';container.append(open,img);notice.textContent='Исходное изображение из памяти вкладки.';
  const dispose=()=>{URL.revokeObjectURL(url);img.removeAttribute('src');open.removeAttribute('href');};signal?.addEventListener('abort',dispose,{once:true});return dispose;
 }
 notice.textContent='Браузер не показывает TIFF здесь. Для сверки откройте исходный файл на компьютере.';return ()=>{};
}

export function mountIngestionPanel({container,isBusy=()=>false,setBusy=()=>{},onError=()=>{},client=createIngestionClient(),validateDocument=validateDoclingDocument,renderOriginal=mountOriginalPreview}={}){
 const dom=container.ownerDocument,el=(tag,text='',className='')=>{const n=dom.createElement(tag);n.textContent=text;if(className)n.className=className;return n;};
 const input=(id,type='text')=>{const n=el('input');n.id=id;n.type=type;return n;};
 const button=(id,text,fn)=>{const n=el('button',text,'button quiet');n.type='button';n.id=id;n.addEventListener('click',fn);return n;};
 const label=(text,control)=>{const n=el('label',text,'field');n.append(control);return n;};
 const mode=el('select');mode.id='ingestion-mode';for(const [value,text]of [['builtin','Встроенный импорт'],['docling','Локальный Docling для PDF и изображений']]){const n=el('option',text);n.value=value;mode.append(n);}mode.value='builtin';
 const url=input('ingestion-url');url.value=DEFAULT_INGESTION_URL;const token=input('ingestion-token','password');token.autocomplete='off';token.maxLength=64;
 const config=el('div','','ingestion-config'),status=el('p','Встроенный импорт работает без помощника.','field-hint');status.id='ingestion-status';
 const ocr=input('ingestion-ocr','checkbox');ocr.checked=true;
 let active=null,pending=null,previewController=null,disposePreview=null,connectionController=null;
 const connect=button('ingestion-connect','Подключить',async()=>{if(active||isBusy())return;active='connect';setBusy(true);connectionController=new AbortController();sync();try{const c=await client.connect({baseUrl:url.value,token:token.value},{signal:connectionController.signal});token.value='';status.textContent=c.pending?'Помощник подключён; прежнее извлечение ещё может выполняться. Нажмите «Проверить завершение прежней задачи». Повторной отправки файла нет.':'Помощник подключён; Docling проверяется при импорте. Файл отправится только после его выбора.';}catch(e){status.textContent=e.name==='AbortError'?'Подключение отменено.':'Подключение не выполнено. '+safe(e);onError(status.textContent);}finally{token.value='';connectionController=null;active=null;setBusy(false);sync();}});
 const forget=button('ingestion-forget','Отключить',()=>{if(active||isBusy())return;client.forget();token.value='';status.textContent='Подключение забыто. Токен не сохранялся.';sync();});
 const check=button('ingestion-check','Проверить завершение прежней задачи',async()=>{if(active==='check'){connectionController?.abort();return;}if(active||isBusy())return;active='check';connectionController=new AbortController();setBusy(true);sync();status.textContent='Проверяем только прежнюю задачу. Новый файл не отправляется…';try{await client.checkPending({signal:connectionController.signal});status.textContent='Прежняя задача больше не блокирует импорт. Файл можно выбрать заново; его отправка требует вашего действия.';}catch(e){status.textContent=e.name==='AbortError'?'Ожидание проверки остановлено. Помощник ещё может завершать прежнюю задачу.':safe(e);onError(status.textContent);}finally{connectionController=null;active=null;setBusy(false);sync();}});
 config.append(label('Адрес локального помощника',url),label('Токен из окна помощника',token),connect,forget,check,label('Распознавать изображения текста (OCR)',ocr));
 container.append(label('Как читать файл',mode),el('p','DOCX, TXT и MD всегда читаются встроенным импортом. Для PDF и изображений Docling работает на вашем компьютере; при ошибке другой способ сам не запускается.','field-hint'),config,status);
 const dialog=el('dialog','','ingestion-dialog');dialog.id='ingestion-preview';const title=el('h2','Проверить извлечение'),warning=el('p','Docling может ошибаться в объединениях и продолжениях строк. Сверьте товар, количество, цену, валюту и сумму с оригиналом перед добавлением.','notice warning');
 const summary=el('p','','field-hint'),original=el('section','','ingestion-original'),body=el('section','','ingestion-extracted'),message=el('p','','notice error');message.hidden=true;
 const reselect=input('ingestion-reselect','file');reselect.accept='.pdf,.png,.jpg,.jpeg,.tif,.tiff';
 const confirm=input('ingestion-confirm','checkbox');const accept=button('ingestion-accept','Принять извлечение',()=>finish(true));accept.className='button primary';
 const cancel=button('ingestion-cancel','Отменить импорт',()=>cancelCurrent());const actions=el('div','','dialog-actions');actions.append(cancel,accept);
 const columns=el('div','','ingestion-preview-columns');columns.append(original,body);
 dialog.append(title,warning,summary,label('Выбрать исходный файл для сверки SHA-256',reselect),columns,label('Я просмотрел извлечение и принимаю его как исходный текст для дальнейшей проверки',confirm),message,actions);container.append(dialog);
 const safe=e=>String(e?.message||'Ошибка извлечения.').split(token.value||'\0').join('[токен скрыт]').slice(0,800);
 function sync(){const locked=Boolean(active)||isBusy();config.hidden=mode.value!=='docling';for(const control of [mode,url,token,connect,forget,ocr])control.disabled=locked;check.hidden=!client.isConnected();check.disabled=locked&&active!=='check';check.textContent=active==='check'?'Остановить ожидание проверки':'Проверить завершение прежней задачи';accept.disabled=!pending?.document||pending.readOnly||!confirm.checked||active==='request';}
 function invalidate(){if(active)return;client.forget();token.value='';status.textContent='Адрес изменён. Введите токен для этого адреса и подключитесь явно.';sync();}
 url.addEventListener('input',invalidate);token.addEventListener('input',()=>{if(!active){client.forget();status.textContent='Новый токен требует явного подключения.';}});mode.addEventListener('change',()=>{if(active)return;token.value='';if(mode.value==='builtin')client.forget();sync();});confirm.addEventListener('change',sync);
 async function showOriginal(file){disposePreview?.();previewController?.abort();previewController=new AbortController();const current=previewController;try{const dispose=await renderOriginal(original,file,{signal:current.signal});if(current.signal.aborted||previewController!==current){dispose?.();return;}disposePreview=dispose;}catch(e){if(!current.signal.aborted&&previewController===current&&e.name!=='AbortError')original.replaceChildren(el('p','Не удалось показать файл здесь. Сверьте оригинал отдельно: '+safe(e),'field-hint'));}}
 function renderExtracted(doc){body.replaceChildren();for(const [index,block] of doc.sourceBlocks.entries()){const section=el('details');section.open=Boolean(block.table);section.append(el('summary',(block.table?'Таблица':'Блок')+' '+(index+1)+(block.sourcePage?' · страница '+block.sourcePage:'')));
   if(block.table){section.append(el('p',`${block.table.numRows} строк × ${block.table.numCols} столбцов. Список ячеек сохраняет их исходные координаты. Неуказанная ячейка не равна нулю.`,'field-hint'));
    for(const cell of block.table.cells){const entry=el('div','','ingestion-cell'),range=(a,b)=>a+1===b?String(b):`${a+1}–${b}`;entry.append(el('strong',`Строка ${range(cell.start_row_offset_idx,cell.end_row_offset_idx)}, столбец ${range(cell.start_col_offset_idx,cell.end_col_offset_idx)}${cell.column_header?' · заголовок':''}`),el('pre',cell.text===''?'[Ячейка извлечена пустой]':cell.text));section.append(entry);}
    for(const hole of block.table.holes||[])section.append(el('p',`Ячейки не извлечены: строка ${hole.row+1}, столбцы ${hole.startColumn+1}–${hole.endColumn}. Содержимое не установлено.`,'notice warning'));
   }else section.append(el('pre',block.text));
   const locations=block.sourceEvidence?.nativeProvenance||[];if(locations.length){const evidence=el('details');evidence.append(el('summary','Исходные координаты'),el('pre',locations.map(p=>`Страница ${p.page_no}; bbox ${JSON.stringify(p.bbox)}`).join('\n')));section.append(evidence);}
   body.append(section);
  }const whole=el('details');whole.append(el('summary','Весь извлечённый текст'),el('pre',doc.text));body.append(whole);for(const w of doc.warnings||[])body.append(el('p',w,'notice warning'));
 }
 function cleanup(){previewController?.abort();disposePreview?.();disposePreview=null;previewController=null;pending=null;confirm.checked=false;reselect.value='';original.replaceChildren();body.replaceChildren();if(dialog.open)dialog.close();active=null;setBusy(false);sync();}
 function finish(accepted){if(!pending||active==='request')return;if(accepted&&(!confirm.checked||pending.readOnly))return;const resolve=pending.resolve,readOnly=pending.readOnly;try{const doc=accepted?copy(validateDocument(pending.document)):null;cleanup();status.textContent=accepted?'Извлечение просмотрено. Результат добавления показан у загрузки.':readOnly?'Просмотр сохранённого источника закрыт.':'Извлечение не добавлено.';resolve?.(accepted?{handled:true,document:doc}:{handled:true,cancelled:true});}catch(e){message.textContent='Извлечение не принято: '+safe(e);message.hidden=false;}}
 function cancelCurrent(){if(active==='request'){pending?.controller.abort();status.textContent='Ожидание остановлено. Распознавание на компьютере ещё может завершаться; документ не добавлен.';return;}finish(false);}
 dialog.addEventListener('cancel',event=>{event.preventDefault();cancelCurrent();});
 reselect.addEventListener('change',async()=>{const file=reselect.files?.[0];if(!file||!pending?.document)return;const current=pending;try{const hash=await sourceFileSha256(file);if(pending!==current)return;if(hash!==current.document.sourceArtifacts[0].sourceFileSha256)throw error('SHA-256 не совпадает с исходником извлечения.');message.hidden=true;await showOriginal(file);}catch(e){message.textContent=safe(e);message.hidden=false;}finally{reselect.value='';}});
 async function importFile(file){
  if(ingestionRoute(file,mode.value)==='builtin')return {handled:false};if(active)throw error('Сначала завершите текущее извлечение.');
  active='request';pending={controller:new AbortController(),document:null,readOnly:false};const owner=pending;setBusy(true);title.textContent='Проверить извлечение';status.textContent='Отправляем выбранный файл локальному помощнику…';summary.textContent=file.name;message.hidden=true;body.replaceChildren();original.replaceChildren();confirm.checked=false;reselect.hidden=true;cancel.textContent='Остановить ожидание';accept.hidden=false;sync();dialog.showModal();
  try{const result=await client.importFile(file,{signal:owner.controller.signal,options:{do_ocr:ocr.checked},onProgress:()=>{status.textContent='Локальный Docling обрабатывает выбранный файл…';}});if(pending!==owner||owner.controller.signal.aborted)throw new DOMException('Остановлено','AbortError');
   owner.document=copy(validateDocument(result.document));active='preview';summary.textContent=file.name+' · SHA-256 '+result.sourceHash;renderExtracted(owner.document);status.textContent='Извлечение готово к сверке. Документ ещё не добавлен.';cancel.textContent='Не добавлять';reselect.hidden=false;sync();void showOriginal(file);
   return await new Promise(resolve=>{owner.resolve=resolve;});
  }catch(e){const cancelled=owner.controller.signal.aborted||e.name==='AbortError';cleanup();status.textContent=cancelled?'Импорт не добавлен. Серверное распознавание ещё может завершаться.':'Извлечение не принято. '+safe(e);if(!cancelled)throw e;return {handled:true,cancelled:true};}
 }
 async function inspectDocument(document){if(active||isBusy())return;const doc=copy(validateDocument(document));active='preview';pending={document:doc,readOnly:true};setBusy(true);message.hidden=true;title.textContent='Источник сохранённого извлечения';summary.textContent=doc.name+' · SHA-256 '+doc.sourceArtifacts[0].sourceFileSha256;renderExtracted(doc);original.replaceChildren(el('p','Бинарный оригинал не хранится в проекте. Выберите тот же файл: перед показом проверим SHA-256.','field-hint'));reselect.hidden=false;confirm.checked=false;accept.hidden=true;cancel.textContent='Закрыть';sync();dialog.showModal();}
 sync();return {importFile,inspectDocument,sync,cancel:cancelCurrent,busy:()=>Boolean(active),mode:()=>mode.value};
}
