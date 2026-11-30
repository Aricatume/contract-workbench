const CLOUD_BASE = 'https://openrouter.ai/api/v1';
const MAX_INPUT_BYTES = 24000;
let catalogCache = null;
export function validateSettings(input = {}) {
  if (!['ollama', 'openai', 'openrouter'].includes(input.provider)) throw new Error('Выберите локальную Ollama, локальный OpenAI-совместимый сервер или OpenRouter.');
  const model = String(input.model || '').trim();
  if (model.length > 300) throw new Error('Название модели слишком длинное.');
  if (input.provider === 'openrouter') {
    if (input.baseUrl && input.baseUrl.replace(/\/$/, '') !== CLOUD_BASE) throw new Error('Ключ OpenRouter отправляется только на openrouter.ai.');
    const apiKey = String(input.apiKey || '').trim();
    if (apiKey.length > 1000 || /[\r\n]/.test(apiKey)) throw new Error('Некорректный ключ API.');
    return { provider: 'openrouter', baseUrl: CLOUD_BASE, model, apiKey };
  }
  let base;
  try { base = new URL(input.baseUrl || (input.provider==='openai'?'http://127.0.0.1:1234/v1':'http://127.0.0.1:11434')); } catch { throw new Error('Некорректный адрес локальной модели.'); }
  const paths=input.provider==='openai'?['','/','/v1','/v1/']:['','/','/api','/api/'];
  if (!['http:', 'https:'].includes(base.protocol) || !['localhost', '127.0.0.1'].includes(base.hostname) || base.username || base.password || base.search || base.hash || !paths.includes(base.pathname)) throw new Error('Локальный сервер должен быть на этом компьютере: localhost или 127.0.0.1, без пароля и параметров URL. Для IPv6 используйте имя localhost.');
  if(input.provider==='openai'){
    const apiKey=String(input.apiKey||'').trim();if(apiKey.length>1000||/[\r\n]/.test(apiKey))throw new Error('Некорректный ключ локального API.');
    return {provider:'openai',baseUrl:base.origin+'/v1',model,apiKey};
  }
  return { provider: 'ollama', baseUrl: base.origin, model };
}

