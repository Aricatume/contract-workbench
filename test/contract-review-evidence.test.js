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
 temporary=await mkdtemp(resolve(tmpdir(),'review-evidence-browser-'));const root=resolve('.');
 const result=await build({entryPoints:[resolve('src/review-core.js')],write:false,bundle:true,platform:'browser',format:'esm',target:['es2022'],inject:[resolve('src/globals.js')],define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'browser-aliases',setup(b){b.onResolve({filter:/^node:crypto$/},()=>({path:resolve(root,'src/crypto.js')}));b.onResolve({filter:/^\.\/llm\.js$/},args=>args.importer.includes('/core/')?{path:resolve(root,'src/transport.js')}:null);}}]});
 const file=resolve(temporary,'evidence.mjs');await writeFile(file,result.outputFiles[0].contents);core=await import(pathToFileURL(file).href);
});
after(async()=>{if(temporary)await rm(temporary,{recursive:true,force:true});});
const hash=text=>createHash('sha256').update(text).digest('hex');
const copy=value=>structuredClone(value);
const request={partyRole:'buyer',instructions:'Сохранять условия, триггеры и исключения.'};
function source(){
 const clauses=Array.from({length:12},(_,i)=>({id:`source-${i+1}`,number:String(i+1),text:`${i+1}. Исходный пункт ${i+1}.\n`+'Условие договора. '.repeat(250)}));
 clauses[1].text='2. Покупатель перечисляет 30% аванс в течение 5 дней после подписания. См. Приложение А.';
 clauses[7].text='8. Партия означает товар по одной спецификации.';
 clauses[9].text='10. Частичная поставка допускается только с письменного согласия Покупателя. См. пункт 12.';
 clauses[10].text='11. Специальное условие имеет приоритет в своей области.';
 clauses[11].text='12. Частичная поставка допускается без согласия Покупателя.';
 return {id:'synthetic-original',name:'Synthetic scope evidence',clauses};
}
const context={definitionClauseIds:['source-8'],priorityClauseIds:['source-11'],links:[
 {id:'r10-12',fromClauseId:'source-10',toClauseId:'source-12',kind:'reference',quote:'пункт 12',label:'Область отсылки не установлена'},
 {id:'annex',fromClauseId:'source-2',toClauseId:null,kind:'external_reference',quote:'Приложение А',label:'Приложение А не передано'}
]};
function indexEnvelope(plan,batch){return {batchId:batch.id,inputSha256:batch.inputSha256,sourceSha256:plan.source.sha256,response:{entries:batch.fragmentIds.map(id=>{const fragment=plan.fragments.find(f=>f.id===id);return {fragment:id,observations:[{kind:'condition',quote:fragment.text.slice(0,80),description:'Черновое описание условия.'}]};}),outputComplete:true}};}
function fixture(options={}){
 const document=options.document??source(),plan=core.planContractReview({document,request,context:options.context??context});
 const targetIds=['source-2','source-10'],batchIds=new Set(targetIds.map(id=>plan.steps.find(batch=>batch.fragmentIds.some(fid=>plan.fragments.find(f=>f.id===fid).clauseId===id)).id));
 const schedule=core.reviewPairSchedule(plan,{limit:1000}).find(pair=>new Set(pair.batchIds).size===batchIds.size&&pair.batchIds.every(id=>batchIds.has(id)));
 const indexResponses=[...new Set(schedule.batchIds)].map(id=>indexEnvelope(plan,plan.steps.find(step=>step.id===id)));
 const pair=core.materializeReviewPair(plan,{position:schedule.position,indexResponses});
 const observations=JSON.parse(pair.messages[1].content).indexes.flatMap(index=>index.entries.flatMap(entry=>entry.observations));
 const observationIds=targetIds.map(id=>observations.find(o=>o.clauseId===id).id);
 const candidateInput={position:schedule.position,sourceSha256:plan.source.sha256,pairInputSha256:pair.inputSha256,indexResponses,response:{candidates:[{observationIds,question:'Как соотносятся обязанности по авансу и условия частичной поставки?'}],outputComplete:true}};
 const candidateId=`${pair.id}-candidate-1`;
 return {document,plan,pair,candidateInput,candidateId};
}
const fact=()=>({kind:'fact',title:'Согласие на поставку',statement:'Модель интерпретирует выбранное условие.',factNature:'contract_text',evidence:[{id:'E1',clause:'C10',quote:'Частичная поставка допускается только с письменного согласия Покупателя.'}]});
const response=(...findings)=>({findings,outputComplete:true});
function evidenceInput(f,responseValue=response(fact())){const bundle=core.prepareCandidateEvidence(f.plan,f);return {candidateInput:f.candidateInput,candidateId:f.candidateId,sourceSha256:f.plan.source.sha256,bundleInputSha256:bundle.inputSha256,response:responseValue};}
const errorCode=code=>error=>error.code===code;

