import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSettings,listModels,complete} from '../src/transport.js';
import {withoutCredentials} from '../src/storage.js';
import {createHash,randomBytes} from '../src/crypto.js';
const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
test('structured response schemas reach only explicit local model transports',async t=>{
 const before=globalThis.fetch,calls=[];t.after(()=>{globalThis.fetch=before;});
 const schema={type:'object',properties:{fragments:{type:'array',items:{type:'string'}}},required:['fragments'],additionalProperties:false};
 globalThis.fetch=async(url,init)=>{calls.push({url,init});return reply(url.endsWith('/api/tags')?{models:[{name:'local'}]}:url.endsWith('/api/chat')?{done:true,done_reason:'stop',message:{content:'{"fragments":[]}'}}:{choices:[{finish_reason:'stop',message:{content:'{"fragments":[]}'}}]});};
 await complete({provider:'ollama',model:'local'},[],{responseFormat:schema});
 assert.deepEqual(JSON.parse(calls.at(-1).init.body).format,schema);
 await complete({provider:'openai',baseUrl:'http://127.0.0.1:1234',model:'local'},[],{responseFormat:schema});
 assert.deepEqual(JSON.parse(calls.at(-1).init.body).response_format,{type:'json_schema',json_schema:{name:'contract_structure',strict:true,schema}});
 const count=calls.length;await assert.rejects(complete({provider:'openrouter',model:'x:free',apiKey:'test'},[],{responseFormat:schema}),/локального/);assert.equal(calls.length,count);
});
test('only loopback Ollama or the fixed cloud endpoint receive requests',()=>{
 for(const baseUrl of ['http://192.168.1.2:11434','http://example.com','http://127.0.0.1:11434@evil.test','http://localhost:11434/private','http://localhost:11434/?key=x']) assert.throws(()=>validateSettings({provider:'ollama',baseUrl}));
 assert.throws(()=>validateSettings({provider:'openrouter',baseUrl:'https://evil.test',apiKey:'sentinel'}));
 assert.equal(validateSettings({provider:'ollama',apiKey:'sentinel'}).apiKey,undefined);
 assert.throws(()=>validateSettings({provider:'ollama',baseUrl:'http://[::1]:11434'}),/localhost/);
});
test('local requests never send cloud credentials and reject truncated final output',async t=>{
 const before=globalThis.fetch;const calls=[];let truncated=false;
 t.after(()=>{globalThis.fetch=before;});
 globalThis.fetch=async(url,init)=>{calls.push({url,init});return reply(url.endsWith('/api/tags')?{models:[{name:'local'},{name:'remote:cloud'},{name:'alias',remote_host:'https://ollama.com',remote_model:'cloud'}]}:{done:true,done_reason:truncated?'length':'stop',message:{thinking:'hidden sentinel',content:'Done'}});};
 const s={provider:'ollama',model:'local',apiKey:'cloud-secret'};
 assert.deepEqual(await listModels(s),[{id:'local',name:'local'}]);
 assert.equal(await complete(s,[{role:'user',content:'hi'}]),'Done');
 const chat=calls.find(c=>c.url.endsWith('/api/chat'));assert.equal(chat.init.headers.Authorization,undefined);assert.equal(chat.init.redirect,'error');assert.equal(chat.init.credentials,'omit');
 assert.equal(JSON.parse(chat.init.body).think,false);
 const beforeRemote=calls.length;await assert.rejects(complete({...s,model:'alias'},[]),/больше не найдена/);assert.equal(calls.length,beforeRemote+1);assert.equal(calls.at(-1).url.endsWith('/api/tags'),true);
 truncated=true;await assert.rejects(complete(s,[]),/Обрезанный/);
});
test('cloud key is checked, catalog excludes paid/undersized models, completion has no paid fallback',async t=>{
 const before=globalThis.fetch;const calls=[];t.after(()=>{globalThis.fetch=before;});
 const free={id:'test/model:free',name:'Free',context_length:32768,pricing:{prompt:'0',completion:'0',request:'0'},supported_parameters:['response_format']};
 globalThis.fetch=async(url,init)=>{
  calls.push({url,init});
  if(url.endsWith('/key'))return reply({data:{}});
  if(url.endsWith('/models'))return reply({data:[free,{...free,id:'test/paid',pricing:{prompt:'1',completion:'1'}},{...free,id:'test/lie:free',pricing:{prompt:'0',completion:'0',request:'1'}},{...free,id:'test/tiny:free',context_length:4096},{...free,id:'test/null:free',pricing:{prompt:null,completion:null}},{...free,id:'test/empty:free',pricing:{prompt:'',completion:''}},{...free,id:'test/boolean:free',pricing:{prompt:false,completion:false}}]});
  return reply({choices:[{finish_reason:'stop',message:{content:'{"ok":true}'}}]});
 };
 const s={provider:'openrouter',apiKey:'synthetic-secret',model:free.id};
 assert.deepEqual((await listModels(s)).map(m=>m.id),[free.id]);
 assert.equal(calls[0].url,'https://openrouter.ai/api/v1/key');assert.equal(calls[0].init.headers.Authorization,'Bearer synthetic-secret');
 assert.equal(calls[1].init.headers.Authorization,undefined);
 assert.equal(await complete(s,[],{responseFormat:'json'}),'{"ok":true}');
 const body=JSON.parse(calls.at(-1).init.body);assert.equal(body.model,free.id);assert.equal(body.models,undefined);assert.equal(body.provider.allow_fallbacks,false);assert.deepEqual(body.response_format,{type:'json_object'});
 const count=calls.length;await assert.rejects(complete({...s,model:'test/paid'},[]),/бесплатные/);assert.equal(calls.length,count);
});
test('cancellation, missing key and oversized prompt fail before outgoing requests',async t=>{
 const before=globalThis.fetch;t.after(()=>{globalThis.fetch=before;});globalThis.fetch=()=>{throw new Error('must not call');};
 await assert.rejects(complete({provider:'openrouter',model:'x:free'},[]),/Введите свой ключ/);
 await assert.rejects(complete({provider:'ollama',model:'x'},[{content:'界'.repeat(9000)}]),/24 000/);
 const controller=new AbortController();controller.abort();await assert.rejects(complete({provider:'ollama',model:'x'},[],{signal:controller.signal}),/остановлена/);
});
test('workspace/export sanitizer removes credentials without mutating job content',()=>{
 const data={jobs:[{request:{settings:{provider:'openrouter',apiKey:'secret',model:'x:free'}},results:[{source:'Pay 100 USD.'}]}]};
 assert.equal(JSON.stringify(withoutCredentials(data)).includes('secret'),false);assert.equal(data.jobs[0].request.settings.apiKey,'secret');
 assert.equal(withoutCredentials(data).jobs[0].results[0].source,'Pay 100 USD.');
});
test('browser hash shim preserves source fingerprints used by revision guards',()=>{
 assert.equal(createHash('sha256').update('abc').digest('hex'),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
 assert.equal(randomBytes(8).length,8);
});

test('OpenAI-compatible local model discovery and keyed completion stay on the declared loopback endpoint',async t=>{
 const before=globalThis.fetch;const calls=[];t.after(()=>{globalThis.fetch=before;});
 globalThis.fetch=async(url,init)=>{calls.push({url,init});return reply(url.endsWith('/models')?{data:[{id:'local-hermes'}]}:{choices:[{finish_reason:'stop',message:{content:'Local output'}}]});};
 const s={provider:'openai',baseUrl:'http://127.0.0.1:8645/v1',model:'local-hermes',apiKey:'local-api-sentinel'};
 assert.deepEqual(await listModels(s),[{id:'local-hermes',name:'local-hermes'}]);assert.equal(await complete(s,[],{responseFormat:'json'}),'Local output');
 assert.deepEqual(calls.map(c=>c.url),['http://127.0.0.1:8645/v1/models','http://127.0.0.1:8645/v1/chat/completions']);
 assert.equal(calls.every(c=>c.init.headers.Authorization==='Bearer local-api-sentinel'&&c.init.redirect==='error'),true);
 assert.deepEqual(JSON.parse(calls[1].init.body).response_format,{type:'json_object'});
 assert.throws(()=>validateSettings({...s,baseUrl:'https://public.example/v1'}),/этом компьютере/);
 assert.throws(()=>validateSettings({...s,baseUrl:'http://127.0.0.1:8645/private'}),/этом компьютере/);
 await complete({...s,apiKey:''},[]);assert.equal(calls.at(-1).init.headers.Authorization,undefined);
});

test('Ollama discovery excludes explicit embedding-only/empty capabilities and cloud aliases, while retaining legacy records',async t=>{
 const before=globalThis.fetch;t.after(()=>{globalThis.fetch=before;});
 globalThis.fetch=async()=>reply({models:[
  {name:'qwen2.5:7b',capabilities:['completion']},
  {name:'qwen3.5:9b',capabilities:['completion','thinking','vision']},
  {name:'bge-m3:latest',capabilities:['embedding']},
  {name:'vision-only',capabilities:['vision']},
  {name:'empty-capabilities',capabilities:[]},
  {name:'legacy-no-metadata'},
  {name:'remote:cloud',capabilities:['completion','thinking']},
  {name:'remote-host-alias',remote_host:'https://ollama.com',capabilities:['completion']},
  {name:'remote-model-alias',remote_model:'cloud-model',capabilities:['completion']},
  null
 ]});
 assert.deepEqual(await listModels({provider:'ollama'}),[
  {id:'qwen2.5:7b',name:'qwen2.5:7b',capabilities:['completion']},
  {id:'qwen3.5:9b',name:'qwen3.5:9b',capabilities:['completion','thinking','vision']},
  {id:'legacy-no-metadata',name:'legacy-no-metadata'}
 ]);
});

test('completion-only Ollama model omits think and rejects explicit unsupported thinking before chat',async t=>{
 const before=globalThis.fetch,calls=[];t.after(()=>{globalThis.fetch=before;});
 globalThis.fetch=async(url,init)=>{calls.push({url,init});return reply(url.endsWith('/api/tags')?{models:[{name:'qwen2.5:7b',capabilities:['completion']},{name:'bge-m3:latest',capabilities:['embedding']}]}:{done:true,done_reason:'stop',message:{content:'Controlled text'}});};
 const settings={provider:'ollama',model:'qwen2.5:7b'};
 for(const options of [{},{thinking:false,responseFormat:'json',maxTokens:256}]){
  assert.equal(await complete(settings,[{role:'user',content:'Synthetic source'}],options),'Controlled text');const body=JSON.parse(calls.at(-1).init.body);
  assert.equal(Object.hasOwn(body,'think'),false);assert.equal(body.model,settings.model);assert.equal(body.stream,false);
  if(options.responseFormat){assert.equal(body.format,'json');assert.equal(body.options.num_predict,256);}
 }
 const chats=calls.filter(call=>call.url.endsWith('/api/chat')).length;
 await assert.rejects(complete(settings,[],{thinking:true}),/не поддерживает.*thinking/);
 await assert.rejects(complete({...settings,model:'bge-m3:latest'},[]),/текстовых моделей/);
 assert.equal(calls.filter(call=>call.url.endsWith('/api/chat')).length,chats);
});

test('thinking-capable models retain explicit false by default and true only on request; legacy tags remain compatible',async t=>{
 const before=globalThis.fetch,calls=[];t.after(()=>{globalThis.fetch=before;});
 globalThis.fetch=async(url,init)=>{calls.push({url,init});return reply(url.endsWith('/api/tags')?{models:[{name:'thinking-model',capabilities:['completion','thinking']},{name:'legacy'}]}:{done:true,done_reason:'stop',message:{thinking:'not returned',content:'Final text'}});};
 for(const [model,options,expected] of [['thinking-model',{},false],['thinking-model',{thinking:true},true],['legacy',{},false]]){
  assert.equal(await complete({provider:'ollama',model},[],options),'Final text');assert.equal(JSON.parse(calls.at(-1).init.body).think,expected);
 }
});
