import test from 'node:test';
import assert from 'node:assert/strict';
import snapshot from '../public/recognition-snapshot.json' with {type:'json'};
import {compileRecognitionLexicon,validateRecognitionLexicon} from '../core/recognition-lexicon-format.js';
import {createRecognitionLexicon,legalNamePattern} from '../core/recognition-lexicon.js';
import {protectTranslationText,restoreTranslationText,blankFieldRuns} from '../core/translation-protection.js';
import {translateTable,validateTableTranslation} from '../core/table-translation.js';
import {readTableContent,renderTableContent} from '../core/table-content.js';

const names=p=>p.protectedValues.filter(v=>v.kind==='NAME');
const fullForms=snapshot.registries['legal-name-form'].filter(e=>e.position==='quoted-name-prefix').map(e=>e.form);
const files=()=>snapshot.files.map(({path,markdown})=>({path,markdown}));
const withNameRow=row=>compileRecognitionLexicon({files:files().map(f=>({...f,markdown:f.path.endsWith('legal-name-form.md')?f.markdown+'\n'+row+'\n':f.markdown}))});

test('full forms from Markdown protect exact quoted identity, not translated legal-form words',()=>{
 assert.ok(fullForms.length>=5);
 for(const form of fullForms){
  const source=form+' «Северный Маяк СПб» заключает договор.',p=protectTranslationText(source);
  assert.deepEqual(names(p).map(v=>v.value),['«Северный Маяк СПб»']);assert.ok(p.text.startsWith(form+' __CW_NAME_'));
  assert.equal(restoreTranslationText(p.text,p),source);
  const translated=p.text.replace(form,'Translated legal-form words').replace('заключает договор.','enters an agreement.');
  assert.equal(restoreTranslationText(translated,p),'Translated legal-form words «Северный Маяк СПб» enters an agreement.');
 }
});

test('case, bounded Unicode spacing, line breaks and paired quotes preserve unseen names byte-for-byte',()=>{
 const examples=[
  ['ОБЩЕСТВО\u00a0С\tОГРАНИЧЕННОЙ\nОТВЕТСТВЕННОСТЬЮ','«Тихая Долина 42»'],
  ['общество  с ограниченной ответственностью','"North & South — 示例"'],
  ['Акционерное\r\nобщество','„Élan e\u0301 🌊“'],
  ['публичное\u202fакционерное общество','“Новый Вектор”']
 ];
 for(const [form,name] of examples){const source=form+'\u00a0'+name,p=protectTranslationText(source);assert.deepEqual(names(p).map(v=>v.value),[name]);assert.ok(p.text.startsWith(form+'\u00a0'));assert.equal(restoreTranslationText(p.text,p),source);}
});

test('old abbreviated and Latin suffix policies remain whole-name protection',()=>{
 for(const source of ['ООО «Лесной Порт»','ооо\t“Речной Вектор”','АО "Polar Company"','North Harbor Ltd.']){const p=protectTranslationText(source);assert.deepEqual(names(p).map(v=>v.value),[source]);assert.equal(restoreTranslationText(p.text,p),source);}
});

test('ordinary quoted terms, identifiers, unmatched quotes and unbounded spacing do not become company identities',()=>{
 const noNames=[
  'Термин «Товар» означает готовую продукцию.',
  'Название "Цена договора" приводится в приложении.',
  'Условие «Общество с ограниченной ответственностью» упомянуто отдельно.',
  'ХОбщество с ограниченной ответственностью «Север»',
  'Общество с ограниченной ответственностью без названия «Север»',
  'Общество с ограниченной ответственностью'+ ' '.repeat(65)+'«Север»',
  'Общество'+' '.repeat(17)+'с ограниченной ответственностью «Север»',
  'Общество с ограниченной ответственностью «Север\nЮг»',
  'Общество с ограниченной ответственностью «Север"',
  'Общество с ограниченной ответственностью Север'
 ];
 for(const source of noNames)assert.deepEqual(names(protectTranslationText(source)),[],source);
 assert.ok(legalNamePattern('quoted-name-prefix').test('Общество'+' '.repeat(16)+'с ограниченной ответственностью'+' '.repeat(64)+'«Север»'));
});

