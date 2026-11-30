// Node-only client for the installed Docling Serve 1.40.0 file API.
// Private X-Api-Key stays in this closure; this module exposes no HTTP server.
// Finite options match the installed 1.40.0 OpenAPI and the companion's
// standard-only capabilities; remote/configured model APIs are never accepted.
import {createHash} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';

export const DOCLING_CLIENT_PROTOCOL='contract-docling-client/1';
export const DOCLING_SERVE_VERSION='1.40.0';
export const DOCLING_LIMITS=Object.freeze({inputBytes:12*1024*1024,responseBytes:32*1024*1024});
const statuses=new Set(['pending','started','failure','success','partial_success','skipped']);
const terminal=status=>['failure','success','partial_success','skipped'].includes(status);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const error=(code,message,details={})=>Object.assign(new Error(message),{code,...details});
const check=(condition,message)=>{if(!condition)throw error('DOCLING_INPUT',message);};
const taskId=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,200}$/.test(value);
const boolKeys=['do_ocr','force_ocr','do_table_structure','table_cell_matching'];
const enums={pipeline:['standard'],table_mode:['fast','accurate'],pdf_backend:['docling_parse','pypdfium2'],ocr_preset:['auto','easyocr','tesseract','tesserocr','ocrmac','rapidocr']};
const fixed={to_formats:['json'],target_type:'inbody',image_export_mode:'placeholder',include_images:false,include_page_images:false,do_picture_description:false,do_picture_classification:false,do_chart_extraction:false,do_code_enrichment:false,do_formula_enrichment:false,do_pdf_heading_hierarchy:false,abort_on_error:false};
const defaults={pipeline:'standard',do_ocr:true,force_ocr:false,ocr_preset:'auto',table_mode:'accurate',do_table_structure:true,table_cell_matching:true,pdf_backend:'docling_parse'};

