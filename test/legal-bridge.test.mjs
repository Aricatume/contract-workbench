import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,cp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {once} from 'node:events';
import {request as rawRequest} from 'node:http';
import {createLegalBridge,allowedOrigin} from '../bridge/http.mjs';
import {readMcpContext} from '../bridge/client.mjs';
import {today,evaluateCorpus} from '../bridge/corpus.mjs';

const origin='https://example.github.io',token='1'.repeat(64);
const request=()=>({task:'compliance',jurisdiction:'RU',asOf:today()});
const emptyContext=body=>({protocol:'contract-legal/1',corpusVersion:'synthetic-unreviewed',...body,ready:false,atomCount:0,atoms:[],coverage:[],rules:[],warnings:['Synthetic unavailable context.']});
async function start(t,readContext=async body=>emptyContext(body)){
  const server=createLegalBridge({origin,token,vaultPath:'/synthetic-vault',readContext});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const url=`http://127.0.0.1:${server.address().port}/legal/context`;
  const call=(body=request(),overrides={})=>fetch(url,{method:'POST',headers:{origin,authorization:`Bearer ${token}`,'content-type':'application/json',...overrides.headers},body:JSON.stringify(body),...Object.fromEntries(Object.entries(overrides).filter(([k])=>k!=='headers'))});
  return {server,url,call};
}

