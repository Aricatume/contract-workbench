import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareTableTranslation,translateTable,validateTableTranslation} from '../core/table-translation.js';
const settings={provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'controlled:test'};
function input(text){
 const cell={row:1,column:1,columnSpan:1,rowSpan:1,verticalMerge:null,text,sourceText:text};
 const clause={id:'table',kind:'table',number:'1',text:['[Таблица 1]','[Строка 1]','[Столбец 1]',text,'[/Строка]','[/Таблица 1]'].join('\n'),table:{index:1,rows:[{index:1,cells:[cell]}]}};
 const document={id:'synthetic',name:'Synthetic.docx',text:clause.text,clauses:[clause]};
 return {document,clause,language:'en',request:{settings}};
}

test('NUMBER request presentation adds a boundary while source and restoration stay exact; glued raw output still fails',async()=>{
 const args=input('Адрес540210'),source=JSON.stringify(args.document),prepared=prepareTableTranslation(args);
 const number=prepared.groups[0].targets[0].protectedText.protectedValues.find(p=>p.kind==='NUMBER');
 assert.equal(number.value,'540210');
 assert.equal(prepared.groups[0].targets[0].protectedText.text,'Адрес'+number.token);
 const wire=JSON.parse(prepared.groups[0].messages[1].content);assert.equal(wire.targets[0].text,'Адрес '+number.token);
 assert.ok(wire.readOnlyDocumentContext.units.some(unit=>unit.text==='Адрес540210'));
 assert.match(prepared.groups[0].messages[0].content,/For NUMBER markers adjacent to a translated word, use whitespace or punctuation/);
 const completion=separator=>(_s,m)=>{const target=JSON.parse(m[1].content).targets[0];return JSON.stringify({translations:{[target.id]:target.text.replace('Адрес ','Address'+separator)}});};
 await assert.rejects(translateTable({...args,prepared,completeFn:completion('')}),e=>e.code==='TABLE_TRANSLATION_CODE');
 const result=await translateTable({...args,prepared,completeFn:completion(' ')});
 assert.equal(result.tableTranslation.cells[0].text,'Address 540210');validateTableTranslation(args.document,args.clause,result);
 assert.equal(JSON.stringify(args.document),source);
});

test('unseparated uppercase Unicode IDs are whole CODE, never NUMBER presentation or automatic output repair',async()=>{
 for(const literal of ['А123','МОТОР123','А123Б']){
  const args=input('Артикул '+literal),prepared=prepareTableTranslation(args),target=prepared.groups[0].targets[0];
  const code=target.protectedText.protectedValues.find(p=>p.kind==='CODE');assert.equal(code.value,literal);assert.equal(target.protectedText.protectedValues.some(p=>p.kind==='NUMBER'),false);
  assert.equal(JSON.parse(prepared.groups[0].messages[1].content).targets[0].text,target.protectedText.text);
  const result=await translateTable({...args,prepared,completeFn:(_s,m)=>{const t=JSON.parse(m[1].content).targets[0];return JSON.stringify({translations:{[t.id]:t.text.replace('Артикул','Item')}});}});assert.equal(result.tableTranslation.cells[0].text,'Item '+literal);
  for(const value of ['Item A123','Item A 123'])await assert.rejects(translateTable({...args,prepared,completeFn:(_s,m)=>JSON.stringify({translations:{[JSON.parse(m[1].content).targets[0].id]:value}})}),/маркер|имя\/валюту/);
 }
});

test('NUMBER spacing instruction never authorizes splitting or extending a whole CODE marker',async()=>{
 const args=input('Помещение 7-Б'),prepared=prepareTableTranslation(args),target=prepared.groups[0].targets[0];
 const code=target.protectedText.protectedValues.find(p=>p.kind==='CODE');assert.equal(code.value,'7-Б');
 assert.match(prepared.groups[0].messages[0].content,/CODE markers represent whole identifiers: never split, modify or extend them/);
 const completion=transform=>(_s,m)=>{const t=JSON.parse(m[1].content).targets[0];return JSON.stringify({translations:{[t.id]:transform(t.text.replace('Помещение','Premises'))}});};
 const result=await translateTable({...args,prepared,completeFn:completion(text=>text)});assert.equal(result.tableTranslation.cells[0].text,'Premises 7-Б');
 await assert.rejects(translateTable({...args,prepared,completeFn:completion(text=>text.replace(code.token,'7- Б'))}),/маркер|имя\/валюту/);
 await assert.rejects(translateTable({...args,prepared,completeFn:completion(text=>text.replace(code.token,code.token+'X'))}),e=>e.code==='TABLE_TRANSLATION_CODE');
});
