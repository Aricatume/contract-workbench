import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { parseFile, segmentText, extractPdfPageText } from '../src/documents.js';

const p = text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const main = body => `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
async function docx(body, parts = {}) {
  const zip = new JSZip();
  zip.file('word/document.xml', main(body), { createFolders: false });
  for (const [name, value] of Object.entries(parts)) zip.file(name, value, { createFolders: false });
  return new File([await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })], 'договор.docx');
}

test('UTF-8 text/Markdown preserve source order, joined continuations and numbering without spaces', async () => {
  const text = '1.Предмет\n1.1.Товар — клапаны.\n5.1.Отгрузить всю партию.\nДатой отгрузки считается дата накладной.\n28.11.2026 — дата подписания.\n10.50 USD — цена.';
  const d = await parseFile(new File([text], 'исходник.md'));
  assert.ok(d.id); assert.equal(d.type, 'md'); assert.deepEqual(d.clauses.map(c => c.number), ['1', '1.1', '5.1']);
  assert.ok(d.clauses.at(-1).text.includes('Датой отгрузки')); assert.ok(d.clauses.at(-1).text.includes('28.11.2026'));
  assert.equal(d.clauses.map(c => c.text).join('').replace(/\s/g, ''), text.replace(/\s/g, ''));
});

test('mixed DOCX paragraph/table order retains compact whole table and seller/buyer row-column boundaries', async () => {
  const table = '<w:tbl><w:tr><w:tc>' + p('Поставщик') + '</w:tc><w:tc>' + p('Покупатель') + '</w:tc></w:tr><w:tr><w:tc>' + p('Harbor Ltd') + p('Счёт продавца 123') + '</w:tc><w:tc>' + p('ООО «Импорт»') + p('Счёт покупателя 456') + '</w:tc></w:tr></w:tbl>';
  const d = await parseFile(await docx(p('1.Предмет договора') + table + p('2.Подписи сторон')));
  assert.deepEqual(d.clauses.map(c => c.kind), ['paragraph', 'table', 'paragraph']);
  const t = d.clauses[1]; assert.equal(t.table.rows.length, 2); assert.equal(t.table.rows[1].cells[0].column, 1); assert.equal(t.table.rows[1].cells[1].column, 2);
  assert.equal(t.table.rows[1].cells[0].text, 'Harbor Ltd\nСчёт продавца 123');
  assert.equal(t.table.rows[1].cells[1].text, 'ООО «Импорт»\nСчёт покупателя 456');
  assert.match(t.text, /\[Строка 2\]\n\[Столбец 1\]\nHarbor Ltd/);
  assert.ok(d.text.indexOf('1.Предмет') < d.text.indexOf('[Таблица 1]')); assert.ok(d.text.indexOf('[/Таблица 1]') < d.text.indexOf('2.Подписи'));
});

test('merged and empty DOCX cells keep their explicit boundaries', async () => {
  const body = '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>' + p('Общий заголовок') + '</w:tc></w:tr><w:tr><w:tc>' + p('Левая ячейка') + '</w:tc><w:tc>' + p('') + '</w:tc></w:tr></w:tbl>';
  const d = await parseFile(await docx(body));
  assert.equal(d.clauses[0].table.rows[0].cells[0].columnSpan, 2); assert.match(d.text, /\[Столбец 1–2\]/); assert.match(d.text, /\[Столбец 2\]\n\[Пустая ячейка\]/);
});

test('DOCX headers, footers, footnotes and page breaks remain visible with separate warnings', async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const file = await docx(p('1. Основной текст') + '<w:p><w:r><w:br w:type="page"/><w:t>Продолжение</w:t></w:r></w:p>', {
    'word/header1.xml': `<w:hdr ${ns}>${p('Шапка договора')}</w:hdr>`,
    'word/footer1.xml': `<w:ftr ${ns}>${p('Старое наименование в колонтитуле')}</w:ftr>`,
    'word/footnotes.xml': `<w:footnotes ${ns}><w:footnote w:id="1">${p('Важная сноска')}</w:footnote></w:footnotes>`
  });
  const d = await parseFile(file);
  for (const text of ['Шапка договора', 'Старое наименование в колонтитуле', 'Важная сноска', '[Разрыв страницы]']) assert.ok(d.text.includes(text));
  assert.ok(d.clauses.some(c => c.sourcePart === 'word/footer1.xml')); assert.ok(d.warnings.some(w => w.includes('сохранены отдельно')));
});

test('DOCX tracked deletions, insertions and image placeholders are not silently dropped', async () => {
  const file = await docx('<w:p><w:del><w:r><w:delText>старое условие</w:delText></w:r></w:del><w:ins><w:r><w:t>новое условие</w:t></w:r></w:ins><w:r><w:drawing/></w:r></w:p>');
  const d = await parseFile(file);
  assert.match(d.text, /Удалённый текст: старое условие/); assert.match(d.text, /Вставленный текст: новое условие/); assert.match(d.text, /\[Изображение\]/); assert.ok(d.warnings.some(w => w.includes('история исправлений')));
});

test('unsafe/unreadable XML and oversized whole tables fail instead of losing content', async () => {
  await assert.rejects(parseFile(await docx('<w:altChunk/>')), /altChunk/);
  await assert.rejects(parseFile(await docx(p('x'.repeat(19000)).replace('<w:p>', '<w:tbl><w:tr><w:tc><w:p>').replace('</w:p>', '</w:p></w:tc></w:tr></w:tbl>'))), /Таблица слишком велика/);
  const zip = new JSZip(); zip.file('word/document.xml', '<!DOCTYPE document [<!ENTITY secret SYSTEM "https://example.invalid/file">]><document>&secret;</document>', { createFolders: false });
  await assert.rejects(parseFile(new File([await zip.generateAsync({ type: 'uint8array' })], 'unsafe.docx')), /XML-сущности/);
  await assert.rejects(parseFile(new File(['not zip'], 'fake.docx')), /DOCX/);
});

test('ZIP expansion bounds are checked from the directory before decompression', async () => {
  const file = await docx(p('1. Текст'));
  const bytes = new Uint8Array(await file.arrayBuffer()), view = new DataView(bytes.buffer);
  let central = -1;
  for (let i = 0; i + 46 <= bytes.length; i++) if (view.getUint32(i, true) === 0x02014b50) { central = i; break; }
  assert.ok(central >= 0); view.setUint32(central + 24, 50 * 1024 * 1024, true);
  await assert.rejects(parseFile(new File([bytes], 'bomb.docx')), /слишком велик после распаковки/);
});

test('unsupported DOC, oversized files and cancelled import fail before file content is read', async () => {
  let reads = 0; const file = { name: 'old.doc', size: 8, arrayBuffer() { reads++; throw new Error('must not read'); } };
  await assert.rejects(parseFile(file), /Сохраните его как DOCX/);
  await assert.rejects(parseFile({ ...file, name: 'big.txt', size: 13 * 1024 * 1024 }), /12 МБ/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(parseFile({ ...file, name: 'small.txt' }, { signal: controller.signal }), error => error.name === 'AbortError');
  assert.equal(reads, 0);
});

test('bad UTF-8, null characters and empty text are explicit errors; long text is conserved', async () => {
  await assert.rejects(parseFile(new File([new Uint8Array([0xff, 0xfe, 0x00])], 'bad.txt')), /UTF-8/);
  await assert.rejects(parseFile(new File(['a\0b'], 'null.txt')), /нулевые/);
  await assert.rejects(parseFile(new File([' \n'], 'empty.txt')), /не найден текст/);
  const source = '1. ' + 'Условие; '.repeat(1800); const parts = segmentText(source);
  assert.ok(parts.length > 1); assert.equal(parts.map(x => x.text).join('').replace(/\s/g, ''), source.replace(/\s/g, ''));
});

test('PDF text-layer extraction keeps line boundaries and reports no text for image-only items', () => {
  const text = extractPdfPageText([{ str: '1. Поставка', transform: [1, 0, 0, 1, 0, 100] }, { str: 'товара', transform: [1, 0, 0, 1, 80, 100], hasEOL: true }, { str: '2. Оплата', transform: [1, 0, 0, 1, 0, 80] }]);
  assert.match(text, /1\. Поставка товара/); assert.match(text, /\n2\. Оплата/);
  assert.equal(extractPdfPageText([{ type: 'image' }]), '');
});

test('physical source blocks survive semantic preview merging and preserve every text newline', async () => {
  const text = 'Поставка\n\nDelivery\n供货\n\nУсловия оплаты\nPayment terms';
  const d = await parseFile(new File([text], 'multilingual.txt'));
  assert.equal(d.sourceBlocks.map(block => block.text).join(''), text);
  assert.equal(new Set(d.sourceBlocks.map(block => block.id)).size, d.sourceBlocks.length);
  const doc = await parseFile(await docx(p('Поставка') + p('Delivery') + p('供货')));
  assert.equal(doc.clauses.length, 1);
  assert.deepEqual(doc.sourceBlocks.map(block => block.text), ['Поставка', 'Delivery', '供货']);
});

test('a nested table span or merge cannot change the outer cell coordinates', async () => {
  const nested = '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr>' + p('Внутри') + '</w:tc></w:tr></w:tbl>';
  const outer = '<w:tbl><w:tr><w:tc>' + p('Слева') + nested + '</w:tc><w:tc>' + p('Справа') + '</w:tc></w:tr></w:tbl>';
  const d = await parseFile(await docx(outer));
  const cells = d.sourceBlocks[0].table.rows[0].cells;
  assert.equal(cells[0].columnSpan, 1);
  assert.equal(cells[0].verticalMerge, null);
  assert.equal(cells[1].column, 2);
  assert.ok(cells[0].text.includes('Внутри'));
});


test('Markdown-backed leading currency codes keep amount continuations, with legacy local forms and units unchanged',()=>{
  for(const prefix of ['USD','usd','EUR','RUB','RUR','CNY','GBP','JPY','CHF','VND','руб','рублей','рубля','коп','кг','мг','шт','млн','тыс']){
    const source='1. Цена партии\n10 '+prefix+' — величина из исходника.\n2. Срок поставки';
    const clauses=segmentText(source);assert.deepEqual(clauses.map(row=>row.number),['1','2'],prefix);assert.ok(clauses[0].text.includes('10 '+prefix),prefix);assert.equal(clauses.map(row=>row.text).join('').replace(/\s/g,''),source.replace(/\s/g,''));
  }
});

test('currency detection does not swallow numbered clauses containing larger Unicode words or later currency mentions',()=>{
  for(const following of ['USDT token rules','USD_ledger fields','USD2 identifier','USDставка условия','USD汇率规则','Payment in USD','Оплата в RUB']){
    const source='1. Предмет\n2. '+following,clauses=segmentText(source);assert.deepEqual(clauses.map(row=>row.number),['1','2'],following);assert.equal(clauses[1].text,'2. '+following);
  }
});
