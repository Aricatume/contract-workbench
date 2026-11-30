import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createDoclingClient,normalizeDoclingOptions,DOCLING_LIMITS} from '../bridge/docling-client.mjs';

const key='private-fixture-key-not-a-real-credential';
const file={bytes:new TextEncoder().encode('synthetic document only'),filename:'учебный договор.pdf'};
const versions={'docling-serve':'1.40.0','docling-jobkit':'3.10.0',docling:'2.154.0','docling-core':'2.108.0','docling-ibm-models':'4.0.5','docling-parse':'7.28.0'};
const task=(status='pending',extra={})=>({task_id:'owned-1',task_type:'convert',task_status:status,task_meta:{num_docs:1,num_processed:status==='success'?1:0},...extra});
const result=(status='success')=>({status,document:{filename:file.filename,json_content:{schema_name:'DoclingDocument',version:'1.11.0',texts:[]}},errors:[],processing_time:0.01});
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixture(steps,{clock:initial=0,...settings}={}){
  let clock=initial;const calls=[],progress=[];
  const fetchFn=async(url,init)=>{calls.push({url,init});const next=steps.shift();assert.ok(next,`unexpected request ${url}`);if(typeof next==='function')return next(url,init);return json(next);};
  const client=createDoclingClient({apiKey:key,fetchFn,now:()=>clock,sleepFn:async ms=>{clock+=ms;},pollIntervalMs:2,timeoutMs:100,drainTimeoutMs:10,...settings});
  return {client,calls,progress,advance:ms=>clock+=ms,convert:extra=>client.convertFile({...file,onProgress:update=>progress.push(update),...extra})};
}
async function rejectCode(promise,code,extra={}){await assert.rejects(promise,cause=>{assert.equal(cause.code,code);for(const [name,value] of Object.entries(extra))assert.deepEqual(cause[name],value);return true;});}

test('file-only multipart contract, private header, exact source and raw UTF-8 result provenance',async()=>{
  const raw=JSON.stringify(result()).replace('"texts":[]','"texts":[],"origin":{"binary_hash":18446744073709551615}')+'\n';
  const f=fixture([versions,async(_url,{body})=>{
    assert.ok(body instanceof FormData);assert.deepEqual(body.getAll('to_formats'),['json']);
    assert.equal(body.get('target_type'),'inbody');assert.equal(body.get('image_export_mode'),'placeholder');assert.equal(body.get('include_images'),'false');
    assert.equal(body.get('pipeline'),'standard');assert.deepEqual(body.getAll('ocr_lang'),['ru','zh-Hans']);
    const uploaded=body.getAll('files');assert.equal(uploaded.length,1);assert.equal(uploaded[0].name,file.filename);assert.deepEqual(new Uint8Array(await uploaded[0].arrayBuffer()),file.bytes);
    for(const forbidden of ['url','sources','path','callbacks','ocr_custom_config','vlm_pipeline_model_api'])assert.equal(body.has(forbidden),false);
    return json(task());
  },task('started'),task('success'),()=>new Response(raw,{headers:{'content-type':'application/json; charset=utf-8'}})]);
  const out=await f.convert({options:{pipeline:'standard',ocr_lang:['ru','zh-Hans']}});
  assert.equal(out.source.sha256,sha(file.bytes));assert.equal(out.source.bytes,file.bytes.length);assert.deepEqual(out.engine.versions,versions);
  assert.equal(out.rawResultText,raw);assert.equal(out.rawResultSha256,sha(Buffer.from(raw)));assert.match(out.rawResultText,/18446744073709551615/);
  assert.equal(out.result.document.json_content.origin.binary_hash,18446744073709552000); // Parsed number is explicitly NOT raw proof.
  assert.equal(out.protocol,'contract-docling-client/1');assert.equal(f.client.pending(),null);
  assert.deepEqual(f.calls.map(c=>new URL(c.url).pathname),['/version','/v1/convert/file/async','/v1/status/poll/owned-1','/v1/status/poll/owned-1','/v1/result/owned-1']);
  for(const {init} of f.calls){assert.equal(init.headers['X-Api-Key'],key);assert.equal(init.redirect,'error');assert.equal(init.credentials,'omit');assert.equal(init.cache,'no-store');}
  assert.equal(JSON.stringify({out,progress:f.progress}).includes(key),false);
});

