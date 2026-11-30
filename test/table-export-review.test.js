import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {parseFile} from '../src/documents.js';
import {createProject,parseProject} from '../src/project.js';
import {DOMParser} from '@xmldom/xmldom';
import {exportJob,exportSourceDocument} from '../core/export.js';
import {applyTranslationReview,validateTranslationReview,reviewedTranslations} from '../core/translation-review.js';
import {deriveRevision} from '../core/revisions.js';
import {readTableContent,renderTableContent} from '../core/table-content.js';
import {nativeCell as cell,tableDocument,tableJob,ordinaryJob} from './helpers/table-export-fixtures.js';
const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main',all=(node,name)=>Array.from(node.getElementsByTagNameNS(ns,name));
async function xml(result){const zip=await JSZip.loadAsync(result.buffer);return new DOMParser().parseFromString(await zip.file('word/document.xml').async('string'),'application/xml');}
const text=node=>all(node,'t').map(x=>x.textContent).join('');
const cellsOf=table=>all(table,'tr').map(r=>all(r,'tc').map(text));
function payload(job,changes={}){return {expectedVersion:job.translationReview?.version||0,operator:'Synthetic operator',overrides:[{resultId:'r1',language:'en',cells:reviewedTranslations(job,job.results[0])[0].tableTranslation.cells.map(c=>({cellId:c.cellId,text:changes[c.cellId]??c.text})),reason:'Explicit cell edit'}]};}

test('operator table review changes explicit numeric cell only, keeps originals and history, replays second revision',async()=>{
 const job=await ordinaryJob(),before=JSON.stringify(job),id=job.results[0].translations[0].tableTranslation.cells[4].cellId;
 const review=applyTranslationReview(job,payload(job,{[id]:'11'}));const revised={...job,translationReview:review};validateTranslationReview(revised);
 const effective=reviewedTranslations(revised,job.results[0])[0];assert.equal(effective.tableTranslation.cells[4].method,'operator');assert.equal(effective.tableTranslation.cells[4].text,'11');assert.equal(effective.tableTranslation.coverage.operatorCells,1);assert.equal(effective.tableTranslation.geometrySha256,job.results[0].translations[0].tableTranslation.geometrySha256);
 assert.equal(JSON.stringify(job),before);assert.equal(review.overrides[0].tableCells.length,9);assert.ok(review.overrides[0].originalTableSha256);
 const second={...revised,translationReview:applyTranslationReview(revised,payload(revised,{[id]:'12'}))};validateTranslationReview(second);assert.equal(second.translationReview.history.length,2);assert.notEqual(second.translationReview.history[1].changes[0].previousTableSha256,second.translationReview.history[0].changes[0].previousTableSha256);
 const out=JSON.parse((await exportJob(second,'json')).buffer.toString());assert.deepEqual(out.results,job.results);assert.deepEqual(out.translationReview,second.translationReview);assert.equal(out.translationReview.overrides[0].tableCells[4].text,'12');
});

test('structured originals are source-validated without a review, including partial jobs',async()=>{
 const job=await ordinaryJob();for(const status of ['completed','running','failed']){
  const good={...job,status};validateTranslationReview(good);
  for(const change of [j=>j.results[0].translations[0].tableTranslation.cells.pop(),j=>j.results[0].translations[0].tableTranslation=null,j=>j.results[0].documentId='foreign',j=>j.results[0].translations[0].tableTranslation.geometrySha256='0'.repeat(64),j=>j.results[0].translations[0].text+='invented']){const bad=structuredClone(good);change(bad);assert.throws(()=>validateTranslationReview(bad));}
 }
});

test('wholetext edits, missing/duplicate cells, stale versions and cell history tampering fail closed',async()=>{
 const job=await ordinaryJob();assert.throws(()=>applyTranslationReview(job,{expectedVersion:0,operator:'x',overrides:[{resultId:'r1',language:'en',text:'Detached table text'}]}),/по ячейкам/);
 for(const mutate of [p=>p.overrides[0].cells.pop(),p=>p.overrides[0].cells[1].cellId=p.overrides[0].cells[0].cellId,p=>p.overrides[0].cells[0].cellId='unknown']){const p=payload(job);mutate(p);assert.throws(()=>applyTranslationReview(job,p));}
 const edited={...job,translationReview:applyTranslationReview(job,payload(job))};assert.throws(()=>applyTranslationReview(edited,payload(job)),e=>e.status===409);
 for(const mutate of [j=>j.translationReview.overrides[0].tableCells[0].text='Forged',j=>j.translationReview.history[0].changes[0].tableCells[0].sourceSha256='0'.repeat(64),j=>j.translationReview.history[0].changes[0].previousTableSha256='0'.repeat(64),j=>j.translationReview.overrides[0].text='Detached']){const bad=structuredClone(edited);mutate(bad);assert.throws(()=>validateTranslationReview(bad));}
});