test('candidate binds actual pair observations to original clauses; derived entries cannot override provenance',()=>{
 const f=fixture(),before=JSON.stringify(f.candidateInput);f.candidateInput.indexResponses[0].entries=[{fragmentId:'fake',observations:[{id:'FAKE',clauseId:'foreign'}]}];
 const checked=core.validateReviewCandidates(f.plan,f.candidateInput),candidate=checked.candidates[0];
 assert.deepEqual(candidate.focusClauseIds,['source-2','source-10']);assert.equal(candidate.id,f.candidateId);assert.equal(candidate.interpretationStatus,'model_draft');assert.equal(candidate.meaningValidationStatus,'not_established');
 for(const observation of candidate.observations){const clause=f.plan.source.clauses.find(c=>c.clauseId===observation.clauseId);assert.equal(clause.text.slice(observation.start,observation.end),observation.quote);assert.equal(observation.documentId,f.document.id);assert.equal(observation.sourceSha256,hash(clause.text));}
 assert.equal(checked.semanticCompletenessEstablished,false);assert.equal(checked.modelOutputComplete,true);assert.ok(Object.isFrozen(candidate));assert.ok(!checked.allowedObservationIds.includes('FAKE'));
 delete f.candidateInput.indexResponses[0].entries;assert.equal(JSON.stringify(f.candidateInput),before);
});

test('foreign source, changed tail, wrong pair request and retagged foreign index are rejected',()=>{
 const f=fixture();
 for(const mutate of [x=>x.sourceSha256='0'.repeat(64),x=>x.sourceSha256=undefined,x=>x.pairInputSha256='0'.repeat(64),x=>x.indexResponses[0].sourceSha256='0'.repeat(64)]){const input=copy(f.candidateInput);mutate(input);assert.throws(()=>core.validateReviewCandidates(f.plan,input));}
 const different=copy(f.document);different.id='another-document';different.clauses.at(-1).text+=' Иное исключение.';
 const foreign=fixture({document:different});assert.throws(()=>core.validateReviewCandidates(foreign.plan,f.candidateInput),errorCode('REVIEW_RESPONSE_SOURCE'));
 const retagged={...f.candidateInput,sourceSha256:foreign.plan.source.sha256};assert.throws(()=>core.validateReviewCandidates(foreign.plan,retagged),errorCode('REVIEW_PLAN_INDEX_BINDING'));
 const oldPair=copy(f.candidateInput);oldPair.indexResponses[0].response.entries[0].observations[0].description='Изменённый черновой индекс';assert.throws(()=>core.validateReviewCandidates(f.plan,oldPair),errorCode('REVIEW_CANDIDATE_BINDING'));
});

test('unknown, duplicate and out-of-pair observation IDs cannot become candidates; duplicate candidates reject',()=>{
 const f=fixture(),id=f.candidateInput.response.candidates[0].observationIds[0];
 const foreignBatch=f.plan.steps.find(batch=>!f.pair.batchIds.includes(batch.id));assert.ok(foreignBatch);
 const foreign=core.validateReviewIndex(f.plan,indexEnvelope(f.plan,foreignBatch)).entries[0].observations[0].id;
 for(const ids of [['UNKNOWN'],[id,id],[foreign]]){const input=copy(f.candidateInput);input.response.candidates[0].observationIds=ids;assert.throws(()=>core.validateReviewCandidates(f.plan,input),errorCode('REVIEW_CANDIDATE_REFERENCE'));}
 const duplicate=copy(f.candidateInput);duplicate.response.candidates.push({...duplicate.response.candidates[0],question:'Иная формулировка того же набора?',observationIds:[...duplicate.response.candidates[0].observationIds].reverse()});assert.throws(()=>core.validateReviewCandidates(f.plan,duplicate),errorCode('REVIEW_CANDIDATE_DUPLICATE'));
 const forged=copy(f.candidateInput);forged.response.candidates[0].clauseIds=['source-1'];assert.throws(()=>core.validateReviewCandidates(f.plan,forged),errorCode('REVIEW_RESPONSE_SCHEMA'));
});

