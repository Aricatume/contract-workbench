// Read-only table content. This validates extraction provenance, not the PDF/Word
// extractor's interpretation. Translations supply text only; never geometry.
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {sourceArtifactState} from './source-artifacts.js';

export const TABLE_CONTENT_PROTOCOL = 'table-content/1';
export const TABLE_CONTENT_LIMITS = Object.freeze({cells:10000,slots:200000,textCharacters:180000});
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const own = (x,k) => Object.prototype.hasOwnProperty.call(x,k);
const copy = x => JSON.parse(JSON.stringify(x));
const canonical = x => Array.isArray(x) ? '['+x.map(canonical).join(',')+']' : object(x) ? '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}' : JSON.stringify(x);
const textHash = x => bytesToHex(sha256(new TextEncoder().encode(x)));
const hash = x => textHash(canonical(x));
const same = (a,b) => canonical(a)===canonical(b);
const check = (ok,message,code='TABLE_CONTENT_BINDING') => {if(!ok)throw Object.assign(new Error(message),{code});};
const integer = (x,min,max) => Number.isSafeInteger(x)&&x>=min&&x<=max;
function freeze(x){if(object(x)||Array.isArray(x)){Object.values(x).forEach(freeze);Object.freeze(x);}return x;}
function json(value){const active=new Set();const visit=(x,depth)=>{check(depth<=80,'Слишком глубокая структура таблицы.');if(x===null||typeof x==='string'||typeof x==='boolean')return;if(typeof x==='number'){check(Number.isFinite(x),'Нечисловые координаты.');return;}check(object(x)||Array.isArray(x),'Таблица должна содержать только JSON-значения.');check(!active.has(x),'Циклическая структура таблицы.');active.add(x);Object.values(x).forEach(v=>visit(v,depth+1));active.delete(x);};visit(value,0);}

function geometry(snapshot){return {numRows:snapshot.numRows,numCols:snapshot.numCols,orientation:snapshot.orientation,pagePieces:snapshot.pagePieces.map(p=>({page_no:p.page_no,...(p.bbox?{bbox:p.bbox}:{})})),cells:snapshot.cells.map(c=>({id:c.id,rowStart:c.rowStart,rowEnd:c.rowEnd,columnStart:c.columnStart,columnEnd:c.columnEnd,header:c.header,verticalMerge:c.verticalMerge,bbox:c.source.bbox??null})),holes:snapshot.holes};}
function payload(snapshot){const {sourceTableSha256,geometrySha256,...body}=snapshot;return body;}
function topology(cells,numRows,numCols){
  check(integer(numRows,0,TABLE_CONTENT_LIMITS.slots)&&integer(numCols,0,TABLE_CONTENT_LIMITS.slots)&&numRows*numCols<=TABLE_CONTENT_LIMITS.slots,'Размер таблицы превышает предел.','TABLE_CONTENT_LIMIT');
  check(Array.isArray(cells)&&cells.length<=TABLE_CONTENT_LIMITS.cells,'Слишком много ячеек.','TABLE_CONTENT_LIMIT');
  const positions=new Map(),ids=new Set();let chars=0;
  for(const c of cells){
    check(object(c)&&typeof c.id==='string'&&c.id&&!ids.has(c.id),'Повторён или повреждён ID ячейки.');ids.add(c.id);
    check(typeof c.sourceText==='string'&&c.sourceSha256===textHash(c.sourceText),'Повреждён исходный текст ячейки.');chars+=c.sourceText.length;
    check(c.contentState===(c.sourceText.length?'text':'empty'),'Перепутаны пустая и неизвестная ячейки.');
    check(integer(c.rowStart,0,numRows-1)&&integer(c.rowEnd,c.rowStart+1,numRows)&&integer(c.columnStart,0,numCols-1)&&integer(c.columnEnd,c.columnStart+1,numCols),'Диапазон ячейки выходит за таблицу.');
    check(object(c.header)&&Object.keys(c.header).length===3&&['column','row','section'].every(k=>c.header[k]===null||typeof c.header[k]==='boolean'),'Неизвестные признаки заголовка.');
    check([null,'restart','continue'].includes(c.verticalMerge)&&object(c.source),'Повреждены метаданные ячейки.');
    for(let r=c.rowStart;r<c.rowEnd;r++)for(let col=c.columnStart;col<c.columnEnd;col++){const key=r+':'+col;check(!positions.has(key),'Ячейки пересекаются; выбирать последнюю запрещено.');positions.set(key,c);}
  }
  check(chars<=TABLE_CONTENT_LIMITS.textCharacters,'Текст таблицы превышает 180 000 символов.','TABLE_CONTENT_LIMIT');
  const holes=[];for(let row=0;row<numRows;row++){let start=null;for(let col=0;col<=numCols;col++){if(col<numCols&&!positions.has(row+':'+col)){if(start===null)start=col;}else if(start!==null){holes.push({row,startColumn:start,endColumn:col});start=null;}}}
  return {positions,holes};
}

