import test from 'node:test';
import assert from 'node:assert/strict';
import {createProject,parseProject,exportProject,commitProjectReplacement,MAX_PROJECT_BYTES} from '../src/project.js';
import {applyTranslationReview} from '../core/translation-review.js';
import {createPacket,updatePacket} from '../core/document-packets.js';
import {exportJob as exportReview} from '../core/export.js';

function fixture(){
  const document={id:'source-A',name:'Учебный договор.txt',text:'1. Цена 10 000 RUB.\n\n2. Срок 30 дней.',clauses:[{id:'c1',number:'1',text:'1. Цена 10 000 RUB.'},{id:'c2',number:'2',text:'2. Срок 30 дней.'}],warnings:[]};
  const job={id:'translation-A',task:'translate',status:'completed',documents:[structuredClone(document)],request:{task:'translate',documentIds:['source-A'],targetLanguages:['en'],settings:{provider:'ollama',model:'controlled',baseUrl:'http://127.0.0.1:11434'}},group:{id:'single-browser-batch',total:1,position:1,inputPolicy:'original-documents'},results:document.clauses.map((c,i)=>({id:'r'+i,documentId:document.id,clauseId:c.id,source:c.text,translations:[{language:'en',text:'Model English '+i}]})),progress:{done:2,total:2}};
  job.translationReview=applyTranslationReview(job,{expectedVersion:0,operator:'Synthetic editor',overrides:[{resultId:'r0',language:'en',text:'1. Price 10,000 RUB.'}]},{now:'2026-11-28T10:00:00.000Z'});
  job.translationReview=applyTranslationReview(job,{expectedVersion:1,operator:'Synthetic editor',overrides:[{resultId:'r1',language:'en',text:'2. Delivery within 30 days.'}]},{now:'2026-11-28T11:00:00.000Z'});
  const packet=createPacket(document);
  const saved=updatePacket(packet,{expectedVersion:0,fields:{currency:{value:'RUB',origin:{kind:'quote',documentId:document.id,clauseId:'c1',quote:'Цена 10 000 RUB.'}}},items:[],packages:[]});
  return {documents:[document],jobs:[job],packets:[saved]};
}

test('portable roundtrip preserves exact originals, model output, two review versions and quoted packet history',async()=>{
  const source=fixture(),before=structuredClone(source),output=await exportProject(source),loaded=parseProject(await output.blob.text());
  assert.deepEqual(source,before);assert.deepEqual(loaded.workspace.documents,source.documents);assert.deepEqual(loaded.workspace.jobs,source.jobs);assert.deepEqual(loaded.workspace.packets,source.packets);
  assert.equal(loaded.summary.translationReviewOverrides,2);assert.equal(loaded.summary.packetVersions,1);assert.equal(loaded.summary.jobs,1);assert.equal(loaded.workspace.jobs[0].group.total,1);
});

test('legacy schemaVersion2 workspace imports with sources and histories unchanged',()=>{
  const source=fixture(),legacy={schemaVersion:2,revision:429,savedAt:'2026-11-28T12:00:00.000Z',...source};
  const loaded=parseProject(JSON.stringify(legacy));assert.equal(loaded.summary.sourceFormat,'local-workspace-v2');assert.deepEqual(loaded.workspace,{version:1,...source});
});

test('source corruption, tampered review and tampered packet histories are rejected',()=>{
  const source=fixture();
  for(const mutate of [
    p=>p.documents[0].clauses[0].text='1. Changed source.',
    p=>p.jobs[0].results[0].source='1. Changed source.',
    p=>p.jobs[0].translationReview.overrides[0].text='Unlogged edit',
    p=>p.jobs[0].translationReview.history[0].changes[0].previousSha256='0'.repeat(64),
    p=>p.packets[0].source.document.clauses[0].text='1. Modified packet source.',
    p=>p.packets[0].history[0].snapshot.fields.currency.value='USD'
  ]){const bad=createProject(source);mutate(bad);assert.throws(()=>parseProject(JSON.stringify(bad)));}
});

