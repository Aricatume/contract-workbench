import test, {before} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {inspectTranslationContinuation,prepareTranslationContinuation} from '../core/translation-checkpoint.js';
import {build} from 'esbuild';
import {resolve} from 'node:path';
let runCoreJob;
before(async()=>{const compiled=await build({entryPoints:[resolve('core/engine.js')],bundle:true,write:false,platform:'browser',format:'esm',target:['es2022'],inject:[resolve('src/globals.js')],plugins:[{name:'controlled-engine',setup(b){b.onResolve({filter:/^node:crypto$/},()=>({path:resolve('src/crypto.js')}));b.onResolve({filter:/^\.\/llm\.js$/},()=>({path:'unused-transport',namespace:'controlled'}));b.onLoad({filter:/.*/,namespace:'controlled'},()=>({contents:'export async function complete(){throw Error("No default model transport in UI test");}'}));}}]});({runJob:runCoreJob}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64')));});
import {createTerminologyRequest,validateRequestTerminology} from '../core/terminology-request.js';
import {buildTerminologyCorpus} from '../core/terminology-corpus.js';
import {validateSettings as validateConnectionSettings} from '../src/transport.js';
import {parseProject,createProject,exportProject,commitProjectReplacement,MAX_PROJECT_BYTES} from '../src/project.js';

class Node {
  constructor(){this.listeners=new Map();this.children=[];this.dataset={};this.value='';this.hidden=false;this.disabled=false;this.textContent='';this.open=false;this.classList={add(){},remove(){},toggle(){}};}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  setAttribute(){}
  addEventListener(type,listener){if(!this.listeners.has(type))this.listeners.set(type,[]);this.listeners.get(type).push(listener);}
  dispatch(type){return Promise.all((this.listeners.get(type)||[]).map(listener=>listener({target:this,preventDefault(){}})));}
  add(option){this.children.push(option);}
  scrollIntoView(){}
  showModal(){this.open=true;}
  close(){this.open=false;this.dispatch('close');}
  get childElementCount(){return this.children.length;}
}
function harness({execute,transport,persistError=false,save,models,copyText,renderStatus=false,legalLoad,sourceExport}={}){
  let legalSource={mode:'published',baseUrl:'http://127.0.0.1:4381',configured:false,generation:0};const legalCalls=[];const legalAPI={getLegalSource:()=>({...legalSource}),selectLegalSource:mode=>{legalSource={mode,baseUrl:'http://127.0.0.1:4381',configured:false,generation:legalSource.generation+1};return {...legalSource};},configureLocalLegalSource:settings=>{legalSource={mode:'local',baseUrl:settings.baseUrl,configured:true,generation:legalSource.generation+1};return {...legalSource};}};const sourceExports=[],sourceDownloads=[];const nodes=new Map(),saved=[],calls=[],modelCalls=[],toasts=[],clipboardWrites=[],preferences=new Map();const document={querySelector(selector){if(!nodes.has(selector))nodes.set(selector,new Node());return nodes.get(selector);},querySelectorAll(selector){return selector.startsWith('#legal-source-controls')?[...nodes].filter(([key])=>['#legal-source-mode','#legal-bridge-url','#legal-bridge-token','#legal-bridge-connect','#legal-bridge-disconnect'].includes(key)).map(([,node])=>node):[];},createElement(){return new Node();},createTextNode(text){const node=new Node();node.textContent=text;return node;}};
  const context=vm.createContext({inspectTranslationContinuation,prepareTranslationContinuation,createTerminologyRequest,captureSourceDownload:(blob,filename)=>sourceDownloads.push({blob,filename}),exportSourceDocument:async(source,format)=>{sourceExports.push({source:structuredClone(source),format});return sourceExport?sourceExport(source,format):{blob:'controlled '+source.id,filename:source.name+'.'+format};},document,crypto:webcrypto,structuredClone,AbortController,URL,console,setTimeout,clearTimeout,window:{addEventListener(){}},Option:function(text,value){return Object.assign(new Node(),{textContent:text,value});},location:{origin:'https://example.test'},navigator:{clipboard:{writeText:async text=>{clipboardWrites.push(text);if(copyText)await copyText(text);}}},localStorage:{setItem:(key,value)=>preferences.set(key,value),getItem:key=>preferences.get(key)||null},parseProject,exportProject,commitProjectReplacement,MAX_PROJECT_BYTES,saveWorkspace:async snapshot=>{saved.push(structuredClone(snapshot));if(save)await save(snapshot);if(persistError)throw Error('controlled quota failure');},loadWorkspace:async()=>({documents:[],jobs:[]}),clearWorkspace:async()=>{},runJob:execute||(async()=>{throw Error('unexpected engine call');}),complete:async(...args)=>{calls.push(args);return transport?transport(...args):'controlled';},applyTranslationReview:(job,payload)=>({version:1,overrides:payload.overrides}),captureToast:text=>toasts.push(text),reviewedTranslations:(job,row)=>row.translations||[],...legalAPI,loadLegalContext:async(...args)=>{legalCalls.push(args);return legalLoad?legalLoad(...args):{ready:true};},legalSnapshotInfo:()=>({}),listModels:async settings=>{modelCalls.push(structuredClone(settings));return models?models(settings):[];},validateSettings:validateConnectionSettings});
  let code=fs.readFileSync(new URL('../src/app.js',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replace(/^export /gm,'').replace(/^initialize\(\)\.catch.*$/m,'');
  code+='\nconst actualRenderHistory=renderHistory,actualRenderDocuments=renderDocuments,actualRenderConnection=renderConnection,actualRenderResults=renderResults,actualSetBusyControls=setBusyControls;\nrenderDocuments=renderConfiguration=renderSummary=renderTasks=renderQueue=renderResults=renderHistory=renderConnection=setBusyControls=()=>{};toast=captureToast;downloadBlob=captureSourceDownload;\nglobalThis.api={actualRenderHistory,actualRenderDocuments,downloadSavedSourceDocument,state,draftFor,multiDraft,setPrimary,buildTaskRequest,prepareRun,prepareContinuation,renderTranslationContinuation,executeRun,recoverInterruptedJob,translationComplete,updateExportControls,safeData,resultDraft,saveTranslation,renderRoleFields,setPartyRole,persist,savePackets,previewProjectFile,cancelProjectImport,confirmProjectImport,openPacket,replacementBlocked,restoreJob,requestError,rememberConnection,restoreConnection,openSettings,saveSettings,events,settingsDraftProviderChanged,settingsDraftEndpointChanged,connectFromMain,actualRenderConnection,renderOllamaHelp,fetchModels,copyOllamaSetup,actualRenderResults,actualSetBusyControls,refreshLegal,changeLegalSource,connectLegalSource,invalidateLegalConnection,renderLegalSource,setPacketController:controller=>{packetController=controller;}};';
  if(renderStatus)code+='\nrenderResults=actualRenderResults;setBusyControls=actualSetBusyControls;';
  vm.runInContext(code,context);return {...context.api,sourceExports,sourceDownloads,nodes,saved,calls,modelCalls,toasts,clipboardWrites,preferences,legalCalls,legalAPI};
}
const doc=id=>({id,name:id+'.txt',clauses:[{id:id+'-1',number:'1',text:'1. Source '+id}],text:'1. Source '+id});
const request=(task,documentIds,provider='ollama')=>({task,documentIds,targetLanguages:['en'],instructions:'',settings:{provider,baseUrl:provider==='ollama'?'http://127.0.0.1:11434':'https://openrouter.ai/api/v1',model:provider==='ollama'?'local:test':'model:free'}});

test('history labels distinguish failed translations by complete source fragments and time without counting a partial language row',()=>{
  const h=harness(),source={id:'source',name:'same-contract.txt',clauses:Array.from({length:54},(_,i)=>({id:'c'+i,text:'Source fragment '+i}))};
  const makeJob=(id,count,createdAt)=>({id,task:'translate',status:'failed',createdAt,documents:[source],request:{targetLanguages:['en','zh']},progress:{done:54,total:54},results:source.clauses.slice(0,count).map(clause=>({id:id+'-'+clause.id,documentId:source.id,clauseId:clause.id,source:clause.text,translations:[{language:'en',text:'English'},{language:'zh',text:'中文'}]}))});
  const first=makeJob('first',18,'2026-11-30T12:00:00.000Z'),second=makeJob('second',50,'2026-11-30T14:02:15.000Z'),third=makeJob('third',50,'2026-11-30T14:02:16.000Z');
  second.results.push({id:'partial',documentId:source.id,clauseId:'c50',source:source.clauses[50].text,translations:[{language:'en',text:'Only English'}]});
  h.state.jobs=[first,second,third];h.state.viewJobId='second';const before=JSON.stringify(h.state.jobs);h.actualRenderHistory();
  const select=h.nodes.get('#history-select'),labels=new Map(select.children.map(option=>[option.value,option.textContent]));
  assert.match(labels.get('first'),/Перевести · same-contract.txt · Ошибка · 18\/54 полных фрагментов/);
  assert.match(labels.get('second'),/Ошибка · 50\/54 полных фрагментов/);assert.doesNotMatch(labels.get('second'),/51\/54|54\/54/);
  assert.notEqual(labels.get('second'),labels.get('third'));assert.match(labels.get('second'),/\d{2}:\d{2}:\d{2}/);assert.equal(select.value,'second');
  assert.deepEqual(select.children.map(option=>option.value),['third','second','first']);assert.equal(JSON.stringify(h.state.jobs),before);assert.equal(h.calls.length,0);assert.equal(h.saved.length,0);
});

test('single-document facts, instructions and glossary survive A→B→A without crossing comparison scope',()=>{
  const h=harness();h.state.documents=[doc('A'),doc('B')];h.setPrimary('A');
  Object.assign(h.draftFor(),{partyRole:'buyer',jurisdiction:'RU',dealFacts:{amount:'1000'},glossary:[{source:'A term',translations:{en:'A translation'}}],instructions:{edit:'Only A edit',translate:'Only A translation'}});
  h.setPrimary('B');assert.equal(h.buildTaskRequest('edit').instructions,'');assert.deepEqual(JSON.parse(JSON.stringify(h.buildTaskRequest('compliance').dealFacts)),{});assert.equal(h.buildTaskRequest('translate').glossary.length,0);
  h.draftFor().instructions.edit='Only B edit';h.setPrimary('A');assert.equal(h.buildTaskRequest('edit').instructions,'Only A edit');assert.equal(h.buildTaskRequest('translate').instructions,'Only A translation');assert.equal(h.buildTaskRequest('compliance').dealFacts.amount,'1000');
  h.state.comparisonIds=new Set(['A','B']);h.state.mergeBaseId='B';h.multiDraft().instructions.merge='Negotiation scope';h.multiDraft().partyRole='seller';
  assert.equal(h.buildTaskRequest('merge').baseDocumentId,'B');assert.equal(h.buildTaskRequest('merge').instructions,'Negotiation scope');assert.equal(h.buildTaskRequest('edit').partyRole,'buyer');
});

test('cloud preparation stops at unchecked per-run consent without calling the engine or persisting the key',async()=>{
  let executed=0;const h=harness({execute:async()=>{executed++;}});h.state.documents=[doc('A')];h.state.primaryId='A';h.state.settings={provider:'openrouter',baseUrl:'https://openrouter.ai/api/v1',model:'model:free'};h.state.apiKey='temporary-secret';
  await h.prepareRun();assert.equal(executed,0);assert.equal(h.calls.length,0);assert.ok(h.state.pendingCloudRun);assert.equal(h.nodes.get('#cloud-consent-dialog').open,true);assert.equal(h.nodes.get('#cloud-consent').checked,false);assert.equal(h.nodes.get('#consent-run').disabled,true);assert.ok(!JSON.stringify(h.state.pendingCloudRun).includes('temporary-secret'));assert.equal(h.saved.length,0);
});

test('a failed local request remains a local failed job; no cloud fallback or key is persisted',async()=>{
  const h=harness({execute:async({request,completeFn})=>{await completeFn(request.settings,[{role:'user',content:'synthetic'}]);},transport:()=>{throw Error('controlled local connection failure');}});h.state.apiKey='unrelated-memory-secret';
  await h.executeRun({requests:[request('translate',['A'])],documents:[doc('A')]});
  assert.equal(h.calls.length,1);assert.equal(h.calls[0][0].provider,'ollama');assert.equal(h.state.jobs[0].status,'failed');assert.match(h.state.jobs[0].error,/local connection/);assert.ok(!JSON.stringify(h.saved).includes('unrelated-memory-secret'));
});

test('cancellation keeps the completed fragment and cancels pending tasks without another engine call',async()=>{
  let executed=0;let h;h=harness({execute:async({onProgress})=>{executed++;onProgress({done:1,total:2,result:{id:'partial',source:'synthetic',translations:[]}});h.state.controller.abort();throw Error('cancelled');}});
  await h.executeRun({requests:[request('translate',['A']),request('edit',['A'])],documents:[doc('A')]});
  assert.equal(executed,1);assert.equal(h.state.jobs[0].results.length,1);assert.equal(h.state.jobs[0].status,'cancelled');assert.equal(h.state.jobs[1].status,'cancelled');assert.equal(h.state.controller,null);
});

test('storage interrupted status is recovered into a terminal partial job without losing result/source links',()=>{
  const h=harness(),job={status:'interrupted',task:'edit',documents:[doc('A')],results:[{id:'r',clauseId:'A-1',documentId:'A',source:'1. Source A',proposedText:'1. Revised'}],progress:{done:1,total:2}};const original=JSON.stringify(job.results);
  assert.equal(h.recoverInterruptedJob(job),true);assert.equal(job.status,'failed');assert.equal(job.progress.done,1);assert.equal(JSON.stringify(job.results),original);assert.match(job.error,/автоматического повторного/);assert.equal(h.calls.length,0);
});

test('contract export completeness requires every source-linked clause and each selected language',()=>{
  const h=harness(),source=doc('A');const job={status:'completed',task:'translate',documents:[source],request:{targetLanguages:['en','zh']},results:[{id:'r',documentId:'A',clauseId:'A-1',source:source.clauses[0].text,translations:[{language:'en',text:'English'}]}]};
  assert.equal(h.translationComplete(job),false);job.results[0].translations.push({language:'zh',text:'中文'});assert.equal(h.translationComplete(job),true);job.results[0].source='wrong source';assert.equal(h.translationComplete(job),false);
});


test('failed IndexedDB save keeps translation review available but never claims durable success',async()=>{
  const h=harness({persistError:true});const job={id:'job',task:'translate',status:'completed',request:{targetLanguages:['en']},documents:[doc('A')],results:[{id:'r',documentId:'A',clauseId:'A-1',source:'1. Source A',translations:[{language:'en',text:'Old'}]}]};
  h.state.jobs=[job];h.state.viewJobId='job';h.nodes.set('#review-operator',Object.assign(new Node(),{value:'Test editor'}));
  h.resultDraft(job).translations.set('r-en',{resultId:'r',language:'en',text:'Corrected'});
  await h.saveTranslation();assert.equal(h.state.jobs[0].translationReview.overrides[0].text,'Corrected');assert.match(h.state.storageError,/quota/);assert.match(h.toasts.at(-1),/только в этой вкладке/);assert.doesNotMatch(h.toasts.at(-1),/перевода сохранены/);
});


test('translate plus risks exposes the primary role even while Translate is being configured',()=>{
  const h=harness();h.state.documents=[doc('A')];h.state.primaryId='A';h.state.activeTask='translate';h.state.selectedTasks=new Set(['translate','risks']);
  h.renderRoleFields();assert.equal(h.nodes.get('#party-field').hidden,false);assert.equal(h.nodes.get('#comparison-party-field').hidden,true);
  h.setPartyRole('primary','buyer');assert.equal(h.buildTaskRequest('risks').partyRole,'buyer');assert.equal(h.state.activeTask,'translate');assert.match(h.nodes.get('#party-scope-hint').textContent,/A.txt/);
});

test('risks plus merge show separate primary and comparison roles without crossing scopes',()=>{
  const h=harness();h.state.documents=[doc('A'),doc('B'),doc('C')];h.state.primaryId='A';h.state.comparisonIds=new Set(['A','B']);h.state.mergeBaseId='B';h.state.selectedTasks=new Set(['translate','risks','merge']);h.state.activeTask='translate';
  h.renderRoleFields();assert.equal(h.nodes.get('#party-field').hidden,false);assert.equal(h.nodes.get('#comparison-party-field').hidden,false);
  h.setPartyRole('primary','buyer');h.setPartyRole('comparison','seller');assert.equal(h.buildTaskRequest('risks').partyRole,'buyer');assert.equal(h.buildTaskRequest('merge').partyRole,'seller');
  h.setPrimary('C');h.renderRoleFields();assert.equal(h.nodes.get('#party-role').value,'');assert.equal(h.nodes.get('#comparison-party-role').value,'seller');
  h.state.comparisonIds=new Set(['B','C']);h.renderRoleFields();assert.equal(h.nodes.get('#comparison-party-role').value,'');
  h.setPrimary('A');h.state.comparisonIds=new Set(['A','B']);h.renderRoleFields();assert.equal(h.buildTaskRequest('risks').partyRole,'buyer');assert.equal(h.buildTaskRequest('merge').partyRole,'seller');
});


test('project preview and cancellation leave current source, saved results and packets untouched',async()=>{
  const h=harness();h.state.documents=[doc('A')];h.state.packets=[];
  const incoming=createProject({documents:[doc('B')],jobs:[],packets:[]});
  await h.previewProjectFile({name:'project.json',size:500,text:async()=>JSON.stringify(incoming)});
  assert.equal(h.state.documents[0].id,'A');assert.equal(h.saved.length,0);assert.equal(h.state.pendingProject.workspace.documents[0].id,'B');assert.equal(h.nodes.get('#project-import-dialog').open,true);
  h.cancelProjectImport();assert.equal(h.state.pendingProject,null);assert.equal(h.state.documents[0].id,'A');assert.equal(h.saved.length,0);
});

test('project preview distinguishes a partial language row from a fully translated fragment',async()=>{
 const h=harness(),job=legacyInterrupted(),workspace={documents:job.documents,jobs:[job],packets:[]};
 const preview=async()=>{const text=JSON.stringify(createProject(workspace));await h.previewProjectFile({name:'synthetic-partial.json',size:Buffer.byteLength(text),text:async()=>text});return h.nodes.get('#project-import-summary').children.map(node=>node.textContent).join('\n');};
 let text=await preview();assert.match(text,/Строк результатов: 1 · языковых версий: 1/);assert.match(text,/Полностью переведено фрагментов: 0 из 1/);assert.doesNotMatch(text,/Готовых пунктов/);assert.equal(h.calls.length,0);
 h.cancelProjectImport();job.results[0].translations.push({language:'zh',text:'中文示例'});text=await preview();assert.match(text,/Строк результатов: 1 · языковых версий: 2/);assert.match(text,/Полностью переведено фрагментов: 1 из 1/);assert.equal(h.state.jobs.length,0);
});

test('project replacement keeps visible source until write resolves, then clears old drafts without a model call',async()=>{
  let release;const h=harness({save:()=>new Promise(resolve=>{release=resolve;})});h.state.documents=[doc('A')];h.state.primaryId='A';h.draftFor().dealFacts.amount='1000';h.state.apiKey='memory-secret';
  h.state.pendingProject=parseProject(JSON.stringify(createProject({documents:[doc('B')],jobs:[],packets:[]})));
  const work=h.confirmProjectImport();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.state.documents[0].id,'A');assert.equal(h.state.projectWorking,true);assert.equal(h.saved[0].documents[0].id,'B');
  release();await work;assert.equal(h.state.documents[0].id,'B');assert.equal(h.state.primaryId,'B');assert.deepEqual(JSON.parse(JSON.stringify(h.draftFor().dealFacts)),{});assert.equal(h.state.pendingProject,null);assert.equal(h.state.apiKey,'');assert.equal(h.calls.length,0);
});

test('rejected project save retains old project and pending preview for a deliberate retry',async()=>{
  const h=harness({persistError:true});h.state.documents=[doc('A')];h.state.pendingProject=parseProject(JSON.stringify(createProject({documents:[doc('B')],jobs:[],packets:[]})));
  await h.confirmProjectImport();assert.equal(h.state.documents[0].id,'A');assert.equal(h.state.pendingProject.workspace.documents[0].id,'B');assert.equal(h.nodes.get('#project-import-error').hidden,false);assert.match(h.nodes.get('#project-import-error').textContent,/не заменён/);assert.equal(h.state.projectWorking,false);
});

test('packet save is durable before assignment; a queued ordinary save cannot restore old packets',async()=>{
  let release;let writes=0;const h=harness({save:()=>++writes===1?new Promise(resolve=>{release=resolve;}):undefined});h.state.documents=[doc('A')];h.state.packets=[{id:'old'}];
  const packetWrite=h.savePackets([{id:'new'}]);const ordinaryWrite=h.persist();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.state.packets[0].id,'old');assert.equal(h.saved.length,1);release();await Promise.all([packetWrite,ordinaryWrite]);assert.equal(h.state.packets[0].id,'new');assert.equal(h.saved.length,2);assert.equal(h.saved[1].packets[0].id,'new');
});

test('failed packet save keeps old state and blocks dirty or busy packet replacement',async()=>{
  const h=harness({persistError:true});h.state.packets=[{id:'old'}];await assert.rejects(h.savePackets([{id:'new'}]),/quota/);assert.equal(h.state.packets[0].id,'old');
  h.setPacketController({dirty:()=>true,busy:()=>false});assert.match(h.replacementBlocked(),/Сначала сохраните пакет/);
  h.setPacketController({dirty:()=>false,busy:()=>true});assert.match(h.replacementBlocked(),/Дождитесь/);
});

test('packet entry from deleted-source result uses its exact job snapshot, not the current primary',async()=>{
  const h=harness(),opens=[];h.setPacketController({busy:()=>false,open:async options=>opens.push(options)});h.state.documents=[doc('B')];h.state.primaryId='B';h.state.jobs=[{id:'codesA',task:'codes',documents:[doc('A')],request:{dealFacts:{amount:'10'}}}];h.state.viewJobId='codesA';
  await h.openPacket(true);assert.equal(opens[0].document.id,'A');assert.equal(opens[0].documentId,'A');assert.equal(opens[0].jobId,'codesA');assert.equal(opens[0].facts.amount,'10');
  await h.openPacket(false);assert.equal(opens[1].document.id,'B');assert.equal(opens[1].jobId,undefined);
});


test('a failed initial checkpoint prevents every model call and retains cancelled queued jobs',async()=>{
  let executed=0;const h=harness({persistError:true,execute:async()=>{executed++;}});
  await h.executeRun({requests:[request('translate',['A']),request('risks',['A'])],documents:[doc('A')]});
  assert.equal(executed,0);assert.equal(h.calls.length,0);assert.equal(h.state.jobs.length,2);assert.ok(h.state.jobs.every(job=>job.status==='cancelled'));assert.match(h.toasts.at(-1),/не удалось сохранить/);
});

test('partial checkpoint failure stops before the next clause or task even when later writes succeed',async()=>{
  let executed=0,writes=0;const h=harness({save:()=>{writes++;if(writes===3)throw Error('transient quota');},execute:async({request,completeFn,onProgress})=>{executed++;await completeFn(request.settings,[]);onProgress({done:1,total:2,result:{id:'r',documentId:'A',clauseId:'A-1',source:'1. Source A',translations:[]}});await completeFn(request.settings,[]);return {results:[],warnings:[]};}});
  await h.executeRun({requests:[request('translate',['A']),request('risks',['A'])],documents:[doc('A')]});
  assert.equal(executed,1);assert.equal(h.calls.length,1);assert.equal(h.state.jobs[0].results.length,1);assert.equal(h.state.jobs[0].status,'failed');assert.equal(h.state.jobs[1].status,'cancelled');assert.match(h.state.jobs[0].error,/не удалось сохранить/);
});

const groupJob=(id,task,ids,position,extra={})=>({id,task,status:'completed',documents:ids.map(doc),results:[],request:{...request(task,ids),...extra},group:{id:'group',position,total:3,inputPolicy:'original-documents'}});
test('group restore from final legal result retains translation languages/glossary and scoped edit plan',()=>{
  const h=harness();h.state.documents=[doc('A')];h.state.jobs=[groupJob('translate','translate',['A'],1,{targetLanguages:['en','zh'],glossary:[{source:'A',translations:{en:'A-en',zh:'A-zh'}}],instructions:'translation context'}),groupJob('edit','edit',['A'],2,{editPlan:[{clauseId:'A-1',instructions:'Replace A'}],partyRole:'buyer',instructions:'Keep amount'}),groupJob('codes','codes',['A'],3,{jurisdiction:'RU',dealFacts:{currency:'RUB'}})];
  h.restoreJob('codes');assert.deepEqual([...h.state.selectedTasks],['translate','edit','codes']);assert.deepEqual([...h.buildTaskRequest('translate').targetLanguages],['en','zh']);assert.equal(h.buildTaskRequest('translate').glossary[0].translations.zh,'A-zh');assert.equal(h.buildTaskRequest('edit').editPlan[0].instructions,'Replace A');assert.equal(h.buildTaskRequest('edit').instructions,'Keep amount');assert.equal(h.buildTaskRequest('codes').dealFacts.currency,'RUB');
});

test('external group restore does not remap another primary document or comparison set',()=>{
  const h=harness();h.state.documents=['A','B','C'].map(doc);h.state.jobs=[groupJob('ta','translate',['A'],1,{instructions:'Only A'}),groupJob('eb','edit',['B'],2,{instructions:'Only B',partyRole:'buyer'}),groupJob('cab','compare',['A','B'],3,{partyRole:'seller'})];
  h.restoreJob('eb');assert.equal(h.state.primaryId,'B');assert.ok(!h.state.selectedTasks.has('translate'));assert.ok(h.state.selectedTasks.has('edit'));assert.equal(h.buildTaskRequest('edit').documentIds[0],'B');assert.equal(h.buildTaskRequest('edit').instructions,'Only B');h.restoreJob('ta');assert.equal(h.state.primaryId,'A');assert.ok(!h.state.selectedTasks.has('edit'));assert.equal(h.buildTaskRequest('translate').instructions,'Only A');
  h.state.jobs=[groupJob('cab','compare',['A','B'],1),groupJob('mbc','merge',['B','C'],2,{baseDocumentId:'C'})];h.restoreJob('mbc');assert.deepEqual([...h.state.comparisonIds],['B','C']);assert.deepEqual([...h.state.selectedTasks],['merge']);assert.equal(h.buildTaskRequest('merge').baseDocumentId,'C');h.restoreJob('cab');assert.deepEqual([...h.state.comparisonIds],['A','B']);assert.deepEqual([...h.state.selectedTasks],['compare']);
});

test('history with a missing comparison source cannot silently rerun a narrowed set',()=>{
  const h=harness();h.state.documents=['A','B'].map(doc);h.state.jobs=[groupJob('all','compare',['A','B','C'],1,{partyRole:'buyer'})];h.restoreJob('all');assert.equal(h.state.comparisonIds.size,3);assert.match(h.requestError('compare'),/часть исходников отсутствует/);
});

test('only validated nonsecret model preferences are remembered, never the current key',()=>{
  const h=harness();h.state.settings={provider:'openai',baseUrl:'http://127.0.0.1:1234/v1',model:'local'};h.state.apiKey='secret';h.rememberConnection();const saved=[...h.preferences.values()][0];assert.ok(!saved.includes('secret'));assert.ok(!saved.includes('apiKey'));h.state.settings={};h.restoreConnection();assert.equal(h.state.settings.provider,'openai');assert.equal(h.state.settings.model,'local');
});


test('cancelled provider/key drafts never change the committed endpoint-credential pair in either direction',()=>{
  for(const [provider,baseUrl,model,key,nextProvider,nextKey]of[
    ['openrouter','https://openrouter.ai/api/v1','test:free','cloud-secret','openai','local-secret'],
    ['openai','http://127.0.0.1:1234/v1','local','local-secret','openrouter','cloud-secret']
  ]){
    const h=harness();h.events();h.state.settings={provider,baseUrl,model};h.state.apiKey=key;h.openSettings();
    h.nodes.get('#provider').value=nextProvider;h.nodes.get('#provider').dispatch('change');assert.equal(h.state.apiKey,key);
    h.nodes.get('#api-key').value=nextKey;h.nodes.get('#api-key').dispatch('input');h.nodes.get('#settings-dialog').close();
    assert.deepEqual({...h.state.settings},{provider,baseUrl,model});assert.equal(h.state.apiKey,key);assert.equal(h.nodes.get('#api-key').value,'');assert.equal(h.saved.length,0);
  }
});

test('save commits the new provider/address/key together and persists only nonsecret settings',()=>{
  const h=harness();h.events();h.state.settings={provider:'openrouter',baseUrl:'https://openrouter.ai/api/v1',model:'old:free'};h.state.apiKey='cloud-secret';h.openSettings();
  h.nodes.get('#provider').value='openai';h.nodes.get('#provider').dispatch('change');h.nodes.get('#api-key').value='local-secret';h.nodes.get('#model-select').value='local';h.saveSettings();
  assert.equal(h.state.settings.provider,'openai');assert.equal(h.state.settings.baseUrl,'http://127.0.0.1:1234/v1');assert.equal(h.state.apiKey,'local-secret');assert.ok(![...h.preferences.values()].join('').includes('secret'));assert.equal(h.nodes.get('#api-key').value,'');
});

test('changing local endpoint clears the draft key, cancel retains old binding, explicit save binds a new key',()=>{
  const h=harness();h.events();h.state.settings={provider:'openai',baseUrl:'http://127.0.0.1:1234/v1',model:'local'};h.state.apiKey='old-endpoint-key';h.openSettings();
  h.nodes.get('#base-url').value='http://127.0.0.1:4321/v1';h.nodes.get('#base-url').dispatch('input');assert.equal(h.nodes.get('#api-key').value,'');assert.equal(h.state.apiKey,'old-endpoint-key');h.nodes.get('#settings-dialog').close();assert.equal(h.state.settings.baseUrl,'http://127.0.0.1:1234/v1');
  h.openSettings();h.nodes.get('#base-url').value='http://127.0.0.1:4321/v1';h.nodes.get('#base-url').dispatch('input');h.nodes.get('#api-key').value='new-endpoint-key';h.nodes.get('#model-select').value='new-model';h.saveSettings();assert.equal(h.state.settings.baseUrl,'http://127.0.0.1:4321/v1');assert.equal(h.state.apiKey,'new-endpoint-key');
  h.openSettings();h.nodes.get('#api-key').value='draft-key';h.nodes.get('#forget-key').dispatch('click');assert.equal(h.state.apiKey,'');assert.equal(h.nodes.get('#api-key').value,'');
});


test('invalid endpoint cannot partially commit a replacement key or provider',()=>{
  const h=harness();h.events();h.state.settings={provider:'openai',baseUrl:'http://127.0.0.1:1234/v1',model:'local'};h.state.apiKey='bound-key';h.openSettings();
  h.nodes.get('#base-url').value='https://unrelated.example/v1';h.nodes.get('#base-url').dispatch('input');h.nodes.get('#api-key').value='replacement-key';h.nodes.get('#model-select').value='other';h.saveSettings();
  assert.equal(h.state.settings.baseUrl,'http://127.0.0.1:1234/v1');assert.equal(h.state.apiKey,'bound-key');assert.equal(h.nodes.get('#settings-dialog').open,true);assert.equal(h.preferences.size,0);
});


test('first Ollama CTA explicitly requests default endpoint once, while ordinary settings and provider changes stay offline',async()=>{
  const h=harness({models:()=>[{id:'installed:9b'},{id:'installed:14b'}]});h.events();h.actualRenderConnection();
  assert.equal(h.nodes.get('#connection-button').textContent,'Подключить Ollama');assert.equal(h.modelCalls.length,0);
  await h.nodes.get('#settings-button').dispatch('click');assert.equal(h.modelCalls.length,0);h.nodes.get('#settings-dialog').close();
  h.nodes.get('#provider').value='openai';await h.nodes.get('#provider').dispatch('change');assert.equal(h.modelCalls.length,0);
  await h.nodes.get('#connection-button').dispatch('click');assert.equal(h.modelCalls.length,1);assert.equal(h.modelCalls[0].provider,'ollama');assert.equal(h.modelCalls[0].baseUrl,'http://127.0.0.1:11434');assert.equal(h.nodes.get('#settings-dialog').open,true);assert.equal(h.state.settings.model,'');assert.equal(h.nodes.get('#model-select').value,'');assert.match(h.nodes.get('#model-select').children[0].textContent,/Выберите установленную модель/);
});

test('first CTA respects the explicitly persisted custom port while GUI setup changes only the allowed origin',async()=>{
  const h=harness({models:()=>[{id:'installed:custom'}]});h.state.settings={provider:'ollama',baseUrl:'http://127.0.0.1:11435',model:''};h.rememberConnection();h.state.settings={provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:''};h.restoreConnection();
  await h.connectFromMain();assert.equal(h.modelCalls.length,1);assert.equal(h.modelCalls[0].baseUrl,'http://127.0.0.1:11435');assert.equal(h.nodes.get('#base-url').value,'http://127.0.0.1:11435');assert.equal(h.nodes.get('#model-select').value,'');assert.equal(h.state.settings.model,'');
  assert.equal(h.nodes.get('#ollama-command').textContent,'launchctl setenv OLLAMA_ORIGINS "https://example.test"');assert.doesNotMatch(h.nodes.get('#ollama-command').textContent,/OLLAMA_HOST|ollama serve/);assert.equal(h.nodes.get('#ollama-origin').textContent,'https://example.test');assert.ok(!h.nodes.get('#ollama-command').textContent.includes('0.0.0.0'));assert.ok(!h.nodes.get('#ollama-command').textContent.includes('*'));
});

test('configured connection CTA only opens settings and never refreshes models implicitly',async()=>{
  const h=harness();h.state.settings.model='chosen:9b';h.actualRenderConnection();assert.equal(h.nodes.get('#connection-button').textContent,'Настроить подключение');await h.connectFromMain();assert.equal(h.modelCalls.length,0);assert.equal(h.state.settings.model,'chosen:9b');
});

test('first connection failure expands separate permission/CORS help without asserting absence; empty catalog is distinct',async()=>{
  const h=harness({models:()=>{throw Error('controlled permission failure');}});await h.connectFromMain();assert.equal(h.nodes.get('#ollama-help').open,true);assert.match(h.nodes.get('#model-status').textContent,/не доказывает/);assert.equal(h.modelCalls.length,1);assert.equal(h.state.settings.model,'');
  const empty=harness({models:()=>[]});await empty.connectFromMain();assert.match(empty.nodes.get('#model-status').textContent,/Сервис ответил, но доступных моделей нет/);assert.equal(empty.nodes.get('#ollama-help').open,false);assert.equal(empty.state.settings.model,'');
});


test('stale Ollama model response cannot populate a changed provider or unlock its newer request',async()=>{
  const releases=[];const h=harness({models:()=>new Promise(resolve=>releases.push(resolve))});h.events();h.openSettings();const old=h.fetchModels();assert.equal(h.state.loadingModels,true);
  h.nodes.get('#provider').value='openai';await h.nodes.get('#provider').dispatch('change');const status=h.nodes.get('#model-status').textContent;assert.equal(h.state.loadingModels,false);
  releases[0]([{id:'old-ollama-model'}]);await old;assert.equal(h.state.models.length,0);assert.equal(h.nodes.get('#model-status').textContent,status);assert.ok(!h.nodes.get('#model-select').children.some(node=>node.value==='old-ollama-model'));
  const current=h.fetchModels();assert.equal(h.state.loadingModels,true);assert.equal(h.modelCalls[1].provider,'openai');releases[1]([{id:'new-compatible-model'}]);await current;assert.equal(h.state.models[0].id,'new-compatible-model');assert.equal(h.state.loadingModels,false);assert.equal(h.nodes.get('#model-select').value,'');
});

test('close invalidates an in-flight list so its response cannot alter a reopened settings dialog',async()=>{
  const releases=[];const h=harness({models:()=>new Promise(resolve=>releases.push(resolve))});h.events();h.openSettings();const old=h.fetchModels();h.nodes.get('#settings-dialog').close();h.openSettings();assert.doesNotMatch(h.nodes.get('#model-status').textContent,/Подключаемся/);const newer=h.fetchModels();
  releases[0]([{id:'stale-after-close'}]);await old;assert.equal(h.state.models.length,0);assert.equal(h.state.loadingModels,true);assert.equal(h.nodes.get('#list-models').disabled,true);assert.match(h.nodes.get('#model-status').textContent,/Подключаемся/);
  releases[1]([{id:'current'}]);await newer;assert.equal(h.state.models[0].id,'current');assert.equal(h.state.loadingModels,false);
});

test('changing endpoint or draft key invalidates old list responses without changing committed credentials',async()=>{
  for(const field of ['#base-url','#api-key']){
    let release;const h=harness({models:()=>new Promise(resolve=>{release=resolve;})});h.events();h.state.settings={provider:'openai',baseUrl:'http://127.0.0.1:1234/v1',model:''};h.state.apiKey='bound-local-key';h.openSettings();const pending=h.fetchModels();h.nodes.get(field).value=field==='#base-url'?'http://127.0.0.1:4321/v1':'different-draft-key';await h.nodes.get(field).dispatch('input');const status=h.nodes.get('#model-status').textContent;
    release([{id:'obsolete'}]);await pending;assert.equal(h.state.models.length,0);assert.equal(h.nodes.get('#model-status').textContent,status);assert.equal(h.state.apiKey,'bound-local-key');assert.equal(h.state.settings.baseUrl,'http://127.0.0.1:1234/v1');
  }
});


test('existing Ollama GUI help copies exact macOS command and Windows plain origin without starting another server',async()=>{
  const h=harness();h.events();h.openSettings();assert.equal(h.clipboardWrites.length,0);
  assert.equal(h.nodes.get('#ollama-command').textContent,'launchctl setenv OLLAMA_ORIGINS "https://example.test"');assert.equal(h.nodes.get('#ollama-windows-origin').textContent,'https://example.test');
  await h.nodes.get('#copy-ollama-command').dispatch('click');await h.nodes.get('#copy-ollama-origin').dispatch('click');
  assert.deepEqual(h.clipboardWrites,['launchctl setenv OLLAMA_ORIGINS "https://example.test"','https://example.test']);assert.equal(h.modelCalls.length,0);assert.equal(h.calls.length,0);assert.doesNotMatch(h.clipboardWrites.join(' '),/OLLAMA_HOST|ollama serve|\]\(/);
  const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');assert.ok(!html.includes('ollama serve'));assert.match(html,/Quit Ollama/);assert.match(html,/переменных среды вашего пользователя/);
});

test('clipboard refusal keeps the exact setup text visible for manual copying',async()=>{
  const h=harness({copyText:()=>{throw Error('controlled clipboard denial');}});h.openSettings();await h.copyOllamaSetup('mac');assert.match(h.nodes.get('#ollama-copy-status').textContent,/не разрешил копирование/);assert.ok(h.nodes.get('#ollama-copy-status').textContent.endsWith('launchctl setenv OLLAMA_ORIGINS "https://example.test"'));assert.equal(h.nodes.get('#ollama-command').textContent,'launchctl setenv OLLAMA_ORIGINS "https://example.test"');
});

const nodeText=node=>[node?.textContent||'',...(node?.children||[]).map(nodeText)].join(' ');
const asideText=h=>nodeText(h.nodes.get('#assistant-copy'));
const savedJob=(id,task='risks',status='completed',results=[{id:id+'-r',number:'1',source:'1. Source A',output:'Controlled draft'}])=>({id,task,status,request:request(task,['A']),documents:[doc('A')],results,warnings:[],progress:{done:results.length,total:1,message:status==='completed'?'Обработка завершена':'Обработка завершилась с ошибкой'}});

test('aside follows empty workspace, selected source and a new source without inheriting an old result',()=>{
  const h=harness({renderStatus:true});h.actualRenderResults();assert.match(asideText(h),/Добавьте договор/);assert.equal(h.nodes.get('#assistant-copy').children.at(-1).href,'#dropzone');
  h.state.documents=[doc('A'),doc('B')];h.setPrimary('A');assert.match(asideText(h),/Основной договор · A.txt/);assert.match(asideText(h),/отмеченные задачи/);assert.doesNotMatch(asideText(h),/Добавьте договор/);
  const job=savedJob('old');h.state.jobs=[job];h.state.viewJobId=job.id;h.actualRenderResults();assert.match(asideText(h),/скачайте отчёт/);
  h.setPrimary('B');assert.match(asideText(h),/Основной договор · B.txt/);assert.doesNotMatch(asideText(h),/скачайте отчёт|A.txt/);
  h.state.selectedTasks.clear();h.setPrimary('B');assert.match(asideText(h),/Отметьте задачи/);assert.equal(h.calls.length,0);
});

test('reopening a completed five-job history replaces the initial aside even after source removal',()=>{
  const h=harness({renderStatus:true});h.state.documents=[doc('A')];h.state.jobs=['translate','risks','suggest','edit','codes'].map((task,index)=>({...savedJob('history-'+index,task),group:{id:'saved-group',position:index+1,total:5,inputPolicy:'original-documents'}}));
  h.restoreJob('history-4');assert.match(asideText(h),/Коды и документы · A.txt/);assert.match(asideText(h),/Сверьте результат с исходником/);assert.match(asideText(h),/скачайте отчёт/);assert.doesNotMatch(asideText(h),/Сначала добавьте|Добавьте договор|проверка пройдена/);
  h.state.documents=[];h.restoreJob('history-4');assert.match(asideText(h),/A.txt/);assert.match(asideText(h),/скачайте отчёт/);assert.equal(h.nodes.get('#assistant-copy').children.at(-1).href,'#results-section');assert.equal(h.calls.length,0);assert.equal(h.modelCalls.length,0);
});

test('actual run progress and existing cancel action update the aside, then retain partial retry guidance',async()=>{
  let release,reached;const pending=new Promise(resolve=>{release=resolve;}),progressed=new Promise(resolve=>{reached=resolve;});let executed=0;
  const h=harness({renderStatus:true,execute:async({onProgress,signal})=>{executed++;onProgress({done:1,total:2,message:'Пункт 1 готов',result:{id:'partial-row',number:'1',source:'1. Source A',output:'Controlled partial'}});reached();await pending;if(signal.aborted)throw Error('Controlled cancellation');return {results:[]};}});
  h.events();h.state.documents=[doc('A')];h.state.primaryId='A';const running=h.executeRun({requests:[request('risks',['A']),request('edit',['A'])],documents:[doc('A')]});await progressed;
  assert.match(asideText(h),/Пункт 1 готов/);assert.match(asideText(h),/1 из 2/);assert.match(asideText(h),/Остановить запуск/);assert.equal(h.nodes.get('#assistant-copy').children.at(-1).href,'#queue-panel');
  await h.nodes.get('#cancel-button').dispatch('click');assert.match(asideText(h),/Останавливаем запуск/);release();await running;
  assert.equal(executed,1);assert.equal(h.state.jobs[0].status,'cancelled');assert.equal(h.state.jobs[1].status,'cancelled');assert.match(asideText(h),/Запуск остановлен/);assert.match(asideText(h),/Доступно результатов: 1/);assert.match(asideText(h),/повторного запуска явно выберите/);assert.equal(h.state.jobs[0].results.length,1);
});

test('successful run finishes with report guidance instead of an active or empty-workspace message',async()=>{
  const h=harness({renderStatus:true,execute:async({onProgress})=>{const result={id:'result',number:'1',source:'1. Source A',output:'Controlled draft'};onProgress({done:1,total:1,result});return {results:[result],warnings:[]};}});h.state.documents=[doc('A')];h.state.primaryId='A';
  await h.executeRun({requests:[request('risks',['A'])],documents:[doc('A')]});assert.equal(h.state.jobs[0].status,'completed');assert.match(asideText(h),/Сверьте результат/);assert.match(asideText(h),/скачайте отчёт/);assert.doesNotMatch(asideText(h),/Остановить запуск|Добавьте договор|рисков нет/);
});

test('failed runs without rows do not offer a nonexistent report or claim completion',async()=>{
  const h=harness({renderStatus:true,execute:async()=>{throw Error('Controlled failure before result');}});h.state.documents=[doc('A')];h.state.primaryId='A';
  await h.executeRun({requests:[request('risks',['A'])],documents:[doc('A')]});assert.equal(h.state.jobs[0].status,'failed');assert.match(asideText(h),/Обработка не завершена/);assert.match(asideText(h),/Готовых результатов для выгрузки нет/);assert.match(asideText(h),/нажмите «Поехали»/);assert.doesNotMatch(asideText(h),/скачайте отчёт/);
});

test('complete translation aside reflects the real save-before-download requirement',async()=>{
  const h=harness({renderStatus:true}),source=doc('A'),job=savedJob('translated','translate','completed',[{id:'translation-row',number:'1',documentId:'A',clauseId:'A-1',source:source.clauses[0].text,translations:[{language:'en',text:'English'}]}]);h.state.documents=[source];h.state.jobs=[job];h.restoreJob(job.id);
  assert.match(asideText(h),/Скачать договор · DOCX/);h.resultDraft(job).translations.set('pending',{resultId:'translation-row',language:'en',text:'Revised English'});h.actualRenderResults();assert.match(asideText(h),/Сохраните исправления перевода/);assert.equal(h.nodes.get('#export-contract').disabled,true);
  await h.saveTranslation();assert.match(asideText(h),/Скачать договор · DOCX/);assert.equal(h.nodes.get('#export-contract').disabled,false);assert.doesNotMatch(asideText(h),/юридически готов|одобрено/);
});


test('local legal selection is explicit, settings are locked during work, and token never enters the task or saved project',async()=>{
  const h=harness({legalLoad:async()=>({ready:true,atomCount:3,corpusVersion:'local-r1',legalSource:{mode:'local',baseUrl:'http://127.0.0.1:4389',verifiedAt:'2026-11-28T12:00:00Z',corpusVersion:'local-r1'}}),execute:async()=>({results:[],warnings:[]})});h.events();h.state.documents=[doc('A')];h.state.primaryId='A';h.draftFor().jurisdiction='RU';h.state.selectedTasks=new Set(['compliance']);
  h.changeLegalSource('local');assert.equal(h.legalCalls.length,0);assert.match(h.requestError('compliance'),/подключите локальный MCP/);
  h.nodes.get('#legal-bridge-url').value='http://127.0.0.1:4389';h.nodes.get('#legal-bridge-token').value='a'.repeat(64);
  await h.connectLegalSource();assert.equal(h.legalCalls.length,1);assert.equal(h.requestError('compliance'),'');
  h.state.controller=new AbortController();h.actualSetBusyControls();assert.equal(h.nodes.get('#legal-source-mode').disabled,true);assert.equal(h.nodes.get('#legal-bridge-token').disabled,true);h.changeLegalSource('published');assert.equal(h.legalAPI.getLegalSource().mode,'local');h.state.controller=null;
  await h.executeRun({requests:[h.buildTaskRequest('compliance')],documents:[doc('A')]});assert.equal(h.legalCalls.length,2);assert.equal(h.state.jobs[0].legalSource.corpusVersion,'local-r1');assert.ok(!JSON.stringify(h.saved).includes('a'.repeat(64)));assert.ok(!JSON.stringify(h.buildTaskRequest('compliance')).includes('token'));
  h.changeLegalSource('published');assert.equal(h.nodes.get('#legal-bridge-token').value,'');assert.equal(h.state.jobs[0].legalSource.mode,'local');assert.equal(h.legalCalls.length,3);
});

test('late local response cannot populate readiness after disconnect or changed connection settings',async()=>{
  let release;const h=harness({legalLoad:()=>new Promise(resolve=>{release=resolve;})});h.events();h.state.documents=[doc('A')];h.state.primaryId='A';h.state.activeTask='translate';h.changeLegalSource('local');h.nodes.get('#legal-bridge-url').value='http://127.0.0.1:4381';h.nodes.get('#legal-bridge-token').value='b'.repeat(64);
  const first=h.connectLegalSource();await Promise.resolve();h.changeLegalSource('published');release({ready:true,corpusVersion:'OLD-LOCAL',warnings:[]});await first;assert.equal(h.state.legal.size,0);assert.doesNotMatch(h.nodes.get('#legal-status').textContent,/OLD-LOCAL/);
  h.changeLegalSource('local');const second=h.connectLegalSource();await Promise.resolve();h.nodes.get('#legal-bridge-url').value='http://127.0.0.1:4391';h.invalidateLegalConnection();release({ready:true,corpusVersion:'OLD-ENDPOINT',warnings:[]});await second;assert.equal(h.state.legal.size,0);assert.equal(h.legalAPI.getLegalSource().configured,false);assert.doesNotMatch(h.nodes.get('#legal-status').textContent,/OLD-ENDPOINT/);
});

test('failed fresh local context stops legal processing and does not call the model or relabel old jobs',async()=>{
  let executions=0;const h=harness({legalLoad:async()=>{throw Error('controlled local MCP unavailable');},execute:async()=>{executions++;}});h.events();h.changeLegalSource('local');h.legalAPI.configureLocalLegalSource({baseUrl:'http://127.0.0.1:4381'});
  await h.executeRun({requests:[{...request('codes',['A']),jurisdiction:'RU'}],documents:[doc('A')]});assert.equal(h.state.jobs[0].status,'failed');assert.equal(h.state.jobs[0].legalSource.mode,'local');assert.equal(h.legalCalls.length,1);assert.equal(h.calls.length,0);assert.equal(executions,0);
});


test('editing the legal bridge endpoint clears its old token while token entry itself remains available for explicit connection',async()=>{
  const h=harness();h.events();h.changeLegalSource('local');h.nodes.get('#legal-bridge-url').value='http://127.0.0.1:4381';h.nodes.get('#legal-bridge-token').value='a'.repeat(64);await h.connectLegalSource();assert.equal(h.legalAPI.getLegalSource().configured,true);
  h.nodes.get('#legal-bridge-url').value='http://127.0.0.1:4390';await h.nodes.get('#legal-bridge-url').dispatch('input');assert.equal(h.nodes.get('#legal-bridge-token').value,'');assert.equal(h.legalAPI.getLegalSource().configured,false);
  h.nodes.get('#legal-bridge-token').value='b'.repeat(64);await h.nodes.get('#legal-bridge-token').dispatch('input');assert.equal(h.nodes.get('#legal-bridge-token').value,'b'.repeat(64));assert.equal(h.legalAPI.getLegalSource().configured,false);assert.equal(h.legalCalls.length,1);
});


test('legal readiness rejects an old A/RU reply after switching to Translate and primary B/CN',async()=>{
  let release;const h=harness({legalLoad:()=>new Promise(resolve=>{release=resolve;})});h.events();h.state.documents=[doc('A'),doc('B')];h.state.primaryId='A';h.draftFor().jurisdiction='RU';h.draftFor('B').jurisdiction='CN';h.state.activeTask='compliance';h.state.selectedTasks=new Set(['translate','compliance']);
  const pending=h.refreshLegal('compliance');await Promise.resolve();h.state.activeTask='translate';h.setPrimary('B');release({ready:true,corpusVersion:'OLD-RU',jurisdiction:'RU',warnings:[]});await pending;
  assert.equal(h.buildTaskRequest('compliance').jurisdiction,'CN');assert.equal(h.state.legal.has('compliance'),false);assert.notEqual(h.requestError('compliance'),'');assert.doesNotMatch(h.nodes.get('#legal-status').textContent,/OLD-RU|Доступно/);
  h.setPrimary('A');assert.equal(h.state.legal.has('compliance'),false);assert.notEqual(h.requestError('compliance'),'');
});

test('country changes invalidate a completed readiness cache and returning to RU requires a fresh response',async()=>{
  let release,number=0;const h=harness({legalLoad:async()=>{if(number++===0)return {ready:true,corpusVersion:'FIRST-RU',jurisdiction:'RU',warnings:[]};return new Promise(resolve=>{release=resolve;});}});h.events();h.state.documents=[doc('A')];h.state.primaryId='A';h.draftFor().jurisdiction='RU';h.state.activeTask='translate';h.state.selectedTasks=new Set(['compliance']);
  await h.refreshLegal('compliance');assert.equal(h.requestError('compliance'),'');h.draftFor().jurisdiction='CN';assert.notEqual(h.requestError('compliance'),'');assert.equal(h.state.legal.size,0);h.draftFor().jurisdiction='RU';assert.notEqual(h.requestError('compliance'),'');assert.doesNotMatch(h.nodes.get('#legal-status').textContent,/FIRST-RU/);
  const fresh=h.refreshLegal('compliance');await Promise.resolve();assert.notEqual(h.requestError('compliance'),'');release({ready:true,corpusVersion:'FRESH-RU',jurisdiction:'RU',warnings:[]});await fresh;assert.equal(h.requestError('compliance'),'');assert.match(h.nodes.get('#legal-status').textContent,/FRESH-RU/);
});

test('A to B to A while a legal request is pending cannot resurrect the old A reply',async()=>{
  let release;const h=harness({legalLoad:()=>new Promise(resolve=>{release=resolve;})});h.events();h.state.documents=[doc('A'),doc('B')];h.state.primaryId='A';h.draftFor().jurisdiction='RU';h.draftFor('B').jurisdiction='RU';h.state.activeTask='translate';h.state.selectedTasks=new Set(['compliance']);
  const pending=h.refreshLegal('compliance');await Promise.resolve();h.setPrimary('B');h.setPrimary('A');release({ready:true,corpusVersion:'OLD-A',warnings:[]});await pending;assert.equal(h.state.legal.size,0);assert.notEqual(h.requestError('compliance'),'');assert.doesNotMatch(h.nodes.get('#legal-status').textContent,/OLD-A/);
});


test('changing jurisdiction disables the previously enabled run button before awaiting legal readiness',async()=>{
  let release,calls=0;const h=harness({legalLoad:async()=>{if(calls++===0)return {ready:true,corpusVersion:'RU-READY',warnings:[]};return new Promise(resolve=>{release=resolve;});}});h.events();h.state.documents=[doc('A')];h.state.primaryId='A';h.draftFor().jurisdiction='RU';h.state.activeTask='compliance';h.state.selectedTasks=new Set(['compliance']);
  await h.refreshLegal('compliance');assert.equal(h.nodes.get('#run-button').disabled,false);
  h.nodes.get('#jurisdiction').value='CN';const pending=h.nodes.get('#jurisdiction').dispatch('change');assert.equal(h.nodes.get('#run-button').disabled,true);assert.notEqual(h.requestError('compliance'),'');assert.equal(h.legalCalls.length,2);
  release({ready:false,warnings:['Нет покрытия CN']});await pending;await Promise.resolve();assert.equal(h.nodes.get('#run-button').disabled,true);assert.equal(h.calls.length,0);
});

test('persisted party-revision card exports its exact document after restore without using the selected original or a job',async()=>{
  const h=harness(),original=doc('A'),revision={...doc('B'),provenance:{kind:'party-replacement',parentDocumentId:'A'}};h.state.documents=JSON.parse(JSON.stringify([original,revision]));h.state.primaryId='A';h.actualRenderDocuments();const descendants=node=>[node,...node.children.flatMap(descendants)],actions=descendants(h.nodes.get('#document-list')).filter(node=>node.dataset?.sourceExportDocument);assert.equal(actions.length,2);assert.ok(actions.every(node=>node.dataset.sourceExportDocument==='B'));await actions.find(node=>node.dataset.sourceExportFormat==='txt').dispatch('click');assert.equal(h.sourceExports[0].source.id,'B');assert.equal(h.sourceExports[0].format,'txt');assert.deepEqual(h.sourceExports[0].source,revision);assert.equal(h.sourceDownloads[0].filename,'B.txt.txt');assert.equal(h.state.jobs.length,0);assert.equal(h.calls.length,0);assert.equal(h.state.primaryId,'A');assert.equal(h.state.partiesBusy,false);
});
test('saved source download holds shared busy state and unlocks on failure without changing stored documents',async()=>{
  let reject;const h=harness({sourceExport:()=>new Promise((_resolve,fail)=>{reject=fail;})}),revision={...doc('B'),provenance:{kind:'party-replacement'}};h.state.documents=[revision];const before=JSON.stringify(h.state.documents);const work=h.downloadSavedSourceDocument('B','docx');assert.equal(h.state.partiesBusy,true);await h.downloadSavedSourceDocument('B','txt');assert.equal(h.sourceExports.length,1);reject(Error('controlled export failure'));await work;assert.equal(h.state.partiesBusy,false);assert.equal(JSON.stringify(h.state.documents),before);assert.match(h.nodes.get('#global-error').textContent,/controlled export failure/);assert.equal(h.sourceDownloads.length,0);
});


test('history restores exact selected Markdown and per-run exceptions per document, including legacy jobs without a corpus',()=>{
  const card=(id,source)=>`---\nkind: terminology-term\nid: ${id}\nversion: 3\nstatus: ready\n---\n# Synthetic glossary card\n## Термин\n| Поле | Значение |\n| --- | --- |\n| Исходный язык | en |\n| Исходный текст | ${source} |\n| Область | Synthetic pump fixture |\n| Значение | Rotating shaft component |\n| Исключения | Not a company stamp |\n| Пример | Synthetic source only |\n## Переводы\n| Язык | Перевод |\n| --- | --- |\n| ru | уплотнение вала |\n| zh | 轴封 |\n`;
  const corpus=buildTerminologyCorpus({version:'synthetic-history-3',files:[{path:'seal.md',markdown:card('seal','seal')},{path:'unused.md',markdown:card('unselected','UNSELECTED_LIBRARY_SENTINEL')}]}),chosen=corpus.cards.find(card=>card.id==='seal');
  const terminology={corpus,selections:[{id:chosen.id,version:chosen.version,cardSha256:chosen.source.sha256,domain:chosen.content.domain,meaning:chosen.content.meaning}],sourceLanguage:'en'};
  const manual=[{source:'Fixture code',translations:{ru:'Код примера',zh:'示例代码'}}],savedChoice=createTerminologyRequest(terminology,['ru','zh'],manual);
  const translated=groupJob('md-A','translate',['A'],1,{targetLanguages:['ru','zh'],...savedChoice,instructions:'Only A source'}),codes=groupJob('codes-A','codes',['A'],2,{jurisdiction:'RU'});
  const legacy={id:'legacy-B',task:'translate',status:'completed',documents:[doc('B')],results:[],request:{...request('translate',['B']),targetLanguages:['ru','zh'],glossary:[{source:'B-only',translations:{ru:'Только Б',zh:'仅B'}}]}};
  const h=harness();h.state.documents=[doc('A'),doc('B')];h.state.jobs=JSON.parse(JSON.stringify([translated,codes,legacy]));const storedBefore=JSON.stringify(h.state.jobs);
  h.restoreJob('codes-A');assert.equal(h.state.primaryId,'A');assert.ok(h.state.selectedTasks.has('translate'));
  const rerun=h.buildTaskRequest('translate');assert.deepEqual([...rerun.targetLanguages],['ru','zh']);assert.deepEqual(rerun.terminology,savedChoice.terminology);assert.deepEqual(rerun.glossary,savedChoice.glossary);assert.equal(rerun.terminology.corpus.cards.length,1);assert.equal(rerun.terminology.corpus.cards[0].source.markdown,chosen.source.markdown);assert.equal(JSON.stringify(rerun).includes('UNSELECTED_LIBRARY_SENTINEL'),false);assert.equal(validateRequestTerminology(rerun).terms[0].meaning,chosen.content.meaning);
  assert.deepEqual(JSON.parse(JSON.stringify(h.draftFor().glossary)),manual);assert.equal(h.draftFor().terminology.sourceLanguage,'en');
  h.setPrimary('B');assert.equal(h.buildTaskRequest('translate').terminology,undefined);assert.equal(h.buildTaskRequest('translate').glossary.length,0);
  h.restoreJob('legacy-B');assert.equal(h.state.primaryId,'B');assert.equal(h.buildTaskRequest('translate').terminology,undefined);assert.deepEqual(JSON.parse(JSON.stringify(h.buildTaskRequest('translate').glossary)),legacy.request.glossary);
  h.setPrimary('A');assert.deepEqual(h.buildTaskRequest('translate').terminology,savedChoice.terminology);
  h.draftFor().terminology.selections[0].meaning='Forged unrelated meaning';assert.match(h.requestError('translate'),/изменились/);assert.equal(JSON.stringify(h.state.jobs),storedBefore);
  h.restoreJob('md-A');assert.deepEqual(h.buildTaskRequest('translate').terminology,savedChoice.terminology);assert.equal(JSON.stringify(h.state.jobs),storedBefore);assert.equal(h.calls.length,0);assert.equal(h.modelCalls.length,0);
});


test('computed archival review warnings block clean downloads while retaining report and repair controls',()=>{
 const h=harness(),source=doc('A'),translation={language:'en',text:'Saved output',tableReviewDiagnostics:[{cellId:'cell-A',rule:'name',message:'Name requires review'}]},job={id:'archive-ui',status:'completed',task:'translate',documents:[source],request:{targetLanguages:['en']},results:[{id:'r',documentId:'A',clauseId:'A-1',source:source.clauses[0].text,translations:[translation]}]};
 h.state.documents=[source];h.state.primaryId='A';h.state.jobs=[job];h.state.viewJobId=job.id;h.updateExportControls();
 assert.equal(h.translationComplete(job),false);assert.equal(h.nodes.get('#export-contract').disabled,true);assert.equal(h.nodes.get('#export-contract-txt').disabled,true);assert.equal(h.nodes.get('#export-report').disabled,false);assert.equal(h.nodes.get('#translation-toolbar').hidden,false);assert.match(h.nodes.get('#contract-export-hint').textContent,/Исправьте отмеченные ячейки/);
 translation.tableReviewDiagnostics=[];h.updateExportControls();assert.equal(h.translationComplete(job),true);assert.equal(h.nodes.get('#export-contract').disabled,false);
});

test('opening a failed or cancelled translation never silently switches the configured endpoint or credential',()=>{
 const h=harness(),source=doc('A');h.state.documents=[source];
 h.state.settings={provider:'openai',baseUrl:'http://127.0.0.1:1234/v1',model:'explicit-current'};h.state.apiKey='current-session-only';
 const settings=JSON.stringify(h.state.settings);
 for(const status of ['failed','cancelled','interrupted']){
  const job={id:'old-'+status,task:'translate',status,request:request('translate',['A']),documents:[source],results:[]};job.request.settings.model='original-model';h.state.jobs=[job];h.restoreJob(job.id);
  assert.equal(JSON.stringify(h.state.settings),settings);assert.equal(h.state.apiKey,'current-session-only');assert.equal(h.state.viewJobId,job.id);assert.equal(h.state.primaryId,'A');assert.match(h.nodes.get('#history-note').textContent,/подключение модели не изменено/);assert.equal(h.calls.length,0);
 }
});


function legacyInterrupted({languages=['en','zh'],ready=true,provider='ollama'}={}){
 const source=doc('original-A'),r=request('translate',[source.id],provider);r.instructions='Original saved instructions';r.targetLanguages=languages;
 return {id:'interrupted-original',task:'translate',status:'failed',request:r,documents:[source],warnings:[],results:ready?[{id:'original-row',documentId:source.id,clauseId:source.clauses[0].id,number:'1',source:source.clauses[0].text,translations:[{language:'en',text:'1. Existing English answer'}],warnings:[],citations:[]}]:[],progress:{done:0,total:1,message:'Previous request failed'}};
}
function readyContinuation(h,job){h.state.jobs=[job];h.state.viewJobId=job.id;h.state.documents=[doc('unrelated-B')];h.state.primaryId='unrelated-B';h.state.settings=structuredClone(job.request.settings);h.resultDraft(job).allowLegacyContinuation=true;h.draftFor().instructions.translate='Must never enter continuation';h.state.languages=['de',''];}
const controlledSourceReply=(_settings,messages)=>JSON.parse(messages.at(-1).content.split('\nTranslate only currentClause.')[0]).currentClause;

test('continuation uses the saved source/request, reuses ready English and requests only missing Chinese',async()=>{
 const h=harness({execute:runCoreJob,transport:controlledSourceReply}),job=legacyInterrupted(),before=JSON.stringify(job);readyContinuation(h,job);
 h.restoreJob(job.id);assert.match(h.nodes.get('#history-note').textContent,/Для продолжения нужно явно выбрать/);
 h.state.primaryId='unrelated-B';h.state.languages=['de',''];
 h.renderTranslationContinuation();assert.match(h.nodes.get('#continuation-summary').textContent,/1 из 2; осталось 1/);
 await h.prepareContinuation();assert.equal(h.calls.length,1);assert.equal(h.state.jobs.length,2);const next=h.state.jobs[1];
 assert.equal(next.status,'completed');assert.notEqual(next.id,job.id);assert.equal(next.translationContinuation.parentJobId,job.id);assert.equal(next.request.instructions,'Original saved instructions');assert.deepEqual(JSON.parse(JSON.stringify(next.request.targetLanguages)),['en','zh']);assert.equal(next.documents[0].id,'original-A');assert.equal(next.results[0].translations[0].text,'1. Existing English answer');assert.equal(next.results[0].translations.length,2);assert.equal(next.translationCheckpoint.entries.length,2);assert.equal(next.progress.completedPairs,2);assert.equal(JSON.stringify(job),before);assert.equal(h.state.documents[0].id,'unrelated-B');
 assert.doesNotMatch(h.nodes.get('#history-note').textContent,/Для продолжения нужно явно выбрать/);assert.match(h.nodes.get('#history-note').textContent,/отдельная обработка продолжения/);
});

test('legacy reuse needs explicit choice; mismatched connection cannot create or execute a continuation',async()=>{
 const h=harness({execute:runCoreJob,transport:controlledSourceReply}),job=legacyInterrupted();readyContinuation(h,job);h.resultDraft(job).allowLegacyContinuation=false;
 h.renderTranslationContinuation();assert.equal(h.nodes.get('#continuation-legacy-label').hidden,false);assert.equal(h.nodes.get('#continue-translation').disabled,true);await h.prepareContinuation();assert.equal(h.state.jobs.length,1);assert.equal(h.calls.length,0);
 h.resultDraft(job).allowLegacyContinuation=true;h.state.settings.model='different-model';await h.prepareContinuation();assert.equal(h.state.jobs.length,1);assert.equal(h.calls.length,0);assert.match(h.nodes.get('#global-error').textContent,/Подключение отличается/);assert.equal(h.state.settings.model,'different-model');
});

test('initial save failure stops before inference and retains parent plus copied completed answers',async()=>{
 const h=harness({execute:runCoreJob,transport:controlledSourceReply,persistError:true}),job=legacyInterrupted(),before=JSON.stringify(job);readyContinuation(h,job);await h.prepareContinuation();
 assert.equal(h.calls.length,0);assert.equal(JSON.stringify(job),before);assert.equal(h.state.jobs.length,2);const next=h.state.jobs[1];assert.equal(next.status,'cancelled');assert.equal(next.results[0].translations[0].text,'1. Existing English answer');assert.equal(next.translationCheckpoint.entries.length,1);assert.match(h.state.storageError,/quota/);
});

test('awaited language checkpoint stops subsequent model calls on a failed save without losing received answer',async()=>{
 const h=harness({execute:runCoreJob,transport:controlledSourceReply,save:async snapshot=>{if(snapshot.jobs.some(j=>j.id!=='interrupted-original'&&j.results?.[0]?.translations?.length))throw Error('controlled checkpoint write failure');}}),job=legacyInterrupted({ready:false}),before=JSON.stringify(job);readyContinuation(h,job);await h.prepareContinuation();
 assert.equal(h.calls.length,1);const next=h.state.jobs[1];assert.equal(next.status,'failed');assert.equal(next.results[0].translations.length,1);assert.equal(next.translationCheckpoint.entries.length,1);assert.equal(next.progress.completedPairs,1);assert.match(next.error,/сохранить/);assert.equal(JSON.stringify(job),before);assert.ok(h.toasts.some(t=>t.includes('вкладке')));
 const portable=createProject({documents:h.state.documents,jobs:JSON.parse(JSON.stringify(h.state.jobs)),packets:[]});assert.equal(parseProject(JSON.stringify(portable)).workspace.jobs[1].results[0].translations.length,1);
});

test('connection failure preserves inherited checkpoints and zero-call finalization never invokes the transport',async()=>{
 const h=harness({execute:runCoreJob,transport:()=>{throw Error('controlled connection refused');}}),job=legacyInterrupted(),before=JSON.stringify(job);readyContinuation(h,job);await h.prepareContinuation();
 assert.equal(h.calls.length,1);assert.equal(h.state.jobs[1].status,'failed');assert.equal(h.state.jobs[1].translationCheckpoint.entries.length,1);assert.equal(h.state.jobs[1].results[0].translations.length,1);assert.equal(JSON.stringify(job),before);
 const z=harness({execute:runCoreJob,transport:()=>{throw Error('no call expected');}}),complete=legacyInterrupted({languages:['en']});readyContinuation(z,complete);z.renderTranslationContinuation();assert.equal(z.nodes.get('#continue-translation').textContent,'Завершить обработку без модели');await z.prepareContinuation();assert.equal(z.calls.length,0);assert.equal(z.state.jobs[1].status,'completed');assert.equal(z.state.jobs[1].translationCheckpoint.entries.length,1);
});

test('cloud continuation remains pending until explicit consent and never copies session credentials',async()=>{
 const h=harness({execute:runCoreJob,transport:controlledSourceReply}),job=legacyInterrupted({provider:'openrouter'});readyContinuation(h,job);h.state.apiKey='session-cloud-key';await h.prepareContinuation();
 assert.equal(h.calls.length,0);assert.equal(h.state.jobs.length,1);assert.ok(h.state.pendingCloudRun?.continuation);assert.equal(h.nodes.get('#cloud-consent').checked,false);assert.equal(h.nodes.get('#consent-run').disabled,true);assert.ok(!JSON.stringify(h.state.pendingCloudRun).includes('session-cloud-key'));assert.equal(h.state.pendingCloudRun.documents[0].id,'original-A');
 const pending=h.state.pendingCloudRun;h.state.pendingCloudRun=null;await h.executeRun(pending);assert.equal(h.calls.length,1);assert.equal(h.calls[0][0].apiKey,'session-cloud-key');assert.ok(!JSON.stringify(h.saved).includes('session-cloud-key'));
});

test('generated protected-language checkpoint survives project reload and resumes only after explicit matching connection',async()=>{
 let calls=0;const first=harness({execute:runCoreJob,transport:(settings,messages)=>{if(++calls===2)throw Error('Controlled second-language connection failure');return controlledSourceReply(settings,messages);}});
 const source=doc('protected-source'),text='1. ООО «Учебный маяк» платит 10 USD. Подпись _____.';source.text=text;source.clauses[0].text=text;
 const r=request('translate',[source.id]);r.targetLanguages=['en','zh'];first.state.documents=[source];
 await first.executeRun({requests:[r],documents:[source]});assert.equal(first.state.jobs[0].status,'failed');assert.equal(first.state.jobs[0].translationCheckpoint.entries.length,1);
 const portable=createProject({documents:first.state.documents,jobs:JSON.parse(JSON.stringify(first.state.jobs)),packets:[]}),restored=parseProject(JSON.stringify(portable)).workspace;
 const h=harness({execute:runCoreJob,transport:controlledSourceReply});h.events();h.state.documents=[];h.state.jobs=restored.jobs;const old=h.state.jobs[0],before=JSON.stringify(old);
 h.state.settings={provider:'ollama',baseUrl:'http://127.0.0.1:11435',model:'other-explicit-model'};h.restoreJob(old.id);h.renderTranslationContinuation();
 assert.equal(h.state.primaryId,null);assert.equal(h.state.settings.baseUrl,'http://127.0.0.1:11435');assert.equal(h.nodes.get('#continue-translation').disabled,true);assert.equal(h.calls.length,0);assert.equal(h.nodes.get('#continuation-legacy-label').hidden,true);
 h.state.settings=structuredClone(r.settings);h.renderTranslationContinuation();assert.equal(h.nodes.get('#continue-translation').disabled,false);assert.equal(h.calls.length,0);
 await h.nodes.get('#continue-translation').dispatch('click');assert.equal(h.calls.length,1);assert.match(h.calls[0][1].at(-1).content,/Simplified Chinese/);assert.equal(h.state.jobs[1].status,'completed');assert.equal(h.state.jobs[1].results[0].translations.length,2);assert.equal(h.state.jobs[1].results[0].translations[0].text,text);assert.equal(h.state.jobs[1].translationCheckpoint.entries.length,2);assert.equal(JSON.stringify(old),before);assert.equal(h.state.documents.length,0);
 const reopened=parseProject(JSON.stringify(createProject({documents:[],jobs:JSON.parse(JSON.stringify(h.state.jobs)),packets:[]}))).workspace;assert.equal(reopened.jobs[1].status,'completed');
});
