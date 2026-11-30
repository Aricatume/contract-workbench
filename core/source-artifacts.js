// Native Docling evidence is immutable. Derived text points to exact slices of
// validated adapter views, or is explicitly generated / supplied by an operator.
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {validateDoclingDocument,createDoclingEvidenceValidator} from './document-ingestion.js';
import {replayGeometryTable,validateTableGeometryRevision,TABLE_GEOMETRY_REVIEW_PROTOCOL} from './table-geometry-review.js';

const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const copy=x=>JSON.parse(JSON.stringify(x));
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':object(x)?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const hash=x=>bytesToHex(sha256(new TextEncoder().encode(canonical(x))));
const check=(ok,message)=>{if(!ok)throw Object.assign(new Error(message),{code:'SOURCE_ARTIFACT_BINDING'});};
const same=(a,b)=>canonical(a)===canonical(b);
const viewId=e=>e.artifactId+':'+e.nodeRef;
const nativeKeys=new Set(['sourceArtifacts','sourceNativeViews','sourceLineage','sourceEvidence','legacyTableSource']);
function containsEvidence(value){if(Array.isArray(value))return value.some(containsEvidence);if(!object(value))return false;if(value.protocol==='docling-table/1')return true;return Object.entries(value).some(([k,v])=>nativeKeys.has(k)||containsEvidence(v));}
function boundary(text,n){return Number.isInteger(n)&&n>=0&&n<=text.length&&!(n>0&&n<text.length&&/[\uD800-\uDBFF]/.test(text[n-1])&&/[\uDC00-\uDFFF]/.test(text[n]));}

export function validateSourceLineage(lineage,text,views){
  check(object(lineage)&&lineage.protocol==='source-lineage/1'&&Object.keys(lineage).every(k=>['protocol','spans'].includes(k))&&Array.isArray(lineage.spans)&&lineage.spans.length<=12000,'Повреждена карта происхождения текста.');
  let end=0;for(const s of lineage.spans){check(object(s)&&s.start===end&&boundary(text,s.start)&&boundary(text,s.end)&&s.end>=s.start,'Карта происхождения имеет пропуск, пересечение или неверную границу.');
    if(s.kind==='extracted_view'){
      check(Object.keys(s).every(k=>['kind','start','end','viewId','nativeStart','nativeEnd'].includes(k)),'Неизвестные поля native span.');const view=views.get(s.viewId);
      check(view&&boundary(view.text,s.nativeStart)&&boundary(view.text,s.nativeEnd)&&s.nativeEnd>=s.nativeStart&&view.text.slice(s.nativeStart,s.nativeEnd)===text.slice(s.start,s.end),'Текст не совпадает с указанным native диапазоном.');
    }else{
      check(['generated','user_edit'].includes(s.kind)&&Object.keys(s).every(k=>['kind','start','end','text','patchId'].includes(k))&&typeof s.text==='string'&&s.text===text.slice(s.start,s.end)&&(s.patchId===undefined||typeof s.patchId==='string'),'Новый текст должен быть явно отмечен, без притязания на native evidence.');
    }end=s.end;
  }check(end===text.length,'Не весь текущий текст имеет происхождение.');return lineage;
}

