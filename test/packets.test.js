import test, {before,after} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import JSZip from 'jszip';
let core,temporary;
before(async()=>{
 temporary=await mkdtemp(resolve(tmpdir(),'pages-packets-'));const root=resolve('.');
 const compiled=await build({stdin:{contents:"export * from './src/core.js'; export * from './src/packets.js';",resolveDir:root},write:false,bundle:true,platform:'browser',format:'esm',target:['es2022'],inject:[resolve('src/globals.js')],define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'browser-aliases',setup(b){b.onResolve({filter:/^node:crypto$/},()=>({path:resolve(root,'src/crypto.js')}));b.onResolve({filter:/^\.\/llm\.js$/},args=>args.importer.includes('/core/')?{path:resolve(root,'src/transport.js')}:null);}}]});
 const filename=resolve(temporary,'packets.mjs');await writeFile(filename,compiled.outputFiles[0].contents);core=await import(pathToFileURL(filename).href);
});
after(async()=>{if(temporary)await rm(temporary,{recursive:true,force:true});});
const clone=structuredClone;
const source=(id='A')=>({id,name:`${id} договор.txt`,clauses:[{id:`${id}-1`,number:'1',text:'Продавец Alpha Ltd. Цена 10 000 USD. Покупатель платит 100% аванс.'}],warnings:[]});
const manual=value=>({value,origin:{kind:'user'}});
const input=packet=>({fields:clone(packet.fields),items:clone(packet.items),packages:clone(packet.packages),expectedVersion:packet.version});
function fixture(extra={}){let documents=[source('A'),source('B')],packets=[],fail=false,writes=0;const repo=core.createPacketRepository({getDocuments:()=>documents,getPackets:()=>packets,savePackets:async next=>{writes++;if(fail)throw Object.assign(Error('Storage full'),{status:507});packets=next;},...extra});return {repo,get documents(){return documents;},set documents(value){documents=value;},get packets(){return packets;},set packets(value){packets=value;},set fail(value){fail=value;},get writes(){return writes;}};}

test('browser packet profiles pin source snapshots, remain after deletion, and isolate other/derived documents',async()=>{
 const f=fixture(),original=clone(f.documents),a=(await f.repo.open({documentId:'A'})).packet,body=input(a);
 body.fields.sellerName=core.quoteEntry(a.source,'A-1','Продавец Alpha Ltd.','Alpha Ltd.');const saved=(await f.repo.save(a.id,body)).packet;
 assert.equal(saved.version,1);assert.equal(saved.history.length,1);assert.deepEqual(f.documents,original);
 f.documents=[];assert.equal(f.repo.get(a.id).packet.source.document.clauses[0].text,original[0].clauses[0].text);
 const historical=source('historical');const pending=f.repo.open({documentId:historical.id,document:historical,jobId:'old-result'});historical.clauses[0].text='MUTATED AFTER OPEN';const history=(await pending).packet;
 assert.ok(!history.source.document.clauses[0].text.includes('MUTATED'));
 const b=(await f.repo.open({documentId:'B',document:original[1]})).packet,revision=(await f.repo.open({documentId:'revision-A',document:{...original[0],id:'revision-A'}})).packet;
 assert.equal(b.fields.sellerName.value,'');assert.equal(revision.fields.sellerName.value,'');assert.notEqual(a.id,revision.id);
 assert.equal((await f.repo.open({documentId:'A',document:original[0]})).packet.id,a.id);
 assert.throws(()=>f.repo.open({documentId:'A',jobId:'missing'}),error=>error.status===404);
 assert.throws(()=>f.repo.open({documentId:'A',document:original[1]}));
 assert.throws(()=>f.repo.open({documentId:'A',job:{id:'job',documents:[source('A')]},document:{...source('A'),name:'different'},jobId:'job'}));
});

