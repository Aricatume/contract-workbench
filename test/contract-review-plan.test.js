import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
let core,temporary;
before(async()=>{
 temporary=await mkdtemp(resolve(tmpdir(),'review-plan-browser-'));const root=resolve('.');
 const result=await build({entryPoints:[resolve('src/review-core.js')],write:false,bundle:true,platform:'browser',format:'esm',target:['es2022'],inject:[resolve('src/globals.js')],define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'browser-aliases',setup(b){b.onResolve({filter:/^node:crypto$/},()=>({path:resolve(root,'src/crypto.js')}));b.onResolve({filter:/^\.\/llm\.js$/},args=>args.importer.includes('/core/')?{path:resolve(root,'src/transport.js')}:null);}}]});
 const file=resolve(temporary,'plan.mjs');await writeFile(file,result.outputFiles[0].contents);core=await import(pathToFileURL(file).href);
});
after(async()=>{if(temporary)await rm(temporary,{recursive:true,force:true});});
const hash=text=>createHash('sha256').update(text).digest('hex');
const request={partyRole:'buyer',instructions:'Сохранять условия и исключения.',settings:{provider:'ollama',model:'no-model-call',apiKey:'DO-NOT-INCLUDE'}};
const small=()=>({id:'synthetic',name:'Synthetic only',clauses:[{id:'c1',number:'1',text:'1. Аванс после подписания.'},{id:'c2',number:'2',text:'2. Поставка после оплаты.'}]});
const long=()=>({id:'long-synthetic',name:'Long synthetic only',clauses:Array.from({length:52},(_,i)=>({id:`original-${i+1}`,number:String(i+1),text:`${i+1}. Начало исходного пункта ${i+1}.\n`+Array.from({length:35},(_,j)=>`Строка ${i+1}-${j+1}: условие договора сохраняется без подмены событий и исключений.\n`).join('')+`Конец исходного пункта ${i+1}.`}))});
const plan=(document=long(),extra={})=>core.planContractReview({document,request,...extra});
const indexResponse=(p,batch,observations=false)=>({batchId:batch.id,inputSha256:batch.inputSha256,sourceSha256:p.source.sha256,response:{entries:batch.fragmentIds.map(id=>{const f=p.fragments.find(f=>f.id===id);return {fragment:id,observations:observations?[{kind:'condition',quote:f.text.slice(0,Math.min(180,f.text.length)),description:'Черновая метка условия; не оценка его действия.'}]:[]};}),outputComplete:true}});

test('short source preserves the exact existing whole-call preflight and never plans unneeded index calls',()=>{
 const document=small(),p=plan(document),existing=core.preflightContractReview({document,request});
 assert.equal(p.route,'whole_document');assert.deepEqual(p.steps[0].messages,existing.messages);assert.equal(p.steps[0].inputBytes,existing.inputBytes);assert.deepEqual(p.source,existing.source);
 assert.equal(p.cost.plannedModelCalls,1);assert.equal(p.coverage.modelCalls,0);assert.equal(p.coverage.semanticCompletenessEstablished,false);assert.equal(p.status,'planned');assert.ok(!JSON.stringify(p).includes('DO-NOT-INCLUDE'));
 document.clauses[0].text='Changed caller';assert.equal(p.source.clauses[0].text,'1. Аванс после подписания.');assert.ok(Object.isFrozen(p));
});

test('all 52 long clauses are exactly covered once by bounded source-index inputs, including the final exception',()=>{
 const document=long();document.clauses.at(-1).text+='\nПоследнее исключение применяется только к партии №52.';const p=plan(document);
 assert.equal(p.route,'indexed_document');assert.equal(p.coverage.clauses.length,52);assert.deepEqual(p.coverage.skippedClauseIds,[]);assert.equal(p.coverage.sourcePartitionComplete,true);
 const scheduled=p.steps.flatMap(batch=>{assert.equal(batch.status,'planned');assert.equal(batch.inputBytes,Buffer.byteLength(JSON.stringify(batch.messages)));assert.ok(batch.inputBytes<=24000);assert.equal(batch.inputSha256,hash(JSON.stringify(batch.messages)));return JSON.parse(batch.messages[1].content).fragments;});
 assert.deepEqual(scheduled.map(f=>f[0]),p.fragments.map(f=>f.id));assert.equal(new Set(scheduled.map(f=>f[0])).size,p.fragments.length);
 for(const clause of document.clauses){const parts=p.fragments.filter(f=>f.clauseId===clause.id);assert.equal(parts.map(f=>f.text).join(''),clause.text);assert.equal(parts[0].start,0);assert.equal(parts.at(-1).end,clause.text.length);assert.ok(parts.every(f=>f.sourceSha256===hash(clause.text)));}
 assert.ok(p.fragments.at(-1).text.endsWith('Последнее исключение применяется только к партии №52.'));assert.equal(p.coverage.semanticCompletenessEstablished,false);assert.equal(p.evidenceReview.complete,false);
});

