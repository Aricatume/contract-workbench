import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import JSZip from 'jszip';
import {importDoclingDocument,validateDoclingDocument} from '../core/document-ingestion.js';
import {readTableContent,renderTableContent} from '../core/table-content.js';
import {prepareTableGeometryReview,applyTableGeometryReview,validateTableGeometryRevision} from '../core/table-geometry-review.js';
import {sourceArtifactState} from '../core/source-artifacts.js';
import {translateTable,validateTableTranslation} from '../core/table-translation.js';
import {exportSourceDocument} from '../core/export.js';
import {createProject,parseProject} from '../src/project.js';
import {partitionStructure,materializePartitionSelection} from '../core/contract-structure.js';
import {deriveRevision} from '../core/revisions.js';

const dir=new URL('./fixtures/ingestion/docling-1.40.0/',import.meta.url);
const manifest=JSON.parse(await readFile(new URL('manifest.json',dir),'utf8'));
const settings={provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'controlled:test'};
const decision={confirmed:true,operatorLabel:'Controlled synthetic review'};
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x!==null&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const rehashPlan=plan=>{const {planSha256,...body}=plan;plan.planSha256=createHash('sha256').update(canonical(body)).digest('hex');};
const range=c=>Object.fromEntries(['rowStart','rowEnd','columnStart','columnEnd'].map(k=>[k,c[k]]));
const fix=(c,extra)=>({cellId:c.id,before:range(c),after:{...range(c),...extra}});
async function captured03(){const e=manifest.entries.find(e=>e.id==='03-merged-multiline-blank');return importDoclingDocument(await readFile(new URL(e.file,dir),'utf8'),{sourceFileHash:e.request.sha256,filename:e.request.filename,extractorVersion:'docling/2.154.0;docling-core/2.108.0',options:e.request.options});}
function plan(document,changes){const clause=document.clauses.find(c=>c.table),snapshot=readTableContent(document,clause);return prepareTableGeometryReview({document,clauseId:clause.id,expectedSourceTableSha256:snapshot.sourceTableSha256,changes:changes(snapshot)});}
const all03=s=>[0,1,8,10,11,12,13].map(i=>fix(s.cells[i],{rowEnd:s.cells[i].rowEnd+1}));
const ref=$ref=>({$ref});
async function simple(cells,rows=2,cols=2){const group=(id,children=[])=>({self_ref:id,parent:null,children:children.map(ref),name:'root',label:'unspecified',content_layer:'body'});return importDoclingDocument({schema_name:'DoclingDocument',version:'1.12.0',name:'Synthetic',body:group('#/body',['#/tables/0']),furniture:group('#/furniture'),groups:[],texts:[],pages:{},tables:[{self_ref:'#/tables/0',parent:ref('#/body'),children:[],label:'table',content_layer:'body',prov:[],data:{num_rows:rows,num_cols:cols,orientation:'rot_0',table_cells:cells}}]},{sourceFileHash:'a'.repeat(64),filename:'synthetic.pdf',extractorVersion:'docling/2.154.0;docling-core/2.108.0',options:{}});}
const cell=(text,row,col)=>({text,start_row_offset_idx:row,end_row_offset_idx:row+1,start_col_offset_idx:col,end_col_offset_idx:col+1,row_span:1,col_span:1});

