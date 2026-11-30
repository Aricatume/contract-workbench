import test from 'node:test';
import assert from 'node:assert/strict';
import {readTableContent,renderTableContent} from '../core/table-content.js';
import {inspectArchivedTableTranslation,validateTableTranslation,translateTable} from '../core/table-translation.js';
import {applyTranslationReview,reviewedTranslations,validateTranslationReview,translationArchiveDiagnostics} from '../core/translation-review.js';
import {createProject,parseProject} from '../src/project.js';
import {exportJob} from '../core/export.js';

// Synthetic saved /1 output: these two values passed the published 64c1a79
// guards, which did not protect a full-form quoted name or underscore blanks.
function archivedJob(){
 const sources=['Общество с ограниченной ответственностью «Маяк»','Buyer name ____','Amount 10 USD','SKU-101'];
 const values=['Limited Liability Company Mayak','Buyer name Synthetic Company','Amount 10 USD','SKU-101'];
 const rows=sources.map((text,i)=>({index:i+1,cells:[{row:i+1,column:1,rowSpan:1,columnSpan:1,verticalMerge:null,text,sourceText:text}]}));
 const text=['[Таблица 1]',...rows.flatMap(row=>['[Строка '+row.index+']','[Столбец 1]',row.cells[0].text,'[/Строка]']),'[/Таблица 1]'].join('\n');
 const clause={id:'table-1',number:'1',kind:'table',text,table:{index:1,rows}},document={id:'source-1',name:'Synthetic archived table.docx',text,clauses:[clause]},snapshot=readTableContent(document,clause);
 const cells=snapshot.cells.map((cell,i)=>({cellId:cell.id,sourceSha256:cell.sourceSha256,text:values[i],method:'model'}));
 const translation={language:'en',text:renderTableContent(snapshot,Object.fromEntries(cells.map(c=>[c.cellId,c.text]))).text,tableTranslation:{protocol:'table-translation/1',sourceTableSha256:snapshot.sourceTableSha256,geometrySha256:snapshot.geometrySha256,cells,coverage:{sourceCells:4,translatedCells:4,preservedCells:0,complete:true},diagnostics:{plannedCalls:1,completedCalls:1}}};
 return {id:'archived-job',task:'translate',status:'completed',documents:[document],request:{task:'translate',documentIds:[document.id],targetLanguages:['en']},results:[{id:'result-1',documentId:document.id,clauseId:clause.id,number:'1',source:clause.text,translations:[translation]}]};
}
const parts=job=>({document:job.documents[0],clause:job.documents[0].clauses[0],translation:job.results[0].translations[0]});
const fix=(job,changes)=>({expectedVersion:job.translationReview?.version||0,operator:'Synthetic editor',overrides:[{resultId:'result-1',language:'en',cells:reviewedTranslations(job,job.results[0])[0].tableTranslation.cells.map((c,i)=>({cellId:c.cellId,text:changes[i]??c.text})),reason:'Explicit historical repair'}]});
function rerender(job){const {document,clause,translation}=parts(job);translation.text=renderTableContent(readTableContent(document,clause),Object.fromEntries(translation.tableTranslation.cells.map(c=>[c.cellId,c.text]))).text;}

test('saved /1 opens with computed cell diagnostics while strict current validation still rejects',async()=>{
 const job=archivedJob(),before=JSON.stringify(job),{document,clause,translation}=parts(job);
 assert.throws(()=>validateTableTranslation(document,clause,translation),{code:'TABLE_TRANSLATION_PROTECTED'});
 assert.throws(()=>validateTableTranslation(document,clause,translation,{allowOperator:true,archivalDiagnostics:[]}),{code:'TABLE_TRANSLATION_PROTECTED'});
 const admitted=inspectArchivedTableTranslation(document,clause,translation);assert.deepEqual(admitted.diagnostics.map(d=>d.rule),['name','blank']);assert.equal(admitted.translation,translation);
 validateTranslationReview(job);assert.equal(translationArchiveDiagnostics(job).length,2);
 const workspace=parseProject(JSON.stringify(createProject({documents:job.documents,jobs:[job],packets:[]}))).workspace;
 assert.deepEqual(workspace.jobs[0],job);assert.equal(JSON.stringify(job),before);
 const report=JSON.parse((await exportJob(job,'json','review')).buffer.toString());assert.deepEqual(report.results,job.results);assert.ok(report.exportWarnings.some(w=>w.includes('требует проверки ячеек')));
 assert.match((await exportJob(job,'md','review')).buffer.toString(),/требует проверки ячеек/);
 await assert.rejects(exportJob(job,'docx','contract'),{code:'TABLE_TRANSLATION_PROTECTED'});
});

