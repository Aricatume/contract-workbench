import {validateRequestTerminology} from './terminology-request.js';
import { createHash } from 'node:crypto';
import { readTableContent, renderTableContent } from './table-content.js';
import { inspectArchivedTableTranslation } from './table-translation.js';

const MAX_TEXT = 40000;
const MAX_ENTRIES = 1200;
const MAX_HISTORY = 50;
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const hash = text => createHash('sha256').update(text).digest('hex');
const keyOf = entry => JSON.stringify([entry.resultId, entry.language]);
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':isObject(value)?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const tableHash=map=>hash(canonical(map));
const markers = text => text.match(/^\[(?:\/?Таблица \d+|Строка \d+|\/Строка|Столбец [^\]\r\n]+)\]$/gm) || [];
const isoDate = text => typeof text === 'string' && Number.isFinite(Date.parse(text)) && new Date(text).toISOString() === text;
const tableFields=['tableCells','sourceTableSha256','geometrySha256','originalTableSha256','previousTableSha256'];

function tableSource(job,result,translation){
  if(!Object.hasOwn(translation,'tableTranslation'))return null;
  const document=job.documents?.find(d=>d.id===result.documentId),clause=document?.clauses.find(c=>c.id===result.clauseId);
  if(!clause||clause.text!==result.source)throw bad('Табличный перевод не соответствует исходному пункту.');
  const {diagnostics}=inspectArchivedTableTranslation(document,clause,translation,{request:job.request});
  return {document,clause,request:job.request,snapshot:readTableContent(document,clause),diagnostics};
}
function originals(job) {
  if (job.task !== 'translate' || job.status !== 'completed') throw bad('Операторская редакция доступна только после завершённого перевода.', 409);
  const known = new Map(), ids = new Set();
  for (const result of job.results || []) {
    if (typeof result.id !== 'string' || !result.id || ids.has(result.id) || typeof result.source !== 'string') throw bad('Повреждены идентификаторы или исходные тексты результатов.');
    ids.add(result.id);
    for (const translation of result.translations || []) {
      const key = keyOf({ resultId: result.id, language: translation.language });
      if (typeof translation.language !== 'string' || typeof translation.text !== 'string' || (!translation.tableTranslation&&!translation.text.trim()) || known.has(key)) throw bad('Повреждены исходные переводы.');
      known.set(key, { result, translation,table:tableSource(job,result,translation) });
    }
  }
  if (!known.size) throw bad('Нет переводов для редактирования.');
  return known;
}
function cellSnapshot(original,values,{input=false}={}){
  const source=original.translation.tableTranslation;
  if(!original.table||!Array.isArray(values)||values.length!==source.cells.length)throw bad('Для табличной правки нужны все исходные ячейки, включая пустые.');
  const byId=new Map();for(const value of values){
    const allowed=input?['cellId','text']:['cellId','sourceSha256','text'];
    if(!isObject(value)||Object.keys(value).some(key=>!allowed.includes(key))||typeof value.cellId!=='string'||byId.has(value.cellId)||typeof value.text!=='string'||value.text.length>MAX_TEXT||value.text.includes('\0'))throw bad('Повреждены идентификаторы или текст ячеек правки.');
    byId.set(value.cellId,value);
  }
  return source.cells.map(cell=>{
    const chosen=byId.get(cell.cellId);if(!chosen||!input&&chosen.sourceSha256!==cell.sourceSha256)throw bad('Ячейка правки не соответствует исходной ячейке.');
    return {cellId:cell.cellId,sourceSha256:cell.sourceSha256,text:chosen.text};
  });
}
function effectiveTable(original,values){
  const tableCells=cellSnapshot(original,values),map=original.translation.tableTranslation;
  const cells=tableCells.map((cell,i)=>({...map.cells[i],text:cell.text,method:cell.text===map.cells[i].text?map.cells[i].method:'operator'}));
  const tableTranslation={...map,cells,coverage:{sourceCells:cells.length,translatedCells:cells.filter(c=>c.method==='model').length,preservedCells:cells.filter(c=>c.method==='preserved').length,operatorCells:cells.filter(c=>c.method==='operator').length,complete:true}};
  const text=renderTableContent(original.table.snapshot,Object.fromEntries(tableCells.map(cell=>[cell.cellId,cell.text]))).text;
  if(text.length>MAX_TEXT)throw bad('Табличная редакция превышает 40 000 символов или пуста.');
  const effective={...original.translation,text,tableTranslation};
  const {diagnostics}=inspectArchivedTableTranslation(original.table.document,original.table.clause,effective,{allowOperator:true,request:original.table.request});
  return {...effective,tableReviewDiagnostics:diagnostics};
}
function normalizeInput(entry,known){
  if(!isObject(entry))throw bad('Нужна правка перевода.');const original=known.get(keyOf(entry));if(!original)throw bad('Правка относится к неизвестному результату или языку.');
  if(original.table){
    if(Object.hasOwn(entry,'text')||tableFields.some(key=>Object.hasOwn(entry,key)))throw bad('Табличный перевод исправляется по ячейкам; свободный текст не сохраняет привязку таблицы.');
    const tableCells=cellSnapshot(original,entry.cells,{input:true}),effective=effectiveTable(original,tableCells);
    return {resultId:entry.resultId,language:entry.language,text:effective.text,reason:entry.reason,tableCells,sourceTableSha256:original.table.snapshot.sourceTableSha256,geometrySha256:original.table.snapshot.geometrySha256};
  }
  if(Object.hasOwn(entry,'cells')||tableFields.some(key=>Object.hasOwn(entry,key)))throw bad('Ячейки нельзя применять к обычному текстовому переводу.');return entry;
}
function validateText(entry, known) {
  if (!isObject(entry) || typeof entry.resultId !== 'string' || typeof entry.language !== 'string') throw bad('Укажите идентификатор результата и язык каждой правки.');
  const original = known.get(keyOf(entry));
  if (!original) throw bad('Правка относится к неизвестному результату или языку.');
  if (typeof entry.text !== 'string' || (!original.table&&!entry.text.trim()) || entry.text.length > MAX_TEXT || /\u0000/.test(entry.text)) throw bad('Текст правки должен содержать от 1 до 40 000 символов без нулевого символа.');
  if (entry.reason != null && (typeof entry.reason !== 'string' || entry.reason.length > 1000)) throw bad('Причина правки должна быть текстом до 1000 символов.');
  if(original.table){
    const effective=effectiveTable(original,entry.tableCells);
    if(entry.sourceTableSha256!==original.table.snapshot.sourceTableSha256||entry.geometrySha256!==original.table.snapshot.geometrySha256||entry.text!==effective.text)throw bad('Текст или геометрия табличной правки не соответствуют ячейкам.');
  }else{
    if(Object.hasOwn(entry,'cells')||tableFields.some(key=>Object.hasOwn(entry,key)))throw bad('Табличная история прикреплена к обычному тексту.');
    const sourceMarkers = markers(original.result.source);
    if (sourceMarkers.length && JSON.stringify(sourceMarkers) !== JSON.stringify(markers(entry.text))) throw bad('Сохраните все границы таблицы, строк и столбцов в исходном порядке. Текст внутри ячеек можно исправлять.');
  }
  return original;
}
function sameEntries(left, right) {
  const ordered = entries => [...entries].sort((a, b) => keyOf(a).localeCompare(keyOf(b))).map(entry => [entry.resultId, entry.language, entry.text, entry.reason, entry.originalSha256, entry.sourceSha256, entry.previousSha256, entry.version, entry.recordedAt, entry.operator,...tableFields.map(key=>entry[key])]);
  return JSON.stringify(ordered(left)) === JSON.stringify(ordered(right));
}
function effectiveMapHash(original,previous){return tableHash(previous?effectiveTable(original,previous.tableCells).tableTranslation:original.translation.tableTranslation);}