test('captured03: seven explicit spans repair ownership only; raw, text, amounts and remaining unknown stay exact',async()=>{
 const doc=await captured03(),before=JSON.stringify(doc),old=readTableContent(doc,doc.clauses.find(c=>c.table));
 const p=plan(doc,all03);assert.ok(Object.isFrozen(p)&&Object.isFrozen(p.changes[0].after));
 const result=applyTableGeometryReview({document:doc,plan:p,decision}),current=readTableContent(result,p.source.clauseId);
 assert.equal(JSON.stringify(doc),before);assert.notEqual(result.id,doc.id);assert.equal(result.type,'table-geometry-revision');
 assert.deepEqual(result.sourceArtifacts,doc.sourceArtifacts);assert.deepEqual(current.cells.map(c=>[c.id,c.sourceText,c.sourceSha256]),old.cells.map(c=>[c.id,c.sourceText,c.sourceSha256]));
 assert.equal(current.cells.length,26);assert.equal(current.cells.filter(c=>c.sourceText==='125.00').length,2);
 assert.deepEqual(current.holes,[{row:4,startColumn:3,endColumn:4}]);
 assert.equal(current.cells[10].rowEnd,4);assert.equal(current.cells[14].sourceText,'Continuation: size DN15');
 assert.equal(renderTableContent(current).rows[3].slots[2].cellId,old.cells[10].id);
 assert.equal(current.source.provenanceStatus,'operator_geometry_native_text_bound');
 assert.equal(current.cells[10].source.geometryProvenance.kind,'operator_changed');assert.equal(current.cells[14].source.geometryProvenance.kind,'retained_extraction');
 assert.ok(current.diagnostics.some(d=>d.code==='OPERATOR_GEOMETRY_REVIEW'));
 assert.notEqual(current.geometrySha256,old.geometrySha256);assert.notEqual(current.sourceTableSha256,old.sourceTableSha256);
 assert.equal(validateTableGeometryRevision(JSON.parse(JSON.stringify(result))).id,result.id);
 assert.throws(()=>validateDoclingDocument({...result,type:'docling'}));
 const project=createProject({documents:[doc,result],jobs:[],packets:[]});
 assert.deepEqual(parseProject(JSON.stringify(project)).workspace.documents,[doc,result]);
});

test('generic row/column expansion is allowed only into unowned slots, including upwards/leftwards',async()=>{
 const doc=await simple([cell('125.00',1,1)]),p=plan(doc,s=>[fix(s.cells[0],{rowStart:0,columnStart:0})]);
 const result=applyTableGeometryReview({document:doc,plan:p,decision}),snapshot=readTableContent(result,result.clauses[0]);
 assert.deepEqual(range(snapshot.cells[0]),{rowStart:0,rowEnd:2,columnStart:0,columnEnd:2});assert.equal(snapshot.cells[0].sourceText,'125.00');assert.deepEqual(snapshot.holes,[]);
});

test('occupied text and known blank cells cannot be overwritten; independent pending edits cannot claim the same unknown slot',async()=>{
 for(const text of ['Other','']){
  const doc=await simple([cell('Value',0,0),cell(text,0,1)]);
  assert.throws(()=>plan(doc,s=>[fix(s.cells[0],{columnEnd:2})]),{code:'TABLE_GEOMETRY_OVERLAP'});
 }
 const doc=await simple([cell('Left',0,0),cell('Right',0,2)],1,3);
 assert.throws(()=>plan(doc,s=>[fix(s.cells[0],{columnEnd:2}),fix(s.cells[1],{columnStart:1})]),{code:'TABLE_GEOMETRY_OVERLAP'});
});

test('no-op, shrink, out-of-bounds, fractional, unknown/duplicate IDs and stale before are refused',async()=>{
 const doc=await simple([cell('Value',0,0)]);
 for(const fn of [s=>[fix(s.cells[0],{})],s=>[fix(s.cells[0],{rowEnd:0})],s=>[fix(s.cells[0],{rowEnd:3})],s=>[fix(s.cells[0],{rowEnd:1.5})],s=>[{...fix(s.cells[0],{rowEnd:2}),cellId:'foreign'}],s=>[fix(s.cells[0],{rowEnd:2}),fix(s.cells[0],{rowEnd:2})],s=>[{...fix(s.cells[0],{rowEnd:2}),before:{...range(s.cells[0]),columnStart:1}}],s=>[{...fix(s.cells[0],{rowEnd:2}),text:'999'}]])assert.throws(()=>plan(doc,fn));
});

test('explicit decision and exact current full document are required before apply',async()=>{
 const doc=await simple([cell('Value',0,0)]),p=plan(doc,s=>[fix(s.cells[0],{rowEnd:2})]);
 for(const d of [{confirmed:false,operatorLabel:'x'},{confirmed:true,operatorLabel:'  '},{confirmed:true},{...decision,certified:true}])assert.throws(()=>applyTableGeometryReview({document:doc,plan:p,decision:d}));
 const other={...doc,id:'different'};assert.throws(()=>applyTableGeometryReview({document:other,plan:p,decision}));
 const stale={...doc,name:'renamed'};assert.throws(()=>applyTableGeometryReview({document:stale,plan:p,decision}));
 const forged=structuredClone(p);forged.after.cells[0].rowEnd=99;assert.throws(()=>applyTableGeometryReview({document:doc,plan:forged,decision}));
});

