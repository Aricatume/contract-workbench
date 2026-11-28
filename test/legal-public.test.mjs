import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { buildLegalSnapshot } from '../scripts/build-legal-snapshot.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicRoot = path.join(root, 'public');
const NativeDate = Date;
let serial = 0;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function browser(t, { now = '2026-11-28T12:00:00Z', mutate } = {}) {
  const prior = { fetch: globalThis.fetch, document: globalThis.document, Date: globalThis.Date };
  globalThis.Date = class extends NativeDate { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return new NativeDate(now).valueOf(); } };
  globalThis.document = { baseURI: 'https://example.test/project/' };
  let calls = 0;
  globalThis.fetch = async url => {
    calls++;
    assert.equal(url.origin, 'https://example.test');
    assert.ok(url.pathname.startsWith('/project/'));
    const relative = decodeURIComponent(url.pathname.slice('/project/'.length));
    let bytes = await fs.readFile(path.join(publicRoot, relative));
    if (mutate) bytes = mutate(relative, bytes);
    return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } });
  };
  t.after(() => { globalThis.fetch = prior.fetch; globalThis.document = prior.document; globalThis.Date = prior.Date; });
  return { module: await import(`../src/legal.js?test=${++serial}`), calls: () => calls };
}

test('published MD-derived snapshot verifies every source and preserves unknown facts', async t => {
  const { module, calls } = await browser(t);
  const context = await module.loadLegalContext('compliance');
  assert.equal(context.ready, true); assert.equal(context.atomCount, 3); assert.equal(context.publication.verifiedFiles, 28); assert.equal(calls(), 29);
  const report = module.evaluateLegalRules({ legalContext: context, task: 'compliance', dealFacts: {} });
  assert.equal(report.results.length, 3); assert.ok(report.results.every(item => item.status === 'unknown'));
  assert.ok(report.questions.some(q => q.fact === 'buyerResidency')); assert.equal(report.overallCompliance, 'not_assessed');
  assert.ok(report.results.every(item => item.citations.every(c => c.quote && c.source.sha256)));
  assert.ok(report.exclusions.some(item => /срок/i.test(item)));
  context.atoms[0].text = 'caller mutation';
  const second = await module.loadLegalContext('compliance'); assert.notEqual(second.atoms[0].text, 'caller mutation'); assert.equal(calls(), 29);
});
test('declarative exact threshold and VO candidates retain original scope', async t => {
  const { module } = await browser(t);
  const common = { buyerResidency: 'RU', sellerResidency: 'nonRU', goodsDirection: 'import_to_ru', mixedContract: 'no' };
  const context = await module.loadLegalContext('compliance');
  const run = amount => module.evaluateLegalRules({ legalContext: context, task: 'compliance', dealFacts: { ...common, currency: 'RUB', amount } });
  assert.equal(run('2999999.99').results[0].status, 'not_applicable'); assert.equal(run('3000000').results[0].status, 'applicable');
  const codes = await module.loadLegalContext('codes'); assert.equal(codes.atomCount, 2);
  const report = module.evaluateLegalRules({ legalContext: codes, task: 'codes', dealFacts: { ...common, paymentType: 'deferred', goodsImported: 'yes' } });
  assert.equal(report.results.find(r => r.ruleId === 'ru-import-vo-11100').status, 'not_applicable'); assert.equal(report.results.find(r => r.ruleId === 'ru-import-vo-11200').status, 'applicable');
  assert.ok(report.exclusions.some(item => /ТН ВЭД/.test(item)));
});
test('review expiration cannot be bypassed by choosing a historical asOf', async t => {
  const { module, calls } = await browser(t, { now: '2026-12-05T12:00:00Z' });
  const context = await module.loadLegalContext('compliance', 'RU', '2026-11-28');
  assert.equal(context.ready, false); assert.deepEqual(context.atoms, []); assert.deepEqual(context.rules, []); assert.equal(calls(), 0); assert.match(context.warnings.join(' '), /истёк/);
});
test('unsupported jurisdiction, task, invalid and future dates fail closed', async t => {
  const { module, calls } = await browser(t);
  assert.equal((await module.loadLegalContext('compliance', 'CN')).ready, false); assert.equal((await module.loadLegalContext('translation')).ready, false); assert.equal(calls(), 0);
  assert.equal((await module.loadLegalContext('compliance', 'RU', '2026-02-30')).ready, false);
  assert.equal((await module.loadLegalContext('compliance', 'RU', '2026-12-05')).ready, false);
});
test('changed snapshot bytes are rejected before any legal source is admitted', async t => {
  const { module } = await browser(t, { mutate: (file, bytes) => file === 'legal-snapshot.json' ? Buffer.concat([bytes, Buffer.from(' ')]) : bytes });
  const context = await module.loadLegalContext('codes'); assert.equal(context.ready, false); assert.equal(context.atomCount, 0); assert.match(context.warnings.join(' '), /Хеш/);
});
test('edited Markdown fails actual byte verification even with unchanged JSON', async t => {
  const { module } = await browser(t, { mutate: (file, bytes) => file.endsWith('ru-181i-4.3-import-threshold.md') ? Buffer.from(bytes.toString().replace('3000000', '6000000').replace('3 млн', '6 млн').replace('Текст нормы', 'Текст иной')) : bytes });
  const context = await module.loadLegalContext('compliance'); assert.equal(context.ready, false); assert.deepEqual(context.coverage, []);
});
test('changed official PDF is rejected even though all metadata matches', async t => {
  const { module } = await browser(t, { mutate: (file, bytes) => { if (!file.endsWith('181i-original-2017.pdf')) return bytes; const changed = Buffer.from(bytes); changed[changed.length - 1] ^= 1; return changed; } });
  const context = await module.loadLegalContext('codes'); assert.equal(context.ready, false); assert.match(context.warnings.join(' '), /PDF изменены/);
});
test('build reproduces snapshot and enforces release allowlist, review fingerprint, PDF and privacy boundaries', async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'legal-public-'));
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  await fs.mkdir(path.join(temporary, 'public'), { recursive: true });
  await fs.cp(path.join(publicRoot, 'legal-vault'), path.join(temporary, 'public/legal-vault'), { recursive: true });
  await fs.copyFile(path.join(publicRoot, 'legal-export-proof.json'), path.join(temporary, 'public/legal-export-proof.json'));
  const result = await buildLegalSnapshot({ projectRoot: temporary }); assert.equal(result.files, 28); assert.equal(result.snapshotSha256, hash(await fs.readFile(path.join(publicRoot, 'legal-snapshot.json'))));
  const norm = path.join(temporary, 'public/legal-vault/10 Нормы/ru-181i-app1-11100.md'), original = await fs.readFile(norm);
  await fs.writeFile(norm, original.toString().replace('<!-- norm:start -->', '<!-- norm:start -->\nподмена'));
  await assert.rejects(buildLegalSnapshot({ projectRoot: temporary }), /new review/); await fs.writeFile(norm, original);
  const extra = path.join(temporary, 'public/legal-vault/client-contract.md'); await fs.writeFile(extra, 'private fixture'); await assert.rejects(buildLegalSnapshot({ projectRoot: temporary }), /allowlist/); await fs.unlink(extra);
  const journal = path.join(temporary, 'public/legal-vault/40 Источники/Проверка редакций.md'), journalOriginal = await fs.readFile(journal);
  await fs.appendFile(journal, '\n/' + ['Users', 'example', 'private'].join('/') + '\n'); await assert.rejects(buildLegalSnapshot({ projectRoot: temporary }), /Personal path/); await fs.writeFile(journal, journalOriginal);
  const pdf = path.join(temporary, 'public/legal-vault/40 Источники/PDF/181i-original-2017.pdf'), pdfOriginal = await fs.readFile(pdf); const modified = Buffer.from(pdfOriginal); modified[0] ^= 1; await fs.writeFile(pdf, modified); await assert.rejects(buildLegalSnapshot({ projectRoot: temporary }), /PDF hash/);
});