test('business contract exports sequential source/EN/ZH tables, exact known blanks and no generated Docling markers',async()=>{
 const job=await ordinaryJob(),before=JSON.stringify(job),document=await xml(await exportJob(job,'docx','contract')),tables=all(document,'tbl');
 assert.equal(tables.length,3);assert.deepEqual(cellsOf(tables[0]),[['Товар','Количество','Цена'],['Клапан A','10','USD 125.00'],['Клапан B','','USD 125.00']]);assert.equal(cellsOf(tables[1])[1][0],'Valve A');assert.equal(cellsOf(tables[2])[1][0],'阀门 A');
 assert.equal(all(tables[0],'tblHeader').length,1);assert.ok(!text(document).includes('[Docling table'));assert.ok(!text(document).includes('column_header='));
 const markdown=(await exportJob(job,'md','contract')).buffer.toString();assert.ok(markdown.includes('Goods\tQuantity\tPrice'));assert.ok(!markdown.includes('[Cell '));assert.equal(JSON.stringify(job),before);
 const report=await xml(await exportJob(job,'docx','review'));assert.equal(all(report,'tbl').length,3);assert.equal(all(all(report,'tbl')[0],'tbl').length,0);
});

test('complete known merged grid emits exact horizontal and vertical spans without shifting cells',async()=>{
 const d=await tableDocument([cell('Общий заголовок\nHeader',0,1,0,3,{column_header:true}),cell('Shared',1,3,0,1),cell('A',1,2,1,2),cell('10',1,2,2,3),cell('B',2,3,1,2),cell('20',2,3,2,3)]),document=await xml(await exportSourceDocument(d)),table=all(document,'tbl')[0];
 assert.equal(all(document,'tbl').length,1);assert.deepEqual(cellsOf(table),[['Общий заголовокHeader'],['Shared','A','10'],['','B','20']]);assert.deepEqual(all(table,'gridSpan').map(e=>e.getAttributeNS(ns,'val')),['3']);assert.deepEqual(all(table,'vMerge').map(e=>e.getAttributeNS(ns,'val')),['restart','continue']);
});

test('unknown holes stay explicit cell list, not blank/zero or inferred neighbour continuation',async()=>{
 const d=await tableDocument([cell('Item',0,1,0,1),cell('10',0,1,2,3)],{rows:1,cols:3}),out=await exportSourceDocument(d),document=await xml(out);assert.equal(all(document,'tbl').length,0);assert.ok(text(document).includes('Строка 1, столбец 2: [содержимое не установлено]'));assert.ok(text(document).includes('Строка 1, столбец 3:10'));
 const txt=(await exportSourceDocument(d,'txt')).buffer.toString();assert.equal(txt,renderTableContent(readTableContent(d,d.clauses[0])).text);assert.ok(!txt.includes('column_header'));
});

test('literal business cell text resembling service labels is preserved, never regex stripped',async()=>{
 const literal='[Docling table 7]\n[Cell ID]\ncolumn_header=false',d=await tableDocument([cell(literal,0,1,0,1)],{rows:1,cols:1}),document=await xml(await exportSourceDocument(d));assert.equal(text(document),literal.replaceAll('\n',''));const txt=(await exportSourceDocument(d,'txt')).buffer.toString();assert.ok(txt.includes(literal));
});