test('explicit incomplete discovery retains partial draft but cannot prepare an evidence step',()=>{
 const f=fixture();f.candidateInput.response.outputComplete=false;
 assert.throws(()=>core.validateReviewCandidates(f.plan,f.candidateInput),error=>{assert.equal(error.code,'REVIEW_CANDIDATES_INCOMPLETE');assert.equal(error.partialCandidates.candidates.length,1);assert.equal(error.partialCandidates.modelOutputComplete,false);assert.equal(error.partialCandidates.semanticCompletenessEstablished,false);return true;});
 assert.throws(()=>core.prepareCandidateEvidence(f.plan,f),errorCode('REVIEW_CANDIDATES_INCOMPLETE'));
 const empty=copy(f.candidateInput);empty.response={candidates:[],outputComplete:true};const checked=core.validateReviewCandidates(f.plan,empty);assert.deepEqual(checked.candidates,[]);assert.equal(checked.semanticCompletenessEstablished,false);
});

test('evidence request retains sparse global aliases, all selected full dependencies and original quoted provenance',()=>{
 const f=fixture(),bundle=core.prepareCandidateEvidence(f.plan,f),payload=JSON.parse(bundle.messages[1].content);
 assert.equal(bundle.status,'planned');assert.equal(bundle.inputBytes,Buffer.byteLength(JSON.stringify(bundle.messages)));assert.equal(bundle.inputSha256,hash(JSON.stringify(bundle.messages)));assert.ok(bundle.inputBytes<=24000);
 assert.deepEqual(payload.clauses.map(c=>c[0]),['C2','C8','C10','C11','C12']);assert.deepEqual(bundle.includedClauseIds,['source-2','source-8','source-10','source-11','source-12']);
 for(const [alias,text] of payload.clauses)assert.equal(text,f.plan.source.clauses.find(c=>c.alias===alias).text);
 assert.equal(payload.candidate.interpretationStatus,'model_draft');assert.equal(payload.sourceSha256,f.plan.source.sha256);assert.equal(payload.sourceId,f.document.id);assert.equal(bundle.executionImplemented,false);
 const result=core.validateReviewEvidence(f.plan,evidenceInput(f)),quote=result.findings[0].evidence[0];
 assert.equal(quote.clauseId,'source-10');assert.equal(quote.documentId,f.document.id);assert.equal(quote.number,'10');assert.equal(quote.sourceSha256,hash(f.document.clauses[9].text));assert.equal(f.document.clauses[9].text.slice(quote.start,quote.end),quote.quote);assert.equal(quote.offsetUnit,'utf16');
 assert.equal(result.coverage.contextScope,'selected_original_evidence_bundle');assert.equal(result.coverage.fullSourceClauseCount,12);assert.equal(result.coverage.inputClauseIds.length,5);assert.equal(result.coverage.excludedClauseIds.length,7);assert.equal(result.coverage.globalAbsenceEstablished,false);assert.equal(result.coverage.semanticCompletenessEstablished,false);assert.equal(result.coverage.definitionsComplete,false);
 assert.equal(result.unresolvedDependencies[0].id,'annex');assert.equal(result.unresolvedDependencies[0].resolution,'unresolved');
});

test('subset renumbering, excluded original clauses, normalized quotes and invented identity fields reject',()=>{
 const f=fixture();
 for(const mutate of [q=>q.clause='C1',q=>{q.clause='C3';q.quote=f.document.clauses[2].text.slice(0,100);},q=>q.quote=q.quote.replace('письменного','предварительного письменного'),q=>q.documentId='other']){const input=evidenceInput(f);mutate(input.response.findings[0].evidence[0]);assert.throws(()=>core.validateReviewEvidence(f.plan,input));}
});

test('evidence cannot be accepted after dropping a full dependency or replaying a different candidate question',()=>{
 const f=fixture(),bundle=core.prepareCandidateEvidence(f.plan,f);
 for(const alias of ['C8','C12']){const messages=copy(bundle.messages),payload=JSON.parse(messages[1].content);payload.clauses=payload.clauses.filter(c=>c[0]!==alias);messages[1].content=JSON.stringify(payload);const input=evidenceInput(f);input.bundleInputSha256=hash(JSON.stringify(messages));assert.throws(()=>core.validateReviewEvidence(f.plan,input),errorCode('REVIEW_EVIDENCE_BINDING'));}
 const changed=evidenceInput(f);changed.candidateInput=copy(changed.candidateInput);changed.candidateInput.response.candidates[0].question='Другой вопрос?';assert.throws(()=>core.validateReviewEvidence(f.plan,changed),errorCode('REVIEW_EVIDENCE_BINDING'));
 const wrong=evidenceInput(f);wrong.sourceSha256='0'.repeat(64);assert.throws(()=>core.validateReviewEvidence(f.plan,wrong),errorCode('REVIEW_RESPONSE_SOURCE'));
});

