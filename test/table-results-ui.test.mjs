import test from 'node:test';
import assert from 'node:assert/strict';
import {renderTableValues,renderTableTranslationEditor} from '../src/table-results.js';
function dom(){const d={createElement(tag){return {tagName:tag.toUpperCase(),children:[],dataset:{},events:{},textContent:'',value:'',append(...nodes){this.children.push(...nodes);},addEventListener(name,fn){this.events[name]=fn;}};}};return d;}
const all=n=>[n,...(n.children||[]).flatMap(all)];
const snapshot={cells:[{id:'header',sourceText:'Цена <script>',rowStart:0,rowEnd:1,columnStart:0,columnEnd:2},{id:'first',sourceText:'125.00',rowStart:1,rowEnd:2,columnStart:0,columnEnd:1},{id:'second',sourceText:'125.00',rowStart:1,rowEnd:2,columnStart:1,columnEnd:2},{id:'blank',sourceText:'',rowStart:2,rowEnd:3,columnStart:1,columnEnd:2}],holes:[{row:2,startColumn:0,endColumn:1}]};
const cells=()=>snapshot.cells.map(c=>({cellId:c.id,text:c.id==='header'?'Price <script>':c.sourceText}));
test('source and translated cell rendering keeps duplicate amounts and blank distinct from holes',()=>{
 const source=renderTableValues(dom(),snapshot),translated=renderTableValues(dom(),snapshot,cells());
 assert.equal(all(source).filter(n=>n.textContent==='125.00').length,2);assert.equal(all(translated).filter(n=>n.textContent==='125.00').length,2);
 assert.ok(all(source).some(n=>n.textContent==='[Пустая ячейка]'));assert.ok(all(source).some(n=>n.textContent.includes('содержимое не установлено')));assert.ok(all(translated).some(n=>n.textContent==='Price <script>'));assert.ok(!all(translated).some(n=>n.tagName==='SCRIPT'));
 assert.throws(()=>renderTableValues(dom(),snapshot,[...cells().slice(0,3),cells()[2]]),/Повреждён/);
});
test('cell editor returns exact identity coverage, preserves untouched same-valued cell and removes reverted draft',()=>{
 const before=structuredClone(snapshot),updates=[],tableCells=cells(),root=renderTableTranslationEditor({dom:dom(),snapshot,cells:tableCells,idPrefix:'table-en',onChange:value=>updates.push(value)}),inputs=all(root).filter(n=>n.tagName==='TEXTAREA'&&n.dataset.tableCellId);
 const changed=inputs.find(n=>n.dataset.tableCellId==='first');changed.value='126.00';changed.events.input();assert.deepEqual(updates[0].cells.map(c=>c.cellId),snapshot.cells.map(c=>c.id));assert.equal(updates[0].cells.find(c=>c.cellId==='second').text,'125.00');assert.equal(updates[0].cells.find(c=>c.cellId==='blank').text,'');assert.equal(updates[0].cells.find(c=>c.cellId==='first').text,'126.00');
 changed.value='125.00';changed.events.input();assert.equal(updates.at(-1),null);assert.deepEqual(snapshot,before);assert.deepEqual(tableCells,cells());
 const disabled=renderTableTranslationEditor({dom:dom(),snapshot,cells:cells(),idPrefix:'locked',disabled:true,onChange(){}});assert.ok(all(disabled).filter(n=>n.tagName==='TEXTAREA').every(n=>n.disabled));
});
test('archive warnings identify affected cells without hiding source or blocking the per-cell editor',()=>{
 const tableCells=cells(),before=JSON.stringify(tableCells),diagnostics=[{cellId:'header',rule:'name',message:'Имя требует проверки <script>'}];
 const view=renderTableValues(dom(),snapshot,tableCells,diagnostics),nodes=all(view);
 assert.ok(nodes.some(n=>n.textContent.includes('исправьте отмеченные ячейки')));
 assert.ok(nodes.some(n=>n.textContent==='Имя требует проверки <script>'));assert.ok(!nodes.some(n=>n.tagName==='SCRIPT'));
 assert.ok(nodes.some(n=>n.textContent==='Price <script>'));assert.equal(nodes.filter(n=>n.textContent==='125.00').length,2);
 const editor=renderTableTranslationEditor({dom:dom(),snapshot,cells:tableCells,idPrefix:'archive',onChange(){}});
 assert.equal(all(editor).filter(n=>n.tagName==='TEXTAREA'&&n.dataset.tableCellId&&!n.disabled).length,4);
 assert.equal(JSON.stringify(tableCells),before);
});