test('changed native table with lost geometry blocks clean source/contract but keeps raw report',async()=>{
 const job=await ordinaryJob(),source=job.documents[0],row=job.results[0];const derived=deriveRevision({id:'edit',task:'edit',status:'completed',documents:[source],results:[{id:'e1',documentId:source.id,clauseId:source.clauses[0].id,source:source.clauses[0].text,proposedText:source.clauses[0].text.replace('125.00','126.00'),changes:[],missingFacts:[]}]},['e1']);
 await assert.rejects(()=>exportSourceDocument(derived,'txt'),e=>e.code==='TABLE_CONTENT_UNAVAILABLE');
 const historical={...job,documents:[derived],results:[{...row,documentId:derived.id,clauseId:derived.clauses[0].id,source:derived.clauses[0].text,translations:[{language:'en',text:'Historical whole table translation'}]}],request:{targetLanguages:['en']}};
 await assert.rejects(()=>exportJob(historical,'docx','contract'),e=>e.code==='TABLE_CONTENT_UNAVAILABLE');const report=await exportJob(historical,'md','review');assert.ok(report.buffer.toString().includes(historical.results[0].source));
});

test('historical wholetext translation cannot be silently attached to current source table geometry',async()=>{
 const job=await ordinaryJob();job.results[0].translations=job.results[0].translations.map(t=>({language:t.language,text:t.text}));await assert.rejects(()=>exportJob(job,'docx','contract'),/по ячейкам/);assert.ok((await exportJob(job,'md','review')).buffer.length);
});

test('all-empty structured table is valid canonical empty content and retained as an actual cell',async()=>{
 const document=await tableDocument([cell('',0,1,0,1)],{rows:1,cols:1}),job=tableJob(document,{en:{}});assert.equal(job.results[0].translations[0].text,'');validateTranslationReview(job);
 const reviewed={...job,translationReview:applyTranslationReview(job,payload(job))};validateTranslationReview(reviewed);
 const output=await xml(await exportJob(reviewed,'docx','contract'));assert.equal(all(output,'tbl').length,2);assert.deepEqual(cellsOf(all(output,'tbl')[1]),[['']]);
});


test('project roundtrip retains exact structured cells and operator history; source-map corruption rejects import',async()=>{
 const job=await ordinaryJob();job.translationReview=applyTranslationReview(job,payload(job));const workspace={documents:job.documents,jobs:[job],packets:[]};const project=createProject(workspace),loaded=parseProject(JSON.stringify(project));assert.deepEqual(loaded.workspace.jobs,[job]);
 for(const mutate of [p=>p.jobs[0].results[0].translations[0].tableTranslation.cells[0].sourceSha256='0'.repeat(64),p=>p.jobs[0].translationReview.overrides[0].tableCells[0].text='FORGED']){const bad=structuredClone(project);mutate(bad);assert.throws(()=>parseProject(JSON.stringify(bad)));}
});


test('saved legacy DOCX marker translations retain their own safe renderer without acquiring source geometry',async()=>{
 const z=new JSZip();z.file('word/document.xml',`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Цена 10</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`);
 const d=await parseFile(new File([await z.generateAsync({type:'uint8array'})],'legacy.docx')),c=d.clauses[0],job={id:'legacy',task:'translate',status:'completed',documents:[d],request:{targetLanguages:['en']},results:[{id:'r1',documentId:d.id,clauseId:c.id,source:c.text,translations:[{language:'en',text:c.text.replace('Цена','Price')}]}]};
 const doc=await xml(await exportJob(job,'docx','contract'));assert.equal(all(doc,'tbl').length,2);assert.equal(cellsOf(all(doc,'tbl')[1])[0][0],'Price 10');assert.equal(job.results[0].translations[0].tableTranslation,undefined);
});

test('explicit operator can fill a known empty cell or clear a known value without claiming model preservation',async()=>{
 const job=await ordinaryJob(),cells=job.results[0].translations[0].tableTranslation.cells,fill=cells[7].cellId,clear=cells[4].cellId;
 const revised={...job,translationReview:applyTranslationReview(job,payload(job,{[fill]:'5',[clear]:''}))};validateTranslationReview(revised);const effective=reviewedTranslations(revised,job.results[0])[0];assert.equal(effective.tableTranslation.cells[7].method,'operator');assert.equal(effective.tableTranslation.cells[7].text,'5');assert.equal(effective.tableTranslation.cells[4].method,'operator');assert.equal(effective.tableTranslation.cells[4].text,'');assert.equal(effective.tableTranslation.coverage.operatorCells,2);assert.equal(effective.tableTranslation.geometrySha256,cells&&job.results[0].translations[0].tableTranslation.geometrySha256);
 const document=await xml(await exportJob(revised,'docx','contract'));assert.deepEqual(cellsOf(all(document,'tbl')[1]),[['Goods','Quantity','Price'],['Valve A','','USD 125.00'],['Valve B','5','USD 125.00']]);
});
