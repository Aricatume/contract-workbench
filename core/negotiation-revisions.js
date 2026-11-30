import { randomUUID, createHash } from 'node:crypto';
import { applyEditProposal } from './text-patches.js';
import {revisionSourceArtifacts} from './source-artifacts.js';

const keyOf = ref => JSON.stringify([ref.documentId, ref.clauseId]);
const fail = message => { throw new Error(message); };
const strings = (values, maximum = 30) => Array.isArray(values) && values.length <= maximum && values.every(value => typeof value === 'string' && value.length <= 4000);

function validateContext(row, sources) {
  const n = row.negotiation;
  if (!['contextSourcePositions', 'contextFindings', 'contextScope'].some(key => Object.hasOwn(n, key))) return false;
  if (n.contextScope !== 'full_documents' || !Array.isArray(n.contextSourcePositions) || n.contextSourcePositions.length !== sources.size || !Array.isArray(n.contextFindings) || n.contextFindings.length > 60) fail('Не сохранён полный контекст переговорного предложения.');
  const seen = new Set();
  for (const position of n.contextSourcePositions) {
    if (!position || typeof position.documentId !== 'string' || typeof position.clauseId !== 'string') fail('Повреждена ссылка контекста переговоров.');
    const key = keyOf(position), item = sources.get(key);
    if (!item || seen.has(key) || position.text !== item.clause.text || position.documentName !== item.document.name || String(position.number) !== String(item.clause.number) || position.sha256 !== createHash('sha256').update(item.clause.text).digest('hex')) fail('Контекст переговоров отличается от сохранённых договоров.');
    seen.add(key);
  }
  for (const finding of n.contextFindings) {
    if (!finding || !['question', 'unresolved'].includes(finding.kind) || typeof finding.text !== 'string' || !finding.text.trim() || finding.text.length > 4000 || !Array.isArray(finding.evidence) || !finding.evidence.length || finding.evidence.length > 30) fail('Повреждён вопрос по контексту договора.');
    const quotes = new Set();
    for (const evidence of finding.evidence) {
      if (!evidence || typeof evidence.documentId !== 'string' || typeof evidence.clauseId !== 'string' || typeof evidence.quote !== 'string' || !evidence.quote.trim() || evidence.quote.length > 20000 || Object.keys(evidence).some(key => !['documentId', 'clauseId', 'quote'].includes(key))) fail('Некорректная цитата вопроса по контексту.');
      const item = sources.get(keyOf(evidence)), quoteKey = JSON.stringify([evidence.documentId, evidence.clauseId, evidence.quote]);
      if (!item || quotes.has(quoteKey) || item.clause.text.indexOf(evidence.quote) < 0 || item.clause.text.indexOf(evidence.quote) !== item.clause.text.lastIndexOf(evidence.quote)) fail('Цитата вопроса не совпадает с однозначным фрагментом источника.');
      quotes.add(quoteKey);
    }
  }
  for (const [kind, texts] of [['question', row.missingFacts], ['unresolved', n.unresolved]]) {
    if (JSON.stringify(n.contextFindings.filter(finding => finding.kind === kind).map(finding => finding.text)) !== JSON.stringify(texts)) fail('Вопросы результата не соответствуют сохранённым цитатам.');
  }
  return true;
}

