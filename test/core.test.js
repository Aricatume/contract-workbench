import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';

let core, temporary;
before(async () => {
  temporary = await mkdtemp(resolve(tmpdir(), 'contract-pages-core-'));
  const root = resolve('.');
  const compiled = await build({ entryPoints: [resolve('src/core.js')], write: false, bundle: true, platform: 'browser', format: 'esm', target: ['es2022'], inject: [resolve('src/globals.js')], define: { 'process.env.NODE_ENV': '"production"' }, plugins: [{ name: 'same-browser-aliases', setup(b) {
    b.onResolve({ filter: /^node:crypto$/ }, () => ({ path: resolve(root, 'src/crypto.js') }));
    b.onResolve({ filter: /^\.\/llm\.js$/ }, args => args.importer.includes('/core/') ? { path: resolve(root, 'src/transport.js') } : null);
  } }] });
  const file = resolve(temporary, 'core.mjs'); await writeFile(file, compiled.outputFiles[0].contents);
  core = await import(pathToFileURL(file).href);
});
after(async () => { if (temporary) await rm(temporary, { recursive: true, force: true }); });

const makeSource = () => ({ id: 'original', name: 'Учебный договор.txt', clauses: [{ id: 'c1', number: '1', text: '1. Поставка в течение 30 дней.' }], warnings: [] });
const settings = { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'controlled-no-network' };
const translatedJob = () => {
  const document = makeSource();
  return { id: 'job-safe', task: 'translate', status: 'completed', createdAt: '2026-11-28T00:00:00.000Z', documents: [document], request: { task: 'translate', documentIds: [document.id], targetLanguages: ['en'], settings }, results: [{ id: 'r1', documentId: document.id, clauseId: 'c1', number: '1', source: document.clauses[0].text, output: '1. Delivery within 30 days.', translations: [{ language: 'en', text: '1. Delivery within 30 days.' }], warnings: [] }], warnings: [] };
};

test('browser bundle reuses guarded sequential engine and original result schema with controlled transport only', async () => {
  const document = makeSource(), updates = []; let calls = 0;
  const result = await core.runJob({ job: { id: 'browser-test' }, documents: [document], request: { task: 'translate', documentIds: [document.id], targetLanguages: ['en'], settings }, onProgress: value => updates.push(value), completeFn: async (_, messages) => {
    calls++; assert.ok(JSON.stringify(messages).includes(document.clauses[0].text)); return '1. Delivery within 30 days.';
  } });
  assert.equal(calls, 1); assert.equal(result.results[0].source, document.clauses[0].text); assert.equal(result.results[0].clauseId, 'c1');
  assert.equal(result.results[0].translations[0].language, 'en'); assert.equal(updates.filter(x => x.result).length, 1);
});

test('browser export returns actual DOCX Blob with originals/translations, rejects incomplete contract layout', async () => {
  const job = translatedJob(), exported = await core.exportJob(job, 'docx', 'contract');
  assert.ok(exported.blob instanceof Blob); assert.match(exported.filename, /^contract-text-job-safe\.docx$/);
  const archive = await JSZip.loadAsync(await exported.blob.arrayBuffer()), xml = await archive.file('word/document.xml').async('string');
  assert.ok(xml.includes('Поставка в течение 30 дней.')); assert.ok(xml.includes('Delivery within 30 days.'));
  const incomplete = translatedJob(); incomplete.results = [];
  await assert.rejects(core.exportJob(incomplete, 'docx', 'contract'), /не все|не найден|Нет|пункт|полнот/i);
});

test('translation review is immutable, survives JSON export, and operator text is used in contract DOCX', async () => {
  const job = translatedJob(); const original = structuredClone(job);
  const review = core.applyTranslationReview(job, { expectedVersion: 0, operator: 'Редактор приложения', overrides: [{ resultId: 'r1', language: 'en', text: '1. Delivery shall occur within 30 days.', reason: 'Редакторская формулировка' }] });
  assert.deepEqual(job, original); assert.equal(review.version, 1);
  const revised = { ...job, translationReview: review };
  assert.throws(() => core.applyTranslationReview(revised, { expectedVersion: 0, operator: 'x', overrides: [{ resultId: 'r1', language: 'en', text: 'changed' }] }), error => error.status === 409);
  const json = await core.exportJob({ ...revised, request: { ...revised.request, settings: { ...settings, apiKey: 'MUST-NOT-EXPORT' } } }, 'json');
  const saved = JSON.parse(await json.blob.text()); assert.equal(saved.translationReview.version, 1); assert.equal(saved.request.settings.apiKey, undefined);
  core.validateTranslationReview(saved);
  const output = await core.exportJob(saved, 'docx', 'contract'); const zip = await JSZip.loadAsync(await output.blob.arrayBuffer());
  assert.ok((await zip.file('word/document.xml').async('string')).includes('Delivery shall occur within 30 days.'));
});

test('deriveRevision keeps original when unchecked and creates an isolated document when selected', async () => {
  const document = makeSource(), job = { id: 'edit-job', task: 'edit', status: 'completed', documents: [document], results: [{ id: 'r1', documentId: document.id, clauseId: 'c1', source: document.clauses[0].text, proposedText: '1. Поставка в течение 45 дней.', changes: [{ before: '30', after: '45', reason: 'Указание пользователя' }], missingFacts: [] }] };
  const untouched = core.deriveRevision(job, []), selected = core.deriveRevision(job, ['r1']);
  assert.equal(untouched.clauses[0].text, document.clauses[0].text); assert.equal(selected.clauses[0].text, '1. Поставка в течение 45 дней.');
  assert.notEqual(selected.id, document.id); assert.equal(document.clauses[0].text, '1. Поставка в течение 30 дней.');
});

