import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

let api, temporary;
before(async () => {
  temporary = await mkdtemp(resolve(tmpdir(), 'contract-recognition-consumers-'));
  const root = resolve('.');
  const compiled = await build({
    stdin: {resolveDir: root, contents: `
      export {protectTranslationText,restoreTranslationText} from './core/translation-protection.js';
      export {quantitativeWarnings} from './core/engine.js';
      export {validateDealFactSuggestions} from './core/facts.js';
      export {validateComparison} from './core/compare.js';
      export {translateTable,validateTableTranslation} from './core/table-translation.js';
      export {readTableContent,renderTableContent} from './core/table-content.js';
    `},
    write: false, bundle: true, platform: 'browser', format: 'esm', target: ['es2022'],
    inject: [resolve('src/globals.js')], define: {'process.env.NODE_ENV': '"production"'},
    plugins: [{name: 'browser-runtime-aliases', setup(b) {
      b.onResolve({filter: /^node:crypto$/}, () => ({path: resolve(root, 'src/crypto.js')}));
      b.onResolve({filter: /^\.\/llm\.js$/}, args => args.importer.includes('/core/') ? {path: resolve(root, 'src/transport.js')} : null);
    }}]
  });
  const file = resolve(temporary, 'recognition.mjs');
  await writeFile(file, compiled.outputFiles[0].contents);
  api = await import(pathToFileURL(file).href);
});
after(async () => {if (temporary) await rm(temporary, {recursive: true, force: true});});

const settings = {provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'controlled-no-network'};
const documentFor = text => ({id: 'source', name: 'Synthetic contract', clauses: [{id: 'p1', number: '1', text}], text});
const currencyWarning = warnings => warnings.some(text => text.includes('Валютные обозначения'));
const price = (document, amountText, currency, quote = document.text) => api.validateComparison(document, {price: {amountText, currency, quote}, conditions: []});
function tableFor(texts) {
  const cells = texts.map((text, i) => ({row: 1, column: i+1, columnSpan: 1, rowSpan: 1, verticalMerge: null, text, sourceText: text}));
  const text = ['[Таблица 1]', '[Строка 1]', ...cells.flatMap(c => ['[Столбец '+c.column+']', c.text || '[Пустая ячейка]']), '[/Строка]', '[/Таблица 1]'].join('\n');
  return {id: 'source-table', name: 'Synthetic table.docx', text, clauses: [{id: 't1', number: '1', kind: 'table', text, table: {index: 1, rows: [{index: 1, cells}]}}]};
}
const tableArgs = document => ({document, clause: document.clauses[0], language: 'ru', request: {settings}});
const copyTable = async (_settings, messages) => JSON.stringify({translations: Object.fromEntries(JSON.parse(messages[1].content).targets.map(target => [target.id, target.text]))});

test('AUD/CAD/NZD share literal protection, warnings, fact recognition and exact price binding', () => {
  for (const code of ['AUD', 'CAD', 'NZD']) {
    const text = `Contract price 125.00 ${code}.`, document = documentFor(text);
    const protectedText = api.protectTranslationText(text);
    assert.deepEqual(protectedText.protectedValues.filter(x => x.kind === 'CURRENCY').map(x => x.value), [code]);
    assert.equal(api.restoreTranslationText(protectedText.text, protectedText), text);
    assert.ok(currencyWarning(api.quantitativeWarnings(text, 'Contract price 125.00 USD.')));
    const facts = api.validateDealFactSuggestions(document, {suggestions: [
      {field: 'amount', value: `125.00 ${code}`, quote: text},
      {field: 'currency', value: code, quote: text}
    ]});
    assert.deepEqual(facts.suggestions.map(s => s.value), ['125.00', code]);
    const compared = price(document, `125.00 ${code}`, code);
    assert.equal(compared.price.cents, '12500');
    assert.equal(compared.price.originalAmountText, `125.00 ${code}`);
    assert.equal(compared.sourceContexts[0].text, text);
  }
});

test('embedded identifiers, longer prefixes and Unicode neighbours are not currency mentions', () => {
  const embedded = ['AUDIT', 'CADENCE', 'NZD1', 'XAUD', 'CADx', '_NZD', 'AUD_', '前AUD', 'CAD后', 'ЖNZD'];
  for (const token of embedded) {
    const source = `Contract price 125.00 ${token}.`, document = documentFor(source);
    assert.equal(api.protectTranslationText(source).protectedValues.filter(x => x.kind === 'CURRENCY').length, 0, token);
    assert.equal(currencyWarning(api.quantitativeWarnings(source, source.replace(token, 'UNKNOWN'))), false, token);
    const code = ['AUD','CAD','NZD'].find(value => token.includes(value));
    assert.throws(() => api.validateDealFactSuggestions(document, {suggestions: [{field: 'currency', value: code, quote: source}]}), /кода валюты/);
    assert.throws(() => price(document, '125.00', code), /Валюта/);
  }
});

