import JSZip from 'jszip';
import {currencyPattern} from '../core/recognition-lexicon.js';
import { DOMParser } from '@xmldom/xmldom';

const MAX_TEXT = 180_000;
const PART_SIZE = 4500;
const MAX_TABLE_BYTES = 18_000;
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_XML_BYTES = 8 * 1024 * 1024;
const utf8Bytes = text => new TextEncoder().encode(text).length;
const basename = name => name.replace(/\\/g, '/').split('/').at(-1) || 'Договор.txt';
function abortIfNeeded(signal) { if (signal?.aborted) throw new DOMException('Импорт отменён.', 'AbortError'); }

function cleanText(text) {
  if (typeof text !== 'string') throw new Error('Ожидался текст документа.');
  if (text.includes('\0')) throw new Error('Текст содержит нулевые символы. Сохраните корректную текстовую копию.');
  const cleaned = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!cleaned) throw new Error('В документе не найден текст.');
  if (cleaned.length > MAX_TEXT) throw new Error('Документ превышает 180 000 символов. Разделите его на части.');
  return cleaned;
}

// Physical input elements are kept separately from the legacy clause preview.
// A newline/Word paragraph is evidence about layout, not a semantic boundary.
export function sourceBlocksFromText(text, metadata = {}) {
  return cleanText(text).split(/(\n+)/).filter(Boolean).map((part, index) => ({
    ...metadata, id: `source-block-${index + 1}`, kind: /^\n+$/.test(part) ? 'spacing' : 'paragraph', text: part
  }));
}

function identifySourceBlocks(blocks) {
  return blocks.map((block, index) => ({ ...block, id: `source-block-${index + 1}` }));
}

function splitLong(text) {
  const parts = [];
  let remaining = text;
  while (remaining.length > PART_SIZE) {
    const prefix = remaining.slice(0, PART_SIZE + 1);
    let cut = Math.max(prefix.lastIndexOf('\n'), prefix.lastIndexOf('. '), prefix.lastIndexOf('; '));
    if (cut < PART_SIZE / 2) cut = prefix.lastIndexOf(' ');
    if (cut < PART_SIZE / 2) cut = PART_SIZE;
    else if (prefix[cut] === '.' || prefix[cut] === ';') cut += 1;
    parts.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) parts.push(remaining);
  return parts;
}

/** Every non-whitespace character is retained, in source order. */
export function segmentText(text) {
  const cleaned = cleanText(text);
  const blocks = [];
  let lines = [];
  const flush = () => { if (lines.length) blocks.push(lines.join('\n').trim()); lines = []; };
  for (const line of cleaned.split('\n')) {
    if (!line.trim()) { flush(); continue; }
    if (clauseNumber(line)) flush();
    lines.push(line);
  }
  flush();
  const clauses = [];
  for (const block of blocks) {
    const number = clauseNumber(block) || `§${clauses.length + 1}`;
    const parts = splitLong(block);
    for (const [index, part] of parts.entries()) {
      clauses.push({ id: `clause-${clauses.length + 1}`, number: parts.length > 1 ? `${number} (${index + 1}/${parts.length})` : number, text: part });
    }
  }
  if (clauses.length > 600) throw new Error('В документе больше 600 фрагментов. Разделите документ на части.');
  return clauses;
}

