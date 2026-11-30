import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {extractContractParties,validatePartyAnalysis,planPartyReplacement,applyPartyReplacement} from '../core/contract-parties.js';
import {exportSourceDocument} from '../core/export.js';

const settings={provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'controlled-local'};
const document=()=>({id:'party-source',name:'Договор.docx',clauses:[
  {id:'c1',number:'1',text:'Покупатель ООО «Вектор» и Продавец ACME Ltd. заключили настоящий договор.'},
  {id:'c2',number:'2',text:'Покупатель: ООО «Вектор». Адрес: Москва, ул. Лесная, 1. ИНН: 1234567890. Представитель: Иван Петров.'},
  {id:'c3',number:'3',text:'Продавец: ACME Ltd. Банк: Bank One. Счёт: 987654321. Получатель: ACME Ltd.'},
  {id:'c4',number:'4',text:'ООО «Вектор» перечисляет 30% авансом. Поставка — 45 дней. Неустойка — 0,1%.'}
]});
function responseFor(messages){
  const {current}=JSON.parse(messages[1].content);
  const field=(key,value,needle=value,language='ru')=>{const fragment=current.find(f=>f.text.includes(needle));return {key,value,language,evidence:{fragmentId:fragment.id,quote:needle}};};
  const identity=(quote)=>({fragmentId:current.find(f=>f.text.includes(quote)).id,quote});
  return JSON.stringify({parties:[
    {partyId:'new',entityType:'legal_entity',role:'buyer',roleLabel:'Покупатель',identityEvidence:identity('Покупатель ООО «Вектор»'),fields:[field('name','ООО «Вектор»','Покупатель ООО «Вектор»'),field('address','Москва, ул. Лесная, 1'),field('taxId','1234567890'),field('signatoryName','Иван Петров')]},
    {partyId:'new',entityType:'legal_entity',role:'seller',roleLabel:'Продавец',identityEvidence:identity('Продавец ACME Ltd.'),fields:[field('name','ACME Ltd.','Продавец ACME Ltd.','en'),field('bankName','Bank One','Bank One','en'),field('account','987654321'),field('beneficiary','ACME Ltd.','Получатель: ACME Ltd.','en')]}
  ],unassigned:[],unresolved:[]});
}
const extract=(doc=document())=>extractContractParties({document:doc,settings,completeFn:async(_s,m)=>responseFor(m)});
function decisions(party,updates={}){return party.fields.map(f=>Object.hasOwn(updates,f.key)?{fieldId:f.id,action:'replace',value:updates[f.key]}:{fieldId:f.id,action:'retain'});}
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
async function rehash(analysis){const {analysisSha256,...body}=analysis;analysis.analysisSha256=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(body)))).toString('hex');}

