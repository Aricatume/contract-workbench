import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request as httpRequest} from 'node:http';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createLegalBridge} from '../bridge/http.mjs';
import {createDoclingImports} from '../bridge/docling-imports.mjs';
import {validateDoclingDocument} from '../core/document-ingestion.js';

const origin='https://synthetic.example',token='1'.repeat(64),privateKey='9'.repeat(64);
const auth={origin,authorization:'Bearer '+token};
const versions={'docling-serve':'1.40.0',docling:'2.154.0','docling-core':'2.108.0'};
const task=status=>({task_id:'bridge-owned',task_type:'convert',task_status:status,task_meta:{num_docs:1}});
const source='Товар — 100 RUB';
const doc={schema_name:'DoclingDocument',version:'1.12.0',name:'Synthetic',origin:null,body:{self_ref:'#/body',parent:null,children:[{$ref:'#/texts/0'}],content_layer:'body',name:'group',label:'unspecified'},texts:[{self_ref:'#/texts/0',parent:{$ref:'#/body'},children:[],content_layer:'body',label:'text',orig:source,text:source,prov:[]}],groups:[],tables:[],pictures:[],pages:{}};
const result={status:'success',document:{filename:'synthetic.pdf',json_content:doc},errors:[],processing_time:0.01};
const json=x=>new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});
const form=()=>{const f=new FormData();f.append('file',new Blob(['synthetic binary only']),'synthetic.pdf');f.append('options',JSON.stringify({do_ocr:false}));return f;};
async function start(t,{steps=[versions,task('success'),result],managerOptions={}}={}){
 const directory=await mkdtemp(join(tmpdir(),'cw-docling-http-'));t.after(()=>rm(directory,{recursive:true,force:true}));await writeFile(join(directory,'api-key'),privateKey,{mode:0o600});await writeFile(join(directory,'connection.json'),JSON.stringify({protocol:'contract-docling-service/1',endpoint:'http://127.0.0.1:5001',keyFile:join(directory,'api-key')}),{mode:0o600});
 const converterCalls=[];let time=0;const imports=createDoclingImports({profileDirectory:directory,clientOptions:{fetchFn:async(url,init)=>{converterCalls.push(url);const next=steps.shift();assert.ok(next,'Unexpected converter call '+url);return typeof next==='function'?next(url,init):json(next);},now:()=>time,sleepFn:async ms=>{time+=ms;},pollIntervalMs:2,drainTimeoutMs:10},...managerOptions});
 const server=createLegalBridge({origin,token,imports});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.stopCompanion());const base='http://127.0.0.1:'+server.address().port;
 const call=(path,options={})=>fetch(base+path,{...options,headers:{...auth,...options.headers}});return {base,server,imports,directory,converterCalls,call};
}