test('partial_success remains explicit and is not upgraded to complete conversion',async()=>{
  const f=fixture([versions,task('partial_success'),result('partial_success')]);const out=await f.convert();
  assert.equal(out.job.status,'partial_success');assert.equal(out.result.status,'partial_success');assert.match(f.progress.at(-1).message,/частично/);
});

test('finite options prohibit remote/model/config/page-range inputs and invalid types before any request',async()=>{
  const invalid=[{sources:['https://example.com']},{callbacks:[]},{page_range:[2,3]},{ocr_custom_config:{}},{pipeline:'vlm'},{pipeline:'asr'},{pipeline:'native'},{ocr_preset:'tesseract_cli'},{pdf_backend:'dlparse_v4'},{do_ocr:'true'},{force_ocr:true,do_ocr:false},{document_timeout:NaN},{document_timeout:Infinity},{document_timeout:601},{document_timeout:0},{ocr_lang:[]},{ocr_lang:['mul','en']},{ocr_lang:['en','EN']},{ocr_lang:['../../x']}];
  for(const options of invalid){const f=fixture([]);await rejectCode(f.convert({options}),'DOCLING_INPUT');assert.equal(f.calls.length,0);}
  assert.equal(normalizeDoclingOptions({document_timeout:1}).document_timeout,1);
});

test('only loopback origins without credentials, paths or queries are accepted',()=>{
  for(const baseUrl of ['https://example.com','http://192.168.1.2:5001','http://127.0.0.1.evil.test','file:///tmp/x','http://x@y@localhost:5001','http://localhost:5001/api','http://localhost:5001/?x=1','http://localhost:5001/#x'])assert.throws(()=>createDoclingClient({baseUrl,apiKey:key}),{code:'DOCLING_SETTINGS'});
  for(const baseUrl of ['http://127.0.0.1:5001','http://localhost:5001/','http://[::1]:5001'])assert.ok(createDoclingClient({baseUrl,apiKey:key}));
  for(const apiKey of ['',null,'x\r\ny'])assert.throws(()=>createDoclingClient({apiKey}),{code:'DOCLING_SETTINGS'});
});

test('filename and input bytes are bounded before network, no filesystem sources',async()=>{
  for(const input of [{bytes:new Uint8Array()}, {bytes:new Uint8Array(DOCLING_LIMITS.inputBytes+1)}, {bytes:'/private/file.pdf'},{filename:'../x.pdf'},{filename:'/tmp/x.pdf'},{filename:'x.exe'},{filename:'x\n.pdf'}]){
    const f=fixture([]);await rejectCode(f.convert(input),'DOCLING_INPUT');assert.equal(f.calls.length,0);
  }
});

test('actual unsupported or missing version blocks upload',async()=>{
  for(const version of [{...versions,'docling-serve':'1.41.0'},{'docling-serve':'1.40.0'}]){const f=fixture([version]);await assert.rejects(f.convert(),e=>['DOCLING_VERSION','DOCLING_PROTOCOL'].includes(e.code));assert.equal(f.calls.length,1);assert.equal(f.client.pending(),null);}
});

test('already aborted never submits; cancellation while reading version has no unknown submission',async()=>{
  const controller=new AbortController();controller.abort();const a=fixture([]);await rejectCode(a.convert({signal:controller.signal}),'DOCLING_CANCELLED');assert.equal(a.calls.length,0);
  const c=new AbortController();const b=fixture([()=>{c.abort();return json(versions);}]);await rejectCode(b.convert({signal:c.signal}),'DOCLING_CANCELLED');assert.equal(b.calls.length,1);assert.equal(b.client.pending(),null);
});