test('new mode is exact Markdown data, escapes metacharacters, and rejects conflicting freeze policies',()=>{
 const data=withNameRow('| Форма (пример)+ | quoted-name-prefix |'),runtime=createRecognitionLexicon(validateRecognitionLexicon(JSON.parse(JSON.stringify(data))));
 const match=runtime.legalNamePattern('quoted-name-prefix').exec('форма\t(пример)+ «Синтетическая компания»');
 assert.equal(match.groups.quotedName,'«Синтетическая компания»');assert.equal(match.groups.legalForm,'форма\t(пример)+ ');
 assert.equal(runtime.legalNamePattern('quoted-name-prefix').test('Форма примерпример «Синтетическая компания»'),false);
 assert.throws(()=>createRecognitionLexicon(withNameRow('| ооо | quoted-name-prefix |')),/конфликтующие режимы/);
 const forged=structuredClone(data);forged.registries['legal-name-form'].at(-1).position='quoted-prefix';assert.throws(()=>validateRecognitionLexicon(forged),{code:'RECOGNITION_BINDING'});
});

test('name-only tokens cannot be omitted, duplicated or silently transliterated',()=>{
 const p=protectTranslationText('Общество с ограниченной ответственностью «Янтарный Берег»'),token=names(p)[0].token;
 for(const text of [p.text.replace(token,'Yantarny Bereg'),p.text.replace(token,''),p.text+' '+token])assert.throws(()=>restoreTranslationText(text,p),/потеряла|продублировала/);
});

test('independent blank-field runs retain exact length; service markers and a single underscore are not remasked',()=>{
 const source='ООО «Морской Порт», Buyer: '+ '_'.repeat(48)+'; Seller: ____; amount 125 USD; year 201_.',p=protectTranslationText(source);
 const blanks=p.protectedValues.filter(v=>v.kind==='BLANK');assert.deepEqual(blanks.map(v=>v.value),['_'.repeat(48),'____']);assert.notEqual(blanks[0].token,blanks[1].token);
 assert.equal(names(p).length,1);assert.equal(p.protectedValues.filter(v=>v.kind==='CURRENCY').length,1);assert.match(p.text,/201_/);
 assert.equal(restoreTranslationText(p.text,p),source);assert.deepEqual(blankFieldRuns(source),['____','_'.repeat(48)]);
 for(const replacement of ['', 'Acme', '_'.repeat(46)])assert.throws(()=>restoreTranslationText(p.text.replace(blanks[0].token,replacement),p));
 for(const raw of [p.text+blanks[0].token,p.text.replace(blanks[0].token,blanks[0].token+'_'),p.text+' ___'])assert.throws(()=>restoreTranslationText(raw,p));
});

function tableFor(source){const text='[Таблица 1]\n[Строка 1]\n[Столбец 1]\n'+source+'\n[/Строка]\n[/Таблица 1]',clause={id:'c',kind:'table',number:'1',text,table:{index:1,rows:[{index:1,cells:[{row:1,column:1,columnSpan:1,rowSpan:1,verticalMerge:null,text:source,sourceText:source}]}]}};return {id:'synthetic',name:'Synthetic.docx',text,clauses:[clause]};}
const settings={provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'controlled:test'};
async function controlled(source){const document=tableFor(source),clause=document.clauses[0];let calls=0;const translation=await translateTable({document,clause,language:'zh',request:{settings},completeFn:async(_s,m)=>{calls++;const targets=JSON.parse(m[1].content).targets;return JSON.stringify({translations:Object.fromEntries(targets.map(t=>[t.id,t.text.replace('Buyer:','买方：')]))});}});return {document,clause,translation,calls};}

test('table saved-result replay rejects shortened/extended/filled blank fields; explicit operator path remains distinct',async()=>{
 const {document,clause,translation,calls}=await controlled('Buyer: '+ '_'.repeat(48));assert.equal(calls,1);const snapshot=readTableContent(document,clause);
 assert.equal(validateTableTranslation(document,clause,translation),translation);
 for(const replacement of ['_'.repeat(46),'_'.repeat(49),'Filled company']){
  const bad=structuredClone(translation);bad.tableTranslation.cells[0].text='买方：'+replacement;bad.text=renderTableContent(snapshot,{[snapshot.cells[0].id]:bad.tableTranslation.cells[0].text}).text;
  assert.throws(()=>validateTableTranslation(document,clause,bad),{code:'TABLE_TRANSLATION_PROTECTED'});
 }
 const manual=structuredClone(translation);manual.tableTranslation.cells[0].text='买方：已明确填写';manual.tableTranslation.cells[0].method='operator';manual.tableTranslation.coverage={sourceCells:1,translatedCells:0,preservedCells:0,operatorCells:1,complete:true};manual.text=renderTableContent(snapshot,{[snapshot.cells[0].id]:manual.tableTranslation.cells[0].text}).text;
 assert.throws(()=>validateTableTranslation(document,clause,manual));assert.equal(validateTableTranslation(document,clause,manual,{allowOperator:true}),manual);
});