test('unrecognized formats and oversized payload reject; credentials never survive import/export',async()=>{
  for(const value of [null,[],{version:1,documents:[],jobs:[]},{protocol:'other/1',version:1,documents:[],jobs:[],packets:[]},{schemaVersion:1,revision:0,documents:[],jobs:[]}])assert.throws(()=>parseProject(JSON.stringify(value)));
  assert.throws(()=>parseProject(' '.repeat(MAX_PROJECT_BYTES+1)),/64 МБ/);
  const source=fixture();source.jobs[0].request.settings.apiKey='PRIVATE-KEY';source.jobs[0].request.settings.Authorization='Bearer secret';source.jobs[0].request.secret='other-private';
  const project=createProject(source),text=JSON.stringify(project);assert.ok(!text.includes('PRIVATE-KEY'));assert.ok(!text.includes('Bearer secret'));assert.ok(!text.includes('other-private'));assert.equal(source.jobs[0].request.settings.apiKey,'PRIVATE-KEY');
  project.jobs[0].request.settings.apiKey='IMPORT-KEY';const loaded=parseProject(JSON.stringify(project));assert.equal(loaded.workspace.jobs[0].request.settings.apiKey,undefined);
});

test('interrupted jobs import as terminal failures with partial rows and no automatic resumption',()=>{
  for(const status of ['queued','running','interrupted','stopping']){
    const source=fixture();delete source.jobs[0].translationReview;source.jobs[0].status=status;source.jobs[0].results=source.jobs[0].results.slice(0,1);
    const loaded=parseProject(JSON.stringify({protocol:'contract-workbench-project/1',version:1,...source}));
    assert.equal(loaded.workspace.jobs[0].status,'failed');assert.equal(loaded.workspace.jobs[0].results.length,1);assert.equal(loaded.workspace.jobs[0].recovery.previousStatus,status);assert.equal(loaded.workspace.jobs[0].recovery.automaticModelResume,false);assert.equal(loaded.summary.interruptedJobs,1);
  }
});

test('structured negotiation imports retain source binding and reject incomplete completed bases',()=>{
  const source=fixture(),other={id:'source-B',name:'Другой учебный договор.txt',clauses:[{id:'b1',number:'1',text:'1. Иное условие.'}]};
  source.documents.push(other);source.jobs=[{id:'merge-job',task:'merge',status:'completed',documents:structuredClone(source.documents),request:{task:'merge',documentIds:['source-A','source-B'],baseDocumentId:'source-A'},results:[]}];
  assert.throws(()=>parseProject(JSON.stringify({protocol:'contract-workbench-project/1',version:1,...source})),/пункт|полнот|основ/i);
  source.jobs[0].status='failed';source.jobs[0].results=[{id:'bad-source',source:'not a source',proposedText:'invented',negotiation:{kind:'base',baseDocumentId:'source-A',basisRef:{documentId:'source-A',clauseId:'c1'},sourcePositions:[{documentId:'source-A',clauseId:'c1',text:'tampered'}],sourceRefs:[]}}];
  assert.throws(()=>parseProject(JSON.stringify({protocol:'contract-workbench-project/1',version:1,...source})));
});

test('replacement changes visible state only after authorized durable save; rejected save does not clear or commit',async()=>{
  const original=fixture(),candidate=fixture();candidate.documents[0].name='Новый проект.txt';candidate.jobs=[];candidate.packets=[];
  let visible=original,commits=0,saves=0;
  await assert.rejects(commitProjectReplacement(candidate,{save:async()=>{saves++;throw Object.assign(Error('guarded'),{code:'WORKSPACE_WRITE_BLOCKED'});},commit:value=>{visible=value;commits++;}}),/guarded/);
  assert.equal(visible,original);assert.equal(commits,0);assert.equal(saves,1);
  let release;const gate=new Promise(resolve=>{release=resolve;});const saving=commitProjectReplacement(candidate,{save:async()=>gate,commit:value=>{visible=value;commits++;}});
  await Promise.resolve();assert.equal(visible,original);release();await saving;assert.equal(commits,1);assert.equal(visible.documents[0].name,'Новый проект.txt');
});

