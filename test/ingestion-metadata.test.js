import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {importDoclingDocument} from '../core/document-ingestion.js';
import {prepareStructure,partitionStructure,materializePartitionSelection,validatePartitionSnapshot} from '../core/contract-structure.js';
import {extractContractParties,planPartyReplacement,applyPartyReplacement} from '../core/contract-parties.js';
import {sourceArtifactState} from '../core/source-artifacts.js';
import {validateWorkspace} from '../core/workspace-validation.js';
import {createPacket,packetSourceHash} from '../core/document-packets.js';
import {createProject,parseProject} from '../src/project.js';
import {deriveRevision} from '../core/revisions.js';
import {deriveNegotiationRevision} from '../core/negotiation-revisions.js';

const settings={provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'controlled'};
const sha=s=>createHash('sha256').update(s).digest('hex');
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const ref=$ref=>({$ref});
const group=(self_ref,children=[])=>({self_ref,parent:null,children:children.map(ref),name:'root',label:'unspecified',content_layer:'body'});
function raw(){return {schema_name:'DoclingDocument',version:'1.12.0',name:'Synthetic',body:group('#/body',['#/texts/0','#/texts/1','#/tables/0']),furniture:group('#/furniture'),groups:[],texts:['Buyer: Old Ltd.\nPayment after acceptance.','Seller: Other Ltd.'].map((text,i)=>({self_ref:'#/texts/'+i,parent:ref('#/body'),children:[],label:'text',content_layer:'body',text,orig:text,prov:[]})),tables:[{self_ref:'#/tables/0',parent:ref('#/body'),children:[],label:'table',content_layer:'body',prov:[],data:{num_rows:1,num_cols:2,table_cells:[{start_row_offset_idx:0,end_row_offset_idx:1,start_col_offset_idx:0,end_col_offset_idx:1,text:'Item A'},{start_row_offset_idx:0,end_row_offset_idx:1,start_col_offset_idx:1,end_col_offset_idx:2,text:'100'}]}}],pages:{}};}
async function native(hash='a'){return importDoclingDocument(raw(),{sourceFileHash:hash.repeat(64),filename:'Synthetic.pdf',extractorVersion:'docling/2.154.0;docling-core/2.108.0',options:{metadataSentinel:'artifact-meta-not-model'}});}
function workspace(documents,packets=[]){return {schemaVersion:2,revision:0,documents,jobs:[],packets};}
function completePartition(_s,m){const input=JSON.parse(m[1].content);const rows=input.current.map(f=>{
  const units=[{startAnchor:f.text.slice(0,Math.min(35,f.text.length)),kind:f.sourceKind==='table'?'table':'clause',language:'en',uncertainty:[]}];
  if(f.text.includes('\nPayment'))units.push({startAnchor:'Payment after acceptance.',kind:'clause',language:'en',uncertainty:[]});
  return [f.fragmentId,{units}];
});return JSON.stringify({partitions:Object.fromEntries(rows),unresolved:[]});}
async function partition(doc){return partitionStructure({document:doc,settings,completeFn:completePartition});}
async function project(doc,snapshot,exclude=[]){return materializePartitionSelection({document:doc,partitionSnapshot:snapshot,review:{protocol:'contract-structure/2',analysisSha256:'f'.repeat(64),links:[],unresolved:[],warnings:[]},selection:{confirmed:true,acceptedLinkIds:[],excludedSegmentIds:exclude}});}
async function partyEdit(document){const analysis=await extractContractParties({document,settings,completeFn:async(_s,m)=>{const f=JSON.parse(m[1].content).current.find(x=>x.text.includes('Buyer: Old Ltd.'));return JSON.stringify({parties:[{partyId:'new',entityType:'legal_entity',role:'buyer',roleLabel:'Buyer',identityEvidence:{fragmentId:f.id,quote:'Buyer: Old Ltd.'},fields:[{key:'name',language:'en',value:'Old Ltd.',evidence:{fragmentId:f.id,quote:'Buyer: Old Ltd.'}}]}],unassigned:[],unresolved:[]});}});const plan=await planPartyReplacement({document,analysis,partyId:analysis.parties[0].id,decisions:[{fieldId:analysis.parties[0].fields[0].id,action:'replace',value:'New Import Ltd.'}]});return applyPartyReplacement({document,analysis,plan,acceptedPatchIds:plan.patches.map(p=>p.id),confirmed:true});}

