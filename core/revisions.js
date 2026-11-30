import { randomUUID } from 'node:crypto';
import { deriveNegotiationRevision } from './negotiation-revisions.js';
import {revisionSourceArtifacts} from './source-artifacts.js';

/** Assemble a new source using explicit choices; never mix review prose into contract text. */
export function deriveRevision(job, acceptedResultIds, textOverrides = {}, options = {}) {
  if (job?.task === 'merge') return deriveNegotiationRevision(job, acceptedResultIds, textOverrides);
  const incomplete=job?.status!=='completed';
  if(job?.task!=='edit' || job.documents?.length!==1 || (incomplete && (!['failed','cancelled'].includes(job.status)||options.includeUnprocessedOriginals!==true))) throw new Error('Для незавершённых правок явно включите необработанные пункты из оригинала. Активную обработку сначала остановите.');
  if (!Array.isArray(acceptedResultIds) || new Set(acceptedResultIds).size !== acceptedResultIds.length || acceptedResultIds.some(id => typeof id !== 'string')) throw new Error('Выберите предложенные правки для новой редакции.');
  if(!textOverrides || typeof textOverrides!=='object' || Array.isArray(textOverrides) || Object.entries(textOverrides).some(([id,value])=>!acceptedResultIds.includes(id) || typeof value!=='string' || value.length>20000 || value.includes('\0'))) throw new Error('Исправленная редакция должна относиться к выбранным пунктам и не превышать 20 000 символов на пункт.');
  const original = job.documents[0];
  const byClause = new Map(), resultIds=new Set(), sourceMap=new Map(original.clauses.map(c=>[c.id,c]));
  for (const result of job.results) {
    if (result.documentId !== original.id || byClause.has(result.clauseId) || resultIds.has(result.id) || typeof result.proposedText !== 'string' || sourceMap.get(result.clauseId)?.text!==result.source) throw new Error('Нарушена связь результата с исходным пунктом. Редакция не собрана.');
    byClause.set(result.clauseId, result);resultIds.add(result.id);
  }
  const unprocessedClauseIds=original.clauses.filter(c=>!byClause.has(c.id)).map(c=>c.id);
  if(incomplete) for(const c of original.clauses) if(!byClause.has(c.id)) byClause.set(c.id,{id:`unprocessed:${c.id}`,clauseId:c.id,documentId:original.id,source:c.text,proposedText:c.text,changes:[],method:'unprocessed',missingFacts:['Модель не обработала этот пункт. Основа — оригинал; выбранные исправления внесены отдельно.']});
  if (byClause.size !== original.clauses.length || original.clauses.some(c => !byClause.has(c.id) || byClause.get(c.id).source !== c.text)) throw new Error('Не все исходные пункты имеют полный результат. Редакция не собрана.');
  const accepted = new Set(acceptedResultIds);
  const eligible = new Set([...byClause.values()].map(r => r.id));
  if ([...accepted].some(id => !eligible.has(id))) throw new Error('Выбрана правка, которой нет в этом результате.');
  const decisions = original.clauses.map(c => {
    const result = byClause.get(c.id);
    return { clauseId: c.id, resultId: result.id, modelProcessed: result.method!=='unprocessed' && result.method!=='preserved', unprocessed: result.method==='unprocessed', accepted: accepted.has(result.id), changed: !!result.changes?.length, originalText: c.text, proposedText: result.proposedText, operatorEdited: Object.hasOwn(textOverrides,result.id) && textOverrides[result.id]!==result.proposedText, selectedText: accepted.has(result.id)?(textOverrides[result.id] ?? result.proposedText):c.text, missingFacts: result.missingFacts || [] };
  });
  const clauses = original.clauses.flatMap(c => {
    const r = byClause.get(c.id);
    const text = accepted.has(r.id) ? (textOverrides[r.id] ?? r.proposedText) : c.text;
    if(!text.trim()) return [];
    if(text===c.text) return [{...c}];
    // Extractor metadata describes the original bytes, not the edited contract.
    // Keep it on the immutable parent; the revision's text is its source of truth.
    const {table,sourceText,...clause}=c;
    return [{...clause,text,sourceClauseId:c.id}];
  });
  if (!clauses.length || clauses.reduce((n,c)=>n+c.text.length,0)>180000) throw new Error('Редакция пуста или слишком велика.');
  const artifactData=revisionSourceArtifacts([original],clauses,clauses.map(c=>({documentId:original.id,clauseId:c.id})),'edit-revision');
  return { id: randomUUID(), name: original.name.replace(/\.[^.]+$/, '').slice(0,150) + ' — редакция с правками', ...artifactData,
    warnings: [...(unprocessedClauseIds.length?[`Модель не обработала ${unprocessedClauseIds.length} пункта. Для них использован исходный текст с выбранными исправлениями.`]:[]), 'Рабочая редакция с выбранными правками. Невыбранные предложения не включены; согласование со второй стороной не установлено.', ...(original.warnings || [])],
    provenance: { kind: 'selected-edit-revision', parentDocumentId: original.id, parentJobId: job.id, parentJobStatus: job.status, unprocessedClauseIds, createdAt: new Date().toISOString(), acceptedResultIds: [...accepted], decisions }
  };
}