test('table saved-result replay preserves the exact proper-name quote despite translating surrounding form',async()=>{
 const {document,clause,translation}=await controlled('Общество с ограниченной ответственностью «Солнечный Причал»');
 const snapshot=readTableContent(document,clause),bad=structuredClone(translation);bad.tableTranslation.cells[0].text='有限责任公司 «Solnechny Prichal»';bad.text=renderTableContent(snapshot,{[snapshot.cells[0].id]:bad.tableTranslation.cells[0].text}).text;
 assert.throws(()=>validateTableTranslation(document,clause,bad),{code:'TABLE_TRANSLATION_PROTECTED'});
});

test('nested legal-form mention is one outer source interval, never a token inside a token',()=>{
 const source='Общество с ограниченной ответственностью «АО "Север"»',p=protectTranslationText(source);
 assert.deepEqual(names(p).map(v=>v.value),['«АО "Север"»']);assert.ok(p.protectedValues.every(v=>!v.value.includes('__CW_')));assert.equal(restoreTranslationText(p.text,p),source);
 const abbreviated='ООО «АО "Морской Порт"»',q=protectTranslationText(abbreviated);
 assert.deepEqual(names(q).map(v=>v.value),[abbreviated]);assert.equal(restoreTranslationText(q.text,q),abbreviated);
});

test('adjacent names, trailing source underscores and atomic blank fields all roundtrip without greedily joining tokens',()=>{
 for(const [source,kinds] of [
  ['Общество с ограниченной ответственностью «Маяк»_код',['NAME']],
  ['ООО «Маяк»____',['NAME','BLANK']],
  ['ООО «Маяк»АО «Берег»',['NAME','NAME']],
  ['ООО «Маяк»USD',['NAME','CURRENCY']],
  ['Общество с ограниченной ответственностью «____»',['NAME']]
 ]){const p=protectTranslationText(source);assert.deepEqual(p.protectedValues.map(v=>v.kind),kinds);assert.equal(restoreTranslationText(p.text,p),source);assert.ok(p.protectedValues.every(v=>!v.value.includes('__CW_')));}
});

test('exact token parser still rejects foreign, case-changed, malformed, duplicate and missing tokens',()=>{
 const p=protectTranslationText('ООО «Маяк»____'),token=p.protectedValues[0].token;
 for(const raw of [p.text+'__CW_NAME_0000000000_001__',p.text+'__CW_BAD__',p.text+'__CW_',p.text.replace(token,token.toLowerCase()),p.text.replace(token,token.replace('_001__','_01__')),p.text+token,p.text.replace(token,'')])assert.throws(()=>restoreTranslationText(raw,p));
 for(const source of ['__CW_NAME_0000000000_001__','Literal __CW_ marker'])assert.throws(()=>protectTranslationText(source),/служебные маркеры/);
});

test('table consumer preserves nested/adjacent names and underscore suffixes with exact token splitting and glossary replay',async()=>{
 for(const source of ['Общество с ограниченной ответственностью «АО "Север"»','Общество с ограниченной ответственностью «Маяк»_код','ООО «Маяк»____','ООО «Маяк»АО «Берег»']){
  const {document,clause,translation}=await controlled(source);assert.equal(translation.tableTranslation.cells[0].text,source);validateTableTranslation(document,clause,translation);
 }
 const source='ООО «Маяк»____ Goods 125 USD',document=tableFor(source),clause=document.clauses[0],request={settings,glossary:[{source:'Goods',translations:{ru:'Товар'}}]};
 const translation=await translateTable({document,clause,language:'ru',request,completeFn:async(_s,m)=>JSON.stringify({translations:Object.fromEntries(JSON.parse(m[1].content).targets.map(t=>[t.id,t.text]))})});
 assert.equal(translation.tableTranslation.cells[0].text,'ООО «Маяк»____ Товар 125 USD');validateTableTranslation(document,clause,translation,{request});
});
