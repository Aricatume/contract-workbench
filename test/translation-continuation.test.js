import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
let api,temp;
before(async()=>{
 temp=await mkdtemp(resolve(tmpdir(),'translation-continuation-'));
 const root=resolve('.');
 const bundle=await build({stdin:{resolveDir:root,contents:"export {runJob} from './core/engine.js'; export * from './core/translation-checkpoint.js';export {validateWorkspace} from './core/workspace-validation.js';export {createProject,parseProject} from './src/project.js';"},bundle:true,write:false,platform:'browser',format:'esm',inject:[resolve('src/globals.js')],plugins:[{name:'browser-runtime',setup(b){b.onResolve({filter:/^node:crypto$/},()=>({path:resolve(root,'src/crypto.js')}));b.onResolve({filter:/^\.\/llm\.js$/},()=>({path:resolve(root,'src/transport.js')}));}}]});
 const file=resolve(temp,'candidate.mjs');await writeFile(file,bundle.outputFiles[0].contents);api=await import(pathToFileURL(file).href);
});
after(async()=>{if(temp)await rm(temp,{recursive:true,force:true});});
const copy=x=>JSON.parse(JSON.stringify(x));
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const reseal=cp=>{delete cp.checkpointSha256;cp.checkpointSha256=createHash('sha256').update(canonical(cp)).digest('hex');};
const settings={provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'controlled:test'};
function job(texts=['1. Общество с ограниченной ответственностью «Маяк» платит 10 USD. Подпись _____.'],languages=['en','zh']){
 const document={id:'source-A',name:'Synthetic source.txt',clauses:texts.map((text,i)=>({id:'c'+(i+1),number:String(i+1),text})),warnings:[]};
 return {id:'job-first',task:'translate',status:'running',documents:[document],request:{task:'translate',documentIds:[document.id],targetLanguages:languages,settings:copy(settings)},results:[],warnings:[]};
}
function target(messages){return JSON.parse(messages.at(-1).content.split('\nTranslate only currentClause.')[0]);}
function identity(_settings,messages){if(messages[1].content.startsWith('{')&&JSON.parse(messages[1].content).targets)return JSON.stringify({translations:Object.fromEntries(JSON.parse(messages[1].content).targets.map(t=>[t.id,t.text]))});return target(messages).currentClause;}
async function run(value,options={}){return api.runJob({job:value,documents:value.documents,request:value.request,completeFn:identity,...options});}
function failed(value,partial){return {...copy(value),...copy(partial),status:'failed'};}
function workspace(value){return {schemaVersion:2,revision:0,documents:value.documents,jobs:[value],packets:[]};}
async function interrupted(value=job()){
 let calls=0,error;
 try{await run(value,{completeFn:(s,m)=>{if(++calls===2)throw Error('Controlled second-language failure');return identity(s,m);}});}catch(e){error=e;}
 assert.equal(calls,2);assert.ok(error?.partial);return failed(value,error.partial);
}
function tableJob(rows=1,languages=['en','zh']){
 const cells=Array.from({length:rows},(_,i)=>({index:i+1,cells:[{row:i+1,column:1,columnSpan:1,rowSpan:1,verticalMerge:null,text:'Goods ООО «Маяк» '+i+' USD _____',sourceText:'Goods ООО «Маяк» '+i+' USD _____'},{row:i+1,column:2,columnSpan:1,rowSpan:1,verticalMerge:null,text:'125.00',sourceText:'125.00'}]}));
 const lines=['[Таблица 1]'];for(const row of cells){lines.push('[Строка '+row.index+']');for(const cell of row.cells)lines.push('[Столбец '+cell.column+']',cell.text);lines.push('[/Строка]');}lines.push('[/Таблица 1]');
 const j=job([],languages);j.documents[0].clauses=[{id:'table',number:'1',kind:'table',text:lines.join('\n'),table:{index:1,rows:cells}}];return j;
}