test('cancel during POST obtains receipt, drains owned job and discards result; no fake cancellation endpoint',async()=>{
  const controller=new AbortController();const f=fixture([versions,(_url,init)=>{controller.abort();assert.equal(init.signal.aborted,false);return json(task());},task('started'),task('success')]);
  await rejectCode(f.convert({signal:controller.signal}),'DOCLING_CANCELLED',{jobId:'owned-1',drained:true,mayStillBeRunning:false});
  assert.ok(f.progress.some(p=>p.phase==='cancellation_pending'));assert.equal(f.client.pending(),null);assert.equal(f.calls.some(c=>c.url.includes('/result/')||c.url.includes('/cancel')),false);
});

test('drain timeout latches owned job across attempts and only confirmed terminal status releases it',async()=>{
  const controller=new AbortController();const steps=[versions,()=>{controller.abort();return json(task());},task('started'),task('started'),task('started')];
  const f=fixture(steps,{drainTimeoutMs:5});await rejectCode(f.convert({signal:controller.signal}),'DOCLING_DRAIN_TIMEOUT',{undrainedJobId:'owned-1',mayStillBeRunning:true});
  assert.equal(f.client.pending().undrainedJobId,'owned-1');const before=f.calls.length;await rejectCode(f.convert(),'DOCLING_PENDING_JOB');assert.equal(f.calls.length,before);
  steps.push(task('failure'));assert.deepEqual(await f.client.drainPending(),{drained:true,jobId:'owned-1',status:'failure'});assert.equal(f.client.pending(),null);
  steps.push(versions,task('success'),result());assert.equal((await f.convert()).job.status,'success');
});

test('one poll timeout/error cannot clear an owned job receipt',async()=>{
  const steps=[versions,task(),()=>{throw Error('network failed with '+key);},task('started'),task('started'),task('started')];const f=fixture(steps,{drainTimeoutMs:5});
  await rejectCode(f.convert(),'DOCLING_DRAIN_TIMEOUT',{undrainedJobId:'owned-1'});assert.equal(f.client.pending().mayStillBeRunning,true);
  steps.push(()=>{throw Error('still down');},task('success'));assert.equal((await f.client.drainPending()).drained,true);
});

test('lost submit response and 5xx latch unknown submission, definitive 4xx does not',async()=>{
  for(const response of [()=>{throw Error(key);},()=>json({error:key},500),()=>new Response('{"task_id":',{headers:{'content-type':'application/json'}})]){
    const f=fixture([versions,response]);await assert.rejects(f.convert(),e=>{assert.equal(e.submissionUncertain,true);assert.equal(e.message.includes(key),false);return true;});
    await rejectCode(f.convert(),'DOCLING_PENDING_JOB');await rejectCode(f.client.drainPending(),'DOCLING_PENDING_JOB');assert.equal(f.calls.length,2);
  }
  for(const status of [400,401,403,404,405,413,415,422,429]){const f=fixture([versions,()=>json({error:key},status)]);await rejectCode(f.convert(),'DOCLING_HTTP',{httpStatus:status});assert.equal(f.client.pending(),null);}
});

test('bounded overall deadline drains without fetching result',async()=>{
  const f=fixture([versions,task('started'),task('success')],{timeoutMs:2,pollIntervalMs:2});
  await rejectCode(f.convert(),'DOCLING_TIMEOUT',{jobId:'owned-1',drained:true,mayStillBeRunning:false});assert.equal(f.calls.length,3);assert.equal(f.client.pending(),null);
});

test('request timeout before upload does not claim a submitted task',async()=>{
  const f=fixture([()=>new Promise(()=>{})],{requestTimeoutMs:3});await rejectCode(f.convert(),'DOCLING_REQUEST_TIMEOUT');assert.equal(f.client.pending(),null);assert.equal(f.calls.length,1);
});

test('submission timeout is uncertain and cannot be reset by calling drain without a receipt',async()=>{
  const f=fixture([versions,()=>new Promise(()=>{})],{requestTimeoutMs:3});await rejectCode(f.convert(),'DOCLING_REQUEST_TIMEOUT',{submissionUncertain:true,mayStillBeRunning:true});await rejectCode(f.client.drainPending(),'DOCLING_PENDING_JOB');
});