async function readResponse(response, limit) {
  const chunks = []; let bytes = 0;
  const reader = response.body.getReader();
  while (true) {
    const {done, value} = await reader.read(); if (done) break;
    bytes += value.byteLength;
    if (bytes > limit) { await reader.cancel(); throw new Error('Ответ сервиса превышает допустимый размер.'); }
    chunks.push(value);
  }
  const merged = new Uint8Array(bytes); let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder().decode(merged)); } catch { throw new Error('Сервис вернул некорректный JSON.'); }
}
async function request(settings, endpoint, {body, signal, timeoutMs = 15000, authorized = false, limit = 2000000} = {}) {
  if (signal?.aborted) throw new Error('Обработка остановлена.');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel(); else signal?.addEventListener('abort', cancel, {once:true});
  const timeout = setTimeout(cancel, timeoutMs);
  try {
    const headers = body ? {'Content-Type':'application/json'} : {};
    if (authorized) {
      if (!settings.apiKey || !(settings.provider==='openrouter'&&settings.baseUrl===CLOUD_BASE || settings.provider==='openai'&&validateSettings(settings).baseUrl===settings.baseUrl)) throw new Error('Ключ не привязан к выбранному сервису.');
      headers.Authorization = `Bearer ${settings.apiKey}`;
    }
    const response = await fetch(settings.baseUrl + endpoint, {method:body?'POST':'GET', headers, ...(body?{body:JSON.stringify(body)}:{}), mode:'cors', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal:controller.signal});
    const data = await readResponse(response, limit);
    if (!response.ok) {
      const descriptions = {401:'Ключ не принят сервисом.',402:'Сервис требует средства. Платная модель не будет выбрана автоматически.',403:'Доступ отклонён. Для Ollama проверьте разрешённый адрес сайта.',429:'Достигнут лимит сервиса. Автоматического перехода на платную модель нет.'};
      throw new Error(descriptions[response.status] || `Сервис вернул HTTP ${response.status}. ${String(data.error?.message || data.error || '').slice(0,240)}`);
    }
    if (data.error) throw new Error(`Ошибка сервиса: ${String(data.error?.message || data.error).slice(0,240)}`);
    return data;
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error('Обработка остановлена.'),{code:'MODEL_CANCELLED'});
    if (controller.signal.aborted) throw Object.assign(new Error(`Сервис не завершил запрос за ${Math.round(timeoutMs / 1000)} секунд.`),{code:'MODEL_TIMEOUT'});
    if (error instanceof TypeError) throw Object.assign(new Error(settings.provider === 'ollama' ? 'Браузер не смог обратиться к Ollama. Проверьте её запуск, разрешение браузера и OLLAMA_ORIGINS в инструкции подключения.' : settings.provider==='openai'?'Браузер не смог обратиться к локальному API. Проверьте запуск сервера, ключ и разрешённый адрес этого сайта (CORS).':'Браузер не смог обратиться к OpenRouter. Проверьте подключение и доступность сервиса.'),{code:'MODEL_NETWORK'});
    const message = String(error.message || error);
    throw new Error(settings.apiKey ? message.split(settings.apiKey).join('[ключ скрыт]') : message);
  } finally { clearTimeout(timeout); signal?.removeEventListener('abort',cancel); }
}
function isFree(model) {
  const prices = model.pricing || {};
  const zero = value => (typeof value === 'number' && Number.isFinite(value) && value === 0) ||
    (typeof value === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()) && Number(value) === 0);
  return typeof model.id === 'string' && (model.id.endsWith(':free') || model.id === 'openrouter/free') &&
    ['prompt','completion'].every(k => zero(prices[k])) &&
    ['request','image','web_search','internal_reasoning','input_cache_read','input_cache_write'].every(k => prices[k] === undefined || zero(prices[k])) &&
    Number(model.context_length) >= 32768 && (!model.architecture?.output_modalities || model.architecture.output_modalities.includes('text'));
}
async function cloudCatalog(settings, signal, refresh = false) {
  if (!refresh && catalogCache && Date.now() - catalogCache.at < 300000) return catalogCache.models;
  const data = await request(settings, '/models', {signal, limit:8000000});
  if (!Array.isArray(data.data)) throw new Error('Сервис не вернул каталог моделей.');
  const models = data.data.filter(isFree);
  catalogCache = {at:Date.now(), models};
  return models;
}
export async function listModels(input, {signal} = {}) {
  const settings = validateSettings(input);
  if(settings.provider==='openai'){
    const data=await request(settings,'/models',{signal,authorized:Boolean(settings.apiKey)});
    if(!Array.isArray(data.data))throw new Error('Локальный API не вернул список моделей.');
    return data.data.filter(m=>typeof m.id==='string'&&m.id.length>0&&m.id.length<300).map(m=>({id:m.id,name:m.id}));
  }
  if (settings.provider === 'openrouter') {
    if (!settings.apiKey) throw new Error('Введите свой ключ OpenRouter.');
    await request(settings, '/key', {signal, authorized:true});
    return (await cloudCatalog(settings, signal, true)).map(m => ({id:m.id,name:m.name || m.id,free:true,contextLength:m.context_length}));
  }
  const data = await request(settings, '/api/tags', {signal});
  if (!Array.isArray(data.models)) throw new Error('Ollama не вернула список установленных моделей.');
  // Explicit metadata must support text generation; legacy tags without a
  // capabilities array remain selectable. Remote aliases are never local.
  return data.models.filter(m => m && typeof m.name === 'string' && m.name.length < 300 && !m.name.includes(':cloud') && !m.remote_host && !m.remote_model && (!Array.isArray(m.capabilities) || m.capabilities.includes('completion')))
    .map(m=>({id:m.name,name:m.name,...(Array.isArray(m.capabilities)?{capabilities:[...m.capabilities]}:{})}));
}
const clock=()=>performance.now();
const metricNumber=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
function freezeMetrics(value){if(value&&typeof value==='object'){Object.values(value).forEach(freezeMetrics);Object.freeze(value);}return value;}
/** Optional diagnostic observer receives numeric measurements and effective
 * controls only. It never receives source text, credentials or raw responses. */