/** Returns null for legacy documents; never changes their hash or schema. */
let validationScope;
export function sourceArtifactState(document){
  // One synchronous replay may inspect the same immutable-in-this-call parent
  // several times. Never cache admission across public calls / mutations.
  const outer=validationScope===undefined;
  if(outer)validationScope={done:new WeakMap(),pending:new WeakSet()};
  const scope=validationScope;
  try{
    check(object(document),'Нужен документ.');
    if(scope.done.has(document))return scope.done.get(document);
    check(!scope.pending.has(document),'Циклическая ссылка на родительский документ.');
    scope.pending.add(document);
    const result=readSourceArtifactState(document);scope.done.set(document,result);return result;
  }finally{if(object(document))scope.pending.delete(document);if(outer)validationScope=undefined;}
}
function readSourceArtifactState(document){
  check(object(document),'Нужен документ.');
  if(document.sourceArtifacts===undefined){check(!containsEvidence(document),'Native evidence осталось без исходного артефакта.');return null;}
  const artifacts=document.sourceArtifacts;
  const checkEvidence=createDoclingEvidenceValidator(artifacts),native=document.type==='docling';
  let nativeViews;
  if(native){validateDoclingDocument(document);nativeViews=document.sourceBlocks.map(b=>({id:viewId(b.sourceEvidence),text:b.text,sourceEvidence:copy(b.sourceEvidence)}));}
  else{
    check(({structured:'selected-source-structure','party-revision':'party-replacement','edit-revision':'selected-edit-revision','negotiation-revision':'selected-negotiation-revision','table-geometry-revision':'table-geometry-review'})[document.type]===document.provenance?.kind,'Неизвестный тип производного документа с native evidence.');
    check(Array.isArray(document.sourceNativeViews)&&document.sourceNativeViews.length>0&&document.sourceNativeViews.length<=6000,'Производная редакция потеряла native views.');nativeViews=document.sourceNativeViews;
  }
  const views=new Map(),geometryTables=new Map();let chars=0;
  for(const v of nativeViews){check(object(v)&&Object.keys(v).every(k=>['id','text','sourceEvidence'].includes(k))&&typeof v.text==='string'&&object(v.sourceEvidence)&&v.id===viewId(v.sourceEvidence)&&!views.has(v.id),'Повреждён или повторён native view.');chars+=v.text.length;check(chars<=1000000,'Native views превышают допустимый размер.');checkEvidence(v.sourceEvidence,{text:v.text});views.set(v.id,v);}
  if(!native){
    check(Array.isArray(document.sourceBlocks)&&Array.isArray(document.clauses),'Производная редакция потеряла исходные блоки.');
    const blocks=new Map();for(const b of document.sourceBlocks){check(object(b)&&typeof b.id==='string'&&!blocks.has(b.id)&&typeof b.text==='string'&&b.sourceEvidence===undefined,'Native evidence нельзя присвоить изменённому блоку как текущую цитату.');validateSourceLineage(b.sourceLineage,b.text,views);
      if(b.table!==undefined){
        if(b.table.protocol===TABLE_GEOMETRY_REVIEW_PROTOCOL){check(b.legacyTableSource===undefined,'Операторскую геометрию нельзя выдать за legacy metadata.');const replay=replayGeometryTable(b.table,views,checkEvidence,artifacts);check(b.text===replay.text&&same(b.sourceLineage,replay.sourceLineage),'Операторская таблица расходится с исходными текстами или подтверждённой геометрией.');geometryTables.set(b.id,replay);}
        else if(b.table.protocol==='docling-table/1'){check(b.legacyTableSource===undefined,'Docling table нельзя выдать за legacy metadata.');const spans=b.sourceLineage.spans,view=views.get(spans[0]?.viewId);let offset=0;check(view&&b.text===view.text&&spans.every(s=>{const ok=s.kind==='extracted_view'&&s.viewId===view.id&&s.nativeStart===offset;offset=s.nativeEnd;return ok;})&&offset===view.text.length,'Native ячейки нельзя сохранить как текущие после изменения текста таблицы.');checkEvidence(view.sourceEvidence,{text:b.text,table:b.table});}
        else{const p=b.legacyTableSource;check(object(p)&&Object.keys(p).every(k=>['protocol','documentId','clauseId','textSha256','tableSha256','status'].includes(k))&&p.protocol==='legacy-table-parent/1'&&p.status==='legacy_extractor_metadata_unverified'&&typeof p.documentId==='string'&&typeof p.clauseId==='string'&&p.textSha256===hash(b.text)&&p.tableSha256===hash(b.table),'Изменены сохранённые метаданные legacy таблицы.');}
      }else check(b.legacyTableSource===undefined,'Legacy table metadata осталось после изменения/удаления таблицы.');
      blocks.set(b.id,b);
    }
    check(document.text===document.sourceBlocks.map(b=>b.text).join('\n\n'),'Полный текст производной редакции расходится с блоками.');
    const nonempty=document.sourceBlocks.filter(b=>b.text.trim());check(nonempty.length===document.clauses.length,'Нарушено полное соответствие пунктов непустым исходным блокам.');
    for(const [i,c] of document.clauses.entries()){const b=blocks.get(c.structureBlockId);check(b&&b===nonempty[i]&&c.text===b.text&&same(c.sourceLineage,b.sourceLineage)&&same(c.table,b.table)&&same(c.legacyTableSource,b.legacyTableSource)&&c.sourceEvidence===undefined,'Пункт расходится с порядком или картой происхождения блока.');}
    // Historical locations and parent metadata may contain native evidence, but
    // that evidence must still resolve; it does not authenticate new text.
    const scan=value=>{if(Array.isArray(value)){value.forEach(scan);return;}if(!object(value))return;for(const [k,v] of Object.entries(value)){if(k==='sourceEvidence')checkEvidence(v);else if(!['sourceArtifacts','sourceNativeViews'].includes(k))scan(v);}};
    scan(document);
    if(document.type==='table-geometry-revision')validateTableGeometryRevision(document);
  }
  const manifest={protocol:'source-artifact-manifest/1',artifacts:artifacts.map(a=>({id:a.id,artifactSha256:a.artifactSha256,rawSha256:a.rawSha256,wireSha256:a.wire?.sha256??null,sourceFileSha256:a.sourceFileSha256,extractorVersion:a.extractorVersion})),nativeViews:nativeViews.map(v=>({id:v.id,textSha256:hash(v.text),evidenceSha256:hash(v.sourceEvidence)}))};
  return {native,artifacts,nativeViews,views,manifest,geometryTables};
}