test('bridge requires exact secure origin and does not accept wildcards or paths',()=>{
  assert.equal(allowedOrigin(origin),origin);assert.equal(allowedOrigin('http://127.0.0.1:4347'),'http://127.0.0.1:4347');
  for(const bad of ['*','null','https://example.github.io/','https://example.github.io/path','http://remote.test','https://name:pass@example.test'])assert.throws(()=>allowedOrigin(bad));
});
test('bridge CORS preflight is exact and cannot call MCP',async t=>{
  let calls=0;const {url}=await start(t,()=>{calls++;throw Error('Unexpected MCP');});
  const response=await fetch(url,{method:'OPTIONS',headers:{origin,'access-control-request-method':'POST','access-control-request-headers':'Authorization, Content-Type','access-control-request-private-network':'true'}});
  assert.equal(response.status,204);assert.equal(response.headers.get('access-control-allow-origin'),origin);assert.equal(response.headers.get('access-control-allow-private-network'),'true');assert.equal(calls,0);
  const denied=await fetch(url,{method:'OPTIONS',headers:{origin:'https://other.test','access-control-request-method':'POST'}});assert.equal(denied.status,403);assert.equal(denied.headers.get('access-control-allow-origin'),null);
});
test('origin, Host, token and routes gate MCP before any read',async t=>{
  let calls=0;const {call,url}=await start(t,()=>{calls++;throw Error('Unexpected MCP');});
  for(const headers of [{authorization:''},{authorization:'Bearer '+'2'.repeat(64)},{authorization:'Basic token'}])assert.equal((await call(request(),{headers})).status,401);
  for(const headers of [{origin:'null'},{origin:'https://other.test'}])assert.equal((await call(request(),{headers})).status,403);
  // Fetch may replace Host with the URL authority; use the actual HTTP wire for this probe.
  const wrongHost=await new Promise((resolve,reject)=>{const r=rawRequest(url,{method:'POST',headers:{host:'evil.test',origin,authorization:`Bearer ${token}`,'content-type':'application/json'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});r.on('error',reject);r.end(JSON.stringify(request()));});
  assert.equal(wrongHost,403);
  assert.equal((await fetch(url,{headers:{origin,authorization:`Bearer ${token}`}})).status,405);
  assert.equal((await fetch(url+'/extra',{method:'POST',headers:{origin,authorization:`Bearer ${token}`}})).status,404);
  assert.equal(calls,0);
});
test('bridge rejects contract text, file paths, tools, stale dates and oversized requests',async t=>{
  let calls=0;const {call}=await start(t,()=>{calls++;throw Error('Unexpected MCP');});
  for(const body of [{...request(),contract:'private contract'},{...request(),vault:'/other'},{...request(),tool:'legal_get'},{...request(),task:'translate'},{...request(),jurisdiction:'CN'},{...request(),asOf:'1900-01-01'},{task:'compliance'},{...request(),extra:'a'.repeat(3000)}])assert.equal((await call(body)).status,400);
  assert.equal((await call(request(),{headers:{'content-type':'text/plain'}})).status,400);assert.equal(calls,0);
});
test('bridge transfers exact validated context without token, vault path or fallback',async t=>{
  const calls=[];const {call}=await start(t,async(body,options)=>{calls.push({body,options});return emptyContext(body);});
  const response=await call(),text=await response.text(),result=JSON.parse(text);
  assert.equal(response.status,200);assert.equal(result.protocol,'contract-legal-bridge/1');assert.deepEqual(result.request,request());assert.equal(result.context.ready,false);assert.ok(Date.parse(result.verifiedAt));
  assert.equal(text.includes(token),false);assert.equal(text.includes('/synthetic-vault'),false);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(calls.length,1);assert.deepEqual(calls[0].body,request());assert.equal(calls[0].options.vaultPath,'/synthetic-vault');
});
test('MCP failure and mismatched response fail without disclosure or snapshot replacement',async t=>{
  const secret='private-path-and-key';let response=emptyContext({...request(),task:'codes'});
  const {call}=await start(t,async()=>{if(response)return response;throw Error(secret);});
  assert.equal((await call()).status,503);response=null;const failed=await call();assert.equal(failed.status,503);assert.equal((await failed.text()).includes(secret),false);
});
test('bridge rejects a corpus version that cannot be saved in project provenance',async t=>{
  const {call}=await start(t,async body=>({...emptyContext(body),corpusVersion:'v'.repeat(201)}));
  assert.equal((await call()).status,503);
});
test('two active MCP calls are bounded and capacity returns after completion',async t=>{
  const releases=[];const {call}=await start(t,body=>new Promise(resolve=>releases.push(()=>resolve(emptyContext(body)))));
  const a=call(),b=call();for(let i=0;releases.length<2&&i<100;i++)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(releases.length,2);
  assert.equal((await call()).status,429);releases.splice(0).forEach(done=>done());assert.equal((await a).status,200);assert.equal((await b).status,200);
});
test('real stdio MCP reads selected vault and refuses a modified official source',async t=>{
  const temp=await mkdtemp(join(tmpdir(),'contract-legal-mcp-'));t.after(()=>rm(temp,{recursive:true,force:true}));
  const vault=join(temp,'vault');await cp(resolve('public/legal-vault'),vault,{recursive:true});
  const body=request(),context=await readMcpContext(body,{vaultPath:vault});
  const snapshot=JSON.parse(await readFile('public/legal-snapshot.json','utf8'));
  assert.deepEqual(context,evaluateCorpus(snapshot.corpus,body));
  const sources=JSON.parse(await readFile(join(vault,'_meta/sources.json'),'utf8'));
  const file=join(vault,sources[0].file);await writeFile(file,Buffer.concat([await readFile(file),Buffer.from('\nchanged')]));
  await assert.rejects(readMcpContext(body,{vaultPath:vault}));
});
test('real stdio MCP does not treat a changed card as newly reviewed',async t=>{
  const temp=await mkdtemp(join(tmpdir(),'contract-legal-card-'));t.after(()=>rm(temp,{recursive:true,force:true}));
  const vault=join(temp,'vault');await cp(resolve('public/legal-vault'),vault,{recursive:true});
  const card=join(vault,'10 Нормы/ru-181i-5.1-registration.md');await writeFile(card,(await readFile(card,'utf8')).replace('<!-- norm:start -->','<!-- norm:start -->\nИзменённый текст.'));
  const context=await readMcpContext(request(),{vaultPath:vault});assert.equal(context.ready,false);assert.deepEqual(context.atoms,[]);assert.deepEqual(context.rules,[]);
});