test('durable failures preserve previous packets on create/save/delete and stale versions are rejected',async()=>{
 const f=fixture();f.fail=true;await assert.rejects(f.repo.open({documentId:'A'}),{status:507});assert.deepEqual(f.packets,[]);
 f.fail=false;const a=(await f.repo.open({documentId:'A'})).packet,previous=clone(f.packets),body=input(a);body.fields.buyerName=manual('Manual buyer');f.fail=true;
 await assert.rejects(f.repo.save(a.id,body),{status:507});await assert.rejects(f.repo.remove(a.id,0),{status:507});assert.deepEqual(f.packets,previous);
 f.fail=false;await f.repo.save(a.id,body);await assert.rejects(f.repo.save(a.id,body),{status:409});await assert.rejects(f.repo.remove(a.id,0),{status:409});assert.throws(()=>f.repo.preview(a.id,body),{status:409});await assert.rejects(f.repo.export(a.id,0,{format:'json'}),{status:409});
 assert.equal(f.repo.get(a.id).packet.fields.buyerName.value,'Manual buyer');
 const denied=core.createPacketRepository({getDocuments:()=>[source()],getPackets:()=>[],savePackets:async()=>false});await assert.rejects(denied.open({documentId:'A'}),{status:507});
});

test('queued mutations read latest committed state; duplicate simultaneous opens do not fork profiles',async()=>{
 const f=fixture();const [first,second,b]=await Promise.all([f.repo.open({documentId:'A'}),f.repo.open({documentId:'A'}),f.repo.open({documentId:'B'})]);assert.equal(first.packet.id,second.packet.id);assert.equal(f.packets.length,2);assert.notEqual(first.packet.id,b.packet.id);
 const one=input(first.packet),two=input(first.packet);one.fields.buyerName=manual('First');two.fields.buyerName=manual('Second');
 const results=await Promise.allSettled([f.repo.save(first.packet.id,one),f.repo.save(first.packet.id,two)]);assert.equal(results[0].status,'fulfilled');assert.equal(results[1].reason.status,409);assert.equal(f.repo.get(first.packet.id).packet.fields.buyerName.value,'First');
});

test('quotes are bound to exact snapshot and whole numbers; manual edits discard citation; tampered history rejected',async()=>{
 const f=fixture(),a=(await f.repo.open({documentId:'A'})).packet,body=input(a);
 body.fields.contractAmount={value:'10',origin:{kind:'quote',documentId:'A',clauseId:'A-1',quote:'Цена 10'}};
 await assert.rejects(f.repo.save(a.id,body),/Числа|цитата/);
 body.fields.contractAmount={value:'10 000',origin:{kind:'quote',documentId:'B',clauseId:'A-1',quote:'Цена 10 000 USD.'}};await assert.rejects(f.repo.save(a.id,body),/исходнику/);
 body.fields.contractAmount=core.quoteEntry(a.source,'A-1','Цена 10 000 USD.','10 000');const saved=(await f.repo.save(a.id,body)).packet;
 const changed=core.manualEntry('15000',saved.fields.contractAmount);assert.deepEqual(changed,{value:'15000',origin:{kind:'user'}});assert.equal(saved.fields.contractAmount.origin.kind,'quote');
 const tampered=clone(saved);tampered.history[0].snapshot.fields.contractAmount.value='99999';f.packets=[tampered];assert.throws(()=>f.repo.get(a.id),/истори|сумм|цитат/);
});

test('preview preserves unknown, zero, conflicts, packing links and every visible missing field',async()=>{
 const f=fixture(),a=(await f.repo.open({documentId:'A'})).packet;let body=input(a);
 const blank=f.repo.preview(a.id,body).preview;assert.equal(blank.totals.amount,null);const missing=blank.documents.invoice.missing.map(x=>x.key||x.label).join(' ');assert.match(missing,/contractDate|Дата договора/);assert.match(missing,/sellerCountry|Страна продавца/);
 body.fields.currency=manual('USD');body.items=[{id:'goods',fields:{description:manual('Steel valves'),quantity:manual('1'),unitPrice:manual('0')}}];body.packages=[{id:'pack',itemIds:['goods'],fields:{grossWeight:manual('1'),netWeight:manual('2')}}];
 const zero=f.repo.preview(a.id,body).preview;assert.equal(zero.totals.amount,'0');assert.ok(zero.issues.some(i=>i.severity==='conflict'));assert.ok(!zero.documents.invoice.missing.some(x=>/сумма строки/i.test(x.label)));
 body.items[0].fields.amount=manual('4');const conflicted=f.repo.preview(a.id,body).preview;assert.equal(conflicted.totals.amount,null);assert.ok(conflicted.documents.invoice.missing.some(x=>/сумма/i.test(x.label)));
 body.packages[0].itemIds=['absent'];assert.throws(()=>f.repo.preview(a.id,body),/неизвестный/);
});