function clauseNumber(text) {
  const line = text.trimStart();
  if (/^(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}[./-]\d{1,2}[./-]\d{1,2})(?:[.\sг]|$)/u.test(line)) return null;
  const match = line.match(/^(\d{1,3}(?:\.\d{1,3})*)([.)])[ \t]*(?=[\p{L}«"'([{])/u)
    || line.match(/^(\d{1,3}(?:\.\d{1,3})*)[ \t]+(?=[\p{L}«"'])/u)
    || line.match(/^([A-ZА-Я])\.[ \t]+(?=\S)/u);
  if (!match) return null;
  const following = line.slice(match[0].length);
  if (currencyPattern({caseInsensitive:true,scope:'value'}).exec(following)?.index === 0) return null;
  // Local currency spellings and unit words remain a separate legacy heuristic.
  if (/^(?:руб(?:лей|ля)?|коп|кг|мг|шт|млн|тыс)(?:\b|[.\s])/iu.test(following)) return null;
  // A bare decimal amount has no closing clause delimiter: do not infer a numbered clause from it.
  if (!match[2] && /^\d+\.\d{2,}$/.test(match[1])) return null;
  return match[1];
}


function markupDocument(source, html = false) {
  if (/<!ENTITY/i.test(source) || (!html && /<!DOCTYPE/i.test(source))) throw new Error('Документ содержит недопустимые XML-сущности.');
  const errors = [];
  const document = new DOMParser({ errorHandler: { warning() {}, error(message) { errors.push(message); }, fatalError(message) { errors.push(message); } } }).parseFromString(source, html ? 'text/html' : 'application/xml');
  if (errors.length || !document.documentElement) throw new Error('Не удалось прочитать структуру документа.');
  return document;
}

const local = node => node.localName || node.nodeName?.split(':').pop();
const elements = node => Array.from(node.childNodes || []).filter(child => child.nodeType === 1);
const attr = (node, name) => node.getAttribute(`w:${name}`) || node.getAttribute(name);
const property = (node, container, name) => elements(elements(node).find(child => local(child) === container) || {}).find(child => local(child) === name);
function descendants(node, name) { return Array.from(node.getElementsByTagName('*')).filter(child => local(child) === name); }
function integer(value, fallback = 1) { const parsed = Number(value); return Number.isInteger(parsed) && parsed > 0 && parsed <= 1000 ? parsed : fallback; }

function structureReader({ html = false, warnings }) {
  let tableIndex = 0;
  const warned = new Set();
  const warn = message => { if (!warned.has(message)) { warned.add(message); warnings.push(message); } };
  function inline(node, depth = 0) {
    if (depth > 80) throw new Error('Слишком глубокая структура документа.');
    if (node.nodeType === 3) return html ? node.nodeValue : '';
    if (node.nodeType !== 1) return '';
    const name = local(node);
    if (html) {
      if (name === 'br') return '\n';
      if (name === 'img') { warn('Изображения не распознаются: сохранены текстовые обозначения; сверяйте изображения и подписи с оригиналом.'); return '[Изображение]'; }
      if (['script', 'style'].includes(name)) return '';
    } else {
      if (name === 't' || name === 'delText') return node.textContent;
      if (name === 'tab') return '\t';
      if (name === 'br' || name === 'lastRenderedPageBreak') {
        if (name === 'lastRenderedPageBreak' || attr(node, 'type') === 'page') { warn('В DOCX сохранены явные разрывы страниц. Полная пагинация Word не восстанавливается.'); return '\n[Разрыв страницы]\n'; }
        return '\n';
      }
      if (name === 'footnoteReference' || name === 'endnoteReference') return `[${name === 'footnoteReference' ? 'Сноска' : 'Концевая сноска'} ${attr(node, 'id')}]`;
      if (name === 'commentReference') return `[Комментарий ${attr(node, 'id')}]`;
      if (name === 'sym') { warn('Специальные символы шрифтов сохранены как пометки; сверяйте их изображение в оригинале.'); return `[Символ ${attr(node, 'font')}:${attr(node, 'char')}]`; }
      if (name === 'object') { warn('Встроенные объекты не распознаются; они помечены отдельно и требуют сверки с оригиналом.'); return '[Встроенный объект]' + Array.from(node.childNodes || []).map(child => inline(child, depth + 1)).join(''); }
      if (name === 'instrText') { warn('Поля Word не пересчитываются; сохранён их отображаемый текст, если он есть в файле.'); return ''; }
      if (['drawing', 'pict'].includes(name)) {
        warn('Изображения не распознаются: текстовые надписи сохранены, изображения и подписи требуют сверки с оригиналом.');
        const nested = Array.from(node.childNodes || []).map(child => inline(child, depth + 1)).join('');
        return nested || '[Изображение]';
      }
      if (['del', 'moveFrom', 'ins', 'moveTo'].includes(name)) {
        warn('В документе есть история исправлений. Вставки и удаления сохранены с явными пометками; примите или отклоните исправления в Word перед окончательным переводом.');
        const label = ['del', 'moveFrom'].includes(name) ? 'Удалённый текст' : 'Вставленный текст';
        return `[${label}: ${Array.from(node.childNodes || []).map(child => inline(child, depth + 1)).join('')}]`;
      }
    }
    const content = Array.from(node.childNodes || []).map(child => inline(child, depth + 1)).join('');
    return ['p', 'div'].includes(name) ? content + '\n' : content;
  }
  function blocks(container, depth = 0) {
    if (depth > 40) throw new Error('Слишком глубокая структура документа.');
    const result = [];
    for (const node of elements(container)) {
      const name = local(node);
      if (!html && name === 'altChunk') throw new Error('DOCX содержит вложенный текстовый блок altChunk. Откройте и пересохраните документ в Word перед импортом; этот блок нельзя незаметно пропустить.');
      if (name === (html ? 'table' : 'tbl')) result.push(table(node, depth + 1));
      else if ((html ? ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li'] : ['p']).includes(name)) {
        if (!html && descendants(node, 'numPr').length) warn('Автоматическая нумерация Word может отличаться от сохранённого текста: сверяйте номера с оригиналом. Набранные вручную номера сохранены.');
        const text = inline(node).trim();
        if (text) result.push({ kind: 'paragraph', text, sourceText: text });
      } else if (!['sectPr', 'pPr', 'tblPr', 'tblGrid', 'tcPr', 'trPr', 'script', 'style'].includes(name)) {
        result.push(...blocks(node, depth + 1));
      }
    }
    return result;
  }
  function table(node, depth) {
    const index = ++tableIndex;
    const rowNodes = [];
    function collectRows(parent) {
      for (const child of elements(parent)) {
        if (local(child) === (html ? 'tr' : 'tr')) rowNodes.push(child);
        else if (local(child) !== (html ? 'table' : 'tbl')) collectRows(child);
      }
    }
    collectRows(node);
    const occupiedUntil = new Map();
    const rows = rowNodes.map((row, rowIndex) => {
      const cellNodes = [];
      function collectCells(parent) { for (const child of elements(parent)) { if ((html ? ['td', 'th'] : ['tc']).includes(local(child))) cellNodes.push(child); else if (!['tr', 'tbl', 'table'].includes(local(child))) collectCells(child); } }
      collectCells(row);
      let column = html ? 1 : integer(attr(property(row, 'trPr', 'gridBefore') || { getAttribute() { return ''; } }, 'val'), 0) + 1;
      const cells = cellNodes.map(cell => {
        if (html) while ((occupiedUntil.get(column) || 0) > rowIndex) column++;
        const columnSpan = html ? integer(cell.getAttribute('colspan')) : integer(attr(property(cell, 'tcPr', 'gridSpan') || { getAttribute() { return ''; } }, 'val'));
        const rowSpan = html ? integer(cell.getAttribute('rowspan')) : 1;
        const merge = !html && property(cell, 'tcPr', 'vMerge');
        const childBlocks = blocks(cell, depth + 1);
        const text = childBlocks.map(block => block.text).join('\n').trim();
        const sourceText = childBlocks.map(block => block.sourceText).join('\n').trim();
        const result = { row: rowIndex + 1, column, columnSpan, rowSpan, verticalMerge: merge ? attr(merge, 'val') || 'continue' : null, text, sourceText };
        if (html && rowSpan > 1) for (let n = 0; n < columnSpan; n++) occupiedUntil.set(column + n, rowIndex + rowSpan);
        column += columnSpan;
        return result;
      });
      return { index: rowIndex + 1, cells };
    });
    const lines = [`[Таблица ${index}]`];
    for (const row of rows) {
      lines.push(`[Строка ${row.index}]`);
      for (const cell of row.cells) {
        const span = cell.columnSpan > 1 ? `–${cell.column + cell.columnSpan - 1}` : '';
        const merge = cell.rowSpan > 1 ? `; объединено строк: ${cell.rowSpan}` : cell.verticalMerge ? `; вертикальное объединение: ${cell.verticalMerge}` : '';
        lines.push(`[Столбец ${cell.column}${span}${merge}]`, cell.text || '[Пустая ячейка]');
      }
      lines.push('[/Строка]');
    }
    lines.push(`[/Таблица ${index}]`);
    const text = lines.join('\n');
    if (utf8Bytes(text) > MAX_TABLE_BYTES) throw new Error('Таблица слишком велика для целого контекста (больше 18 000 байт UTF-8). Разделите её на самостоятельные таблицы с повторёнными заголовками.');
    return { kind: 'table', number: `Таблица ${index}`, text, sourceText: rows.flatMap(row => row.cells.map(cell => cell.sourceText)).join('\n'), table: { index, rows } };
  }
  return { blocks };
}


function segmentBlocks(blocks) {
  if (blocks.map(block => block.sourceText).join('\n').length > MAX_TEXT) throw new Error('Документ превышает 180 000 символов. Разделите его на части.');
  const clauses = [];
  let paragraphs = [];
  const flush = () => { if (paragraphs.length) { clauses.push(...segmentText(paragraphs.join('\n')).map(clause => ({ ...clause, kind: 'paragraph', sourceText: clause.text }))); paragraphs = []; } };
  for (const block of blocks) {
    if (block.kind === 'paragraph' && !block.auxiliaryLabel) paragraphs.push(block.text);
    else {
      flush();
      if (block.kind === 'table') clauses.push({ ...block, text: (block.auxiliaryLabel ? `[${block.auxiliaryLabel}]\n` : '') + block.text });
      else for (const part of splitLong(block.text)) clauses.push({ ...block, number: block.auxiliaryLabel, text: `[${block.auxiliaryLabel}]\n${part}`, sourceText: part });
    }
  }
  flush();
  if (!clauses.length) throw new Error('В документе не найден текст.');
  if (clauses.length > 600) throw new Error('В документе больше 600 фрагментов. Разделите документ на части.');
  return clauses.map((clause, index) => ({ ...clause, id: `clause-${index + 1}`, number: clause.number?.startsWith('§') || !clause.number ? `§${index + 1}` : clause.number }));
}

function inspectDocx(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === bytes.length) { end = i; break; }
  }
  if (end < 0 || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) throw new Error('Файл не является поддерживаемым DOCX ZIP.');
  const count = view.getUint16(end + 10, true), size = view.getUint32(end + 12, true), start = view.getUint32(end + 16, true);
  if (!count || count > 5000 || view.getUint16(end + 8, true) !== count || start + size !== end) throw new Error('DOCX слишком велик или содержит неподдерживаемую ZIP-структуру.');
  let offset = start, total = 0;
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw new Error('Повреждён каталог DOCX.');
    const expanded = view.getUint32(offset + 24, true), nameLength = view.getUint16(offset + 28, true);
    const next = offset + 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    if (next > end || view.getUint16(offset + 8, true) & 1) throw new Error('DOCX повреждён или защищён паролем.');
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    if (!name || name.includes('\0') || name.startsWith('/') || name.split(/[\\/]/).includes('..') || entries.has(name)) throw new Error('Неоднозначные имена частей DOCX.');
    total += expanded;
    if (expanded === 0xffffffff || total > 40 * 1024 * 1024) throw new Error('DOCX слишком велик после распаковки.');
    entries.set(name, expanded); offset = next;
  }
  if (offset !== end) throw new Error('Повреждён каталог DOCX.');
  return entries;
}

function readZipXml(entry, expectedSize, signal) {
  if (!entry || expectedSize === undefined || expectedSize > MAX_XML_BYTES) throw new Error('XML-часть DOCX отсутствует или превышает 8 МБ.');
  abortIfNeeded(signal);
  return new Promise((resolve, reject) => {
    let chunks = [], size = 0, settled = false;
    const stream = entry.internalStream('uint8array');
    const removeAbort = () => signal?.removeEventListener('abort', abort);
    const stop = error => { if (settled) return; settled = true; stream.pause(); chunks = []; removeAbort(); reject(error); };
    const abort = () => stop(new DOMException('Импорт отменён.', 'AbortError'));
    signal?.addEventListener('abort', abort, { once: true });
    stream.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_XML_BYTES || size > expectedSize) return stop(new Error('XML-часть DOCX превысила заявленный безопасный размер.'));
      chunks.push(chunk);
    }).on('error', stop).on('end', () => {
      if (settled) return;
      if (size !== expectedSize) return stop(new Error('Размер XML-части DOCX не соответствует каталогу.'));
      settled = true; removeAbort();
      const bytes = new Uint8Array(size); let at = 0;
      for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
      chunks = [];
      try { resolve(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { reject(new Error('XML DOCX должен содержать корректный UTF-8.')); }
    }).resume();
  });
}

async function readDocx(bytes, warnings, signal) {
  const sizes = inspectDocx(bytes);
  const archive = await JSZip.loadAsync(bytes);
  abortIfNeeded(signal);
  const reader = structureReader({ warnings });
  const main = markupDocument(await readZipXml(archive.file('word/document.xml'), sizes.get('word/document.xml'), signal));
  const body = descendants(main, 'body')[0];
  if (!body) throw new Error('DOCX не содержит основного текста.');
  const blocks = reader.blocks(body);
  const names = [...sizes.keys()].filter(name => /^word\/(?:header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/i.test(name)).sort();
  for (const name of names) {
    abortIfNeeded(signal);
    const doc = markupDocument(await readZipXml(archive.file(name), sizes.get(name), signal));
    const label = /header/i.test(name) ? 'Верхний колонтитул' : /footer/i.test(name) ? 'Нижний колонтитул' : /footnotes/.test(name) ? 'Сноски' : /endnotes/.test(name) ? 'Концевые сноски' : 'Комментарии';
    const noteType = /footnotes/.test(name) ? 'footnote' : /endnotes/.test(name) ? 'endnote' : /comments/.test(name) ? 'comment' : null;
    const containers = noteType ? descendants(doc, noteType).filter(node => !['-1', '0'].includes(attr(node, 'id'))) : [doc.documentElement];
    for (const container of containers) for (const block of reader.blocks(container)) blocks.push({ ...block, sourcePart: name, auxiliaryLabel: noteType ? `${label} ${attr(container, 'id')}` : label });
    warnings.push(`${label} (${basename(name)}) сохранены отдельно после основного текста; расположение по страницам не восстанавливается.`);
  }
  warnings.push('DOCX: порядок абзацев, строк и ячеек таблиц сохранён. Геометрия страниц, оформление, подписи и изображения требуют сверки с оригиналом.');
  return blocks;
}

export function extractPdfPageText(items) {
  let lastY;
  const tokens = [];
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    const y = item.transform?.[5];
    if (lastY !== undefined && y !== undefined && Math.abs(y - lastY) > 3) tokens.push('\n');
    tokens.push(item.str, item.hasEOL ? '\n' : ' '); lastY = y;
  }
  return tokens.join('').trim();
}

async function readPdf(bytes, warnings, signal) {
  const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist/build/pdf.mjs');
  if (!globalThis.document?.baseURI) throw new Error('PDF читается в браузере с локально опубликованным worker.');
  GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.mjs', globalThis.document.baseURI).href;
  abortIfNeeded(signal);
  const loading = getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: true, disableFontFace: true, cMapUrl: new URL('./cmaps/', globalThis.document.baseURI).href, cMapPacked: true, standardFontDataUrl: new URL('./standard_fonts/', globalThis.document.baseURI).href });
  const abort = () => { void loading.destroy().catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const pdf = await loading.promise;
    if (pdf.numPages > 150) throw new Error('PDF длиннее 150 страниц. Разделите его на части.');
    const clauses = [], sourceBlocks = []; let count = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      abortIfNeeded(signal);
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      abortIfNeeded(signal);
      const text = extractPdfPageText(content.items);
      if (!text) throw new Error(`На странице ${pageNumber} нет извлекаемого текста. Выполните OCR или удалите пустую страницу и загрузите PDF снова.`);
      count += text.length;
      if (count > MAX_TEXT) throw new Error('PDF содержит больше 180 000 символов.');
      sourceBlocks.push({ kind: 'page', text, sourcePage: pageNumber, readingOrder: 'text-layer-unverified' });
      clauses.push(...segmentText(text).map(clause => ({ ...clause, sourcePage: pageNumber })));
      page.cleanup();
    }
    warnings.push('PDF прочитан из текстового слоя без OCR. Порядок колонок, таблицы и подписи не восстанавливаются достоверно: сверяйте оригинал. Номер страницы сохранён для каждого фрагмента; пункты на границах страниц могут быть разделены.');
    return { clauses: clauses.map((clause, index) => ({ ...clause, id: `clause-${index + 1}`, number: clause.number.startsWith('§') ? `§${index + 1}` : clause.number })), sourceBlocks: identifySourceBlocks(sourceBlocks) };
  } catch (error) {
    abortIfNeeded(signal);
    if (/password/i.test(error.message)) throw new Error('PDF защищён паролем. Загрузите незашифрованную копию.');
    throw error;
  } finally { signal?.removeEventListener('abort', abort); await loading.destroy(); }
}

