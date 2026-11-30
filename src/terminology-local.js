import {validateTerminologyCorpus} from '../core/terminology-corpus.js';

export async function loadLocalTerminology({baseUrl,token,signal,fetchFn=fetch}){
  let url;try{url=new URL(baseUrl);}catch{throw Error('Укажите адрес локального помощника.');}
  if(!['http:','https:'].includes(url.protocol)||!['localhost','127.0.0.1'].includes(url.hostname)||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error('Словарь читается только через локальный помощник на localhost или 127.0.0.1.');
  if(typeof token!=='string'||!/^[a-f0-9]{64}$/i.test(token.trim()))throw Error('Введите текущий код подключения из окна помощника.');
  let response;try{response=await fetchFn(url.origin+'/terminology/corpus',{method:'GET',headers:{Authorization:'Bearer '+token.trim()},signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(20000)]),mode:'cors',credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'});}catch(error){if(signal?.aborted)throw error;throw Error('Локальный словарь недоступен. Проверьте помощник и разрешение браузера на локальную сеть.');}
  if(!response.ok)throw Error(response.status===401?'Неверный код подключения.':response.status===404||response.status===503?'Словарь недоступен: помощник должен быть запущен с папкой --terminology, а карточки должны читаться без ошибок.':'Не удалось загрузить словарь из локального Obsidian.');
  const reader=response.body.getReader(),parts=[];let size=0;
  try{for(;;){signal?.throwIfAborted();const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>32*1024*1024)throw Error('Словарь превышает 32 МБ при передаче.');parts.push(value);}}finally{await reader.cancel().catch(()=>{});}
  const bytes=new Uint8Array(size);let at=0;for(const part of parts){bytes.set(part,at);at+=part.length;}
  let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw Error('Помощник вернул некорректный снимок словаря.');}
  if(payload?.protocol!=='contract-terminology-bridge/1')throw Error('Неизвестный протокол словаря.');
  return validateTerminologyCorpus(payload.corpus);
}

export function mountLocalTerminology({container,isBusy=()=>false,setBusy=()=>{},onCorpus,onError=()=>{}}){
  const doc=container.ownerDocument,make=(tag,text)=>{const el=doc.createElement(tag);if(text)el.textContent=text;return el;};
  const details=make('details'),summary=make('summary','Загрузить словарь из локального Obsidian'),help=make('p','Помощник читает выбранную при запуске папку Markdown через MCP. Повторная загрузка снимает прежний выбор карточек. Код остаётся только в памяти до загрузки.');help.className='field-hint';
  const url=make('input');url.value='http://127.0.0.1:4381';url.id='terminology-local-url';
  const token=make('input');token.type='password';token.autocomplete='off';token.id='terminology-local-token';
  const field=(text,input)=>{const label=make('label',text);label.className='field';label.append(input);return label;};
  const button=make('button','Загрузить карточки');button.type='button';button.className='button quiet';
  const status=make('p');status.className='field-hint';status.setAttribute('role','status');let active=false;
  details.append(summary,help,field('Адрес помощника для словаря',url),field('Код подключения словаря',token),button,status);container.append(details);
  for(const event of ['input','change'])url.addEventListener(event,()=>{token.value='';status.textContent='Адрес изменён. Введите код подключения именно этого помощника.';});
  const sync=()=>{for(const el of [url,token,button])el.disabled=active||isBusy();};
  button.addEventListener('click',async()=>{if(active||isBusy())return;active=true;setBusy(true);sync();status.textContent='Читаем Markdown из локального Obsidian…';const key=token.value;token.value='';try{const corpus=await loadLocalTerminology({baseUrl:url.value,token:key});setBusy(false);onCorpus(corpus);status.textContent=`Загружено карточек: ${corpus.cards.length}. Выберите нужные для текущего договора.`;}catch(error){status.textContent=error.message;onError(error.message);}finally{token.value='';active=false;setBusy(false);sync();}});
  return {sync};
}