export function normalizeDoclingOptions(input={}){
  check(object(input),'Параметры Docling должны быть объектом.');
  const allowed=new Set([...boolKeys,...Object.keys(enums),'ocr_lang','document_timeout']);
  for(const key of Object.keys(input))check(allowed.has(key),'Неизвестный или запрещённый параметр Docling.');
  const result={...defaults,...input};
  for(const key of boolKeys)check(typeof result[key]==='boolean','Ожидался логический параметр Docling.');
  for(const [key,values] of Object.entries(enums))check(values.includes(result[key]),'Недопустимый вариант обработки Docling.');
  if(Object.hasOwn(input,'document_timeout'))check(typeof input.document_timeout==='number'&&Number.isFinite(input.document_timeout)&&input.document_timeout>0&&input.document_timeout<=600,'document_timeout должен быть больше 0 и не более 600 секунд.');
  if(Object.hasOwn(input,'ocr_lang')){
    check(Array.isArray(input.ocr_lang)&&input.ocr_lang.length>=1&&input.ocr_lang.length<=8,'Нужны от одного до восьми OCR-языков.');
    result.ocr_lang=input.ocr_lang.map(value=>{check(typeof value==='string'&&value.length<=35&&/^[A-Za-z0-9-]+$/.test(value),'Некорректный код OCR-языка.');try{return new Intl.Locale(value).toString();}catch{throw error('DOCLING_INPUT','Некорректный код OCR-языка.');}});
    check(new Set(result.ocr_lang).size===result.ocr_lang.length,'Коды OCR-языков повторяются.');
    check(!result.ocr_lang.includes('mul')||result.ocr_lang.length===1,'mul нельзя смешивать с отдельными OCR-языками.');
  }
  check(!result.force_ocr||result.do_ocr,'force_ocr требует включённого do_ocr.');
  return {...result,...fixed};
}
function connection(baseUrl,apiKey){
  let url;try{url=new URL(baseUrl);}catch{throw error('DOCLING_SETTINGS','Некорректный адрес Docling.');}
  if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw error('DOCLING_SETTINGS','Docling должен быть на loopback без пути, параметров или учётных данных в URL.');
  if(typeof apiKey!=='string'||!apiKey.trim()||apiKey.length>1024||/[\r\n\0]/.test(apiKey))throw error('DOCLING_SETTINGS','Нужен закрытый API-ключ локального сервиса Docling.');
  return {baseUrl:url.origin,apiKey:apiKey.trim()};
}
function fileInput(bytes,filename){
  check(bytes instanceof Uint8Array&&bytes.byteLength>0&&bytes.byteLength<=DOCLING_LIMITS.inputBytes,'Файл должен содержать от 1 байта до 12 МиБ.');
  check(typeof filename==='string'&&filename.length>0&&filename.length<=180&&!/[\\/\x00-\x1f\x7f]/.test(filename)&&/\.(pdf|docx|png|jpe?g|tiff?)$/i.test(filename),'Нужно имя PDF, DOCX или изображения без пути.');
  const copy=Uint8Array.from(bytes);return {bytes:copy,source:{name:filename,bytes:copy.byteLength,sha256:createHash('sha256').update(copy).digest('hex')}};
}
function validateTask(value,id){
  if(!object(value)||!taskId(value.task_id)||id&&value.task_id!==id||value.task_type!=='convert'||!statuses.has(value.task_status))throw error('DOCLING_PROTOCOL','Некорректный ответ состояния Docling.');
  if(value.task_meta?.num_docs!==undefined&&value.task_meta.num_docs!==1)throw error('DOCLING_PROTOCOL','Docling вернул задание не для одного файла.');
  return value;
}
function versionsOf(value){
  if(!object(value)||value['docling-serve']!==DOCLING_SERVE_VERSION)throw error('DOCLING_VERSION','Нужна проверенная версия Docling Serve '+DOCLING_SERVE_VERSION+'.');
  const result={};for(const key of ['docling-serve','docling-jobkit','docling','docling-core','docling-ibm-models','docling-parse','python','plaform'])if(Object.hasOwn(value,key)){if(typeof value[key]!=='string'||value[key].length>300)throw error('DOCLING_PROTOCOL','Некорректные сведения о версии Docling.');result[key]=value[key];}
  if(!result.docling||!result['docling-core'])throw error('DOCLING_PROTOCOL','Docling не сообщил версии преобразователя и формата.');return result;
}
async function readJson(response,signal,retainRaw=false){
  if(!response.ok){await response.body?.cancel();throw error('DOCLING_HTTP','Локальный Docling вернул HTTP '+response.status+'.',{httpStatus:response.status});}
  if(!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||'')){await response.body?.cancel();throw error('DOCLING_PROTOCOL','Ожидался JSON Docling, а не архив или внешний ресурс.');}
  const length=Number(response.headers.get('content-length'));if(Number.isFinite(length)&&length>DOCLING_LIMITS.responseBytes){await response.body?.cancel();throw error('DOCLING_RESPONSE_LIMIT','Ответ Docling превышает 32 МиБ.');}
  if(!response.body)throw error('DOCLING_PROTOCOL','Пустой ответ Docling.');
  const reader=response.body.getReader(),chunks=[];let size=0;const cancel=()=>{void reader.cancel().catch(()=>{});};signal.addEventListener('abort',cancel,{once:true});
  try{while(true){signal.throwIfAborted();const {done,value}=await reader.read();signal.throwIfAborted();if(done)break;size+=value.byteLength;if(size>DOCLING_LIMITS.responseBytes){await reader.cancel();throw error('DOCLING_RESPONSE_LIMIT','Ответ Docling превышает 32 МиБ.');}chunks.push(value);}}
  finally{signal.removeEventListener('abort',cancel);reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  try{const rawText=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes),value=JSON.parse(rawText);return retainRaw?{value,rawText,sha256:createHash('sha256').update(bytes).digest('hex')}:value;}catch{throw error('DOCLING_PROTOCOL','Docling вернул повреждённый JSON.');}
}