test('legacy source and packet hashes remain exactly the previous formats',async()=>{
  const doc={id:'legacy',name:'Old.txt',clauses:[{id:'c1',text:'Old source'}],sourceBlocks:[{id:'b1',kind:'paragraph',text:'Old source'}]};
  assert.equal(sourceArtifactState(doc),null);assert.equal(packetSourceHash(doc),sha(JSON.stringify({id:doc.id,name:doc.name,clauses:doc.clauses})));
  const p=await prepareStructure(doc),old={documentId:doc.id,mode:'sourceBlocks',units:[{id:'U1',sourceBlockId:'b1',kind:'paragraph',text:'Old source'}]};assert.equal(p.source.sha256,sha(canonical(old)));assert.equal(p.source.sourceArtifactManifest,undefined);
});

test('native source snapshot binds artifact manifest without sending raw/options to model',async()=>{
  const doc=await native(),p=await prepareStructure(doc),changed=await native('b');changed.id=doc.id;const p2=await prepareStructure(changed);
  assert.notEqual(p.source.sha256,p2.source.sha256);assert.notEqual(packetSourceHash(doc),packetSourceHash(changed));assert.ok(p.source.sourceArtifactManifest.artifacts[0].artifactSha256);
  assert.ok(!JSON.stringify(p.plan.batches).includes('artifact-meta-not-model'));assert.ok(!JSON.stringify(p.source).includes('"raw"'));assert.ok(!JSON.stringify(p.source).includes('"wire"'));validateWorkspace(workspace([doc]));
});

test('wire/raw/evidence/cell tampering and orphan metadata fail before any controlled inference',async()=>{
  const doc=await native();for(const mutate of [d=>d.sourceArtifacts[0].raw.tables[0].data.table_cells[1].text='999',d=>d.sourceArtifacts[0].sourceFileSha256='b'.repeat(64),d=>d.sourceBlocks[0].sourceEvidence.nodeRef='#/texts/1',d=>d.clauses[2].table.cells[1].start_col_offset_idx=0,d=>delete d.sourceArtifacts]){const bad=structuredClone(doc);mutate(bad);let calls=0;await assert.rejects(partitionStructure({document:bad,settings,completeFn:()=>{calls++;return '{}';}}));assert.equal(calls,0);assert.throws(()=>validateWorkspace(workspace([bad])));assert.throws(()=>packetSourceHash(bad));}
});

test('partial source projection keeps exact native offsets, full artifact and whole native table',async()=>{
  const doc=await native(),before=JSON.stringify(doc),snapshot=await partition(doc),first=snapshot.segments.find(s=>s.text.startsWith('Buyer:'));
  const derived=await project(doc,snapshot,[first.id]);assert.equal(JSON.stringify(doc),before);validateWorkspace(workspace([derived]));assert.deepEqual(derived.sourceArtifacts,doc.sourceArtifacts);
  assert.ok(derived.clauses[0].text.startsWith('Payment'));const span=derived.clauses[0].sourceLineage.spans[0];assert.equal(span.nativeStart,doc.sourceBlocks[0].text.indexOf('Payment'));assert.equal(derived.clauses[0].sourceEvidence,undefined);
  assert.deepEqual(derived.clauses.at(-1).table,doc.clauses.at(-1).table);assert.ok(derived.sourceNativeViews.some(v=>v.sourceEvidence.nodeRef==='#/texts/0'));
  const again=await project(derived,await partition(derived));validateWorkspace(workspace([again]));assert.equal(again.clauses[0].sourceLineage.spans[0].nativeStart,span.nativeStart);
});

test('derived clauses must bijectively match nonempty source blocks in exact order',async()=>{
  const doc=await native(),derived=await project(doc,await partition(doc));
  for(const mutate of [d=>d.clauses.splice(1,1),d=>d.clauses.reverse(),d=>{d.clauses[1]={...structuredClone(d.clauses[0]),id:'different-id'};}]){const bad=structuredClone(derived);mutate(bad);assert.throws(()=>validateWorkspace(workspace([bad])),e=>e.code==='SOURCE_ARTIFACT_BINDING');}
});