function legacy(table,clause){
  check(object(table)&&Object.keys(table).every(k=>['index','rows'].includes(k))&&integer(table.index,1,10000)&&Array.isArray(table.rows)&&table.rows.length<=TABLE_CONTENT_LIMITS.slots,'Неподдерживаемые метаданные legacy таблицы.','TABLE_CONTENT_UNAVAILABLE');
  const cells=[],lines=[];let numCols=0,textLength=0;const line=value=>{textLength+=(lines.length?1:0)+value.length;lines.push(value);};line(`[Таблица ${table.index}]`);
  check(table.rows.reduce((n,row)=>n+(Array.isArray(row?.cells)?row.cells.length:0),0)<=TABLE_CONTENT_LIMITS.cells,'Слишком много legacy ячеек.','TABLE_CONTENT_LIMIT');
  // Reproduce the existing parser's complete table representation, not a quote
  // search: identical amounts in separate cells remain separate identities.
  for(const [ri,row] of table.rows.entries()){
    check(object(row)&&Object.keys(row).every(k=>['index','cells'].includes(k))&&row.index===ri+1&&Array.isArray(row.cells),'Неизвестная последовательность строк legacy таблицы.');line(`[Строка ${row.index}]`);
    let lastEnd=0;
    for(const [ci,c] of row.cells.entries()){
      check(object(c)&&Object.keys(c).every(k=>['row','column','columnSpan','rowSpan','verticalMerge','text','sourceText'].includes(k))&&c.row===ri+1&&integer(c.column,1,TABLE_CONTENT_LIMITS.slots)&&integer(c.columnSpan,1,TABLE_CONTENT_LIMITS.slots)&&integer(c.rowSpan,1,table.rows.length-ri)&&c.column>lastEnd&&typeof c.text==='string'&&typeof c.sourceText==='string'&&[null,'restart','continue'].includes(c.verticalMerge),'Повреждена legacy ячейка.');
      lastEnd=c.column+c.columnSpan-1;numCols=Math.max(numCols,lastEnd);
      const span=c.columnSpan>1?`–${lastEnd}`:'',merge=c.rowSpan>1?`; объединено строк: ${c.rowSpan}`:c.verticalMerge?`; вертикальное объединение: ${c.verticalMerge}`:'';
      line(`[Столбец ${c.column}${span}${merge}]`);
      const start=textLength+1;
      cells.push({id:`/rows/${ri}/cells/${ci}`,sourceText:c.text,sourceSha256:textHash(c.text),rowStart:ri,rowEnd:ri+c.rowSpan,columnStart:c.column-1,columnEnd:lastEnd,header:{column:null,row:null,section:null},contentState:c.text.length?'text':'empty',verticalMerge:c.verticalMerge,source:{kind:'legacy-cell',tableCellPath:`/rows/${ri}/cells/${ci}`,clauseTextStart:start,clauseTextEnd:start+c.text.length,parserSourceText:c.sourceText}});
      line(c.text||'[Пустая ячейка]');
    }line('[/Строка]');
  }line(`[/Таблица ${table.index}]`);
  const body=lines.join('\n'),prefix=clause.auxiliaryLabel?`[${clause.auxiliaryLabel}]\n`:'';
  check(clause.text===body||clause.text===prefix+body,'Текст legacy таблицы расходится с её ячейками.');const offset=clause.text.length-body.length;
  for(const c of cells){c.source.clauseTextStart+=offset;c.source.clauseTextEnd+=offset;}
  return {cells,numRows:table.rows.length,numCols,orientation:'unknown',pagePieces:clause.sourcePage?[{page_no:clause.sourcePage,scope:'table',provenance:'legacy_extractor_metadata_unverified'}]:[],sourceKind:'legacy-docx-table',diagnostics:[{code:'LEGACY_GEOMETRY_UNVERIFIED',message:'Геометрия и роли заголовков из прежнего парсера не подтверждены исходным OOXML в этой записи.'}]};
}

