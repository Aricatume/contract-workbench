import {today,validateContext} from './legal-runtime/corpus.js';

const MAX_BYTES=2_000_000;
export const DEFAULT_LEGAL_BRIDGE='http://127.0.0.1:4381';
export function validateLocalLegalSettings({baseUrl=DEFAULT_LEGAL_BRIDGE,token=''}={}){
  let url;
  try{url=new URL(baseUrl);}catch{throw Error('Укажите адрес локального помощника.');}
  if(!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost'].includes(url.hostname)||url.username||url.password||url.search||url.hash||!['','/'].includes(url.pathname))throw Error('Помощник должен быть на localhost или 127.0.0.1, без пути и параметров адреса.');
  if(typeof token!=='string'||!/^[a-f0-9]{64}$/i.test(token.trim()))throw Error('Вставьте токен подключения из окна локального помощника: 64 шестнадцатеричных символа.');
  return {baseUrl:url.origin,token:token.trim()};
}
async function readBounded(response){
  const length=Number(response.headers.get('content-length'));
  if(Number.isFinite(length)&&length>MAX_BYTES){await response.body?.cancel();throw Error('Ответ локального помощника превышает 2 МБ.');}
  if(!response.body)throw Error('Локальный помощник вернул пустой ответ.');
  const reader=response.body.getReader(),chunks=[];let total=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>MAX_BYTES){await reader.cancel();throw Error('Ответ локального помощника превышает 2 МБ.');}chunks.push(value);}
  }finally{reader.releaseLock();}
  const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  try{return JSON.parse(new TextDecoder().decode(bytes));}catch{throw Error('Локальный помощник вернул некорректный JSON.');}
}
export async function fetchLocalLegalContext(settings,request,{signal,fetchFn=globalThis.fetch}={}){
  const config=validateLocalLegalSettings(settings);
  if(!['compliance','codes'].includes(request.task)||request.jurisdiction!=='RU'||request.asOf!==today())throw Error('Локальная база доступна для проверки норм и кодов РФ на сегодняшнюю дату.');
  const body={task:request.task,jurisdiction:request.jurisdiction,asOf:request.asOf};
  const requestSignal=AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(20_000)]);
  let response;
  try{response=await fetchFn(config.baseUrl+'/legal/context',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+config.token},body:JSON.stringify(body),mode:'cors',credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',signal:requestSignal});}
  catch(error){if(signal?.aborted)throw new DOMException('Запрос отменён.','AbortError');throw Error('Не удалось обратиться к локальному помощнику. Проверьте его запуск, разрешение браузера и адрес сайта в настройках помощника. Опубликованный снимок не подставлялся.');}
  // Never display arbitrary server text: it can echo credentials or other request data.
  if(!response.ok){await response.body?.cancel();const messages={400:'Помощник отклонил дату или параметры запроса. Проверьте дату устройства.',401:'Токен не принят. Скопируйте действующий токен из окна помощника.',403:'Помощник не разрешил доступ этому сайту. Проверьте разрешённый origin.',503:'Локальный MCP недоступен или его данные не прошли проверку.'};throw Error((messages[response.status]||'Локальный помощник вернул ошибку.')+' Опубликованный снимок не подставлялся.');}
  const payload=await readBounded(response);
  if(signal?.aborted)throw new DOMException('Запрос отменён.','AbortError');
  if(payload?.protocol!=='contract-legal-bridge/1'||!payload.request||Object.keys(payload.request).length!==3||Object.keys(body).some(key=>payload.request[key]!==body[key])||typeof payload.verifiedAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(payload.verifiedAt)||!Number.isFinite(Date.parse(payload.verifiedAt)))throw Error('Ответ помощника не соответствует запросу или протоколу.');
  const canonicalTime=payload.verifiedAt.replace(/(?:\.(\d{1,3}))?Z$/,(_,fraction)=>'.'+(fraction||'').padEnd(3,'0')+'Z');
  if(new Date(payload.verifiedAt).toISOString()!==canonicalTime)throw Error('Помощник вернул некорректную дату проверки.');
  let context;
  try{context=validateContext(payload.context,body);}catch{throw Error('Правовой контекст локального помощника не прошёл проверку.');}
  return {...context,legalSource:{mode:'local',baseUrl:config.baseUrl,verifiedAt:payload.verifiedAt,corpusVersion:context.corpusVersion}};
}