test('derived span and native table tampering are rejected, including same text wrong native range',async()=>{
  const doc=await native(),derived=await project(doc,await partition(doc));
  for(const mutate of [d=>d.sourceNativeViews[0].text+='!',d=>{d.sourceBlocks[0].sourceLineage.spans[0].nativeStart++;d.clauses[0].sourceLineage=structuredClone(d.sourceBlocks[0].sourceLineage);},d=>{d.sourceBlocks.at(-1).table.cells[1].start_col_offset_idx=0;d.clauses.at(-1).table=structuredClone(d.sourceBlocks.at(-1).table);},d=>{d.sourceBlocks[0].sourceEvidence=doc.sourceBlocks[0].sourceEvidence;}]){const bad=structuredClone(derived);mutate(bad);assert.throws(()=>validateWorkspace(workspace([bad])));}
});

test('party replacement marks inserted text as user edit and survives parent deletion/project roundtrip',async()=>{
  const doc=await native(),original=JSON.stringify(doc),derived=await partyEdit(doc);assert.equal(JSON.stringify(doc),original);validateWorkspace(workspace([derived]));
  const c=derived.clauses[0],edit=c.sourceLineage.spans.find(s=>s.kind==='user_edit');assert.equal(c.text.slice(edit.start,edit.end),'New Import Ltd.');assert.equal(c.sourceEvidence,undefined);assert.equal(c.sourcePage,undefined);assert.ok(derived.provenance.parentClauseMetadata[0].metadata.sourceEvidence);
  assert.equal(derived.provenance.translationStatus,'new_source_requires_new_translation');const packet=createPacket(derived),project=createProject({documents:[derived],jobs:[],packets:[packet]}),restored=parseProject(JSON.stringify(project));
  assert.deepEqual(restored.workspace.documents,[derived]);assert.deepEqual(restored.workspace.packets,[packet]);assert.equal(restored.workspace.documents[0].sourceArtifacts.length,1);
  await prepareStructure(restored.workspace.documents[0]);
});

test('party replacement after structure projection preserves earlier native offsets',async()=>{
  const doc=await native(),selected=await project(doc,await partition(doc)),derived=await partyEdit(selected);validateWorkspace(workspace([derived]));
  assert.ok(derived.clauses[0].sourceLineage.spans.some(s=>s.kind==='user_edit'));assert.equal(derived.clauses[1].sourceLineage.spans[0].nativeStart,doc.clauses[0].text.indexOf('Payment'));await prepareStructure(derived);
});

function editJob(document){return {id:'edit',task:'edit',status:'completed',documents:[document],results:document.clauses.map((c,i)=>({id:'e'+i,documentId:document.id,clauseId:c.id,source:c.text,proposedText:i===0?'New agreed payment text.':c.text,changes:[],missingFacts:[]}))};}
test('generic edit revision carries native artifacts, while changed full text has no stale native metadata',async()=>{
  const doc=await native(),derived=deriveRevision(editJob(doc),['e0']);validateWorkspace(workspace([derived]));assert.equal(derived.type,'edit-revision');assert.deepEqual(derived.sourceArtifacts,doc.sourceArtifacts);
  assert.equal(derived.clauses[0].sourceLineage.spans[0].kind,'user_edit');assert.equal(derived.clauses[0].sourceEvidence,undefined);assert.equal(derived.clauses[0].sourcePart,undefined);assert.deepEqual(derived.clauses.at(-1).table,doc.clauses.at(-1).table);
  assert.deepEqual(parseProject(JSON.stringify(createProject({documents:[derived],jobs:[],packets:[]}))).workspace.documents,[derived]);
});

