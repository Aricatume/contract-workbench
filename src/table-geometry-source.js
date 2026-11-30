import {importDoclingDocument,validateDoclingDocument} from '../core/document-ingestion.js';
import {sourceArtifactState} from '../core/source-artifacts.js';
import {readTableContent} from '../core/table-content.js';

const check=(value,message)=>{if(!value)throw Object.assign(Error(message),{code:'TABLE_GEOMETRY_SOURCE'});};

/** Reconstruct a temporary original-extraction view, never the current reviewed
 * geometry. Raw/evidence are deterministic; the importer gives this unsaved view
 * a fresh id/time. No original binary, network or workspace parent is required. */
export async function geometryOriginalDocument(document,clauseId){
  const current=structuredClone(document),state=sourceArtifactState(current),table=readTableContent(current,clauseId);
  check(state&&table&&['docling-table','operator-reviewed-docling-table'].includes(table.source.kind),'Для выбранной таблицы нет проверяемого исходного извлечения.');
  const clause=current.clauses.find(item=>item.id===clauseId);
  const viewIds=clause.table.protocol==='table-geometry-review/1'?[clause.table.viewId]:clause.sourceEvidence?[clause.sourceEvidence.artifactId+':'+clause.sourceEvidence.nodeRef]:[...new Set((clause.sourceLineage?.spans||[]).filter(span=>span.kind==='extracted_view').map(span=>span.viewId))];
  check(viewIds.length===1,'Не установлен единственный исходный фрагмент выбранной таблицы.');
  const view=state.views.get(viewIds[0]),evidence=view?.sourceEvidence;
  check(evidence&&evidence.nodeRef===(clause.table.originalTable||clause.table).nodeRef,'Исходный фрагмент не соответствует выбранной таблице.');
  check(table.cells.every(cell=>cell.source.artifactId===evidence.artifactId&&cell.source.nodeRef===evidence.nodeRef),'Ячейки ссылаются на другой исходный артефакт.');
  const artifacts=state.artifacts.filter(artifact=>artifact.id===evidence.artifactId);
  check(artifacts.length===1,'Исходный артефакт выбранной таблицы отсутствует или неоднозначен.');
  const artifact=artifacts[0];
  const original=await importDoclingDocument(artifact.wire?.text??artifact.raw,{sourceFileHash:artifact.sourceFileSha256,filename:artifact.filename,extractorVersion:artifact.extractorVersion,options:artifact.options});
  validateDoclingDocument(original);
  check(original.sourceArtifacts[0].artifactSha256===artifact.artifactSha256&&original.sourceArtifacts[0].id===artifact.id,'Восстановленное извлечение отличается от сохранённого артефакта.');
  const matches=original.sourceBlocks.filter(block=>block.sourceEvidence.artifactId===evidence.artifactId&&block.sourceEvidence.nodeRef===evidence.nodeRef);
  check(matches.length===1&&matches[0].text===view.text,'Исходная таблица не найдена в восстановленном извлечении.');
  return original;
}
