// Explicit operator geometry, never a correction to the immutable extractor JSON.
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {readTableContent} from './table-content.js';
import {sourceArtifactState,sourceLineageFor,retainedSourceArtifacts} from './source-artifacts.js';

export const TABLE_GEOMETRY_REVIEW_PROTOCOL='table-geometry-review/1';
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const copy=x=>JSON.parse(JSON.stringify(x));
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':object(x)?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const hash=x=>bytesToHex(sha256(new TextEncoder().encode(canonical(x))));
const same=(a,b)=>canonical(a)===canonical(b);
const check=(ok,message,code='TABLE_GEOMETRY_BINDING')=>{if(!ok)throw Object.assign(new Error(message),{code});};
const keys=(x,required)=>object(x)&&Object.keys(x).length===required.length&&required.every(k=>Object.hasOwn(x,k));
const freeze=x=>{if(object(x)||Array.isArray(x)){Object.values(x).forEach(freeze);Object.freeze(x);}return x;};
const range=c=>({rowStart:c.start_row_offset_idx,rowEnd:c.end_row_offset_idx,columnStart:c.start_col_offset_idx,columnEnd:c.end_col_offset_idx});
const warning='Объединения выбранных ячеек изменены оператором. Текст взят из исходного извлечения; правильность распознавания остальных ячеек не установлена.';
const MAX_HISTORY_BYTES=8*1024*1024;
let witnessReplayScope;
function boundedHistory(table){check(new TextEncoder().encode(JSON.stringify(table)).byteLength<=MAX_HISTORY_BYTES,'История исходников геометрической редакции превышает 8 МБ. Создание новой редакции остановлено; история не обрезалась.','TABLE_GEOMETRY_LIMIT');}
function withWitnessReplay(fn){const outer=!witnessReplayScope;if(outer)witnessReplayScope={done:new Map(),pending:new Set()};try{return fn();}finally{if(outer)witnessReplayScope=undefined;}}

function expandedTable(original,changes){
  check(original?.protocol==='docling-table/1'&&Array.isArray(original.cells),'Требуется исходная native таблица.');
  check(Number.isSafeInteger(original.numRows)&&Number.isSafeInteger(original.numCols)&&original.numRows>0&&original.numCols>0&&original.numRows*original.numCols<=200000,'Размер таблицы недопустим.');
  check(Array.isArray(changes)&&changes.length>0&&changes.length<=1000,'Нужны от 1 до 1000 явных изменений.');
  const cells=copy(original.cells),byId=new Map(cells.map(c=>[c.id,c])),positions=new Map();
  const occupy=(c)=>{for(let r=c.start_row_offset_idx;r<c.end_row_offset_idx;r++)for(let col=c.start_col_offset_idx;col<c.end_col_offset_idx;col++){const key=r+':'+col;check(!positions.has(key)||positions.get(key)===c.id,'Диапазон пересекает другую ячейку, включая известную пустую.','TABLE_GEOMETRY_OVERLAP');positions.set(key,c.id);}};
  cells.forEach(occupy);
  for(const change of changes){
    check(keys(change,['cellId','before','after'])&&typeof change.cellId==='string'&&byId.has(change.cellId),'Неизвестная ячейка изменения.');
    const cell=byId.get(change.cellId),before=range(cell),after=change.after;
    check(keys(change.before,Object.keys(before))&&same(change.before,before),'Исходный диапазон изменения устарел.');
    check(keys(after,Object.keys(before))&&Object.values(after).every(Number.isSafeInteger)&&after.rowStart>=0&&after.columnStart>=0&&after.rowEnd<=original.numRows&&after.columnEnd<=original.numCols&&after.rowStart<=before.rowStart&&after.columnStart<=before.columnStart&&after.rowEnd>=before.rowEnd&&after.columnEnd>=before.columnEnd&&!same(after,before),'Допустимо только непустое расширение существующего диапазона в границах таблицы.','TABLE_GEOMETRY_RANGE');
    Object.assign(cell,{start_row_offset_idx:after.rowStart,end_row_offset_idx:after.rowEnd,start_col_offset_idx:after.columnStart,end_col_offset_idx:after.columnEnd,row_span:after.rowEnd-after.rowStart,col_span:after.columnEnd-after.columnStart});occupy(cell);
  }
  const holes=[];for(let r=0;r<original.numRows;r++){let start=null;for(let col=0;col<=original.numCols;col++){if(col<original.numCols&&!positions.has(r+':'+col)){if(start===null)start=col;}else if(start!==null){holes.push({row:r,startColumn:start,endColumn:col});start=null;}}}
  return {...copy(original),cells,holes};
}

