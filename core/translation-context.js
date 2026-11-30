// Exact read-only source selection. This module neither translates nor infers
// semantic completeness. Returned manifests stay OUTSIDE model messages.
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {sourceArtifactState} from './source-artifacts.js';
import {readTableContent} from './table-content.js';

const MAX_BYTES=24000,MAX_CHARS=180000,PREFERRED_BYTES=8000;
export const TRANSLATION_CONTEXT_POLICY='focused-source/1';
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const clone=x=>structuredClone(x);
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':object(x)?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const byteLength=x=>new TextEncoder().encode(typeof x==='string'?x:JSON.stringify(x)).length;
const digest=x=>bytesToHex(sha256(new TextEncoder().encode(typeof x==='string'?x:canonical(x))));
const fail=(code,message)=>{throw Object.assign(new Error(message),{code});};
const check=(condition,code,message)=>{if(!condition)fail(code,message);};
const freeze=x=>{if(x&&typeof x==='object'){Object.values(x).forEach(freeze);Object.freeze(x);}return x;};
const definitionHint=text=>/\b(?:means|shall mean|defined as|definitions?|bedeutet|définitions?|signifie|significa)\b|(?:означает|понимается|определени[ея]|以下称|以下简称|定义|是指)/iu.test(text);
const headings=new Set(['heading','title','section_header']);

/** Read current source afresh. No prevalidated state or stale cached manifest is accepted. */
export function prepareTranslationContext(document){
 check(object(document)&&typeof document.id==='string'&&document.id&&Array.isArray(document.clauses)&&document.clauses.length>0&&document.clauses.length<=600,'TRANSLATION_CONTEXT_SOURCE','Нужен документ с 1–600 исходными пунктами.');
 const ids=new Set();let chars=0;
 for(const clause of document.clauses){check(object(clause)&&typeof clause.id==='string'&&clause.id&&!ids.has(clause.id)&&typeof clause.text==='string'&&!clause.text.includes('\0'),'TRANSLATION_CONTEXT_SOURCE','Повторён ID или повреждён исходный текст пункта.');ids.add(clause.id);chars+=clause.text.length;}
 check(chars<=MAX_CHARS,'TRANSLATION_CONTEXT_LIMIT','Исходный документ превышает 180 000 символов; контекст не обрезался.');
 const state=sourceArtifactState(document),units=[],groups=[],clauses=[],byUnit=new Map();
 const byBlock=new Map((document.sourceBlocks||[]).map(b=>[b.id,b]));let tableNumber=0;
 for(const [clauseIndex,clause] of document.clauses.entries()){
  const sourceBlock=byBlock.get(clause.structureBlockId);
  const nativeTable=clause.sourceEvidence?.nodeRef?.startsWith('#/tables/')||clause.sourceLineage?.spans?.some(s=>state?.views.get(s.viewId)?.sourceEvidence?.nodeRef?.startsWith('#/tables/'));
  const table=clause.table||clause.kind==='table'||nativeTable?readTableContent(document,clause):null;
  const clauseUnits=[];
  if(table){
   check(!table.diagnostics.some(d=>d.code==='LEGACY_NESTED_CONTENT'),'TRANSLATION_CONTEXT_UNAVAILABLE','Вложенная legacy таблица ещё содержит служебную текстовую разметку; чистый контекст недоступен.');
   const tableId='T'+(++tableNumber),byRow=new Map();
   for(const cell of table.cells){
    const id='U'+(units.length+1),unit={id,clauseId:clause.id,clauseIndex,kind:'cell',text:cell.sourceText,textSha256:cell.sourceSha256,cellId:cell.id,tableId,row:[cell.rowStart,cell.rowEnd],column:[cell.columnStart,cell.columnEnd],header:clone(cell.header),heading:false,definitionCandidate:definitionHint(cell.sourceText)};
    units.push(unit);byUnit.set(id,unit);clauseUnits.push(id);if(!byRow.has(cell.rowStart))byRow.set(cell.rowStart,[]);byRow.get(cell.rowStart).push(id);
   }
   // Row groups can reference one merged cell repeatedly; selection uses a Set,
   // so the exact cell text is sent once. A current row retains all covering cells.
   const active=new Map();
   for(const [row,starting] of [...byRow].sort((a,b)=>a[0]-b[0])){
    for(const [id,u] of active)if(u.row[1]<=row)active.delete(id);
    for(const id of starting)active.set(id,byUnit.get(id));
    const unitIds=[...active.keys()];
    groups.push({id:'G'+(groups.length+1),clauseId:clause.id,clauseIndex,unitIds,tableId,row,heading:false,sourceHeader:unitIds.some(id=>byUnit.get(id).header.column===true)});
   }
   clauses.push({id:clause.id,index:clauseIndex,number:typeof clause.number==='string'?clause.number:null,textSha256:digest(clause.text),sourceTableSha256:table.sourceTableSha256,geometrySha256:table.geometrySha256,unitIds:clauseUnits});
  }else{
   const id='U'+(units.length+1),heading=headings.has(clause.kind)||headings.has(clause.sourceLabel)||headings.has(sourceBlock?.kind)||headings.has(sourceBlock?.sourceLabel);
   units.push({id,clauseId:clause.id,clauseIndex,kind:heading?'heading':'paragraph',text:clause.text,textSha256:digest(clause.text),heading,definitionCandidate:definitionHint(clause.text)});
   groups.push({id:'G'+(groups.length+1),clauseId:clause.id,clauseIndex,unitIds:[id],heading,sourceHeader:false});
   clauses.push({id:clause.id,index:clauseIndex,number:typeof clause.number==='string'?clause.number:null,textSha256:digest(clause.text),unitIds:[id]});
  }
 }
 const artifactManifestSha256=state?digest(state.manifest):null;
 const source={documentId:document.id,documentName:typeof document.name==='string'?document.name:'',artifactManifestSha256,clauses};
 const sourceSha256=digest({source,units});
 return freeze({protocol:'translation-context-source/1',source,sourceSha256,units,groups,representation:'current_document_clauses_and_verified_cell_texts',extractionCompletenessEstablished:false,definitionCompletenessEstablished:false});
}