test('a verified EN survives failed ZH; new run reuses names/currency/blanks with fresh random marker nonces',async()=>{
 const initial=job(),before=JSON.stringify(initial),events=[];let calls=0,error;
 try{await run(initial,{onCheckpoint:async e=>{events.push(copy(e));},completeFn:(s,m)=>{if(++calls===2)throw Error('No ZH');return identity(s,m);}});}catch(e){error=e;}
 assert.equal(calls,2);assert.equal(JSON.stringify(initial),before);assert.equal(events.length,1);assert.equal(events[0].progress.done,0);assert.equal(events[0].progress.completedPairs,1);
 const prior=failed(initial,error.partial),priorRaw=JSON.stringify(prior);api.validateWorkspace(workspace(prior));
 const inspected=api.inspectTranslationContinuation({sourceJob:prior});assert.deepEqual([inspected.readyPairs,inspected.remainingPairs,inspected.completeClauses],[1,1,0]);
 const {job:next}=api.prepareTranslationContinuation({sourceJob:prior,newJobId:'next',confirmed:true});let languages=[];
 const result=await run(next,{completeFn:(s,m)=>{languages.push(target(m).targetLanguage);return identity(s,m);}});
 assert.deepEqual(languages,['Simplified Chinese']);assert.equal(result.results[0].id,prior.results[0].id);assert.deepEqual(result.results[0].translations[0],prior.results[0].translations[0]);assert.equal(result.translationCheckpoint.entries.length,2);assert.equal(JSON.stringify(prior),priorRaw);
 api.validateWorkspace(workspace({...next,...result,status:'completed'}));
 const portable=api.createProject({documents:next.documents,jobs:[{...next,...result,status:'completed'}],packets:[]});assert.ok(api.parseProject(JSON.stringify(portable)));
});

test('checkpoint persistence is awaited and failure preserves the received language without a second call',async()=>{
 const j=job();let release,seen,modelCalls=0;
 const promise=run(j,{completeFn:(s,m)=>{modelCalls++;return identity(s,m);},onCheckpoint:e=>{seen=e;return new Promise((_resolve,reject)=>{release=()=>reject(Error('Storage unavailable'));});}});
 while(!release)await new Promise(r=>setTimeout(r,1));assert.equal(modelCalls,1);assert.equal(seen.result.translations.length,1);
 release();await assert.rejects(promise,e=>e.message==='Storage unavailable'&&e.partial.translationCheckpoint.entries.length===1&&e.partial.results[0].translations.length===1);assert.equal(modelCalls,1);
});

test('cancel after durable first language preserves it; pre-cancel sends no model request',async()=>{
 const controller=new AbortController(),j=job();let calls=0,error;
 try{await run(j,{signal:controller.signal,completeFn:(s,m)=>{calls++;return identity(s,m);},onCheckpoint:async()=>controller.abort()});}catch(e){error=e;}
 assert.equal(calls,1);assert.equal(error.partial.translationCheckpoint.entries.length,1);api.validateWorkspace(workspace(failed(j,error.partial)));
 calls=0;await assert.rejects(run(job(),{signal:AbortSignal.abort(),completeFn:()=>{calls++;}}));assert.equal(calls,0);
});

test('a failed final save supports explicit zero-call finalization and compact repeated lineage',async()=>{
 const initial=job(['1. Source'],['en']);let error;
 try{await run(initial,{onCheckpoint:async()=>{throw Error('Final save failed');}});}catch(e){error=e;}
 const first=failed(initial,error.partial),prepared=api.prepareTranslationContinuation({sourceJob:first,newJobId:'finalize',confirmed:true});assert.equal(prepared.summary.remainingPairs,0);
 let calls=0;const result=await run(prepared.job,{completeFn:()=>{calls++;throw Error('Must not run');}});assert.equal(calls,0);assert.equal(result.progress.done,1);
 const second=failed(prepared.job,result),again=api.prepareTranslationContinuation({sourceJob:second,newJobId:'finalize-2',confirmed:true});assert.equal(again.job.translationContinuation.generation,2);assert.equal(again.job.translationContinuation.rootJobId,first.id);assert.equal(again.job.translationContinuation.parentJobId,second.id);assert.ok(JSON.stringify(again.job.translationContinuation).length<700);assert.equal(again.job.translationCheckpoint.entries.length,1);
});