/** Verify source identity and patch application, never the meaning of a proposal. */
export function validateNegotiationRows(job, { requireComplete = false } = {}) {
  if (job?.task !== 'merge' || !Array.isArray(job.documents) || job.documents.length < 2 || job.documents.length > 5 || !Array.isArray(job.results)) fail('Нет структурированной переговорной редакции.');
  const baseId = job.request?.baseDocumentId;
  const base = job.documents.find(document => document.id === baseId);
  if (!base) fail('Основа переговорной редакции не выбрана или недоступна.');
  const sources = new Map(), documentIds = new Set();
  for (const document of job.documents) {
    if (documentIds.has(document.id) || !Array.isArray(document.clauses) || !document.clauses.length) fail('Повторный или пустой источник согласования.');
    documentIds.add(document.id);
    for (const clause of document.clauses) {
      const key = keyOf({ documentId: document.id, clauseId: clause.id });
      if (sources.has(key) || typeof clause.text !== 'string') fail('Повторный или повреждённый пункт источника.');
      sources.set(key, { document, clause });
    }
  }
  const baseRows = new Map(), additions = [], resultIds = new Set(), added = new Set(), mapped = new Set();
  let contextRows = 0;
  for (const row of job.results) {
    const n = row.negotiation, basisKey = keyOf(row), source = sources.get(basisKey);
    if (!source || !n || typeof row.id !== 'string' || !row.id || resultIds.has(row.id) || row.source !== source.clause.text || n.baseDocumentId !== baseId || !n.basisRef || keyOf(n.basisRef) !== basisKey) fail('Нарушена связь переговорного результата с исходным пунктом.');
    resultIds.add(row.id);
    const kind = row.documentId === baseId ? 'base' : 'addition';
    if (n.kind !== kind || !['proposed_unagreed', 'unresolved'].includes(n.status) || typeof n.tradeoff !== 'string' || n.tradeoff.length > 8000 || !strings(n.unresolved)) fail('Повреждён статус или пояснения переговорного предложения.');
    if (!Array.isArray(n.sourceRefs) || !n.sourceRefs.length || !Array.isArray(n.sourcePositions) || n.sourcePositions.length !== n.sourceRefs.length) fail('Нет проверяемых исходных позиций переговорного предложения.');
    const refs = new Set();
    for (const [index, ref] of n.sourceRefs.entries()) {
      if (!ref || typeof ref.documentId !== 'string' || typeof ref.clauseId !== 'string' || Object.keys(ref).some(key => !['documentId', 'clauseId'].includes(key))) fail('Некорректная ссылка на исходный договор.');
      const key = keyOf(ref), item = sources.get(key), position = n.sourcePositions[index];
      if (!item || refs.has(key) || ref.documentId === baseId && key !== basisKey) fail('Ссылка не относится к пунктам этой переговорной редакции.');
      refs.add(key);
      if (!position || keyOf(position) !== key || position.text !== item.clause.text || position.documentName !== item.document.name || String(position.number) !== String(item.clause.number) || position.sha256 !== createHash('sha256').update(item.clause.text).digest('hex')) fail('Исходная позиция в результате отличается от сохранённого договора.');
      if (ref.documentId !== baseId && kind === 'base') mapped.add(key);
    }
    if (!refs.has(basisKey) || kind === 'addition' && refs.size !== 1) fail('Не подтверждена исходная основа предложения.');
    const applied = applyEditProposal(row.source, { changes: row.changes, missingFacts: row.missingFacts });
    if (typeof row.proposedText !== 'string' || applied.text !== row.proposedText) fail('Текст переговорного предложения не соответствует указанным правкам.');
    if (validateContext(row, sources)) contextRows++;
    if (kind === 'base') {
      if (baseRows.has(row.clauseId)) fail('Пункт основы включён в переговорный результат дважды.');
      baseRows.set(row.clauseId, row);
    } else {
      if (added.has(basisKey)) fail('Дополнительный пункт включён дважды.');
      added.add(basisKey); additions.push(row);
    }
  }
  if (contextRows && contextRows !== job.results.length) fail('Полный контекст сохранён не для всех переговорных предложений.');
  if ([...added].some(key => mapped.has(key))) fail('Вторичный пункт одновременно связан с основой и предложен отдельным дополнением.');
  if (requireComplete) {
    if (baseRows.size !== base.clauses.length || base.clauses.some(clause => !baseRows.has(clause.id))) fail('Не все пункты основы обработаны. Сборка переговорной редакции недоступна.');
    for (const [key, source] of sources) if (source.document.id !== baseId && !mapped.has(key) && !added.has(key)) fail('Не определена судьба всех пунктов второй стороны. Сборка недоступна.');
  }
  return { base, baseRows, additions, sources };
}

