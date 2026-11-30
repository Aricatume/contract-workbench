import test from 'node:test';
import assert from 'node:assert/strict';
import {mountTableGeometryPanel} from '../src/table-geometry-panel.js';
import {importDoclingDocument} from '../core/document-ingestion.js';
import {readTableContent} from '../core/table-content.js';
import {prepareTableGeometryReview} from '../core/table-geometry-review.js';

const ref=$ref=>({$ref});
function source(name='Synthetic A'){
  const group=(id,children=[])=>({self_ref:id,parent:null,children:children.map(ref),name:'root',label:'unspecified',content_layer:'body'});
  const cell=(text,row,col)=>({text,start_row_offset_idx:row,end_row_offset_idx:row+1,start_col_offset_idx:col,end_col_offset_idx:col+1,row_span:1,col_span:1});
  return importDoclingDocument({schema_name:'DoclingDocument',version:'1.12.0',name,body:group('#/body',['#/tables/0']),furniture:group('#/furniture'),groups:[],texts:[],tables:[{self_ref:'#/tables/0',parent:ref('#/body'),children:[],label:'table',content_layer:'body',prov:[],data:{num_rows:2,num_cols:3,orientation:'rot_0',table_cells:[cell('Gasket <literal>',0,0),cell('10 kg',0,1),cell('',0,2),cell('250.00',1,2)]}}],pages:{}},{sourceFileHash:'a'.repeat(64),filename:name+'.pdf',extractorVersion:'docling/2.154.0;docling-core/2.108.0',options:{}});
}
const defaultSource=await source();
function fixture(document=structuredClone(defaultSource),options={}){
  const dom={};dom.createElement=tag=>({ownerDocument:dom,tagName:tag.toUpperCase(),children:[],events:{},dataset:{},textContent:'',value:'',disabled:false,hidden:false,checked:false,append(...items){this.children.push(...items);},replaceChildren(...items){this.children=[...items];},setAttribute(key,value){this[key]=value;},addEventListener(type,fn){this.events[type]=fn;}});dom.createTextNode=text=>({textContent:text,children:[]});const container=dom.createElement('section');
  const nodes=node=>[node,...(node.children||[]).flatMap(nodes)];let current=document,hostBusy=false,ownBusy=false;const created=[],errors=[],views=[];
  const panel=mountTableGeometryPanel({container,getDocument:()=>current,isBusy:()=>hostBusy||ownBusy,onBusyChange:value=>{ownBusy=value;},onCreated:async value=>{created.push(value);if(options.adopt!==false){current=value;panel.sync();}return options.saved!==false;},onError:error=>errors.push(error),onViewSource:(doc,id)=>views.push({document:doc,clauseId:id}),...options});
  const find=id=>nodes(container).find(node=>node.id===id);const change=(id,value,event='change')=>{const node=find(id);if(node.type==='checkbox')node.checked=value;else node.value=String(value);return node.events[event]?.();};
  return {panel,created,errors,views,find,nodes:()=>nodes(container),click:id=>find(id).events.click(),change,visible:()=>nodes(container).map(node=>node.textContent).join(' '),get current(){return current;},set current(value){current=value;panel.sync();},set hostBusy(value){hostBusy=value;panel.sync();},get busy(){return ownBusy;}};
}
function stageDown(f,cellIndex){const view=readTableContent(f.current,f.current.clauses[0].id);f.change('table-geometry-cell',view.cells[cellIndex].id);f.change('table-geometry-rowEnd',2,'input');f.click('table-geometry-stage');}

