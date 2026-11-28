import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

let mountFactsPanel,temporary;
before(async()=>{
  temporary=await mkdtemp(resolve(tmpdir(),'pages-facts-'));const root=resolve('.');
  const result=await build({entryPoints:[resolve('src/facts-panel.js')],write:false,bundle:true,platform:'browser',format:'esm',target:['es2022'],inject:[resolve('src/globals.js')],define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'browser-aliases',setup(b){b.onResolve({filter:/^node:crypto$/},()=>({path:resolve(root,'src/crypto.js')}));b.onResolve({filter:/^\.\/llm\.js$/},args=>args.importer.includes('/core/')?{path:resolve(root,'src/transport.js')}:null);}}]});
  const file=resolve(temporary,'facts-panel.mjs');await writeFile(file,result.outputFiles[0].contents);({mountFactsPanel}=await import(pathToFileURL(file).href));
});
after(async()=>{if(temporary)await rm(temporary,{recursive:true,force:true});});
const documentFixture=()=>({id:'synthetic-A',name:'Synthetic contract.txt',clauses:[
  {id:'a',number:'1',text:'Contract date: 2026-01-02. Total contract amount: 10 000 USD. Advance: 30%.'},
  {id:'b',number:'2',text:'Delivery date: 2026-02-03. Goods: steel valves.'}
]});
const proposals=()=>[
  {field:'amount',value:'10 000',quote:'Total contract amount: 10 000 USD.'},
  {field:'currency',value:'USD',quote:'Total contract amount: 10 000 USD.'},
  {field:'advancePercent',value:'30',quote:'Advance: 30%.'},
  {field:'contractDate',value:'2026-01-02',quote:'Contract date: 2026-01-02.'},
  {field:'deliveryDate',value:'2026-02-03',quote:'Delivery date: 2026-02-03.'},
  {field:'productDescription',value:'steel valves',quote:'Goods: steel valves.'}
];
function domFixture(){
  const dom={};
  dom.createElement=tag=>({ownerDocument:dom,tagName:tag.toUpperCase(),children:[],events:{},dataset:{},textContent:'',value:'',disabled:false,hidden:false,checked:false,open:false,append(...items){this.children.push(...items);},replaceChildren(...items){this.children=[...items];},setAttribute(key,value){this[key]=value;},addEventListener(type,fn){this.events[type]=fn;},showModal(){this.open=true;},close(){this.open=false;}});
  dom.createTextNode=text=>({textContent:text,children:[]});dom.body=dom.createElement('body');
  const descendants=node=>[node,...(node.children||[]).flatMap(descendants)];
  return {dom,find:id=>descendants(dom.body).find(node=>node.id===id),all:()=>descendants(dom.body)};
}
function fixture({provider='ollama',completeFn,doc=documentFixture()}={}){
  const dom=domFixture(),container=dom.dom.createElement('section');dom.dom.body.append(container);
  let current=doc,busy=false,otherBusy=false,calls=0;const applied=[],errors=[],busyChanges=[];
  let settings=provider==='openrouter'?{provider,baseUrl:'https://openrouter.ai/api/v1',model:'synthetic:free',apiKey:'TEST_ONLY_SENTINEL'}:{provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'synthetic-local'};
  const panel=mountFactsPanel({container,getDocument:()=>current,getSettings:()=>settings,isBusy:()=>busy||otherBusy,setBusy:value=>{busy=value;busyChanges.push(value);},onApply:(id,entries)=>applied.push({id,entries}),onError:error=>errors.push(error)},{completeFn:async(...args)=>{calls++;return completeFn?completeFn(...args):JSON.stringify({suggestions:proposals()});}});
  return {...dom,panel,applied,errors,busyChanges,get busy(){return busy;},get calls(){return calls;},get current(){return current;},set current(value){current=value;},set settings(value){settings=value;},set otherBusy(value){otherBusy=value;},click:id=>dom.find(id).events.click(),select:index=>{const node=dom.all().find(node=>node.dataset?.factIndex===String(index));node.checked=true;node.events.change();}};
}

test('six exact-source proposals remain unselected; only explicit selection reaches its original form',async()=>{
  const f=fixture(),before=structuredClone(f.current);await f.click('suggest-facts-button');
  assert.equal(f.calls,1);assert.equal(f.busy,false);assert.equal(f.applied.length,0);assert.equal(f.find('apply-facts-button').disabled,true);
  assert.equal(f.all().filter(node=>node.dataset?.factIndex!==undefined).length,6);
  f.select(0);f.select(2);await f.click('apply-facts-button');
  assert.equal(f.applied.length,1);assert.equal(f.applied[0].id,before.id);assert.deepEqual(f.applied[0].entries.map(e=>e.field),['amount','advancePercent']);
  assert.equal(f.applied[0].entries[0].clauseId,'a');assert.equal(f.applied[0].entries[0].clauseNumber,'1');assert.equal(f.applied[0].entries[0].quote,proposals()[0].quote);
  assert.deepEqual(f.current,before);assert.equal(f.find('apply-facts-button').disabled,true);assert.deepEqual(f.busyChanges,[true,false,true,false]);
});

test('invented quotes and clipped numeric tokens fail reuse of the actual source validator',async()=>{
  for(const suggestion of [{field:'amount',value:'500',quote:'The price is 500 USD.'},{field:'amount',value:'10',quote:'Total contract amount: 10'}]){
    const f=fixture({completeFn:()=>JSON.stringify({suggestions:[suggestion]})});await f.click('suggest-facts-button');
    assert.equal(f.calls,1);assert.equal(f.applied.length,0);assert.equal(f.find('facts-proposals').hidden,true);assert.equal(f.errors.length,1);assert.equal(f.busy,false);
    assert.match(f.find('facts-request-status').textContent,/Предложения не приняты\. Поля не изменены/);
  }
});

