import {readMcpTerminology} from './terminology-client.mjs';
import {validateTerminologyCorpus} from '../core/terminology-corpus.js';
import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {today,validateContext} from './corpus.mjs';
import {readMcpContext} from './client.mjs';

export function allowedOrigin(value) {
  let url;try {url=new URL(value);} catch {throw new Error('Укажите точный origin страницы.');}
  if(url.origin!==value||url.username||url.password||!['https:','http:'].includes(url.protocol)||
      url.protocol==='http:'&&!['127.0.0.1','localhost'].includes(url.hostname))throw new Error('Origin должен быть HTTPS либо локальным HTTP, без пути и завершающего слеша.');
  return value;
}
function authorized(header,token) {
  if(typeof header!=='string'||header.length!==71||!header.startsWith('Bearer '))return false;
  const candidate=Buffer.from(header.slice(7));
  return candidate.length===64&&timingSafeEqual(candidate,Buffer.from(token));
}
async function readBytes(request,limit){
  if(Number(request.headers['content-length']||0)>limit)throw Object.assign(new Error('Запрос слишком большой.'),{code:'DOCLING_INPUT',status:413});
  const chunks=[];let size=0;for await(const chunk of request){size+=chunk.length;if(size>limit)throw Object.assign(new Error('Запрос слишком большой.'),{code:'DOCLING_INPUT',status:413});chunks.push(chunk);}return Buffer.concat(chunks);
}
async function readJson(request,limit=2048){
  if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type']||''))throw new Error('Нужен Content-Type application/json.');
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readBytes(request,limit)));}catch(error){if(error.status)throw error;throw new Error('Некорректный JSON.');}
}
async function readRequest(request) {
  const body=await readJson(request);
  if(!body||Array.isArray(body)||Object.keys(body).length!==3||!['task','jurisdiction','asOf'].every(k=>Object.hasOwn(body,k)))throw new Error('Разрешены только task, jurisdiction и asOf.');
  if(!['compliance','codes'].includes(body.task)||body.jurisdiction!=='RU')throw new Error('Доступны только compliance/codes для RU.');
  if(body.asOf!==today())throw new Error('Дата должна совпадать с текущей датой локального правового сервиса.');return body;
}
async function readUpload(request){
  const contentType=request.headers['content-type']||'';
  if(contentType.length>250||!/^multipart\/form-data\s*;\s*boundary=/i.test(contentType))throw Object.assign(new Error('Нужен multipart файл и необязательные параметры options.'),{code:'DOCLING_INPUT',status:400});
  const bytes=await readBytes(request,13*1024*1024);let form;
  try{form=await new Request('http://localhost/',{method:'POST',headers:{'Content-Type':contentType},body:bytes}).formData();}catch{throw Object.assign(new Error('Некорректная multipart форма.'),{code:'DOCLING_INPUT',status:400});}
  const keys=[...form.keys()];if(keys.some(k=>!['file','options'].includes(k))||form.getAll('file').length!==1||form.getAll('options').length>1)throw Object.assign(new Error('Разрешён ровно один file и необязательный options.'),{code:'DOCLING_INPUT',status:400});
  const file=form.get('file'),raw=form.get('options');if(!file||typeof file.arrayBuffer!=='function'||file.size<1||file.size>12*1024*1024||raw!==null&&(typeof raw!=='string'||Buffer.byteLength(raw)>8192))throw Object.assign(new Error('Некорректный файл или параметры импорта.'),{code:'DOCLING_INPUT',status:400});
  let options={};if(raw!==null)try{options=JSON.parse(raw);}catch{throw Object.assign(new Error('Некорректный JSON параметров.'),{code:'DOCLING_INPUT',status:400});}
  return {bytes:new Uint8Array(await file.arrayBuffer()),filename:file.name,options};
}
const routes=new Map([['/terminology/corpus','GET'],['/legal/context','POST'],['/companion/capabilities','GET'],['/documents/import','POST'],['/documents/import/pending','GET'],['/documents/import/drain','POST']]);
const safeImportError=cause=>({error:typeof cause?.code==='string'&&cause.code.startsWith('DOCLING_')?cause.message:'Не удалось выполнить локальный импорт.',code:typeof cause?.code==='string'&&cause.code.startsWith('DOCLING_')?cause.code:'DOCLING_IMPORT',...(cause?.pending?{pending:cause.pending}:{})});

