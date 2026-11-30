import test from 'node:test';
import assert from 'node:assert/strict';
import {complete} from '../src/transport.js';

const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
function mock(t,{capabilities,result,chat}={}){
  const before=globalThis.fetch,calls=[];t.after(()=>{globalThis.fetch=before;});
  globalThis.fetch=async(url,init)=>{calls.push({url,init});return url.endsWith('/api/tags')?reply({models:[{name:'local',...(capabilities?{capabilities}:{})}]}):chat?chat(url,init):reply(result??{done:true,done_reason:'stop',message:{content:'Result'}});};return calls;
}
test('Ollama metrics retain server counters and exact effective controls once without prompt, output or thinking text',async t=>{
  const result={done:true,done_reason:'stop',total_duration:12000000000,load_duration:0,prompt_eval_duration:7000000000,eval_duration:4000000000,prompt_eval_count:6500,prompt_eval_cached_count:4000,eval_count:120,message:{thinking:'PRIVATE_THINKING',content:'PRIVATE_TRANSLATION'},ignored:'PRIVATE_OTHER'};
  const calls=mock(t,{capabilities:['completion','thinking'],result}),events=[],messages=[{role:'user',content:'PRIVATE_CONTRACT'}];
  assert.equal(await complete({provider:'ollama',model:'local',apiKey:'PRIVATE_KEY'},messages,{maxTokens:1730,onMetrics:entry=>events.push(entry)}),'PRIVATE_TRANSLATION');
  assert.equal(events.length,1);assert.equal(calls.length,2);const metric=events[0],body=JSON.parse(calls[1].init.body);assert.equal(metric.status,'completed');assert.equal(metric.provider,'ollama');assert.equal(metric.model,'local');assert.deepEqual(metric.server,{durationUnit:'nanoseconds',total_duration:12000000000,load_duration:0,prompt_eval_duration:7000000000,eval_duration:4000000000,prompt_eval_count:6500,prompt_eval_cached_count:4000,eval_count:120});
  assert.equal(metric.request.maxTokens,1730);assert.equal(metric.request.contextTokens,32768);assert.equal(metric.request.sentThinking,false);assert.equal(metric.request.requestedThinking,false);assert.equal(body.think,false);assert.equal(body.stream,false);assert.equal(body.options.num_predict,1730);assert.equal(body.options.temperature,0.1);assert.equal(body.keep_alive,'2m');assert.equal(metric.request.bodyBytes,new TextEncoder().encode(calls[1].init.body).length);
  for(const key of ['completeWallMs','catalogWallMs','chatWallMs'])assert.ok(Number.isFinite(metric[key])&&metric[key]>=0);
  assert.equal(metric.response.finishReason,'stop');assert.equal(metric.response.thinkingCharacters,'PRIVATE_THINKING'.length);assert.ok(Object.isFrozen(metric)&&Object.isFrozen(metric.server));assert.doesNotMatch(JSON.stringify(metric),/PRIVATE_|127\.0\.0\.1|Authorization/);
});
test('missing or invalid server counters remain absent; completion-only omission differs from explicit thinking false/true',async t=>{
  const calls=mock(t,{capabilities:['completion'],result:{done:true,message:{content:'Result'},total_duration:-1,load_duration:'12',prompt_eval_count:null,eval_duration:Infinity,eval_count:false}}),events=[];
  await complete({provider:'ollama',model:'local'},[],{maxTokens:20,onMetrics:event=>events.push(event)});const metric=events[0];assert.equal(metric.server,undefined);assert.equal(metric.response.finishReason,undefined);assert.equal(metric.response.thinkingCharacters,undefined);assert.equal(metric.request.sentThinking,null);assert.equal(metric.request.maxTokens,128);assert.equal(Object.hasOwn(JSON.parse(calls.at(-1).init.body),'think'),false);
});
test('explicit thinking true is recorded only when requested and supported, without overriding token caps',async t=>{
  mock(t,{capabilities:['completion','thinking']});let metric;await complete({provider:'ollama',model:'local'},[],{thinking:true,maxTokens:9000,onMetrics:event=>{metric=event;}});assert.equal(metric.request.requestedThinking,true);assert.equal(metric.request.sentThinking,true);assert.equal(metric.request.maxTokens,6000);
});
test('truncated response still fails and emits its actual finish reason and server timings once',async t=>{
  mock(t,{result:{done:true,done_reason:'length',eval_count:1730,eval_duration:5000000000,message:{content:'INCOMPLETE'}}});const events=[];
  await assert.rejects(complete({provider:'ollama',model:'local'},[],{onMetrics:event=>events.push(event)}),/Обрезанный/);assert.equal(events.length,1);assert.equal(events[0].status,'failed');assert.equal(events[0].errorKind,'response-validation');assert.equal(events[0].response.finishReason,'length');assert.equal(events[0].server.eval_count,1730);assert.doesNotMatch(JSON.stringify(events),/INCOMPLETE/);
});
test('observer failure, including asynchronous rejection, cannot change the original result or validation error',async t=>{
  mock(t);assert.equal(await complete({provider:'ollama',model:'local'},[],{onMetrics:()=>{throw Error('observer');}}),'Result');assert.equal(await complete({provider:'ollama',model:'local'},[],{onMetrics:async()=>{throw Error('observer');}}),'Result');await Promise.resolve();
  await assert.rejects(complete({provider:'ollama',model:''},[],{onMetrics:()=>{throw Error('observer');}}),/Выберите модель/);
});
test('preflight and network failures emit one outcome without fabricated server measurements or error text',async t=>{
  const events=[],calls=mock(t,{chat:()=>{throw new TypeError('PRIVATE_NETWORK_DETAIL');}});
  await assert.rejects(complete({provider:'ollama',model:'local'},[{content:'x'.repeat(25000)}],{onMetrics:event=>events.push(event)}),/24 000/);assert.equal(calls.length,0);assert.equal(events[0].errorKind,'preflight');assert.equal(events[0].request,undefined);
  await assert.rejects(complete({provider:'ollama',model:'local'},[],{onMetrics:event=>events.push(event)}),/Браузер/);assert.equal(events.length,2);assert.equal(events[1].errorKind,'network');assert.equal(events[1].server,undefined);assert.equal(events[1].response,undefined);assert.doesNotMatch(JSON.stringify(events),/PRIVATE_/);
});
test('timeout and caller cancellation remain distinct, neither reports absent server totals',async t=>{
  const nativeSetTimeout=globalThis.setTimeout;t.after(()=>{globalThis.setTimeout=nativeSetTimeout;});globalThis.setTimeout=(callback,ms,...args)=>nativeSetTimeout(callback,ms===300000?0:ms,...args);
  mock(t,{chat:(_url,init)=>new Promise((_resolve,reject)=>{init.signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true});})});const events=[];
  await assert.rejects(complete({provider:'ollama',model:'local'},[],{onMetrics:event=>events.push(event)}),/300 секунд/);assert.equal(events[0].status,'failed');assert.equal(events[0].errorKind,'timeout');assert.equal(events[0].server,undefined);
  const controller=new AbortController();controller.abort();await assert.rejects(complete({provider:'ollama',model:'local'},[],{signal:controller.signal,onMetrics:event=>events.push(event)}),/остановлена/);assert.equal(events.length,2);assert.equal(events[1].status,'cancelled');assert.equal(events[1].errorKind,'cancelled');assert.equal(events[1].server,undefined);assert.equal(events[1].chatWallMs,undefined);
});
test('local OpenAI observer does not receive credentials, headers, endpoint or arbitrary finish strings',async t=>{
  mock(t,{result:{choices:[{finish_reason:'PRIVATE_KEY',message:{content:'PRIVATE_OUTPUT'}}],total_duration:42}});let metric;
  await assert.rejects(complete({provider:'openai',baseUrl:'http://127.0.0.1:8645/v1',model:'local',apiKey:'PRIVATE_KEY'},[],{onMetrics:event=>{metric=event;}}),/не подтвердила/);assert.equal(metric.response.unrecognizedFinishReason,true);assert.equal(metric.response.finishReason,undefined);assert.equal(metric.server,undefined);assert.equal(metric.catalogWallMs,undefined);assert.doesNotMatch(JSON.stringify(metric),/PRIVATE_|8645|Authorization/);
});