export function sourceLineageFor(block,state){
  if(!state)return undefined;
  if(block.sourceEvidence){const id=viewId(block.sourceEvidence),view=state.views.get(id);check(view&&view.text===block.text,'Native блок изменён.');return {protocol:'source-lineage/1',spans:[{kind:'extracted_view',start:0,end:block.text.length,viewId:id,nativeStart:0,nativeEnd:block.text.length}]};}
  validateSourceLineage(block.sourceLineage,block.text,state.views);return copy(block.sourceLineage);
}

export function sliceSourceLineage(lineage,text,start,end){
  check(boundary(text,start)&&boundary(text,end)&&end>=start,'Неверный диапазон проекции происхождения.');
  return {protocol:'source-lineage/1',spans:lineage.spans.filter(s=>s.start<end&&s.end>start).map(s=>{const left=Math.max(start,s.start),right=Math.min(end,s.end),result={...copy(s),start:left-start,end:right-start};if(s.kind==='extracted_view'){result.nativeStart=s.nativeStart+left-s.start;result.nativeEnd=s.nativeStart+right-s.start;}else result.text=text.slice(left,right);return result;})};
}

export function combineSourceLineage(parts){
  let offset=0;const spans=[];for(const {text,lineage} of parts){for(const span of lineage.spans)spans.push({...copy(span),start:span.start+offset,end:span.end+offset});offset+=text.length;}return {protocol:'source-lineage/1',spans};
}
export const generatedSourceLineage=(text,kind='generated',patchId)=>({protocol:'source-lineage/1',spans:text.length?[{kind,start:0,end:text.length,text,...(patchId?{patchId}:{})}]:[]});
export const retainedSourceArtifacts=state=>state?{sourceArtifacts:copy(state.artifacts),sourceNativeViews:copy(state.nativeViews)}:{};

/** Common metadata-only wrapper for selected edit and negotiation revisions. */
export function revisionSourceArtifacts(documents,clauses,parents,type){
  const states=new Map(documents.map(d=>[d.id,sourceArtifactState(d)]));if(![...states.values()].some(Boolean))return {clauses};
  check(['edit-revision','negotiation-revision'].includes(type)&&Array.isArray(parents)&&parents.length===clauses.length,'Нет полного происхождения редакции.');
  const artifacts=new Map(),views=new Map();for(const s of states.values())if(s){for(const a of s.artifacts){check(!artifacts.has(a.id)||same(artifacts.get(a.id),a),'Конфликт одинакового artifact ID.');artifacts.set(a.id,a);}for(const v of s.nativeViews){check(!views.has(v.id)||same(views.get(v.id),v),'Конфликт одинакового native view ID.');views.set(v.id,v);}}
  const oldKeys=new Set(['sourceClauseId','structureBlockId','sourceText','sourceSpans','sourceLocations','segmentIds','sourcePage','sourcePart','auxiliaryLabel','sourceLabel','readingOrder','table','sourceEvidence','sourceLineage','legacyTableSource']);
  const blocks=[],result=clauses.map((c,i)=>{
    const parent=parents[i],doc=documents.find(d=>d.id===parent.documentId),original=doc?.clauses.find(x=>x.id===parent.clauseId);check(original,'Исходный пункт редакции отсутствует.');
    const state=states.get(doc.id),unchanged=c.text===original.text;
    const lineage=unchanged&&state?sourceLineageFor(original,state):generatedSourceLineage(c.text,unchanged?'generated':'user_edit');
    const clean=Object.fromEntries(Object.entries(copy(c)).filter(([k])=>!oldKeys.has(k))),id='revision-source-'+(i+1),kind=c.kind||(original.table?'table':'paragraph');
    const current={...clean,sourceClauseId:original.id,sourceDocumentId:doc.id,kind,structureBlockId:id,sourceLineage:lineage,...(unchanged&&original.table?{table:copy(original.table)}:{})};
    // Preserve unchanged legacy geometry, but label its weaker provenance:
    // its parser metadata is not a Docling raw-cell attestation.
    if(current.table&&!['docling-table/1',TABLE_GEOMETRY_REVIEW_PROTOCOL].includes(current.table.protocol))current.legacyTableSource=original.legacyTableSource?copy(original.legacyTableSource):{protocol:'legacy-table-parent/1',documentId:doc.id,clauseId:original.id,textSha256:hash(c.text),tableSha256:hash(current.table),status:'legacy_extractor_metadata_unverified'};
    blocks.push({id,kind,text:c.text,sourceLineage:copy(lineage),...(current.table?{table:copy(current.table)}:{}),...(current.legacyTableSource?{legacyTableSource:copy(current.legacyTableSource)}:{})});return current;
  });
  return {type,clauses:result,sourceBlocks:blocks,text:blocks.map(b=>b.text).join('\n\n'),sourceArtifacts:copy([...artifacts.values()]),sourceNativeViews:copy([...views.values()])};
}
