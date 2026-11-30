// Shared UI controller: model, validation/materialization and storage belong to
// the host. This module never imports a transport or calls an endpoint itself.
const copy=value=>structuredClone(value);
const fingerprint=document=>JSON.stringify([document?.id,document?.name,document?.text,document?.clauses,document?.sourceBlocks]);
const baseLanguage=code=>{if(['und','mul'].includes(code))return code;try{return new Intl.Locale(code).language;}catch{return code;}};
const deepFreeze=value=>{if(value&&typeof value==='object'){Object.values(value).forEach(deepFreeze);Object.freeze(value);}return value;};
function localSettings(value){
  const settings=copy(value||{});
  if(!['ollama','openai'].includes(settings.provider))throw Error('Для разбора структуры выберите локальную Ollama или локальный OpenAI-совместимый сервис. В облако этот разбор не отправляется.');
  let url;try{url=new URL(settings.baseUrl);}catch{throw Error('Укажите адрес локальной модели в настройках подключения.');}
  if(!['http:','https:'].includes(url.protocol)||!['localhost','127.0.0.1'].includes(url.hostname)||url.username||url.password||url.search||url.hash)throw Error('Разбор структуры доступен только через модель на localhost или 127.0.0.1.');
  if(typeof settings.model!=='string'||!settings.model.trim())throw Error('Сначала выберите установленную локальную модель.');
  return settings;
}

/** analyze and apply must use the host's actual source-bound core validators.
 * onPrepared accepts a NEW document. Returning false means it remains available
 * only in the current host session; throwing means it was not adopted. */
