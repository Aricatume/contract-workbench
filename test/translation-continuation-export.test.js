import test from 'node:test';
import assert from 'node:assert/strict';
import {openTranslationCheckpoint,translationRequestFingerprint} from '../core/translation-checkpoint.js';
import {protectTranslationText,restoreTranslationText} from '../core/translation-protection.js';
import {exportJob} from '../core/export.js';

function partialJob(){
 const clause={id:'c1',number:'1',kind:'paragraph',text:'1. ООО «Маяк» pays 10 USD to ____.'};
 const document={id:'d1',name:'Synthetic.txt',clauses:[clause]},request={task:'translate',documentIds:['d1'],targetLanguages:['en','zh'],glossary:[],settings:{provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'synthetic'}};
 const job={id:'j1',task:'translate',status:'running',documents:[document],request,results:[],warnings:[]};
 const checkpoint=openTranslationCheckpoint({job,documents:[document],request}),protection=protectTranslationText(clause.text,clause.kind,[],'en'),rawText=protection.text;
 const translation={language:'en',text:restoreTranslationText(rawText,protection)};
 const cp=checkpoint.record({document,clause,language:'en',resultId:'r1',translation,warnings:[],rawText,protection,requests:[translationRequestFingerprint([{role:'user',content:rawText}],{maxTokens:512})]});
 return {...job,status:'failed',error:'Synthetic second-language failure',translationCheckpoint:cp,results:[{id:'r1',documentId:'d1',clauseId:'c1',number:'1',source:clause.text,output:translation.text,translations:[translation],warnings:[],citations:[]}]};
}
test('partial translation report counts completed clauses separately from saved languages',async()=>{
 const job=partialJob(),report=(await exportJob(job,'md','review')).buffer.toString();
 assert.match(report,/Полностью переведено фрагментов: 0 из 1/);
 assert.match(report,/Получено языковых версий: 1 из 2/);
 assert.match(report,/НЕПОЛНЫЙ РЕЗУЛЬТАТ/);await assert.rejects(exportJob(job,'docx','contract'));
 const saved=JSON.parse((await exportJob(job,'json','review')).buffer.toString());assert.deepEqual(saved.translationCheckpoint,job.translationCheckpoint);
});
test('export repeats checkpoint binding checks instead of trusting a changed saved translation',async()=>{
 const job=partialJob();job.results[0].translations[0].text='Changed source name and blank';
 await assert.rejects(exportJob(job,'md','review'),{code:'TRANSLATION_CHECKPOINT_BINDING'});
 await assert.rejects(exportJob(job,'json','review'),{code:'TRANSLATION_CHECKPOINT_BINDING'});
});