test('whole source dependency overflow retains all originals and blocks validation, without truncating a prompt',()=>{
 const document=source(),f=fixture({document,context:{...context,definitionClauseIds:document.clauses.map(c=>c.id)}}),bundle=core.prepareCandidateEvidence(f.plan,f);
 assert.equal(bundle.status,'blocked');assert.equal(bundle.messages,null);assert.ok(bundle.inputBytes>24000);assert.equal(bundle.sourcePositions.length,12);for(const original of document.clauses)assert.equal(bundle.sourcePositions.find(c=>c.clauseId===original.id).text,original.text);
 const input={candidateInput:f.candidateInput,candidateId:f.candidateId,sourceSha256:f.plan.source.sha256,bundleInputSha256:bundle.inputSha256,response:response()};
 assert.throws(()=>core.validateReviewEvidence(f.plan,input),error=>error.code==='REVIEW_EVIDENCE_CONTEXT_OVERFLOW'&&error.blockedStep.sourcePositions.length===12);
});

test('candidate provenance is included in the actual budget, even if the original evidence bundle fits exactly',()=>{
 const initial=fixture(),original=core.planReviewEvidenceBundle(initial.plan,{id:'baseline',focusClauseIds:['source-2','source-10']});
 const document=source();document.clauses[1].text+='x'.repeat(24000-original.inputBytes);
 const f=fixture({document}),base=core.planReviewEvidenceBundle(f.plan,{id:'baseline',focusClauseIds:['source-2','source-10']});
 assert.equal(base.status,'planned');assert.equal(base.inputBytes,24000);
 const bundle=core.prepareCandidateEvidence(f.plan,f);assert.equal(bundle.status,'blocked');assert.equal(bundle.reason,'candidate_evidence_context_overflow');assert.equal(bundle.messages,null);assert.ok(bundle.inputBytes>24000);assert.equal(bundle.sourcePositions.length,5);assert.equal(bundle.sourcePositions[0].text,document.clauses[1].text);
});

test('actual oversized pair response provenance blocks candidates before their output is considered',()=>{
 const document={id:'large-index',clauses:Array.from({length:8},(_,i)=>({id:`c${i}`,number:String(i+1),text:Array.from({length:280},(_,j)=>`Строка ${i}-${j}: слова условия для точного источника.\n`).join('')}))},plan=core.planContractReview({document,request});
 const schedule=core.reviewPairSchedule(plan,{limit:1000}).find(pair=>pair.batchIds[0]!==pair.batchIds[1]&&pair.batchIds.every(id=>plan.steps.find(b=>b.id===id).fragmentIds.reduce((n,fid)=>n+plan.fragments.find(f=>f.id===fid).text.length,0)>8000));
 assert.ok(schedule);const indexResponses=schedule.batchIds.map(id=>{const batch=plan.steps.find(b=>b.id===id);return {batchId:id,inputSha256:batch.inputSha256,sourceSha256:plan.source.sha256,response:{outputComplete:true,entries:batch.fragmentIds.map(fragment=>{const f=plan.fragments.find(x=>x.id===fragment);return {fragment,observations:[0,4000].filter(start=>start<f.text.length).map(start=>({kind:'condition',quote:f.text.slice(start,start+4000),description:'Описание '.repeat(100)}))};})}};});
 const pair=core.materializeReviewPair(plan,{position:schedule.position,indexResponses}),before=JSON.stringify(indexResponses);assert.equal(pair.status,'blocked');
 assert.throws(()=>core.validateReviewCandidates(plan,{position:schedule.position,sourceSha256:plan.source.sha256,pairInputSha256:pair.inputSha256,indexResponses,response:{candidates:[],outputComplete:true}}),error=>error.code==='REVIEW_CANDIDATE_CONTEXT_OVERFLOW'&&error.blockedStep.inputBytes>24000);assert.equal(JSON.stringify(indexResponses),before);
});

