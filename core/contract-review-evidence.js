import {createHash} from 'node:crypto';
import {REVIEW_INPUT_BYTES,validateContractReview} from './contract-review.js';
import {materializeReviewPair,planReviewEvidenceBundle} from './contract-review-plan.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const clone=value=>structuredClone(value);
const bytes=value=>Buffer.byteLength(JSON.stringify(value),'utf8');
const fail=(code,message,extra={})=>{throw Object.assign(new Error(message),{code,...extra});};
const freeze=value=>{if(value&&typeof value==='object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;};
const seal=value=>freeze({...value,validationSha256:hash(JSON.stringify(value))});
function keys(value,expected,label){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==expected.length||expected.some(key=>!Object.hasOwn(value,key)))fail('REVIEW_RESPONSE_SCHEMA',`Неверная структура ${label}.`);
}
function text(value,label,max=4000){
  if(typeof value!=='string'||!value.trim()||value.length>max)fail('REVIEW_RESPONSE_SCHEMA',`Недопустимое поле ${label}.`);return value;
}
function responseSize(response){if(response===undefined||bytes(response)>150000)fail('REVIEW_RESPONSE_SIZE','Недопустимый размер ответа модели.');}
function sourceBinding(plan,sourceSha256){if(typeof sourceSha256!=='string'||sourceSha256!==plan?.source?.sha256)fail('REVIEW_RESPONSE_SOURCE','Ответ относится к другому полному исходнику или не содержит его контрольную сумму.');}

/** Validate ONLY relationships proposed by the actual selected pair request.
 * Raw index responses are revalidated by the frozen planner; supplied derived
 * entries and model-provided document/clause IDs are never trusted. */
export function validateReviewCandidates(plan,input){
  keys(input,['position','sourceSha256','pairInputSha256','indexResponses','response'],'привязки ответа кандидатов');
  sourceBinding(plan,input.sourceSha256);
  const pair=materializeReviewPair(plan,{position:input.position,indexResponses:input.indexResponses});
  if(pair.status!=='planned'||!pair.messages)fail('REVIEW_CANDIDATE_CONTEXT_OVERFLOW','Парный запрос не помещается в допустимый контекст; ответ не может считаться завершённым шагом.',{blockedStep:pair});
  if(input.pairInputSha256!==pair.inputSha256)fail('REVIEW_CANDIDATE_BINDING','Ответ кандидатов не соответствует точному парному запросу.');
  responseSize(input.response);keys(input.response,['candidates','outputComplete'],'ответа кандидатов');
  if(!Array.isArray(input.response.candidates)||typeof input.response.outputComplete!=='boolean')fail('REVIEW_RESPONSE_SCHEMA','Неверный список кандидатов.');
  const payload=JSON.parse(pair.messages[1].content),observations=new Map(payload.indexes.flatMap(index=>index.entries.flatMap(entry=>entry.observations.map(observation=>[observation.id,observation]))));
  const signatures=new Set(),candidates=input.response.candidates.map((candidate,index)=>{
    keys(candidate,['observationIds','question'],'кандидата');
    if(!Array.isArray(candidate.observationIds)||!candidate.observationIds.length||new Set(candidate.observationIds).size!==candidate.observationIds.length||candidate.observationIds.some(id=>typeof id!=='string'||!observations.has(id)))fail('REVIEW_CANDIDATE_REFERENCE','Кандидат содержит неизвестные, повторные или чужие ID наблюдений.');
    const signature=JSON.stringify([...candidate.observationIds].sort());if(signatures.has(signature))fail('REVIEW_CANDIDATE_DUPLICATE','Повтор кандидата с тем же набором исходных наблюдений.');signatures.add(signature);
    const selected=candidate.observationIds.map(id=>observations.get(id)),clauseIds=new Set(selected.map(observation=>observation.clauseId));
    return {id:`${pair.id}-candidate-${index+1}`,question:text(candidate.question,'question'),observationIds:[...candidate.observationIds],observations:clone(selected),focusClauseIds:plan.source.clauses.filter(clause=>clauseIds.has(clause.clauseId)).map(clause=>clause.clauseId),interpretationStatus:'model_draft',meaningValidationStatus:'not_established'};
  });
  const result=seal({schemaVersion:'contract-review-candidates/1',planSha256:plan.planSha256,sourceSha256:plan.source.sha256,documentId:plan.source.id,pairId:pair.id,pairPosition:input.position,pairInputSha256:pair.inputSha256,responseSha256:hash(JSON.stringify(input.response)),allowedObservationIds:[...observations.keys()],candidates,modelOutputComplete:input.response.outputComplete,semanticCompletenessEstablished:false,interpretationStatus:'model_draft',contextScope:'index_pair_only'});
  if(!input.response.outputComplete)fail('REVIEW_CANDIDATES_INCOMPLETE','Модель сообщила о неполном списке кандидатов. Этап не завершён.',{partialCandidates:result});
  return result;
}

/** Build the exact evidence request from validated observations and the frozen
 * source/dependency plan. Candidate text is untrusted draft context, not fact. */
export function prepareCandidateEvidence(plan,{candidateInput,candidateId}){
  const candidateReview=validateReviewCandidates(plan,candidateInput),candidate=candidateReview.candidates.find(item=>item.id===candidateId);
  if(!candidate)fail('REVIEW_CANDIDATE_REFERENCE','Кандидат отсутствует в проверенном ответе своей пары.');
  const original=planReviewEvidenceBundle(plan,{id:`${candidate.id}-evidence`,focusClauseIds:candidate.focusClauseIds});
  const provenance={candidate:clone(candidate),candidateResponseSha256:candidateReview.responseSha256,candidatePairInputSha256:candidateReview.pairInputSha256,planSha256:plan.planSha256};
  if(original.status!=='planned'||!original.messages)return freeze({...original,...provenance});
  const messages=clone(original.messages),payload=JSON.parse(messages[1].content);
  payload.sourceId=plan.source.id;payload.sourceSha256=plan.source.sha256;
  payload.candidate={id:candidate.id,question:candidate.question,observationIds:candidate.observationIds,interpretationStatus:'model_draft'};
  messages[1].content=JSON.stringify(payload);
  const inputBytes=bytes(messages),inputSha256=hash(JSON.stringify(messages));
  if(inputBytes>REVIEW_INPUT_BYTES)return freeze({...original,...provenance,status:'blocked',reason:'candidate_evidence_context_overflow',inputBytes,inputSha256,messages:null});
  return freeze({...original,...provenance,messages,inputBytes,inputSha256});
}

/** Quotes keep GLOBAL C aliases, real IDs and full-clause offsets. Validation
 * against the full captured source is used only AFTER an allowed-bundle gate;
 * its whole-document coverage/render claims are deliberately not reused. */
export function validateReviewEvidence(plan,input){
  keys(input,['candidateInput','candidateId','sourceSha256','bundleInputSha256','response'],'привязки разбора выбранных пунктов');
  sourceBinding(plan,input.sourceSha256);
  const bundle=prepareCandidateEvidence(plan,{candidateInput:input.candidateInput,candidateId:input.candidateId});
  if(bundle.status!=='planned'||!bundle.messages)fail('REVIEW_EVIDENCE_CONTEXT_OVERFLOW','Набор полных исходных пунктов и зависимостей не помещается в контекст; разбор не принят.',{blockedStep:bundle});
  if(input.bundleInputSha256!==bundle.inputSha256)fail('REVIEW_EVIDENCE_BINDING','Ответ не соответствует точному запросу исходных пунктов и всех выбранных зависимостей.');
  responseSize(input.response);keys(input.response,['findings','outputComplete'],'разбора выбранных пунктов');
  if(!Array.isArray(input.response.findings))fail('REVIEW_RESPONSE_SCHEMA','Модель не вернула список выводов.');
  const permitted=new Set(bundle.sourcePositions.map(position=>position.alias));
  for(const finding of input.response.findings){
    if(!finding||!Array.isArray(finding.evidence))fail('REVIEW_RESPONSE_SCHEMA','Неверный список цитат вывода.');
    for(const evidence of finding.evidence)if(!evidence||!permitted.has(evidence.clause))fail('REVIEW_EVIDENCE_SCOPE','Цитата ссылается на пункт, не переданный в этом наборе. Глобальные алиасы нельзя перенумеровывать как отдельный договор.');
  }
  const captured={id:plan.source.id,name:plan.source.name,clauses:plan.source.clauses.map(clause=>({id:clause.clauseId,number:clause.number,text:clause.text}))};
  const validated=validateContractReview(captured,input.response);
  const cited=new Set(validated.findings.flatMap(finding=>finding.evidence.map(evidence=>evidence.clauseId))),included=new Set(bundle.includedClauseIds);
  const coverage={contextScope:'selected_original_evidence_bundle',fullSourceClauseCount:plan.source.clauses.length,inputClauseIds:[...bundle.includedClauseIds],focusClauseIds:[...bundle.focusClauseIds],quotedClauseIds:bundle.includedClauseIds.filter(id=>cited.has(id)),unreferencedIncludedClauseIds:bundle.includedClauseIds.filter(id=>!cited.has(id)),excludedClauseIds:plan.source.clauses.filter(clause=>!included.has(clause.clauseId)).map(clause=>clause.clauseId),selectedInputComplete:true,modelOutputComplete:input.response.outputComplete,semanticCompletenessEstablished:false,globalAbsenceEstablished:false,definitionsComplete:false,referencesComplete:false,externalDocumentsIncluded:false};
  const result=seal({schemaVersion:'contract-review-evidence/1',source:{id:plan.source.id,name:plan.source.name,sha256:plan.source.sha256},planSha256:plan.planSha256,bundleId:bundle.id,bundleInputSha256:bundle.inputSha256,bundleInputBytes:bundle.inputBytes,responseSha256:hash(JSON.stringify(input.response)),candidate:clone(bundle.candidate),candidateResponseSha256:bundle.candidateResponseSha256,candidatePairInputSha256:bundle.candidatePairInputSha256,sourcePositions:clone(bundle.sourcePositions),dependencies:clone(bundle.dependencies),unresolvedDependencies:clone(bundle.unresolvedDependencies),contextSelectionStatus:'explicit_source_selection_not_exhaustive',findings:validated.findings,coverage,interpretationStatus:'model_draft',overallCompliance:'not_assessed',executionImplemented:false});
  if(!input.response.outputComplete)fail('REVIEW_EVIDENCE_INCOMPLETE','Модель сообщила о неполном разборе выбранных пунктов. Этап не завершён.',{partialReview:result});
  return result;
}

export function renderReviewEvidence(review){
  const {validationSha256,...body}=review??{};
  if(review?.schemaVersion!=='contract-review-evidence/1'||review.coverage?.contextScope!=='selected_original_evidence_bundle'||validationSha256!==hash(JSON.stringify(body)))fail('REVIEW_EVIDENCE_RENDER','Нужен проверенный scoped-результат без изменения его содержания.');
  const lines=['Проект разбора выбранного набора исходных пунктов. Совпадение цитат проверяется кодом; смысл выводов, фактическое исполнение и юридическая достаточность не установлены.',`В запрос включено пунктов: ${review.coverage.inputClauseIds.length} из ${review.coverage.fullSourceClauseCount}. Выводы относятся к выбранному набору; общая проверка договора не установлена.`,`Вопрос из чернового индекса: ${review.candidate.question}`,'Определения, приоритет и отсылки выбраны явно; полнота их обнаружения не установлена.'];
  for(const dependency of review.unresolvedDependencies){const source=review.sourcePositions.find(position=>position.clauseId===dependency.fromClauseId);lines.push(`Неразрешённая зависимость, пункт ${source?.number??'не установлен'}: ${dependency.label}`,`Исходная цитата зависимости: «${dependency.quote}»`);}
  if(!review.findings.length)lines.push('Модель не вернула выводов. Это не означает отсутствия риска, противоречия или условия в договоре.');
  const labels={fact:'Интерпретация выбранного условия',conditional_risk:'Возможный риск при указанном условии',internal_conflict:'Предполагаемый внутренний конфликт',question:'Вопрос для уточнения'};
  const modalities={required:'требуется',permitted:'разрешено',forbidden:'запрещено',stated:'указано в тексте'};
  for(const [index,finding] of review.findings.entries()){
    lines.push('',`${index+1}. ${labels[finding.kind]}: ${finding.title}`,finding.statement);
    if(finding.risk){const risk=finding.risk;lines.push(`Предполагаемый сценарий: ${risk.assumedScenario}`,`Возможное последствие: ${risk.possibleConsequence}`,`Связь условия и последствия: ${risk.mechanism}`,...risk.unknowns.map(value=>`Не установлено: ${value}`));}
    if(finding.conflict){const conflict=finding.conflict;lines.push(`Общий сценарий: ${conflict.commonScenario}`,`Предполагаемая несовместимость: ${conflict.whyIncompatible}`,`Проверка исключений и приоритета: ${conflict.priorityOrExceptionCheck}`,...conflict.unknowns.map(value=>`Не установлено: ${value}`));for(const [label,side]of [['Первое условие',conflict.sideA],['Второе условие',conflict.sideB]])lines.push(`${label}: ${side.actor}; действие: ${side.action}; объект: ${side.object}; ${modalities[side.modality]}.`,`Условия применения: ${side.conditions.length?side.conditions.join('; '):'не выделены'}. Срок: ${side.time}`,`Исключения: ${side.exceptions.length?side.exceptions.join('; '):'не выделены'}.`);}
    for(const evidence of finding.evidence)lines.push(`Исходная цитата, пункт ${evidence.number}: «${evidence.quote}»`);
  }
  lines.push('Совпадение цитат не доказывает интерпретацию. Неупомянутые условия, пропущенные связи и внешние документы остаются за пределами установленного покрытия.');
  if(!review.coverage.modelOutputComplete)lines.push('Ответ модели неполон. Разбор выбранных пунктов не завершён.');
  return lines.join('\n');
}