/** Validate structured original results even when no operator review exists. */
export function validateTableTranslations(job) {
  validateRequestTerminology(job.request||{});
  for(const result of job.results || []) for(const translation of result.translations || []) {
    if(Object.hasOwn(translation,'tableTranslation')) {
      if(job.task!=='translate')throw bad('Табличный перевод прикреплён к другой задаче.');
      tableSource(job,result,translation);
    }
  }
}

/** History binds immutable model output and source; imported labels do not prove operator identity. */
export function validateTranslationReview(job) {
  validateTableTranslations(job);
  const review = job.translationReview;
  if (review == null) return;
  const known = originals(job);
  if (!isObject(review) || review.schemaVersion !== 1 || review.kind !== 'operator_translation_revision' || review.identityVerified !== false || review.legalCertification !== false || !Number.isInteger(review.version) || review.version < 1 || review.version > MAX_HISTORY || !isoDate(review.updatedAt) || !Array.isArray(review.history) || review.history.length !== review.version || !Array.isArray(review.overrides) || review.overrides.length > MAX_ENTRIES || JSON.stringify(review).length > 2000000) throw bad('Повреждена история операторской редакции перевода.');
  const active = new Map();
  for (const [index, revision] of review.history.entries()) {
    if (!isObject(revision) || revision.version !== index + 1 || !isoDate(revision.recordedAt) || typeof revision.operator !== 'string' || !revision.operator.trim() || revision.operator.length > 120 || !Array.isArray(revision.changes) || !revision.changes.length || revision.changes.length > MAX_ENTRIES) throw bad('Повреждены версия, оператор или изменения редакции.');
    const seen = new Set();
    for (const entry of revision.changes) {
      const original = validateText(entry, known), key = keyOf(entry);
      if (seen.has(key) || entry.version !== revision.version || entry.recordedAt !== revision.recordedAt || entry.operator !== revision.operator || entry.originalSha256 !== hash(original.translation.text) || entry.sourceSha256 !== hash(original.result.source) || entry.previousSha256 !== hash(active.get(key)?.text ?? original.translation.text)) throw bad('История правок не соответствует исходному переводу или предыдущей редакции.');
      if(original.table&&(entry.originalTableSha256!==tableHash(original.translation.tableTranslation)||entry.previousTableSha256!==effectiveMapHash(original,active.get(key))))throw bad('История ячеек не соответствует исходной или предыдущей табличной редакции.');
      seen.add(key); active.set(key, entry);
    }
  }
  const last = review.history.at(-1);
  if (review.operator !== last.operator || review.updatedAt !== last.recordedAt || review.overrides.length !== active.size || !sameEntries(review.overrides, active.values())) throw bad('Текущая редакция не соответствует истории правок.');
}