function wireUnit(unit){
 return {id:unit.id,kind:unit.kind,...(unit.kind==='cell'?{table:unit.tableId,row:unit.row,column:unit.column,header:unit.header}:{}),text:unit.text};
}
function currentSelection(prepared,current){
 check(object(current)&&typeof current.clauseId==='string'&&Object.keys(current).every(k=>['clauseId','cellIds'].includes(k)),'TRANSLATION_CONTEXT_CURRENT','Нужен ID текущего пункта.');
 const clause=prepared.source.clauses.find(c=>c.id===current.clauseId);
 check(clause,'TRANSLATION_CONTEXT_CURRENT','Текущий пункт отсутствует в документе.');
 let ids=clause.unitIds;
 if(current.cellIds!==undefined){
  check(Array.isArray(current.cellIds)&&current.cellIds.length>0&&new Set(current.cellIds).size===current.cellIds.length&&current.cellIds.every(id=>typeof id==='string'),'TRANSLATION_CONTEXT_CURRENT','Нужны неповторяющиеся ID текущих ячеек.');
  const cells=prepared.units.filter(u=>u.clauseId===clause.id&&u.kind==='cell');
  check(cells.length&&current.cellIds.every(id=>cells.some(c=>c.cellId===id)),'TRANSLATION_CONTEXT_CURRENT','Текущая ячейка относится к другой таблице или отсутствует.');
  ids=cells.filter(c=>current.cellIds.includes(c.cellId)).map(c=>c.id);
 }
 const selected=new Set(ids),mandatory=prepared.groups.filter(g=>g.unitIds.some(id=>selected.has(id)));
 return {clause,ids,mandatory};
}

// Numeric clause references are source-selection hints, not legal interpretation.
// Only existing dotted clause numbers qualify; dates, amounts and chapter digits
// do not become invented references. Exact source groups are included unchanged.
function numericReferenceIds(document,selection){
 const text=document.clauses.find(c=>c.id===selection.clause.id)?.text||'';
 return new Set(document.clauses.filter(c=>c.id!==selection.clause.id&&typeof c.number==='string'&&/^\d+(?:\.\d+)+$/.test(c.number)&&new RegExp('(?:^|[^\\p{L}\\p{N}\\p{Cf}_.])'+c.number.replaceAll('.','\\.')+'(?![\\p{L}\\p{N}\\p{Cf}_]|\\.\\d)','u').test(text)).map(c=>c.id));
}