test('case-sensitive protection and uppercase facts remain distinct from case-insensitive warnings', () => {
  const source = 'Quoted codes: aud CAD nzd.';
  assert.deepEqual(api.protectTranslationText(source).protectedValues.filter(x => x.kind === 'CURRENCY').map(x => x.value), ['CAD']);
  assert.equal(currencyWarning(api.quantitativeWarnings(source, 'Quoted codes: AUD cad NZD.')), false);
  assert.ok(currencyWarning(api.quantitativeWarnings('125 aud', '125 cad')));
  const document = documentFor('Price 125.00 aud.');
  assert.throws(() => api.validateDealFactSuggestions(document, {suggestions: [{field: 'currency', value: 'aud', quote: document.text}]}), /кода валюты/);
  assert.throws(() => price(document, '125.00', 'aud'), /Валюта/);
});

test('facts cannot create a currency boundary by clipping the source quote or borrowing another occurrence', () => {
  for (const [source, quote, value] of [
    ['SKU XAUD.', 'AUD', 'AUD'],
    ['SKU CADENCE.', 'CAD', 'CAD'],
    ['SKU 前NZD后.', 'NZD', 'NZD'],
    ['SKU XAUD; contract price 125.00 AUD.', 'XAUD', 'AUD']
  ]) {
    assert.throws(() => api.validateDealFactSuggestions(documentFor(source), {suggestions: [{field: 'currency', value, quote}]}), /кода валюты/);
  }
  for (const code of ['AUD','CAD','NZD']) {
    const accepted = api.validateDealFactSuggestions(documentFor(`Price (125.00 ${code}).`), {suggestions: [{field: 'currency', value: code, quote: code}]});
    assert.equal(accepted.suggestions[0].value, code);
    assert.equal(accepted.suggestions[0].quote, code);
  }
});

test('expanded currency-only table cells preserve exact text with zero inference', async () => {
  const document = tableFor(['125.00 AUD', '10\u00a0000,00 CAD', '20\u202f000 NZD', '']);
  const original = structuredClone(document); let calls = 0;
  const result = await api.translateTable({...tableArgs(document), completeFn: async () => {calls++; throw Error('currency-only cells must be preserved');}});
  assert.equal(calls, 0);
  assert.equal(result.tableTranslation.coverage.preservedCells, 4);
  assert.deepEqual(result.tableTranslation.cells.map(c => c.text), document.clauses[0].table.rows[0].cells.map(c => c.text));
  assert.deepEqual(document, original);
  assert.equal(api.validateTableTranslation(document, document.clauses[0], result), result);
});

test('table generation and replay still reject currency changes, repeated currency loss and numeric edits', async () => {
  const document = tableFor(['Goods 125.00 AUD; payable in AUD', 'Goods 25.00 CAD', 'Goods 10.00 NZD']);
  let calls = 0;
  const result = await api.translateTable({...tableArgs(document), completeFn: async (...args) => {calls++; return copyTable(...args);}});
  assert.equal(calls, 1);
  const snapshot = api.readTableContent(document, document.clauses[0]);
  for (const [from, to, code] of [['AUD','CAD','TABLE_TRANSLATION_CURRENCY'], ['payable in AUD','payable','TABLE_TRANSLATION_CURRENCY'], ['125.00','999.00','TABLE_TRANSLATION_NUMBERS']]) {
    const bad = structuredClone(result);
    bad.tableTranslation.cells[0].text = bad.tableTranslation.cells[0].text.replace(from, to);
    bad.text = api.renderTableContent(snapshot, Object.fromEntries(bad.tableTranslation.cells.map(c => [c.cellId, c.text]))).text;
    assert.throws(() => api.validateTableTranslation(document, document.clauses[0], bad), error => error.code === code);
  }
  await assert.rejects(api.translateTable({...tableArgs(document), completeFn: async (_s, messages) => {
    const targets = JSON.parse(messages[1].content).targets;
    return JSON.stringify({translations: Object.fromEntries(targets.map(t => [t.id, t.text.replace(/(__CW_CURRENCY_[A-Z0-9_]+__)/, '$1X')]))});
  }}), error => error.code === 'TABLE_TRANSLATION_CURRENCY');
});

test('case-insensitive table replay catches lower-case currency substitution without automatic recasing', async () => {
  const document = tableFor(['Goods 125 aud']);
  const result = await api.translateTable({...tableArgs(document), completeFn: copyTable});
  assert.equal(result.tableTranslation.cells[0].text, 'Goods 125 aud');
  const bad = structuredClone(result); bad.tableTranslation.cells[0].text = 'Goods 125 cad';
  bad.text = api.renderTableContent(api.readTableContent(document, document.clauses[0]), Object.fromEntries(bad.tableTranslation.cells.map(c => [c.cellId,c.text]))).text;
  assert.throws(() => api.validateTableTranslation(document, document.clauses[0], bad), error => error.code === 'TABLE_TRANSLATION_CURRENCY');
});

