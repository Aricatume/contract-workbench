import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTerminologyCorpus} from '../core/terminology-corpus.js';
import {createTerminologyRequest,validateRequestTerminology,terminologyContextFor} from '../core/terminology-request.js';
import {storedRequest,validateWorkspace} from '../core/workspace-validation.js';
import {build} from 'esbuild';
import {resolve} from 'node:path';
const compiled=await build({entryPoints:[resolve('core/engine.js')],bundle:true,write:false,format:'esm',platform:'browser',external:['node:crypto'],plugins:[{name:'transport',setup(b){b.onResolve({filter:/^\.\/llm\.js$/},()=>({path:resolve('src/transport.js')}));}}]});
const {runJob}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
import {exportJob} from '../core/export.js';
import {createProject,parseProject} from '../src/project.js';

const markdown=(id,source,target,status='ready')=>`---\nkind: terminology-term\nid: ${id}\nversion: 1\nstatus: ${status}\n---\n# Synthetic term\n\n## Термин\n| Поле | Значение |\n| --- | --- |\n| Исходный язык | en |\n| Исходный текст | ${source} |\n| Область | Synthetic test fixture |\n| Значение | Explicit chosen sense |\n| Исключения | Other meanings excluded |\n| Пример | Example only |\n\n## Переводы\n| Язык | Перевод |\n| --- | --- |\n| ru | ${target} |\n`;
const choice=card=>({id:card.id,version:card.version,cardSha256:card.source.sha256,domain:card.content.domain,meaning:card.content.meaning});
function fixture(){const corpus=buildTerminologyCorpus({version:'synthetic-test',files:[{path:'valve.md',markdown:markdown('valve','valve','клапан')},{path:'private-unused.md',markdown:markdown('unselected','PRIVATE_UNSELECTED','не выбрано')}]});const card=corpus.cards.find(c=>c.id==='valve');const draft={corpus,selections:[choice(card)],sourceLanguage:'en'};return {draft,request:{task:'translate',documentIds:['d'],targetLanguages:['ru'],...createTerminologyRequest(draft,['ru']),settings:{provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'controlled-test'}}};}
const doc={id:'d',name:'Synthetic.txt',text:'The valve costs 10 USD.',clauses:[{id:'c',number:'1',kind:'paragraph',text:'The valve costs 10 USD.'}]};

test('selected raw Markdown is stored with job; unselected library never enters request or prompt',()=>{
  const {request}=fixture();assert.equal(request.terminology.corpus.cards.length,1);assert.equal(JSON.stringify(request).includes('PRIVATE_UNSELECTED'),false);
  assert.deepEqual(request.glossary,[{source:'valve',translations:{ru:'клапан'}}]);
  const ctx=terminologyContextFor(request,'ru');assert.equal(ctx.terms[0].meaning,'Explicit chosen sense');assert.equal(JSON.stringify(ctx).includes('sha256'),false);
  assert.deepEqual(storedRequest(request).terminology,request.terminology);
  assert.deepEqual(createTerminologyRequest(undefined,['ru'],[]),{glossary:[]});
});

test('stale source, forged derived glossary and conflicting manual row fail before model or export',async()=>{
  const {draft,request}=fixture();assert.throws(()=>createTerminologyRequest(draft,['ru'],[{source:'valve',translations:{ru:'вентиль'}}]),/Повторный/);
  for(const mutate of [r=>r.glossary[0].translations.ru='другое',r=>r.terminology.selections[0].meaning='invented',r=>r.terminology.corpus.cards[0].source.markdown+='changed',r=>r.terminology.corpus.cards[0].status='draft',r=>r.task='risks']){
    const broken=structuredClone(request);mutate(broken);assert.throws(()=>validateRequestTerminology(broken));let calls=0;
    await assert.rejects(runJob({job:{id:'bad'},documents:[doc],request:broken,completeFn:async()=>{calls++;return 'x';}}));assert.equal(calls,0);
    await assert.rejects(exportJob({id:'bad',task:'translate',request:broken,documents:[doc],results:[]},'json'));
  }
});

test('controlled paragraph route applies exact term, retains source snapshot in project and clean export',async()=>{
  const {request}=fixture();let wire;
  const result=await runJob({job:{id:'job'},documents:[doc],request,completeFn:async(_settings,messages)=>{wire={...JSON.parse(messages.find(m=>m.content.startsWith('READ-ONLY CONTEXT.')).content.split('\n').slice(1).join('\n')),...JSON.parse(messages.at(-1).content.split('\nTranslate only currentClause.')[0])};return wire.currentClause;}});
  assert.equal(wire.readOnlyTerminology.terms[0].source,'valve');assert.equal(wire.readOnlyDocumentContext.scope,'full_supplied_text');
  assert.equal(result.results[0].translations[0].text,'The клапан costs 10 USD.');
  const job={id:'job',task:'translate',status:'completed',request,documents:[doc],results:result.results,warnings:result.warnings};
  const workspace={documents:[doc],jobs:[job],packets:[]};validateWorkspace({schemaVersion:2,revision:0,...workspace});
  const restored=parseProject(JSON.stringify(createProject(workspace))).workspace.jobs[0];assert.deepEqual(restored.request.terminology,request.terminology);
  const text=(await exportJob(restored,'md','contract')).buffer.toString();assert.ok(text.includes('The клапан costs 10 USD.'));assert.equal(text.includes('Explicit chosen sense'),false);assert.equal(text.includes('PRIVATE_UNSELECTED'),false);
  const modified=structuredClone(restored);modified.request.glossary[0].translations.ru='tampered';assert.throws(()=>createProject({...workspace,jobs:[modified]}));
});

test('JSON property order does not invalidate an unchanged selected glossary',()=>{
  const {request}=fixture();request.glossary=request.glossary.map(r=>({translations:r.translations,source:r.source}));assert.ok(validateRequestTerminology(request));
});