export function mountStructurePanel({container,getDocument,getSettings,isBusy=()=>false,setBusy=()=>{},analyze,apply,onPrepared,onError=()=>{},analysisProtocol='contract-structure/2'}){
  if(!container||![getDocument,getSettings,analyze,apply,onPrepared].every(fn=>typeof fn==='function'))throw new TypeError('Нужны источник, локальная модель, анализ структуры и сохранение нового документа.');
  const dom=container.ownerDocument||globalThis.document;
  const el=(tag,text,className)=>{const node=dom.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
  const button=(id,text)=>{const node=el('button',text,'button quiet');node.id=id;node.type='button';return node;};
  const heading=el('h3','Структура выбранного договора'),description=el('p','Локальная модель предложит смысловые блоки и связи между ними. Исходный текст остаётся неизменным. Языковые версии и продолжения нужно проверить перед подготовкой документа.','field-hint');
  const startButton=button('structure-start','Разобрать структуру'),cancelButton=button('structure-cancel','Остановить разбор');
  const controls=el('div',undefined,'structure-actions');controls.append(startButton,cancelButton);
  const sourceName=el('p','','field-hint');sourceName.id='structure-source-name';
  const status=el('p','','field-hint');status.id='structure-status';status.setAttribute('role','status');
  const progress=el('progress');progress.id='structure-progress';progress.setAttribute('aria-label','Ход разбора структуры');
  const progressDetails=el('p','','field-hint');progressDetails.id='structure-progress-details';
  const errorBox=el('p','','notice error');errorBox.id='structure-error';errorBox.setAttribute('role','alert');
  const partialPreview=el('section');partialPreview.id='structure-partial';
  const preview=el('div');preview.id='structure-preview';
  const previewSummary=el('p','','notice subtle');previewSummary.id='structure-preview-summary';
  const languageLabel=el('label',undefined,'field'),languageSelect=el('select');languageSelect.id='structure-language';languageLabel.append(dom.createTextNode('Предпочитаемый исходный язык'),languageSelect);
  const preferButton=button('structure-prefer-language','Выбрать версии этого языка');
  const languageControls=el('div',undefined,'structure-actions');languageControls.append(languageLabel,preferButton);
  const selectionHint=el('p','По умолчанию сохраняются все блоки. Кнопка языка предлагает исключения только внутри найденных языковых групп. Это не подтверждение одинакового смысла версий; неизвестные и отдельные блоки сохраняются.','field-hint');
  const exclusions=el('div');exclusions.id='structure-exclusions';
  const links=el('details');links.id='structure-links';const linkList=el('div');links.append(el('summary','Предложенные связи между блоками'),linkList);
  const unresolved=el('div');unresolved.id='structure-unresolved';
  const content=el('div');content.id='structure-blocks';
  const confirmationLabel=el('label',undefined,'check-line'),confirmation=el('input');confirmation.type='checkbox';confirmation.id='structure-confirm';confirmationLabel.append(confirmation,dom.createTextNode('Я проверил исходные фрагменты, выбранные связи и исключения. Создать отдельный подготовленный документ.'));
  const createButton=button('structure-create','Создать подготовленный документ');
  preview.append(previewSummary,languageControls,selectionHint,exclusions,unresolved,content,links,confirmationLabel,createButton);container.append(heading,description,sourceName,controls,status,progress,progressDetails,errorBox,partialPreview,preview);
  let operation=null,phase='',result=null,error='',adopted=false,preferredLanguage='',excluded=new Set(),accepted=new Set(),progressPlan={},progressDone=0,repairBatches=new Set(),routingCost={},progressStep={},partialResult=null;
  const currentMatches=ref=>{const current=getDocument();return !!current&&current.id===ref?.document.id&&fingerprint(current)===ref.fingerprint;};
  const reportError=(cause,settings)=>{const message=String(cause?.message||cause||'Не удалось выполнить действие.');error=settings?.apiKey?message.split(settings.apiKey).join('[ключ скрыт]'):message;onError(error);};
  const clear=()=>{partialResult=null;partialPreview.replaceChildren();routingCost={};progressStep={};progressPlan={};progressDone=0;repairBatches.clear();progressDetails.textContent='';result=null;adopted=false;confirmation.checked=false;preferredLanguage='';excluded.clear();accepted.clear();content.replaceChildren();};
  const languageName=code=>{if(code==='und')return 'Язык не установлен';if(code==='mul')return 'Несколько языков';try{return new Intl.DisplayNames(['ru'],{type:'language'}).of(code)||code;}catch{return code;}};
  const kindNames={heading:'Заголовок',clause:'Условие',attachment:'Приложение',table:'Таблица',signature:'Подписи',unknown:'Тип не установлен'};
  const linkNames={parent:'Вложенный блок',continuation:'Продолжение текста',language_variant:'Предполагаемые языковые версии'};
  const labelFor=segment=>(kindNames[segment.kind]||'Блок')+' '+segment.id+' · '+languageName(segment.language);
  const changed=()=>{confirmation.checked=false;adopted=false;render();};
  function segmentCard(segment){
    const card=el('article',undefined,'structure-block'+(excluded.has(segment.id)?' structure-excluded':''));card.dataset.segmentId=segment.id;
    card.append(el('h5',labelFor(segment)));
    const parent=result.analysis.links.filter(link=>link.type==='parent'&&link.to===segment.id);if(parent.length)card.append(el('p','Предложенная иерархия: '+parent.map(link=>link.from+' → '+segment.id).join('; '),'field-hint'));
    const text=el('pre',segment.text,'structure-source-text');card.append(text);
    for(const message of segment.uncertainty||[])card.append(el('p',message,'field-hint'));
    const sourceDetails=el('details'),sourceList=el('div');sourceDetails.append(el('summary','Где в исходнике'),sourceList);
    for(const span of segment.sourceSpans||[]){const index=result.analysis.source.units.findIndex(unit=>unit.id===span.unitId),unit=result.analysis.source.units[index];if(unit)sourceList.append(el('p','Исходный фрагмент '+(index+1),'field-hint'),el('pre',unit.text.slice(span.start,span.end),'structure-source-text'));}
    card.append(sourceDetails);
    const label=el('label',undefined,'check-line'),check=el('input');check.type='checkbox';check.dataset.excludeSegment=segment.id;check.checked=excluded.has(segment.id);check.disabled=!!phase||isBusy()||adopted;
    check.addEventListener('change',()=>{if(phase||isBusy()||adopted)return;check.checked?excluded.add(segment.id):excluded.delete(segment.id);changed();});
    label.append(check,dom.createTextNode('Исключить этот блок из подготовленного документа'));card.append(label);return card;
  }

  const groupStatusNames={proposed:'Предложенное соответствие',different:'Не признаны параллельными версиями',unknown:'Соответствие не установлено',needs_refinement:'Нужно уточнить границы блоков',conflict:'Конкурирующие связи'};
  const isRouted=analysis=>analysis.protocol==='contract-structure/2';
  const languageUnresolved=analysis=>(analysis.unresolved||[]).filter(item=>!(isRouted(analysis)&&item.code==='pending_non_language_relations'&&item.scope==='hierarchy_continuation'));
  const hasGlobalLanguageUnknown=analysis=>languageUnresolved(analysis).some(item=>!item.segmentIds?.length);
  function routedGroupSafe(group,analysis){
    if(analysis.routing?.status!=='complete'||group.status!=='proposed'||group.autoSelectable!==true||group.differences?.length||group.uncertainty?.length)return false;
    if(!Array.isArray(group.memberSets)||group.memberSets.length<2)return false;
    const map=new Map(analysis.segments.map(segment=>[segment.id,segment]));
    if(group.memberSets.some(set=>!set.segmentIds?.length||['und','mul'].includes(baseLanguage(set.language))||set.segmentIds.some(id=>!map.has(id)||map.get(id).kind==='unknown'||['und','mul'].includes(baseLanguage(map.get(id).language))||map.get(id).uncertainty?.length)))return false;
    if(group.segmentIds.some(id=>analysis.groups.filter(candidate=>candidate.status!=='different'&&candidate.segmentIds.includes(id)).length>1))return false;
    const related=[...languageUnresolved(analysis),...(analysis.routing?.ambiguity||[]),...(analysis.routing?.blocked||[]),...(analysis.routing?.unmatched||[])];
    return !related.some(item=>!item.segmentIds?.length||item.segmentIds.some(id=>group.segmentIds.includes(id)));
  }
  function renderRoutedGroups(analysis,byId){
    const grouped=new Set();
    for(const group of analysis.groups){
      const section=el('section',undefined,'structure-group');section.dataset.structureGroup=group.id;
      section.append(el('h4','Группа версий · '+group.id),el('p',groupStatusNames[group.status]||'Статус не установлен',group.status==='proposed'?'field-hint':'notice warning'));
      if(group.reason)section.append(el('p',group.reason,'field-hint'));
      for(const item of group.uncertainty||[])section.append(el('p',item,'notice warning'));
      for(const difference of group.differences||[]){const detail=el('div',undefined,'notice warning');detail.append(el('strong','Предложенное различие'),el('p',difference.statement));for(const evidence of difference.evidence||[]){const source=byId.get(evidence.segmentId),exact=source&&typeof evidence.quote==='string'&&evidence.quote&&source.text.includes(evidence.quote);detail.append(el('p',(exact?'Цитата из блока ':'Неподтверждённая ссылка на блок ')+evidence.segmentId,'field-hint'),el('blockquote',evidence.quote||'','citation-quote'));}detail.append(el('p','Цитата указывает источник; правильность вывода нужно проверить.','field-hint'));section.append(detail);}
      const columns=el('div',undefined,'structure-versions'),shown=new Set();
      for(const set of group.memberSets||[]){const column=el('div');column.append(el('h5',languageName(set.language)+' · блоков: '+set.segmentIds.length));for(const id of set.segmentIds){const segment=byId.get(id);if(!segment||shown.has(id))continue;column.append(segmentCard(segment));shown.add(id);grouped.add(id);}columns.append(column);}
      for(const id of group.segmentIds){if(shown.has(id)||!byId.has(id))continue;columns.append(segmentCard(byId.get(id)));grouped.add(id);}
      section.append(columns);content.append(section);
    }
    const remaining=analysis.segments.filter(segment=>!grouped.has(segment.id));if(remaining.length){content.append(el('h4','Блоки без установленной группы'));for(const segment of remaining)content.append(segmentCard(segment));}
  }
  function renderRoutingIssues(analysis){
    if(!isRouted(analysis))return;
    if(analysis.routing.status==='incomplete')unresolved.append(el('p','Сопоставление не завершено. Исходные блоки сохранены полностью; язык не определяет автоматические исключения. Проверьте выбранные блоки вручную.','notice warning'));
    for(const [key,title] of [['unmatched','Соответствие не найдено'],['ambiguity','Неоднозначность'],['blocked','Обработка остановлена']])for(const item of analysis.routing[key]||[])unresolved.append(el('p',title+(item.segmentIds?.length?' · '+item.segmentIds.join(', '):'')+': '+item.reason,'notice warning'));
  }
  function capturePartial(cause,op){
    const partial=cause?.partial;if(!partial||partial.source?.documentId!==op.document.id)return;
    partialResult={document:op.document,fingerprint:op.fingerprint,analysis:copy(partial)};partialPreview.replaceChildren();
    partialPreview.append(el('h4','Незавершённый разбор · только просмотр'),el('p','Эта карта не применяется к договору. Исходный документ сохранён; полученные фрагменты ниже не подтверждают полноту сопоставления.','notice warning'));
    for(const segment of partial.segments||[])if(typeof segment.text==='string')partialPreview.append(el('pre',segment.text,'structure-source-text'));
    const details=el('details');details.append(el('summary','Полный сохранённый исходник'));
    for(const unit of op.document.sourceBlocks||op.document.clauses||[])details.append(el('pre',unit.text||'','structure-source-text'));partialPreview.append(details);
    if(partial.routing?.cost)routingCost={...routingCost,...partial.routing.cost};renderProgressDetails();
  }
  function renderPreview(){
    content.replaceChildren();linkList.replaceChildren();unresolved.replaceChildren();exclusions.replaceChildren();languageSelect.replaceChildren();
    if(!result)return;
    const analysis=result.analysis,byId=new Map(analysis.segments.map(segment=>[segment.id,segment])),locked=!!phase||isBusy()||adopted;
    previewSummary.textContent=`Блоков: ${analysis.segments.length}. Сохраняются: ${analysis.segments.length-excluded.size}. Исключаются: ${excluded.size}. Полное покрытие исходного текста проверено; смысловые связи остаются предложением модели.`;
    const codes=[...new Set(analysis.segments.map(segment=>baseLanguage(segment.language)).filter(code=>code&&code!=='und'&&code!=='mul'))];
    for(const code of ['',...codes]){const option=el('option',code?languageName(code):'Без предпочтения');option.value=code;languageSelect.append(option);}languageSelect.value=preferredLanguage;languageSelect.disabled=locked;
    const globalUnresolved=hasGlobalLanguageUnknown(analysis)||(isRouted(analysis)&&analysis.routing.status!=='complete');
    preferButton.disabled=locked||!preferredLanguage||globalUnresolved;
    selectionHint.textContent=globalUnresolved?'Есть нерешённый вопрос о документе в целом. Выбор версий по языку недоступен: проверьте блоки и исключения вручную.':'По умолчанию сохраняются все блоки. Кнопка языка предлагает исключения только внутри найденных языковых групп. Это не подтверждение одинакового смысла версий; неизвестные и отдельные блоки сохраняются.';
    if(excluded.size){exclusions.append(el('strong','Не войдут в подготовленный документ:'));const list=el('ul');for(const id of excluded){const segment=byId.get(id);list.append(el('li',labelFor(segment)+' — '+segment.text.slice(0,160)+(segment.text.length>160?'…':'')));}exclusions.append(list,el('p','Полный текст остаётся виден ниже и сохраняется в исходном документе.','field-hint'));}
    for(const warning of analysis.warnings||[])unresolved.append(el('p',warning,'notice warning'));
    renderRoutingIssues(analysis);
    if(!isRouted(analysis))unresolved.append(el('p','Открыта карта предыдущего формата. Новое сопоставление не подменяется её связями.','notice warning'));
    for(const item of analysis.unresolved||[])unresolved.append(el('p',(item.segmentIds?.length?item.segmentIds.join(', ')+': ':'')+item.message,'notice warning'));
    if(isRouted(analysis)){renderRoutedGroups(analysis,byId);}else{
    const languageGroups=(analysis.groups||[]).filter(group=>group.type==='language_variants'),rendered=new Set();
    for(const segment of analysis.segments){
      if(rendered.has(segment.id))continue;
      const group=languageGroups.find(item=>item.segmentIds.includes(segment.id));
      if(group){const section=el('section',undefined,'structure-group'),columns=el('div',undefined,'structure-versions');section.append(el('h4','Предполагаемые языковые версии · '+group.id),columns);for(const id of group.segmentIds){if(rendered.has(id)||!byId.has(id))continue;columns.append(segmentCard(byId.get(id)));rendered.add(id);}content.append(section);}
      else{content.append(segmentCard(segment));rendered.add(segment.id);}
    }
    }
    if(!analysis.links.length)linkList.append(el('p','Связи между блоками не предложены.','field-hint'));
    for(const link of analysis.links){
      const row=el('article',undefined,'structure-link'),label=el('label',undefined,'check-line'),check=el('input');check.type='checkbox';check.dataset.acceptLink=link.id;check.checked=accepted.has(link.id);check.disabled=locked;
      check.addEventListener('change',()=>{if(phase||isBusy()||adopted)return;check.checked?accepted.add(link.id):accepted.delete(link.id);changed();});
      label.append(check,dom.createTextNode('Применить связь: '+(linkNames[link.type]||link.type)+' · '+link.from+' / '+link.to));row.append(label,el('p',link.reason,'field-hint'));
      for(const evidence of link.evidence||[])row.append(el('p','Блок '+evidence.segmentId,'field-hint'),el('blockquote',evidence.quote,'citation-quote'));
      linkList.append(row);
    }
  }
  function renderProgressDetails(){
    const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
    const partition=count(progressPlan.partitionCalls);if(analysisProtocol==='contract-structure/2'){
      const parts=[];if(partition!==null)parts.push(`Проходов разметки исходника: ${partition}; максимум с исправлениями: ${count(progressPlan.maxPartitionCalls)??2*partition}.`);
      if(Object.keys(routingCost).length||count(progressPlan.descriptorCalls)!==null){const show=value=>count(value)??'ещё не определено';parts.push(`Описание блоков: запланировано ${show(routingCost.descriptorCalls??progressPlan.descriptorCalls)} запросов; выполнено ${show(routingCost.descriptorCallsExecuted)}. Проверок связей запланировано: ${show(routingCost.verificationCallsPlanned??progressPlan.verificationCallsPlanned)}; выполнено: ${show(routingCost.verificationCallsExecuted)}. Лимит проверок: ${show(routingCost.maxVerificationCalls??progressPlan.maxVerificationCalls)}; лимит запросов сопоставления: ${show(routingCost.maxTotalCalls??progressPlan.maxNewCalls)}. Разметка исходника считается отдельно.`);}
      else parts.push('Объём сопоставления станет известен после разметки исходника.');
      if(progressStep.phase==='partition')parts.push(`Выполнено запросов разметки: ${progressDone}. Исправляющих проходов: ${Math.max(count(progressPlan.repairCalls)||0,repairBatches.size)}.`);
      if(progressStep.phase==='descriptors')parts.push(`Описано исходных блоков: ${count(progressStep.completed)??0} из ${count(progressStep.total)??'ещё не определено'}.`);
      progressDetails.textContent=parts.join(' ');return;
    }if(partition===null){progressDetails.textContent='';return;}
    const maximum=count(progressPlan.maxPartitionCalls)??2*partition,reconciliation=count(progressPlan.reconciliationCalls),repairs=Math.max(count(progressPlan.repairCalls)||0,repairBatches.size);
    let text=`Разметка исходника: ${partition} проходов, до ${maximum} с исправлениями. `;
    text+=reconciliation===null?'Число проходов для поиска связей станет известно после разметки. ':`Поиск связей: ${reconciliation} проходов. Всего запросов по текущему плану: ${count(progressPlan.totalCalls)??partition+reconciliation+repairs}; максимум с исправлениями: ${count(progressPlan.maxTotalCalls)??maximum+reconciliation}. `;
    progressDetails.textContent=text+`Выполнено запросов: ${progressDone}. Исправляющих проходов: ${repairs}.`;
  }
  function render(){
    const current=getDocument(),settings=getSettings()||{},locked=!!phase||isBusy();
    sourceName.textContent=current?'Источник: '+(current.name||current.id):'Выберите основной договор после загрузки.';
    description.textContent=current?.provenance?.kind==='selected-source-structure'?'Это отдельный документ из выбранных исходных блоков. Можно проверить структуру снова; исходный договор сохранён.':'До перевода проверьте структуру: абзацы могут содержать разные пункты и языки. Локальная модель предложит блоки и связи; исходник остаётся неизменным.';
    startButton.disabled=locked||!current?.clauses?.length||!settings.model;
    cancelButton.hidden=phase!=='analyzing';cancelButton.disabled=!!operation?.cancelled;
    progress.hidden=phase!=='analyzing';progressDetails.hidden=!phase&&!result&&!partialResult;partialPreview.hidden=!partialResult;preview.hidden=!result;
    errorBox.textContent=error;errorBox.hidden=!error;
    confirmation.disabled=locked||adopted;
    createButton.disabled=locked||adopted||!result||!currentMatches(result)||!confirmation.checked||excluded.size>=result.analysis.segments.length;
    renderPreview();
  }
  function finish(op){if(operation!==op)return;if(op.cancelled)status.textContent='Разбор остановлен. Исходный договор не изменён.';op.settings=null;operation=null;phase='';setBusy(false);render();}
  function cancel(){const op=operation;if(!op||phase!=='analyzing')return;op.cancelled=true;op.controller.abort();status.textContent='Остановка запрошена. Ждём завершения текущего запроса; исходник не изменён.';render();}
  function sync(){
    if(operation&&phase==='analyzing'&&!currentMatches(operation))cancel();
    if((result&&!currentMatches(result))||(partialResult&&!currentMatches(partialResult))){clear();error='';status.textContent='Выбран другой источник. Предыдущий разбор не применяется.';}
    render();
  }
  async function start(){
    if(operation||phase||isBusy())return;
    error='';clear();
    try{
      const document=getDocument();if(!document?.id||!document.clauses?.length)throw Error('Сначала выберите исходный договор.');
      const settings=localSettings(getSettings()),snapshot=deepFreeze(copy(document));
      const op={document:snapshot,fingerprint:fingerprint(snapshot),settings,controller:new AbortController(),cancelled:false};
      operation=op;phase='analyzing';status.textContent='Локальная модель разбирает структуру. Документ пока не изменяется.';progress.removeAttribute?.('value');setBusy(true);render();
      try{
        const analysis=await analyze({document:snapshot,settings,signal:op.controller.signal,onProgress:update=>{
          if(operation!==op||op.cancelled||!currentMatches(op))return;
          progressStep={phase:update?.phase,completed:update?.completed,total:update?.total};
          const stageMessages={partition:'Размечаем точные исходные фрагменты.',descriptor_preflight:'Готовим описание исходных блоков.',descriptors:'Описываем исходные блоки для поиска языковых соответствий.',verification_preflight:'Проверяем объём предстоящих языковых сопоставлений.',verification:'Проверяем предполагаемые языковые соответствия по полным текстам.',complete:'Подготавливаем карту и ограничения для просмотра.'};
          if(typeof update?.message==='string')status.textContent=update.message;
          else if(stageMessages[update?.phase])status.textContent=stageMessages[update.phase];
          if(update?.plan&&typeof update.plan==='object')progressPlan={...progressPlan,...update.plan};
          if(update?.cost&&typeof update.cost==='object')routingCost={...routingCost,...update.cost};
          if(update?.phase==='descriptor_preflight')routingCost.descriptorCallsExecuted=0;
          if(update?.phase==='descriptors'&&Number.isSafeInteger(update.callsCompleted)&&update.callsCompleted>=0)routingCost.descriptorCallsExecuted=update.callsCompleted;
          if(Number.isSafeInteger(update?.done)&&update.done>=0)progressDone=update.done;
          if(update?.repair?.batchId)repairBatches.add(update.repair.batchId);
          renderProgressDetails();
          if(update?.phase==='partition'||analysisProtocol==='contract-structure/2'){progress.removeAttribute?.('value');}
          else if(Number.isFinite(update?.total)&&update.total>0&&Number.isFinite(update?.done)){progress.max=update.total;progress.value=Math.max(0,Math.min(update.done,update.total));}
        }});
        if(operation!==op||op.cancelled||!currentMatches(op))return;
        if(analysis?.protocol!==analysisProtocol||analysis.status!=='model_draft'||analysis.source?.documentId!==snapshot.id||!Array.isArray(analysis.source.units)||!Array.isArray(analysis.segments)||!analysis.segments.length||!Array.isArray(analysis.links)||analysis.coverage?.sourceComplete!==true||analysis.coverage?.semanticCompletenessEstablished!==false)throw Error('Разбор не подтверждает полное покрытие выбранного исходника. Подготовленный документ не создан.');
        if(isRouted(analysis)&&(!['complete','incomplete'].includes(analysis.routing?.status)||!Array.isArray(analysis.groups)||analysis.groups.some(group=>!Object.hasOwn(groupStatusNames,group.status)||!Array.isArray(group.memberSets)||!Array.isArray(group.segmentIds))))throw Error('Не получена карта нового сопоставления. Прежние связи не подставляются.');
        result={document:snapshot,fingerprint:op.fingerprint,analysis:deepFreeze(copy(analysis))};
        if(analysis.routing?.cost)routingCost={...analysis.routing.cost};
        if(analysis.plan){progressPlan={...progressPlan,...analysis.plan};if(Number.isSafeInteger(analysis.plan.totalCalls))progressDone=analysis.plan.totalCalls;}renderProgressDetails();
        status.textContent=isRouted(analysis)&&analysis.routing.status==='incomplete'?'Исходник размечен, но сопоставление не завершено. Проверьте ограничения и блоки вручную; новый документ ещё не создан.':'Предложенная структура готова к проверке. Ни один фрагмент не исключён и новый документ ещё не создан.';
      }catch(cause){if(operation===op&&currentMatches(op)){capturePartial(cause,op);if(!op.cancelled){status.textContent='Разбор не принят. Исходник сохранён без изменений.';reportError(cause,op.settings);}}}
      finally{finish(op);}
    }catch(cause){reportError(cause);if(operation)finish(operation);else render();}
  }
  function chooseLanguage(){
    if(phase||isBusy()||!result||adopted||!preferredLanguage)return;
    const analysis=result.analysis,byId=new Map(analysis.segments.map(segment=>[segment.id,segment]));let proposals=0;
    if(hasGlobalLanguageUnknown(analysis)||(isRouted(analysis)&&analysis.routing.status!=='complete')){status.textContent='Нерешённый вопрос относится ко всему документу. Проверьте блоки вручную; выбор не изменён.';render();return;}
    const unresolvedIds=new Set((analysis.unresolved||[]).flatMap(item=>item.segmentIds||[]));
    for(const group of analysis.groups||[]){
      if(group.type!=='language_variants'||group.segmentIds.some(id=>unresolvedIds.has(id)))continue;
      if(isRouted(analysis)){
        if(!routedGroupSafe(group,analysis))continue;
        const chosenSets=group.memberSets.filter(set=>baseLanguage(set.language)===preferredLanguage),otherSets=group.memberSets.filter(set=>baseLanguage(set.language)!==preferredLanguage);if(!chosenSets.length||!otherSets.length)continue;
        for(const set of chosenSets)for(const id of set.segmentIds)excluded.delete(id);
        for(const set of otherSets)for(const id of set.segmentIds){excluded.add(id);proposals++;}
        for(const id of group.linkIds||[])if(analysis.links.some(link=>link.id===id&&link.type==='language_variant'))accepted.add(id);continue;
      }
      const members=group.segmentIds.map(id=>byId.get(id)).filter(Boolean),chosen=members.filter(segment=>baseLanguage(segment.language)===preferredLanguage);
      if(!chosen.some(segment=>segment.kind!=='unknown'&&!segment.uncertainty?.length))continue;
      const variants=members.filter(segment=>segment.kind!=='unknown'&&!segment.uncertainty?.length&&!['und','mul',preferredLanguage].includes(baseLanguage(segment.language)));
      if(!variants.length)continue;
      for(const segment of chosen)excluded.delete(segment.id);for(const segment of variants){excluded.add(segment.id);proposals++;}
      for(const id of group.linkIds||[])if(analysis.links.some(link=>link.id===id&&link.type==='language_variant'))accepted.add(id);
    }
    status.textContent=proposals?'Предложены исключения языковых версий. Сверьте тексты и связи; документ пока не создан.':'Подходящих групп для этого языка нет. Все текущие выборы сохранены; нужные блоки можно отметить вручную.';
    changed();
  }
  async function create(){
    if(operation||phase||isBusy()||!result||adopted||!confirmation.checked||!currentMatches(result)||excluded.size>=result.analysis.segments.length)return;
    const ref=result,selection={confirmed:true,acceptedLinkIds:[...accepted],excludedSegmentIds:[...excluded],...(preferredLanguage?{preferredLanguage}:{})},op={document:ref.document,fingerprint:ref.fingerprint,controller:new AbortController(),cancelled:false};
    operation=op;phase='applying';error='';setBusy(true);render();
    try{
      const prepared=await apply({document:ref.document,analysis:ref.analysis,selection});
      if(!currentMatches(ref))throw Error('Исходный документ изменился. Подготовленный документ не добавлен.');
      if(!prepared?.id||prepared.id===ref.document.id||!Array.isArray(prepared.clauses)||!prepared.clauses.length)throw Error('Не получен отдельный подготовленный документ. Исходник не заменён.');
      const saved=await onPrepared(prepared);adopted=true;confirmation.checked=false;
      status.textContent=saved===false?'Подготовленный документ добавлен только в эту вкладку. Скачайте проект: сохранение в браузере не удалось.':'Подготовленный документ создан отдельно. Выберите задачи для него; исходный договор сохранён.';
    }catch(cause){status.textContent='Подготовленный документ не создан. Исходник сохранён.';reportError(cause);}
    finally{finish(op);}
  }
  function reset(){if(operation||phase)return false;clear();error='';status.textContent='';render();return true;}
  startButton.addEventListener('click',start);cancelButton.addEventListener('click',cancel);createButton.addEventListener('click',create);confirmation.addEventListener('change',render);
  languageSelect.addEventListener('change',()=>{if(phase||isBusy()||adopted)return;preferredLanguage=languageSelect.value;changed();});preferButton.addEventListener('click',chooseLanguage);
  render();return {sync,start,cancel,create,reset,busy:()=>!!phase,dirty:()=>!!result&&!adopted};
}