test('actual browser ZIP contains four valid DOCX plus JSON history, unknowns and exact values without inventing dates/accounts',async()=>{
 const f=fixture(),doc=source();doc.name='../../strange <source>.txt';const a=(await f.repo.open({documentId:'A',document:doc})).packet,body=input(a);
 body.fields.sellerName=manual('Alpha & <Ltd>');body.fields.currency=manual('USD');body.fields.paymentTerms=manual('100% advance; payment date unknown');body.items=[{id:'goods',fields:{description:manual('Steel valve QX'),quantity:manual('2.5'),unit:manual('pcs'),unitPrice:manual('12.34')}}];
 const saved=(await f.repo.save(a.id,body)).packet,exported=await f.repo.export(a.id,saved.version,{type:'all',format:'zip'});
 assert.ok(exported.blob instanceof Blob);assert.match(exported.filename,/^document-drafts-[a-z0-9-]+\.zip$/);const zip=await JSZip.loadAsync(await exported.blob.arrayBuffer());const entries=Object.keys(zip.files).filter(name=>!zip.files[name].dir);assert.equal(entries.filter(n=>n.endsWith('.docx')).length,4);assert.equal(entries.filter(n=>n.endsWith('.json')).length,1);
 const json=JSON.parse(await zip.file(entries.find(n=>n.endsWith('.json'))).async('string'));assert.deepEqual(json.packet.source.document,doc);assert.equal(json.packet.history.length,1);assert.equal(json.packet.fields.invoiceDate.value,'');assert.equal(json.packet.fields.sellerAccount.value,'');
 const xmls=[];for(const name of entries.filter(n=>n.endsWith('.docx'))){const documentZip=await JSZip.loadAsync(await zip.file(name).async('uint8array'));xmls.push(await documentZip.file('word/document.xml').async('string'));}
 const all=xmls.join('\n');assert.ok(all.includes('Steel valve QX'));assert.ok(all.includes('30.85'));assert.ok(all.includes('Alpha &amp; &lt;Ltd&gt;'));assert.ok(all.includes('Not set'));assert.ok(all.includes('100% advance; payment date unknown'));assert.deepEqual(f.repo.get(a.id).packet,saved);
});

test('export refuses a packet replaced while file generation is in flight',async()=>{
 let release;const f=fixture({exporter:async()=>{await new Promise(resolve=>release=resolve);return {blob:new Blob(['test']),filename:'x.json'};}}),a=(await f.repo.open({documentId:'A'})).packet;
 const exporting=f.repo.export(a.id,0,{format:'json'});const body=input(a);body.fields.buyerName=manual('New version');await f.repo.save(a.id,body);release();await assert.rejects(exporting,{status:409});
});

