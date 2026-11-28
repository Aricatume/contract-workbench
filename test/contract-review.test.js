import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
let REVIEW_INPUT_BYTES, preflightContractReview, validateContractReview, renderContractReview, runContractReview, temporary;
before(async () => {
  temporary=await mkdtemp(resolve(tmpdir(),'contract-review-browser-'));const root=resolve('.');
  const result=await build({entryPoints:[resolve('src/review-core.js')],write:false,bundle:true,platform:'browser',format:'esm',target:['es2022'],inject:[resolve('src/globals.js')],define:{'process.env.NODE_ENV':'\"production\"'},plugins:[{name:'browser-aliases',setup(b){
    b.onResolve({filter:/^node:crypto$/},()=>({path:resolve(root,'src/crypto.js')}));
    b.onResolve({filter:/^\.\/llm\.js$/},args=>args.importer.includes('/core/')?{path:resolve(root,'src/transport.js')}:null);
  }}]});
  const filename=resolve(temporary,'review.mjs');await writeFile(filename,result.outputFiles[0].contents);
  ({REVIEW_INPUT_BYTES,preflightContractReview,validateContractReview,renderContractReview,runContractReview}=await import(pathToFileURL(filename).href));
});
after(async()=>{if(temporary)await rm(temporary,{recursive:true,force:true});});

const makeDocument = () => ({ id: 'synthetic-review', name: 'Учебный договор', clauses: [
  { id: 'real-clause-payment', number: '2', text: '2. Покупатель перечисляет Продавцу 30% цены после подписания договора обеими сторонами.' },
  { id: 'real-clause-consent', number: '4', text: '4. Частичная поставка допускается только с предварительного письменного согласия Покупателя.' },
  { id: 'real-clause-without-consent', number: '6', text: '6. Частичная поставка допускается без согласия Покупателя.' }
] });
const request = { partyRole: 'buyer', instructions: '', settings: { provider: 'ollama', model: 'controlled-only', baseUrl: 'http://127.0.0.1:1' } };
const fact = () => ({ kind: 'fact', title: 'Порядок аванса', statement: 'В тексте предусмотрен аванс после подписания.', factNature: 'contract_text', evidence: [{ id: 'E1', clause: 'C1', quote: 'Покупатель перечисляет Продавцу 30% цены после подписания договора обеими сторонами.' }] });
const question = () => ({ kind: 'question', title: 'Фактическая оплата', statement: 'Перечислен ли аванс фактически?', questionScope: 'external_facts', evidence: [] });
const risk = () => ({ kind: 'conditional_risk', title: 'Средства до исполнения', statement: 'Аванс создаёт условную финансовую экспозицию до получения исполнения.', evidence: fact().evidence, risk: { assumedScenario: 'Аванс фактически перечислен, а исполнение задерживается.', possibleConsequence: 'Возможно временное отвлечение средств.', mechanism: 'Перечисление предшествует получению исполнения в указанном сценарии.', consequenceStatus: 'possible_not_established', unknowns: ['Фактическая оплата и возможность возврата средств не установлены.'] } });
const side = (id, modality) => ({ evidenceIds: [id], actor: 'Продавец', action: 'частичная поставка', object: 'партия товара', modality, conditions: ['Нет предварительного письменного согласия Покупателя.'], time: 'При частичной поставке.', exceptions: [] });
const conflict = () => ({ kind: 'internal_conflict', title: 'Согласие на частичную поставку', statement: 'Предполагается несовместимость двух условий.', evidence: [
  { id: 'E1', clause: 'C2', quote: 'Частичная поставка допускается только с предварительного письменного согласия Покупателя.' },
  { id: 'E2', clause: 'C3', quote: 'Частичная поставка допускается без согласия Покупателя.' }
], conflict: { commonScenario: 'Продавец отгружает часть партии без предварительного письменного согласия Покупателя.', scopeMatch: 'same', sideA: side('E1', 'forbidden'), sideB: side('E2', 'permitted'), incompatibility: 'permission_prohibition', whyIncompatible: 'В этом сценарии одно условие запрещает действие, другое его разрешает.', priorityOrExceptionCheck: 'Приоритет или исключение не указаны в переданном тексте.', unknowns: ['Иные документы не переданы.'] } });
const payload = (...findings) => ({ findings, outputComplete: true });
const run = (completeFn, extra = {}) => runContractReview({ job: { id: 'review-test' }, document: makeDocument(), request, completeFn, ...extra });

