import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,readdir,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createDoclingImports} from '../bridge/docling-imports.mjs';
import {validateDoclingDocument} from '../core/document-ingestion.js';
const key='7'.repeat(64),endpoint='http://127.0.0.1:5001',hash=x=>createHash('sha256').update(x).digest('hex');
const file={bytes:Buffer.from('synthetic PDF binary fixture only'),filename:'synthetic.pdf'};
const versions={'docling-serve':'1.40.0',docling:'2.154.0','docling-core':'2.108.0'};
const task=(status='pending')=>({task_id:'owned-job',task_type:'convert',task_status:status,task_meta:{num_docs:1}});
const rawDoc=()=>({schema_name:'DoclingDocument',version:'1.12.0',name:'Synthetic',origin:null,body:{self_ref:'#/body',parent:null,children:[{$ref:'#/texts/0'}],content_layer:'body',name:'group',label:'unspecified'},texts:[{self_ref:'#/texts/0',parent:{$ref:'#/body'},children:[],content_layer:'body',label:'text',orig:'Товар A — 100 RUB',text:'Товар A — 100 RUB',prov:[]}],groups:[],tables:[],pictures:[],pages:{}});
const result=()=>({status:'success',document:{filename:file.filename,json_content:rawDoc()},errors:[],processing_time:0.01});
const json=x=>new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});
async function profile(t){const dir=await mkdtemp(join(tmpdir(),'cw-docling-client-'));t.after(()=>rm(dir,{recursive:true,force:true}));await writeFile(join(dir,'api-key'),key,{mode:0o600});await writeFile(join(dir,'connection.json'),JSON.stringify({protocol:'contract-docling-service/1',endpoint,keyFile:join(dir,'api-key'),versions:{serve:'1.40.0',docling:'2.154.0',core:'2.108.0'}}),{mode:0o600});return dir;}
function scripted(profileDirectory,steps,extra={}){let time=0;const calls=[];const manager=createDoclingImports({profileDirectory,clientOptions:{fetchFn:async(url,init)=>{calls.push({url,init});const next=steps.shift();assert.ok(next,'unexpected request '+url);return typeof next==='function'?next(url,init):json(next);},now:()=>time,sleepFn:async ms=>{time+=ms;},pollIntervalMs:2,timeoutMs:30,drainTimeoutMs:5},...extra});return {manager,calls};}

test('full client plus actual adapter archives exact source/raw and returns replay-valid document without private key/path',async t=>{
  const dir=await profile(t);const wire=JSON.stringify(result())+'\n';
  const {manager,calls}=scripted(dir,[versions,task('success'),()=>new Response(wire,{headers:{'content-type':'application/json'}})]);t.after(()=>manager.close());
  const out=await manager.convert(file);assert.equal(validateDoclingDocument(out.document),out.document);assert.equal(out.receipt.source.sha256,hash(file.bytes));assert.equal(out.receipt.rawResultSha256,hash(wire));
  const archive=join(dir,'imports',out.receipt.archiveId);assert.deepEqual(await readFile(join(archive,'source.bin')),file.bytes);assert.equal(await readFile(join(archive,'result.json'),'utf8'),wire);assert.equal((await stat(join(archive,'result.json'))).mode&0o777,0o600);
  assert.equal(JSON.stringify(out).includes(key),false);assert.equal(JSON.stringify(out).includes(dir),false);assert.equal(manager.pending(),null);assert.equal(JSON.parse(await readFile(join(dir,'import-pending.json'),'utf8')).pending,null);assert.equal(calls.length,3);
});

test('durable unknown receipt precedes any converter call and both profile/key and source are bound',async t=>{
  const dir=await profile(t);const {manager}=scripted(dir,[async()=>{const receipt=JSON.parse(await readFile(join(dir,'import-pending.json'),'utf8'));assert.equal(receipt.pending.submissionUncertain,true);assert.equal(receipt.pending.source.sha256,hash(file.bytes));assert.equal(receipt.binding,hash(endpoint+'\n'+key));return json(versions);},task('success'),result()]);t.after(()=>manager.close());await manager.convert(file);
});

test('known cancelled job survives supervisor restart and drains without reupload',async t=>{
  const dir=await profile(t),controller=new AbortController();const a=scripted(dir,[versions,()=>{controller.abort();return json(task());},task('started'),task('started'),task('started')]);
  await assert.rejects(a.manager.convert({...file,signal:controller.signal}),e=>e.code==='DOCLING_DRAIN_TIMEOUT');assert.deepEqual(a.manager.pending(),{jobId:'owned-job',mayStillBeRunning:true});await a.manager.close();
  const b=scripted(dir,[task('success')]);t.after(()=>b.manager.close());assert.equal(b.manager.pending().jobId,'owned-job');await assert.rejects(b.manager.convert(file),e=>e.code==='DOCLING_PENDING_JOB');assert.equal(b.calls.length,0);assert.equal((await b.manager.drain()).drained,true);assert.equal(b.calls.length,1);assert.ok(b.calls[0].url.endsWith('/v1/status/poll/owned-job'));assert.equal(b.manager.pending(),null);
});