test('shared currencies do not weaken source amount, adjacency, or clipped-number checks', () => {
  const wrongCurrency = documentFor('Contract price 10 000 CAD; bank fee 50 AUD.');
  assert.throws(() => price(wrongCurrency, '10 000', 'AUD'), /Валюта/);
  for (const text of ['Price 12_500 AUD.', 'Price 12\u2009500 CAD.', 'Price 12\u200b500 NZD.']) {
    const document = documentFor(text), code = text.match(/[A-Z]{3}/)[0];
    assert.throws(() => price(document, '500', code), /Число|суммы/);
  }
  const document = documentFor('Contract price 10 000 NZD.');
  assert.throws(() => api.validateDealFactSuggestions(document, {suggestions: [{field: 'amount', value: '10', quote: '10'}]}), /полной числовой/);
  assert.equal(price(document, '10 000', 'NZD').price.cents, '1000000');
});

test('Markdown name forms preserve legal-name bytes and leave role prefixes translatable', () => {
  const source = 'The Buyer North Harbor Ltd. pays 125 AUD to ООО «Море».\nSupplier South Point Inc. invoices 25 CAD.\nCustomer East Bay LLC sends 10 NZD.';
  const protectedText = api.protectTranslationText(source);
  assert.deepEqual(protectedText.protectedValues.filter(v => v.kind === 'NAME').map(v => v.value).sort(), ['North Harbor Ltd.','ООО «Море»','South Point Inc.','East Bay LLC'].sort());
  assert.match(protectedText.text, /The Buyer __CW_NAME_/);
  assert.match(protectedText.text, /Supplier __CW_NAME_/);
  assert.match(protectedText.text, /Customer __CW_NAME_/);
  assert.equal(api.restoreTranslationText(protectedText.text, protectedText), source);
  const token = protectedText.protectedValues.find(v => v.kind === 'NAME').token;
  assert.throws(() => api.restoreTranslationText(protectedText.text.replace(token, ''), protectedText), /потеряла|продублировала/);
  assert.throws(() => api.restoreTranslationText(protectedText.text+' '+token, protectedText), /потеряла|продублировала/);
  assert.throws(() => api.restoreTranslationText(protectedText.text+' __CW_NAME_FOREIGN_001__', protectedText), /изменила|придумала/);
});

test('value-only currency spellings do not block translation of ordinary English words', async () => {
  // Scanning all 163 codes case-insensitively treated all/try/top/pen as currencies.
  // This changed the factual preservation check into a false rejection of normal prose.
  const sentence = 'All suppliers may try the top pen.';
  const translated = 'Все поставщики могут попробовать лучшую ручку.';
  assert.deepEqual(api.quantitativeWarnings(sentence, translated), []);
  assert.equal(api.protectTranslationText(sentence.toUpperCase()).protectedValues.filter(v => v.kind === 'CURRENCY').length, 0);
  const document = tableFor([sentence, '125.00 USD', '25.00 AUD']); let calls = 0;
  const result = await api.translateTable({...tableArgs(document), completeFn: async (_settings, messages) => {
    calls++;
    const targets = JSON.parse(messages[1].content).targets;
    assert.equal(targets.length, 1);
    assert.equal(targets[0].text, sentence);
    return JSON.stringify({translations: {[targets[0].id]: translated}});
  }});
  assert.equal(calls, 1);
  assert.deepEqual(result.tableTranslation.cells.map(c => c.text), [translated, '125.00 USD', '25.00 AUD']);
  assert.equal(result.tableTranslation.coverage.preservedCells, 2);
  assert.equal(api.validateTableTranslation(document, document.clauses[0], result), result);
  assert.ok(currencyWarning(api.quantitativeWarnings('Price 125.00 USD.', 'Цена 125.00 AUD.')));
});

test('explicit value-only currency facts and prices still use the full registry without inferring prose currency', () => {
  for (const code of ['ALL','TRY','TOP','PEN','ZAR']) {
    const source = `Contract price 125.00 ${code}.`, document = documentFor(source);
    const checked = api.validateDealFactSuggestions(document, {suggestions: [{field: 'currency', value: code, quote: source}]});
    assert.equal(checked.suggestions[0].value, code);
    assert.equal(price(document, '125.00', code).price.currency, code);
    assert.equal(price(document, `125.00 ${code}`, code).price.cents, '12500');
    assert.throws(() => api.validateDealFactSuggestions(documentFor(`Identifier X${code}.`), {suggestions: [{field: 'currency', value: code, quote: code}]}), /кода валюты/);
  }
});