test('party cards retain exact names, roles, field citations and separate representatives; source is immutable',async()=>{
  const doc=document(),before=structuredClone(doc),analysis=await extract(doc);
  assert.equal(analysis.parties.length,2);assert.equal(analysis.coverage.sourceComplete,true);assert.equal(analysis.coverage.partyCompletenessEstablished,false);
  assert.equal(analysis.parties[0].fields.find(f=>f.key==='signatoryName').value,'Иван Петров');
  for(const p of analysis.parties)for(const f of p.fields)for(const o of f.occurrences)assert.equal(doc.clauses.find(c=>c.id===o.clauseId).text.slice(o.valueStart,o.valueEnd),f.value);
  assert.deepEqual(doc,before);await validatePartyAnalysis(doc,JSON.parse(JSON.stringify(analysis)));
});
test('unknown field decisions block replacing a party, and changed source or forged derived cards reject after rehash',async()=>{
  const doc=document(),analysis=await extract(doc),party=analysis.parties[0];
  const plan=await planPartyReplacement({document:doc,analysis,partyId:party.id,decisions:[{fieldId:party.fields[0].id,action:'replace',value:'ООО «Новый покупатель»'}]});
  assert.equal(plan.status,'needs_input');assert.equal(plan.unresolved.length,3);
  await assert.rejects(applyPartyReplacement({document:doc,analysis,plan,acceptedPatchIds:plan.patches.map(p=>p.id),confirmed:true}),e=>e.code==='PARTY_BINDING');
  const stale=structuredClone(doc);stale.clauses[0].text+=' changed';await assert.rejects(validatePartyAnalysis(stale,analysis),e=>e.code==='PARTY_BINDING');
  const forged=structuredClone(analysis);forged.parties[0].fields[0].value='Invented Ltd.';await rehash(forged);await assert.rejects(validatePartyAnalysis(doc,forged),e=>e.code==='PARTY_BINDING');
});
test('explicit party replacement updates selected exact occurrences and preserves price, deadlines and other party',async()=>{
  const doc=document(),before=structuredClone(doc),analysis=await extract(doc),party=analysis.parties[0];
  const plan=await planPartyReplacement({document:doc,analysis,partyId:party.id,decisions:decisions(party,{name:'ООО «Новый покупатель»',taxId:'9988776655',address:'Казань, ул. Центральная, 2'})});
  assert.equal(plan.status,'review');assert.equal(plan.conflicts.length,0);assert.equal(plan.patches.filter(p=>p.before==='ООО «Вектор»').length,3);
  const result=await applyPartyReplacement({document:doc,analysis,plan,acceptedPatchIds:plan.patches.map(p=>p.id),confirmed:true});
  assert.notEqual(result.id,doc.id);assert.deepEqual(doc,before);assert.equal(result.clauses[2].text,doc.clauses[2].text);
  assert.match(result.clauses[3].text,/30% авансом\. Поставка — 45 дней\. Неустойка — 0,1%/);
  assert.equal(result.text.includes('ООО «Вектор»'),false);assert.equal(result.provenance.translationStatus,'new_source_requires_new_translation');assert.equal(result.provenance.residualOldNames.length,0);
});
test('retaining beneficiary protects that cited old name from global name replacement',async()=>{
  const doc=document(),analysis=await extract(doc),party=analysis.parties[1];
  const plan=await planPartyReplacement({document:doc,analysis,partyId:party.id,decisions:decisions(party,{name:'NEW SELLER Ltd.'})});
  assert.equal(plan.status,'review');assert.ok(plan.protectedMatches.some(p=>p.context.includes('Получатель')));
  const result=await applyPartyReplacement({document:doc,analysis,plan,acceptedPatchIds:plan.patches.map(p=>p.id),confirmed:true});
  assert.match(result.clauses[2].text,/Продавец: NEW SELLER Ltd\./);assert.match(result.clauses[2].text,/Получатель: ACME Ltd\./);
  assert.ok(result.provenance.residualOldNames.length>0);assert.ok(result.provenance.retainedFields.some(f=>f.key==='beneficiary'));
});
test('same registered name can identify a new party through an explicitly changed tax ID',async()=>{
  const doc=document(),analysis=await extract(doc),party=analysis.parties[0];
  const plan=await planPartyReplacement({document:doc,analysis,partyId:party.id,decisions:decisions(party,{taxId:'9988776655'})});
  assert.equal(plan.status,'review');const result=await applyPartyReplacement({document:doc,analysis,plan,acceptedPatchIds:plan.patches.map(p=>p.id),confirmed:true});
  assert.match(result.text,/9988776655/);assert.match(result.text,/ООО «Вектор»/);assert.ok(result.provenance.retainedFields.some(f=>f.key==='name'));
});
test('unchecked occurrences are retained with an explicit residual report; no change applies without confirmation',async()=>{
  const doc=document(),analysis=await extract(doc),party=analysis.parties[0],plan=await planPartyReplacement({document:doc,analysis,partyId:party.id,decisions:decisions(party,{name:'ООО «Новый»'})});
  await assert.rejects(applyPartyReplacement({document:doc,analysis,plan,acceptedPatchIds:[plan.patches[0].id],confirmed:false}),e=>e.code==='PARTY_CONFIRMATION');
  const result=await applyPartyReplacement({document:doc,analysis,plan,acceptedPatchIds:[plan.patches[0].id],confirmed:true});
  assert.ok(result.provenance.omittedPatches.length);assert.ok(result.provenance.residualOldNames.length);assert.equal(result.clauses[3].text,doc.clauses[3].text);
});
test('model invented values, generic role aliases and duplicate JSON keys reject',async()=>{
  for(const alter of [reply=>{reply.parties[0].fields[0].value='Invented';},reply=>{reply.parties[0].fields.push({key:'alias',language:'ru',value:'Покупатель',evidence:reply.parties[0].identityEvidence});}]){
    await assert.rejects(extractContractParties({document:document(),settings,completeFn:async(_s,m)=>{const r=JSON.parse(responseFor(m));alter(r);return JSON.stringify(r);}}));
  }
  await assert.rejects(extractContractParties({document:document(),settings,completeFn:async()=>'{"parties":[],"parties":[],"unassigned":[],"unresolved":[]}'}),e=>e.code==='PARTY_JSON');
});
test('local-only connection rejection and cancellation do not call another model or mutate source',async()=>{
  for(const patch of [{baseUrl:'https://example.com'},{model:'qwen:cloud'},{provider:'openrouter'}]){let count=0;await assert.rejects(extractContractParties({document:document(),settings:{...settings,...patch},completeFn:async()=>{count++;}}));assert.equal(count,0);}
  const controller=new AbortController();let count=0;const doc=document(),before=structuredClone(doc);
  await assert.rejects(extractContractParties({document:doc,settings,signal:controller.signal,completeFn:async(_s,m)=>{count++;controller.abort();return responseFor(m);}}),e=>e.name==='AbortError');assert.equal(count,1);assert.deepEqual(doc,before);
});
test('direct source DOCX/TXT exports a new contract without a synthetic translation or analysis prose',async()=>{
  const doc=document(),analysis=await extract(doc),party=analysis.parties[0],plan=await planPartyReplacement({document:doc,analysis,partyId:party.id,decisions:decisions(party,{name:'ООО «Новый покупатель»'})});
  const result=await applyPartyReplacement({document:doc,analysis,plan,acceptedPatchIds:plan.patches.map(p=>p.id),confirmed:true});
  const txt=await exportSourceDocument(result,'txt');assert.equal(txt.buffer.toString(),result.clauses.map(c=>c.text).join('\n\n'));
  const output=await exportSourceDocument(result,'docx'),zip=await JSZip.loadAsync(output.buffer),xml=await zip.file('word/document.xml').async('string');
  assert.match(xml,/Новый покупатель/);assert.match(xml,/30% авансом/);assert.match(xml,/ACME Ltd\./);assert.equal(xml.includes('ООО «Вектор»'),false);assert.equal(xml.includes('party-replacement'),false);assert.equal(xml.includes('Модель'),false);
});