test('source, request, settings, glossary and actual normalized request fingerprints fail before any inference',async()=>{
 const prior=await interrupted();
 for(const mutate of [j=>j.documents[0].clauses[0].text+=' extra',j=>j.request.instructions='Change duties',j=>j.request.settings.model='other',j=>j.request.settings.baseUrl='http://127.0.0.1:11435',j=>j.request.glossary=[{source:'Маяк',translations:{en:'Other',zh:'Other'}}]]){
  const dirty=copy(prior);mutate(dirty);let calls=0;assert.throws(()=>api.inspectTranslationContinuation({sourceJob:dirty}));await assert.rejects(run(dirty,{completeFn:()=>{calls++;}}));assert.equal(calls,0);
 }
 const forged=copy(prior);forged.translationCheckpoint.entries[0].origin.requests[0].replayMessagesSha256='0'.repeat(64);reseal(forged.translationCheckpoint);
 const next=api.prepareTranslationContinuation({sourceJob:forged,newJobId:'foreign-prompt',confirmed:true}).job;let calls=0;await assert.rejects(run(next,{completeFn:()=>{calls++;}}),e=>e.code==='TRANSLATION_CONTINUATION_REQUEST');assert.equal(calls,0);
 const stale=copy(prior);stale.translationCheckpoint.pipelineVersion='old-policy';reseal(stale.translationCheckpoint);assert.throws(()=>api.prepareTranslationContinuation({sourceJob:stale,newJobId:'stale',confirmed:true}),e=>e.code==='TRANSLATION_CONTINUATION_PIPELINE');
});

test('checkpoint admission rejects duplicate/foreign languages, missing rows, changed protection, and source credentials',async()=>{
 const original=await interrupted();
 for(const change of [j=>j.translationCheckpoint.entries.push(copy(j.translationCheckpoint.entries[0])),j=>j.translationCheckpoint.entries[0].language='xx',j=>j.results=[],j=>j.translationCheckpoint.entries[0].protection.protectedValues[0].value='Other',j=>j.results[0].translations[0].text+=' forged',j=>j.translationCheckpoint.entries[0].origin.requests[0].options.apiKey='private']){
  const j=copy(original);change(j);reseal(j.translationCheckpoint);assert.throws(()=>api.validateWorkspace(workspace(j)));
 }
 const secret=copy(original);secret.request.settings.apiKey='session-only';const next=api.prepareTranslationContinuation({sourceJob:secret,newJobId:'no-secret',confirmed:true}).job;assert.ok(!JSON.stringify(next).includes('session-only'));
});

test('legacy reuse is explicit, marked unknown historical policy, preserves warnings and does not invent raw provenance',async()=>{
 const legacy=job(['1. Source'],['en','zh']);legacy.status='failed';legacy.results=[{id:'historic-row',documentId:'source-A',clauseId:'c1',number:'1',source:'1. Source',output:'EN\nSaved',translations:[{language:'en',text:'Saved'}],warnings:['Known semantic uncertainty']}];
 api.validateWorkspace(workspace(legacy));const before=JSON.stringify(legacy),summary=api.inspectTranslationContinuation({sourceJob:legacy});assert.equal(summary.legacyPairs,1);assert.match(summary.warnings[0],/требуется явный выбор/);
 assert.throws(()=>api.prepareTranslationContinuation({sourceJob:legacy,newJobId:'missing-confirm',confirmed:false,allowLegacy:true}));assert.throws(()=>api.prepareTranslationContinuation({sourceJob:legacy,newJobId:'no-opt-in',confirmed:true}),e=>e.code==='TRANSLATION_CONTINUATION_LEGACY');
 const next=api.prepareTranslationContinuation({sourceJob:legacy,newJobId:'legacy-next',confirmed:true,allowLegacy:true}).job;
 let calls=0;const result=await run(next,{completeFn:(s,m)=>{calls++;return identity(s,m);}});assert.equal(calls,1);assert.equal(result.results[0].translations[0].text,'Saved');assert.ok(result.results[0].warnings.includes('Known semantic uncertainty'));
 const origin=result.translationCheckpoint.entries[0].origin;assert.equal(origin.historicalPromptEstablished,false);assert.equal(origin.kind,'legacy-explicit');assert.equal(origin.pipelineVersion,undefined);assert.equal(origin.requests,undefined);assert.equal(JSON.stringify(legacy),before);
 const noWarnings=copy(legacy);delete noWarnings.results[0].warnings;const alt=api.prepareTranslationContinuation({sourceJob:noWarnings,newJobId:'without-warnings',confirmed:true,allowLegacy:true}).job;await run(alt);
});

test('legacy anomaly and missing connection fail with an explicit reason; completed jobs are not continued',()=>{
 for(const mutate of [j=>j.status='completed',j=>j.status='running',j=>j.translationReview={schemaVersion:1},j=>delete j.request.settings.baseUrl]){const j=job();j.status='failed';mutate(j);assert.throws(()=>api.inspectTranslationContinuation({sourceJob:j}));}
});

