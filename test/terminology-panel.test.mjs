import test from 'node:test';
import assert from 'node:assert/strict';
import {mountTerminologyPanel} from '../src/terminology-panel.js';
import {buildTerminologyCorpus,selectTerminology} from '../core/terminology-corpus.js';

function term({id='term-seal',status='ready',version=1,source='seal',meaning='Rotating shaft seal',rows='| ru | уплотнение вала |\n| zh | 轴封 |',example='Synthetic fixture only.'}={}){return `---\nkind: terminology-term\nid: ${id}\nversion: ${version}\nstatus: ${status}\n---\n# ${source}\n\n## Термин\n\n| Поле | Значение |\n| --- | --- |\n| Исходный язык | en |\n| Исходный текст | ${source} |\n| Область | Synthetic pump components |\n| Значение | ${meaning} |\n| Исключения | Not a company stamp |\n| Пример | ${example} |\n\n## Переводы\n\n| Язык | Перевод |\n| --- | --- |\n${rows}\n`;}
const reference=`---\nkind: terminology-reference\nid: reference-pumps\nversion: 1\nstatus: ready\n---\n# Справка\n\n## Справка\n\n| Поле | Значение |\n| --- | --- |\n| Область | Synthetic pumps |\n| Назначение | Explain context |\n| Источник | Synthetic author |\n\n## Материал\n<script>doNotExecute()</script>\n![[other-file.md]]\n`;
const corpus=(options={})=>buildTerminologyCorpus({version:'synthetic-1',files:[{path:'65 Термины/seal.md',markdown:term(options)}]});
const file=(name,text)=>new File([text],name,{type:name.endsWith('.json')?'application/json':'text/markdown'});
function domFixture(){const dom={};dom.createElement=tag=>({ownerDocument:dom,tagName:tag.toUpperCase(),children:[],events:{},dataset:{},textContent:'',value:'',disabled:false,hidden:false,checked:false,clicks:0,append(...items){this.children.push(...items);},replaceChildren(...items){this.children=[...items];},setAttribute(key,value){this[key]=value;},addEventListener(type,fn){this.events[type]=fn;},click(){this.clicks++;return this.events.click?.();}});dom.createTextNode=text=>({textContent:text,children:[]});const container=dom.createElement('section');const all=()=>{const walk=node=>[node,...node.children.flatMap(walk)];return walk(container);};return {container,all,find:id=>all().find(node=>node.id===id),text:()=>all().map(node=>node.textContent).join('\n')};}
function fixture(){const dom=domFixture(),A={},B={};let current=A,targets=['ru','zh'],busy=false;const changes=[],errors=[],busyChanges=[];const panel=mountTerminologyPanel({container:dom.container,getDraft:()=>current,getTargets:()=>targets,isBusy:()=>busy,onChange:(value,ref)=>changes.push({value,ref}),onBusyChange:value=>busyChanges.push(value),onError:error=>errors.push(error)});return {...dom,A,B,panel,changes,errors,busyChanges,get current(){return current;},set current(value){current=value;panel.sync();},set targets(value){targets=value;panel.sync();},set busy(value){busy=value;panel.sync();},change(id,value){const node=dom.find(id);if(node.type==='checkbox')node.checked=value;else node.value=value;return node.events.change();},click:id=>dom.find(id).events.click()};}
const selectLanguage=f=>f.change('terminology-source-language','en');
const selectTerm=f=>f.change('terminology-card-term-seal',true);

test('mount has no selection or file side effect; explicit import preserves raw Markdown and never promotes a draft',async()=>{
 const f=fixture();assert.deepEqual(f.A,{});assert.equal(f.changes.length,0);assert.equal(f.find('terminology-files').clicks,0);
 await f.click('terminology-choose');assert.equal(f.find('terminology-files').clicks,1);
 const markdown=term({status:'draft'}).replaceAll('\n','\r\n');assert.equal(await f.panel.loadFiles([file('draft.md',markdown)]),true);
 assert.equal(f.A.terminology.corpus.cards[0].source.markdown,markdown);assert.equal(f.A.terminology.sourceLanguage,'');assert.deepEqual(f.A.terminology.selections,[]);assert.equal(f.find('terminology-card-term-seal').disabled,true);assert.match(f.text(),/Черновик/);assert.equal(f.A.terminology.corpus.cards[0].status,'draft');assert.equal(f.changes.length,1);
});