test('terminal failure/skipped is not fetched and does not latch; untrusted errors are not echoed',async()=>{
  for(const status of ['failure','skipped']){const f=fixture([versions,task(status,{error_message:key})]);await rejectCode(f.convert(),'DOCLING_CONVERSION_FAILED',{terminalStatus:status,mayStillBeRunning:false});assert.equal(f.calls.length,2);assert.equal(f.client.pending(),null);assert.equal(JSON.stringify(f.progress).includes(key),false);}
});

test('wrong status ID is rejected; original owned ID is used for subsequent drain',async()=>{
  const f=fixture([versions,task(),task('success',{task_id:'foreign-job'}),task('success')]);await rejectCode(f.convert(),'DOCLING_PROTOCOL',{jobId:'owned-1',drained:true});assert.ok(f.calls.slice(2).every(c=>c.url.endsWith('/owned-1')));assert.equal(f.client.pending(),null);
});

test('invalid accepted receipt with known ID keeps a recoverable latch',async()=>{
  const steps=[versions,task('pending',{task_type:'chunk'})];const f=fixture(steps);await rejectCode(f.convert(),'DOCLING_PROTOCOL',{undrainedJobId:'owned-1'});steps.push(task('success'));assert.equal((await f.client.drainPending()).drained,true);
});

test('final raw response rejects invalid UTF-8, oversized length/stream and ZIP/remote shapes',async()=>{
  const bad=[
    ()=>new Response(new Uint8Array([0xff]),{headers:{'content-type':'application/json'}}),
    ()=>new Response('{}',{headers:{'content-type':'application/json','content-length':String(DOCLING_LIMITS.responseBytes+1)}}),
    ()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(DOCLING_LIMITS.responseBytes));c.enqueue(new Uint8Array(1));c.close();}}),{headers:{'content-type':'application/json'}}),
    ()=>new Response('zip',{headers:{'content-type':'application/zip'}}),
    ()=>json({url:'https://elsewhere.test/result'})
  ];
  for(const response of bad){const f=fixture([versions,task('success'),response]);await assert.rejects(f.convert(),e=>['DOCLING_PROTOCOL','DOCLING_RESPONSE_LIMIT'].includes(e.code));assert.equal(f.client.pending(),null);assert.equal(f.calls.length,3);}
});

test('cancellation after terminal status discards arriving result without claiming server stopped',async()=>{
  const controller=new AbortController();const f=fixture([versions,task('success'),()=>{controller.abort();return json(result());}]);
  await rejectCode(f.convert({signal:controller.signal}),'DOCLING_CANCELLED',{drained:true,mayStillBeRunning:false});assert.equal(f.client.pending(),null);assert.equal(f.progress.some(p=>p.phase==='complete'),false);
});

test('single owned conversion, callback failure cannot break draining',async()=>{
  let release;const controller=new AbortController();const f=fixture([()=>new Promise(resolve=>{release=()=>resolve(json(versions));}),()=>{controller.abort();return json(task());},task('success')]);
  const running=f.convert({signal:controller.signal,onProgress:()=>{throw Error('UI gone');}});await rejectCode(f.convert(),'DOCLING_BUSY');await rejectCode(f.client.drainPending(),'DOCLING_BUSY');release();await rejectCode(running,'DOCLING_CANCELLED',{drained:true});
});


test('drain stops immediately on forgotten status 404/410 and retains the owned receipt without resubmission',async()=>{
  for(const status of [404,410]){
    const controller=new AbortController();const steps=[versions,()=>{controller.abort();return json(task());},()=>json({error:'expired'},status)];const f=fixture(steps);
    await rejectCode(f.convert({signal:controller.signal}),'DOCLING_STATUS_UNKNOWN',{undrainedJobId:'owned-1',mayStillBeRunning:true,httpStatus:status});
    assert.equal(f.calls.length,3);assert.equal(f.client.pending().undrainedJobId,'owned-1');await rejectCode(f.convert(),'DOCLING_PENDING_JOB');assert.equal(f.calls.length,3);
    steps.push(()=>json({error:'expired'},status));await rejectCode(f.client.drainPending(),'DOCLING_STATUS_UNKNOWN',{undrainedJobId:'owned-1',mayStillBeRunning:true});assert.equal(f.calls.length,4);assert.equal(f.client.pending().undrainedJobId,'owned-1');
  }
});