/** One owned conversion at a time. An undrained/unknown submission blocks reuse.
 * pending receipts are in memory only; a supervising bridge must persist them if
 * it needs the same protection across its own restart. */
export function createDoclingClient({baseUrl='http://127.0.0.1:5001',apiKey,fetchFn=globalThis.fetch,sleepFn=ms=>pause(ms),now=()=>Date.now(),timeoutMs=300_000,drainTimeoutMs=120_000,pollIntervalMs=1000,requestTimeoutMs=30_000,initialPending=null}={}){
  const config=connection(baseUrl,apiKey);let active=false,pendingReceipt=null;
  if(initialPending!==null){
    check(object(initialPending)&&Object.keys(initialPending).every(k=>['undrainedJobId','submissionUncertain','source','mayStillBeRunning'].includes(k)),'Некорректная сохранённая квитанция Docling.');
    check(initialPending.mayStillBeRunning===true&&(taskId(initialPending.undrainedJobId)&&!Object.hasOwn(initialPending,'submissionUncertain')||initialPending.submissionUncertain===true&&!Object.hasOwn(initialPending,'undrainedJobId')),'Не установлено состояние сохранённого задания Docling.');
    const source=initialPending.source;check(object(source)&&Object.keys(source).length===3&&typeof source.name==='string'&&source.name.length>0&&source.name.length<=180&&!/[\\/\x00-\x1f\x7f]/.test(source.name)&&Number.isSafeInteger(source.bytes)&&source.bytes>0&&source.bytes<=DOCLING_LIMITS.inputBytes&&/^[a-f0-9]{64}$/.test(source.sha256),'Некорректный источник сохранённого задания Docling.');
    pendingReceipt=structuredClone(initialPending);
  }
  for(const [name,value,min,max] of [['timeoutMs',timeoutMs,1,900_000],['drainTimeoutMs',drainTimeoutMs,1,900_000],['pollIntervalMs',pollIntervalMs,0,60_000],['requestTimeoutMs',requestTimeoutMs,1,120_000]])check(Number.isSafeInteger(value)&&value>=min&&value<=max,'Некорректный предел '+name+'.');
  check(typeof fetchFn==='function'&&typeof sleepFn==='function'&&typeof now==='function','Не настроен транспорт Docling.');
  function notify(callback,value){try{callback?.(value);}catch{/* A disconnected UI cannot prevent draining its owned job. */}}
  async function request(path,{method='GET',body,signal,budget=requestTimeoutMs,retainRaw=false}={}){
    const controller=new AbortController();let timer,abortHandler;
    const guard=new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(error('DOCLING_REQUEST_TIMEOUT','Истёк срок ожидания ответа локального Docling.'));},Math.max(1,Math.min(requestTimeoutMs,budget)));if(signal){abortHandler=()=>{controller.abort();reject(error('DOCLING_CANCELLED','Запрос отменён до отправки файла.'));};if(signal.aborted)abortHandler();else signal.addEventListener('abort',abortHandler,{once:true});}});
    const operation=(async()=>{try{controller.signal.throwIfAborted();const response=await fetchFn(config.baseUrl+path,{method,headers:{'X-Api-Key':config.apiKey,Accept:'application/json'},...(body?{body}:{}),redirect:'error',credentials:'omit',cache:'no-store',signal:controller.signal});return await readJson(response,controller.signal,retainRaw);}catch(cause){if(cause?.code?.startsWith('DOCLING_'))throw cause;throw error('DOCLING_TRANSPORT','Не удалось получить ответ локального Docling.');}})();
    try{return await Promise.race([operation,guard]);}finally{clearTimeout(timer);if(signal&&abortHandler)signal.removeEventListener('abort',abortHandler);}
  }
  const progress=(task,extra={})=>({phase:'processing',jobId:task.task_id,status:task.task_status,...(Number.isInteger(task.task_position)&&task.task_position>=0?{queuePosition:task.task_position}:{}),...(object(task.task_meta)?{documentsProcessed:task.task_meta.num_processed??0,documentsTotal:task.task_meta.num_docs}:{}),...extra});
  const blocked=()=>error('DOCLING_PENDING_JOB','Предыдущее задание Docling ещё не подтверждено завершённым. Новая отправка заблокирована.',{...pendingReceipt,mayStillBeRunning:true});
  async function drain(jobId,onProgress){
    const deadline=now()+drainTimeoutMs;let lastError,lastStatus;
    for(let polls=0;polls<5000&&now()<deadline;polls++){
      try{const task=validateTask(await request('/v1/status/poll/'+encodeURIComponent(jobId),{budget:deadline-now()}),jobId);lastStatus=task.task_status;notify(onProgress,progress(task,{phase:'cancellation_pending',message:'Результат не будет применён. Ожидаем завершения задания Docling; команда остановки у сервиса отсутствует.'}));if(terminal(task.task_status))return task;}
      catch(cause){if(cause.code==='DOCLING_HTTP'&&[404,410].includes(cause.httpStatus))throw error('DOCLING_STATUS_UNKNOWN','Docling больше не сообщает состояние этой задачи. Она могла исчезнуть из истории; это не подтверждает остановку. Повторная отправка заблокирована до проверки локального сервиса.',{undrainedJobId:jobId,mayStillBeRunning:true,httpStatus:cause.httpStatus});lastError=cause.code;notify(onProgress,{phase:'cancellation_pending',jobId,status:'unknown',lastError,message:'Завершение задания Docling пока не подтверждено.'});}
      if(now()<deadline)await sleepFn(Math.min(pollIntervalMs,Math.max(0,deadline-now())));
    }
    throw error('DOCLING_DRAIN_TIMEOUT','Ожидание завершения исчерпано. Docling может продолжать работу; результат не применён.',{undrainedJobId:jobId,mayStillBeRunning:true,lastStatus,lastError});
  }
  async function drainPending({onProgress}={}){
    if(active)throw error('DOCLING_BUSY','Клиент Docling занят.');if(!pendingReceipt)return {drained:true,jobId:null};if(!pendingReceipt.undrainedJobId)throw blocked();active=true;
    try{const task=await drain(pendingReceipt.undrainedJobId,onProgress);pendingReceipt=null;return {drained:true,jobId:task.task_id,status:task.task_status};}finally{active=false;}
  }
  async function convertFile({bytes,filename,options={},signal,onProgress}={}){
    if(active)throw error('DOCLING_BUSY','Клиент Docling занят.');if(pendingReceipt)throw blocked();if(signal?.aborted)throw error('DOCLING_CANCELLED','Импорт отменён до отправки файла.',{submitted:false});
    const file=fileInput(bytes,filename),normalized=normalizeDoclingOptions(options),startedAt=now(),deadline=startedAt+timeoutMs;active=true;let submitted=false,knownId=null,knownTerminal=false,stopReason=null,versions;
    const cancelled=()=>{if(!stopReason)stopReason={code:'DOCLING_CANCELLED',message:'Импорт отменён; результат не применяется.'};notify(onProgress,{phase:submitted?'cancellation_pending':'cancelled',...(knownId?{jobId:knownId}:{}),message:submitted?'Отмена принята. У Docling нет команды остановки; ожидаем состояние отправленного задания.':'Импорт отменён до отправки файла.'});};
    signal?.addEventListener('abort',cancelled,{once:true});
    const timeout=()=>{if(!stopReason&&now()>=deadline)stopReason={code:'DOCLING_TIMEOUT',message:'Срок импорта исчерпан; результат не применяется.'};};
    async function stopAndDrain(){
      if(!knownTerminal){notify(onProgress,{phase:'cancellation_pending',jobId:knownId,reason:stopReason.code,message:'Ожидаем завершения отправленного задания. Оно не было остановлено.'});const task=await drain(knownId,onProgress);knownTerminal=terminal(task.task_status);}
      throw error(stopReason.code,stopReason.message,{jobId:knownId,drained:true,submitted:true,mayStillBeRunning:false});
    }
    try{
      versions=versionsOf(await request('/version',{signal,budget:deadline-now()}));timeout();if(stopReason)throw error(stopReason.code,stopReason.message,{submitted:false});
      const form=new FormData();form.append('files',new Blob([file.bytes]),filename);for(const [key,value] of Object.entries(normalized))for(const entry of Array.isArray(value)?value:[value])form.append(key,String(entry));
      if(signal?.aborted){cancelled();throw error('DOCLING_CANCELLED','Импорт отменён до отправки файла.',{submitted:false});}submitted=true;notify(onProgress,{phase:'uploading',source:file.source,message:'Передаём файл локальному Docling.'});
      // Do not abort an in-flight submission on UI cancellation: first obtain its
      // task receipt, then drain. Losing that receipt is explicitly uncertain.
      const receipt=await request('/v1/convert/file/async',{method:'POST',body:form,budget:deadline-now()});if(taskId(receipt?.task_id))knownId=receipt.task_id;let task=validateTask(receipt);knownTerminal=terminal(task.task_status);
      for(let polls=0;polls<5000;polls++){
        timeout();if(signal?.aborted&&!stopReason)cancelled();if(stopReason)await stopAndDrain();notify(onProgress,progress(task));if(knownTerminal)break;
        await sleepFn(Math.min(pollIntervalMs,Math.max(0,deadline-now())));timeout();if(signal?.aborted&&!stopReason)cancelled();if(stopReason)await stopAndDrain();
        try{task=validateTask(await request('/v1/status/poll/'+encodeURIComponent(knownId),{budget:deadline-now()}),knownId);knownTerminal=terminal(task.task_status);}catch(cause){stopReason={code:cause.code,message:cause.message};await stopAndDrain();}
      }
      if(!knownTerminal){stopReason={code:'DOCLING_POLL_LIMIT',message:'Достигнут предел проверок состояния.'};await stopAndDrain();}
      if(!['success','partial_success'].includes(task.task_status))throw error('DOCLING_CONVERSION_FAILED','Docling завершил задание без принятого результата.',{jobId:knownId,terminalStatus:task.task_status,mayStillBeRunning:false});
      const rawResult=await request('/v1/result/'+encodeURIComponent(knownId),{budget:deadline-now(),retainRaw:true}),result=rawResult.value;timeout();if(signal?.aborted&&!stopReason)cancelled();if(stopReason)await stopAndDrain();
      if(!object(result)||!['success','partial_success'].includes(result.status)||!object(result.document)||!object(result.document.json_content)||result.document.json_content.schema_name!=='DoclingDocument'||typeof result.document.json_content.version!=='string')throw error('DOCLING_PROTOCOL','Не получен inline JSON-документ Docling. Внешние ресурсы не загружаются.');
      notify(onProgress,{phase:'complete',jobId:knownId,status:result.status,message:result.status==='partial_success'?'Docling завершил обработку частично; проверьте ошибки и покрытие.':'Docling вернул результат для проверки.'});
      return {protocol:DOCLING_CLIENT_PROTOCOL,source:file.source,engine:{baseUrl:config.baseUrl,versions},job:{id:knownId,status:task.task_status},options:normalized,result,rawResultText:rawResult.rawText,rawResultSha256:rawResult.sha256,elapsedMs:now()-startedAt};
    }catch(cause){
      if(knownId&&!knownTerminal)pendingReceipt={undrainedJobId:knownId,source:file.source,mayStillBeRunning:true};
      else if(submitted&&!knownId&&!(cause.httpStatus>=400&&cause.httpStatus<500))pendingReceipt={submissionUncertain:true,source:file.source,mayStillBeRunning:true};
      if(pendingReceipt)Object.assign(cause,pendingReceipt);throw cause;
    }finally{active=false;signal?.removeEventListener('abort',cancelled);}
  }
  return {convertFile,drainPending,pending:()=>pendingReceipt?structuredClone(pendingReceipt):null};
}
