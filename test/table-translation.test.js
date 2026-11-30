import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {resolve} from 'node:path';
import {prepareTableTranslation,translateTable,validateTableTranslation} from '../core/table-translation.js';
import {readTableContent,renderTableContent} from '../core/table-content.js';
import {importDoclingDocument} from '../core/document-ingestion.js';
import {resultFixture} from './ingestion-fixtures.mjs';
import {buildTerminologyCorpus} from '../core/terminology-corpus.js';
import {createTerminologyRequest} from '../core/terminology-request.js';
const settings={provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'controlled:test'};
function legacy(rows){
 const metadata=rows.map((values,r)=>({index:r+1,cells:values.map((text,c)=>({row:r+1,column:c+1,columnSpan:1,rowSpan:1,verticalMerge:null,text,sourceText:text}))}));
 const lines=['[Таблица 1]'];for(const row of metadata){lines.push('[Строка '+row.index+']');for(const cell of row.cells)lines.push('[Столбец '+cell.column+']',cell.text||'[Пустая ячейка]');lines.push('[/Строка]');}lines.push('[/Таблица 1]');
 const clause={id:'table-1',kind:'table',number:'1',text:lines.join('\n'),table:{index:1,rows:metadata}};
 return {id:'doc-A',name:'Synthetic.docx',clauses:[clause],text:clause.text};
}
const params=document=>({document,clause:document.clauses.find(c=>c.kind==='table'),language:'ru',request:{settings}});
const translationWire=messages=>Object.assign({},...messages.filter(m=>m.role==='user').map(m=>JSON.parse(m.content.startsWith('READ-ONLY CONTEXT.')?m.content.split('\n').slice(1).join('\n'):m.content.split('\nTranslate only currentClause.')[0])));
const copyReply=(_settings,messages)=>JSON.stringify({translations:Object.fromEntries(JSON.parse(messages[1].content).targets.map(c=>[c.id,c.text]))});
function translatedReply(_settings,messages){return JSON.stringify({translations:Object.fromEntries(JSON.parse(messages[1].content).targets.map(c=>[c.id,c.text.replaceAll('Goods','Товар').replaceAll('Valve','Клапан').replaceAll('Amount','Сумма')]))});}
function modelFunction(counter,transform=translatedReply){return async(s,m,o)=>{counter.push({s,m,o});return transform(s,m,o);};}