const oneDoc=text=>({id:'isolated-party',name:'Contract',clauses:[{id:'c1',text}],sourceBlocks:[{id:'b1',kind:'paragraph',text}]});
const ev=quote=>({fragmentId:'F1',quote});
const observed=(key,value,quote)=>({key,value,language:'en',evidence:ev(quote)});
const partyRow=(name,identity,fields=[],extra={})=>({partyId:'new',entityType:'legal_entity',role:'seller',roleLabel:'Seller',identityEvidence:ev(identity),fields:[observed('name',name,identity),...fields],...extra});
const controlled=(doc,parties)=>extractContractParties({document:doc,settings,completeFn:async()=>JSON.stringify({parties,unassigned:[],unresolved:[]})});
test('name sweep cannot replace a known bank of another contracting party',async()=>{
  const doc=oneDoc('Seller: Alpha LLC. Buyer: Beta LLC. Buyer bank: Alpha LLC Bank.');
  const analysis=await controlled(doc,[partyRow('Alpha LLC','Seller: Alpha LLC'),partyRow('Beta LLC','Buyer: Beta LLC',[observed('bankName','Alpha LLC Bank','Buyer bank: Alpha LLC Bank')],{role:'buyer',roleLabel:'Buyer'})]);
  const plan=await planPartyReplacement({document:doc,analysis,partyId:'party-1',decisions:decisions(analysis.parties[0],{name:'Gamma LLC'})});
  assert.equal(plan.patches.length,1);assert.ok(plan.protectedMatches.length);
  const result=await applyPartyReplacement({document:doc,analysis,plan,acceptedPatchIds:plan.patches.map(p=>p.id),confirmed:true});assert.match(result.text,/Seller: Gamma LLC/);assert.match(result.text,/Buyer bank: Alpha LLC Bank/);
});
test('distinct new parties with identical names retain separate roles and conflicting identity data',async()=>{
  const doc=oneDoc('Party A: Harbor Trading Ltd, Hong Kong. Party B: Harbor Trading Ltd, Singapore.');
  const analysis=await controlled(doc,[partyRow('Harbor Trading Ltd','Party A: Harbor Trading Ltd, Hong Kong',[observed('country','Hong Kong','Hong Kong')],{role:'other',roleLabel:'Party A'}),partyRow('Harbor Trading Ltd','Party B: Harbor Trading Ltd, Singapore',[observed('country','Singapore','Singapore')],{role:'other',roleLabel:'Party B'})]);
  assert.equal(analysis.parties.length,2);assert.deepEqual(analysis.parties.map(p=>p.roleLabel),['Party A','Party B']);assert.ok(analysis.unresolved.some(u=>u.partyIds?.length===2));
});
test('partial and grouped account identifiers are rejected before creating a replacement plan',async()=>{
  for(const number of ['1234567890','1234 567890']){const doc=oneDoc('Seller: Alpha LLC. Account: '+number+'.');await assert.rejects(controlled(doc,[partyRow('Alpha LLC','Seller: Alpha LLC',[observed('account','1234','Account: '+number)])]),e=>e.code==='PARTY_FIELD');}
});
test('native source and table-cell changes invalidate party cards even when clause text is unchanged',async()=>{
  const doc=oneDoc('Seller: Alpha LLC.');doc.clauses.push({id:'t1',text:'Table text',kind:'table',table:{rows:[{cells:[{text:'Original cell'}]}]}});
  const analysis=await controlled(doc,[partyRow('Alpha LLC','Seller: Alpha LLC')]);
  for(const change of [d=>d.sourceBlocks[0].text='Changed native source',d=>d.clauses[1].table.rows[0].cells[0].text='Changed cell']){const stale=structuredClone(doc);change(stale);await assert.rejects(validatePartyAnalysis(stale,analysis),e=>e.code==='PARTY_BINDING');}
});

