import {createHash} from 'node:crypto';
import {protectTranslationText,restoreTranslationText,translationTokenPattern} from './translation-protection.js';
import {validateTableTranslation} from './table-translation.js';
import {sourceArtifactState} from './source-artifacts.js';
import {validateRequestTerminology} from './terminology-request.js';

// Bump when output admission/protection changes. Exact request fingerprints also
// detect prompt/context/options changes; neither a hash nor this label proves authorship.
export const TRANSLATION_PIPELINE_VERSION='translation-pipeline/2026-11-30.focused-v1';
const PROTOCOL='translation-checkpoint/1',MAX_BYTES=48000000;
const LANGUAGES=new Set(['ru','en','zh','de','fr','es','tr','vi','ar','pt','it','ja','ko']);
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const clone=x=>JSON.parse(JSON.stringify(x));
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':object(x)?'{'+Object.keys(x).filter(k=>x[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const hash=x=>createHash('sha256').update(typeof x==='string'?x:canonical(x)).digest('hex');
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==='string'&&x.length>0&&x.length<=200;
const same=(a,b)=>canonical(a)===canonical(b);
// Only generated token identifiers vary between invocations. Preserve token
// repetition/ordering while comparing requests; keep the actual SHA separately.
function normalizeTokens(text){const seen=new Map();return text.replace(translationTokenPattern(),token=>{if(!seen.has(token))seen.set(token,'__CW_'+token.slice(5).split('_')[0]+'_0000000000_'+String(seen.size+1).padStart(3,'0')+'__');return seen.get(token);});}
const encodeProtection=p=>({...p,protectedValues:p.protectedValues.map(({token,...value})=>({...value,marker:token}))});
const decodeProtection=p=>({...p,protectedValues:p.protectedValues.map(({marker,...value})=>({...value,token:marker}))});
const requestEquivalent=(a,b)=>a.length===b.length&&a.every((v,i)=>v.replayMessagesSha256===b[i].replayMessagesSha256&&v.optionsSha256===b[i].optionsSha256&&v.messagesBytes===b[i].messagesBytes);
const fail=(message,code='TRANSLATION_CHECKPOINT_BINDING')=>{throw Object.assign(new Error(message),{code});};
const check=(test,message,code)=>{if(!test)fail(message,code);};
const ownKeys=(x,required,optional=[])=>object(x)&&required.every(k=>Object.hasOwn(x,k))&&Object.keys(x).every(k=>required.includes(k)||optional.includes(k));
export const translationPairKey=(documentId,clauseId,language)=>JSON.stringify([documentId,clauseId,language]);
const rowKey=(documentId,clauseId)=>JSON.stringify([documentId,clauseId]);
const warningArray=x=>Array.isArray(x)&&x.length<=3000&&x.every(v=>typeof v==='string'&&v.length<=10000);
const legacyNotice='Сохранённые переводы остаются черновиком. Исторические prompt и версия проверки для части ответов не установлены; для повторного использования требуется явный выбор.';

function requestSnapshot(request){
 check(object(request)&&request.task==='translate'&&Array.isArray(request.targetLanguages)&&request.targetLanguages.length>=1&&request.targetLanguages.length<=2&&new Set(request.targetLanguages).size===request.targetLanguages.length&&request.targetLanguages.every(l=>LANGUAGES.has(l)),'Повреждены языки продолжения перевода.');
 validateRequestTerminology(request);
 check(object(request.settings)&&['ollama','openai','openrouter'].includes(request.settings.provider)&&typeof request.settings.baseUrl==='string'&&typeof request.settings.model==='string'&&request.settings.model.trim(),'Для продолжения нужны сохранённые provider, адрес и модель.','TRANSLATION_CONTINUATION_SETTINGS');
 const selected=['task','documentIds','targetLanguages','instructions','partyRole','jurisdiction','dealFacts','editPlan','clauseIds','glossary','terminology','baseDocumentId'];
 return {...Object.fromEntries(selected.filter(k=>request[k]!==undefined).map(k=>[k,clone(request[k])])),settings:{provider:request.settings.provider,baseUrl:request.settings.baseUrl,model:request.settings.model}};
}
function sources(documents){
 check(Array.isArray(documents)&&documents.length>0&&documents.length<=5,'Нет сохранённого источника перевода.');
 const documentsById=new Map(),clauses=new Map(),tables=new Set();let count=0;
 for(const document of documents){
  check(object(document)&&id(document.id)&&!documentsById.has(document.id)&&Array.isArray(document.clauses)&&document.clauses.length>0&&document.clauses.length<=600,'Повреждён снимок исходного документа.');documentsById.set(document.id,document);
  const state=document.sourceArtifacts!==undefined?sourceArtifactState(document):null;
  for(const clause of document.clauses){
   const key=rowKey(document.id,clause.id);check(id(clause.id)&&!clauses.has(key)&&typeof clause.text==='string','Повреждены исходные пункты продолжения.');clauses.set(key,{document,clause});count++;
   if(clause.kind==='table'||clause.table||clause.sourceEvidence?.nodeRef?.startsWith('#/tables/')||clause.sourceLineage?.spans?.some(s=>state?.views.get(s.viewId)?.sourceEvidence?.nodeRef?.startsWith('#/tables/')))tables.add(key);
  }
 }
 return {documentsById,clauses,tables,count,sourceSha256:hash(documents)};
}
function binding(documents,request,source=sources(documents)){
 const captured=requestSnapshot(request);
 if(captured.documentIds!==undefined)check(Array.isArray(captured.documentIds)&&captured.documentIds.length===documents.length&&new Set(captured.documentIds).size===documents.length&&captured.documentIds.every(v=>source.documentsById.has(v)),'Продолжение ссылается на другой источник.');
 return {source,request:captured,sourceSha256:source.sourceSha256,requestSha256:hash(captured)};
}
function sealed(value){const copy=clone(value);delete copy.checkpointSha256;return {...copy,checkpointSha256:hash(copy)};}
function validateTranslation(entry,source,request){
 const found=source.clauses.get(rowKey(entry.documentId,entry.clauseId));check(found&&request.targetLanguages.includes(entry.language),'Checkpoint относится к неизвестному пункту или языку.');
 const {document,clause}=found,t=entry.translation;
 check(entry.sourceTextSha256===hash(clause.text)&&ownKeys(t,['language','text'],['tableTranslation','appliedGlossary'])&&t.language===entry.language&&typeof t.text==='string'&&t.text.length<=180000&&!t.text.includes('\0')&&warningArray(entry.warnings),'Checkpoint не соответствует исходнику или тексту ответа.');
 if(source.tables.has(rowKey(document.id,clause.id))){
  check(t.tableTranslation!==undefined,'Сохранённый табличный ответ не содержит полной карты ячеек.');
  try{validateTableTranslation(document,clause,t,{request});}catch(error){throw Object.assign(new Error('Табличный ответ нельзя повторно использовать без исправления: '+error.message),{code:'TRANSLATION_CONTINUATION_TABLE'});}
  check(!Object.hasOwn(entry,'rawText')&&!Object.hasOwn(entry,'protection'),'К полной карте таблицы прикреплён чужой текстовый ответ.');
  if(entry.origin.kind==='generated')check(entry.origin.requests.length===t.tableTranslation.diagnostics.plannedCalls,'Количество запросов checkpoint не соответствует завершённой таблице.');
 }else{
  check(!Object.hasOwn(t,'tableTranslation')&&t.text.trim(),'Пустой или чужой формат текстового перевода.');
  if(entry.origin.kind==='generated'){
   check(typeof entry.rawText==='string'&&entry.rawText.length<=200000,'Не сохранён исходный ответ текстового перевода.');
   const protectedText=protectTranslationText(clause.text,clause.kind,request.glossary||[],entry.language);
   check(entry.origin.requests.length===1&&object(entry.protection)&&normalizeTokens(canonical(entry.protection))===normalizeTokens(canonical(encodeProtection(protectedText))),'Сохранённая защита не воспроизводится из точного исходника и словаря.');
   check(restoreTranslationText(entry.rawText,decodeProtection(entry.protection))===t.text,'Ответ не воспроизводит сохранённый перевод после восстановления защищённых значений.');
   const terms=protectedText.protectedValues.filter(v=>v.kind==='TERM').map(v=>({source:v.originalValue,target:v.value}));
   check(terms.length?same(t.appliedGlossary,terms):t.appliedGlossary===undefined,'Сохранённая привязка словаря не совпадает с запросом.');
  }
 }
}
export function translationRequestFingerprint(messages,options={}){
 const actual={maxTokens:options.maxTokens??6000,thinking:options.thinking??false,...(options.responseFormat!==undefined?{responseFormat:options.responseFormat}:{})};
 return {messagesSha256:hash(JSON.stringify(messages)),replayMessagesSha256:hash(normalizeTokens(JSON.stringify(messages))),tokenNormalization:'generated-token-identifiers/1',optionsSha256:hash(actual),options:clone(actual),messagesBytes:new TextEncoder().encode(JSON.stringify(messages)).length};
}
function validFingerprint(x){return ownKeys(x,['messagesSha256','replayMessagesSha256','tokenNormalization','optionsSha256','options','messagesBytes'])&&digest(x.messagesSha256)&&digest(x.replayMessagesSha256)&&x.tokenNormalization==='generated-token-identifiers/1'&&digest(x.optionsSha256)&&ownKeys(x.options,['maxTokens','thinking'],['responseFormat'])&&Number.isInteger(x.options.maxTokens)&&x.options.maxTokens>=128&&x.options.maxTokens<=6000&&typeof x.options.thinking==='boolean'&&x.optionsSha256===hash(x.options)&&Number.isInteger(x.messagesBytes)&&x.messagesBytes>=0&&x.messagesBytes<=24000;}
function validateEntry(entry,b){
 check(ownKeys(entry,['documentId','clauseId','language','resultId','sourceTextSha256','translation','warnings','origin'],['rawText','protection'])&&id(entry.resultId)&&object(entry.origin),'Повреждена запись языкового checkpoint.');
 const o=entry.origin;
 if(o.kind==='generated'){
  check(ownKeys(o,['kind','jobId','pipelineVersion','requests'])&&id(o.jobId)&&typeof o.pipelineVersion==='string'&&o.pipelineVersion.length<=100&&Array.isArray(o.requests)&&o.requests.length<=1200&&o.requests.every(validFingerprint),'Повреждена привязка фактических запросов перевода.');
 }else check(ownKeys(o,['kind','jobId','resultId','historicalPromptEstablished'])&&o.kind==='legacy-explicit'&&id(o.jobId)&&o.resultId===entry.resultId&&o.historicalPromptEstablished===false&&!Object.hasOwn(entry,'rawText')&&!Object.hasOwn(entry,'protection'),'Повреждены сведения исторического перевода.');
 validateTranslation(entry,b.source,b.request);
}
function verifyCheckpoint(checkpoint,b,jobId){
 check(ownKeys(checkpoint,['protocol','jobId','sourceSha256','requestSha256','pipelineVersion','entries','checkpointSha256'])&&checkpoint.protocol===PROTOCOL&&checkpoint.jobId===jobId&&checkpoint.sourceSha256===b.sourceSha256&&checkpoint.requestSha256===b.requestSha256&&typeof checkpoint.pipelineVersion==='string'&&checkpoint.pipelineVersion.length<=100&&Array.isArray(checkpoint.entries)&&checkpoint.entries.length<=b.source.count*b.request.targetLanguages.length,'Checkpoint связан с другим заданием, источником или параметрами.');
 const unsigned={...checkpoint};delete unsigned.checkpointSha256;
 check(hash(unsigned)===checkpoint.checkpointSha256&&new TextEncoder().encode(JSON.stringify(checkpoint)).length<=MAX_BYTES,'Повреждён или слишком велик checkpoint перевода.');
 const seen=new Set(),rowIds=new Map(),idRows=new Map();
 for(const entry of checkpoint.entries){
  const key=translationPairKey(entry.documentId,entry.clauseId,entry.language),row=rowKey(entry.documentId,entry.clauseId);
  check(!seen.has(key)&&(!rowIds.has(row)||rowIds.get(row)===entry.resultId)&&(!idRows.has(entry.resultId)||idRows.get(entry.resultId)===row),'Повторный язык или конфликт идентификаторов checkpoint.');seen.add(key);rowIds.set(row,entry.resultId);idRows.set(entry.resultId,row);validateEntry(entry,b);
 }
 return checkpoint;
}
export function validateTranslationCheckpoint(job){
 if(job.translationCheckpoint===undefined){check(job.translationContinuation===undefined,'Продолжение не содержит checkpoint.');return null;}
 check(job.task==='translate'&&id(job.id),'Checkpoint прикреплён к другой задаче.');
 const b=binding(job.documents,job.request),cp=verifyCheckpoint(job.translationCheckpoint,b,job.id),byKey=new Map(cp.entries.map(e=>[translationPairKey(e.documentId,e.clauseId,e.language),e]));
 const seen=new Set();check(Array.isArray(job.results),'Не сохранены строки checkpoint.');
 for(const result of job.results){
  check(object(result)&&Array.isArray(result.translations)&&result.translations.length>0,'Строка checkpoint не содержит перевода.');
  const found=b.source.clauses.get(rowKey(result.documentId,result.clauseId));check(found&&result.source===found.clause.text&&warningArray(result.warnings||[]),'Строка checkpoint не соответствует исходнику.');
  for(const translation of result.translations){
   const key=translationPairKey(result.documentId,result.clauseId,translation.language),entry=byKey.get(key);
   check(entry&&!seen.has(key)&&entry.resultId===result.id&&same(entry.translation,translation)&&entry.warnings.every(w=>(result.warnings||[]).includes(w)),'Строка перевода расходится с сохранённым языковым checkpoint.');seen.add(key);
  }
 }
 check(seen.size===byKey.size,'Checkpoint содержит языковой ответ без сохранённой строки.');
 if(job.status==='completed')check(seen.size===b.source.count*b.request.targetLanguages.length,'Завершённый перевод не покрывает все пункты и языки.');
 check(!cp.entries.some(e=>e.origin.kind==='legacy-explicit')||job.translationContinuation!==undefined,'Исторический checkpoint не содержит явной связи продолжения.');
 if(job.translationContinuation!==undefined){
  const c=job.translationContinuation;
  check(ownKeys(c,['protocol','parentJobId','parentJobSha256','rootJobId','rootJobSha256','generation','legacyReuseAcknowledged','historicalPromptEstablished','sourcePolicy'])&&c.protocol==='translation-continuation/1'&&id(c.parentJobId)&&c.parentJobId!==job.id&&id(c.rootJobId)&&digest(c.parentJobSha256)&&digest(c.rootJobSha256)&&Number.isInteger(c.generation)&&c.generation>=1&&c.generation<=1000&&typeof c.legacyReuseAcknowledged==='boolean'&&c.historicalPromptEstablished===false&&c.sourcePolicy==='same_source_request_settings','Повреждена связь продолжения с исходной обработкой.');
  check(!cp.entries.some(e=>e.origin.kind==='legacy-explicit')||c.legacyReuseAcknowledged,'Исторические ответы использованы без явного решения.');
 }
 return cp;
}
export function createTranslationCheckpoint({jobId,documents,request}){
 const b=binding(documents,request);check(id(jobId),'Не задан идентификатор обработки.');
 return sealed({protocol:PROTOCOL,jobId,sourceSha256:b.sourceSha256,requestSha256:b.requestSha256,pipelineVersion:TRANSLATION_PIPELINE_VERSION,entries:[]});
}
/** Invocation-owned state: no cache shared between mutable jobs/documents. */
export function openTranslationCheckpoint({job,documents,request}){
 check(!['failed','cancelled','completed'].includes(job.status),'Создайте новый запуск явного продолжения; исходное завершённое задание не запускается повторно.','TRANSLATION_CONTINUATION_STATUS');
 const b=binding(documents,request);
 check(job.translationCheckpoint||!job.results?.length,'Для сохранённых результатов создайте явное продолжение.','TRANSLATION_CONTINUATION_CONFIRM');
 let checkpoint=job.translationCheckpoint?clone(validateTranslationCheckpoint({...job,task:'translate',documents,request})):createTranslationCheckpoint({jobId:job.id,documents,request});
 check(checkpoint.pipelineVersion===TRANSLATION_PIPELINE_VERSION,'Версия pipeline изменилась. Автоматическое продолжение этого checkpoint недоступно.','TRANSLATION_CONTINUATION_PIPELINE');
 const entries=new Map(checkpoint.entries.map(e=>[translationPairKey(e.documentId,e.clauseId,e.language),e]));
 return {
  get(documentId,clauseId,language,requests){
   const entry=entries.get(translationPairKey(documentId,clauseId,language));
   check(hash(documents)===b.sourceSha256&&hash(requestSnapshot(request))===b.requestSha256,'Источник или параметры изменились во время продолжения.');
   if(!entry)return null;
   if(entry.origin.kind==='generated')check(entry.origin.pipelineVersion===TRANSLATION_PIPELINE_VERSION&&requestEquivalent(entry.origin.requests,requests),'Фактический prompt или параметры ответа изменились. Сохранённый ответ не переиспользован.','TRANSLATION_CONTINUATION_REQUEST');
   return clone(entry);
  },
  record({document,clause,language,resultId,translation,warnings,rawText,protection,requests}){
   check(hash(documents)===b.sourceSha256&&hash(requestSnapshot(request))===b.requestSha256,'Источник или параметры изменились во время перевода.');
   const key=translationPairKey(document.id,clause.id,language);check(!entries.has(key),'Языковой checkpoint уже сохранён.');
   const entry={documentId:document.id,clauseId:clause.id,language,resultId,sourceTextSha256:hash(clause.text),translation:clone(translation),warnings:clone(warnings),origin:{kind:'generated',jobId:job.id,pipelineVersion:TRANSLATION_PIPELINE_VERSION,requests:clone(requests)},...(rawText!==undefined?{rawText,protection:clone(encodeProtection(protection))}:{})};
   validateEntry(entry,b);entries.set(key,entry);checkpoint=sealed({...checkpoint,entries:[...entries.values()]});check(new TextEncoder().encode(JSON.stringify(checkpoint)).length<=MAX_BYTES,'Checkpoint превышает предел размера.');return clone(checkpoint);
  },
  snapshot(){return clone(checkpoint);},
  get readyPairs(){return entries.size;},
  get totalPairs(){return b.source.count*b.request.targetLanguages.length;}
 };
}
function continuationState(sourceJob){
 check(object(sourceJob)&&sourceJob.task==='translate'&&['failed','cancelled'].includes(sourceJob.status)&&id(sourceJob.id),'Продолжить можно только прерванный или ошибочный перевод.','TRANSLATION_CONTINUATION_STATUS');
 check(sourceJob.translationReview==null,'У прерванного задания обнаружена несовместимая история операторской редакции. Продолжение не создано.');
 const b=binding(sourceJob.documents,sourceJob.request);check(Array.isArray(sourceJob.results),'Нет сохранённых результатов перевода.');
 let checkpoint,legacyPairs=0;
 if(sourceJob.translationCheckpoint){checkpoint=clone(validateTranslationCheckpoint(sourceJob));legacyPairs=checkpoint.entries.filter(e=>e.origin.kind==='legacy-explicit').length;}
 else{
  checkpoint=createTranslationCheckpoint({jobId:sourceJob.id,documents:sourceJob.documents,request:sourceJob.request});
  const entries=[];const seenRows=new Set(),seenPairs=new Set(),resultIds=new Set();
  for(const result of sourceJob.results){
   const found=b.source.clauses.get(rowKey(result.documentId,result.clauseId));check(found&&result.source===found.clause.text&&id(result.id)&&!resultIds.has(result.id)&&!seenRows.has(rowKey(result.documentId,result.clauseId))&&Array.isArray(result.translations)&&result.translations.length>0&&warningArray(result.warnings||[]),'Исторический результат не соответствует исходнику.');seenRows.add(rowKey(result.documentId,result.clauseId));resultIds.add(result.id);
   for(const t of result.translations){
    const key=translationPairKey(result.documentId,result.clauseId,t.language);check(!seenPairs.has(key),'Исторический язык повторён.');seenPairs.add(key);
    const e={documentId:result.documentId,clauseId:result.clauseId,language:t.language,resultId:result.id,sourceTextSha256:hash(result.source),translation:clone(t),warnings:clone(result.warnings||[]),origin:{kind:'legacy-explicit',jobId:sourceJob.id,resultId:result.id,historicalPromptEstablished:false}};validateEntry(e,b);entries.push(e);
   }
  }
  checkpoint=sealed({...checkpoint,entries});legacyPairs=entries.length;
 }
 const grouped=new Map();for(const e of checkpoint.entries){const key=rowKey(e.documentId,e.clauseId);grouped.set(key,(grouped.get(key)||0)+1);}
 return {b,checkpoint,summary:{totalPairs:b.source.count*b.request.targetLanguages.length,readyPairs:checkpoint.entries.length,remainingPairs:b.source.count*b.request.targetLanguages.length-checkpoint.entries.length,completeClauses:[...grouped.values()].filter(n=>n===b.request.targetLanguages.length).length,totalClauses:b.source.count,legacyPairs,warnings:legacyPairs?[legacyNotice]:['Сохранённые ответы — черновики модели. Продолжение не подтверждает их смысловую точность.']}};
}
export function inspectTranslationContinuation({sourceJob}){return clone(continuationState(sourceJob).summary);}
export function prepareTranslationContinuation({sourceJob,newJobId,confirmed,allowLegacy=false}){
 check(confirmed===true,'Продолжение запускается только по явному выбору.','TRANSLATION_CONTINUATION_CONFIRM');check(id(newJobId)&&newJobId!==sourceJob.id,'Нужен новый идентификатор продолжения.');
 const {b,checkpoint,summary}=continuationState(sourceJob);
 check(summary.legacyPairs===0||allowLegacy===true,'Для старых ответов явно разрешите использование без исторической привязки prompt.','TRANSLATION_CONTINUATION_LEGACY');
 check(checkpoint.pipelineVersion===TRANSLATION_PIPELINE_VERSION,'Версия checkpoint изменилась; автоматическое продолжение недоступно.','TRANSLATION_CONTINUATION_PIPELINE');
 const sourceJobSha256=hash({...sourceJob,request:requestSnapshot(sourceJob.request)}),previous=sourceJob.translationContinuation;
 const translationContinuation={protocol:'translation-continuation/1',parentJobId:sourceJob.id,parentJobSha256:sourceJobSha256,rootJobId:previous?.rootJobId||sourceJob.id,rootJobSha256:previous?.rootJobSha256||sourceJobSha256,generation:(previous?.generation||0)+1,legacyReuseAcknowledged:summary.legacyPairs>0,historicalPromptEstablished:false,sourcePolicy:'same_source_request_settings'};
 const job={id:newJobId,task:'translate',status:'queued',createdAt:new Date().toISOString(),request:clone(b.request),documents:clone(sourceJob.documents),results:clone(sourceJob.results),warnings:[...(sourceJob.warnings||[]),...summary.warnings],translationCheckpoint:sealed({...checkpoint,jobId:newJobId}),translationContinuation};
 validateTranslationCheckpoint(job);return {job,summary};
}