test('whole review makes one bounded JSON call, resolves aliases and preserves source/evidence without normalization', async () => {
  const document = makeDocument(), original = structuredClone(document), updates = [];
  let calls = 0;
  const result = await run(async (settings, messages, options) => {
    calls++; assert.deepEqual(settings, request.settings);
    const input = JSON.parse(messages[1].content);
    assert.deepEqual(input.clauses, document.clauses.map((c, i) => [`C${i + 1}`, c.text]));
    assert.ok(!messages[1].content.includes('real-clause-payment'));
    assert.equal(options.responseFormat, 'json'); assert.equal(options.maxTokens, 6000); assert.equal(options.thinking, false);
    return JSON.stringify(payload(fact(), risk(), conflict(), question()));
  }, { document, onProgress: update => updates.push(update) });
  assert.equal(calls, 1); assert.deepEqual(document, original);
  assert.equal(result.result.review.interpretationStatus, 'model_draft');
  assert.equal(result.result.review.overallCompliance, 'not_assessed');
  assert.equal(result.coverage.semanticCompletenessEstablished, false);
  assert.deepEqual(result.coverage.inputClauseIds, document.clauses.map(c => c.id));
  assert.deepEqual(result.coverage.unreferencedClauseIds, []);
  const e = result.result.review.findings[0].evidence[0], c = document.clauses[0];
  assert.equal(e.clauseId, c.id); assert.equal(e.documentId, document.id);
  assert.equal(c.text.slice(e.start, e.end), e.quote); assert.equal(e.offsetUnit, 'utf16');
  assert.equal(e.sourceSha256, createHash('sha256').update(c.text).digest('hex'));
  assert.equal(e.validationStatus, 'exact_unique_source_quote');
  assert.equal(updates.filter(x => x.result).length, 1); assert.equal(result.diagnostics.modelCalls, 1);
  assert.match(result.result.output, /Общий сценарий/); assert.match(result.result.output, /не установлены/);
  assert.equal(result.result.changes, undefined); assert.equal(result.result.proposedText, undefined);
});

test('52 synthetic clauses fit as compact aliases and the final clause is included without reading a user profile', async () => {
  const document = { id: 'synthetic-long', clauses: Array.from({ length: 52 }, (_, i) => ({ id: `original-uuid-long-${i}`, number: String(i + 1), text: `${i + 1}. ${'Условие '.repeat(25)}` })) };
  const expectedLast = document.clauses.at(-1).text;
  const result = await run(async (_, messages) => {
    const data = JSON.parse(messages[1].content); assert.equal(data.clauses.length, 52); assert.deepEqual(data.clauses[51], ['C52', expectedLast]);
    return JSON.stringify(payload({ ...fact(), evidence: [{ id: 'E1', clause: 'C52', quote: expectedLast }] }));
  }, { document });
  assert.equal(result.coverage.inputClauseIds.length, 52); assert.equal(result.coverage.unreferencedClauseIds.length, 51);
  assert.equal(result.result.review.findings[0].evidence[0].clauseId, document.clauses[51].id);
});

test('exact UTF-8 request limit includes schema, source and user instructions; overflow fails before model call', async () => {
  const document = { id: 'budget', clauses: [{ id: 'one', number: '1', text: 'x' }] };
  const base = preflightContractReview({ document, request }).inputBytes;
  document.clauses[0].text = 'x'.repeat(1 + REVIEW_INPUT_BYTES - base);
  const exact = preflightContractReview({ document, request });
  assert.equal(exact.inputBytes, REVIEW_INPUT_BYTES); assert.equal(Buffer.byteLength(JSON.stringify(exact.messages)), REVIEW_INPUT_BYTES);
  let calls = 0;
  document.clauses[0].text += 'я';
  await assert.rejects(run(async () => { calls++; return '{}'; }, { document }), error => error.code === 'REVIEW_CONTEXT_OVERFLOW' && error.contractReviewDiagnostics.modelCalls === 0);
  document.clauses[0].text = document.clauses[0].text.slice(0, -1);
  await assert.rejects(run(async () => { calls++; return '{}'; }, { document, request: { ...request, instructions: 'я' } }), /Текст не обрезался/);
  assert.equal(calls, 0);
});

test('thinking is an explicit boolean opt-in forwarded to the single completion call', async () => {
  let calls = 0;
  await run(async (_, __, options) => { calls++; assert.equal(options.thinking, true); return JSON.stringify(payload()); }, { options: { thinking: true } });
  for (const thinking of ['true', 1, null]) await assert.rejects(run(async () => { calls++; }, { options: { thinking } }), /thinking/);
  assert.equal(calls, 1);
});

test('invented, normalized, ambiguous and cross-document quotations are rejected', () => {
  const original = makeDocument();
  for (const mutate of [
    f => { f.evidence[0].quote = 'Покупатель перечисляет Продавцу 100% цены.'; },
    f => { f.evidence[0].quote = f.evidence[0].quote.replace('30%', '30 %'); },
    f => { f.evidence[0].clause = 'C99'; },
    f => { f.evidence[0].clause = 'real-clause-payment'; },
    f => { f.evidence[0].documentId = 'different-contract'; },
    f => { f.evidence.push({ ...f.evidence[0], id: 'E2' }); }
  ]) { const f = fact(); mutate(f); assert.throws(() => validateContractReview(original, payload(f))); }
  const ambiguous = makeDocument(); ambiguous.clauses[0].text += ` ${fact().evidence[0].quote}`;
  assert.throws(() => validateContractReview(ambiguous, payload(fact())), /уникальной/);
});