test('replacing party details inside a simple grid exports updated cells and no raw table markers',async()=>{
 const tableText='[Таблица 1]\n[Строка 1]\n[Столбец 1]\nBuyer\n[Столбец 2]\nSeller\n[/Строка]\n[Строка 2]\n[Столбец 1]\nBuyer: Alpha LLC\n测试向量贸易有限公司\nBank: Example One\nAccount: 00000000000000000001\n[Столбец 2]\nSeller: Beta Ltd.\n[/Строка]\n[/Таблица 1]';
 const doc=oneDoc(tableText);doc.clauses[0].kind='table';doc.clauses[0].table={rows:[{cells:[{text:'stale metadata Alpha LLC'},{text:'Beta Ltd.'}]}]};const before=structuredClone(doc);
 const analysis=await controlled(doc,[partyRow('Alpha LLC','Buyer: Alpha LLC',[observed('bankName','Example One','Bank: Example One'),observed('account','00000000000000000001','Account: 00000000000000000001')],{role:'buyer',roleLabel:'Buyer'})]);
 const plan=await planPartyReplacement({document:doc,analysis,partyId:analysis.parties[0].id,decisions:decisions(analysis.parties[0],{name:'New Buyer LLC',bankName:'Example Two',account:'00000000000000000002'})});
 const revision=await applyPartyReplacement({document:doc,analysis,plan,acceptedPatchIds:plan.patches.map(p=>p.id),confirmed:true});assert.equal(revision.clauses[0].kind,'table');assert.equal(revision.clauses[0].table,undefined);assert.deepEqual(doc,before);
 const output=await exportSourceDocument(revision,'docx'),zip=await JSZip.loadAsync(output.buffer),xml=await zip.file('word/document.xml').async('string');assert.match(xml,/<w:tbl>/);assert.match(xml,/New Buyer LLC/);assert.match(xml,/Example Two/);assert.match(xml,/00000000000000000002/);assert.match(xml,/测试向量贸易有限公司/);assert.match(xml,/Seller: Beta Ltd\./);assert.equal(xml.includes('[Таблица'),false);assert.equal(xml.includes('[Строка'),false);assert.equal(xml.includes('stale metadata'),false);
});