export function createLegalBridge({origin,token,vaultPath,readContext=readMcpContext,imports=null,terminologyPath,readTerminology=readMcpTerminology}) {
  allowedOrigin(origin);if(!/^[a-f0-9]{64}$/.test(token))throw new Error('Pairing token must be 32 random bytes in hex.');
  if(!(typeof vaultPath==='string'&&vaultPath)&&!imports&&!terminologyPath)throw new Error('Select the local vault or explicitly configure Docling at startup.');
  const terminologyEnabled=typeof terminologyPath==='string'&&!!terminologyPath;
  const legalEnabled=typeof vaultPath==='string'&&!!vaultPath,controllers=new Set();let active=0,importActive=false;
  const server=createServer(async(request,response)=>{
    const send=(status,value)=>{if(response.destroyed||response.headersSent)return;response.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});response.end(JSON.stringify(value));};
    const port=server.address()?.port;
    if(!['127.0.0.1:'+port,'localhost:'+port].includes(request.headers.host))return send(403,{error:'Недопустимый адрес локального сервиса.'});
    if(request.headers.origin!==origin)return send(403,{error:'Этот origin не разрешён при запуске сервиса.'});
    response.setHeader('Access-Control-Allow-Origin',origin);response.setHeader('Vary','Origin');
    const method=routes.get(request.url);if(!method)return send(404,{error:'Маршрут не найден.'});
    if(request.method==='OPTIONS'){
      const headers=(request.headers['access-control-request-headers']||'').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean);
      if(request.headers['access-control-request-method']!==method||headers.some(h=>!['authorization','content-type'].includes(h)))return send(403,{error:'Этот запрос не разрешён.'});
      response.setHeader('Access-Control-Allow-Methods',method);response.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');
      if(request.headers['access-control-request-private-network']==='true')response.setHeader('Access-Control-Allow-Private-Network','true');response.writeHead(204,{'Cache-Control':'no-store'});response.end();return;
    }
    if(request.method!==method)return send(405,{error:'Этот HTTP-метод не разрешён.'});
    if(!authorized(request.headers.authorization,token))return send(401,{error:'Неверный код подключения. Возьмите код из окна локального сервиса.'});
    if(request.url==='/companion/capabilities')return send(200,{protocol:'contract-companion/1',capabilities:{legal:legalEnabled,docling:!!imports,terminology:terminologyEnabled},docling:imports?.capabilities()??{configured:false,serviceReachability:'not_checked',pending:null}});
    if(request.url==='/terminology/corpus'){
      if(!terminologyEnabled)return send(503,{error:'Папка терминов не выбрана при запуске помощника.'});
      if(request.headers['transfer-encoding']||Number(request.headers['content-length']||0)>0)return send(400,{error:'Загрузка словаря не принимает документы, пути или параметры.'});
      if(active>=2)return send(429,{error:'Локальная база занята. Повторите загрузку после завершения текущей.'});
      active++;const controller=new AbortController();controllers.add(controller);const onClose=()=>{if(!response.writableEnded)controller.abort();};response.on('close',onClose);
      try{const corpus=validateTerminologyCorpus(await readTerminology({terminologyPath,signal:controller.signal}));if(controller.signal.aborted)return;const payload={protocol:'contract-terminology-bridge/1',corpus};if(Buffer.byteLength(JSON.stringify(payload))>32*1024*1024)throw Error('Terminology response too large');send(200,payload);}
      catch{send(503,{error:'Словарь не прочитан или Markdown не прошёл проверку. Проверьте карточки в выбранной папке; другой источник автоматически не загружается.'});}
      finally{response.off('close',onClose);controllers.delete(controller);active--;}return;
    }
    if(request.url.startsWith('/documents/import')){
      if(!imports)return send(503,{code:'DOCLING_UNAVAILABLE',error:'Импорт Docling не включён при запуске локального помощника.'});
      if(request.url==='/documents/import/pending')return send(200,{pending:imports.pending()});
      if(importActive)return send(409,{code:'DOCLING_BUSY',error:'Локальный импорт уже выполняется.'});
      importActive=true;const controller=new AbortController();controllers.add(controller);const onClose=()=>{if(!response.writableEnded)controller.abort();};response.on('close',onClose);
      try{
        if(request.url==='/documents/import/drain'){
          const body=await readJson(request);if(!body||Array.isArray(body)||Object.keys(body).length)throw Object.assign(new Error('Ожидался пустой объект.'),{code:'DOCLING_INPUT',status:400});
          const drained=await imports.drain();return send(200,drained);
        }
        const upload=await readUpload(request);if(controller.signal.aborted)return;
        // Keep idle socket open while the external process converts. Incoming
        // file limits/timeouts are enforced separately before streaming begins.
        request.setTimeout(0);response.setTimeout(0);
        let sentBytes=0;const write=value=>{if(response.destroyed||response.writableEnded)return;const line=JSON.stringify(value)+'\n',lineBytes=Buffer.byteLength(line);if(sentBytes+lineBytes>48*1024*1024-(value.type==='error'?0:4096))throw Object.assign(new Error('Результат импорта слишком велик для передачи без обрезки.'),{code:'DOCLING_RESPONSE_LIMIT'});if(!response.headersSent)response.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});sentBytes+=lineBytes;response.write(line);};
        try{const result=await imports.convert({...upload,signal:controller.signal,onProgress:update=>write({type:'progress',update})});if(!controller.signal.aborted)write({type:'result',...result});}
        catch(cause){if(!response.destroyed)write({type:'error',...safeImportError(cause)});}
        if(!response.destroyed)response.end();
      }catch(cause){send(cause.status||400,safeImportError(cause));}
      finally{response.off('close',onClose);controllers.delete(controller);importActive=false;}return;
    }
    if(!legalEnabled)return send(503,{error:'Правовая база не подключена при запуске помощника.'});
    if(active>=2)return send(429,{error:'Локальная база занята. Повторите проверку после завершения текущей.'});
    active++;const controller=new AbortController();controllers.add(controller);const onClose=()=>{if(!response.writableEnded)controller.abort();};response.on('close',onClose);
    try{
      let body;try{body=await readRequest(request);}catch(error){return send(400,{error:error.message});}
      const context=validateContext(await readContext(body,{vaultPath,signal:controller.signal}),body);if(controller.signal.aborted)return;
      if(body.asOf!==today())throw new Error('The current date changed while verifying the source.');
      const payload={protocol:'contract-legal-bridge/1',request:body,verifiedAt:new Date().toISOString(),context};if(Buffer.byteLength(JSON.stringify(payload))>2_000_000)throw new Error('Context exceeds transfer limit.');send(200,payload);
    }catch{send(503,{error:'Локальный MCP недоступен или база не прошла проверку. Проверьте vault и его допуск; опубликованный снимок автоматически не используется.'});}
    finally{response.off('close',onClose);controllers.delete(controller);active--;}
  });
  server.headersTimeout=10_000;server.requestTimeout=30_000;server.keepAliveTimeout=5_000;
  server.on('close',()=>{for(const controller of controllers)controller.abort();});
  server.stopCompanion=async()=>{for(const controller of controllers)controller.abort();server.close();server.closeAllConnections();await imports?.close();};
  return server;
}