test('lost receipt survives restart and cannot be cleared by timeout or drain with no known id',async t=>{
  const dir=await profile(t);const a=scripted(dir,[versions,()=>{throw Error('lost POST');}]);await assert.rejects(a.manager.convert(file),e=>e.submissionUncertain===true);await a.manager.close();
  const b=scripted(dir,[]);t.after(()=>b.manager.close());await assert.rejects(b.manager.convert(file),e=>e.code==='DOCLING_PENDING_JOB');await assert.rejects(b.manager.drain(),e=>e.code==='DOCLING_PENDING_JOB');assert.equal(b.manager.pending().submissionUncertain,true);assert.equal(b.calls.length,0);
});

test('definitive converter rejection clears pre-submit durable latch',async t=>{
  const dir=await profile(t);const {manager}=scripted(dir,[versions,()=>new Response('{}',{status:401,headers:{'content-type':'application/json'}})]);t.after(()=>manager.close());await assert.rejects(manager.convert(file),e=>e.code==='DOCLING_HTTP');assert.equal(manager.pending(),null);
});

test('adapter rejects unsupported native content without fallback while preserving original raw archive',async t=>{
  const dir=await profile(t),bad=result();bad.document.json_content.pictures=[{self_ref:'#/pictures/0'}];const {manager}=scripted(dir,[versions,task('success'),bad]);t.after(()=>manager.close());
  await assert.rejects(manager.convert(file),e=>{assert.equal(e.code,'DOCLING_UNSUPPORTED');assert.match(e.message,/pictures/);assert.ok(e.receipt.archiveId);return true;});assert.equal(manager.pending(),null);const names=await readdir(join(dir,'imports'));assert.equal(names.length,1);assert.deepEqual(JSON.parse(await readFile(join(dir,'imports',names[0],'result.json'),'utf8')),bad);
});

test('corrupt/missing receipt state and service identity changes fail closed; live profile lock prevents double submission',async t=>{
  const dir=await profile(t),a=scripted(dir,[]);assert.throws(()=>scripted(dir,[]),e=>e.code==='DOCLING_PROFILE_LOCKED');await a.manager.close();
  for(const receipt of ['{',JSON.stringify({protocol:'contract-docling-pending/1',binding:hash(endpoint+'\n'+key),updatedAt:new Date().toISOString()}),JSON.stringify({protocol:'contract-docling-pending/1',binding:'x'.repeat(64),pending:null,updatedAt:new Date().toISOString()})]){await writeFile(join(dir,'import-pending.json'),receipt);assert.throws(()=>scripted(dir,[]),e=>e.code==='DOCLING_PENDING_INVALID');}
});

test('no DOCX/remote URL/unknown option submission; capabilities do not expose private profile',async t=>{
  const dir=await profile(t),{manager,calls}=scripted(dir,[]);t.after(()=>manager.close());for(const input of [{...file,filename:'old.docx'},{...file,filename:'http://host/x.pdf'},{...file,options:{url:'https://host'}}])await assert.rejects(manager.convert(input));assert.equal(calls.length,0);assert.equal(manager.capabilities().serviceReachability,'not_checked');assert.equal(JSON.stringify(manager.capabilities()).includes(key),false);assert.equal(JSON.stringify(manager.capabilities()).includes(dir),false);
});


test('cancelled lost submission persists uncertainty through close and restart without any automatic new request',async t=>{
  const dir=await profile(t),controller=new AbortController();const a=scripted(dir,[versions,()=>{controller.abort();throw Error('lost receipt');}]);
  await assert.rejects(a.manager.convert({...file,signal:controller.signal}),e=>e.submissionUncertain===true);await a.manager.close();
  const pending=JSON.parse(await readFile(join(dir,'import-pending.json'),'utf8'));assert.equal(pending.pending.submissionUncertain,true);
  const b=scripted(dir,[]);t.after(()=>b.manager.close());await assert.rejects(b.manager.convert(file),e=>e.code==='DOCLING_PENDING_JOB');await assert.rejects(b.manager.drain(),e=>e.code==='DOCLING_PENDING_JOB');assert.equal(b.calls.length,0);
});

test('close aborts only owned import and awaits its drain before releasing the profile lock',async t=>{
  const dir=await profile(t);let accept;const receipt=new Promise(resolve=>accept=resolve),a=scripted(dir,[versions,()=>receipt,task('success')]);
  const running=a.manager.convert(file);const rejected=assert.rejects(running,e=>e.code==='DOCLING_CANCELLED');
  for(let n=0;n<50&&a.calls.length<2;n++)await new Promise(r=>setTimeout(r,1));assert.equal(a.calls.length,2);
  let closed=false;const closing=a.manager.close().then(()=>closed=true);await Promise.resolve();assert.equal(closed,false);assert.throws(()=>scripted(dir,[]),e=>e.code==='DOCLING_PROFILE_LOCKED');
  accept(json(task('pending')));await rejected;await closing;assert.equal(closed,true);assert.equal(a.manager.pending(),null);
  const b=scripted(dir,[]);await b.manager.close();
});