test('oversized single clause is partitioned losslessly at Unicode scalar boundaries, retaining whitespace/quotes',()=>{
 const text='1. '+('  "界😀"\n\t'.repeat(6000))+' LAST';const document={id:'one-large-clause',clauses:[{id:'long',number:'1',text}]},p=plan(document);
 assert.ok(p.fragments.length>1);assert.equal(p.fragments.map(f=>f.text).join(''),text);let end=0;
 for(const f of p.fragments){assert.equal(f.start,end);end=f.end;assert.equal(f.text,text.slice(f.start,f.end));assert.ok(!/^[\uDC00-\uDFFF]/.test(f.text));assert.ok(!/[\uD800-\uDBFF]$/.test(f.text));assert.equal(f.partialClause,true);}
 assert.equal(end,text.length);for(const batch of p.steps)assert.ok(batch.inputBytes<=24000);
});

test('180k-character plan exposes quadratic pair cost as a pageable complete schedule without implicit caps',()=>{
 const document={id:'180k',clauses:Array.from({length:60},(_,i)=>({id:`c${i}`,number:String(i+1),text:`${i+1}. `+'У'.repeat(2994)}))};const p=plan(document),n=p.steps.length;
 assert.ok(n>10);assert.equal(p.cost.pairCalls,n*(n+1)/2);assert.equal(p.cost.scheduledIndexAndPairCalls,n+n*(n+1)/2);assert.equal(p.cost.evidenceReviewCalls,null);assert.equal(p.cost.pairPayloadFit,'conditional_on_actual_validated_indexes');
 const all=[];for(let offset=0;offset<p.cost.pairCalls;offset+=17)all.push(...core.reviewPairSchedule(p,{offset,limit:17}));
 assert.equal(all.length,p.cost.pairCalls);assert.equal(new Set(all.map(x=>JSON.stringify(x.batchIds))).size,all.length);
 for(let i=0;i<n;i++)for(let j=i;j<n;j++)assert.ok(all.some(x=>x.batchIds[0]===p.steps[i].id&&x.batchIds[1]===p.steps[j].id));
 assert.deepEqual(core.reviewPairSchedule(p,{offset:p.cost.pairCalls,limit:17}),[]);
});

test('explicit definitions, priority and transitive references retrieve whole originals; unresolved annex remains explicit',()=>{
 const document=long();document.clauses[0].text='1. Срок указан в пункте 2. Товар определён в пункте 50.';document.clauses[1].text='2. См. пункт 1 и Приложение А.';
 const context={definitionClauseIds:['original-50'],priorityClauseIds:['original-51'],links:[
  {id:'r1',fromClauseId:'original-1',toClauseId:'original-2',kind:'reference',quote:'пункте 2',label:'Точная текстовая отсылка, смысл области не установлен'},
  {id:'r2',fromClauseId:'original-2',toClauseId:'original-1',kind:'reference',quote:'пункт 1',label:'Обратная отсылка'},
  {id:'external',fromClauseId:'original-2',toClauseId:null,kind:'external_reference',quote:'Приложение А',label:'Приложение А отсутствует среди переданных пунктов'}
 ]};
 const p=plan(document,{context}),bundle=core.planReviewEvidenceBundle(p,{id:'candidate-1',focusClauseIds:['original-1']});
 assert.equal(bundle.status,'planned');assert.deepEqual(bundle.includedClauseIds,['original-1','original-2','original-50','original-51']);assert.equal(bundle.unresolvedDependencies.length,1);assert.equal(bundle.unresolvedDependencies[0].id,'external');
 assert.equal(bundle.definitionsComplete,false);assert.equal(bundle.referencesComplete,false);assert.equal(bundle.executionImplemented,false);assert.equal(bundle.contextScope,'selected_original_evidence_bundle');assert.ok(bundle.messages[0].content.includes('NOT the whole contract'));
 const payload=JSON.parse(bundle.messages[1].content);assert.equal(payload.globalAbsenceClaimsAllowed,false);for(const position of bundle.sourcePositions)assert.ok(payload.clauses.some(([alias,text])=>alias===position.alias&&text===position.text));
});