test('party revision rebuilds every current block binding and keeps parent locators separately',async()=>{
 const sourceText='Seller: Alpha LLC.',doc=oneDoc(sourceText);doc.clauses[0]={...doc.clauses[0],kind:'clause',structureBlockId:'old-structure-1',sourceText,sourceSpans:[{unitId:'Uold1',sourceBlockId:'native-1',start:20,end:37,sha256:'a'.repeat(64)}],sourceLocations:[{sourcePage:5,sourcePart:'word/document.xml'}],segmentIds:['S1'],sourcePage:5,sourcePart:'word/document.xml',readingOrder:'text-layer-unverified'};
 const table={rows:[{cells:[{column:1,columnSpan:2,text:'Unchanged original grid'}]}],sourceWidth:900};
 doc.clauses.push({id:'unchanged',text:'Unchanged original grid',kind:'table',table,structureBlockId:'old-structure-2',sourceSpans:[{unitId:'Uold2',sourceBlockId:'native-2',start:0,end:23,sha256:'b'.repeat(64)}],sourceLocations:[{sourcePage:6}],segmentIds:['S2'],sourcePage:6,auxiliaryLabel:'Parent footer'});
 const before=structuredClone(doc),analysis=await controlled(doc,[partyRow('Alpha LLC','Seller: Alpha LLC')]);const plan=await planPartyReplacement({document:doc,analysis,partyId:analysis.parties[0].id,decisions:decisions(analysis.parties[0],{name:'Gamma International LLC'})});const revision=await applyPartyReplacement({document:doc,analysis,plan,acceptedPatchIds:plan.patches.map(p=>p.id),confirmed:true});
 assert.deepEqual(doc,before);assert.equal(revision.clauses.length,2);assert.deepEqual(revision.clauses[1].table,table);assert.deepEqual(revision.sourceBlocks[1].table,table);
 for(const [index,clause] of revision.clauses.entries()){const block=revision.sourceBlocks[index],span=clause.sourceSpans[0];assert.equal(clause.structureBlockId,block.id);assert.equal(span.sourceBlockId,block.id);assert.equal(span.unitId,'U'+(index+1));assert.equal(span.start,0);assert.equal(span.end,clause.text.length);assert.equal(block.text,clause.text);assert.equal(span.sha256,Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(clause.text))).toString('hex'));assert.deepEqual(clause.sourceLocations,[{...span,sourceKind:block.kind}]);for(const field of ['sourcePage','sourcePart','sourceText','segmentIds','auxiliaryLabel','readingOrder'])assert.equal(clause[field],undefined);}
 assert.equal(revision.provenance.parentDocumentId,doc.id);assert.equal(revision.provenance.parentSourceMetadataSha256,analysis.source.sourceMetadataSha256);assert.equal(revision.provenance.parentClauseMetadata[0].metadata.structureBlockId,'old-structure-1');assert.equal(revision.provenance.parentClauseMetadata[0].metadata.sourcePage,5);assert.deepEqual(revision.provenance.parentClauseMetadata[1].metadata.table,table);assert.equal(revision.provenance.parentClauseMetadata[1].metadata.auxiliaryLabel,'Parent footer');
 await assert.rejects(validatePartyAnalysis(revision,analysis),e=>e.code==='PARTY_BINDING');
});

test('exact repeated party observations fail closed, while distinct same-name evidence remains separate',async()=>{
 const doc=oneDoc('Seller: Alpha LLC. Address: Sample Road.');const row=partyRow('Alpha LLC','Seller: Alpha LLC',[observed('address','Sample Road','Address: Sample Road')]);for(const repeated of [structuredClone(row),{...structuredClone(row),fields:[...row.fields].reverse()}])await assert.rejects(controlled(doc,[row,repeated]),e=>e.code==='PARTY_DUPLICATE');
 const different=oneDoc('Party A: Same LLC, Country A. Party B: Same LLC, Country B.');const analysis=await controlled(different,[partyRow('Same LLC','Party A: Same LLC, Country A',[],{role:'other',roleLabel:'Party A'}),partyRow('Same LLC','Party B: Same LLC, Country B',[],{role:'other',roleLabel:'Party B'})]);assert.equal(analysis.parties.length,2);assert.ok(analysis.unresolved.length>0);
});


test('Markdown-backed role recognition rejects bare roles as name or alias without treating the role as an entity',async()=>{
  for(const value of ['Seller','  BUYER  ','supplier','Purchaser','ПРОДАВЕЦ','покупатель','поставщик','заказчик','买方','卖方']){
    const identity='Contracting party: ['+value+'].',doc=oneDoc(identity);
    await assert.rejects(controlled(doc,[partyRow(value,identity,[],{role:'unknown',roleLabel:''})]),error=>error.code==='PARTY_FIELD',value);
  }
  const doc=oneDoc('Buyer: Alpha LLC. Defined alias: Seller.');
  await assert.rejects(controlled(doc,[partyRow('Alpha LLC','Buyer: Alpha LLC',[observed('alias','Seller','Defined alias: Seller')],{role:'buyer',roleLabel:'Buyer'})]),error=>error.code==='PARTY_FIELD');
});

test('role words inside actual names remain exact; listed legal forms do not infer residency or override explicit unknown attribution',async()=>{
  for(const name of ['Buyer Components Ltd.','Sellerina','Покупатель Комплект ООО','买方贸易有限公司','Harbor LLC']){
    const identity='Party: '+name,doc=oneDoc(identity),before=structuredClone(doc);
    const analysis=await controlled(doc,[partyRow(name,identity,[],{entityType:'unknown',role:'other',roleLabel:'Party'})]);
    assert.equal(analysis.parties[0].fields[0].value,name);assert.equal(analysis.parties[0].entityType,'unknown');assert.equal(analysis.parties[0].role,'other');assert.equal(analysis.parties[0].roleLabel,'Party');assert.equal(analysis.parties[0].fields.some(field=>field.key==='country'),false);assert.deepEqual(doc,before);await validatePartyAnalysis(doc,analysis);
  }
});