function native(table,clause,state){
  check(state&&table.protocol==='docling-table/1','Native таблица осталась без проверяемого источника.');
  const evidence=clause.sourceEvidence??state.views.get(clause.sourceLineage?.spans[0]?.viewId)?.sourceEvidence;
  check(evidence&&evidence.nodeRef===table.nodeRef,'Нет точного native представления таблицы.');
  const view=state.views.get(evidence.artifactId+':'+evidence.nodeRef);check(view,'Не найден native view.');
  const cells=table.cells.map(c=>{
    const span=evidence.textSpans.find(s=>s.ref===c.id&&s.textField==='text');check(span&&view.text.slice(span.start,span.end)===c.text,'Native цитата ячейки не совпадает с источником.');
    return {id:c.id,sourceText:c.text,sourceSha256:textHash(c.text),rowStart:c.start_row_offset_idx,rowEnd:c.end_row_offset_idx,columnStart:c.start_col_offset_idx,columnEnd:c.end_col_offset_idx,header:{column:c.column_header??null,row:c.row_header??null,section:c.row_section??null},contentState:c.text.length?'text':'empty',verticalMerge:null,source:{kind:'docling-cell',artifactId:evidence.artifactId,nodeRef:evidence.nodeRef,cellRef:c.id,nativeIndex:c.nativeIndex,viewId:view.id,viewTextStart:span.start,viewTextEnd:span.end,...(c.bbox?{bbox:copy(c.bbox)}:{})}};
  });
  return {cells,numRows:table.numRows,numCols:table.numCols,orientation:table.orientation,pagePieces:copy(evidence.nativeProvenance),sourceKind:'docling-table',diagnostics:[{code:'EXTRACTION_NOT_VERIFIED',message:'Точная привязка к извлечённому JSON не подтверждает правильность распознавания исходной таблицы.'}]};
}