test('selection requires explicit source language and carries exact id/version/SHA/scope/meaning',()=>{
 const f=fixture(),snapshot=corpus();f.panel.setCorpus(snapshot);assert.deepEqual(f.A.terminology.selections,[]);assert.equal(f.find('terminology-card-term-seal').disabled,true);selectLanguage(f);assert.equal(f.find('terminology-card-term-seal').disabled,false);selectTerm(f);
 const card=snapshot.cards[0];assert.deepEqual(f.A.terminology.selections,[{id:card.id,version:card.version,cardSha256:card.source.sha256,domain:card.content.domain,meaning:card.content.meaning}]);const result=f.panel.validate();assert.equal(result.terms[0].translations.zh,'轴封');assert.equal(result.terms[0].meaning,'Rotating shaft seal');assert.equal(result.semanticCorrectnessEstablished,false);assert.equal(f.changes.at(-1).ref,f.A);
});

test('zh is exact: a zh-Hans entry cannot satisfy zh and target changes never silently rewrite choices',()=>{
 const f=fixture();f.panel.setCorpus(corpus({rows:'| ru | уплотнение вала |\n| zh-Hans | 轴封 |'}));selectLanguage(f);assert.equal(f.find('terminology-card-term-seal').disabled,true);assert.match(f.text(),/Нет точного перевода для: zh\./);
 f.targets=['ru','zh-Hans'];selectTerm(f);assert.equal(f.A.terminology.selections.length,1);f.targets=['zh'];assert.equal(f.A.terminology.selections.length,1);assert.throws(()=>f.panel.validate(),/нет непустого перевода/);assert.equal(f.find('terminology-validation').hidden,false);
 f.change('terminology-card-term-seal',false);assert.equal(f.A.terminology.selections.length,0);assert.doesNotThrow(()=>f.panel.validate());
});

test('A to B to A keeps exact separate document choices; new document starts empty',()=>{
 const f=fixture();f.panel.setCorpus(corpus());selectLanguage(f);selectTerm(f);const before=structuredClone(f.A.terminology);f.current=f.B;assert.equal(f.find('terminology-card-term-seal'),undefined);assert.equal(f.B.terminology,undefined);
 f.panel.setCorpus(corpus({version:2,meaning:'New fixture sense'}));selectLanguage(f);assert.equal(f.B.terminology.selections.length,0);f.current=f.A;assert.deepEqual(f.A.terminology,before);assert.equal(f.find('terminology-card-term-seal').checked,true);assert.equal(f.find('terminology-source-language').value,'en');
});

test('replacement snapshot clears selection and cannot reuse a stale card binding',()=>{
 const f=fixture();f.panel.setCorpus(corpus());selectLanguage(f);selectTerm(f);const old=f.A.terminology.selections;
 f.panel.setCorpus(corpus({version:2,meaning:'Stationary fixture sense'}));assert.deepEqual(f.A.terminology.selections,[]);assert.equal(f.A.terminology.sourceLanguage,'en');assert.throws(()=>selectTerminology({corpus:f.A.terminology.corpus,selections:old,sourceLanguage:'en',targetLanguages:['ru']}),/изменились/);
});

test('same term meanings remain visible and a second conflicting selection is rejected without replacing the first',()=>{
 const f=fixture();f.panel.setCorpus(buildTerminologyCorpus({version:'conflict-fixture',files:[{path:'shaft.md',markdown:term()},{path:'stamp.md',markdown:term({id:'term-stamp',meaning:'Official company stamp',rows:'| ru | печать |\n| zh | 印章 |'})}]}));selectLanguage(f);selectTerm(f);f.change('terminology-card-term-stamp',true);assert.equal(f.A.terminology.selections.length,1);assert.equal(f.A.terminology.selections[0].id,'term-seal');assert.equal(f.find('terminology-card-term-stamp').checked,false);assert.match(f.errors.at(-1).message,/несколько смыслов/);assert.match(f.text(),/Official company stamp/);assert.match(f.text(),/Rotating shaft seal/);
});

test('raw cards, source paths and reference material are text nodes, not links or executable HTML',async()=>{
 const f=fixture();await f.panel.loadFiles([file('ref.md',reference),file('term.md',term({example:'<img src=x onerror=doNotExecute()> [link](https://example.invalid)'}))]);
 assert.equal(f.all().filter(node=>['SCRIPT','IMG','A'].includes(node.tagName)).length,0);assert.ok(f.all().some(node=>node.tagName==='PRE'&&node.textContent===reference));assert.match(f.text(),/Файл: ref\.md/);assert.match(f.text(),/Not a company stamp/);
 f.change('terminology-card-reference-pumps',true);assert.equal(f.panel.validate().references[0].material,'<script>doNotExecute()</script>\n![[other-file.md]]\n');assert.equal(f.panel.validate().terms.length,0);
});