test('a proposed date absent from its exact quote leaves the form unchanged and ends the reading status',async()=>{
  const f=fixture({completeFn:()=>JSON.stringify({suggestions:[{field:'contractDate',value:'2026-01-03',quote:'Contract date: 2026-01-02.'}]})}),before=structuredClone(f.current);
  await f.click('suggest-facts-button');
  assert.equal(f.calls,1);assert.equal(f.errors.length,1);assert.equal(f.applied.length,0);assert.deepEqual(f.current,before);
  assert.equal(f.busy,false);assert.equal(f.find('facts-proposals').hidden,true);assert.equal(f.find('apply-facts-button').disabled,true);
  assert.match(f.find('facts-request-status').textContent,/Предложения не приняты\. Поля не изменены/);
  assert.ok(!f.find('facts-request-status').textContent.includes('Модель читает'));
});

test('same-id source mutation discards a late response and never reads changed text into the original request',async()=>{
  let release,messages;const f=fixture({completeFn:(_settings,input)=>{messages=input;return new Promise(resolve=>release=resolve);}});
  const running=f.click('suggest-facts-button');assert.equal(f.busy,true);f.current.clauses[0].text='Different current source';f.panel.sync();
  assert.equal(f.busy,true);release(JSON.stringify({suggestions:proposals()}));await running;
  assert.equal(f.busy,false);assert.equal(f.find('facts-proposals').hidden,true);assert.equal(f.applied.length,0);assert.ok(messages[1].content.includes('10 000 USD'));
});

test('cancellation holds the host busy until the in-flight extractor settles; it cannot start another request',async()=>{
  let release,signal;const f=fixture({completeFn:(_settings,_messages,options)=>{signal=options.signal;return new Promise(resolve=>release=resolve);}});
  const running=f.click('suggest-facts-button');f.panel.cancel();assert.equal(signal.aborted,true);assert.equal(f.busy,true);
  await f.click('suggest-facts-button');assert.equal(f.calls,1);release(JSON.stringify({suggestions:proposals()}));await running;
  assert.equal(f.busy,false);assert.equal(f.find('facts-proposals').hidden,true);assert.deepEqual(f.busyChanges,[true,false]);
  assert.equal(f.find('facts-request-status').textContent,'Извлечение отменено. Сведения в форме не изменены.');
});

test('cloud extraction requires separate one-call consent, displays document/model and forgets consent for the next call',async()=>{
  const f=fixture({provider:'openrouter'});await f.click('suggest-facts-button');assert.equal(f.calls,0);assert.equal(f.busy,true);assert.equal(f.find('facts-consent-dialog').open,true);
  const visible=f.all().map(node=>node.textContent).join(' ');assert.ok(visible.includes('Synthetic contract.txt'));assert.ok(visible.includes('synthetic:free'));assert.ok(!visible.includes('TEST_ONLY_SENTINEL'));
  await f.click('facts-consent-run');assert.equal(f.calls,0);const checkbox=f.find('facts-cloud-consent');checkbox.checked=true;checkbox.events.change();await f.click('facts-consent-run');
  assert.equal(f.calls,1);assert.equal(f.busy,false);assert.equal(f.applied.length,0);
  await f.click('suggest-facts-button');assert.equal(f.find('facts-cloud-consent').checked,false);assert.equal(f.calls,1);f.panel.cancel();assert.equal(f.busy,false);assert.equal(f.calls,1);
});

test('changing document during cloud consent closes it without model calls or leaking old suggestions',async()=>{
  const f=fixture({provider:'openrouter'});await f.click('suggest-facts-button');f.current={...documentFixture(),id:'synthetic-B'};f.panel.sync();
  assert.equal(f.find('facts-consent-dialog').open,false);assert.equal(f.busy,false);assert.equal(f.calls,0);assert.equal(f.find('facts-proposals').hidden,true);
});

test('model failure has no fallback and errors redact the ephemeral key',async()=>{
  const f=fixture({provider:'openrouter',completeFn:()=>{throw Error('Upstream TEST_ONLY_SENTINEL rejected');}});await f.click('suggest-facts-button');f.find('facts-cloud-consent').checked=true;await f.click('facts-consent-run');
  assert.equal(f.calls,1);assert.equal(f.busy,false);assert.equal(f.errors.length,1);assert.ok(!f.errors[0].includes('TEST_ONLY_SENTINEL'));assert.equal(f.applied.length,0);
  assert.match(f.find('facts-request-status').textContent,/Предложения не приняты\. Поля не изменены/);
});

test('oversize input is rejected before completion without truncating the source',async()=>{
  const doc=documentFixture();doc.clauses[0].text+='X'.repeat(24000);const f=fixture({doc});await f.click('suggest-facts-button');
  assert.equal(f.calls,0);assert.match(f.errors[0],/слишком велик/);assert.equal(f.busy,false);assert.equal(f.current.clauses[0].text.length,doc.clauses[0].text.length);
});

test('confirmed proposals are invalidated on source change and unrelated host work prevents extraction',async()=>{
  const f=fixture();f.otherBusy=true;await f.click('suggest-facts-button');assert.equal(f.calls,0);f.otherBusy=false;await f.click('suggest-facts-button');f.select(1);
  f.current={...documentFixture(),id:'new-source'};f.panel.sync();await f.click('apply-facts-button');assert.equal(f.applied.length,0);assert.equal(f.find('facts-proposals').hidden,true);
});
