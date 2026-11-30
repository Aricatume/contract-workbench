import {validateTranslationCheckpoint} from './translation-checkpoint.js';
import {validateRequestTerminology} from './terminology-request.js';
// Pure browser validation copied from the local workspace store.
// Browser batches may contain one task; all source/history guards remain active.
import {validateTranslationReview} from './translation-review.js';
import {validatePacket,packetSourceHash} from './document-packets.js';
import {validateNegotiationRows} from './negotiation-revisions.js';
import {sourceArtifactState} from './source-artifacts.js';

const MAX_BYTES=64*1024*1024;
const taskNames=new Set(['translate','risks','suggest','edit','compare','merge','compliance','codes']);
const statuses=new Set(['queued','running','completed','failed','cancelled']);
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const id=value=>typeof value==='string'&&value.length>0&&value.length<=200;
const fail=message=>{throw new Error(message);};

// Provenance records how a saved legal run obtained data. It grants no connection
// authority, authenticates no imported source, and is never used to restore tokens.
export function validateJobLegalSource(job){
  if(job?.legalSource===undefined)return;
  const source=job.legalSource,keys=new Set(['mode','baseUrl','verifiedAt','corpusVersion']);
  const invalid=()=>fail('Повреждены сведения об источнике норм сохранённой обработки.');
  if(!['compliance','codes'].includes(job.task)||!object(source)||Object.keys(source).some(key=>!keys.has(key))||!['published','local'].includes(source.mode))invalid();
  if(source.mode==='local'){
    if(typeof source.baseUrl!=='string'||source.baseUrl.length>300)invalid();
    let url;try{url=new URL(source.baseUrl);}catch{invalid();}
    if(!['http:','https:'].includes(url.protocol)||!['localhost','127.0.0.1'].includes(url.hostname)||url.username||url.password||url.search||url.hash||url.pathname!=='/'||url.origin!==source.baseUrl)invalid();
  }else if(Object.hasOwn(source,'baseUrl'))invalid();
  const hasTime=Object.hasOwn(source,'verifiedAt'),hasVersion=Object.hasOwn(source,'corpusVersion');
  if(hasTime!==hasVersion)invalid();
  if(hasTime){
    if(typeof source.verifiedAt!=='string'||source.verifiedAt.length>24||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(source.verifiedAt))invalid();
    const parsed=new Date(source.verifiedAt),canonical=source.verifiedAt.replace(/(?:\.(\d{1,3}))?Z$/,(_,fraction)=>'.'+(fraction||'').padEnd(3,'0')+'Z');
    if(!Number.isFinite(parsed.valueOf())||parsed.toISOString()!==canonical)invalid();
    if(typeof source.corpusVersion!=='string'||!source.corpusVersion.trim()||source.corpusVersion.length>200)invalid();
  }
}

export function storedRequest(request={}){
  const keys=['task','documentIds','targetLanguages','instructions','partyRole','jurisdiction','dealFacts','editPlan','clauseIds','glossary','terminology','baseDocumentId'];
  const result=Object.fromEntries(keys.filter(key=>request[key]!==undefined).map(key=>[key,request[key]]));
  if(object(request.settings))result.settings={provider:request.settings.provider,baseUrl:request.settings.baseUrl,model:request.settings.model};
  return result;
}

function validateDocument(document){
  if(!object(document)||!id(document.id)||typeof document.name!=='string'||document.name.length>500||!Array.isArray(document.clauses)||!document.clauses.length||document.clauses.length>600)fail('Повреждён сохранённый документ.');
  const ids=new Set();let chars=0;
  for(const clause of document.clauses){
    if(!object(clause)||!id(clause.id)||ids.has(clause.id)||typeof clause.text!=='string')fail('Повреждены пункты сохранённого документа.');
    ids.add(clause.id);chars+=clause.text.length;
  }
  if(chars>180000)fail('Сохранённый документ превышает предел размера.');
  if(document.sourceBlocks!==undefined){
    if(!Array.isArray(document.sourceBlocks)||!document.sourceBlocks.length||document.sourceBlocks.length>6000)fail('Повреждены исходные элементы документа.');
    const sourceIds=new Set();let sourceChars=0;
    for(const block of document.sourceBlocks){
      if(!object(block)||!id(block.id)||sourceIds.has(block.id)||typeof block.kind!=='string'||!block.kind||block.kind.length>50||typeof block.text!=='string')fail('Повреждены исходные элементы документа.');
      if(block.sourcePage!==undefined&&(!Number.isInteger(block.sourcePage)||block.sourcePage<1||block.sourcePage>150))fail('Повреждена ссылка на страницу исходника.');
      if(block.sourcePart!==undefined&&(typeof block.sourcePart!=='string'||block.sourcePart.length>300))fail('Повреждена ссылка на часть исходника.');
      sourceIds.add(block.id);sourceChars+=block.text.length;
    }
    if(sourceChars>180000)fail('Исходные элементы документа превышают предел размера.');
  }
  sourceArtifactState(document);
  return chars;
}

