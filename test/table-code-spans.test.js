import test from 'node:test';
import assert from 'node:assert/strict';
import {tableUnicodeCodeSpans,tableCodeLiteralCount} from '../core/table-code-spans.js';
import {prepareTableTranslation,translateTable,validateTableTranslation,inspectArchivedTableTranslation} from '../core/table-translation.js';
import {readTableContent,renderTableContent} from '../core/table-content.js';
import {translationTokenPattern} from '../core/translation-protection.js';

const settings={provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'controlled:test'};
function documentFor(texts){
 const cells=texts.map((text,i)=>({row:1,column:i+1,columnSpan:1,rowSpan:1,verticalMerge:null,text,sourceText:text}));
 const text=['[Таблица 1]','[Строка 1]',...cells.flatMap(c=>['[Столбец '+c.column+']',c.text]),'[/Строка]','[/Таблица 1]'].join('\n');
 return {id:'synthetic',name:'Synthetic.docx',text,clauses:[{id:'table',kind:'table',number:'1',text,table:{index:1,rows:[{index:1,cells}]}}]};
}
const params=document=>({document,clause:document.clauses[0],language:'en',request:{settings}});
const reply=(_s,m)=>JSON.stringify({translations:Object.fromEntries(JSON.parse(m[1].content).targets.map(t=>[t.id,t.text]))});

test('bounded Unicode code spans preserve exact offsets without classifying ordinary suffixes or uppercase words',()=>{
 const source='😀 7-Б; Б-7; 7-Б-2; SKU-7-Б; 7‐Б; 7‑Б; 7_Б; 7-Δ. А123 МОТОР123 А123Б 1-й 7-дневный 20日 100-ЛЕТНИЙ 100ЛЕТНИЙ АБ-12';
 const spans=tableUnicodeCodeSpans(source);
 assert.deepEqual(spans.map(s=>s.value),['7-Б','Б-7','7-Б-2','SKU-7-Б','7‐Б','7‑Б','7_Б','7-Δ','А123','МОТОР123','А123Б']);
 for(const s of spans)assert.equal(source.slice(s.start,s.end),s.value);
 assert.equal(tableCodeLiteralCount('7-Б, 7-Б.', '7-Б'),2);
 for(const value of ['7-БB','X7-Б','7-Б\u200b','7-Б\u200cX','7-Б\u0301','7-Б-X'])assert.equal(tableCodeLiteralCount(value,'7-Б'),0);
 assert.throws(()=>tableCodeLiteralCount('',''),TypeError);
});

test('fresh table generation protects a whole Unicode address identifier before NUMBER and retains all cell values',async()=>{
 const document=documentFor(['Адрес: помещение 7-Б','7-Б','Счёт 125.00 USD']),before=JSON.stringify(document);
 const prepared=prepareTableTranslation(params(document)),target=prepared.groups[0].targets[0];
 assert.deepEqual(target.protectedText.protectedValues.filter(v=>v.codePolicy).map(v=>v.value),['7-Б']);
 assert.equal(target.protectedText.protectedValues.some(v=>v.kind==='NUMBER'&&v.value==='7'),false);
 let calls=0;const result=await translateTable({...params(document),prepared,completeFn:(_s,m)=>{calls++;return JSON.stringify({translations:Object.fromEntries(JSON.parse(m[1].content).targets.map(t=>[t.id,t.text.replace('Адрес: помещение','Address: premises').replace('Счёт','Account')]))});}});
 assert.equal(calls,1);assert.equal(result.tableTranslation.cells[0].text,'Address: premises 7-Б');assert.equal(result.tableTranslation.cells[1].text,'7-Б');
 assert.equal(result.tableTranslation.cells[1].method,'preserved');assert.equal(result.tableTranslation.cells[2].text,'Account 125.00 USD');
 validateTableTranslation(document,document.clauses[0],JSON.parse(JSON.stringify(result)));
 assert.equal(JSON.stringify(document),before);
});

test('Unicode code tokens cannot be transliterated, extended or invisibly broken in fresh generation',async()=>{
 const document=documentFor(['Адрес 7-Б']);
 for(const suffix of ['B','\u200b','\u200bB','\u0301','-B'])await assert.rejects(translateTable({...params(document),completeFn:(_s,m)=>{const target=JSON.parse(m[1].content).targets[0],token=target.text.match(translationTokenPattern())[0];return JSON.stringify({translations:{[target.id]:target.text.replace(token,token+suffix)}});}}),e=>e.code==='TABLE_TRANSLATION_CODE');
 for(const value of ['Address 7-B','Address 7-В','Address 7-\u200bБ'])await assert.rejects(translateTable({...params(document),completeFn:(_s,m)=>JSON.stringify({translations:{[JSON.parse(m[1].content).targets[0].id]:value}})}),/маркер|имя\/валюту/);
});