test('conflict requires a common scenario, known co-applicability and distinct grounded sides', () => {
  for (const mutate of [
    f => { f.conflict.commonScenario = ' '; },
    f => { f.conflict.scopeMatch = 'unknown'; },
    f => { f.conflict.sideB.evidenceIds = ['E1']; },
    f => { f.conflict.sideB.evidenceIds = ['E8']; },
    f => { f.conflict.sideB.modality = 'required'; },
    f => { delete f.conflict.priorityOrExceptionCheck; }
  ]) { const f = conflict(); mutate(f); assert.throws(() => validateContractReview(makeDocument(), payload(f))); }
  const q = { ...question(), questionScope: 'unresolved_reference', statement: 'Уточните область действия отсутствующей спецификации.' };
  assert.equal(validateContractReview(makeDocument(), payload(q)).findings[0].kind, 'question');
});

test('declared facts cannot use actual-performance status and risk cannot declare established loss', () => {
  const f = fact(); f.factNature = 'actual_payment';
  assert.throws(() => validateContractReview(makeDocument(), payload(f)), /фактическое исполнение/);
  const r = risk(); r.risk.consequenceStatus = 'established_irrecoverable_loss';
  assert.throws(() => validateContractReview(makeDocument(), payload(r)), /установленную потерю/);
  const p = payload(fact()); p.changes = [{ before: '30%', after: '100%' }];
  assert.throws(() => validateContractReview(makeDocument(), p), /структура/);
});

test('schema and exact evidence do not certify the interpretation or claim semantic coverage', () => {
  const f = conflict(); f.conflict.whyIncompatible = 'Это утверждение модели всё ещё требует независимой смысловой проверки.';
  const result = validateContractReview(makeDocument(), payload(f));
  assert.equal(result.findings[0].interpretationStatus, 'model_draft'); assert.equal(result.findings[0].quoteValidationStatus, 'exact_unique_source_quotes');
  assert.equal(result.coverage.semanticCompletenessEstablished, false);
  const empty = validateContractReview(makeDocument(), payload());
  assert.equal(empty.coverage.unreferencedClauseIds.length, 3); assert.match(renderContractReview(empty), /не означает отсутствия рисков/);
});

test('captured source is independent of caller mutation during inference', async () => {
  const document = makeDocument(), before = document.clauses[0].text;
  const result = await run(async () => { document.clauses[0].text = 'Иной текст'; document.id = 'different-document'; return JSON.stringify(payload(fact())); }, { document });
  assert.equal(result.result.review.source.id, 'synthetic-review'); assert.equal(result.result.review.source.clauses[0].text, before);
});

test('invalid source identities fail before any model call', async () => {
  const document = makeDocument(); document.clauses[1].id = document.clauses[0].id;
  let calls = 0;
  await assert.rejects(run(async () => { calls++; }, { document }), /Повторный ID/);
  assert.equal(calls, 0);
});

test('invalid JSON and transport errors remain technical errors with no hidden repair', async () => {
  let calls = 0;
  await assert.rejects(run(async () => { calls++; return '```json\n{}\n```'; }), error => error.code === 'REVIEW_JSON' && error.contractReviewDiagnostics.stage === 'validation');
  assert.equal(calls, 1);
  const timeout = new Error('Сервер не ответил за 300 секунд.');
  await assert.rejects(run(async () => { calls++; throw timeout; }), error => error === timeout && error.contractReviewDiagnostics.stage === 'model');
  assert.equal(calls, 2);
});

test('cancellation before and after completion prevents another call or published complete result', async () => {
  const first = new AbortController(); first.abort(); let calls = 0;
  await assert.rejects(run(async () => { calls++; }, { signal: first.signal }), error => error.code === 'REVIEW_CANCELLED');
  assert.equal(calls, 0);
  const second = new AbortController(), updates = [];
  await assert.rejects(run(async () => { calls++; second.abort(); return JSON.stringify(payload(fact())); }, { signal: second.signal, onProgress: x => updates.push(x) }), error => error.code === 'REVIEW_CANCELLED');
  assert.equal(calls, 1); assert.equal(updates.filter(x => x.result).length, 0);
});

test('explicit incomplete output preserves validated partial findings and throws instead of successful completion', async () => {
  const updates = [];
  await assert.rejects(run(async () => JSON.stringify({ ...payload(fact()), outputComplete: false }), { onProgress: x => updates.push(x) }), error => {
    assert.equal(error.code, 'REVIEW_INCOMPLETE_OUTPUT');
    assert.equal(error.partialReview.result.review.findings.length, 1);
    assert.equal(error.partialReview.coverage.modelOutputComplete, false);
    assert.equal(error.contractReviewDiagnostics.stage, 'incomplete_output'); return true;
  });
  const partial = updates.find(x => x.result); assert.equal(partial.done, 0); assert.match(partial.result.output, /Разбор не завершён/);
});