/** Table input uses complete cells[{cellId,text}]; saved snapshots and text are derived here. */
export function applyTranslationReview(job, payload, { now = new Date().toISOString() } = {}) {
  const known = originals(job);validateTranslationReview(job);
  const current = job.translationReview, version = current?.version || 0;
  if (!isObject(payload) || !Number.isInteger(payload.expectedVersion) || payload.expectedVersion < 0) throw bad('Передайте текущую версию операторской редакции.');
  if (payload.expectedVersion !== version) throw bad('Редакция уже изменена. Обновите результат перед сохранением.', 409);
  if (version >= MAX_HISTORY) throw bad('Сохранено 50 редакций. Скачайте JSON с историей перед дальнейшей обработкой.', 409);
  if (typeof payload.operator !== 'string' || !payload.operator.trim() || payload.operator.length > 120) throw bad('Укажите метку оператора до 120 символов. Это указание автора правки, а не подтверждение личности.');
  if (!Array.isArray(payload.overrides) || !payload.overrides.length || payload.overrides.length > MAX_ENTRIES) throw bad('Передайте от 1 до 1200 правок перевода.');
  if (!isoDate(now)) throw bad('Некорректное время сохранения редакции.');
  const operator = payload.operator.trim(), active = new Map((current?.overrides || []).map(entry => [keyOf(entry), entry])), seen = new Set();
  const changes = payload.overrides.map(raw => {
    const entry=normalizeInput(raw,known),original = validateText(entry, known), key = keyOf(entry);
    if (seen.has(key)) throw bad('Один результат и язык не могут повторяться в запросе.');seen.add(key);
    const change = { resultId: entry.resultId, language: entry.language, text: entry.text, reason: entry.reason || '', originalSha256: hash(original.translation.text), sourceSha256: hash(original.result.source), previousSha256: hash(active.get(key)?.text ?? original.translation.text), version: version + 1, recordedAt: now, operator,
      ...(original.table?{tableCells:entry.tableCells,sourceTableSha256:entry.sourceTableSha256,geometrySha256:entry.geometrySha256,originalTableSha256:tableHash(original.translation.tableTranslation),previousTableSha256:effectiveMapHash(original,active.get(key))}:{})};
    active.set(key, change);return change;
  });
  if (active.size > MAX_ENTRIES || [...active.values()].reduce((size, entry) => size + entry.text.length, 0) > 600000) throw bad('Общий объём операторской редакции превышает 600 000 символов.');
  const review = { schemaVersion: 1, kind: 'operator_translation_revision', version: version + 1, updatedAt: now, operator, identityVerified: false, legalCertification: false, overrides: [...active.values()].map(entry=>structuredClone(entry)), history: [...(current?.history || []), { version: version + 1, recordedAt: now, operator, changes }] };
  validateTranslationReview({ ...job, translationReview: review });return review;
}
export function reviewedTranslations(job, result) {
  return (result.translations || []).map(translation => {
    const table=tableSource(job,result,translation),edit = job.translationReview?.overrides.find(entry => entry.resultId === result.id && entry.language === translation.language);
    if(!edit)return table?{...translation,tableReviewDiagnostics:table.diagnostics}:translation;
    const effective=table?effectiveTable({result,translation,table},edit.tableCells):{...translation,text:edit.text};
    return {...effective,operatorEdited:edit.text!==translation.text,reviewVersion:edit.version};
  });
}
/** Computed from retained source/results/review; never trust a stored warning flag. */
export function translationArchiveDiagnostics(job){
  return (job.results||[]).flatMap(result=>reviewedTranslations(job,result).flatMap(translation=>(translation.tableReviewDiagnostics||[]).map(issue=>({...issue,resultId:result.id,number:result.number||result.clauseId,language:translation.language}))));
}
export function translationReviewSummary(job) {
  if (!job.translationReview) return [];
  const review = job.translationReview;
  const changed = job.results.reduce((count, result) => count + reviewedTranslations(job, result).filter(translation => translation.operatorEdited).length, 0);
  return [
    `Операторская редакция перевода: версия ${review.version}; сохранена ${review.updatedAt}; оператор: ${review.operator}.`,
    `Переводов фрагментов, отличающихся от исходного ответа модели: ${changed}. Исходные ответы и история сохранены в JSON.`,
    'Метка оператора указана при сохранении, личность не проверена. Операторская редакция не является юридической сертификацией.'
  ];
}