/** Internal replay shared by source admission and the normalized table reader.
 * `views` and `checkEvidence` are created by sourceArtifactState, not user input.
 */
export function replayGeometryTable(table,views,checkEvidence,artifacts){
  return withWitnessReplay(()=>replayGeometryTableInner(table,views,checkEvidence,artifacts));
}
function replayGeometryTableInner(table,views,checkEvidence,artifacts){
  check(keys(table,['protocol','viewId','originalTable','changes','reviews'])&&table.protocol===TABLE_GEOMETRY_REVIEW_PROTOCOL,'Повреждена операторская карта таблицы.');
  boundedHistory(table);
  const view=views.get(table.viewId);check(view&&view.sourceEvidence.nodeRef===table.originalTable?.nodeRef,'Нет исходного native представления таблицы.');
  checkEvidence(view.sourceEvidence,{text:view.text,table:table.originalTable});
  check(Array.isArray(table.reviews)&&table.reviews.length>0&&table.reviews.length<=20,'История геометрии отсутствует или превышает 20 редакций.');
  let count=0;
  for(const review of table.reviews){
    check(keys(review,['plan','decision','createdAt','sourceWitness'])&&validDecision(review.decision)&&validDate(review.createdAt),'Повреждена явная операторская запись.');
    const plan=review.plan,{planSha256,...body}=plan??{};
    check(keys(plan,['protocol','source','changes','before','after','diagnostics','planSha256'])&&plan.protocol==='table-geometry-plan/1'&&planSha256===hash(body),'Изменён план геометрической редакции.');
    check(keys(plan.source,['documentId','documentSha256','clauseId','sourceTableSha256','geometrySha256','viewId','originalTableSha256'])&&Object.values(plan.source).every(v=>typeof v==='string'&&v.length>0)&&plan.source.viewId===table.viewId&&plan.source.originalTableSha256===hash(table.originalTable),'План относится к другой исходной таблице.');
    verifyWitnessPlan(plan,review.sourceWitness,artifacts,[...views.values()]);
    const previous=count?expandedTable(table.originalTable,table.changes.slice(0,count)):table.originalTable;
    check(same(plan.before,summary(previous))&&same(plan.changes,table.changes.slice(count,count+plan.changes.length)),'История before не соответствует исходной геометрии.');
    count+=plan.changes.length;const next=expandedTable(table.originalTable,table.changes.slice(0,count));
    check(same(plan.after,summary(next))&&same(plan.diagnostics,diagnostics()),'История after не соответствует изменениям.');
  }
  check(count===table.changes.length,'Есть изменения без операторского подтверждения.');
  const effective=expandedTable(table.originalTable,table.changes),rendered=renderReviewedView(effective,view);
  return {effective,view,...rendered};
}
const validDate=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const validDecision=d=>keys(d,['confirmed','operatorLabel'])&&d.confirmed===true&&typeof d.operatorLabel==='string'&&d.operatorLabel.trim().length>0&&d.operatorLabel.length<=200;
const diagnostics=()=>[{code:'OPERATOR_GEOMETRY_REVIEW',message:warning},{code:'EXTRACTION_NOT_VERIFIED',message:'Редакция диапазонов не подтверждает текст, валюту, количество или сумму и не соединяет логические позиции между страницами.'}];
function summary(table){return {numRows:table.numRows,numCols:table.numCols,cells:table.cells.map(c=>({cellId:c.id,...range(c),textSha256:hash(c.text)})),holes:copy(table.holes)};}

function renderReviewedView(table,view){
  let text='';const spans=[];
  const generated=s=>{const start=text.length;text+=s;if(s)spans.push({kind:'generated',start,end:text.length,text:s});};
  const fmt=(a,b)=>b-a===1?String(a+1):`${a+1}–${b}`;
  generated('Таблица — геометрия изменена оператором.\n');
  for(const cell of table.cells){
    const c=range(cell);generated(`\nСтрока ${fmt(c.rowStart,c.rowEnd)}, столбец ${fmt(c.columnStart,c.columnEnd)}:\n`);
    const native=view.sourceEvidence.textSpans.find(s=>s.ref===cell.id&&s.textField==='text');check(native&&view.text.slice(native.start,native.end)===cell.text,'Текст ячейки не совпадает с native источником.');
    if(cell.text.length){const start=text.length;text+=cell.text;spans.push({kind:'extracted_view',start,end:text.length,viewId:view.id,nativeStart:native.start,nativeEnd:native.end});}else generated('[пусто в извлечённой ячейке]');
    generated('\n');
  }
  for(const h of table.holes)generated(`\nСтрока ${h.row+1}, столбец ${fmt(h.startColumn,h.endColumn)}: [содержимое не установлено]\n`);
  check(text.length<=180000,'Представление таблицы превышает 180 000 символов.');
  return {text,sourceLineage:{protocol:'source-lineage/1',spans}};
}