/**
 * buildMessages(context, bindings) MUST embed JSON.stringify(context) exactly once in a
 * message's content. Actual messages and response schema are counted together.
 * Both arguments are frozen. Bindings map exact source clause/cell IDs to U aliases;
 * they are not added to model messages or their budget unless the caller emits them.
 * Source text and cells are never sliced. One-argument builders remain compatible.
 */
export function buildTranslationContext({document,current,buildMessages,responseSchema,maxInputBytes=MAX_BYTES,definitionClauseIds=[]}){
 check(typeof buildMessages==='function','TRANSLATION_CONTEXT_REQUEST','Нужен сборщик фактических сообщений модели.');
 check(Number.isInteger(maxInputBytes)&&maxInputBytes>0&&maxInputBytes<=MAX_BYTES,'TRANSLATION_CONTEXT_BUDGET','Предел контекста должен быть положительным и не превышать 24 000 байт.');
 check(responseSchema===undefined||object(responseSchema)||responseSchema==='json','TRANSLATION_CONTEXT_REQUEST','Неверный формат схемы ответа.');
 const schema=responseSchema===undefined?undefined:clone(responseSchema),schemaBytes=object(schema)?byteLength(schema):0;
 const prepared=prepareTranslationContext(document),selection=currentSelection(prepared,current),byUnit=new Map(prepared.units.map(u=>[u.id,u]));
 const bindings=freeze({sourceSha256:prepared.sourceSha256,units:prepared.units.map(u=>({unitId:u.id,clauseId:u.clauseId,...(u.cellId!==undefined?{cellId:u.cellId}:{})}))});
 check(Array.isArray(definitionClauseIds)&&new Set(definitionClauseIds).size===definitionClauseIds.length&&definitionClauseIds.every(id=>prepared.source.clauses.some(c=>c.id===id)),'TRANSLATION_CONTEXT_SOURCE','Указано отсутствующее или повторное определение.');
 const allIds=prepared.units.map(u=>u.id),allSet=new Set(allIds),selected=new Set(),reasons=new Map(),omittedGroups=[];
 const makeContext=(ids,scope)=>freeze({protocol:'translation-readonly-context/1',scope,readOnly:true,units:prepared.units.filter(u=>ids.has(u.id)).map(wireUnit),currentUnitIds:[...selection.ids]});
 let evaluations=0;
 const requestFor=context=>{
  evaluations++;let messages;try{messages=clone(buildMessages(context,bindings));}catch(e){if(e?.code)throw e;fail('TRANSLATION_CONTEXT_REQUEST','Не удалось собрать сообщения перевода: '+String(e?.message||e));}
  check(Array.isArray(messages)&&messages.length>0&&messages.every(m=>object(m)&&['system','user','assistant'].includes(m.role)&&typeof m.content==='string'),'TRANSLATION_CONTEXT_REQUEST','Ожидались текстовые сообщения модели.');
  const serialized=JSON.stringify(context),occurrences=messages.reduce((n,m)=>n+m.content.split(serialized).length-1,0);
  check(occurrences===1,'TRANSLATION_CONTEXT_REQUEST','Фактические сообщения должны включать точный read-only контекст ровно один раз.');
  return {context,messages,inputBytes:byteLength(messages)+schemaBytes};
 };
 const preferredInputBytes=Math.min(PREFERRED_BYTES,maxInputBytes);
 const full=requestFor(makeContext(allSet,'full_supplied_text'));
 let selectionBudgetBytes=preferredInputBytes;
 let final;
 if(full.inputBytes<=preferredInputBytes){final=full;for(const id of allIds){selected.add(id);reasons.set(id,['full_document']);}}
 else{
  for(const group of selection.mandatory)for(const id of group.unitIds){selected.add(id);reasons.set(id,['current_clause_or_row']);}
  final=requestFor(makeContext(selected,selected.size===allIds.length?'full_supplied_text':'partial_supplied_text'));
  check(final.inputBytes<=maxInputBytes,'TRANSLATION_CONTEXT_BUDGET','Текущий пункт или полная строка вместе с prompt и схемой не помещается в бюджет. Текст не обрезался.');
  // A long current clause/complete row takes precedence over the preferred
  // context size. The transport hard limit still applies; nothing is clipped.
  selectionBudgetBytes=Math.max(preferredInputBytes,final.inputBytes);
  const primaryIndex=prepared.groups.findIndex(g=>selection.mandatory.includes(g));
  const positions=new Map(prepared.groups.map((g,i)=>[g,i]));
  const distance=g=>Math.abs(positions.get(g)-primaryIndex);
  const ranked=[...prepared.groups].sort((a,b)=>distance(a)-distance(b)||positions.get(a)-positions.get(b));
  const candidates=[];
  const push=(groups,reason)=>groups.forEach(group=>candidates.push({group,reason}));
  const references=numericReferenceIds(document,selection);
  push(prepared.groups.filter(g=>g.sourceHeader&&g.clauseId===selection.clause.id),'current_table_headers');
  push(prepared.groups.filter(g=>definitionClauseIds.includes(g.clauseId)),'explicit_definition_selection');
  push(prepared.groups.filter(g=>references.has(g.clauseId)),'existing_numeric_clause_reference');
  push(ranked.filter(g=>g.heading).slice(0,2),'nearby_source_heading');
  push(ranked.filter(g=>!selection.mandatory.includes(g)).slice(0,4),'nearest_source_groups');
  push(prepared.groups.slice(0,1),'document_start');
  push(prepared.groups.filter(g=>g.unitIds.some(id=>byUnit.get(id).definitionCandidate)),'lexical_definition_candidate');
  const seen=new Set();
  for(const {group,reason} of candidates){
   if(seen.has(group.id))continue;seen.add(group.id);
   if(group.unitIds.every(id=>selected.has(id)))continue;
   const trial=new Set([...selected,...group.unitIds]),candidate=requestFor(makeContext(trial,trial.size===allIds.length?'full_supplied_text':'partial_supplied_text'));
   if(candidate.inputBytes<=selectionBudgetBytes){for(const id of group.unitIds){selected.add(id);reasons.set(id,[reason]);}final=candidate;}
   else omittedGroups.push({groupId:group.id,unitIds:[...group.unitIds],reason:'whole_group_exceeds_remaining_budget'});
  }
 }
 const included=prepared.units.filter(u=>selected.has(u.id)),omitted=prepared.units.filter(u=>!selected.has(u.id));
 const budgetOmitted=new Set(omittedGroups.flatMap(g=>g.unitIds));
 const manifest={protocol:'translation-context-manifest/1',selectionPolicy:TRANSLATION_CONTEXT_POLICY,sourceSha256:prepared.sourceSha256,source:prepared.source,representation:prepared.representation,current:clone(current),currentUnitIds:[...selection.ids],scope:final.context.scope,allSuppliedTextIncluded:omitted.length===0,extractionCompletenessEstablished:false,semanticCompletenessEstablished:false,definitionCompletenessEstablished:false,included:included.map(u=>({unitId:u.id,clauseId:u.clauseId,...(u.cellId?{cellId:u.cellId}:{}),textSha256:u.textSha256,reasons:reasons.get(u.id)||[]})),omitted:omitted.map(u=>({unitId:u.id,clauseId:u.clauseId,...(u.cellId?{cellId:u.cellId}:{}),textSha256:u.textSha256,reason:budgetOmitted.has(u.id)?'budget':'selection_policy'})),omittedGroups,sourceUnits:prepared.units.length,includedUnits:included.length,inputBytes:final.inputBytes,maxInputBytes,preferredInputBytes,selectionBudgetBytes,selectionEvaluations:evaluations,contextSha256:digest(final.context)};
 const requestSha256=digest({messages:final.messages,...(schema!==undefined?{responseSchema:schema}:{})});
 return freeze({context:final.context,messages:final.messages,...(schema!==undefined?{responseSchema:schema}:{}),inputBytes:final.inputBytes,requestSha256,manifest});
}
