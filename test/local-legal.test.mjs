import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {fetchLocalLegalContext,validateLocalLegalSettings} from '../src/local-legal.js';
import {evaluateCorpus,today} from '../src/legal-runtime/corpus.js';
import {createProject,exportProject,parseProject} from '../src/project.js';

const token='a'.repeat(64),baseUrl='http://127.0.0.1:4381',asOf='2026-11-28';
const snapshot=JSON.parse(await fs.readFile(new URL('../public/legal-snapshot.json',import.meta.url),'utf8'));
const request={task:'compliance',jurisdiction:'RU',asOf};
const nativeDate=Date;let serial=0;
function clock(t){globalThis.Date=class extends nativeDate{constructor(...args){super(...(args.length?args:['2026-11-28T12:00:00Z']));}static now(){return new nativeDate('2026-11-28T12:00:00Z').valueOf();}};t.after(()=>{globalThis.Date=nativeDate;});}
function envelope(query=request){return {protocol:'contract-legal-bridge/1',request:{...query},verifiedAt:'2026-11-28T12:00:00.000Z',context:evaluateCorpus(snapshot.corpus,query)};}
function json(value,options={}){return new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json'},...options});}
async function sourceModule(t,fetchFn){clock(t);const prior=globalThis.fetch;globalThis.fetch=fetchFn;t.after(()=>{globalThis.fetch=prior;});return import(`../src/legal.js?local-test=${++serial}`);}

test('local transport sends exactly the allowed request with bound Bearer, no cookies or redirects',async t=>{
  clock(t);let calls=0;
  const context=await fetchLocalLegalContext({baseUrl,token},{...request,contract:'MUST NOT SEND',dealFacts:{amount:'123'},path:'/private'},{fetchFn:async(url,options)=>{
    calls++;assert.equal(url,baseUrl+'/legal/context');assert.equal(options.method,'POST');assert.deepEqual(JSON.parse(options.body),request);assert.equal(options.headers.Authorization,'Bearer '+token);assert.equal(options.headers['Content-Type'],'application/json');assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');assert.equal(options.referrerPolicy,'no-referrer');assert.equal(options.mode,'cors');return json(envelope());
  }});
  assert.equal(calls,1);assert.equal(context.ready,true);assert.equal(context.legalSource.mode,'local');assert.equal(context.legalSource.corpusVersion,snapshot.corpus.corpusVersion);assert.ok(!JSON.stringify(context).includes(token));
});
test('local transport rejects non-loopback addresses, URL credentials, paths and invalid tokens before fetching',async t=>{
  clock(t);let calls=0;const fetchFn=async()=>{calls++;throw Error('unexpected');};
  for(const invalid of ['https://example.com','http://192.168.1.2:4381','http://127.0.0.1:4381/extra','http://user:password@127.0.0.1:4381','http://localhost:4381?token=secret','http://localhost:4381#secret','file:///tmp'])await assert.rejects(fetchLocalLegalContext({baseUrl:invalid,token},request,{fetchFn}));
  for(const invalid of ['', 'bad', 'x'.repeat(64),'a'.repeat(65)])assert.throws(()=>validateLocalLegalSettings({baseUrl,token:invalid}));
  for(const invalid of [{...request,asOf:'2026-11-27'},{...request,jurisdiction:'CN'},{...request,task:'translate'}])await assert.rejects(fetchLocalLegalContext({baseUrl,token},invalid,{fetchFn}));assert.equal(calls,0);assert.equal(today(),asOf);
});
test('HTTP errors never echo untrusted server text or credentials and never retry another source',async t=>{
  clock(t);for(const status of [400,401,403,503,500]){let calls=0;await assert.rejects(fetchLocalLegalContext({baseUrl,token},request,{fetchFn:async()=>{calls++;return json({error:'echo '+token},{status});}}),error=>{assert.ok(!error.message.includes(token));assert.match(error.message,/снимок не подставлялся/);return true;});assert.equal(calls,1);}
});
test('stream size is bounded even without Content-Length and dishonest envelopes are rejected',async t=>{
  clock(t);
  for(const value of [json(envelope(),{headers:{'content-length':'2000001'}}),new Response(' '.repeat(2_000_001))])await assert.rejects(fetchLocalLegalContext({baseUrl,token},request,{fetchFn:async()=>value}),/2 МБ/);
  const mutations=[p=>p.protocol='wrong',p=>p.request.task='codes',p=>p.request.extra=true,p=>p.verifiedAt='not-a-date',p=>p.verifiedAt='2026-02-30T12:00:00.000Z',p=>p.context.asOf='2026-11-27',p=>p.context.atoms[0].text='',p=>p.context.coverage[0].atomIds.push('absent')];
  for(const mutate of mutations){const value=envelope();mutate(value);const result=await fetchLocalLegalContext({baseUrl,token},request,{fetchFn:async()=>json(value)}).catch(error=>error);assert.ok(result instanceof Error||result.ready===false);}
});
test('a valid unavailable context stays unavailable despite HTTP 200',async t=>{
  clock(t);const value=envelope();value.context={...value.context,ready:false,atoms:[],rules:[],coverage:[],warnings:['Покрытие отозвано']};
  const result=await fetchLocalLegalContext({baseUrl,token},request,{fetchFn:async()=>json(value)});assert.equal(result.ready,false);assert.deepEqual(result.atoms,[]);assert.match(result.warnings.join(' '),/отозвано/);
});
test('choosing local is offline until configured; every legal context request is fresh, no snapshot fallback',async t=>{
  let calls=0;const mod=await sourceModule(t,async(url,options)=>{calls++;assert.equal(url,baseUrl+'/legal/context');return json(envelope(JSON.parse(options.body)));});
  assert.equal(mod.getLegalSource().mode,'published');mod.selectLegalSource('local');assert.equal(calls,0);await assert.rejects(mod.loadLegalContext('codes'),/Подключите/);assert.equal(calls,0);
  mod.configureLocalLegalSource({baseUrl,token});assert.equal(calls,0);await mod.loadLegalContext('compliance');await mod.loadLegalContext('codes');assert.equal(calls,2);assert.ok(!JSON.stringify(mod.getLegalSource()).includes(token));
  globalThis.fetch=async()=>{calls++;throw Error('controlled offline');};await assert.rejects(mod.loadLegalContext('codes'),/не подставлялся/);assert.equal(calls,3);assert.equal(mod.getLegalSource().mode,'local');
});
test('switching source aborts old local requests, and stale results cannot be returned as the new source',async t=>{
  let release,observedSignal;const mod=await sourceModule(t,async(_url,options)=>{observedSignal=options.signal;return new Promise(resolve=>{release=resolve;});});
  mod.configureLocalLegalSource({baseUrl,token});const pending=mod.loadLegalContext('compliance');await Promise.resolve();mod.selectLegalSource('published');assert.equal(observedSignal.aborted,true);assert.equal(mod.getLegalSource().configured,false);release(json(envelope()));await assert.rejects(pending,error=>error.name==='AbortError');assert.equal(mod.getLegalSource().mode,'published');
});
test('changing endpoint aborts the old request and binds the new token only to the new endpoint',async t=>{
  let release;const calls=[];const mod=await sourceModule(t,async(url,options)=>{calls.push({url,options});if(calls.length===1)return new Promise(resolve=>{release=resolve;});return json(envelope());});
  mod.configureLocalLegalSource({baseUrl,token});const pending=mod.loadLegalContext('compliance');await Promise.resolve();mod.configureLocalLegalSource({baseUrl:'http://localhost:4390',token:'b'.repeat(64)});release(json(envelope()));await assert.rejects(pending,error=>error.name==='AbortError');await mod.loadLegalContext('compliance');assert.equal(calls.length,2);assert.equal(calls[1].url,'http://localhost:4390/legal/context');assert.equal(calls[1].options.headers.Authorization,'Bearer '+'b'.repeat(64));
});
test('an in-flight published snapshot cannot overwrite a later local source selection',async t=>{
  let release;const priorDocument=globalThis.document;globalThis.document={baseURI:'https://example.test/'};t.after(()=>{globalThis.document=priorDocument;});
  const mod=await sourceModule(t,async()=>new Promise(resolve=>{release=resolve;}));
  const pending=mod.loadLegalContext('compliance');await Promise.resolve();mod.configureLocalLegalSource({baseUrl,token});release(new Response('{}'));
  await assert.rejects(pending,error=>error.name==='AbortError');assert.equal(mod.getLegalSource().mode,'local');assert.equal(mod.getLegalSource().configured,true);
});
test('unavailable published source keeps unverified-phase metadata valid for failed-job project export',async t=>{
  const priorDocument=globalThis.document;globalThis.document={baseURI:'https://example.test/'};t.after(()=>{globalThis.document=priorDocument;});
  const mod=await sourceModule(t,async()=>new Response('{}'));const context=await mod.loadLegalContext('compliance');assert.equal(context.ready,false);assert.deepEqual(context.legalSource,{mode:'published'});
  const doc={id:'d',name:'Synthetic.txt',clauses:[{id:'c',number:'1',text:'1. Учебный текст.'}]};const workspace={documents:[doc],jobs:[{id:'j',task:'compliance',status:'failed',request:{documentIds:['d']},documents:[doc],results:[],legalSource:context.legalSource}],packets:[]};
  const file=exportProject(workspace);assert.deepEqual(parseProject(await file.blob.text()).workspace.jobs[0].legalSource,{mode:'published'});
});
test('provenance survives real project serialization without adding connection credentials',async t=>{
  clock(t);const context=await fetchLocalLegalContext({baseUrl,token},request,{fetchFn:async()=>json(envelope())});
  const doc={id:'d',name:'Synthetic.txt',text:'1. Учебный текст.',clauses:[{id:'c',number:'1',text:'1. Учебный текст.'}]};
  const job={id:'j',task:'compliance',status:'completed',request:{task:'compliance',documentIds:['d'],jurisdiction:'RU',dealFacts:{}},documents:[doc],results:[],legalSource:context.legalSource};
  const project=createProject({documents:[doc],jobs:[job],packets:[]});const output=await exportProject(project);const text=await output.blob.text();assert.ok(!text.includes(token));assert.deepEqual(parseProject(text).workspace.jobs[0].legalSource,context.legalSource);
});
test('local response rejects version metadata that project provenance cannot store',async t=>{
  clock(t);const response=envelope();response.context.corpusVersion='v'.repeat(201);
  await assert.rejects(fetchLocalLegalContext({baseUrl,token},request,{fetchFn:async()=>json(response)}),/контекст.*не прошёл проверку/);
});
