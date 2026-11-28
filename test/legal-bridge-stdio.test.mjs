import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {BoundedStdioClientTransport} from '../bridge/bounded-stdio.mjs';
import {readMcpContext} from '../bridge/client.mjs';

async function child(t,script,options={}){
 const transport=new BoundedStdioClientTransport({command:process.execPath,args:['--input-type=module','-e',script],stderr:'ignore',maxBufferSize:4_000_000,...options});
 const result={transport,messages:[],errors:[],closes:0},listeners=new Set(),notify=()=>{for(const fn of [...listeners])fn();};
 transport.onmessage=message=>{result.messages.push(message);notify();};transport.onerror=error=>{result.errors.push(error);notify();};transport.onclose=()=>{result.closes++;notify();};
 result.wait=predicate=>new Promise((resolve,reject)=>{let timer;const inspect=()=>{if(predicate()){listeners.delete(inspect);clearTimeout(timer);resolve();}};timer=setTimeout(()=>{listeners.delete(inspect);reject(Error('Controlled child timed out'));},4000);listeners.add(inspect);inspect();});
 t.after(async()=>{await transport.close();});await transport.start();result.pid=transport.pid;return result;
}
const idle='setInterval(()=>{},1000);';
const ready="process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'ready'})+'\\n');";
const dead=pid=>{assert.throws(()=>process.kill(pid,0),error=>error.code==='ESRCH');};

test('real child oversized stdout without newline fails before buffer concat/parse and is closed',async t=>{
 const h=await child(t,"process.stdout.write(Buffer.alloc(4_000_001,32));"+idle);
 await h.wait(()=>h.errors.length>0);assert.equal(h.errors[0].code,'MCP_FRAME_LIMIT');await h.transport.close();
 assert.equal(h.messages.length,0);assert.ok(h.transport.diagnostics.peakFrameBytes<=2_500_000);assert.equal(h.transport.diagnostics.pendingFrameBytes,0);assert.equal(h.transport.diagnostics.exitObserved,true);assert.equal(h.closes,1);dead(h.pid);
});

test('real oversized JSON-RPC frame is rejected before deserialization even with a newline',async t=>{
 const h=await child(t,"process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:1,result:{text:'x'.repeat(2_500_000)}})+'\\n');"+idle);
 await h.wait(()=>h.errors.length>0);assert.equal(h.errors[0].code,'MCP_FRAME_LIMIT');await h.transport.close();assert.equal(h.messages.length,0);assert.ok(h.transport.diagnostics.peakFrameBytes<=2_500_000);dead(h.pid);
});

test('total stdout cap applies across valid bounded frames, not merely to pending frame',async t=>{
 const h=await child(t,"for(let id=1;id<=3;id++)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result:{text:'x'.repeat(1_400_000)}})+'\\n');"+idle);
 await h.wait(()=>h.errors.length>0);assert.equal(h.errors[0].code,'MCP_STDOUT_LIMIT');await h.transport.close();assert.deepEqual(h.messages.map(m=>m.id),[1,2]);assert.equal(h.transport.diagnostics.messages,2);assert.ok(h.transport.diagnostics.stdoutBytes>4_000_000);assert.ok(h.transport.diagnostics.peakFrameBytes<=2_500_000);dead(h.pid);
});

test('malformed JSON-RPC and invalid UTF8 are fatal and do not echo subprocess text',async t=>{
 for(const script of ["process.stdout.write('SECRET_INVALID_JSON\\n');", "process.stdout.write(JSON.stringify({hello:'not-jsonrpc'})+'\\n');", "process.stdout.write(Buffer.from([0xff,10]));"]){
  const h=await child(t,script+idle);await h.wait(()=>h.errors.length>0);assert.equal(h.errors[0].code,'MCP_FRAME_INVALID');assert.ok(!h.errors[0].message.includes('SECRET'));await h.transport.close();assert.equal(h.messages.length,0);dead(h.pid);
 }
});

test('stdout EOF with partial JSON frame is fatal rather than silently dropped',async t=>{
 const h=await child(t,"process.stdout.write('{\"jsonrpc\":');");await h.wait(()=>h.errors.length>0);assert.equal(h.errors[0].code,'MCP_FRAME_EOF');await h.transport.close();assert.equal(h.messages.length,0);
});