test('ordinary Unicode numeric words stay translatable with their digits separately protected',async()=>{
 const document=documentFor(['1-й день; срок 7-дневный; дата 20日; 100-ЛЕТНИЙ']);
 const prepared=prepareTableTranslation(params(document)),target=prepared.groups[0].targets[0];
 assert.equal(target.protectedText.protectedValues.some(v=>v.codePolicy),false);
 assert.equal(target.protectedText.protectedValues.filter(v=>v.kind==='NUMBER').length,4);
 const result=await translateTable({...params(document),prepared,completeFn:(_s,m)=>{const t=JSON.parse(m[1].content).targets[0];return JSON.stringify({translations:{[t.id]:t.text.replace('-й день',' day').replace('срок ','term ').replace('-дневный',' days').replace('дата ','date ').replace(' 日',' days').replace('-ЛЕТНИЙ',' years')}});}});
 assert.equal(result.tableTranslation.cells[0].text,'1 day; term 7 days; date 20 days; 100 years');
});

test('generation-only Unicode code scope rejects partial glossary but permits an explicit whole-code term',async()=>{
 const document=documentFor(['Адрес 7-Б']);let calls=0;
 const partial={settings,glossary:[{source:'Б',translations:{en:'B'}}]};
 await assert.rejects(translateTable({...params(document),request:partial,completeFn:()=>{calls++;return '{}';}}),e=>e.code==='TABLE_GLOSSARY_CODE_SCOPE');assert.equal(calls,0);
 const request={settings,glossary:[{source:'7-Б',translations:{en:'7-C'}}]},result=await translateTable({...params(document),request,completeFn:reply});
 assert.equal(result.tableTranslation.protocol,'table-translation/2');assert.equal(result.tableTranslation.cells[0].text,'Адрес 7-C');validateTableTranslation(document,document.clauses[0],result,{request});
 const unicodeRequest={settings,glossary:[{source:'7-Б',translations:{en:'7-В'}}]};
 const authorized=await translateTable({...params(document),request:unicodeRequest,completeFn:reply});assert.equal(authorized.tableTranslation.cells[0].text,'Адрес 7-В');
 for(const suffix of ['X','\u200bX'])await assert.rejects(translateTable({...params(document),request:unicodeRequest,completeFn:(_s,m)=>{const t=JSON.parse(m[1].content).targets[0],token=t.text.match(translationTokenPattern())[0];return JSON.stringify({translations:{[t.id]:t.text.replace(token,token+suffix)}});}}),e=>e.code==='TABLE_TRANSLATION_CODE');
});

test('new generation policy does not retroactively change archived /1 or /2 guarantees or weaken old ASCII/numeric guards',async()=>{
 const document=documentFor(['Адрес 7-Б Goods']),base=await translateTable({...params(document),completeFn:reply}),snapshot=readTableContent(document,document.clauses[0]);
 const changed=(result,text)=>{const copy=structuredClone(result);copy.tableTranslation.cells[0].text=text;copy.text=renderTableContent(snapshot,{[snapshot.cells[0].id]:text}).text;return copy;};
 // This historical limitation remains explicit: no generated-token evidence
 // is stored in /1 or /2. It is not silently promoted to a new archive claim.
 const historical=changed(base,'Адрес 7-В Goods');validateTableTranslation(document,document.clauses[0],historical);assert.deepEqual(inspectArchivedTableTranslation(document,document.clauses[0],historical).diagnostics,[]);
 for(const value of ['Адрес 7-B Goods','Адрес 8-Б Goods'])assert.throws(()=>validateTableTranslation(document,document.clauses[0],changed(base,value)),e=>['TABLE_TRANSLATION_CODE','TABLE_TRANSLATION_NUMBERS'].includes(e.code));
 const request={settings,glossary:[{source:'Goods',translations:{en:'Products'}}]},v2=await translateTable({...params(document),request,completeFn:reply});
 validateTableTranslation(document,document.clauses[0],changed(v2,'Адрес 7-В Products'),{request});
});