test('compiled JSON validates source replay; tampered imports and mixed files leave existing selections unchanged',async()=>{
 const f=fixture(),snapshot=corpus();assert.equal(await f.panel.loadFiles([file('compiled.json',JSON.stringify(snapshot))]),true);selectLanguage(f);selectTerm(f);const before=structuredClone(f.A.terminology);const tampered=structuredClone(snapshot);tampered.cards[0].content.translations[0].text='FORGED';
 assert.equal(await f.panel.loadFiles([file('bad.json',JSON.stringify(tampered))]),false);assert.deepEqual(f.A.terminology,before);assert.match(f.errors.at(-1).message,/не совпали/);
 assert.equal(await f.panel.loadFiles([file('x.json','{}'),file('x.md',term())]),false);assert.deepEqual(f.A.terminology,before);
});

test('late file completion after A to B to A cannot install a stale corpus',async()=>{
 const f=fixture(),text=term();let resolve;const delayed={name:'delayed.md',size:Buffer.byteLength(text),arrayBuffer:()=>new Promise(done=>{resolve=()=>done(new TextEncoder().encode(text).buffer);})};const pending=f.panel.loadFiles([delayed]);assert.equal(f.panel.busy(),true);assert.equal(f.find('terminology-choose').disabled,true);f.current=f.B;f.current=f.A;resolve();assert.equal(await pending,false);assert.deepEqual(f.A,{});assert.deepEqual(f.B,{});assert.equal(f.changes.length,0);assert.equal(f.panel.busy(),false);assert.deepEqual(f.busyChanges,[true,false]);
});

test('external busy locks edits, and busy state acquired during a file read discards that pending import',async()=>{
 const f=fixture();f.panel.setCorpus(corpus());selectLanguage(f);f.busy=true;assert.equal(f.find('terminology-card-term-seal').disabled,true);selectTerm(f);assert.deepEqual(f.A.terminology.selections,[]);assert.throws(()=>f.panel.setCorpus(corpus()),/завершения/);f.busy=false;
 let resolve;const text=term({version:2}),pending=f.panel.loadFiles([{name:'delayed.md',size:Buffer.byteLength(text),arrayBuffer:()=>new Promise(done=>{resolve=()=>done(new TextEncoder().encode(text).buffer);})}]);f.busy=true;resolve();assert.equal(await pending,false);assert.equal(f.A.terminology.corpus.cards[0].version,1);
});

test('duplicate source paths, malformed UTF-8 and oversize cards fail before any draft replacement',async()=>{
 const f=fixture();assert.equal(await f.panel.loadFiles([file('same.md',term()),file('same.md',term({id:'other'}))]),false);assert.match(f.errors.at(-1).message,/Путь карточки повторён/);assert.deepEqual(f.A,{});
 assert.equal(await f.panel.loadFiles([new File([new Uint8Array([0xc3,0x28])],'bad.md')]),false);assert.deepEqual(f.A,{});let reads=0;
 assert.equal(await f.panel.loadFiles([{name:'big.md',size:128001,arrayBuffer:()=>{reads++;}}]),false);assert.equal(reads,0);assert.deepEqual(f.A,{});
});

test('reset invalidates pending file reads without deleting the current document dictionary',async()=>{
 const f=fixture();f.panel.setCorpus(corpus());selectLanguage(f);selectTerm(f);const before=structuredClone(f.A);let resolve;const text=term({version:2});const pending=f.panel.loadFiles([{name:'pending.md',size:Buffer.byteLength(text),arrayBuffer:()=>new Promise(done=>{resolve=()=>done(new TextEncoder().encode(text).buffer);})}]);f.panel.reset();resolve();assert.equal(await pending,false);assert.deepEqual(f.A,before);assert.equal(f.find('terminology-card-term-seal').checked,true);
});

test('invalid restored choices can be removed individually without changing other bindings',()=>{
 const f=fixture();f.panel.setCorpus(buildTerminologyCorpus({version:'two-fixture',files:[{path:'seal.md',markdown:term()},{path:'gasket.md',markdown:term({id:'term-gasket',source:'gasket'})}]}));selectLanguage(f);selectTerm(f);f.change('terminology-card-term-gasket',true);const retained=structuredClone(f.A.terminology.selections[1]);f.targets=['fr'];assert.throws(()=>f.panel.validate());f.change('terminology-card-term-seal',false);assert.deepEqual(f.A.terminology.selections,[retained]);assert.throws(()=>f.panel.validate());f.change('terminology-card-term-gasket',false);assert.doesNotThrow(()=>f.panel.validate());
});
