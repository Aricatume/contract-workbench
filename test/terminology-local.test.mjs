import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {request as httpRequest} from 'node:http';
import {createLegalBridge} from '../bridge/http.mjs';
import {buildTerminologyCorpus} from '../core/terminology-corpus.js';
import {loadLocalTerminology} from '../src/terminology-local.js';

const origin='https://synthetic.example',token='4'.repeat(64),auth={origin,authorization:'Bearer '+token};
const corpus=buildTerminologyCorpus({version:'synthetic-empty',files:[]});
async function start(t,readTerminology=async()=>corpus){const calls=[];const server=createLegalBridge({origin,token,terminologyPath:'/synthetic-dictionary',readTerminology:async options=>{calls.push(options);return readTerminology(options);}});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.stopCompanion());const baseUrl='http://127.0.0.1:'+server.address().port;return {baseUrl,calls,call:(path,init={})=>fetch(baseUrl+path,{...init,headers:{...auth,...init.headers}})};}

test('terminology-only companion reads configured source, exact-origin/auth GET, no document or path input',async t=>{
  const s=await start(t);const caps=await s.call('/companion/capabilities').then(r=>r.json());assert.deepEqual(caps.capabilities,{legal:false,docling:false,terminology:true});
  const preflight=await s.call('/terminology/corpus',{method:'OPTIONS',headers:{'access-control-request-method':'GET','access-control-request-headers':'authorization'}});assert.equal(preflight.status,204);
  assert.equal((await s.call('/terminology/corpus',{headers:{origin:'https://foreign.example'}})).status,403);
  assert.equal((await s.call('/terminology/corpus',{headers:{authorization:''}})).status,401);
  assert.equal((await s.call('/terminology/corpus?path=/elsewhere')).status,404);
  assert.equal((await s.call('/terminology/corpus',{method:'POST',body:'{}'})).status,405);
  assert.equal(s.calls.length,0);
  const response=await s.call('/terminology/corpus');assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');assert.deepEqual(await response.json(),{protocol:'contract-terminology-bridge/1',corpus});assert.equal(s.calls[0].terminologyPath,'/synthetic-dictionary');
  const denied=await new Promise((resolve,reject)=>{const r=httpRequest(s.baseUrl+'/terminology/corpus',{method:'GET',headers:{...auth,'content-length':'2'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});r.on('error',reject);r.end('{}');});assert.equal(denied,400);assert.equal(s.calls.length,1);
});

test('bridge and browser reject altered corpus without returning filesystem/private errors',async t=>{
  const s=await start(t,async()=>{throw Error('/private/source Secret');});const reply=await s.call('/terminology/corpus');assert.equal(reply.status,503);assert.doesNotMatch(await reply.text(),/private|Secret/);
  const tampered={...corpus,automaticApplication:true};await assert.rejects(loadLocalTerminology({baseUrl:s.baseUrl,token,fetchFn:async()=>new Response(JSON.stringify({protocol:'contract-terminology-bridge/1',corpus:tampered}))}),/Markdown/);
});

test('browser loader only GETs chosen loopback, never forwards token in URL/body or follows redirects',async()=>{
  let call;const value=await loadLocalTerminology({baseUrl:'http://127.0.0.1:4381',token,fetchFn:async(url,init)=>{call={url,init};return new Response(JSON.stringify({protocol:'contract-terminology-bridge/1',corpus}));}});assert.deepEqual(value,corpus);assert.equal(call.url,'http://127.0.0.1:4381/terminology/corpus');assert.equal(call.init.method,'GET');assert.equal(call.init.body,undefined);assert.equal(call.init.redirect,'error');assert.equal(call.init.credentials,'omit');assert.equal(call.init.headers.Authorization,'Bearer '+token);
  for(const baseUrl of ['https://example.com','http://localhost/path','http://user@127.0.0.1','http://localhost/?x=1'])await assert.rejects(loadLocalTerminology({baseUrl,token,fetchFn:()=>{throw Error('must not fetch');}}),/локальный/);
});