test('actual core: explicit multi-cell expansion creates a separate adopted source without changing any cell text',async()=>{
  const original=await source(),before=JSON.stringify(original),f=fixture(original),view=readTableContent(original,original.clauses[0].id);
  assert.equal(f.created.length,0);assert.equal(f.find('table-geometry-create').disabled,true);assert.match(f.find('table-geometry-before').textContent,/строки 1–1, столбцы 1–1/);assert.equal(f.find('table-geometry-rowStart').value,'1');assert.ok(f.visible().includes('Gasket <literal>'));
  stageDown(f,0);stageDown(f,1);await f.click('table-geometry-preview');assert.deepEqual(f.errors,[]);assert.match(f.find('table-geometry-preview-body').children.map(node=>node.textContent).join(' '),/Будет: строки 1–2/);assert.equal(f.find('table-geometry-create').disabled,true);
  f.change('table-geometry-operator','AB','input');f.change('table-geometry-confirm',true);await f.click('table-geometry-create');assert.deepEqual(f.errors,[]);assert.equal(f.created.length,1);assert.notEqual(f.current.id,original.id);assert.equal(JSON.stringify(original),before);
  const next=readTableContent(f.current,f.current.clauses[0].id);assert.deepEqual(next.cells.map(cell=>cell.sourceText),view.cells.map(cell=>cell.sourceText));assert.deepEqual(next.cells.map(cell=>cell.id),view.cells.map(cell=>cell.id));assert.deepEqual(next.cells.slice(0,2).map(cell=>cell.rowEnd),[2,2]);assert.equal(next.holes.length,0);assert.equal(f.current.provenance.decision.operatorLabel,'AB');assert.equal(f.current.provenance.decision.confirmed,true);assert.match(f.find('table-geometry-status').textContent,/Новая редакция создана отдельно/);assert.equal(f.panel.dirty(),false);assert.equal(f.busy,false);
});
test('actual core rejects expansion into a known empty cell and leaves the original and controls unapproved',async()=>{
  const doc=await source(),before=JSON.stringify(doc),f=fixture(doc),view=readTableContent(doc,doc.clauses[0].id);f.change('table-geometry-cell',view.cells[1].id);f.change('table-geometry-columnEnd',3,'input');f.click('table-geometry-stage');await f.click('table-geometry-preview');
  assert.equal(f.errors.at(-1).code,'TABLE_GEOMETRY_OVERLAP');assert.equal(f.find('table-geometry-confirm').disabled,true);f.change('table-geometry-confirm',true);await f.click('table-geometry-create');assert.equal(f.created.length,0);assert.equal(JSON.stringify(doc),before);assert.equal(f.busy,false);
});
test('document drafts never cross sources, restore A after B, and invalidate when the same source changes',async()=>{
  const a=await source('A'),b=await source('B'),f=fixture(a);stageDown(f,0);await f.click('table-geometry-preview');f.change('table-geometry-operator','A-only','input');f.change('table-geometry-confirm',true);
  f.current=b;assert.equal(f.find('table-geometry-operator').value,'');assert.equal(f.find('table-geometry-confirm').checked,false);assert.equal(f.find('table-geometry-preview').disabled,true);assert.match(f.find('table-geometry-proposals').children[0].textContent,/ещё не выбраны/);
  f.current=a;assert.equal(f.find('table-geometry-operator').value,'A-only');assert.equal(f.find('table-geometry-confirm').checked,false);assert.match(f.find('table-geometry-proposals').children[0].textContent,/: 1/);
  a.name='A revised source';f.panel.sync();assert.equal(f.find('table-geometry-preview').disabled,true);assert.equal(f.find('table-geometry-operator').value,'');assert.equal(f.panel.dirty(),false);assert.ok(f.errors.length>0,'Changed native extraction must not bypass source validation');
});
test('pending preview locks controls and a late result cannot attach to a different active source',async()=>{
  let release;const f=fixture(await source('A'),{prepare:input=>new Promise(resolve=>{release=()=>resolve(prepareTableGeometryReview(input));})});stageDown(f,0);const work=f.click('table-geometry-preview');assert.equal(f.busy,true);assert.equal(f.panel.reset(),false);assert.equal(f.find('table-geometry-table').disabled,true);f.current=await source('B');release();await work;assert.equal(f.busy,false);assert.match(f.errors.at(-1).message,/исходник изменился/);assert.equal(f.find('table-geometry-confirm').disabled,true);assert.equal(f.find('table-geometry-create').disabled,true);assert.equal(f.created.length,0);
});
test('editing a reviewed range or operator label clears approval; memory-only adoption is reported honestly',async()=>{
  const f=fixture(await source(),{saved:false});stageDown(f,0);await f.click('table-geometry-preview');f.change('table-geometry-operator','AB','input');f.change('table-geometry-confirm',true);f.change('table-geometry-operator','CD','input');assert.equal(f.find('table-geometry-confirm').checked,false);
  f.change('table-geometry-confirm',true);f.change('table-geometry-rowEnd',1,'input');assert.equal(f.find('table-geometry-create').disabled,true);assert.equal(f.find('table-geometry-confirm').checked,false);await f.click('table-geometry-preview');f.change('table-geometry-confirm',true);await f.click('table-geometry-create');assert.equal(f.created.length,1);assert.match(f.find('table-geometry-status').textContent,/только в этой вкладке/);
});
test('original view receives the exact selected source, unavailable tables stay read-only, and the host busy lock is honored',async()=>{
  const f=fixture();await f.click('table-geometry-original');assert.equal(f.views[0].document,f.current);assert.equal(f.views[0].clauseId,f.current.clauses[0].id);f.hostBusy=true;await f.click('table-geometry-original');assert.equal(f.views.length,1);assert.equal(f.find('table-geometry-stage').disabled,true);f.hostBusy=false;
  f.current={id:'plain',name:'Plain.txt',clauses:[{id:'c1',text:'No table'}]};assert.match(f.find('table-geometry-status').textContent,/нет доступной карты ячеек/);assert.equal(f.find('table-geometry-create').disabled,true);assert.deepEqual(f.errors,[]);
});
test('discarding a removed document clears only its draft and releases the dirty guard once no proposals remain',async()=>{
  const a=await source('A'),b=await source('B'),f=fixture(a);stageDown(f,0);f.change('table-geometry-operator','A-only','input');f.current=b;stageDown(f,1);f.change('table-geometry-operator','B-only','input');
  assert.equal(f.panel.discardDocument(a.id),true);assert.equal(f.panel.dirty(),true);assert.equal(f.find('table-geometry-operator').value,'B-only');assert.match(f.find('table-geometry-proposals').children[0].textContent,/: 1/);
  f.current=a;assert.equal(f.find('table-geometry-operator').value,'');assert.equal(f.find('table-geometry-preview').disabled,true);f.current=b;assert.equal(f.find('table-geometry-operator').value,'B-only');assert.equal(f.find('table-geometry-preview').disabled,false);
  f.current=null;assert.equal(f.panel.discardDocument(b.id),true);assert.equal(f.panel.dirty(),false);assert.equal(f.panel.discardDocument(b.id),true);assert.equal(f.created.length,0);
});
test('discardDocument refuses active or host-busy changes without losing proposals, then can clear the selected draft',async()=>{
  let release;const f=fixture(await source('A'),{prepare:input=>new Promise(resolve=>{release=()=>resolve(prepareTableGeometryReview(input));})});stageDown(f,0);const id=f.current.id;f.hostBusy=true;assert.equal(f.panel.discardDocument(id),false);assert.equal(f.panel.dirty(),true);f.hostBusy=false;
  const work=f.click('table-geometry-preview');assert.equal(f.panel.discardDocument(id),false);assert.equal(f.panel.dirty(),true);release();await work;assert.equal(f.panel.discardDocument(id),true);assert.equal(f.panel.dirty(),false);assert.equal(f.find('table-geometry-create').disabled,true);assert.equal(f.find('table-geometry-preview').disabled,true);assert.equal(f.find('table-geometry-confirm').checked,false);
});