export function validateWorkspace(snapshot){
  if(!object(snapshot)||![1,2].includes(snapshot.schemaVersion)||!Number.isInteger(snapshot.revision)||snapshot.revision<0||!Array.isArray(snapshot.documents)||snapshot.documents.length>20||!Array.isArray(snapshot.jobs)||snapshot.jobs.length>12||snapshot.schemaVersion===1&&snapshot.packets!==undefined||snapshot.schemaVersion===2&&(!Array.isArray(snapshot.packets)||snapshot.packets.length>20))fail('Неизвестный или повреждённый формат локальной сессии.');
  const documents=new Map();let chars=0;
  for(const document of snapshot.documents){chars+=validateDocument(document);if(documents.has(document.id))fail('Повторный документ в локальной сессии.');documents.set(document.id,document);}
  if(chars>1000000)fail('Локальная сессия превышает предел текстов.');
  const jobs=new Set(),groups=new Map();
  for(const job of snapshot.jobs){
    if(!object(job)||!id(job.id)||jobs.has(job.id)||!taskNames.has(job.task)||!statuses.has(job.status)||!object(job.request)||!Array.isArray(job.documents)||!job.documents.length||job.documents.length>5||!Array.isArray(job.results)||job.results.length>1200)fail('Повреждена сохранённая обработка.');
    validateJobLegalSource(job);
    validateRequestTerminology(job.request);
    jobs.add(job.id);const originals=new Map();
    if(job.group!==undefined){
      const group=job.group;
      if(!object(group)||!id(group.id)||!Number.isInteger(group.total)||group.total<1||group.total>8||!Number.isInteger(group.position)||group.position<1||group.position>group.total||group.inputPolicy!=='original-documents')fail('Повреждены сведения набора задач.');
      const seen=groups.get(group.id)||{total:group.total,positions:new Set()};
      if(seen.total!==group.total||seen.positions.has(group.position))fail('Повторная позиция или разный размер набора задач.');
      seen.positions.add(group.position);groups.set(group.id,seen);
    }
    for(const document of job.documents){validateDocument(document);if(originals.has(document.id))fail('Повторный источник обработки.');originals.set(document.id,document);const current=documents.get(document.id);if(current&&JSON.stringify(current)!==JSON.stringify(document))fail('Сохранённый источник не совпадает с документом рабочей сессии.');}
    if(!Array.isArray(job.request.documentIds)||job.request.documentIds.length!==originals.size||new Set(job.request.documentIds).size!==originals.size||job.request.documentIds.some(key=>!originals.has(key)))fail('Сохранённая обработка ссылается на неизвестные документы.');
    if(job.request.baseDocumentId!==undefined && (job.task!=='merge' || !originals.has(job.request.baseDocumentId)))fail('Сохранённая основа согласования не соответствует источникам.');
    const resultIds=new Set(),clauseIds=new Set();
    for(const result of job.results){
      if(!object(result)||!id(result.id)||resultIds.has(result.id))fail('Повреждены идентификаторы результатов.');resultIds.add(result.id);
      if(['translate','edit'].includes(job.task)){
        const source=originals.get(result.documentId)?.clauses.find(c=>c.id===result.clauseId);const key=JSON.stringify([result.documentId,result.clauseId]);
        if(!source||result.source!==source.text||clauseIds.has(key))fail('Сохранённый результат не соответствует исходному пункту.');clauseIds.add(key);
      }
    }
    validateTranslationReview(job);
    validateTranslationCheckpoint(job);
    if(job.task==='merge' && (job.request.baseDocumentId!==undefined || job.results.some(result=>result.negotiation!==undefined))) validateNegotiationRows(job,{requireComplete:job.status==='completed'});
  }
  const packetIds=new Set(),packetSources=new Set();
  for(const packet of snapshot.packets||[]){
    validatePacket(packet);validateDocument(packet.source.document);
    const key=JSON.stringify([packet.source.documentId,packet.source.sha256]);
    if(packetIds.has(packet.id)||packetSources.has(key))fail('Повторный пакет документов в локальной сессии.');packetIds.add(packet.id);packetSources.add(key);
    const source=documents.get(packet.source.documentId);if(source&&packetSourceHash(source)!==packet.source.sha256)fail('Пакет не соответствует исходному документу рабочей сессии.');
  }
  return snapshot;
}