function negotiationJob(a,b){const documents=[a,b],results=documents.flatMap(document=>document.clauses.map((c,i)=>({id:document.id+'-'+i,documentId:document.id,clauseId:c.id,source:c.text,proposedText:c.text,changes:[],missingFacts:[],negotiation:{kind:document.id===a.id?'base':'addition',baseDocumentId:a.id,basisRef:{documentId:document.id,clauseId:c.id},sourceRefs:[{documentId:document.id,clauseId:c.id}],sourcePositions:[{documentId:document.id,clauseId:c.id,documentName:document.name,number:c.number,text:c.text,sha256:sha(c.text)}],status:'proposed_unagreed',tradeoff:'Synthetic unchanged candidate',unresolved:[]}})));return {id:'merge',task:'merge',status:'completed',request:{baseDocumentId:a.id},documents,results};}
test('negotiation revision preserves artifacts from all parents with exact dedupe and explicit changed text',async()=>{
  const a=await native(),b=await native('b'),job=negotiationJob(a,b),chosen=job.results.map(r=>r.id),derived=deriveNegotiationRevision(job,chosen,{[job.results[0].id]:'Agreed synthetic text.'});validateWorkspace(workspace([derived]));assert.equal(derived.sourceArtifacts.length,2);assert.equal(derived.clauses[0].sourceLineage.spans[0].kind,'user_edit');assert.equal(derived.clauses[3].sourceLineage.spans[0].kind,'extracted_view');
  const duplicate=structuredClone(a);duplicate.id='same-artifact-other-document';const dedupJob=negotiationJob(a,duplicate),dedup=deriveNegotiationRevision(dedupJob,dedupJob.results.map(r=>r.id));assert.equal(dedup.sourceArtifacts.length,1);validateWorkspace(workspace([dedup]));
  assert.deepEqual(parseProject(JSON.stringify(createProject({documents:[derived],jobs:[],packets:[]}))).workspace.documents,[derived]);
});

test('mixed-parent negotiation preserves unchanged legacy table geometry even when Docling additions are not selected',async()=>{
  const nativeDoc=await native(),legacy={id:'legacy-base',name:'Legacy.docx',clauses:[{id:'legacy-table',number:'Table 1',kind:'table',text:'[Таблица 1]\n[Строка 1]\n[Столбец 2]\n100\n[/Строка]\n[/Таблица 1]',table:{index:1,rows:[{index:1,cells:[{row:1,column:2,columnSpan:1,rowSpan:1,verticalMerge:null,text:'100',sourceText:'100'}]}]}}]};
  const job=negotiationJob(legacy,nativeDoc),derived=deriveNegotiationRevision(job,job.results.filter(r=>r.documentId===legacy.id).map(r=>r.id));
  assert.deepEqual(derived.clauses[0].table,legacy.clauses[0].table);assert.equal(derived.clauses[0].legacyTableSource.status,'legacy_extractor_metadata_unverified');validateWorkspace(workspace([derived]));
  const projected=await project(derived,await partition(derived));assert.deepEqual(projected.clauses[0].table,legacy.clauses[0].table);validateWorkspace(workspace([projected]));
  const corrupted=structuredClone(derived);corrupted.clauses[0].table.rows[0].cells[0].column=1;corrupted.sourceBlocks[0].table=structuredClone(corrupted.clauses[0].table);assert.throws(()=>validateWorkspace(workspace([corrupted])));
  const edited=deriveRevision({...editJob(derived),results:derived.clauses.map((c,i)=>({id:'e'+i,documentId:derived.id,clauseId:c.id,source:c.text,proposedText:'Changed table text.',changes:[],missingFacts:[]}))},['e0']);assert.equal(edited.clauses[0].table,undefined);assert.equal(edited.clauses[0].legacyTableSource,undefined);validateWorkspace(workspace([edited]));
});

test('captured actual baseline imports into source snapshot/project with exact wire and no inference',async()=>{
  const base=new URL('./fixtures/ingestion/docling-1.40.0/',import.meta.url),manifest=JSON.parse(await readFile(new URL('manifest.json',base),'utf8')),entry=manifest.entries.find(e=>e.id==='01-ordinary-invoice'),wire=await readFile(new URL(entry.file,base),'utf8');assert.equal(sha(wire),entry.responseSha256);
  const doc=await importDoclingDocument(wire,{sourceFileHash:entry.request.sha256,filename:entry.request.filename,extractorVersion:'docling/2.154.0;docling-core/2.108.0',options:entry.request.options}),p=await prepareStructure(doc);assert.equal(doc.ingestion.coverage.nativeCells,24);assert.equal(p.source.sourceArtifactManifest.artifacts[0].wireSha256,entry.responseSha256);assert.ok(!JSON.stringify(p.plan.batches).includes('binary_hash'));
  const restored=parseProject(JSON.stringify(createProject({documents:[doc],jobs:[],packets:[createPacket(doc)]}))).workspace.documents[0];assert.equal(restored.sourceArtifacts[0].wire.text,wire);assert.equal((await prepareStructure(restored)).source.sha256,p.source.sha256);
  const bad=structuredClone(restored);bad.sourceArtifacts[0].wire.text=bad.sourceArtifacts[0].wire.text.replace('5961687630482744305','5961687630482744306');await assert.rejects(prepareStructure(bad));
});