/** Null only for an ordinary non-table clause. A lost native table is an error. */
export function readTableContent(document,clauseOrId){
  check(object(document)&&typeof document.id==='string'&&Array.isArray(document.clauses),'Нужен исходный документ.');
  const id=typeof clauseOrId==='string'?clauseOrId:clauseOrId?.id,found=document.clauses.filter(c=>c.id===id);check(found.length===1,'Исходный пункт не найден или его ID неоднозначен.');const clause=found[0];
  if(clause.table!==undefined)json(clause.table);
  if(typeof clauseOrId!=='string')check(same(clauseOrId,clause),'Передан изменённый пункт вместо исходного.');
  const state=sourceArtifactState(document);
  if(!clause.table){
    const nativeTable=clause.sourceEvidence?.nodeRef?.startsWith('#/tables/')||clause.sourceLineage?.spans?.some(s=>state?.views.get(s.viewId)?.sourceEvidence?.nodeRef?.startsWith('#/tables/'));
    check(clause.kind!=='table'&&!nativeTable,'Табличный текст изменён без текущей карты ячеек; чистое представление недоступно.','TABLE_CONTENT_UNAVAILABLE');return null;
  }
  check(typeof clause.text==='string','У таблицы нет исходного текста.');
  let data;
  if(clause.table.protocol==='table-geometry-review/1'){
    const reviewed=state?.geometryTables.get(clause.structureBlockId);check(reviewed,'Операторская карта геометрии не прошла проверку происхождения.');
    data=native(reviewed.effective,{sourceEvidence:reviewed.view.sourceEvidence},state);
    data.sourceKind='operator-reviewed-docling-table';
    data.diagnostics.push({code:'OPERATOR_GEOMETRY_REVIEW',message:'Диапазоны выбранных ячеек изменены оператором; native JSON, его исходные координаты и тексты сохранены отдельно. Это не подтверждение правильности всей таблицы.'});
    for(const cell of data.cells){const original=clause.table.originalTable.cells.find(c=>c.id===cell.id),originalRange={rowStart:original.start_row_offset_idx,rowEnd:original.end_row_offset_idx,columnStart:original.start_col_offset_idx,columnEnd:original.end_col_offset_idx},changed=Object.entries(originalRange).some(([k,v])=>cell[k]!==v);cell.source.geometryProvenance={kind:changed?'operator_changed':'retained_extraction',originalRange,reviewPlanSha256:clause.table.reviews.at(-1).plan.planSha256};}
  }else data=clause.table.protocol==='docling-table/1'?native(clause.table,clause,state):legacy(clause.table,clause);
  const {positions,holes}=topology(data.cells,data.numRows,data.numCols);
  if(data.sourceKind==='docling-table')check(same(holes,clause.table.holes),'Изменена карта неизвестных позиций.');
  const diagnostics=[...data.diagnostics];
  if(holes.length)diagnostics.push({code:'UNKNOWN_TABLE_POSITIONS',holes:copy(holes),message:'Пропуски не означают пустые ячейки или продолжение соседней строки; нужна сверка с оригиналом.'});
  if(data.cells.some(c=>c.verticalMerge))diagnostics.push({code:'LEGACY_VERTICAL_MERGE_UNRESOLVED',message:'Метки вертикального объединения сохранены, но цепочки restart/continue не превращены в предполагаемые объединённые ячейки.'});
  if(data.pagePieces.length>1)diagnostics.push({code:'MULTIPLE_PAGE_PIECES',message:'Фрагменты таблицы сохранены раздельно в происхождении; связи ячеек с отдельными страницами не выведены.'});
  if(data.orientation!=='rot_0'&&data.orientation!=='unknown')diagnostics.push({code:'ROTATED_TABLE',message:'Ориентация сохранена; координаты и порядок не поворачивались.'});
  if(data.sourceKind==='legacy-docx-table'&&data.cells.some(c=>c.sourceText.includes('[Таблица ')))diagnostics.push({code:'LEGACY_NESTED_CONTENT',message:'Вложенная таблица уже представлена текстом прежнего парсера; её геометрия не восстановлена.'});
  const snapshot={protocol:TABLE_CONTENT_PROTOCOL,source:{documentId:document.id,clauseId:clause.id,clauseTextSha256:textHash(clause.text),clauseMetadataSha256:hash(clause),tableMetadataSha256:hash(clause.table),artifactManifestSha256:state?hash(state.manifest):null,kind:data.sourceKind,provenanceStatus:data.sourceKind==='operator-reviewed-docling-table'?'operator_geometry_native_text_bound':state&&data.sourceKind==='docling-table'?'native_json_bound_extraction_unverified':'legacy_extractor_metadata_unverified',...(clause.sourcePart?{sourcePart:clause.sourcePart}:{})},numRows:data.numRows,numCols:data.numCols,orientation:data.orientation,cells:data.cells,holes,pagePieces:data.pagePieces,diagnostics};
  snapshot.geometrySha256=hash(geometry(snapshot));snapshot.sourceTableSha256=hash(payload(snapshot));return freeze(snapshot);
}

/** Replay against the current document; self-consistent hashes alone are not admission. */
export function validateTableContent(document,snapshot){
  check(object(snapshot)&&snapshot.protocol===TABLE_CONTENT_PROTOCOL,'Неподдерживаемое представление таблицы.');const expected=readTableContent(document,snapshot.source?.clauseId);check(expected&&same(expected,snapshot),'Представление таблицы устарело или подменено.');return snapshot;
}