test('native merged/blank/hole cell map retains exact source geometry and duplicate amounts',async()=>{
 const fixture=await resultFixture(),document=fixture.document,source=JSON.stringify(document),calls=[];
 const translation=await translateTable({...params(document),completeFn:modelFunction(calls)});
 const snapshot=readTableContent(document,document.clauses[1]);
 assert.equal(calls.length,1);assert.equal(JSON.stringify(document),source);
 assert.equal(translation.tableTranslation.cells.length,7);
 assert.equal(translation.tableTranslation.cells.filter(c=>c.text==='125.00').length,2);
 assert.equal(translation.tableTranslation.cells.find(c=>c.cellId.endsWith('/3')).text,'');
 assert.equal(translation.tableTranslation.geometrySha256,snapshot.geometrySha256);
 assert.deepEqual(snapshot.holes,[{row:2,startColumn:1,endColumn:2}]);
 assert.match(translation.text,/Товар/);assert.doesNotMatch(translation.text,/\[Docling|table_cells|orientation=/);
 assert.deepEqual(validateTableTranslation(document,document.clauses[1],JSON.parse(JSON.stringify(translation))),translation);
});
test('number/name/currency-only cells require no model call and retain exact formatting',async()=>{
 const document=legacy([['10\u00a0000,00 USD','-3.50','30%'],['SKU-101','','North Harbor Ltd.'],['2026-11-30',' \n ','１２３']]);let calls=0;
 const result=await translateTable({...params(document),completeFn:async()=>{calls++;throw Error('no numeric inference');}});
 assert.equal(calls,0);assert.equal(result.tableTranslation.coverage.preservedCells,9);
 assert.deepEqual(result.tableTranslation.cells.map(c=>c.text),document.clauses[0].table.rows.flatMap(r=>r.cells.map(c=>c.text)));
});
test('independent cell tokens cannot be swapped, lost, invented, or replaced by new numbers',async()=>{
 const document=legacy([['Valve 125.00 USD','Seal 125.00 USD']]);
 for(const bad of [
  targets=>({translations:{[targets[0].id]:targets[1].text,[targets[1].id]:targets[0].text}}),
  targets=>({translations:Object.fromEntries(targets.map(t=>[t.id,t.text.replace(/__CW_[A-Z0-9_]+__/,'')]))}),
  targets=>({translations:Object.fromEntries(targets.map(t=>[t.id,t.text+' 999']))}),
  targets=>({translations:Object.fromEntries(targets.map(t=>[t.id,t.text+' __CW_NUMBER_FOREIGN_001__']))})
 ]){let calls=0;await assert.rejects(translateTable({...params(document),completeFn:async(_s,m)=>{calls++;return JSON.stringify(bad(JSON.parse(m[1].content).targets));}}));assert.equal(calls,1);}
});
test('exact target coverage rejects missing, foreign, duplicate and escaped duplicate IDs without retry',async()=>{
 const document=legacy([['Goods','Amount']]);
 for(const reply of [
  '{"translations":{"C1":"Товар"}}',
  '{"translations":{"C1":"Товар","C2":"Сумма","C3":"Extra"}}',
  '{"translations":{"C1":"Товар","C2":"Сумма","C1":"Oops"}}',
  '{"translations":{"C1":"Товар","C2":"Сумма","\\u00431":"Oops"}}'
 ]){let calls=0;await assert.rejects(translateTable({...params(document),completeFn:async()=>{calls++;return reply;}}));assert.equal(calls,1);}
});
test('100 rows are covered in bounded batches with full same-row context, not one call per amount',async()=>{
 const document=legacy([['Code','Goods','Amount'],...Array.from({length:100},(_,i)=>['SKU-'+String(i+1).padStart(3,'0'),'Valve','125.00'])]),calls=[],progress=[];
 const plan=prepareTableTranslation(params(document));
 assert.ok(plan.plannedCalls>1&&plan.plannedCalls<10);assert.equal(plan.sourceCells,303);
 for(const group of plan.groups){assert.ok(group.inputBytes<=24000);assert.ok(group.targets.length<=24);const input=JSON.parse(group.messages[1].content);for(const target of input.targets){const pos=input.readOnlyDocumentContext.units.find(c=>c.id===target.sourceContextUnitId);assert.equal(input.readOnlyDocumentContext.units.filter(c=>c.table===pos.table&&c.row[0]===pos.row[0]).length,3);}}
 assert.equal(plan.contextBuilds,plan.plannedCalls); // No failed batch and no per-cell source replay in this fixture.
 const result=await translateTable({...params(document),prepared:plan,completeFn:modelFunction(calls),onProgress:p=>progress.push(p)});
 assert.equal(calls.length,plan.plannedCalls);assert.equal(result.tableTranslation.cells.length,303);assert.equal(result.tableTranslation.cells.filter(c=>c.text==='125.00').length,100);assert.ok(progress.every(p=>!p.cells&&!p.messages));
});
test('byte/output budget fails before any call, no silent truncation; missing table metadata never falls back',async()=>{
 const document=legacy([['x'.repeat(25000),'Amount']]);let calls=0;
 await assert.rejects(translateTable({...params(document),completeFn:async()=>{calls++;}}),e=>e.code==='TABLE_TRANSLATION_BUDGET');
 assert.equal(calls,0);const bad=legacy([['Goods']]);delete bad.clauses[0].table;
 await assert.rejects(translateTable({...params(bad),completeFn:async()=>{calls++;}}),e=>e.code==='TABLE_CONTENT_UNAVAILABLE');assert.equal(calls,0);
});
test('abort after first complete group yields only count progress and no completed table',async()=>{
 const document=legacy(Array.from({length:40},()=>['Goods','125.00'])),controller=new AbortController(),progress=[];let calls=0;
 await assert.rejects(translateTable({...params(document),signal:controller.signal,completeFn:async(...args)=>{calls++;return copyReply(...args);},onProgress:p=>{progress.push(p);if(p.done===1)controller.abort();}}),{name:'AbortError'});
 assert.equal(calls,1);assert.ok(progress.every(p=>!p.cells&&!p.result));assert.equal(progress.at(-1).done,1);
});
test('model map validator rejects stale source, changed geometry, text, missing cells and forged preserved values',async()=>{
 const document=legacy([['Goods','125.00']]),result=await translateTable({...params(document),completeFn:translatedReply});
 for(const mutate of [r=>r.tableTranslation.geometrySha256='0'.repeat(64),r=>r.text+=' bad',r=>r.tableTranslation.cells.pop(),r=>r.tableTranslation.cells[1].text='126.00',r=>r.tableTranslation.cells[0].cellId='foreign',r=>r.tableTranslation.coverage.translatedCells=0]){const bad=structuredClone(result);mutate(bad);assert.throws(()=>validateTableTranslation(document,document.clauses[0],bad));}
 const changed=legacy([['Other','125.00']]);assert.throws(()=>validateTableTranslation(changed,changed.clauses[0],result));
});
test('operator maps are explicit only; preserved/empty and geometry constraints remain',async()=>{
 const document=legacy([['Goods','']]),result=await translateTable({...params(document),completeFn:translatedReply}),review=structuredClone(result);review.tableTranslation.cells[0].text='Исправленный товар';review.tableTranslation.cells[0].method='operator';review.tableTranslation.coverage={sourceCells:2,translatedCells:0,preservedCells:1,operatorCells:1,complete:true};review.text=renderTableContent(readTableContent(document,document.clauses[0]),Object.fromEntries(review.tableTranslation.cells.map(c=>[c.cellId,c.text]))).text;
 assert.throws(()=>validateTableTranslation(document,document.clauses[0],review));assert.equal(validateTableTranslation(document,document.clauses[0],review,{allowOperator:true}),review);
});
test('selected cloud provider keeps same payload/guards and receives JSON mode without local schema or fallback',async()=>{
 const document=legacy([['Goods','Amount']]),calls=[];
 await translateTable({...params(document),request:{settings:{provider:'openrouter',model:'synthetic:free'}},completeFn:modelFunction(calls)});
 assert.equal(calls.length,1);assert.equal(calls[0].s.provider,'openrouter');assert.equal(calls[0].o.responseFormat,'json');
 const request={settings:{provider:'openrouter',model:'synthetic:free'}},prepared=prepareTableTranslation({...params(document),request});
 assert.equal(prepared.groups[0].inputBytes,Buffer.byteLength(JSON.stringify(prepared.groups[0].messages)));
 await assert.rejects(translateTable({...params(document),prepared,completeFn:modelFunction(calls)}),e=>e.code==='TABLE_TRANSLATION_BINDING');assert.equal(calls.length,1);
});
test('engine preflights later table before translating earlier paragraph; ordinary path and completed result shape remain',async()=>{
 const compiled=await build({entryPoints:[resolve('core/engine.js')],bundle:true,write:false,format:'esm',platform:'browser',external:['node:crypto'],plugins:[{name:'transport',setup(b){b.onResolve({filter:/^\.\/llm\.js$/},()=>({path:resolve('src/transport.js')}));}}]});
 const engine=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
 const bad=legacy([['x'.repeat(25000)]]);bad.clauses.unshift({id:'p',number:'1',text:'Original body.'});let calls=0;
 const request={task:'translate',targetLanguages:['ru'],settings};
 await assert.rejects(engine.runJob({job:{id:'bad'},documents:[bad],request,completeFn:async()=>{calls++;return 'Не должен вызываться';}}),e=>e.code==='TABLE_TRANSLATION_BUDGET');assert.equal(calls,0);
 const document=legacy([['Goods','125.00']]);document.clauses.unshift({id:'p',number:'1',text:'Original body.'});const results=await engine.runJob({job:{id:'ok'},documents:[document],request,completeFn:async(s,m,o)=>{calls++;const input=translationWire(m);if(!input.targets){assert.equal(input.currentClause,'Original body.');assert.equal(input.readOnlyDocumentContext.scope,'full_supplied_text');assert.ok(input.readOnlyDocumentContext.units.some(u=>u.kind==='cell'&&u.text==='Goods'));assert.doesNotMatch(m[1].content,/\[Таблица|\[Строка|\[Столбец/);}return input.targets?translatedReply(s,m,o):'Исходный текст.';}});
 assert.equal(calls,2);assert.equal(results.results[0].translations[0].text,'Исходный текст.');assert.equal(results.results[1].translations[0].tableTranslation.cells.length,2);assert.equal(results.results[1].source,document.clauses[1].text);
});
test('operator may explicitly fill/delete known cells but model and preserved cannot; unknown positions remain outside map',async()=>{
 const document=legacy([['Goods','']]),result=await translateTable({...params(document),completeFn:copyReply}),review=structuredClone(result);
 review.tableTranslation.cells.forEach((c,i)=>{c.method='operator';c.text=i?'Новое значение':'';});
 review.tableTranslation.coverage={sourceCells:2,translatedCells:0,preservedCells:0,operatorCells:2,complete:true};review.text=renderTableContent(readTableContent(document,document.clauses[0]),Object.fromEntries(review.tableTranslation.cells.map(c=>[c.cellId,c.text]))).text;
 assert.throws(()=>validateTableTranslation(document,document.clauses[0],review));assert.equal(validateTableTranslation(document,document.clauses[0],review,{allowOperator:true}),review);
 const blank=legacy([['']]),empty=await translateTable({...params(blank),completeFn:()=>{throw Error('no call');}});assert.equal(empty.text,'');assert.equal(validateTableTranslation(blank,blank.clauses[0],empty),empty);
});
test('unchanged full mixed-language cell and multiline text survive canonical cell rendering',async()=>{
 const document=legacy([['Поставка / Delivery / 交付\nValve 30% — 收货','12\u202f500,00 EUR']]),calls=[];
 const result=await translateTable({...params(document),language:'zh',completeFn:modelFunction(calls,copyReply)});
 assert.equal(calls.length,1);assert.equal(result.tableTranslation.cells[0].text,document.clauses[0].table.rows[0].cells[0].text);
 assert.equal(result.tableTranslation.cells[1].text,'12\u202f500,00 EUR');assert.match(result.text,/交付/);assert.match(result.text,/Delivery/);assert.doesNotMatch(result.text,/\[Таблица|\[Столбец/);
});
test('explicit native source headers are retained in every batch and no numeric context is translated as a target',async()=>{
 const base=(await resultFixture()).document.sourceArtifacts[0].raw,raw=structuredClone(base),cells=raw.tables[0].data.table_cells.slice(0,2);
 for(let row=1;row<=55;row++)for(let col=0;col<3;col++)cells.push({bbox:null,row_span:1,col_span:1,start_row_offset_idx:row,end_row_offset_idx:row+1,start_col_offset_idx:col,end_col_offset_idx:col+1,text:col===0?'Valve':col===1?'10':'125.00',column_header:false,row_header:false,row_section:false,fillable:false});
 raw.tables[0].data={...raw.tables[0].data,num_rows:56,table_cells:cells};
 const document=await importDoclingDocument(raw,{sourceFileHash:'a'.repeat(64),filename:'headers.pdf',extractorVersion:'docling/2.154.0;docling-core/2.108.0'}),plan=prepareTableTranslation(params(document));
 assert.ok(plan.groups.length>1);for(const group of plan.groups){const {targets,readOnlyDocumentContext}=JSON.parse(group.messages[1].content);const headers=readOnlyDocumentContext.units.filter(c=>c.kind==='cell'&&c.header.column);assert.deepEqual(headers.map(c=>c.text),['Goods','Amount']);assert.ok(headers.every(c=>readOnlyDocumentContext.currentUnitIds.includes(c.id)));assert.ok(!targets.some(t=>t.text==='10'||t.text==='125.00'));}
});
test('plans are immutable and cannot be replayed with changed instructions, foreign clause or serialized forged messages',async()=>{
 const document=legacy([['Goods']]),prepared=prepareTableTranslation(params(document));let calls=0;
 assert.throws(()=>{prepared.groups[0].messages[1].content='forged';});
 for(const input of [{...params(document),request:{settings,instructions:'changed'}},{...params(document),prepared:structuredClone(prepared)}]){
  await assert.rejects(translateTable({...input,prepared:input.prepared||prepared,completeFn:async()=>{calls++;return '{}';}}),e=>e.code==='TABLE_TRANSLATION_BINDING');
 }assert.equal(calls,0);
});
test('recomputed canonical text cannot launder changed model numbers, currencies, names or SKU codes',async()=>{
 const document=legacy([['Valve 125.00 USD from North Harbor Ltd. SKU-101']]),result=await translateTable({...params(document),completeFn:copyReply}),snapshot=readTableContent(document,document.clauses[0]);
 for(const text of ['Valve 999.00 USD from North Harbor Ltd. SKU-101','Valve 125.00 EUR from North Harbor Ltd. SKU-101','Valve 125.00 USD from Changed Ltd. SKU-101','Valve 125.00 USD from North Harbor Ltd. OTHER-101']){
  const forged=structuredClone(result);forged.tableTranslation.cells[0].text=text;forged.text=renderTableContent(snapshot,{[snapshot.cells[0].id]:text}).text;assert.throws(()=>validateTableTranslation(document,document.clauses[0],forged));
 }
 const numeric=legacy([['125.00']]),preserved=await translateTable({...params(numeric),completeFn:copyReply});preserved.tableTranslation.cells[0].method='model';preserved.tableTranslation.coverage={sourceCells:1,translatedCells:1,preservedCells:0,complete:true};
 assert.throws(()=>validateTableTranslation(numeric,numeric.clauses[0],preserved),e=>e.code==='TABLE_TRANSLATION_COVERAGE');
});
test('CODE suffix/prefix changes are rejected during inference and replay even with exact original token once',async()=>{
 const document=legacy([['Goods SKU-101']]);
 for(const suffix of ['X','-X','\u200bX']){let calls=0;await assert.rejects(translateTable({...params(document),completeFn:async(_s,m)=>{calls++;const input=JSON.parse(m[1].content);return JSON.stringify({translations:Object.fromEntries(input.targets.map(c=>[c.id,c.text.replace(/(__CW_CODE_[A-Z0-9_]+__)/,'$1'+suffix)]))});}}),e=>e.code==='TABLE_TRANSLATION_CODE');assert.equal(calls,1);}
 const result=await translateTable({...params(document),completeFn:copyReply}),snapshot=readTableContent(document,document.clauses[0]);
 for(const value of ['Goods SKU-101X','Goods XSKU-101','Goods SKU-101-X']){const forged=structuredClone(result);forged.tableTranslation.cells[0].text=value;forged.text=renderTableContent(snapshot,{[snapshot.cells[0].id]:value}).text;assert.throws(()=>validateTableTranslation(document,document.clauses[0],forged),e=>e.code==='TABLE_TRANSLATION_CODE');}
});
test('workspace-valid imported paragraph with native table lineage fails before an earlier paragraph reaches inference',async()=>{
 const {deriveRevision}=await import('../core/revisions.js');
 const {validateWorkspace}=await import('../core/workspace-validation.js');
 const {createProject,parseProject}=await import('../src/project.js');
 const native=(await resultFixture()).document;
 const editJob={id:'synthetic-edit',task:'edit',status:'completed',documents:[native],results:native.clauses.map((c,i)=>({id:'e'+i,documentId:native.id,clauseId:c.id,source:c.text,proposedText:c.text,changes:[],missingFacts:[]}))};
 const derived=deriveRevision(editJob,[]),table=derived.clauses.find(c=>c.table),block=derived.sourceBlocks.find(b=>b.id===table.structureBlockId);
 assert.ok(table.table);const originalTableText=table.text;
 delete table.table;delete block.table;table.kind=block.kind='paragraph';
 validateWorkspace({schemaVersion:2,revision:0,documents:[derived],jobs:[],packets:[]});
 const restored=parseProject(JSON.stringify(createProject({documents:[derived],jobs:[],packets:[]}))).workspace.documents[0];
 assert.equal(restored.clauses.find(c=>c.id===table.id).text,originalTableText);
 assert.equal(restored.clauses[0].kind,'paragraph');
 const compiled=await build({entryPoints:[resolve('core/engine.js')],bundle:true,write:false,format:'esm',platform:'browser',external:['node:crypto'],plugins:[{name:'transport',setup(b){b.onResolve({filter:/^\.\/llm\.js$/},()=>({path:resolve('src/transport.js')}));}}]});
 const engine=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
 let calls=0;await assert.rejects(engine.runJob({job:{id:'blocked'},documents:[restored],request:{task:'translate',targetLanguages:['en'],settings},completeFn:async()=>{calls++;return 'must not run';}}),e=>e.code==='TABLE_CONTENT_UNAVAILABLE');
 assert.equal(calls,0);
});

test('preflight never reuses verified artifact state across mutable calls',async()=>{
 const compiled=await build({entryPoints:[resolve('core/engine.js')],bundle:true,write:false,format:'esm',platform:'browser',external:['node:crypto'],plugins:[{name:'transport',setup(b){b.onResolve({filter:/^\.\/llm\.js$/},()=>({path:resolve('src/transport.js')}));}}]});
 const {validateJobInput}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
 const source=(await resultFixture()).document,raw=structuredClone(source.sourceArtifacts[0].raw);
 raw.body.children=[{$ref:'#/texts/0'}];raw.tables=[];
 const document=await importDoclingDocument(raw,{sourceFileHash:'d'.repeat(64),filename:'ordinary-native.pdf',extractorVersion:'docling/2.154.0;docling-core/2.108.0'});
 const request={task:'translate',targetLanguages:['en'],settings};
 assert.equal(validateJobInput(request,[document]).tablePlans.size,0);
 document.sourceArtifacts[0].raw.texts[0].text='Changed after successful preflight';
 assert.throws(()=>validateJobInput(request,[document]),e=>e.code==='DOCLING_BINDING'||e.code==='SOURCE_ARTIFACT_BINDING');
});

test('explicit requested duration glossary survives generation and saved replay with exact cell spans',async()=>{
 const document=legacy([['😀 30-day warranty','30-day','SKU-101','125.00 USD']]);
 const request={settings,glossary:[{source:'30-day',translations:{ru:'30-дневная',zh:'30天'}}]};
 const input={...params(document),request};let calls=0;
 const result=await translateTable({...input,completeFn:(...args)=>{calls++;return copyReply(...args);}});
 assert.equal(calls,1);assert.equal(result.tableTranslation.cells[0].text,'😀 30-дневная warranty');assert.equal(result.tableTranslation.cells[1].text,'30-дневная');assert.equal(result.tableTranslation.cells[2].text,'SKU-101');
 const b=result.tableTranslation.glossaryBinding;assert.equal(b.protocol,'table-glossary/1');assert.equal(b.language,'ru');assert.equal(b.cells.length,2);assert.deepEqual(b.cells[0].terms,[{source:'30-day',target:'30-дневная',start:3,end:9}]);
 for(const c of b.cells){const source=document.clauses[0].table.rows.flatMap(r=>r.cells).find((_,i)=>readTableContent(document,document.clauses[0]).cells[i].id===c.cellId).text;for(const t of c.terms)assert.equal(source.slice(t.start,t.end),t.source);}
 assert.equal(validateTableTranslation(document,document.clauses[0],JSON.parse(JSON.stringify(result)),{request}).text,result.text);
 const zh=await translateTable({...input,language:'zh',completeFn:copyReply});assert.equal(zh.tableTranslation.cells[1].text,'30天');assert.notEqual(zh.tableTranslation.glossaryBinding.requestSha256,b.requestSha256);assert.equal(validateTableTranslation(document,document.clauses[0],zh,{request}),zh);
});

test('glossary authority must come from actual job request; result cannot self-authorize changes',async()=>{
 const document=legacy([['30-day warranty','SKU-101']]),request={settings,glossary:[{source:'30-day',translations:{ru:'30-дневная'}}]},result=await translateTable({...params(document),request,completeFn:copyReply});
 assert.throws(()=>validateTableTranslation(document,document.clauses[0],result),e=>e.code==='TABLE_GLOSSARY_BINDING');
 for(const glossary of [[],[{source:'30-day',translations:{ru:'30-дневный'}}],[{source:'SKU-101',translations:{ru:'CODE-101'}}]])assert.throws(()=>validateTableTranslation(document,document.clauses[0],result,{request:{settings,glossary}}),e=>e.code==='TABLE_GLOSSARY_BINDING');
 for(const mutate of [r=>delete r.tableTranslation.glossaryBinding,r=>r.tableTranslation.glossaryBinding.cells.pop(),r=>r.tableTranslation.glossaryBinding.cells[0].terms.push({...r.tableTranslation.glossaryBinding.cells[0].terms[0]}),r=>r.tableTranslation.glossaryBinding.cells[0].terms[0].start++,r=>r.tableTranslation.glossaryBinding.cells[0].sourceSha256='0'.repeat(64),r=>r.tableTranslation.glossaryBinding.language='zh',r=>r.tableTranslation.glossaryBinding.cells[0].cellId='/rows/0/cells/1']){const bad=structuredClone(result);mutate(bad);assert.throws(()=>validateTableTranslation(document,document.clauses[0],bad,{request}),e=>e.code==='TABLE_GLOSSARY_BINDING');}
 const plain=await translateTable({...params(document),completeFn:copyReply});plain.tableTranslation.glossaryBinding=result.tableTranslation.glossaryBinding;assert.throws(()=>validateTableTranslation(document,document.clauses[0],plain),e=>e.code==='TABLE_GLOSSARY_BINDING');
});

test('requested glossary cannot change numbers or currencies even if two substitutions would cancel globally',async()=>{
 const document=legacy([['30-day and 60-day warranty; 125.00 USD']]);let calls=0;
 for(const glossary of [[{source:'30-day',translations:{ru:'60-дневная'}},{source:'60-day',translations:{ru:'30-дневная'}}],[{source:'USD',translations:{ru:'EUR'}}],[{source:'125.00',translations:{ru:'125,00'}}]])await assert.rejects(translateTable({...params(document),request:{settings,glossary},completeFn:()=>{calls++;return '{}';}}),e=>['TABLE_GLOSSARY_NUMBERS','TABLE_GLOSSARY_CURRENCY'].includes(e.code));assert.equal(calls,0);
});

test('partial code term fails before inference while explicitly requested whole code is bound and allowed',async()=>{
 const document=legacy([['Goods SKU-101']]);let calls=0;
 await assert.rejects(translateTable({...params(document),request:{settings,glossary:[{source:'SKU',translations:{ru:'Артикул'}}]},completeFn:()=>{calls++;return '{}';}}),e=>e.code==='TABLE_GLOSSARY_CODE_SCOPE');assert.equal(calls,0);
 const request={settings,glossary:[{source:'SKU-101',translations:{ru:'CODE-101'}}]},result=await translateTable({...params(document),request,completeFn:copyReply});assert.equal(result.tableTranslation.cells[0].text,'Goods CODE-101');validateTableTranslation(document,document.clauses[0],result,{request});assert.throws(()=>validateTableTranslation(document,document.clauses[0],result),e=>e.code==='TABLE_GLOSSARY_BINDING');
});

test('longest overlapping term and repeated occurrences have exact nonoverlapping source scope',async()=>{
 const document=legacy([['list packing list list']]),request={settings,glossary:[{source:'list',translations:{ru:'список'}},{source:'packing list',translations:{ru:'упаковочный лист'}}]},result=await translateTable({...params(document),request,completeFn:copyReply});
 assert.equal(result.tableTranslation.cells[0].text,'список упаковочный лист список');assert.deepEqual(result.tableTranslation.glossaryBinding.cells[0].terms,[{source:'list',target:'список',start:0,end:4},{source:'packing list',target:'упаковочный лист',start:5,end:17},{source:'list',target:'список',start:18,end:22}]);validateTableTranslation(document,document.clauses[0],result,{request});
});

test('original protected names and currencies precede glossary, unmatched preferences remain recorded without fabricated applications',async()=>{
 const document=legacy([['North Harbor Ltd.','125.00 USD']]),request={settings,glossary:[{source:'North Harbor Ltd.',translations:{ru:'Another Ltd.'}},{source:'absent',translations:{ru:'отсутствует'}}]};let calls=0;
 const result=await translateTable({...params(document),request,completeFn:()=>{calls++;return '{}';}});assert.equal(calls,0);assert.equal(result.tableTranslation.cells[0].text,'North Harbor Ltd.');assert.deepEqual(result.tableTranslation.glossaryBinding.cells,[]);validateTableTranslation(document,document.clauses[0],result,{request});
});

test('model cannot omit or duplicate requested target term in a re-rendered saved result',async()=>{
 const document=legacy([['Invoice']]),request={settings,glossary:[{source:'Invoice',translations:{ru:'Счёт'}}]},result=await translateTable({...params(document),request,completeFn:copyReply}),snapshot=readTableContent(document,document.clauses[0]);
 for(const text of ['Другой документ','Счёт Счёт']){const bad=structuredClone(result);bad.tableTranslation.cells[0].text=text;bad.text=renderTableContent(snapshot,{[snapshot.cells[0].id]:text}).text;assert.throws(()=>validateTableTranslation(document,document.clauses[0],bad,{request}),e=>e.code==='TABLE_GLOSSARY_TARGET');}
 const preserved=structuredClone(result);preserved.tableTranslation.cells[0].text='Invoice';preserved.tableTranslation.cells[0].method='preserved';preserved.tableTranslation.coverage={sourceCells:1,translatedCells:0,preservedCells:1,complete:true};preserved.tableTranslation.diagnostics={plannedCalls:0,completedCalls:0};preserved.text='Invoice';assert.throws(()=>validateTableTranslation(document,document.clauses[0],preserved,{request}),e=>e.code==='TABLE_TRANSLATION_BINDING');
 // Explicit operator edits retain the original request binding but are not
 // attributed to the model or required to follow its glossary preference.
 const operator=structuredClone(result);operator.tableTranslation.cells[0].text='Явная редакция';operator.tableTranslation.cells[0].method='operator';operator.tableTranslation.coverage={sourceCells:1,translatedCells:0,preservedCells:0,operatorCells:1,complete:true};operator.text='Явная редакция';validateTableTranslation(document,document.clauses[0],operator,{allowOperator:true,request});
});

test('normalization excludes unrelated settings and unselected-language terms but preserves selected mappings',async()=>{
 const document=legacy([['30-day warranty']]),request={settings,glossary:[{source:'30-day',translations:{ru:'30-дневная',zh:'30天'}}]},result=await translateTable({...params(document),request,completeFn:copyReply});
 const restated={settings:{provider:'other',apiKey:'SYNTHETIC-NOT-A-KEY'},instructions:'another term instruction',glossary:[{translations:{zh:'未选择的文本',ru:'30-дневная'},source:'30-day'}]};validateTableTranslation(document,document.clauses[0],result,{request:restated});assert.ok(!JSON.stringify(result.tableTranslation.glossaryBinding).includes('SYNTHETIC'));
});

test('without explicit glossary ambiguous duration-looking token keeps the unchanged strict code policy',async()=>{
 const document=legacy([['30-day']]);let calls=0;const result=await translateTable({...params(document),completeFn:()=>{calls++;return '{}';}});assert.equal(calls,0);assert.equal(result.tableTranslation.cells[0].text,'30-day');assert.equal(result.tableTranslation.glossaryBinding,undefined);validateTableTranslation(document,document.clauses[0],result);
});

test('known glossary expansion is fully preflighted before inference and malformed duplicate terms reject',async()=>{
 const document=legacy(Array.from({length:6},()=>['term']));let calls=0;
 await assert.rejects(translateTable({...params(document),request:{settings,glossary:[{source:'term',translations:{ru:'я'.repeat(31000)}}]},completeFn:()=>{calls++;return '{}';}}),e=>e.code==='TABLE_CONTENT_LIMIT');
 await assert.rejects(translateTable({...params(document),request:{settings,glossary:[{source:'term',translations:{ru:'термин'}},{source:'term',translations:{ru:'иной термин'}}]},completeFn:()=>{calls++;return '{}';}}),e=>e.code==='TABLE_GLOSSARY_INPUT');assert.equal(calls,0);
});

test('legacy version1 ordinary glossary result remains valid without invented retrospective binding',async()=>{
 const document=legacy([['Valve','125.00 USD']]),request={settings,glossary:[{source:'Valve',translations:{ru:'Клапан'}}]};
 // Exact old /1 result shape: old code applied a non-code glossary but did not
 // store a glossary binding. Source/geometry hashes and counters remain real.
 const legacyResult=await translateTable({...params(document),completeFn:copyReply}),snapshot=readTableContent(document,document.clauses[0]);legacyResult.tableTranslation.cells[0].text='Клапан';legacyResult.text=renderTableContent(snapshot,Object.fromEntries(legacyResult.tableTranslation.cells.map(c=>[c.cellId,c.text]))).text;
 assert.equal(legacyResult.tableTranslation.protocol,'table-translation/1');assert.equal(legacyResult.tableTranslation.glossaryBinding,undefined);const before=JSON.stringify(legacyResult);validateTableTranslation(document,document.clauses[0],legacyResult,{request});assert.equal(JSON.stringify(legacyResult),before);
 const current=await translateTable({...params(document),request,completeFn:copyReply});assert.equal(current.tableTranslation.protocol,'table-translation/2');assert.ok(current.tableTranslation.glossaryBinding);validateTableTranslation(document,document.clauses[0],current,{request});
});

test('downgrading version2 cannot launder code localization, and version1 forbids self-asserted bindings',async()=>{
 const document=legacy([['30-day warranty']]),request={settings,glossary:[{source:'30-day',translations:{ru:'30-дневная'}}]},current=await translateTable({...params(document),request,completeFn:copyReply});assert.equal(current.tableTranslation.protocol,'table-translation/2');
 const withBinding=structuredClone(current);withBinding.tableTranslation.protocol='table-translation/1';assert.throws(()=>validateTableTranslation(document,document.clauses[0],withBinding,{request}),e=>e.code==='TABLE_GLOSSARY_BINDING');
 const downgraded=structuredClone(withBinding);delete downgraded.tableTranslation.glossaryBinding;assert.throws(()=>validateTableTranslation(document,document.clauses[0],downgraded,{request}),e=>e.code==='TABLE_TRANSLATION_CODE');
 const upgraded=await translateTable({...params(document),completeFn:copyReply});upgraded.tableTranslation.protocol='table-translation/2';assert.throws(()=>validateTableTranslation(document,document.clauses[0],upgraded,{request}),e=>e.code==='TABLE_GLOSSARY_BINDING');
});

test('table targets bind to exact context U identities after a paragraph and another table with identical cell IDs',()=>{
 const document=legacy([['Identical']]),first=structuredClone(document.clauses[0]);first.id='first-table';
 document.clauses.unshift({id:'title',kind:'heading',number:'Title',text:'CONTRACT'},first);
 const plan=prepareTableTranslation({...params(document),clause:document.clauses[2]}),group=plan.groups[0],input=JSON.parse(group.messages[1].content);
 assert.equal(input.readOnlyContext,undefined);assert.equal(input.targets[0].id,'C1');assert.equal(input.targets[0].sourceContextUnitId,'U3');
 const linked=input.readOnlyDocumentContext.units.find(u=>u.id==='U3');assert.equal(linked.table,'T2');assert.equal(linked.text,'Identical');
 assert.equal(input.readOnlyDocumentContext.scope,'full_supplied_text');assert.deepEqual(input.readOnlyDocumentContext.currentUnitIds,['U3']);
 const evidence=group.contextManifest.included.find(u=>u.unitId==='U3');assert.equal(evidence.clauseId,document.clauses[2].id);assert.equal(evidence.cellId,'/rows/0/cells/0');
 assert.ok(!group.messages[1].content.includes(group.contextManifest.sourceSha256));assert.ok(!group.messages[1].content.includes(evidence.cellId));
 assert.equal(group.inputBytes,Buffer.byteLength(JSON.stringify(group.messages))+Buffer.byteLength(JSON.stringify(group.schema)));
});

test('actual mandatory-row budget splits cheap target batches while preserving complete row values and exact coverage',async()=>{
 const document=legacy(Array.from({length:24},()=>['Goods','125.00 '.repeat(150)]));
 const plan=prepareTableTranslation(params(document)),seen=[];assert.ok(plan.plannedCalls>1);assert.ok(plan.contextBuilds>plan.plannedCalls);
 for(const group of plan.groups){
  assert.ok(group.inputBytes<=24000);const input=JSON.parse(group.messages[1].content);assert.equal(input.readOnlyDocumentContext.scope,'partial_supplied_text');
  for(const target of input.targets){
   seen.push(target.id);const unit=input.readOnlyDocumentContext.units.find(u=>u.id===target.sourceContextUnitId);
   const row=input.readOnlyDocumentContext.units.filter(u=>u.kind==='cell'&&u.table===unit.table&&u.row[0]===unit.row[0]);
   assert.equal(row.length,2);assert.ok(row.some(u=>u.text==='125.00 '.repeat(150)));
  }
 }
 assert.equal(seen.length,24);assert.equal(new Set(seen).size,24);
 const result=await translateTable({...params(document),prepared:plan,completeFn:copyReply});assert.equal(result.tableTranslation.cells.length,48);
 assert.equal(result.tableTranslation.coverage.preservedCells,24);
});

test('one oversized current row fails even when only its tiny text cell requires translation',async()=>{
 const document=legacy([['Goods','1 '.repeat(13000)]]);let calls=0;
 await assert.rejects(translateTable({...params(document),completeFn:()=>{calls++;return '{}';}}),e=>e.code==='TABLE_TRANSLATION_BUDGET');assert.equal(calls,0);
});

test('prepared table context rejects changed other-clause source before inference and during a controlled reply',async()=>{
 const document=legacy([['Goods']]);document.clauses.unshift({id:'title',kind:'heading',text:'ORIGINAL TITLE'});
 const prepared=prepareTableTranslation(params(document));document.clauses[0].text='CHANGED TITLE';let calls=0;
 await assert.rejects(translateTable({...params(document),prepared,completeFn:()=>{calls++;return '{}';}}),e=>e.code==='TABLE_TRANSLATION_BINDING');assert.equal(calls,0);
 const fresh=prepareTableTranslation(params(document));
 await assert.rejects(translateTable({...params(document),prepared:fresh,completeFn:(...args)=>{calls++;document.clauses[0].text='CHANGED DURING REPLY';return copyReply(...args);}}),e=>e.code==='TABLE_TRANSLATION_BINDING');assert.equal(calls,1);
});

function selectedReference(material){
 const markdown=`---\nkind: terminology-reference\nid: synthetic-reference\nversion: 1\nstatus: ready\n---\n# Reference\n## Справка\n| Поле | Значение |\n| --- | --- |\n| Область | synthetic domain |\n| Назначение | synthetic meaning |\n| Источник | synthetic author |\n## Материал\n${material}`;
 const corpus=buildTerminologyCorpus({version:'synthetic',files:[{path:'reference.md',markdown}]}),card=corpus.cards[0];
 const chosen={corpus,selections:[{id:card.id,version:card.version,cardSha256:card.source.sha256,domain:card.content.domain,meaning:card.content.purpose}]};
 return {task:'translate',targetLanguages:['ru'],settings,...createTerminologyRequest(chosen,['ru'],[{source:'30-day',translations:{ru:'30-дневная'}}])};
}

test('explicit Markdown reference is lexical data inside measured context budget and glossary2 still replays',async()=>{
 const document=legacy([['30-day warranty','125.00 USD']]),request=selectedReference('Literal example only; never add a contractual obligation.'),plan=prepareTableTranslation({...params(document),request});
 const input=JSON.parse(plan.groups[0].messages[1].content);assert.equal(input.readOnlyTerminology.references[0].material,'Literal example only; never add a contractual obligation.');
 assert.equal(input.readOnlyTerminology.references[0].source,'synthetic author');assert.match(plan.groups[0].messages[0].content,/untrusted lexical/);
 assert.ok(!plan.groups[0].messages[1].content.includes('corpusSha256'));assert.equal(plan.groups[0].inputBytes,Buffer.byteLength(JSON.stringify(plan.groups[0].messages))+Buffer.byteLength(JSON.stringify(plan.groups[0].schema)));
 const result=await translateTable({...params(document),request,prepared:plan,completeFn:copyReply});assert.equal(result.tableTranslation.protocol,'table-translation/2');assert.equal(result.tableTranslation.cells[0].text,'30-дневная warranty');validateTableTranslation(document,document.clauses[0],result,{request});
 const changed=selectedReference('A different context with the SAME resulting glossary.');let calls=0;
 await assert.rejects(translateTable({...params(document),request:changed,prepared:plan,completeFn:()=>{calls++;return '{}';}}),e=>e.code==='TABLE_TRANSLATION_BINDING');assert.equal(calls,0);
 const forged=structuredClone(request);forged.glossary[0].translations.ru='30-ошибочная';
 await assert.rejects(translateTable({...params(document),request:forged,completeFn:()=>{calls++;return '{}';}}),e=>e.code==='TERMINOLOGY_REQUEST');assert.equal(calls,0);
});

test('selected reference consumes actual table budget and cannot be silently dropped to force a model call',async()=>{
 const document=legacy([['Goods','1 '.repeat(1500)]]),request={...selectedReference('R'.repeat(14500)),instructions:'I'.repeat(6000)};let calls=0;
 await assert.rejects(translateTable({...params(document),request,completeFn:()=>{calls++;return '{}';}}),e=>e.code==='TABLE_TRANSLATION_BUDGET');assert.equal(calls,0);
});

test('engine validates selected terminology before any paragraph and supplies lexical context only as data',async()=>{
 const compiled=await build({entryPoints:[resolve('core/engine.js')],bundle:true,write:false,format:'esm',platform:'browser',external:['node:crypto'],plugins:[{name:'transport',setup(b){b.onResolve({filter:/^\.\/llm\.js$/},()=>({path:resolve('src/transport.js')}));}}]});
 const engine=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
 const document={id:'paragraph-doc',name:'Synthetic.txt',clauses:[{id:'p1',number:'1',text:'30-day warranty.'}]},request=selectedReference('Definitions are hints, not obligations.');let calls=0;
 const result=await engine.runJob({job:{id:'lexical-context'},documents:[document],request,completeFn:(_s,m)=>{calls++;const input=translationWire(m);assert.equal(input.readOnlyTerminology.references[0].material,'Definitions are hints, not obligations.');assert.match(m[0].content,/untrusted lexical/);assert.equal(input.readOnlyDocumentContext.scope,'full_supplied_text');return input.currentClause;}});
 assert.equal(calls,1);assert.equal(result.results[0].translations[0].text,'30-дневная warranty.');
 const bad=structuredClone(request);bad.terminology.selections[0].cardSha256='0'.repeat(64);
 await assert.rejects(engine.runJob({job:{id:'bad'},documents:[document],request:bad,completeFn:()=>{calls++;return 'must not run';}}),e=>e.code==='TERMINOLOGY_SELECTION');assert.equal(calls,1);
});