export async function complete(input, messages, {signal, maxTokens=6000, responseFormat, thinking=false,onMetrics} = {}) {
  const started=clock(),metrics={protocol:'model-call-metrics/1',status:'failed',stage:'preflight'};
  const catalogCall=async action=>{metrics.stage='catalog';const at=clock();try{return await action();}finally{metrics.catalogWallMs=clock()-at;}};
  try {
  const settings = validateSettings(input);
  metrics.provider=settings.provider;metrics.model=settings.model;
  const schema=responseFormat&&typeof responseFormat==='object'?responseFormat:null;
  if(schema&&(Array.isArray(schema)||schema.type!=='object'||new TextEncoder().encode(JSON.stringify(schema)).length>24000))throw new Error('Некорректная или слишком большая схема ответа модели.');
  if(schema&&settings.provider==='openrouter')throw new Error('Этот структурный разбор требует локального сервера модели.');
  if (!settings.model) throw new Error('Выберите модель.');
  if (new TextEncoder().encode(JSON.stringify(messages)).length > MAX_INPUT_BYTES) throw new Error('Контекст превышает 24 000 байт UTF-8. Текст не обрезался; сократите указания или разделите документ.');
  const tokenLimit = Number.isFinite(maxTokens) ? Math.max(128,Math.min(6000,Math.floor(maxTokens))) : 6000;
  let body;
  if (settings.provider === 'ollama') {
    if (settings.model.includes(':cloud')) throw new Error('Выберите установленную локальную модель.');
    const installed = await catalogCall(()=>listModels(settings, {signal}));
    const selected=installed.find(model => model.id === settings.model);
    if (!selected) throw new Error('Выбранная модель больше не найдена среди локальных текстовых моделей Ollama. Обновите список и выберите установленную модель с генерацией текста.');
    const capabilitiesKnown=Array.isArray(selected.capabilities),supportsThinking=selected.capabilities?.includes('thinking');
    if(thinking===true&&capabilitiesKnown&&!supportsThinking)throw new Error('Выбранная модель не поддерживает отдельный режим рассуждения (thinking).');
    body={model:settings.model,messages,stream:false,keep_alive:'2m',options:{temperature:0.1,presence_penalty:0,frequency_penalty:0,repeat_penalty:1,num_ctx:32768,num_predict:tokenLimit}};
    // Some completion-only models reject even think:false. Preserve the legacy
    // request shape only when tags do not declare capabilities.
    if(!capabilitiesKnown||supportsThinking)body.think=thinking===true;
    if (schema) body.format=schema;
    else if (responseFormat==='json') body.format='json';
  } else if(settings.provider==='openai'){
    if(thinking)throw new Error('Отдельный режим рассуждения доступен только через Ollama.');
    body={model:settings.model,messages,stream:false,temperature:0.1,presence_penalty:0,frequency_penalty:0,max_tokens:tokenLimit};
    if(schema)body.response_format={type:'json_schema',json_schema:{name:'contract_structure',strict:true,schema}};
    else if(responseFormat==='json')body.response_format={type:'json_object'};
  } else {
    if (!settings.apiKey) throw new Error('Введите свой ключ OpenRouter.');
    if (!(settings.model.endsWith(':free') || settings.model === 'openrouter/free')) throw new Error('В этой версии доступны только бесплатные варианты OpenRouter.');
    const model = (await catalogCall(()=>cloudCatalog(settings,signal))).find(m=>m.id===settings.model);
    if (!model) throw new Error('Модель отсутствует в актуальном бесплатном каталоге с контекстом не менее 32k. Обновите список.');
    body={model:settings.model,messages,stream:false,temperature:0.1,max_tokens:Math.min(tokenLimit,model.top_provider?.max_completion_tokens || tokenLimit),provider:{allow_fallbacks:false}};
    if (responseFormat==='json' && model.supported_parameters?.includes('response_format')) body.response_format={type:'json_object'};
  }
  metrics.request={messagesBytes:new TextEncoder().encode(JSON.stringify(messages)).length,bodyBytes:new TextEncoder().encode(JSON.stringify(body)).length,stream:body.stream,maxTokens:body.options?.num_predict??body.max_tokens,temperature:body.options?.temperature??body.temperature,requestedThinking:thinking===true,sentThinking:Object.hasOwn(body,'think')?body.think:null,...(body.options?.num_ctx!==undefined?{contextTokens:body.options.num_ctx}:{}),...(body.keep_alive!==undefined?{keepAlive:body.keep_alive}:{})};
  metrics.stage='chat';const chatStarted=clock();let data;
  try{data=await request(settings, settings.provider==='ollama'?'/api/chat':'/chat/completions',{body,signal,timeoutMs:300000,authorized:settings.provider==='openrouter'||settings.provider==='openai'&&Boolean(settings.apiKey)});}
  finally{metrics.chatWallMs=clock()-chatStarted;}
  metrics.stage='response-validation';
  const finish = settings.provider==='ollama'?data.done_reason:data.choices?.[0]?.finish_reason;
  metrics.response={...(typeof data.done==='boolean'?{done:data.done}:{}),...(['stop','length','max_tokens','load','unload','tool_calls','content_filter'].includes(finish)?{finishReason:finish}:finish===undefined?{}:{unrecognizedFinishReason:true})};
  if(settings.provider==='ollama'){
    const server=Object.fromEntries(['total_duration','load_duration','prompt_eval_duration','eval_duration','prompt_eval_count','prompt_eval_cached_count','eval_count'].filter(key=>metricNumber(data[key])).map(key=>[key,data[key]]));
    if(Object.keys(server).length)metrics.server={durationUnit:'nanoseconds',...server};
    if(typeof data.message?.thinking==='string')metrics.response.thinkingCharacters=data.message.thinking.length;
  }
  const rawContent=settings.provider==='ollama'?data.message?.content:data.choices?.[0]?.message?.content;
  if(typeof rawContent==='string')metrics.response.contentCharacters=rawContent.length;
  if (['length','max_tokens'].includes(finish)) throw new Error('Модель достигла лимита ответа. Обрезанный результат не принят как готовый.');
  if (settings.provider==='ollama'?data.done!==true:finish!=='stop') throw new Error('Модель не подтвердила завершение текстового ответа.');
  const content = settings.provider==='ollama'?data.message?.content:data.choices?.[0]?.message?.content;
  if (typeof content!=='string'||!content.trim()) throw new Error('Модель вернула пустой ответ.');
  if (/<think>/i.test(content)&&!/<\/think>/i.test(content)) throw new Error('Модель не завершила итоговый ответ.');
  const text=content.replace(/<think>[\s\S]*?<\/think>/gi,'').trim();
  if (!text) throw new Error('Модель не вернула итоговый ответ.');
  metrics.status='completed';return text;
  } catch(error) {
    metrics.status=signal?.aborted?'cancelled':'failed';
    metrics.errorKind=signal?.aborted?'cancelled':({MODEL_CANCELLED:'cancelled',MODEL_TIMEOUT:'timeout',MODEL_NETWORK:'network'})[error.code]||(metrics.stage==='response-validation'?'response-validation':metrics.stage==='preflight'?'preflight':'request');
    throw error;
  } finally {
    metrics.completeWallMs=clock()-started;
    if(typeof onMetrics==='function')try{const observed=onMetrics(freezeMetrics(metrics));if(observed&&typeof observed.then==='function')Promise.resolve(observed).catch(()=>{});}catch{/* Diagnostics must not change a translation result or error. */}
  }
}
