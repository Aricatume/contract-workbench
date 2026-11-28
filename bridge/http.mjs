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
async function readRequest(request) {
  if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type']||''))throw new Error('Нужен Content-Type application/json.');
  if(Number(request.headers['content-length']||0)>2048)throw new Error('Запрос слишком большой.');
  const chunks=[];let size=0;
  for await(const chunk of request){size+=chunk.length;if(size>2048)throw new Error('Запрос слишком большой.');chunks.push(chunk);}
  let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new Error('Некорректный JSON.');}
  if(!body||Array.isArray(body)||Object.keys(body).length!==3||!['task','jurisdiction','asOf'].every(k=>Object.hasOwn(body,k)))throw new Error('Разрешены только task, jurisdiction и asOf.');
  if(!['compliance','codes'].includes(body.task)||body.jurisdiction!=='RU')throw new Error('Доступны только compliance/codes для RU.');
  if(body.asOf!==today())throw new Error('Дата должна совпадать с текущей датой локального правового сервиса.');
  return body;
}

export function createLegalBridge({origin,token,vaultPath,readContext=readMcpContext}) {
  allowedOrigin(origin);
  if(!/^[a-f0-9]{64}$/.test(token))throw new Error('Pairing token must be 32 random bytes in hex.');
  if(typeof vaultPath!=='string'||!vaultPath)throw new Error('Select the local vault at startup.');
  const controllers=new Set();let active=0;
  const server=createServer(async(request,response)=>{
    const send=(status,value)=>{
      if(response.destroyed)return;
      response.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      response.end(JSON.stringify(value));
    };
    const port=server.address()?.port;
    if(!['127.0.0.1:'+port,'localhost:'+port].includes(request.headers.host))return send(403,{error:'Недопустимый адрес локального сервиса.'});
    if(request.headers.origin!==origin)return send(403,{error:'Этот origin не разрешён при запуске сервиса.'});
    response.setHeader('Access-Control-Allow-Origin',origin);
    response.setHeader('Vary','Origin');
    if(request.url!=='/legal/context')return send(404,{error:'Маршрут не найден.'});
    if(request.method==='OPTIONS'){
      const headers=(request.headers['access-control-request-headers']||'').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean);
      if(request.headers['access-control-request-method']!=='POST'||headers.some(h=>!['authorization','content-type'].includes(h)))return send(403,{error:'Этот запрос не разрешён.'});
      response.setHeader('Access-Control-Allow-Methods','POST');
      response.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');
      if(request.headers['access-control-request-private-network']==='true')response.setHeader('Access-Control-Allow-Private-Network','true');
      response.writeHead(204,{'Cache-Control':'no-store'});response.end();return;
    }
    if(request.method!=='POST')return send(405,{error:'Разрешён только POST.'});
    if(!authorized(request.headers.authorization,token))return send(401,{error:'Неверный код подключения. Возьмите код из окна локального сервиса.'});
    if(active>=2)return send(429,{error:'Локальная база занята. Повторите проверку после завершения текущей.'});
    active++;const controller=new AbortController();controllers.add(controller);
    const onClose=()=>{if(!response.writableEnded)controller.abort();};response.on('close',onClose);
    try {
      let body;try{body=await readRequest(request);}catch(error){return send(400,{error:error.message});}
      const context=validateContext(await readContext(body,{vaultPath,signal:controller.signal}),body);
      if(controller.signal.aborted)return;
      if(body.asOf!==today())throw new Error('The current date changed while verifying the source.');
      const payload={protocol:'contract-legal-bridge/1',request:body,verifiedAt:new Date().toISOString(),context};
      if(Buffer.byteLength(JSON.stringify(payload))>2_000_000)throw new Error('Context exceeds transfer limit.');
      send(200,payload);
    } catch {
      send(503,{error:'Локальный MCP недоступен или база не прошла проверку. Проверьте vault и его допуск; опубликованный снимок автоматически не используется.'});
    } finally {response.off('close',onClose);controllers.delete(controller);active--;}
  });
  server.headersTimeout=10_000;server.requestTimeout=12_000;server.keepAliveTimeout=5_000;
  server.on('close',()=>{for(const controller of controllers)controller.abort();});
  return server;
}