function legalFixture(legalSource){
  const workspace=fixture();workspace.jobs=[{id:'legal-A',task:'compliance',method:'deterministic',status:'completed',documents:structuredClone(workspace.documents),request:{task:'compliance',documentIds:workspace.documents.map(doc=>doc.id),jurisdiction:'RU',dealFacts:{}},results:[],...(legalSource===undefined?{}:{legalSource})}];return workspace;
}
test('legal provenance roundtrips without changing legacy jobs and survives standalone JSON report export',async()=>{
  for(const legalSource of [undefined,{mode:'published'},{mode:'local',baseUrl:'http://127.0.0.1:4381'},{mode:'published',verifiedAt:'2026-11-28T12:00:00.000Z',corpusVersion:'published-r1'},{mode:'local',baseUrl:'http://localhost:4381',verifiedAt:'2026-11-28T12:00:00Z',corpusVersion:'local-r2'}]){
    const workspace=legalFixture(legalSource);if(legalSource&&!legalSource.verifiedAt)workspace.jobs[0].status='failed';
    const file=await exportProject(workspace),loaded=parseProject(await file.blob.text());assert.deepEqual(loaded.workspace.jobs,workspace.jobs);
    const report=await exportReview(workspace.jobs[0],'json');assert.deepEqual(JSON.parse(report.buffer.toString()).legalSource,legalSource);
  }
});
test('forged legal provenance rejects secrets, extra fields, remote URLs and invalid dates before credential stripping',()=>{
  const full={mode:'local',baseUrl:'http://127.0.0.1:4381',verifiedAt:'2026-11-28T12:00:00.000Z',corpusVersion:'local-r1'};
  const invalid=[null,[],{}, {...full,mode:'hermes'}, {...full,token:'a'.repeat(64)}, {...full,apiKey:'secret'}, {...full,authorization:'Bearer secret'}, {...full,pairingToken:'secret'}, {...full,extra:true}, {...full,baseUrl:'https://example.com'}, {...full,baseUrl:'http://192.168.1.4:4381'}, {...full,baseUrl:'http://user:pass@localhost:4381'}, {...full,baseUrl:'http://localhost:4381?token=secret'}, {...full,baseUrl:'http://localhost:4381/path'}, {...full,baseUrl:'http://localhost:4381#secret'}, {...full,baseUrl:'x'.repeat(301)}, {...full,baseUrl:4381}, {...full,verifiedAt:'2026-02-30T12:00:00.000Z'}, {...full,verifiedAt:'2026-11-28'}, {...full,verifiedAt:1}, {...full,corpusVersion:null}, {...full,corpusVersion:''}, {...full,corpusVersion:' '.repeat(3)}, {...full,corpusVersion:'x'.repeat(201)}, {mode:'local'}, {mode:'local',baseUrl:full.baseUrl,verifiedAt:full.verifiedAt}, {mode:'published',corpusVersion:'partial'}, {...full,mode:'published'}];
  for(const legalSource of invalid){
    const workspace=legalFixture(legalSource);assert.throws(()=>createProject(workspace),/источнике норм/);
    assert.throws(()=>parseProject(JSON.stringify({protocol:'contract-workbench-project/1',version:1,...workspace})),/источнике норм/);
    assert.throws(()=>parseProject(JSON.stringify({schemaVersion:2,revision:1,...workspace})),/источнике норм/);
  }
  const wrongTask=fixture();wrongTask.jobs[0].legalSource=full;assert.throws(()=>createProject(wrongTask),/источнике норм/);
});