test('a whole dependency bundle that exceeds the budget is blocked, retaining every source reference without a truncated prompt',()=>{
 const document=long(),p=plan(document,{context:{definitionClauseIds:document.clauses.slice(1,20).map(c=>c.id)}}),bundle=core.planReviewEvidenceBundle(p,{id:'large-bundle',focusClauseIds:[document.clauses[0].id]});
 assert.equal(bundle.status,'blocked');assert.equal(bundle.reason,'original_dependency_bundle_context_overflow');assert.equal(bundle.messages,null);assert.ok(bundle.inputBytes>24000);assert.equal(bundle.sourcePositions.length,20);assert.equal(bundle.includedClauseIds.length,20);assert.equal(bundle.semanticCompletenessEstablished,false);
});

test('invented/ambiguous reference quotes and target IDs are rejected instead of inferred',()=>{
 const document=long();document.clauses[0].text='1. См. пункт 2. См. пункт 2.';
 const base={id:'r1',fromClauseId:'original-1',toClauseId:'original-2',kind:'reference',quote:'пункт 2',label:'Отсылка'};
 for(const change of [{},{quote:'пункт 3'},{quote:'См. пункт 2. См. пункт 2.',toClauseId:'absent'},{quote:'См. пункт 2. См. пункт 2.',kind:'external_reference'}])assert.throws(()=>plan(document,{context:{links:[{...base,...change}]}}),error=>error.code==='REVIEW_PLAN_DEPENDENCY');
 assert.throws(()=>plan(document,{context:{definitionClauseIds:['unknown']}}));
});

test('index validator requires every source fragment and exact unique quoted content; incomplete index is not accepted',()=>{
 const p=plan(),batch=p.steps[0],valid=indexResponse(p,batch,true),checked=core.validateReviewIndex(p,valid);assert.equal(checked.entries.length,batch.fragmentIds.length);assert.equal(checked.semanticCompletenessEstablished,false);
 for(const mutate of [x=>x.response.entries.pop(),x=>x.response.entries.push(x.response.entries[0]),x=>x.response.entries[0].fragment='unknown',x=>x.response.entries[0].observations[0].quote='Invented words',x=>x.response.outputComplete=false,x=>x.inputSha256='0'.repeat(64)]){const changed=structuredClone(valid);mutate(changed);assert.throws(()=>core.validateReviewIndex(p,changed));}
 const e=checked.entries[0].observations[0],source=p.source.clauses.find(c=>c.clauseId===e.clauseId);assert.equal(source.text.slice(e.start,e.end),e.quote);assert.equal(e.sourceSha256,source.sha256);
 const tampered=structuredClone(p);tampered.fragments[0].text='Different source';assert.throws(()=>core.validateReviewIndex(tampered,valid),/План изменён/);
});

test('pair materialization binds both actual indexes, keeps complete entries and reports input bytes rather than assumed fit',()=>{
 const p=plan(),schedule=core.reviewPairSchedule(p,{offset:1,limit:1})[0],responses=schedule.batchIds.map(id=>indexResponse(p,p.steps.find(b=>b.id===id),true));
 const pair=core.materializeReviewPair(p,{position:1,indexResponses:responses});assert.equal(pair.status,'planned');assert.equal(pair.contextScope,'index_pair_only');assert.equal(pair.inputBytes,Buffer.byteLength(JSON.stringify(pair.messages)));assert.ok(pair.inputBytes<=24000);
 const payload=JSON.parse(pair.messages[1].content);assert.equal(payload.indexes.length,2);assert.equal(payload.indexes.reduce((n,x)=>n+x.entries.length,0),responses.reduce((n,x)=>n+x.response.entries.length,0));assert.equal(pair.semanticCompletenessEstablished,false);
 assert.throws(()=>core.materializeReviewPair(p,{position:1,indexResponses:[responses[0]]}));assert.throws(()=>core.materializeReviewPair(p,{position:1,indexResponses:[responses[0],responses[0]]}));
});