test('partial cell repair persists but only complete explicit repair permits clean export',async()=>{
 const job=archivedJob(),before=JSON.stringify(job);
 const partial={...job,translationReview:applyTranslationReview(job,fix(job,{0:'Limited Liability Company «Маяк»'}))};
 validateTranslationReview(partial);const first=reviewedTranslations(partial,partial.results[0])[0];
 assert.deepEqual(first.tableReviewDiagnostics.map(d=>d.rule),['blank']);assert.equal(first.tableTranslation.cells[0].method,'operator');assert.equal(first.tableTranslation.cells[1].method,'model');
 assert.deepEqual(parseProject(JSON.stringify(createProject({documents:partial.documents,jobs:[partial],packets:[]}))).workspace.jobs[0],partial);
 await assert.rejects(exportJob(partial,'docx','contract'),{code:'TABLE_TRANSLATION_PROTECTED'});
 const repaired={...partial,translationReview:applyTranslationReview(partial,fix(partial,{1:'Buyer name ____'}))};
 validateTranslationReview(repaired);const second=reviewedTranslations(repaired,repaired.results[0])[0];assert.deepEqual(second.tableReviewDiagnostics,[]);assert.equal(second.tableTranslation.coverage.operatorCells,2);
 const document=await exportJob(repaired,'docx','contract');assert.ok(document.buffer.length>1000);
 const out=(await exportJob(repaired,'md','contract')).buffer.toString();assert.match(out,/Limited Liability Company «Маяк»/);assert.match(out,/Buyer name ____/);
 assert.equal(repaired.translationReview.history.length,2);assert.deepEqual(repaired.results,job.results);assert.equal(JSON.stringify(job),before);
 const reverted={...repaired,translationReview:applyTranslationReview(repaired,fix(repaired,{1:'Buyer name Synthetic Company'}))};
 assert.deepEqual(translationArchiveDiagnostics(reverted).map(d=>d.rule),['blank']);await assert.rejects(exportJob(reverted,'md','contract'),{code:'TABLE_TRANSLATION_PROTECTED'});
});

test('archival admission never bypasses source, geometry, value, map, coverage or text integrity',()=>{
 const mutations=[
  j=>{j.results[0].translations[0].tableTranslation.geometrySha256='0'.repeat(64);},
  j=>{j.results[0].translations[0].tableTranslation.cells[0].sourceSha256='0'.repeat(64);},
  j=>{j.results[0].translations[0].tableTranslation.cells[0].cellId='foreign';},
  j=>{j.results[0].translations[0].tableTranslation.cells[1].cellId=j.results[0].translations[0].tableTranslation.cells[0].cellId;},
  j=>{j.results[0].translations[0].tableTranslation.cells[0].text+=' 123';rerender(j);},
  j=>{j.results[0].translations[0].tableTranslation.cells[2].text='Amount 10 EUR';rerender(j);},
  j=>{j.results[0].translations[0].tableTranslation.cells[3].text='SKU-101X';rerender(j);},
  j=>{j.results[0].translations[0].tableTranslation.cells[0].text+=' __CW_NAME_FFFFFFFFFF_001__';rerender(j);},
  j=>{j.results[0].translations[0].tableTranslation.cells[1].method='preserved';},
  j=>{j.results[0].translations[0].tableTranslation.cells[1].method='operator';},
  j=>{j.results[0].translations[0].tableTranslation.diagnostics.completedCalls=0;},
  j=>{j.results[0].translations[0].tableTranslation.coverage.translatedCells=3;},
  j=>{j.results[0].translations[0].text+=' detached';},
  j=>{j.results[0].source+=' forged';}
 ];
 for(const mutate of mutations){const job=archivedJob();mutate(job);assert.throws(()=>validateTranslationReview(job));assert.throws(()=>createProject({documents:job.documents,jobs:[job],packets:[]}));}
 const forgedFlag=archivedJob();forgedFlag.results[0].translations[0].tableReviewDiagnostics=[];assert.equal(translationArchiveDiagnostics(forgedFlag).length,2);
 const repaired=archivedJob();repaired.translationReview=applyTranslationReview(repaired,fix(repaired,{0:'Limited Liability Company «Маяк»'}));repaired.translationReview.history[0].changes[0].previousTableSha256='0'.repeat(64);assert.throws(()=>validateTranslationReview(repaired));
});

test('new generation and glossary-bound /2 retain strict NAME/BLANK checks',async()=>{
 const job=archivedJob(),{document,clause}=parts(job);
 await assert.rejects(translateTable({document,clause,language:'en',request:{},completeFn:async(_s,m)=>JSON.stringify({translations:Object.fromEntries(JSON.parse(m[1].content).targets.map(t=>[t.id,t.text.replace(/__CW_NAME_[A-F0-9]+_\d+__/g,'Mayak')]))})}),/потеряла|продублировала/);
 const request={glossary:[{source:'Buyer',translations:{en:'Purchaser'}}]};
 const generated=await translateTable({document,clause,language:'en',request,completeFn:async(_s,m)=>JSON.stringify({translations:Object.fromEntries(JSON.parse(m[1].content).targets.map(t=>[t.id,t.text]))})});
 assert.equal(generated.tableTranslation.protocol,'table-translation/2');generated.tableTranslation.cells[0].text='Mayak';generated.text=renderTableContent(readTableContent(document,clause),Object.fromEntries(generated.tableTranslation.cells.map(c=>[c.cellId,c.text]))).text;
 assert.throws(()=>inspectArchivedTableTranslation(document,clause,generated,{request}),{code:'TABLE_TRANSLATION_PROTECTED'});
});