test('real HTTP companion works without a vault; capabilities never claim converter reachability or expose key',async t=>{
 const f=await start(t,{steps:[]}),response=await f.call('/companion/capabilities'),body=await response.json();assert.equal(response.status,200);assert.equal(body.protocol,'contract-companion/1');assert.deepEqual(body.capabilities,{legal:false,docling:true,terminology:false});assert.equal(body.docling.serviceReachability,'not_checked');assert.equal(body.docling.pending,null);assert.equal(JSON.stringify(body).includes(privateKey),false);assert.equal(f.converterCalls.length,0);assert.equal((await f.call('/legal/context',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,503);
});

test('new routes preserve exact Origin/Host/token gates and narrow CORS preflight',async t=>{
 const f=await start(t,{steps:[]});for(const path of ['/companion/capabilities','/documents/import','/documents/import/pending','/documents/import/drain']){
  const method=['/companion/capabilities','/documents/import/pending'].includes(path)?'GET':'POST';
  assert.equal((await f.call(path,{method,headers:{origin:'https://foreign.example'}})).status,403);assert.equal((await f.call(path,{method,headers:{authorization:''}})).status,401);
  const allowed=await f.call(path,{method:'OPTIONS',headers:{'access-control-request-method':method,'access-control-request-headers':'authorization, content-type'}});assert.equal(allowed.status,204);assert.equal(allowed.headers.get('access-control-allow-origin'),origin);
  assert.equal((await f.call(path,{method:'OPTIONS',headers:{'access-control-request-method':method,'access-control-request-headers':'x-path'}})).status,403);
 }
 const badHost=await new Promise((resolve,reject)=>{const r=httpRequest(f.base+'/companion/capabilities',{headers:{...auth,host:'attacker.example'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});r.on('error',reject);r.end();});assert.equal(badHost,403);assert.equal(f.converterCalls.length,0);
});

test('HTTP upload to controlled converter uses actual client + adapter and streams one valid terminal document',async t=>{
 const f=await start(t),response=await f.call('/documents/import',{method:'POST',body:form()});assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/application\/x-ndjson/);
 const text=await response.text(),events=text.trim().split('\n').map(JSON.parse),terminal=events.filter(e=>['result','error'].includes(e.type));assert.equal(terminal.length,1);assert.equal(terminal[0].type,'result');assert.equal(validateDoclingDocument(terminal[0].document),terminal[0].document);assert.equal(terminal[0].document.text,source);assert.ok(events.some(e=>e.type==='progress'));assert.equal(text.includes(privateKey),false);assert.equal(text.includes(f.directory),false);assert.equal(terminal[0].receipt.source.name,'synthetic.pdf');assert.equal(terminal[0].receipt.source.bytes,21);assert.equal((await f.call('/documents/import/pending').then(r=>r.json())).pending,null);
});

test('multipart forbids URL/config/extra fields, duplicate files and oversized metadata before any converter call',async t=>{
 const f=await start(t,{steps:[]});
 for(const modify of [x=>x.append('url','https://example.com/a.pdf'),x=>x.append('file',new Blob(['b']),'b.pdf'),x=>x.append('options','{}'),x=>x.set('options','x'.repeat(9000)),x=>x.set('options','{')]){const body=form();modify(body);assert.equal((await f.call('/documents/import',{method:'POST',body})).status,400);}
 const banned=form();banned.set('options',JSON.stringify({vlm_pipeline_model_api:'http://remote'}));const denied=await f.call('/documents/import',{method:'POST',body:banned});const events=(await denied.text()).trim().split('\n').map(JSON.parse);assert.equal(events.at(-1).code,'DOCLING_INPUT');assert.equal(f.converterCalls.length,0);
 const wrong=await f.call('/documents/import',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({url:'https://remote'})});assert.equal(wrong.status,400);
});

test('HTTP disconnect aborts browser import but drains converter job and never requests a fake cancel endpoint',async t=>{
 let releaseSubmit;const submitPending=new Promise(resolve=>releaseSubmit=resolve);const f=await start(t,{steps:[versions,()=>submitPending,task('success')]});const controller=new AbortController();const closed=new Promise(resolve=>f.server.once('request',(_request,response)=>response.once('close',resolve)));
 const response=await f.call('/documents/import',{method:'POST',body:form(),signal:controller.signal});const reader=response.body.getReader();const first=await reader.read();assert.match(new TextDecoder().decode(first.value),/uploading/);controller.abort();await reader.cancel().catch(()=>{});await closed;
 releaseSubmit(json(task('pending')));
 for(let n=0;n<100&&f.imports.pending();n++)await new Promise(r=>setTimeout(r,5));
 assert.equal(f.imports.pending(),null);assert.deepEqual(f.converterCalls.map(u=>new URL(u).pathname),['/version','/v1/convert/file/async','/v1/status/poll/bridge-owned']);assert.equal(JSON.parse(await readFile(join(f.directory,'import-pending.json'),'utf8')).pending,null);
});

test('second HTTP import is rejected while first is running; unsupported body drain cannot supply foreign IDs',async t=>{
 let release;const wait=new Promise(r=>release=r);const f=await start(t,{steps:[versions,()=>wait,result]});const response=await f.call('/documents/import',{method:'POST',body:form()});assert.equal((await f.call('/documents/import',{method:'POST',body:form()})).status,409);release(json(task('success')));await response.text();
 assert.equal((await f.call('/documents/import/drain',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jobId:'foreign'})})).status,400);assert.equal((await f.call('/documents/import/drain',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,200);
});