export function prepareTableGeometryReview({document,clauseId,expectedSourceTableSha256,changes}){
  const snapshot=readTableContent(document,clauseId),clause=document.clauses.find(c=>c.id===clauseId);
  check(snapshot&&snapshot.sourceTableSha256===expectedSourceTableSha256,'Исходная таблица изменилась: заново откройте её для сверки.');
  const state=sourceArtifactState(document);check(state&&['docling-table/1',TABLE_GEOMETRY_REVIEW_PROTOCOL].includes(clause.table?.protocol),'Редакция объединений пока поддерживает только таблицы с native Docling evidence.','TABLE_GEOMETRY_UNSUPPORTED');
  check(Array.isArray(changes)&&new Set(changes.map(c=>c?.cellId)).size===changes.length,'Повторён ID ячейки в одном плане.');
  const previous=clause.table.protocol===TABLE_GEOMETRY_REVIEW_PROTOCOL?clause.table:null;
  const original=previous?.originalTable??clause.table;
  const viewId=previous?.viewId??(clause.sourceEvidence?clause.sourceEvidence.artifactId+':'+clause.sourceEvidence.nodeRef:clause.sourceLineage?.spans.find(s=>s.kind==='extracted_view')?.viewId);
  check(state.views.has(viewId),'Нет исходного представления таблицы.');
  const history=previous?.changes??[],before=history.length?expandedTable(original,history):original,after=expandedTable(original,[...history,...changes]);
  check((previous?.reviews.length??0)<20,'Достигнут предел 20 редакций геометрии.');
  const plan={protocol:'table-geometry-plan/1',source:{documentId:document.id,documentSha256:hash(document),clauseId,sourceTableSha256:snapshot.sourceTableSha256,geometrySha256:snapshot.geometrySha256,viewId,originalTableSha256:hash(original)},changes:copy(changes),before:summary(before),after:summary(after),diagnostics:diagnostics()};
  plan.planSha256=hash(plan);return freeze(plan);
}