test('export identifies saved local/cloud connection without calling cloud inference local or exporting a key', async () => {
  for (const [provider, mode, label] of [['ollama', 'local', 'Локальное подключение к Ollama'], ['openrouter', 'cloud', 'Облачный OpenRouter'], ['openai', 'local', 'Локальный OpenAI-совместимый API']]) {
    const job = translatedJob(); job.request.settings = { provider, model: 'example-model', baseUrl: provider === 'openrouter' ? 'https://openrouter.ai/api/v1' : 'http://127.0.0.1:11434', apiKey: 'SECRET-NOT-IN-EXPORT' };
    const exported = await core.exportJob(job, 'json'), data = JSON.parse(await exported.blob.text());
    assert.deepEqual(data.processingProvenance, { mode, provider, basis: 'saved_request_settings' });
    assert.ok(!(await exported.blob.text()).includes('SECRET-NOT-IN-EXPORT'));
    const docx = await core.exportJob(job, 'docx'), zip = await JSZip.loadAsync(await docx.blob.arrayBuffer()), xml = await zip.file('word/document.xml').async('string');
    assert.ok(xml.includes(label)); assert.ok(xml.includes('Модель; проверяемые расчёты')); assert.ok(!xml.includes('Локальная модель;'));
  }
  for(const provider of ['openai','ollama']) {
    const remote = translatedJob(); remote.request.settings={provider,baseUrl:'https://example.com/v1',model:'unknown'};
    const exported=await core.exportJob(remote,'json'); assert.equal(JSON.parse(await exported.blob.text()).processingProvenance.mode,'not_established');
  }
  const legal = { ...translatedJob(), method: 'deterministic' };
  const json = await core.exportJob(legal, 'json');
  assert.deepEqual(JSON.parse(await json.blob.text()).processingProvenance, { mode: 'deterministic', provider: null, basis: 'job_method' });
});

test('TXT contract adapter preserves source symbols and operator translation while retaining completeness/history guards', async () => {
  const job = translatedJob();
  job.documents[0].clauses[0].text = '# Исходная строка *со знаками*\n1. Поставка в течение 30 дней.';
  job.results[0].source = job.documents[0].clauses[0].text;
  const original = structuredClone(job);
  const reviewed = { ...job, translationReview: core.applyTranslationReview(job, { expectedVersion: 0, operator: 'Редакция в приложении', overrides: [{ resultId: 'r1', language: 'en', text: '# Source symbols *retained*\n1. Delivery shall occur within 30 days.' }] }) };
  const exported = await core.exportJob(reviewed, 'txt', 'contract'), text = await exported.blob.text();
  assert.equal(exported.filename, 'contract-text-job-safe.txt'); assert.match(exported.blob.type, /^text\/plain/);
  assert.ok(text.startsWith('Рабочая редакция договора\n')); assert.ok(!text.startsWith('# Рабочая редакция договора'));
  assert.ok(text.includes(job.results[0].source)); assert.ok(text.includes('# Source symbols *retained*\n1. Delivery shall occur within 30 days.'));
  assert.ok(text.includes('Перевод включает редакторские исправления')); assert.deepEqual(job, original);
  const md = await core.exportJob(reviewed, 'md', 'contract');
  assert.equal(text, (await md.blob.text()).slice(2));
  for (const status of ['failed', 'cancelled', 'running']) await assert.rejects(core.exportJob({ ...reviewed, status }, 'txt', 'contract'));
  const tampered = structuredClone(reviewed); tampered.translationReview.overrides[0].sourceSha256 = '0'.repeat(64);
  await assert.rejects(core.exportJob(tampered, 'txt', 'contract'));
  await assert.rejects(core.exportJob({ ...reviewed, results: [] }, 'txt', 'contract'));
});

test('prose translation routes each language and clause explicitly while retaining the same full source context',async()=>{
 const {runJob}=core;
 const document={id:'source-routing',name:'Synthetic.txt',clauses:['The principal appoints a representative.','The representative acts for the principal.'].map((text,i)=>({id:'c'+i,number:String(i+1),kind:'paragraph',text}))};
 const calls=[];
 await runJob({job:{id:'context-routing'},documents:[document],request:{task:'translate',targetLanguages:['en','zh'],settings:{provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:'controlled:test'}},completeFn:async(_settings,messages)=>{
  const target=JSON.parse(messages.at(-1).content.split('\nTranslate only currentClause.')[0]);
  const context=JSON.parse(messages[1].content.split('\n').slice(1).join('\n')).readOnlyDocumentContext;
  calls.push({messages,target,context});return target.currentClause;
 }});
 assert.equal(calls.length,4);
 assert.deepEqual(calls.map(c=>c.target.targetLanguage),['English','Simplified Chinese','English','Simplified Chinese']);
 assert.deepEqual(calls.map(c=>c.target.currentClause),document.clauses.flatMap(c=>[c.text,c.text]));
 for(const call of calls){assert.equal(call.context.scope,'full_supplied_text');assert.deepEqual(call.context.units.map(u=>u.text),document.clauses.map(c=>c.text));assert.equal(call.messages[0].content,calls[0].messages[0].content);}
 assert.deepEqual(calls[0].context.currentUnitIds,calls[1].context.currentUnitIds);
 assert.notDeepEqual(calls[0].context.currentUnitIds,calls[2].context.currentUnitIds);
 // A stable full-source prefix is available to a server cache; no runtime speed
 // guarantee is inferred. Current target IDs are still exact and present.
 const a=JSON.stringify(calls[0].context),b=JSON.stringify(calls[2].context),unitsEnd=a.indexOf(',"currentUnitIds"');
 assert.ok(unitsEnd>0);assert.equal(a.slice(0,unitsEnd),b.slice(0,unitsEnd));
});