test('actual large index responses block their pair explicitly without deleting observations',()=>{
 const document={id:'large-index',clauses:Array.from({length:8},(_,i)=>({id:`c${i}`,number:String(i+1),text:Array.from({length:280},(_,j)=>`Строка ${i}-${j}: слова условия для точного источника.\n`).join('')}))},p=plan(document),schedule=core.reviewPairSchedule(p,{limit:1000}).find(pair=>pair.batchIds[0]!==pair.batchIds[1]&&pair.batchIds.every(id=>p.steps.find(b=>b.id===id).fragmentIds.reduce((n,fid)=>n+p.fragments.find(f=>f.id===fid).text.length,0)>8000));
 assert.ok(schedule,'fixture has two large index groups');
 const responses=schedule.batchIds.map(id=>{const batch=p.steps.find(b=>b.id===id);return {batchId:id,inputSha256:batch.inputSha256,sourceSha256:p.source.sha256,response:{outputComplete:true,entries:batch.fragmentIds.map(fragment=>{const f=p.fragments.find(x=>x.id===fragment);return {fragment,observations:[0,4000].filter(start=>start<f.text.length).map(start=>({kind:'condition',quote:f.text.slice(start,start+4000),description:'Описание '.repeat(100)}))};})}};});
 const original=JSON.stringify(responses),pair=core.materializeReviewPair(p,{position:schedule.position,indexResponses:responses});assert.equal(pair.status,'blocked');assert.equal(pair.reason,'actual_index_pair_context_overflow');assert.ok(pair.inputBytes>24000);assert.equal(pair.messages,null);assert.equal(JSON.stringify(responses),original);
});


test('same first chunk cannot replay across different documents or changed full-source tails, even with exact local quotes',()=>{
 const a=long(),b=structuredClone(a);b.id='different-document';b.clauses=b.clauses.map((c,i)=>({...c,id:`different-${i}`}));b.clauses.at(-1).text+='Changed tail.';
 const pa=plan(a),pb=plan(b),rawA=indexResponse(pa,pa.steps[0],true),checkedA=core.validateReviewIndex(pa,rawA);
 assert.deepEqual(JSON.parse(pa.steps[0].messages[1].content).fragments.map(f=>f.at(-1)),JSON.parse(pb.steps[0].messages[1].content).fragments.map(f=>f.at(-1)));
 assert.notEqual(pa.source.sha256,pb.source.sha256);assert.notEqual(pa.steps[0].inputSha256,pb.steps[0].inputSha256);
 assert.throws(()=>core.validateReviewIndex(pb,checkedA),error=>error.code==='REVIEW_PLAN_INDEX_BINDING');
 assert.throws(()=>core.materializeReviewPair(pb,{position:0,indexResponses:[checkedA]}),error=>error.code==='REVIEW_PLAN_INDEX_BINDING');
 for(const bad of [{...rawA,sourceSha256:'0'.repeat(64)},{...rawA,sourceSha256:undefined},{...rawA,sourceSha256:pb.source.sha256}])assert.throws(()=>core.validateReviewIndex(pa,bad),error=>error.code==='REVIEW_PLAN_INDEX_BINDING');
 // Even transplanting the destination source hash cannot preserve an A request hash.
 assert.throws(()=>core.validateReviewIndex(pb,{...rawA,sourceSha256:pb.source.sha256}),error=>error.code==='REVIEW_PLAN_INDEX_BINDING');
 const validB=indexResponse(pb,pb.steps[0],true);assert.equal(core.validateReviewIndex(pb,validB).sourceSha256,pb.source.sha256);
 // A changed tail alone also changes the first request's provenance.
 const sameIds=structuredClone(a);sameIds.clauses.at(-1).text+='Different final exception.';const pc=plan(sameIds);assert.notEqual(pc.steps[0].inputSha256,pa.steps[0].inputSha256);assert.throws(()=>core.validateReviewIndex(pc,checkedA));
});