test('forged native text, effective geometry, provenance, parent and outside-table content fail storage replay',async()=>{
 const doc=await captured03(),result=applyTableGeometryReview({document:doc,plan:plan(doc,all03),decision});
 const index=result.clauses.findIndex(c=>c.table),blockId=result.clauses[index].structureBlockId;
 for(const change of [
  d=>d.sourceArtifacts[0].raw.tables[0].data.table_cells[10].text='999',
  d=>d.provenance.parentDocumentId='foreign',
  d=>d.provenance.decision.operatorLabel='forged label',
  d=>d.clauses[index].table.reviews.at(-1).sourceWitness.document.name='changed parent',
  d=>d.provenance.extractionCorrectnessEstablished=true,
  d=>{d.sourceBlocks.find(b=>b.id===blockId).table.changes[0].after.rowEnd=6;d.clauses[index].table=structuredClone(d.sourceBlocks.find(b=>b.id===blockId).table);},
  d=>{d.clauses[0].text='Injected';d.sourceBlocks[0].text='Injected';d.text=d.sourceBlocks.map(b=>b.text).join('\n\n');}
 ]){const bad=structuredClone(result);change(bad);assert.throws(()=>sourceArtifactState(bad));}
});

test('a second explicit review preserves first review, can be reopened and cannot replay the stale first plan',async()=>{
 const doc=await simple([cell('Value',0,0)]),first=plan(doc,s=>[fix(s.cells[0],{rowEnd:2})]),one=applyTableGeometryReview({document:doc,plan:first,decision});
 assert.throws(()=>applyTableGeometryReview({document:one,plan:first,decision}));
 const second=plan(one,s=>[fix(s.cells[0],{columnEnd:2})]),two=applyTableGeometryReview({document:one,plan:second,decision});
 assert.equal(two.clauses[0].table.reviews.length,2);assert.equal(two.clauses[0].table.reviews[0].plan.planSha256,first.planSha256);
 assert.equal(validateTableGeometryRevision(JSON.parse(JSON.stringify(two))).id,two.id);assert.deepEqual(readTableContent(two,two.clauses[0]).holes,[]);
});