test('normal multiple JSON-RPC messages preserve UTF8 and CRLF across actual pipe chunks',async t=>{
 const script="const first=Buffer.from(JSON.stringify({jsonrpc:'2.0',id:1,result:{text:'界😀'}})+'\\r\\n');const p=first.indexOf(Buffer.from('界'))+1;process.stdout.write(first.subarray(0,p));setTimeout(()=>{process.stdout.write(first.subarray(p));process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'notice',params:{ok:true}})+'\\n');},20);"+idle;
 const h=await child(t,script);await h.wait(()=>h.messages.length===2);assert.deepEqual(h.messages[0],{jsonrpc:'2.0',id:1,result:{text:'界😀'}});assert.deepEqual(h.messages[1],{jsonrpc:'2.0',method:'notice',params:{ok:true}});assert.equal(h.errors.length,0);await h.transport.close();assert.equal(h.closes,1);assert.equal(h.transport.pid,null);
});

test('send waits for real pipe backpressure and delivers a complete serialized frame',async t=>{
 const h=await child(t,ready+"let bytes=0;setTimeout(()=>{process.stdin.on('data',chunk=>{bytes+=chunk.length;if(chunk.includes(10))process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:9,result:{bytes}})+'\\n');});process.stdin.resume();},250);"+idle);
 await h.wait(()=>h.messages.some(m=>m.method==='ready'));
 const message={jsonrpc:'2.0',id:9,method:'controlled',params:{text:'x'.repeat(1_000_000)}};let settled=false;
 const sent=h.transport.send(message).then(()=>{settled=true;});await delay(30);assert.equal(settled,false);await sent;await h.wait(()=>h.messages.some(m=>m.id===9));assert.equal(h.messages.find(m=>m.id===9).result.bytes,Buffer.byteLength(JSON.stringify(message)+'\n'));assert.equal(h.errors.length,0);
});

test('close rejects pending send, escalates ignored SIGTERM to SIGKILL, and awaits only its child',async t=>{
 const h=await child(t,"process.on('SIGTERM',()=>{});"+ready+idle);await h.wait(()=>h.messages.some(m=>m.method==='ready'));
 const pending=assert.rejects(h.transport.send({jsonrpc:'2.0',id:1,method:'large',params:{text:'x'.repeat(1_000_000)}}),error=>error.code==='MCP_SEND_FAILED');
 await delay(25);const start=performance.now();await h.transport.close();await pending;assert.ok(performance.now()-start<1800);assert.equal(h.transport.diagnostics.exitObserved,true);dead(h.pid);await h.transport.close();assert.equal(h.closes,1);await assert.rejects(h.transport.send({jsonrpc:'2.0',method:'late'}),error=>error.code==='MCP_CLOSED');
});

test('environment inherits only SDK safe defaults plus explicitly supplied local values',async t=>{
 const key='CONTRACT_BRIDGE_TEST_SECRET',before=process.env[key];process.env[key]='DO_NOT_INHERIT';t.after(()=>{if(before===undefined)delete process.env[key];else process.env[key]=before;});
 const h=await child(t,"process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:1,result:{secretPresent:Object.hasOwn(process.env,'CONTRACT_BRIDGE_TEST_SECRET'),explicit:process.env.EXPLICIT_TEST_VALUE}})+'\\n');"+idle,{env:{EXPLICIT_TEST_VALUE:'allowed'}});
 await h.wait(()=>h.messages.length===1);assert.deepEqual(h.messages[0].result,{secretPresent:false,explicit:'allowed'});
});

test('transport rejects a shell command and cannot expand the fixed byte limits',()=>{
 assert.throws(()=>new BoundedStdioClientTransport({command:'/bin/sh',args:['-c','anything']}),/fixed local Node/);
 assert.throws(()=>new BoundedStdioClientTransport({command:process.execPath,args:[],maxBufferSize:4_000_001}),/limit/);
 assert.throws(()=>new BoundedStdioClientTransport({command:process.execPath,args:[],stderr:'inherit'}),/stderr/);
});

test('already cancelled context request never starts an owned MCP child',async t=>{
 let starts=0;
 t.mock.method(BoundedStdioClientTransport.prototype,'start',async()=>{starts++;throw new Error('Unexpected MCP start');});
 const reason=new Error('Cancelled before context request');
 await assert.rejects(readMcpContext({task:'codes',jurisdiction:'RU',asOf:'2026-11-28'},{vaultPath:'/unused-by-cancelled-request',signal:AbortSignal.abort(reason)}),error=>error===reason);
 assert.equal(starts,0);
});