test('whole validated table language is reusable, random NAME markers do not invalidate request equivalence',async()=>{
 const initial=tableJob();let calls=0,error;
 try{await run(initial,{completeFn:(s,m)=>{if(++calls===2)throw Error('Table ZH failed');return identity(s,m);}});}catch(e){error=e;}
 assert.ok(error.partial);const prior=failed(initial,error.partial);assert.equal(prior.results.length,1);assert.equal(prior.results[0].translations.length,1);assert.equal(prior.results[0].translations[0].tableTranslation.coverage.complete,true);api.validateWorkspace(workspace(prior));
 const next=api.prepareTranslationContinuation({sourceJob:prior,newJobId:'table-next',confirmed:true}).job;calls=0;const result=await run(next,{completeFn:(s,m)=>{calls++;return identity(s,m);}});assert.equal(calls,1);assert.equal(result.results[0].translations.length,2);api.validateWorkspace(workspace({...next,...result,status:'completed'}));
});

test('a failed later table group exposes no partial cell map or language checkpoint',async()=>{
 const initial=tableJob(35,['en']);let calls=0,error;
 try{await run(initial,{completeFn:(s,m)=>{if(++calls===2)throw Error('Second group failed');return identity(s,m);}});}catch(e){error=e;}
 assert.equal(calls,2);assert.equal(error.partial.results.length,0);assert.equal(error.partial.translationCheckpoint.entries.length,0);
});

test('historical table maps failing current strict value guards are blocked instead of silently reused',async()=>{
 const initial=tableJob(1,['en']),result=await run(initial),legacy=failed(initial,result);delete legacy.translationCheckpoint;
 const map=legacy.results[0].translations[0].tableTranslation;map.cells.pop();assert.throws(()=>api.inspectTranslationContinuation({sourceJob:legacy}),e=>e.code==='TRANSLATION_CONTINUATION_TABLE');
});

test('multiple rows retain a completed clause and the next first language; only the missing pair is called',async()=>{
 const initial=job(['1. First source.','2. Second source.']);let calls=0,error;
 try{await run(initial,{completeFn:(s,m)=>{if(++calls===4)throw Error('Last ZH');return identity(s,m);}});}catch(e){error=e;}
 const prior=failed(initial,error.partial),before=JSON.stringify(prior);assert.equal(prior.results.length,2);assert.equal(prior.translationCheckpoint.entries.length,3);assert.equal(prior.progress.done,1);
 const {job:next,summary}=api.prepareTranslationContinuation({sourceJob:prior,newJobId:'multiple-next',confirmed:true});assert.deepEqual([summary.readyPairs,summary.remainingPairs,summary.completeClauses],[3,1,1]);calls=0;
 const result=await run(next,{completeFn:(s,m)=>{calls++;assert.equal(target(m).currentClause,'2. Second source.');assert.equal(target(m).targetLanguage,'Simplified Chinese');return identity(s,m);}});
 assert.equal(calls,1);assert.deepEqual(result.results[0],prior.results[0]);assert.equal(result.progress.done,2);assert.equal(JSON.stringify(prior),before);
 const changed=copy(prior);changed.documents[0].clauses[1].text+=' Changed context.';assert.throws(()=>api.inspectTranslationContinuation({sourceJob:changed}));
});

test('host mutation of checkpoint callback payload cannot rewrite accepted internal raw results',async()=>{
 const initial=job(['1. Exact'],['en']);
 const result=await run(initial,{onCheckpoint:async payload=>{payload.result.translations[0].text='Forged';payload.translationCheckpoint.entries[0].translation.text='Forged';}});
 assert.equal(result.results[0].translations[0].text,'1. Exact');assert.equal(result.translationCheckpoint.entries[0].translation.text,'1. Exact');
});

test('terminal job cannot directly resume in place and legacy entries require an explicit continuation record',async()=>{
 const prior=await interrupted();let calls=0;await assert.rejects(run(prior,{completeFn:()=>{calls++;}}),e=>e.code==='TRANSLATION_CONTINUATION_STATUS');assert.equal(calls,0);
 const legacy=copy(prior);delete legacy.translationCheckpoint;
 const prepared=api.prepareTranslationContinuation({sourceJob:legacy,newJobId:'explicit-legacy',confirmed:true,allowLegacy:true}).job;delete prepared.translationContinuation;
 assert.throws(()=>api.validateWorkspace(workspace(prepared)),/явной связи/);
});