function domFixture(){
 const elements=new Map();const descendants=e=>(e.children||[]).flatMap(child=>[child,...descendants(child)]);
 const match=(e,s)=>{if(['input','textarea','select','button'].includes(s))return e.tagName===s.toUpperCase();const key=s.match(/\[data-([\w-]+)\]/)?.[1]?.replace(/-([a-z])/g,(_,c)=>c.toUpperCase());return !!key&&Object.hasOwn(e.dataset,key)&&(!s.endsWith(':checked')||e.checked);};
 const node=tag=>({tagName:tag.toUpperCase(),value:'',textContent:'',children:[],dataset:{},events:{},checked:false,disabled:false,hidden:false,append(...items){this.children.push(...items);},prepend(...items){this.children.unshift(...items);},replaceChildren(...items){this.children=[...items];},addEventListener(type,fn){this.events[type]=fn;},querySelectorAll(selectors){return descendants(this).filter(e=>selectors.split(',').some(s=>match(e,s.trim())));},showModal(){this.open=true;},close(){this.open=false;},scrollIntoView(){}});
 const $=id=>{if(!elements.has(id))elements.set(id,node('div'));return elements.get(id);};
 globalThis.document={getElementById:$,createElement:node,createTextNode:text=>({textContent:text,children:[],dataset:{}}),querySelector:()=>null};
 return {$,field:key=>descendants($('packet-fields')).find(e=>e.dataset.packetPath==='fields.'+key)?.children.find(e=>['INPUT','TEXTAREA'].includes(e.tagName))};
}
test('ported editor retains dirty draft on storage/stale failure, blocks source switch, clears removed clean selection',async()=>{
 const oldDocument=globalThis.document;try{const dom=domFixture(),f=fixture(),errors=[];let fail=false;
 const ui=core.mountPackets({getDocuments:()=>f.documents,getPackets:()=>f.packets,savePackets:async next=>{if(fail)throw Object.assign(Error('IDB full'),{status:507});f.packets=next;},onError:e=>errors.push(e)});
 await ui.open({documentId:'A'});const id=ui.state.packet.id;dom.field('buyerName').value='Local buyer';dom.field('buyerName').events.input();
 await ui.open({documentId:'B'});assert.equal(ui.state.packet.id,id);assert.equal(ui.dirty(),true);assert.equal(ui.reset(),false);
 fail=true;await ui.save();assert.equal(ui.dirty(),true);assert.equal(ui.state.draft.fields.buyerName.value,'Local buyer');assert.equal(f.packets[0].version,0);assert.equal(errors.at(-1).status,507);
 fail=false;await ui.save();assert.equal(ui.state.packet.version,1);assert.equal(ui.dirty(),false);await ui.open({documentId:'B'});assert.equal(ui.state.draft.fields.buyerName.value,'');
 f.packets=[];ui.sync();assert.equal(ui.state.packet,null);assert.equal(dom.$('packet-panel').hidden,true);
 }finally{globalThis.document=oldDocument;}
});


test('editor stale save preserves local values until explicit discard/reload; quote changes remove provenance',async()=>{
 const oldDocument=globalThis.document;try{const dom=domFixture(),f=fixture();
 const ui=core.mountPackets({getDocuments:()=>f.documents,getPackets:()=>f.packets,savePackets:async next=>{f.packets=next;},onError:()=>{}});
 await ui.open({documentId:'A'});const id=ui.state.packet.id;dom.field('buyerName').value='Local buyer';dom.field('buyerName').events.input();
 const remote=input(f.packets[0]);remote.fields.sellerName=manual('Remote seller');await f.repo.save(id,remote);
 await ui.save();assert.equal(ui.state.stale,true);assert.equal(ui.state.packet.version,0);assert.equal(ui.state.draft.fields.buyerName.value,'Local buyer');assert.equal(dom.$('packet-reload').disabled,true);
 ui.discard();await ui.reload();assert.equal(ui.state.packet.version,1);assert.equal(ui.state.stale,false);assert.equal(ui.state.draft.fields.sellerName.value,'Remote seller');
 ui.state.quoteTarget={def:core.packetSchema.fields.find(d=>d.key==='sellerName'),path:['fields','sellerName']};dom.$('packet-quote-clause').value='A-1';dom.$('packet-quote-text').value='Продавец Alpha Ltd.';dom.$('packet-quote-value').value='Alpha Ltd.';ui.applyQuote();assert.equal(ui.state.draft.fields.sellerName.origin.documentId,'A');
 dom.field('sellerName').value='Manual replacement';dom.field('sellerName').events.input();assert.deepEqual(ui.state.draft.fields.sellerName,{value:'Manual replacement',origin:{kind:'user'}});
 }finally{globalThis.document=oldDocument;}
});
