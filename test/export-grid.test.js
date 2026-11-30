import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {DOMParser} from '@xmldom/xmldom';
import {parseFile} from '../src/documents.js';
import {exportSourceDocument} from '../core/export.js';

const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const paragraph=text=>`<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell=text=>`<w:tc>${paragraph(text)}</w:tc>`;
async function parseTable(body){
 const zip=new JSZip();
 zip.file('word/document.xml',`<w:document xmlns:w="${ns}"><w:body><w:tbl>${body}</w:tbl></w:body></w:document>`);
 return parseFile(new File([await zip.generateAsync({type:'uint8array'})],'synthetic-invoice.docx'));
}
async function exportedXml(document){
 const result=await exportSourceDocument(document,'docx');
 const zip=await JSZip.loadAsync(result.buffer);
 return new DOMParser().parseFromString(await zip.file('word/document.xml').async('string'),'application/xml');
}
const all=(node,name)=>Array.from(node.getElementsByTagNameNS(ns,name));
const lines=xml=>all(xml,'p').map(p=>all(p,'t').map(t=>t.textContent).join(''));

test('DOCX skipped leading grid cell exports exact numbered row/cell text, not a shifted grid',async()=>{
 const document=await parseTable(`<w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${cell('Quantity: 10')}</w:tr><w:tr>${cell('Unit price: USD 20')}</w:tr>`);
 assert.deepEqual(document.sourceBlocks[0].table.rows.map(r=>r.cells.map(c=>c.column)),[[2],[1]]);
 const before=JSON.stringify(document),xml=await exportedXml(document);
 assert.equal(all(xml,'tbl').length,0);
 assert.deepEqual(lines(xml),['Строка 1, столбец 1: [содержимое не установлено]','','Строка 1, столбец 2:','Quantity: 10','','Строка 2, столбец 1:','Unit price: USD 20','','Строка 2, столбец 2: [содержимое не установлено]']);
 assert.equal(JSON.stringify(document),before);
});

test('consecutive rectangular DOCX cells still export a table with values in their original rows',async()=>{
 const document=await parseTable(`<w:tr>${cell('Item')}${cell('Quantity')}${cell('Unit price')}</w:tr><w:tr>${cell('Valve A')}${cell('10')}${cell('USD 20')}</w:tr><w:tr>${cell('Valve B')}${cell('')}${cell('EUR 30')}</w:tr>`);
 const xml=await exportedXml(document);
 assert.equal(all(xml,'tbl').length,1);
 assert.deepEqual(all(xml,'tr').map(row=>all(row,'tc').map(c=>all(c,'t').map(t=>t.textContent).join(''))),[
  ['Item','Quantity','Unit price'],['Valve A','10','USD 20'],['Valve B','','EUR 30']
 ]);
 assert.ok(!lines(xml).some(line=>/^\[(?:Строка|Столбец|Таблица)/.test(line)));
});

test('missing middle, duplicated and reordered column markers never silently renumber values',async()=>{
 for(const columns of [[1,3],[1,1],[2,1]]){
  const text=['[Таблица 1]','[Строка 1]',`[Столбец ${columns[0]}]`,'Quantity: 10',`[Столбец ${columns[1]}]`,'Unit price: USD 20','[/Строка]','[/Таблица 1]'].join('\n');
  const xml=await exportedXml({id:'synthetic',name:'Invoice',clauses:[{id:'c1',kind:'table',text}]});
  assert.equal(all(xml,'tbl').length,0);
  assert.deepEqual(lines(xml),text.split('\n'));
 }
});