export function deriveNegotiationRevision(job, acceptedResultIds, textOverrides = {}) {
  if (job?.status !== 'completed') fail('Сначала завершите согласование всех пунктов. Частичный результат можно скачать как отчёт.');
  const { base, baseRows, additions, sources } = validateNegotiationRows(job, { requireComplete: true });
  if (!Array.isArray(acceptedResultIds) || new Set(acceptedResultIds).size !== acceptedResultIds.length || acceptedResultIds.some(id => typeof id !== 'string' || !job.results.some(row => row.id === id))) fail('Выберите существующие предложения этой редакции.');
  if (!textOverrides || typeof textOverrides !== 'object' || Array.isArray(textOverrides) || Object.entries(textOverrides).some(([id, text]) => !acceptedResultIds.includes(id) || typeof text !== 'string' || text.length > 20000 || text.includes('\0'))) fail('Исправленный текст должен относиться к выбранному предложению и содержать не более 20 000 символов.');
  const accepted = new Set(acceptedResultIds), clauses = [], decisions = [], clauseParents=[];
  const choose = (row, source, addition = false) => {
    const chosen = accepted.has(row.id);
    const text = chosen ? (textOverrides[row.id] ?? row.proposedText) : (addition ? '' : source.text);
    decisions.push({ resultId: row.id, sourceDocumentId: row.documentId, sourceClauseId: row.clauseId, kind: row.negotiation.kind, accepted: chosen, originalText: source.text, proposedText: row.proposedText, selectedText: text, operatorEdited: Object.hasOwn(textOverrides, row.id) && textOverrides[row.id] !== row.proposedText, sourceRefs: row.negotiation.sourceRefs.map(ref => ({ ...ref })), changes: structuredClone(row.changes), tradeoff: row.negotiation.tradeoff, missingFacts: [...row.missingFacts], unresolved: [...row.negotiation.unresolved], ...(row.negotiation.contextFindings ? { contextFindings: structuredClone(row.negotiation.contextFindings) } : {}) });
    if (!text.trim()) return;
    clauseParents.push({documentId:row.documentId,clauseId:source.id});
    if (!addition && text === source.text) { clauses.push({ ...source }); return; }
    const { table, sourceText, ...clean } = source;
    clauses.push({ ...clean, ...(addition ? { id: `added-${randomUUID()}` } : {}), text, sourceDocumentId: row.documentId, sourceClauseId: source.id });
  };
  for (const clause of base.clauses) choose(baseRows.get(clause.id), clause);
  for (const row of additions) choose(row, sources.get(keyOf(row)).clause, true);
  if (!clauses.length || clauses.length > 600 || clauses.reduce((sum, clause) => sum + clause.text.length, 0) > 180000) fail('Новая редакция пуста или превышает размер договора.');
  const artifactData=revisionSourceArtifacts(job.documents,clauses,clauseParents,'negotiation-revision');
  return {
    id: randomUUID(), name: base.name.replace(/\.[^.]+$/, '').slice(0, 150) + ' — переговорная редакция', ...artifactData,
    warnings: ['Рабочая редакция собрана по вашему выбору. Принятие условий другой стороной не установлено.', ...(additions.some(row => accepted.has(row.id)) ? ['Выбранные дополнительные пункты помещены в конец. Сверьте их место, нумерацию и перекрёстные ссылки перед использованием.'] : []), ...(decisions.some(decision => decision.accepted && (decision.unresolved.length || decision.missingFacts.length)) ? ['В выбранных предложениях остались вопросы для согласования. Они сохранены в истории редакции.'] : []), ...(base.warnings || [])],
    provenance: { kind: 'selected-negotiation-revision', parentDocumentId: base.id, parentDocumentIds: job.documents.map(document => document.id), parentJobId: job.id, parentJobStatus: job.status, createdAt: new Date().toISOString(), acceptedResultIds: [...accepted], decisions, ...(job.results[0]?.negotiation.contextSourcePositions ? { contextScope: 'full_documents', contextSourcePositions: structuredClone(job.results[0].negotiation.contextSourcePositions) } : {}) }
  };
}