test('reviewed source exports clean exact values and translates via controlled callback without changing numeric cells or geometry',async()=>{
 const doc=await captured03(),result=applyTableGeometryReview({document:doc,plan:plan(doc,all03),decision}),clause=result.clauses.find(c=>c.table),snapshot=readTableContent(result,clause);
 const txt=(await exportSourceDocument(result,'txt')).buffer.toString('utf8');assert.match(txt,/Строка 3–4, столбец 3:/);assert.match(txt,/объединения ячеек изменены оператором/);assert.match(txt,/V-101/);assert.doesNotMatch(txt,/\[Docling|\[Cell |table_cells/);
 const zip=await JSZip.loadAsync((await exportSourceDocument(result,'docx')).buffer),xml=await zip.file('word/document.xml').async('string');assert.match(xml,/12\.50/);assert.match(xml,/Continuation: size DN15/);assert.doesNotMatch(xml,/\[Docling|\[Cell |table_cells/);
 let calls=0;const translation=await translateTable({document:result,clause,language:'ru',request:{settings},completeFn:async(_s,m)=>{calls++;const targets=m.filter(x=>x.role==='user').map(x=>{try{return JSON.parse(x.content);}catch{return null;}}).find(x=>x?.targets)?.targets;assert.ok(targets);return JSON.stringify({translations:Object.fromEntries(targets.map(t=>[t.id,t.text]))});}});
 assert.ok(calls>0);assert.equal(translation.tableTranslation.geometrySha256,snapshot.geometrySha256);
 assert.deepEqual(translation.tableTranslation.cells.map(c=>c.text),snapshot.cells.map(c=>c.sourceText));validateTableTranslation(result,clause,translation);
});

test('structure partition and whole-table materialization retain reviewed geometry and exact native cell evidence',async()=>{
 const doc=await simple([cell('Value',0,0)]),result=applyTableGeometryReview({document:doc,plan:plan(doc,s=>[fix(s.cells[0],{rowEnd:2})]),decision});
 const snapshot=await partitionStructure({document:result,settings,completeFn:async(_s,m)=>{const request=JSON.parse(m[1].content);return JSON.stringify({partitions:Object.fromEntries(request.current.map(f=>[f.fragmentId,{units:[{startAnchor:f.text.slice(0,Math.min(200,f.text.length)),kind:'table',language:'und',uncertainty:[]}]}])),unresolved:[]});}});
 const projected=await materializePartitionSelection({document:result,partitionSnapshot:snapshot,review:{protocol:'contract-structure/2',analysisSha256:'a'.repeat(64),links:[],groups:[],unresolved:[],warnings:[]},selection:{confirmed:true,acceptedLinkIds:[],excludedSegmentIds:[]}});
 const a=readTableContent(result,result.clauses[0]),b=readTableContent(projected,projected.clauses[0]);
 assert.deepEqual(b.cells,a.cells);assert.equal(b.geometrySha256,a.geometrySha256);assert.deepEqual(projected.sourceArtifacts,result.sourceArtifacts);
 createProject({documents:[projected],jobs:[],packets:[]});
});

test('source admission memo is invocation-only: later mutations cannot reuse an earlier validated state',async()=>{
 const doc=await simple([cell('Value',0,0)]),result=applyTableGeometryReview({document:doc,plan:plan(doc,s=>[fix(s.cells[0],{rowEnd:2})]),decision});
 sourceArtifactState(result);result.clauses[0].table.changes[0].after.rowEnd=999;
 assert.throws(()=>sourceArtifactState(result));
});

test('retained table after generic edit still replays historical document/table/geometry bindings, not just self-consistent hashes',async()=>{
 const doc=await captured03(),reviewed=applyTableGeometryReview({document:doc,plan:plan(doc,all03),decision});
 const derived=deriveRevision({id:'synthetic-edit',task:'edit',status:'completed',documents:[reviewed],results:reviewed.clauses.map((c,i)=>({id:'r'+i,documentId:reviewed.id,clauseId:c.id,source:c.text,proposedText:c.text,changes:[],missingFacts:[]}))},[]);
 const clause=derived.clauses.find(c=>c.table),block=derived.sourceBlocks.find(b=>b.id===clause.structureBlockId);
 assert.equal(clause.table.reviews[0].sourceWitness.document.id,doc.id);
 sourceArtifactState(derived);createProject({documents:[derived],jobs:[],packets:[]});
 for(const field of ['documentId','documentSha256','sourceTableSha256','geometrySha256']){
  const bad=structuredClone(derived),c=bad.clauses.find(c=>c.table),p=c.table.reviews[0].plan;
  p.source[field]=field==='documentId'?'INVENTED_SOURCE':'0'.repeat(64);rehashPlan(p);
  bad.sourceBlocks.find(b=>b.id===block.id).table=structuredClone(c.table);
  assert.throws(()=>sourceArtifactState(bad),{code:'TABLE_GEOMETRY_BINDING'});
  assert.throws(()=>readTableContent(bad,c.id),{code:'TABLE_GEOMETRY_BINDING'});
  assert.throws(()=>createProject({documents:[bad],jobs:[],packets:[]}));
 }
 for(const mutate of [w=>delete w.document,w=>w.artifactIds.push('foreign'),w=>w.document.clauses[0].text='Forged source']){
  const bad=structuredClone(derived),c=bad.clauses.find(c=>c.table);mutate(c.table.reviews[0].sourceWitness);bad.sourceBlocks.find(b=>b.id===block.id).table=structuredClone(c.table);assert.throws(()=>sourceArtifactState(bad));
 }
 const oversized=structuredClone(derived),c=oversized.clauses.find(c=>c.table);c.table.reviews[0].sourceWitness.document.padding='x'.repeat(8*1024*1024);oversized.sourceBlocks.find(b=>b.id===block.id).table=structuredClone(c.table);
 assert.throws(()=>sourceArtifactState(oversized),{code:'TABLE_GEOMETRY_LIMIT'});
});
