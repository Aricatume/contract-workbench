import test from 'node:test';
import assert from 'node:assert/strict';
import {mountLocalTerminology} from '../src/terminology-local.js';
import {mountTerminologyPanel} from '../src/terminology-panel.js';
import {buildTerminologyCorpus} from '../core/terminology-corpus.js';

const token='a'.repeat(64); // Synthetic pairing credential; never a live service key.
const markdown='---\nkind: terminology-term\nid: valve-fixture\nversion: 1\nstatus: ready\n---\n# Synthetic\n## Термин\n| Поле | Значение |\n| --- | --- |\n| Исходный язык | en |\n| Исходный текст | valve |\n| Область | Synthetic pumps |\n| Значение | Flow control component |\n| Исключения | |\n| Пример | |\n## Переводы\n| Язык | Перевод |\n| --- | --- |\n| ru | клапан |\n';
const corpus=buildTerminologyCorpus({version:'synthetic-ui',files:[{path:'valve.md',markdown}]});
const response=()=>new Response(JSON.stringify({protocol:'contract-terminology-bridge/1',corpus}));
function domFixture(){const doc={createElement(tag){return {ownerDocument:doc,tagName:tag.toUpperCase(),children:[],events:{},dataset:{},value:'',textContent:'',disabled:false,hidden:false,append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},addEventListener(type,fn){this.events[type]=fn;},setAttribute(key,value){this[key]=value;}};},createTextNode(text){return {children:[],textContent:text};}};const container=doc.createElement('section'),all=()=>{const walk=node=>[node,...node.children.flatMap(walk)];return walk(container);};return {doc,container,all,find:id=>all().find(node=>node.id===id)};}
function mount({onCorpus=()=>{}}={}){const dom=domFixture();let busy=false;const busyChanges=[],errors=[],received=[];let controller;controller=mountLocalTerminology({container:dom.container,isBusy:()=>busy,setBusy:value=>{busy=value;busyChanges.push(value);controller?.sync();},onCorpus:value=>{received.push({value,busy,tokenValue:dom.find('terminology-local-token').value});onCorpus(value);},onError:error=>errors.push(error)});return {...dom,controller,busyChanges,errors,received,get busy(){return busy;},set busy(value){busy=value;controller.sync();},button:dom.all().find(node=>node.tagName==='BUTTON'),status:dom.all().find(node=>node.role==='status')};}
async function withFetch(stub,run){const previous=globalThis.fetch;globalThis.fetch=stub;try{await run();}finally{globalThis.fetch=previous;}}

test('changing endpoint clears the previous pairing code on input and change, with no request until new entry',async()=>{
 let calls=[];await withFetch(async(url,init)=>{calls.push({url,init});return response();},async()=>{
   for(const event of ['input','change']){
     const f=mount(),url=f.find('terminology-local-url'),key=f.find('terminology-local-token');key.value=token;url.value='http://127.0.0.1:4382';url.events[event]();assert.equal(key.value,'');assert.match(f.status.textContent,/именно этого помощника/);
     const before=calls.length;await f.button.events.click();assert.equal(calls.length,before);assert.equal(f.received.length,0);
     key.value=token;await f.button.events.click();assert.equal(calls.length,before+1);assert.equal(calls.at(-1).url,'http://127.0.0.1:4382/terminology/corpus');assert.equal(calls.at(-1).init.headers.Authorization,'Bearer '+token);assert.equal(key.value,'');assert.equal(f.busy,false);
   }
 });
});

test('global busy and an active load both block duplicate requests; controls stay locked until settled',async()=>{
 let release,calls=0;await withFetch(()=>{calls++;return new Promise(resolve=>{release=()=>resolve(response());});},async()=>{
   const f=mount();f.busy=true;f.find('terminology-local-token').value=token;await f.button.events.click();assert.equal(calls,0);assert.equal(f.button.disabled,true);f.busy=false;
   const pending=f.button.events.click();assert.equal(calls,1);assert.equal(f.busy,true);assert.equal(f.find('terminology-local-token').value,'');assert.equal(f.find('terminology-local-url').disabled,true);await f.button.events.click();assert.equal(calls,1);release();await pending;assert.equal(f.busy,false);assert.equal(f.button.disabled,false);assert.equal(f.received.length,1);
 });
});

test('successful load releases host lock synchronously before setCorpus, which still requires explicit card choices',async()=>{
 await withFetch(async()=>response(),async()=>{
   const dom=domFixture(),draft={};let local;const chooser=mountTerminologyPanel({container:dom.container,getDraft:()=>draft,getTargets:()=>['ru'],isBusy:()=>local?.busy||false});
   local=mount({onCorpus:value=>chooser.setCorpus(value)});local.find('terminology-local-token').value=token;await local.button.events.click();
   assert.equal(local.errors.length,0);assert.equal(local.received[0].busy,false);assert.equal(local.received[0].tokenValue,'');assert.deepEqual(draft.terminology.corpus,corpus);assert.deepEqual(draft.terminology.selections,[]);assert.equal(draft.terminology.sourceLanguage,'');assert.equal(local.busyChanges[0],true);assert.equal(local.busyChanges.at(-1),false);
 });
});

test('failed load never replaces an existing chooser draft or claims success; code is cleared and controls unlock',async()=>{
 await withFetch(async()=>new Response('{}',{status:503}),async()=>{
   const dom=domFixture(),draft={};const chooser=mountTerminologyPanel({container:dom.container,getDraft:()=>draft,getTargets:()=>['ru']});chooser.setCorpus(corpus);const before=structuredClone(draft);const f=mount({onCorpus:value=>chooser.setCorpus(value)});f.find('terminology-local-token').value=token;await f.button.events.click();assert.equal(f.received.length,0);assert.equal(f.errors.length,1);assert.match(f.status.textContent,/Словарь недоступен/);assert.doesNotMatch(f.status.textContent,/Загружено карточек/);assert.equal(f.find('terminology-local-token').value,'');assert.equal(f.busy,false);assert.equal(f.button.disabled,false);assert.deepEqual(draft,before);
 });
});