function parentSnapshot(document){const {sourceArtifacts,sourceNativeViews,...snapshot}=copy(document);return snapshot;}
function sourceWitness(document,state){return {protocol:'table-geometry-source-witness/1',document:parentSnapshot(document),artifactIds:state.artifacts.map(a=>a.id),nativeViewIds:document.type==='docling'?[]:state.nativeViews.map(v=>v.id)};}
function restoreWitness(witness,artifacts,nativeViews){
  check(keys(witness,['protocol','document','artifactIds','nativeViewIds'])&&witness.protocol==='table-geometry-source-witness/1'&&object(witness.document)&&witness.document.sourceArtifacts===undefined&&witness.document.sourceNativeViews===undefined,'Нет точного сохранённого источника геометрического решения.');
  const choose=(ids,items)=>{check(Array.isArray(ids)&&new Set(ids).size===ids.length&&ids.every(id=>typeof id==='string')&&Array.isArray(items),'Повреждены ссылки исходного снимка.');return ids.map(id=>{const matches=items.filter(x=>x.id===id);check(matches.length===1,'Источник исторического решения отсутствует или неоднозначен.');return copy(matches[0]);});};
  check(witness.document.type!=='docling'||witness.nativeViewIds.length===0,'Исходному native документу приписаны чужие views.');
  return {...copy(witness.document),sourceArtifacts:choose(witness.artifactIds,artifacts),...(witness.document.type!=='docling'?{sourceNativeViews:choose(witness.nativeViewIds,nativeViews)}:{})};
}
function verifyWitnessPlan(plan,witness,artifacts,nativeViews){
  const parent=restoreWitness(witness,artifacts,nativeViews);
  check(parent.id===plan.source.documentId&&hash(parent)===plan.source.documentSha256,'Историческая привязка плана не совпадает с сохранённым источником.');
  const key=plan.source.documentSha256+':'+plan.planSha256;
  if(witnessReplayScope.done.has(key))return;
  check(!witnessReplayScope.pending.has(key)&&witnessReplayScope.pending.size<20,'Цикл или чрезмерная глубина исторических решений.');
  witnessReplayScope.pending.add(key);
  try{const expected=prepareTableGeometryReview({document:parent,clauseId:plan.source.clauseId,expectedSourceTableSha256:plan.source.sourceTableSha256,changes:plan.changes});check(same(plan,expected),'Исторический план не воспроизводится на сохранённом источнике.');witnessReplayScope.done.set(key,true);}finally{witnessReplayScope.pending.delete(key);}
}
function buildRevision(document,plan,decision,id,createdAt){
  const expected=prepareTableGeometryReview({document,clauseId:plan?.source?.clauseId,expectedSourceTableSha256:plan?.source?.sourceTableSha256,changes:plan?.changes});
  check(same(plan,expected),'План устарел или изменён после сверки.');check(validDecision(decision),'Нужны явное подтверждение и непустая подпись оператора.','TABLE_GEOMETRY_CONFIRMATION');
  const state=sourceArtifactState(document),source=document.clauses.find(c=>c.id===plan.source.clauseId),old=source.table.protocol===TABLE_GEOMETRY_REVIEW_PROTOCOL?source.table:null;
  const table={protocol:TABLE_GEOMETRY_REVIEW_PROTOCOL,viewId:plan.source.viewId,originalTable:copy(old?.originalTable??source.table),changes:[...copy(old?.changes??[]),...copy(plan.changes)],reviews:[...copy(old?.reviews??[]),{plan:copy(plan),decision:copy(decision),createdAt,sourceWitness:sourceWitness(document,state)}]};
  boundedHistory(table);
  const effective=expandedTable(table.originalTable,table.changes),rendered=renderReviewedView(effective,state.views.get(table.viewId));
  const sourceNonempty=document.sourceBlocks.filter(b=>b.text.trim());
  const sourceBlocks=document.sourceBlocks.map(b=>{
    const matches=b.id===source.structureBlockId;
    const {sourceEvidence,...retained}=copy(b);
    return matches?{...retained,kind:'table',text:rendered.text,table:copy(table),sourceLineage:copy(rendered.sourceLineage)}:{...retained,sourceLineage:sourceLineageFor(b,state)};
  });
  const selected=sourceBlocks.filter(b=>b.table?.protocol===TABLE_GEOMETRY_REVIEW_PROTOCOL&&b.table.reviews.at(-1).plan.planSha256===plan.planSha256);check(selected.length===1,'Нет единственного исходного блока выбранной таблицы.');
  const nonempty=sourceBlocks.filter(b=>b.text.trim());check(nonempty.length===document.clauses.length,'Не установлено полное соответствие исходных пунктов и блоков.');
  const clauses=document.clauses.map((c,i)=>{const b=nonempty[i];check(c.text===sourceNonempty[i].text,'Исходный порядок пунктов не совпадает с блоками.');const {sourceEvidence,sourceSpans,sourceText,...retained}=copy(c);return {...retained,text:b.text,kind:b.kind,structureBlockId:b.id,sourceLineage:copy(b.sourceLineage),...(b.table?{table:copy(b.table)}:{})};});
  const text=sourceBlocks.map(b=>b.text).join('\n\n');check(text.length<=180000&&clauses.length<=600,'Новая редакция превышает допустимый размер.');
  return {id,name:(document.name||'Документ').slice(0,140)+' — геометрия таблицы',type:'table-geometry-revision',createdAt,...retainedSourceArtifacts(state),sourceBlocks,clauses,text,warnings:[...(document.warnings||[]),warning],provenance:{kind:'table-geometry-review',parentDocumentId:document.id,parentDocumentSha256:hash(document),plan:copy(plan),decision:copy(decision),geometryReviewStatus:'operator_declared',extractionCorrectnessEstablished:false}};
}

export function applyTableGeometryReview({document,plan,decision}){
  const result=buildRevision(document,plan,decision,crypto.randomUUID(),new Date().toISOString());
  sourceArtifactState(result);return result;
}

/** Strict whole-revision replay for storage/import; raw sources are shared once. */
export function validateTableGeometryRevision(document){
  check(document?.type==='table-geometry-revision'&&document.provenance?.kind==='table-geometry-review'&&typeof document.id==='string'&&document.id.length>0&&validDate(document.createdAt),'Повреждена геометрическая редакция.');
  const p=document.provenance,table=document.clauses?.find(c=>c.id===p.plan?.source?.clauseId)?.table;
  check(table?.protocol===TABLE_GEOMETRY_REVIEW_PROTOCOL&&same(table.reviews?.at(-1)?.plan,p.plan)&&same(table.reviews.at(-1).decision,p.decision),'Нет единственного подтверждённого плана новой редакции.');
  const parent=restoreWitness(table.reviews.at(-1).sourceWitness,document.sourceArtifacts,document.sourceNativeViews);
  check(p.parentDocumentId===parent.id&&p.parentDocumentSha256===hash(parent),'Родительский снимок изменён.');
  const expected=buildRevision(parent,p.plan,p.decision,document.id,document.createdAt);
  check(same(expected,document),'Редакция не соответствует явно подтверждённому плану.');return document;
}