/** A complete ID→text map, never a partial patch or model-supplied grid. */
export function renderTableContent(snapshot,textsById){
  json(snapshot);check(snapshot?.protocol===TABLE_CONTENT_PROTOCOL&&snapshot.sourceTableSha256===hash(payload(snapshot))&&snapshot.geometrySha256===hash(geometry(snapshot)),'Повреждено представление таблицы.');
  const {positions,holes}=topology(snapshot.cells,snapshot.numRows,snapshot.numCols);check(same(holes,snapshot.holes),'Повреждены неизвестные позиции.');
  if(textsById!==undefined)check(object(textsById)&&Object.keys(textsById).length===snapshot.cells.length&&snapshot.cells.every(c=>own(textsById,c.id)&&typeof textsById[c.id]==='string'),'Нужен полный набор текстов по точным ID ячеек.');
  const texts=new Map(snapshot.cells.map(c=>[c.id,textsById===undefined?c.sourceText:textsById[c.id]]));check([...texts.values()].reduce((n,s)=>n+s.length,0)<=TABLE_CONTENT_LIMITS.textCharacters,'Переведённая таблица превышает 180 000 символов.','TABLE_CONTENT_LIMIT');
  const rows=Array.from({length:snapshot.numRows},(_,row)=>({row,slots:Array.from({length:snapshot.numCols},(_,column)=>{const c=positions.get(row+':'+column);return !c?{kind:'unknown',row,column}:c.rowStart===row&&c.columnStart===column?{kind:'cell',row,column,cellId:c.id,text:texts.get(c.id),rowSpan:c.rowEnd-c.rowStart,columnSpan:c.columnEnd-c.columnStart,header:copy(c.header),verticalMerge:c.verticalMerge}:{kind:'covered',row,column,cellId:c.id};})}));
  const list=holes.length>0||snapshot.pagePieces.length>1||!['rot_0','unknown'].includes(snapshot.orientation)||snapshot.cells.some(c=>c.verticalMerge||c.rowEnd-c.rowStart>1||c.columnEnd-c.columnStart>1||/[\r\n\t]/.test(texts.get(c.id)));
  let text='';const textSpans=[],generatedSpans=[];
  const generated=(value,kind)=>{if(!value)return;check(text.length+value.length<=TABLE_CONTENT_LIMITS.textCharacters,'Чистое представление таблицы превышает 180 000 символов.','TABLE_CONTENT_LIMIT');const start=text.length;text+=value;generatedSpans.push({start,end:text.length,kind});};
  const content=c=>{const start=text.length,value=texts.get(c.id);check(text.length+value.length<=TABLE_CONTENT_LIMITS.textCharacters,'Чистое представление таблицы превышает 180 000 символов.','TABLE_CONTENT_LIMIT');text+=value;textSpans.push({start,end:text.length,cellId:c.id,sourceSha256:c.sourceSha256,kind:value===c.sourceText?'source_text':'mapped_text'});};
  if(snapshot.source.kind==='operator-reviewed-docling-table')generated('Таблица — объединения ячеек изменены оператором.','operator_geometry_notice');
  if(!list){for(const row of rows){if(row.row)generated('\n','row_separator');for(const slot of row.slots){if(slot.column)generated('\t','cell_separator');if(slot.kind==='cell')content(positions.get(slot.row+':'+slot.column));}}}
  else{
    const range=(a,b)=>b-a>1?`${a+1}–${b}`:`${a+1}`;
    const holeStarts=new Map(holes.map(h=>[h.row+':'+h.startColumn,h]));
    for(const row of rows)for(const slot of row.slots){if(slot.kind==='covered'||slot.kind==='unknown'&&!holeStarts.has(slot.row+':'+slot.column))continue;if(text)generated('\n\n','cell_separator');
      if(slot.kind==='unknown'){generated(`Строка ${slot.row+1}, столбец ${range(slot.column,holeStarts.get(slot.row+':'+slot.column).endColumn)}: [содержимое не установлено]`,'unknown_position');continue;}
      const c=positions.get(slot.row+':'+slot.column);generated(`Строка ${range(c.rowStart,c.rowEnd)}, столбец ${range(c.columnStart,c.columnEnd)}:\n`,'cell_label');content(c);if(!texts.get(c.id))generated(c.sourceText.length?'[пустой текст после редакции]':'[пусто в извлечённой ячейке]','empty_cell_label');
    }
  }
  return freeze({text,rows,textSpans,generatedSpans,mode:list?'cell-list':'grid-text',sourceTableSha256:snapshot.sourceTableSha256,geometrySha256:snapshot.geometrySha256,diagnostics:copy(snapshot.diagnostics)});
}