export async function parseFile(file, { signal } = {}) {
  abortIfNeeded(signal);
  if (!file || typeof file.arrayBuffer !== 'function' || typeof file.name !== 'string') throw new Error('Выберите файл договора.');
  if (file.size > MAX_FILE_BYTES) throw new Error('Максимальный размер файла — 12 МБ.');
  const name = basename(file.name).slice(0, 180), extension = name.match(/\.[^.]+$/)?.[0].toLowerCase();
  if (extension === '.doc') throw new Error('Старый DOC нельзя преобразовать в браузере. Сохраните его как DOCX в Word или LibreOffice и загрузите снова.');
  if (!['.txt', '.md', '.docx', '.pdf'].includes(extension)) throw new Error('Поддерживаются TXT, MD, DOCX и PDF с текстовым слоем.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  abortIfNeeded(signal);
  if (bytes.length > MAX_FILE_BYTES) throw new Error('Максимальный размер файла — 12 МБ.');
  const warnings = []; let clauses, sourceBlocks;
  if (extension === '.txt' || extension === '.md') {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('Текстовый файл должен быть в UTF-8. Пересохраните его и загрузите снова.'); }
    clauses = segmentText(text);
    sourceBlocks = sourceBlocksFromText(text);
  } else if (extension === '.docx') {
    const blocks = await readDocx(bytes, warnings, signal);
    clauses = segmentBlocks(blocks);
    sourceBlocks = identifySourceBlocks(blocks);
  } else ({ clauses, sourceBlocks } = await readPdf(bytes, warnings, signal));
  abortIfNeeded(signal);
  const text = clauses.map(clause => clause.text).join('\n\n');
  if (text.length > MAX_TEXT || clauses.length > 600) throw new Error('Документ превышает 180 000 символов или 600 фрагментов. Разделите его на части.');
  if (clauses.some(clause => /\(\d+\/\d+\)$/.test(clause.number))) warnings.push('Длинные пункты разделены на части; все части сохранены. Проверяйте их вместе.');
  return { id: globalThis.crypto.randomUUID(), name, text, clauses, sourceBlocks, warnings, type: extension.slice(1), createdAt: new Date().toISOString() };
}

