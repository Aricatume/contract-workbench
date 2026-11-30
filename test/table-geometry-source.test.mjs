import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {geometryOriginalDocument} from '../src/table-geometry-source.js';
import {importDoclingDocument,validateDoclingDocument} from '../core/document-ingestion.js';
import {readTableContent} from '../core/table-content.js';
import {prepareTableGeometryReview,applyTableGeometryReview} from '../core/table-geometry-review.js';
import {deriveNegotiationRevision} from '../core/negotiation-revisions.js';
import {createProject,parseProject} from '../src/project.js';

const dir=new URL('./fixtures/ingestion/docling-1.40.0/',import.meta.url);
const manifest=JSON.parse(await readFile(new URL('manifest.json',dir),'utf8'));
const sha=value=>createHash('sha256').update(value).digest('hex');
async function captured(id='03-merged-multiline-blank'){
  const entry=manifest.entries.find(item=>item.id===id);return importDoclingDocument(await readFile(new URL(entry.file,dir),'utf8'),{sourceFileHash:entry.request.sha256,filename:entry.request.filename,extractorVersion:'docling/2.154.0;docling-core/2.108.0',options:entry.request.options});
}
function revise(document,index){
  const clause=document.clauses.find(item=>item.table),table=readTableContent(document,clause),cell=table.cells[index],before={rowStart:cell.rowStart,rowEnd:cell.rowEnd,columnStart:cell.columnStart,columnEnd:cell.columnEnd};
  const plan=prepareTableGeometryReview({document,clauseId:clause.id,expectedSourceTableSha256:table.sourceTableSha256,changes:[{cellId:cell.id,before,after:{...before,rowEnd:before.rowEnd+1}}]});
  return applyTableGeometryReview({document,plan,decision:{confirmed:true,operatorLabel:'Controlled fixture review'}});
}
const content=document=>Object.fromEntries(Object.entries(document).filter(([key])=>!['id','createdAt'].includes(key)));

test('captured03 original view reconstructs exact raw/wire/evidence without altering current or pretending to retain its UUID',async()=>{
  const document=await captured(),before=JSON.stringify(document),clauseId=document.clauses.find(item=>item.table).id;
  const one=await geometryOriginalDocument(document,clauseId),two=await geometryOriginalDocument(document,clauseId);
  validateDoclingDocument(one);assert.notEqual(one.id,document.id);assert.notEqual(one.id,two.id);assert.deepEqual(content(one),content(document));assert.deepEqual(content(two),content(one));assert.equal(JSON.stringify(document),before);
  assert.equal(one.sourceArtifacts[0].wire.text,document.sourceArtifacts[0].wire.text);assert.equal(one.sourceArtifacts[0].sourceFileSha256,document.sourceArtifacts[0].sourceFileSha256);assert.deepEqual(one.sourceArtifacts[0].wire.numericNormalizations,document.sourceArtifacts[0].wire.numericNormalizations);
});
test('two reviewed generations reopened without workspace parents still show original missing spans, not operator geometry',async()=>{
  const document=await captured(),one=revise(document,0),two=revise(one,1),project=parseProject(JSON.stringify(createProject({documents:[two],jobs:[],packets:[]}))).workspace;
  assert.equal(project.documents.length,1);const only=project.documents[0],before=JSON.stringify(only),clause=only.clauses.find(item=>item.table),original=await geometryOriginalDocument(only,clause.id);
  assert.deepEqual(content(original),content(document));assert.equal(original.type,'docling');assert.equal(original.provenance,undefined);assert.equal(readTableContent(only,clause).cells[0].rowEnd,2);assert.equal(readTableContent(original,original.clauses.find(item=>item.table)).cells[0].rowEnd,1);assert.equal(JSON.stringify(only),before);
});
function mergeJob(a,b){const documents=[a,b];return {id:'controlled-merge',task:'merge',status:'completed',request:{baseDocumentId:a.id},documents,results:documents.flatMap(document=>document.clauses.map((clause,index)=>({id:document.id+'-'+index,documentId:document.id,clauseId:clause.id,source:clause.text,proposedText:clause.text,changes:[],missingFacts:[],negotiation:{kind:document.id===a.id?'base':'addition',baseDocumentId:a.id,basisRef:{documentId:document.id,clauseId:clause.id},sourceRefs:[{documentId:document.id,clauseId:clause.id}],sourcePositions:[{documentId:document.id,clauseId:clause.id,documentName:document.name,number:clause.number,text:clause.text,sha256:sha(clause.text)}],status:'proposed_unagreed',tradeoff:'Controlled unchanged source',unresolved:[]}})))};}
test('a selected table in a multi-artifact revision resolves its own second source rather than the first artifact',async()=>{
  const a=await captured('01-ordinary-invoice'),b=await captured(),job=mergeJob(a,b),merged=deriveNegotiationRevision(job,job.results.map(row=>row.id)),before=JSON.stringify(merged);
  assert.equal(merged.sourceArtifacts.length,2);const table=merged.clauses.filter(clause=>clause.table).at(-1),original=await geometryOriginalDocument(merged,table.id);
  assert.deepEqual(content(original),content(b));assert.notEqual(original.sourceArtifacts[0].sourceFileSha256,merged.sourceArtifacts[0].sourceFileSha256);assert.equal(JSON.stringify(merged),before);
});
test('missing or forged artifacts, changed current geometry and unknown clause cannot produce an original view',async()=>{
  const document=await captured(),derived=revise(document,0),clauseId=derived.clauses.find(item=>item.table).id;
  for(const mutate of [d=>{d.sourceArtifacts=[];},d=>{delete d.sourceArtifacts;},d=>{d.sourceArtifacts[0].wire.text+=' ';},d=>{d.sourceArtifacts[0].raw.tables[0].data.table_cells[0].text='forged';},d=>{d.clauses.find(item=>item.table).table.changes[0].after.rowEnd=6;},d=>{d.sourceNativeViews[0].sourceEvidence.artifactId='foreign';}]){const bad=structuredClone(derived);mutate(bad);await assert.rejects(()=>geometryOriginalDocument(bad,clauseId));}
  await assert.rejects(()=>geometryOriginalDocument(derived,'missing-clause'));await assert.rejects(()=>geometryOriginalDocument(document,document.clauses.find(item=>!item.table).id),{code:'TABLE_GEOMETRY_SOURCE'});
});