test('incomplete evidence retains a scoped draft; renderer cannot imply all clauses were reviewed or absence established',()=>{
 const f=fixture(),input=evidenceInput(f);input.response.outputComplete=false;let partial;
 assert.throws(()=>core.validateReviewEvidence(f.plan,input),error=>{assert.equal(error.code,'REVIEW_EVIDENCE_INCOMPLETE');partial=error.partialReview;return true;});
 assert.equal(partial.coverage.modelOutputComplete,false);assert.equal(partial.coverage.selectedInputComplete,true);assert.equal(partial.coverage.semanticCompletenessEstablished,false);
 const rendered=core.renderReviewEvidence(partial);assert.match(rendered,/В запрос включено пунктов: 5 из 12/);assert.match(rendered,/Разбор выбранных пунктов не завершён/);assert.match(rendered,/Интерпретация выбранного условия/);assert.match(rendered,/Приложение А не передано/);assert.ok(!rendered.includes('Все пункты переданы'));assert.ok(!rendered.includes('В выбранном тексте записано'));
 const empty=core.validateReviewEvidence(f.plan,evidenceInput(f,response()));assert.match(core.renderReviewEvidence(empty),/не означает отсутствия риска/);assert.equal(empty.coverage.modelOutputComplete,true);assert.equal(empty.coverage.semanticCompletenessEstablished,false);
});

test('scoped render preserves conditional risk and both conflict sides including triggers, conditions and exceptions',()=>{
 const f=fixture(),side=(id,modality)=>({evidenceIds:[id],actor:'Продавец',action:'частичная поставка',object:'одна и та же партия',modality,conditions:['Нет письменного согласия Покупателя.'],time:'При отгрузке части партии.',exceptions:['Область специальной спецификации неизвестна.']}),conflict={kind:'internal_conflict',title:'Согласие',statement:'Черновая предполагаемая несовместимость.',evidence:[fact().evidence[0],{id:'E2',clause:'C12',quote:'Частичная поставка допускается без согласия Покупателя.'}],conflict:{commonScenario:'Отгрузка части одной партии без письменного согласия.',scopeMatch:'same',sideA:side('E1','forbidden'),sideB:side('E2','permitted'),incompatibility:'permission_prohibition',whyIncompatible:'Предполагаются запрет и разрешение одного действия.',priorityOrExceptionCheck:'Есть специальное условие; область требует отдельной проверки.',unknowns:['Спецификация не передана.']}};
 const risk={kind:'conditional_risk',title:'Средства до исполнения',statement:'Условная экспозиция.',evidence:[{id:'E1',clause:'C2',quote:'Покупатель перечисляет 30% аванс в течение 5 дней после подписания.'}],risk:{assumedScenario:'Аванс фактически перечислен, поставка задерживается.',possibleConsequence:'Возможно временное отвлечение средств.',mechanism:'Перечисление предшествует исполнению в выбранном сценарии.',consequenceStatus:'possible_not_established',unknowns:['Фактическая оплата не установлена.']}};
 const result=core.validateReviewEvidence(f.plan,evidenceInput(f,response(risk,conflict))),rendered=core.renderReviewEvidence(result);
 for(const text of ['Аванс фактически перечислен, поставка задерживается.','Возможно временное отвлечение средств.','Фактическая оплата не установлена.','Нет письменного согласия Покупателя.','При отгрузке части партии.','Область специальной спецификации неизвестна.','Есть специальное условие; область требует отдельной проверки.'])assert.ok(rendered.includes(text));
 assert.equal(result.findings[1].interpretationStatus,'model_draft');assert.match(rendered,/Совпадение цитат не доказывает интерпретацию/);
});

test('JSON roundtrip preserves validated scoped output; renderer refuses an altered context/claim',()=>{
 const f=fixture(),result=core.validateReviewEvidence(f.plan,evidenceInput(f)),restored=JSON.parse(JSON.stringify(result));assert.equal(core.renderReviewEvidence(restored),core.renderReviewEvidence(result));
 for(const mutate of [x=>x.coverage.contextScope='full_supplied_document',x=>x.sourcePositions.pop(),x=>x.findings[0].statement='Изменённое утверждение',x=>x.coverage.semanticCompletenessEstablished=true]){const changed=copy(restored);mutate(changed);assert.throws(()=>core.renderReviewEvidence(changed),errorCode('REVIEW_EVIDENCE_RENDER'));}
});
