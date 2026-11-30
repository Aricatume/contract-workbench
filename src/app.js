import {mountLocalTerminology} from './terminology-local.js';
import {mountTerminologyPanel} from './terminology-panel.js';
import {createTerminologyRequest} from '../core/terminology-request.js';
import {inspectTranslationContinuation,prepareTranslationContinuation} from './core.js';
import {listModels,complete,validateSettings} from './transport.js';
import {loadWorkspace,saveWorkspace,clearWorkspace} from './storage.js';
import {parseFile,runJob,exportJob,deriveRevision,applyTranslationReview,reviewedTranslations,analyzeStructuredContract,materializeStructuredContract,extractContractParties,planPartyReplacement,applyPartyReplacement,exportSourceDocument,PARTY_FIELDS} from './core.js';
import {loadLegalContext,legalSnapshotInfo,getLegalSource,selectLegalSource,configureLocalLegalSource} from './legal.js';
import {parseProject,exportProject,commitProjectReplacement,MAX_PROJECT_BYTES} from './project.js';
import {mountPackets} from './packets.js';
import {mountHandoff} from './handoff.js';
import {mountFactsPanel} from './facts-panel.js';
import {mountStructurePanel} from './structure-panel.js';
import {mountPartiesPanel} from './parties-panel.js';
import {mountTableGeometryPanel} from './table-geometry-panel.js';
import {geometryOriginalDocument} from './table-geometry-source.js';
import {mountIngestionPanel} from './ingestion.js';
import {readTableContent} from '../core/table-content.js';
import {renderTableValues,renderTableTranslationEditor} from './table-results.js';

const $=selector=>document.querySelector(selector);
const all=selector=>[...document.querySelectorAll(selector)];
const clone=value=>structuredClone(value);
const unique=values=>[...new Set(values.filter(Boolean))];
const TASKS=[
  {id:'translate',name:'Перевести',description:'На один или два языка',hint:'Сохраните смысл, структуру и термины. Перевод каждого пункта появится рядом с оригиналом.'},
  {id:'risks',name:'Разобрать риски',description:'Условия, последствия, вопросы',hint:'Выводы модели — интерпретация текста. Проверьте условия, исключения и подтверждение каждого вывода.'},
  {id:'suggest',name:'Предложить правки',description:'Варианты улучшения условий',hint:'Получите предложения для обсуждения. Они не заменяют исходный текст автоматически.'},
  {id:'edit',name:'Внести свои правки',description:'По вашим инструкциям',hint:'Опишите конкретные изменения. После обработки выберите пункты для новой редакции.'},
  {id:'compare',name:'Сравнить договоры',description:'Условия двух–пяти поставщиков',hint:'Сравнение использует отдельно отмеченный набор документов. Опишите ваши приоритеты; общего «лучшего» без них нет.'},
  {id:'merge',name:'Согласовать версии',description:'Проект на выбранной основе',hint:'Выберите основу и приоритеты переговоров. Базовые пункты и добавления будут предложены отдельно для принятия.'},
  {id:'compliance',name:'Проверить нормы',description:'Ограниченный правовой срез',hint:'Проверка правил по введённым сведениям. Полное соответствие законодательству этим не устанавливается.'},
  {id:'codes',name:'Коды и документы',description:'Кандидаты КВО и подготовка',hint:'Кандидаты кодов операций и список документов в пределах выбранного правового набора. ТН ВЭД требует отдельной классификации.'}
];
const languages={en:'Английский',ru:'Русский',zh:'Китайский',de:'Немецкий',fr:'Французский',es:'Испанский',vi:'Вьетнамский',tr:'Турецкий',ar:'Арабский',pt:'Португальский',ja:'Японский',ko:'Корейский',it:'Итальянский'};
const statusLabels={queued:'В очереди',running:'В работе',completed:'Готово',failed:'Ошибка',cancelled:'Остановлено'};
const legalTasks=new Set(['compliance','codes']);
const multiTasks=new Set(['compare','merge']);
const roleTasks=new Set(['risks','suggest','edit','compare','merge']);
const experimentalTasks=new Set(['risks','suggest','merge']);
const providerName=provider=>provider==='openrouter'?'OpenRouter':provider==='openai'?'Локальный OpenAI-совместимый сервис':'Ollama';
const connectionStorageKey='contract-workbench-connection-v1';
function rememberConnection(){try{localStorage.setItem(connectionStorageKey,JSON.stringify({provider:state.settings.provider,baseUrl:state.settings.baseUrl,model:state.settings.model}));}catch{toast('Настройки подключения доступны в этой вкладке; браузер не сохранил их.');}}
function restoreConnection(){try{const raw=localStorage.getItem(connectionStorageKey);if(!raw)return;const value=validateSettings(JSON.parse(raw));state.settings={provider:value.provider,baseUrl:value.baseUrl,model:value.model};}catch{/* Invalid or unavailable preferences never change the connection. */}}
const taskName=id=>TASKS.find(task=>task.id===id)?.name||id;
const dealDefinitions=[
  ['buyerResidency','Валютное резидентство покупателя',[['unknown','Не установлено'],['RU','Резидент РФ'],['nonRU','Нерезидент РФ']]],
  ['sellerResidency','Валютное резидентство продавца',[['unknown','Не установлено'],['RU','Резидент РФ'],['nonRU','Нерезидент РФ']]],
  ['sellerCountry','Страна продавца',80],
  ['goodsDirection','Движение товара',[['unknown','Не установлено'],['import_to_ru','Ввоз в Россию'],['other','Другое направление']]],
  ['goodsImported','Товар уже ввезён?',[['unknown','Не установлено'],['yes','Да'],['no','Нет']]],
  ['mixedContract','Смешанный предмет договора?',[['unknown','Не установлено'],['yes','Да: товары и иные обязательства'],['no','Нет']]],
  ['amount','Сумма договора',80],['currency','Валюта договора',30],['rubEquivalent','Эквивалент суммы в рублях, если известен',80],['advancePercent','Аванс по договору, %',40],
  ['paymentType','Тип проверяемого конкретного платежа',[['unknown','Не установлено'],['advance','Аванс'],['deferred','Отсроченный платёж']]],
  ['bank','Банк для расчётов, если известен',200],['contractDate','Дата договора',40],['deliveryDate','Дата или условие поставки',80],
  ['productDescription','Описание и характеристики товара',1500],['composition','Состав и материалы',1500],['purpose','Назначение товара',1000]
];

export const state={documents:[],jobs:[],packets:[],projectWorking:false,pendingProject:null,primaryId:null,comparisonIds:new Set(),mergeBaseId:'',selectedTasks:new Set(['translate']),activeTask:'translate',settings:{provider:'ollama',baseUrl:'http://127.0.0.1:11434',model:''},apiKey:'',models:[],drafts:new Map(),multiDrafts:new Map(),viewJobId:null,resultDrafts:new Map(),languages:['en',''],controller:null,batchJobIds:[],uploading:false,preparing:false,loadingModels:false,storageError:'',storageFailureEpoch:0,factsBusy:false,structureBusy:false,partiesBusy:false,geometryBusy:false,ingestionBusy:false,terminologyBusy:false,legal:new Map(),pendingCloudRun:null,saveChain:Promise.resolve()};

let packetController=null,handoffController=null,factsController=null,structureController=null,partiesController=null,geometryController=null,ingestionController=null,terminologyController=null,localTerminologyController=null;
let modelListEpoch=0,modelListRequest=null;

function element(tag,className,text){const node=document.createElement(tag);if(className)node.className=className;if(text!=null)node.textContent=String(text);return node;}
function button(text,className,handler){const node=element('button',className,text);node.type='button';node.addEventListener('click',handler);return node;}
function note(text,kind='subtle'){return element('p','notice '+kind,text);}
function busy(){return Boolean(state.controller)||state.uploading||state.preparing||state.projectWorking||state.factsBusy||state.structureBusy||state.partiesBusy||state.geometryBusy||state.ingestionBusy||state.terminologyBusy||Boolean(state.pendingProject)||Boolean(state.pendingCloudRun);}
function primary(){return state.documents.find(doc=>doc.id===state.primaryId)||null;}
function currentJob(){return state.jobs.find(job=>job.id===state.viewJobId)||null;}
function draftFor(id=state.primaryId||'before-first-upload'){if(!state.drafts.has(id))state.drafts.set(id,{instructions:{},partyRole:'',jurisdiction:'',dealFacts:{},glossary:[],editPlan:{enabled:false,entries:{}}});return state.drafts.get(id);}
function scopeKey(){return [...state.comparisonIds].sort().join('|')||'no-comparison-documents';}
function multiDraft(ids=[...state.comparisonIds]){const key=[...ids].sort().join('|')||'no-comparison-documents';if(!state.multiDrafts.has(key))state.multiDrafts.set(key,{instructions:{},partyRole:''});return state.multiDrafts.get(key);}
function activeDraft(){return multiTasks.has(state.activeTask)?multiDraft():draftFor();}
function resultDraft(job){if(!state.resultDrafts.has(job.id))state.resultDrafts.set(job.id,{accepted:new Set(),texts:new Map(),translations:new Map(),includeUnprocessed:false});return state.resultDrafts.get(job.id);}
function dirtyTranslations(job=currentJob()){return Boolean(job&&state.resultDrafts.get(job.id)?.translations.size);}
function safeData(value){if(Array.isArray(value))return value.map(safeData);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key])=>!['apiKey','api_key','authorization','accessToken','password'].includes(key)).map(([key,item])=>[key,safeData(item)]));return value;}
function showError(message){$('#global-error').textContent=message;$('#global-error').hidden=!message;if(message)$('#global-error').scrollIntoView({block:'nearest',behavior:'smooth'});}
function toast(message){$('#toast').textContent=message;$('#toast').hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>{$('#toast').hidden=true;},4500);}
function setStorageError(message){state.storageError=message||'';$('#storage-warning').hidden=!message;$('#storage-warning').textContent=message?'Не удалось сохранить изменения в этом браузере: '+message+' Готовые результаты пока доступны в этой вкладке; скачайте нужные файлы.':'';$('#storage-status').textContent=message?'Сохранение недоступно · данные пока в памяти вкладки':'Документы и результаты сохраняются в этом браузере · IndexedDB';}
function workspaceSnapshot(packets=state.packets){return safeData({documents:state.documents,jobs:state.jobs,packets});}
function persist(){state.saveChain=state.saveChain.catch(()=>{}).then(()=>saveWorkspace(workspaceSnapshot())).then(()=>{setStorageError('');return true;}).catch(error=>{state.storageFailureEpoch++;setStorageError(error.message);return false;});return state.saveChain;}
async function savePackets(next){
  const work=state.saveChain.catch(()=>{}).then(async()=>{await saveWorkspace(workspaceSnapshot(next));state.packets=next;setStorageError('');renderProjectStatus();return true;});
  state.saveChain=work.catch(error=>{state.storageFailureEpoch++;setStorageError(error.message);return false;});
  await work;
}
function replacementBlocked(){
  if(geometryController?.dirty())return 'Сначала создайте редакцию таблицы или уберите несохранённые предложения границ.';
  if(packetController?.busy())return 'Дождитесь завершения сохранения пакета документов.';
  if(packetController?.dirty())return 'Сначала сохраните пакет документов или отмените его несохранённые изменения.';
  if([...state.resultDrafts.values()].some(draft=>draft.translations.size||draft.texts.size||draft.accepted.size))return 'Сначала сохраните исправления перевода или соберите выбранную редакцию. Для отмены правок в полях верните исходный текст и снимите выбор пунктов.';
  return '';
}
function renderProjectStatus(){
  $('#project-status').textContent=`Документов: ${state.documents.length} · обработок: ${state.jobs.length} · пакетов: ${state.packets.length}`;
}
function renderPacketActions(){
  const config=state.selectedTasks.has('codes')||state.activeTask==='codes';
  $('#pages-packet-config').hidden=!config;$('#pages-packet-open-config').disabled=busy()||!primary()||Boolean(packetController?.busy());
  const job=currentJob(),valid=job?.task==='codes'&&job.documents?.length===1;
  $('#pages-packet-result').hidden=!valid;$('#pages-packet-open-result').disabled=busy()||!valid||Boolean(packetController?.busy());
}
async function openPacket(fromResult=false){
  if(busy())return;
  try{if(!packetController)throw Error('Редактор пакетов ещё загружается.');
    if(fromResult){const job=currentJob();if(job?.task!=='codes'||job.documents?.length!==1)throw Error('Нужен результат с единственным точным исходником.');const document=job.documents[0];await packetController.open({documentId:document.id,document,job,jobId:job.id,facts:job.request?.dealFacts});}
    else{const document=primary();if(!document)throw Error('Выберите основной договор для пакета.');await packetController.open({documentId:document.id,document,facts:draftFor(document.id).dealFacts});}
  }catch(error){showError(error.message);}finally{renderPacketActions();}
}
async function downloadProject(){
  if(busy())return;const blocked=replacementBlocked();if(blocked){showError(blocked+' В проект попадают только сохранённые редакции.');return;}
  try{await state.saveChain;const result=exportProject(workspaceSnapshot());downloadBlob(result.blob,result.filename);toast('Проект подготовлен: исходники, история и сохранённые пакеты. Ключи подключения не включены.');}catch(error){showError(error.message);}
}
async function previewProjectFile(file){
  if(!file||busy())return;const blocked=replacementBlocked();if(blocked){showError(blocked);return;}
  state.projectWorking=true;setBusyControls();showError('');
  try{if(file.size>MAX_PROJECT_BYTES)throw Error('Файл проекта превышает 64 МБ.');const parsed=parseProject(await file.text());state.pendingProject=parsed;
    const summary=parsed.summary;$('#project-import-summary').replaceChildren(element('strong','',file.name),element('p','field-hint',`Документов: ${summary.documents} · обработок: ${summary.jobs} · пакетов: ${summary.packets}`),element('p','field-hint',`Строк результатов: ${summary.resultRows} · языковых версий: ${summary.translations} · сохранённых исправлений перевода: ${summary.translationReviewOverrides}`));
    const translations=parsed.workspace.jobs.filter(job=>job.task==='translate');if(translations.length){const total=translations.reduce((n,job)=>n+job.documents.reduce((count,doc)=>count+doc.clauses.length,0),0),complete=translations.reduce((n,job)=>n+job.results.filter(row=>job.request.targetLanguages?.length&&job.request.targetLanguages.every(language=>row.translations?.some(value=>value.language===language))).length,0);$('#project-import-summary').append(element('p','field-hint',`Полностью переведено фрагментов: ${complete} из ${total}.`));}
    if(summary.documentNames.length){const list=element('ul','project-source-list');for(const name of summary.documentNames)list.append(element('li','',name));$('#project-import-summary').append(list);}
    if(summary.interruptedJobs)$('#project-import-summary').append(note(`Незавершённых обработок: ${summary.interruptedJobs}. Готовые части сохранятся; повторного запуска модели не будет.`,'warning'));
    $('#project-import-current').textContent=`Сейчас в этом браузере: ${state.documents.length} документов, ${state.jobs.length} обработок, ${state.packets.length} пакетов. Они будут заменены после успешного сохранения нового проекта. Скачайте текущий проект, если хотите оставить отдельную копию.`;
    $('#project-import-error').hidden=true;$('#project-import-dialog').showModal();
  }catch(error){showError(error.message);}finally{state.projectWorking=false;$('#project-input').value='';setBusyControls();}
}
function cancelProjectImport(){if(state.projectWorking)return;state.pendingProject=null;$('#project-import-dialog').close();setBusyControls();}
function adoptWorkspace(workspace){
  state.documents=workspace.documents;state.jobs=workspace.jobs;state.packets=workspace.packets;
  state.drafts.clear();state.multiDrafts.clear();state.resultDrafts.clear();state.primaryId=null;state.comparisonIds.clear();state.mergeBaseId='';state.viewJobId=null;state.batchJobIds=[];
  state.selectedTasks=new Set(['translate']);state.activeTask='translate';state.languages=['en',''];state.apiKey='';state.pendingCloudRun=null;
  packetController?.reset();packetController?.sync();structureController?.reset();partiesController?.reset();geometryController?.reset();
  if(state.jobs.length)restoreJob(state.jobs.at(-1).id);else{state.primaryId=state.documents[0]?.id||null;renderDocuments();renderTasks();renderConfiguration();renderSummary();renderConnection();renderQueue();renderResults();}
  renderHistory();renderProjectStatus();setBusyControls();
}
async function confirmProjectImport(){
  const pending=state.pendingProject;if(!pending||state.projectWorking)return;
  const blocked=replacementBlocked();if(blocked){$('#project-import-error').textContent=blocked;$('#project-import-error').hidden=false;return;}
  state.projectWorking=true;$('#confirm-project-import').disabled=true;$('#cancel-project-import').disabled=true;
  try{await state.saveChain;await commitProjectReplacement(pending.workspace,{save:saveWorkspace,commit:workspace=>{
    state.pendingProject=null;state.projectWorking=false;adoptWorkspace(workspace);
  }});setStorageError('');$('#project-import-dialog').close();toast('Проект открыт. История и сохранённые редакции доступны без повторной обработки.');
  }catch(error){setStorageError(error.message);$('#project-import-error').textContent='Проект не заменён. '+error.message;$('#project-import-error').hidden=false;}
  finally{state.projectWorking=false;$('#confirm-project-import').disabled=false;$('#cancel-project-import').disabled=false;setBusyControls();}
}
async function clearCurrentWorkspace(){
  if(busy())return;const blocked=replacementBlocked();if(blocked){showError(blocked);return;}
  state.projectWorking=true;setBusyControls();
  try{await state.saveChain;await clearWorkspace();state.projectWorking=false;adoptWorkspace({documents:[],jobs:[],packets:[]});$('#clear-dialog').close();setStorageError('');toast('Рабочее место очищено.');}
  catch(error){setStorageError(error.message);}finally{state.projectWorking=false;setBusyControls();}
}
function applySuggestedFacts(documentId,suggestions){
  if(primary()?.id!==documentId)throw Error('Основной договор изменился. Предложения не внесены.');
  const draft=draftFor(documentId);draft.factSources||={};
  for(const suggestion of suggestions){draft.dealFacts[suggestion.field]=suggestion.value;draft.factSources[suggestion.field]={kind:'user-confirmed-suggestion',clauseId:suggestion.clauseId,quote:suggestion.quote};}
  renderDealFacts();
}
function projectEvents(){
  $('#project-download').addEventListener('click',downloadProject);
  $('#project-open').addEventListener('click',()=>{if(busy())return;const blocked=replacementBlocked();if(blocked)showError(blocked);else $('#project-input').click();});
  $('#project-input').addEventListener('change',event=>previewProjectFile(event.target.files?.[0]));
  $('#confirm-project-import').addEventListener('click',confirmProjectImport);
  $('#cancel-project-import').addEventListener('click',cancelProjectImport);
  $('#project-import-dialog').addEventListener('cancel',event=>{event.preventDefault();cancelProjectImport();});
  $('#pages-packet-open-config').addEventListener('click',()=>openPacket(false));
  $('#pages-packet-open-result').addEventListener('click',()=>openPacket(true));
}

function languagesChosen(){return unique(state.languages);}
function renderAssistant(){
  const target=$('#assistant-copy'),doc=primary(),viewed=currentJob();
  let title='',message='',destination='#task-grid',action='К выбору задач';
  if(state.controller){
    const active=state.jobs.find(job=>state.batchJobIds.includes(job.id)&&job.status==='running')||state.jobs.find(job=>state.batchJobIds.includes(job.id)&&job.status==='queued');
    title=state.controller.signal.aborted?'Останавливаем запуск':active?taskName(active.task):'Готовим запуск';
    const progress=active?.progress;
    message=active?`${active.documents?.map(source=>source.name).join('; ')||'Выбранные исходники'}. ${progress?.message||'Ожидаем результат.'}`:'Выбранные задачи выполняются последовательно.';
    if(progress?.total>0)message+=` Шагов выполнено: ${progress.done||0} из ${progress.total}.`;
    message+=state.controller.signal.aborted?' Дождитесь завершения остановки.':' Остановить обработку можно кнопкой «Остановить запуск» в блоке текущего запуска.';
    destination='#queue-panel';action='К текущему запуску';
  }else if(state.uploading){
    title='Читаем договор';message='После загрузки проверьте исходный текст и выберите задачи.';destination='#dropzone';action='К документам';
  }else if(state.preparing){
    title='Готовим запуск';message='Проверяем выбранные задачи и их настройки.';
  }else if(viewed&&(!doc||multiTasks.has(viewed.task)||viewed.documents?.some(source=>source.id===doc.id))&&['completed','failed','cancelled'].includes(viewed.status)){
    title=`${taskName(viewed.task)} · ${viewed.documents?.map(source=>source.name).join('; ')||'Сохранённый источник'}`;
    const count=viewed.results?.length||0;
    if(viewed.status==='completed'){
      message=count?'Сверьте результат с исходником и скачайте отчёт в блоке результатов.':'Обработка завершилась без результатов для выгрузки. Проверьте сообщения и настройки перед новым запуском.';
      if(translationComplete(viewed))message=dirtyTranslations(viewed)?'Сохраните исправления перевода, затем проверьте версии и скачайте договор.':'Проверьте языковые версии. Кнопка «Скачать договор · DOCX» находится в блоке результатов; отчёт можно скачать отдельно.';
    }else{
      message=viewed.status==='cancelled'?'Запуск остановлен.':'Обработка не завершена.';
      message+=count?` Доступно результатов: ${count}. Проверьте полученную часть и скачайте отчёт.`:' Готовых результатов для выгрузки нет. Проверьте сообщение об ошибке или остановке.';
      message+=' Для повторного запуска явно выберите исходник и задачи, затем нажмите «Поехали».';
    }
    destination='#results-section';action='К результату';
  }else if(doc){
    title=`Основной договор · ${doc.name}`;
    message=state.selectedTasks.size?'Проверьте отмеченные задачи, их настройки и указания, затем нажмите «Поехали».':'Отметьте задачи, которые хотите выполнить с договором.';
  }else if(state.documents.length){
    title='Выберите документы';message='Выберите основной договор для одиночных задач или отметьте набор для сравнения.';destination='#document-list';action='К документам';
  }else{
    title='Добавьте договор';message='Загрузите файл или вставьте текст. Затем выберите задачи и проверьте настройки.';destination='#dropzone';action='К загрузке';
  }
  const link=element('a','',action);link.href=destination;
  target.replaceChildren(element('strong','',title),element('p','',message),link);
}

function setBusyControls(){const locked=busy();for(const control of all('#legal-source-controls input,#legal-source-controls select,#legal-source-controls button'))control.disabled=locked;for(const id of ['file-input','paste-button','sample-button','add-pasted','settings-button','connection-button','history-select','delete-job','clear-workspace','project-download','project-open','project-input'])$("#"+id).disabled=locked;for(const control of all('.task-section input,.task-section select,.task-section textarea,.task-section button'))control.disabled=locked;for(const control of all('#document-list input,#document-list button'))control.disabled=locked;$('#cancel-button').disabled=!state.controller||state.controller.signal.aborted;$('#cancel-button').textContent=state.controller?.signal.aborted?'Останавливается…':'Остановить запуск';updateReadiness();updateExportControls();renderPacketActions();handoffController?.sync();renderProjectStatus();factsController?.sync();structureController?.sync();partiesController?.sync();geometryController?.sync();ingestionController?.sync();terminologyController?.sync();localTerminologyController?.sync();}

function renderTasks(){const grid=$('#task-grid');grid.replaceChildren();for(const task of TASKS){const card=element('div','task-card'+(state.selectedTasks.has(task.id)?' selected':'')+(state.activeTask===task.id?' configuring':''));const checkbox=element('input','task-check');checkbox.type='checkbox';checkbox.checked=state.selectedTasks.has(task.id);checkbox.setAttribute('aria-label','Включить задачу: '+task.name);checkbox.disabled=busy();checkbox.addEventListener('change',()=>{if(checkbox.checked)state.selectedTasks.add(task.id);else state.selectedTasks.delete(task.id);renderTasks();renderSummary();updateReadiness();if(checkbox.checked&&legalTasks.has(task.id))refreshLegal(task.id);});const configure=button('', 'task-configure',()=>setTask(task.id));configure.append(element('strong','',task.name),element('span','',task.description));configure.setAttribute('aria-pressed',String(state.activeTask===task.id));configure.disabled=busy();card.append(checkbox,configure);grid.append(card);}renderRoleFields();renderPacketActions();}
function setTask(task){state.activeTask=task;renderTasks();renderConfiguration();renderSummary();updateReadiness();}
function renderConfiguration(){const task=state.activeTask,draft=activeDraft();$('#task-config-heading').textContent='Настройки: '+taskName(task);$('#language-options').hidden=task!=='translate';$('#glossary-panel').hidden=task!=='translate';$('#jurisdiction-field').hidden=!legalTasks.has(task);$('#merge-base-field').hidden=task!=='merge';$('#edit-plan-panel').hidden=task!=='edit';$('#deal-panel').hidden=!legalTasks.has(task);$('#experimental-note').hidden=!experimentalTasks.has(task);$('#jurisdiction').value=draftFor().jurisdiction||'';$('#instructions').value=draft.instructions[task]||'';$('#instructions-label').textContent=task==='edit'?'Ваши правки и общие ограничения':'Контекст и пожелания · необязательно';$('#task-hint').textContent=TASKS.find(item=>item.id===task).hint;$('#instructions').disabled=busy();$('#edit-plan-enabled').checked=draftFor().editPlan.enabled;renderRoleFields();renderMergeOptions();renderGlossary();renderEditPlan();renderDealFacts();for(const legalTask of legalTasksForConfiguration())refreshLegal(legalTask);setBusyControls();}
export function renderRoleFields(){
  const configured=[...state.selectedTasks,state.activeTask];
  const primaryNeeded=configured.some(task=>roleTasks.has(task)&&!multiTasks.has(task));
  const comparisonNeeded=configured.some(task=>roleTasks.has(task)&&multiTasks.has(task));
  $('#party-field').hidden=!primaryNeeded;
  $('#comparison-party-field').hidden=!comparisonNeeded;
  $('#party-role').value=draftFor().partyRole||'';
  $('#comparison-party-role').value=multiDraft().partyRole||'';
  $('#party-role').disabled=busy();$('#comparison-party-role').disabled=busy();
  $('#party-scope-hint').textContent=primary()?'Для рисков и правок: '+primary().name:'Для рисков и правок по основному договору. Сам договор выберите в списке выше.';
  const names=state.documents.filter(doc=>state.comparisonIds.has(doc.id)).map(doc=>doc.name);
  $('#comparison-party-scope-hint').textContent=names.length?'Для сравнения и согласования: '+names.join('; '):'Для сравнения и согласования версий. Отметьте документы в отдельном наборе выше.';
}
export function setPartyRole(scope,value){
  if(busy())return;
  const draft=scope==='comparison'?multiDraft():draftFor();
  draft.partyRole=['buyer','seller'].includes(value)?value:'';
  renderRoleFields();updateReadiness();
}
function renderMergeOptions(){const select=$('#merge-base');select.replaceChildren(new Option('Выберите основу новой редакции',''));for(const doc of state.documents.filter(doc=>state.comparisonIds.has(doc.id)))select.add(new Option(doc.name,doc.id));select.value=state.comparisonIds.has(state.mergeBaseId)?state.mergeBaseId:'';}
function setPrimary(id){if(busy())return;state.primaryId=state.documents.some(doc=>doc.id===id)?id:null;renderDocuments();renderConfiguration();renderSummary();updateReadiness();}
function renderDocuments(){const list=$('#document-list');list.replaceChildren();$('#document-count').textContent=state.documents.length?`${state.documents.length} документов`:'Пока пусто';$('#dropzone').classList.toggle('compact',state.documents.length>0);for(const doc of state.documents){const row=element('div','document-item');const head=element('div','document-title');const info=element('div');info.append(element('strong','',doc.name),element('small','',`${doc.clauses.length} ${doc.provenance?.kind==='selected-source-structure'?'блоков структуры':'исходных фрагментов'}${doc.provenance?.kind==='selected-source-structure'?' · подготовленный документ'+(doc.provenance.selection?.preferredLanguage?' · выбранный исходный язык: '+doc.provenance.selection.preferredLanguage:''):doc.ingestion?.protocol==='docling-adapter/1'?' · извлечено локальным Docling':doc.provenance?' · новая редакция':''}`));const remove=button('×','icon-button',()=>removeDocument(doc.id));remove.setAttribute('aria-label','Удалить документ '+doc.name);remove.disabled=busy();const structureButton=button('Структура','text-button',()=>{if(busy())return;setPrimary(doc.id);$('#structure-panel-root').scrollIntoView({behavior:'smooth',block:'start'});});structureButton.disabled=busy();head.append(info,structureButton,remove);row.append(head);const scope=element('div','document-scope');const mainLabel=element('label');const radio=element('input');radio.type='radio';radio.name='primary-document';radio.checked=state.primaryId===doc.id;radio.disabled=busy();radio.addEventListener('change',()=>setPrimary(doc.id));mainLabel.append(radio,document.createTextNode('Основной договор'));const compareLabel=element('label');const checkbox=element('input');checkbox.type='checkbox';checkbox.checked=state.comparisonIds.has(doc.id);checkbox.disabled=busy();checkbox.addEventListener('change',()=>{state.comparisonIds=new Set([...state.comparisonIds].filter(id=>state.documents.some(doc=>doc.id===id)));if(checkbox.checked&&state.comparisonIds.size>=5){checkbox.checked=false;showError('Для сравнения можно выбрать не больше пяти документов.');return;}if(checkbox.checked)state.comparisonIds.add(doc.id);else state.comparisonIds.delete(doc.id);if(!state.comparisonIds.has(state.mergeBaseId))state.mergeBaseId='';renderConfiguration();renderSummary();updateReadiness();});compareLabel.append(checkbox,document.createTextNode('В набор для сравнения'));scope.append(mainLabel,compareLabel);row.append(scope);if(['party-replacement','table-geometry-review'].includes(doc.provenance?.kind)){const downloads=element('div','structure-actions');for(const format of ['docx','txt']){const action=button('Скачать '+format.toUpperCase(),'text-button',()=>downloadSavedSourceDocument(doc.id,format));action.dataset.sourceExportDocument=doc.id;action.dataset.sourceExportFormat=format;action.setAttribute('aria-label','Скачать '+format.toUpperCase()+' · '+doc.name);action.disabled=busy();downloads.append(action);}row.append(downloads);}if(doc.ingestion?.protocol==='docling-adapter/1'){const inspect=button('Проверить извлечение и оригинал','text-button',()=>{if(!busy())ingestionController.inspectDocument(doc).catch(error=>showError(error.message));});inspect.disabled=busy();row.append(inspect);}for(const warning of doc.warnings||[])row.append(element('p','document-warning',warning));list.append(row);}const doc=primary();$('#source-preview').hidden=!doc;$('#source-preview-body').replaceChildren();if(doc)for(const clause of doc.clauses){const row=element('div','source-clause');row.append(element('span','source-number',(doc.provenance?.kind==='selected-source-structure'?'Блок ':'Исходный фрагмент ')+clause.number),renderResultText(clause.text));$('#source-preview-body').append(row);}structureController?.sync();partiesController?.sync();geometryController?.sync();ingestionController?.sync();terminologyController?.sync();localTerminologyController?.sync();}
async function addDocument(doc){if(state.documents.length>=20)throw Error('В рабочем месте уже 20 документов. Сначала удалите ненужные исходники.');const wasEmpty=state.documents.length===0;doc={...doc,text:doc.text||doc.clauses.map(c=>c.text).join('\n\n'),createdAt:doc.createdAt||new Date().toISOString()};state.documents.push(doc);if(wasEmpty&&state.drafts.has('before-first-upload')){state.drafts.set(doc.id,clone(state.drafts.get('before-first-upload')));state.drafts.delete('before-first-upload');}state.primaryId=doc.id;draftFor(doc.id);renderDocuments();renderConfiguration();renderSummary();return await persist();}
async function removeDocument(id){if(busy())return;state.documents=state.documents.filter(doc=>doc.id!==id);geometryController?.discardDocument(id);state.comparisonIds.delete(id);state.drafts.delete(id);if(state.primaryId===id)state.primaryId=null;if(state.mergeBaseId===id)state.mergeBaseId='';renderDocuments();renderConfiguration();renderSummary();await persist();if(currentJob()?.documents?.some(doc=>doc.id===id))$('#history-note').textContent='Исходник удалён из списка. Сохранённый результат удерживает свою копию; для нового запуска выберите основной договор явно.';}
async function importFiles(files){
  if(busy())return;showError('');state.uploading=true;setBusyControls();let count=0,cancelled=false;
  try{for(const file of files){
    $('#upload-status').textContent='Читаем '+file.name+'…';
    if(file.size>12*1024*1024)throw Error('Файл '+file.name+' больше 12 МБ.');
    const imported=await ingestionController.importFile(file);
    if(imported.cancelled){cancelled=true;break;}
    const doc=imported.handled?imported.document:await parseFile(file);
    if(imported.handled)await addIngestedDocument(doc);else await addDocument(doc);
    count++;
  }$('#upload-status').textContent=(count?'Добавлено документов: '+count+'. ':'')+(cancelled?'Импорт остановлен; оставшиеся файлы не отправлялись.':'');
  }catch(error){showError(error.message);$('#upload-status').textContent=count?'Добавлено: '+count+'. Остальные файлы не прочитаны.':'Файл не добавлен.';}
  finally{state.uploading=false;$('#file-input').value='';renderDocuments();setBusyControls();}
}
async function addIngestedDocument(doc){
  const candidate=clone(doc);
  const work=state.saveChain.catch(()=>{}).then(async()=>{
    if(state.documents.length>=20)throw Error('В рабочем месте уже 20 документов.');
    const next=[...state.documents,candidate];
    await saveWorkspace(safeData({documents:next,jobs:state.jobs,packets:state.packets}));
    const wasEmpty=state.documents.length===0;state.documents=next;
    if(wasEmpty&&state.drafts.has('before-first-upload')){state.drafts.set(candidate.id,clone(state.drafts.get('before-first-upload')));state.drafts.delete('before-first-upload');}
    state.primaryId=candidate.id;draftFor(candidate.id);setStorageError('');renderDocuments();renderConfiguration();renderSummary();return true;
  });
  state.saveChain=work.catch(error=>{state.storageFailureEpoch++;setStorageError(error.message);return false;});
  return work;
}
function renderDealFacts(){const target=$('#deal-fields'),facts=draftFor().dealFacts;target.replaceChildren();for(const [key,label,kind] of dealDefinitions){const field=element('div','field'+(typeof kind==='number'&&kind>200?' wide':''));const id='deal-'+key;const caption=element('label','',label);caption.htmlFor=id;let control;if(Array.isArray(kind)){control=element('select');for(const [value,text] of kind)control.add(new Option(text,value));control.value=facts[key]||'unknown';}else{control=element(kind>200?'textarea':'input');control.maxLength=kind;if(kind>200)control.rows=2;control.value=facts[key]||'';}control.id=id;control.dataset.dealField=key;control.disabled=busy();control.addEventListener('input',()=>{draftFor().dealFacts[key]=control.value;if(draftFor().factSources)delete draftFor().factSources[key];});field.append(caption,control);if(key==='rubEquivalent')field.append(element('p','field-hint','Сведения с ваших слов; официальный курс и дату пересчёта приложение не устанавливает.'));if(key==='paymentType')field.append(element('p','field-hint','Тип конкретного платежа, а не общая доля аванса.'));if(key==='productDescription')field.append(element('p','field-hint','ТН ВЭД не определяется. Для классификации обычно нужны технические документы.'));target.append(field);}}
function renderGlossary(){terminologyController?.sync();const target=$('#glossary-rows');target.replaceChildren();const rows=draftFor().glossary,targets=languagesChosen();rows.forEach((row,index)=>{const container=element('div','glossary-row'+(targets.length===2?' two-languages':''));for(const [key,label] of [['source','Исходный термин'],...targets.map(language=>[language,languages[language]])]){const field=element('div','field'),caption=element('label','',label),input=element('input');input.id=`term-${index}-${key}`;caption.htmlFor=input.id;input.maxLength=key==='source'?200:300;input.value=key==='source'?row.source:row.translations[key]||'';input.disabled=busy();input.addEventListener('input',()=>{if(key==='source')row.source=input.value;else row.translations[key]=input.value;updateReadiness();});field.append(caption,input);container.append(field);}const remove=button('×','icon-button',()=>{rows.splice(index,1);renderGlossary();updateReadiness();});remove.setAttribute('aria-label','Удалить термин '+(index+1));remove.disabled=busy();container.append(remove);target.append(container);});$('#glossary-add').disabled=busy()||rows.length>=40;}
function renderEditPlan(){const draft=draftFor(),target=$('#edit-plan-fields');target.hidden=!draft.editPlan.enabled;target.replaceChildren();if(!draft.editPlan.enabled)return;const doc=primary();if(!doc){target.append(element('p','field-hint','Сначала выберите основной договор.'));return;}for(const clause of doc.clauses){const item=element('div','edit-plan-item'),quote=element('blockquote','',clause.text),label=element('label','',`Правка для пункта ${clause.number}`),textarea=element('textarea');textarea.id='plan-'+clause.id;textarea.rows=2;textarea.maxLength=2500;textarea.value=draft.editPlan.entries[clause.id]||'';textarea.disabled=busy();label.htmlFor=textarea.id;textarea.addEventListener('input',()=>{draft.editPlan.entries[clause.id]=textarea.value;updateReadiness();});item.append(quote,label,textarea);target.append(item);}}

const legalRefreshes=new Map(),legalCacheScopes=new Map();
let legalFormScope=null,legalScopeEpoch=0;
function legalTasksForConfiguration(){return unique([...(legalTasks.has(state.activeTask)?[state.activeTask]:[]),...[...state.selectedTasks].filter(task=>legalTasks.has(task))]);}
function currentLegalScope(){return JSON.stringify([state.primaryId,draftFor().jurisdiction||'',getLegalSource().generation]);}
function syncLegalScope(){
  const scope=currentLegalScope();if(scope!==legalFormScope){
    const previous=legalFormScope?JSON.parse(legalFormScope):null,current=JSON.parse(scope);
    legalFormScope=scope;legalScopeEpoch++;state.legal.clear();legalCacheScopes.clear();legalRefreshes.clear();
    if(previous&&(previous[0]!==current[0]||previous[1]!==current[1]))$('#legal-status').textContent='Для выбранного договора и страны источник норм ещё не проверен.';
  }
  return legalScopeEpoch;
}
function currentLegalCache(task){syncLegalScope();return legalCacheScopes.get(task)===legalScopeEpoch?state.legal.get(task):undefined;}
function renderLegalSource(){
  const source=getLegalSource();$('#legal-source-mode').value=source.mode;$('#local-legal-settings').hidden=source.mode!=='local';
  $('#legal-source-description').textContent=source.mode==='local'?'Нужен запущенный локальный помощник. Он читает допущенные нормы из вашего Obsidian vault через MCP. Текст договора и сведения о сделке ему не отправляются.':'Используется опубликованный снимок. Локальный vault не читается.';
}
function changeLegalSource(mode){
  if(busy())return;selectLegalSource(mode);state.legal.clear();legalRefreshes.clear();$('#legal-bridge-token').value='';
  $('#legal-status').textContent=mode==='local'?'Укажите адрес помощника и вставьте токен, затем нажмите «Подключить MCP».':'Выбран опубликованный снимок. Его актуальность будет проверена перед запуском.';
  renderLegalSource();updateReadiness();
  if(mode==='published')for(const task of legalTasksForConfiguration())refreshLegal(task);
}
function invalidateLegalConnection(){
  if(busy()||getLegalSource().mode!=='local')return;selectLegalSource('local');state.legal.clear();legalRefreshes.clear();
  $('#legal-status').textContent='Настройки изменены. Нажмите «Подключить MCP», чтобы проверить новый адрес и токен.';updateReadiness();
}
async function connectLegalSource(){
  if(busy())return;
  try{configureLocalLegalSource({baseUrl:$('#legal-bridge-url').value.trim(),token:$('#legal-bridge-token').value.trim()});state.legal.clear();renderLegalSource();const generation=getLegalSource().generation,tasks=legalTasksForConfiguration();for(const task of tasks.length?tasks:['compliance']){if(generation!==getLegalSource().generation)break;await refreshLegal(task);}}
  catch(error){$('#legal-status').textContent=error.message;updateReadiness();}
}
async function refreshLegal(task){
  if(!legalTasks.has(task))return;
  const scopeEpoch=syncLegalScope(),source=getLegalSource(),ticket=Symbol(),selected=draftFor().jurisdiction||'RU';legalRefreshes.set(task,ticket);state.legal.delete(task);legalCacheScopes.delete(task);
  const isCurrent=()=>scopeEpoch===syncLegalScope()&&source.generation===getLegalSource().generation&&legalRefreshes.get(task)===ticket;
  if(source.mode==='local'&&!source.configured){state.legal.delete(task);updateReadiness();return;}
  $('#legal-status').textContent=source.mode==='local'?'Проверяем локальный MCP и допущенные источники…':'Проверяем снимок и первоисточники… При первом открытии загружаются опубликованные PDF.';
  updateReadiness();
  try{const context=await loadLegalContext(task,selected);if(!isCurrent())return;state.legal.set(task,context);legalCacheScopes.set(task,scopeEpoch);if(state.activeTask===task||!legalTasks.has(state.activeTask)){
    const scopes=(context.coverage||[]).map(item=>item.scope);$('#legal-status').textContent=unique([source.mode==='local'?'Локальный MCP ответил.':'Опубликованный снимок.',context.ready?`Доступно ${context.atomCount??context.atoms?.length??0} норм · срез ${context.corpusVersion||''}`:'Для этого запроса набор недоступен.',...scopes,...(context.warnings||[])]).join(' ');
  }}catch(error){if(!isCurrent())return;state.legal.set(task,{ready:false,warnings:[error.message]});legalCacheScopes.set(task,scopeEpoch);$('#legal-status').textContent=error.message;}updateReadiness();
}
function docsForTask(task){if(multiTasks.has(task))return state.documents.filter(doc=>state.comparisonIds.has(doc.id));const doc=primary();return doc?[doc]:[];}
export function buildTaskRequest(task){const docs=docsForTask(task),draft=multiTasks.has(task)?multiDraft():draftFor();const request={task,documentIds:docs.map(doc=>doc.id),instructions:draft.instructions[task]||'',settings:{...state.settings}};if(roleTasks.has(task))request.partyRole=draft.partyRole||'';if(task==='translate'){request.targetLanguages=languagesChosen();request.glossary=draftFor().glossary.filter(row=>row.source.trim()||Object.values(row.translations).some(value=>value.trim())).map(row=>({source:row.source.trim(),translations:Object.fromEntries(request.targetLanguages.map(language=>[language,(row.translations[language]||'').trim()]))}));}if(task==='translate')Object.assign(request,createTerminologyRequest(draftFor().terminology,request.targetLanguages,request.glossary));if(task==='edit'&&draftFor().editPlan.enabled)request.editPlan=Object.entries(draftFor().editPlan.entries).filter(([,instructions])=>instructions.trim()).map(([clauseId,instructions])=>({clauseId,instructions:instructions.trim()}));if(task==='merge')request.baseDocumentId=state.mergeBaseId;if(legalTasks.has(task)){request.jurisdiction=draftFor().jurisdiction;request.dealFacts={...draftFor().dealFacts};}return request;}
function requestError(task){if(task==='translate'&&terminologyController?.busy())return 'Дождитесь загрузки словаря.';try{return requestErrorDetail(task);}catch(error){return error.message;}}
function requestErrorDetail(task){const request=buildTaskRequest(task),docs=docsForTask(task);if(multiTasks.has(task)){if([...state.comparisonIds].some(id=>!state.documents.some(doc=>doc.id===id)))return `${taskName(task)}: часть исходников отсутствует. Отметьте новый набор документов явно.`;if(docs.length<2||docs.length>5)return `${taskName(task)}: отметьте 2–5 документов в наборе для сравнения.`;}else if(docs.length!==1)return `${taskName(task)}: выберите основной договор.`;if(roleTasks.has(task)&&!request.partyRole)return `${taskName(task)}: выберите сторону — покупатель или продавец.`;if(task==='merge'&&!docs.some(doc=>doc.id===request.baseDocumentId))return 'Согласование: явно выберите основу из набора договоров.';if(task==='edit'&&!request.instructions.trim()&&!request.editPlan?.length)return 'Внесение правок: укажите ваши изменения или инструкции по пунктам.';if(request.editPlan?.reduce((sum,entry)=>sum+entry.instructions.length,0)>40000)return 'Инструкции по пунктам превышают 40 000 символов.';if(task==='translate'){if(!request.targetLanguages.length)return 'Выберите язык перевода.';const terms=new Set();let size=0;for(const row of request.glossary){if(!row.source||Object.values(row.translations).some(value=>!value))return 'Заполните исходный термин и перевод на каждый выбранный язык либо удалите пустую строку словаря.';if(terms.has(row.source))return 'Исходный термин в словаре повторяется: '+row.source;if(/__CW_/i.test(row.source+Object.values(row.translations).join('')))return 'Термины не могут содержать служебные обозначения __CW_.';terms.add(row.source);size+=row.source.length+Object.values(row.translations).join('').length;}if(size>12000)return 'Словарь превышает 12 000 символов.';}if(legalTasks.has(task)){if(!request.jurisdiction)return `${taskName(task)}: выберите страну для проверки.`;if(getLegalSource().mode==='local'&&!getLegalSource().configured)return `${taskName(task)}: подключите локальный MCP в карточке «Источник норм».`;const context=currentLegalCache(task);if(!context)return `${taskName(task)}: источник норм для выбранного договора и страны ещё не проверен. Откройте настройки этой задачи.`;if(!context.ready)return `${taskName(task)}: выбранный источник норм недоступен. См. состояние правовой базы.`;}else if(!state.settings.model)return 'Выберите модель в настройках.';if(!legalTasks.has(task)&&state.settings.provider==='openrouter'&&!state.apiKey.trim())return 'Для OpenRouter нужен ключ в памяти этой вкладки.';return '';}
function renderSummary(){const list=$('#run-summary');list.replaceChildren();for(const task of TASKS.filter(item=>state.selectedTasks.has(item.id))){const docs=docsForTask(task.id),names=docs.map(doc=>doc.name).join('; ')||'документы не выбраны';let text=task.name+' — '+names;if(task.id==='translate')text+=' · '+languagesChosen().map(language=>languages[language]).join(' + ');if(task.id==='merge')text+=' · основа: '+(state.documents.find(doc=>doc.id===state.mergeBaseId)?.name||'не выбрана');list.append(element('li','',text));}if(!list.childElementCount)list.append(element('li','muted','Отметьте хотя бы одну задачу.'));$('#original-input-note').hidden=!(state.selectedTasks.has('translate')&&(state.selectedTasks.has('edit')||state.selectedTasks.has('merge')));}
function updateReadiness(){syncLegalScope();const tasks=[...state.selectedTasks],error=tasks.length?tasks.map(requestError).find(Boolean):'Отметьте задачи для запуска.';$('#run-button').disabled=busy()||Boolean(error);$('#run-button').textContent=tasks.length>1?`Поехали · ${tasks.length}`:'Поехали';$('#run-caption').textContent=busy()?'Обработка идёт':error||'Всё готово к запуску';$('#run-hint').textContent=state.settings.provider==='openrouter'&&tasks.some(task=>!legalTasks.has(task))?'Перед отправкой будет отдельное согласие':'Задачи выполняются последовательно; исходники сохраняются';renderAssistant();}

function renderConnection(){const cloud=state.settings.provider==='openrouter',firstOllama=state.settings.provider==='ollama'&&!state.settings.model;$('#connection-button').textContent=firstOllama?'Подключить Ollama':'Настроить подключение';$('#provider-tag').textContent=cloud?'Облако · по вашему согласию':providerName(state.settings.provider);$('#connection-name').textContent=cloud?'OpenRouter · бесплатные модели':state.settings.provider==='openai'?'Локальный OpenAI-совместимый сервис':'Локальная Ollama';$('#connection-model').textContent=state.settings.model||'Модель не выбрана';$('#connection-status').textContent=cloud?(state.apiKey?'Ключ в памяти вкладки. Перед каждым запуском потребуется разрешение отправки.':'Ключ не введён. Он не сохраняется между посещениями.'):'Запросы идут на '+state.settings.baseUrl+'. Подключение проверяется по нажатию «Показать модели».';updateReadiness();factsController?.sync();structureController?.sync();partiesController?.sync();geometryController?.sync();ingestionController?.sync();terminologyController?.sync();localTerminologyController?.sync();renderTranslationContinuation();}
async function connectFromMain(){
  if(busy())return;
  const requestModels=state.settings.provider==='ollama'&&!state.settings.model;
  openSettings();
  if(requestModels)await fetchModels();
}
function openSettings(){if(busy())return;invalidateModelRequest(true);$('#provider').value=state.settings.provider;$('#base-url').value=state.settings.baseUrl;$('#api-key').value=state.apiKey;renderSettingsProvider();renderModelOptions();$('#model-status').textContent='Нажмите «Показать модели», чтобы проверить выбранное подключение.';$('#settings-dialog').showModal();}
function settingsDraftProviderChanged(){
  // A modal draft cannot change the credential bound to the committed connection.
  invalidateModelRequest(true);$('#api-key').value='';
  $('#base-url').value=$('#provider').value===state.settings.provider?state.settings.baseUrl:$('#provider').value==='openai'?'http://127.0.0.1:1234/v1':$('#provider').value==='openrouter'?'https://openrouter.ai/api/v1':'http://127.0.0.1:11434';
  renderSettingsProvider();renderModelOptions(false);$('#model-status').textContent='Нажмите «Показать модели», чтобы проверить выбранное подключение.';
}
function settingsDraftEndpointChanged(){
  // Re-enter a key for a changed endpoint; an old endpoint credential is never copied over.
  invalidateModelRequest(true);$('#api-key').value='';renderModelOptions(false);
  renderOllamaHelp();$('#model-status').textContent='Адрес изменён. Если сервис требует ключ, введите его заново, затем проверьте модели и сохраните подключение.';
}
function renderSettingsProvider(){const provider=$('#provider').value,cloud=provider==='openrouter',compatible=provider==='openai';$('#cloud-settings').hidden=provider==='ollama';$('#api-key-label').textContent=compatible?'Ключ локального сервиса · необязательно':'Ключ OpenRouter';$('#key-help').textContent=compatible?'Ключ остаётся в памяти этой вкладки и передаётся только выбранному сервису на этом компьютере.':'Ключ не сохраняется в IndexedDB и выгрузках. Только бесплатный каталог; при ограничении или ошибке платная модель не подставляется.';$('#ollama-help').hidden=provider!=='ollama';$('#compatible-help').hidden=!compatible;$('#base-url').readOnly=cloud;if(cloud)$('#base-url').value='https://openrouter.ai/api/v1';else if($('#base-url').value==='https://openrouter.ai/api/v1')$('#base-url').value=compatible?'http://127.0.0.1:1234/v1':'http://127.0.0.1:11434';$('#local-permission-note').hidden=cloud;$('#ollama-address-note').hidden=provider!=='ollama';renderOllamaHelp();}
function renderOllamaHelp(){
  $('#ollama-origin').textContent=location.origin;
  $('#ollama-windows-origin').textContent=location.origin;
  $('#ollama-command').textContent=`launchctl setenv OLLAMA_ORIGINS "${location.origin}"`;
  $('#ollama-copy-status').textContent='';
}
async function copyOllamaSetup(kind){
  const text=kind==='mac'?$('#ollama-command').textContent:$('#ollama-origin').textContent;
  try{
    if(!navigator.clipboard?.writeText)throw Error('clipboard unavailable');
    await navigator.clipboard.writeText(text);
    $('#ollama-copy-status').textContent=kind==='mac'?'Команда скопирована обычным текстом.':'Значение origin скопировано обычным текстом, без кавычек и пути страницы.';
  }catch{$('#ollama-copy-status').textContent='Браузер не разрешил копирование. Выделите и скопируйте показанный текст вручную: '+text;}
}

function renderModelOptions(allowSaved=true){const select=$('#model-select');select.replaceChildren(new Option(state.models.length?($('#provider').value==='openrouter'?'Выберите бесплатную модель':'Выберите установленную модель'):'Сначала подключитесь и загрузите список',''));for(const model of state.models)select.add(new Option(model.name&&model.name!==model.id?`${model.name} · ${model.id}`:model.id,model.id));if(allowSaved&&state.settings.provider===$('#provider').value&&state.settings.model&&!state.models.some(model=>model.id===state.settings.model))select.add(new Option(state.settings.model,state.settings.model));select.value=state.settings.provider===$('#provider').value?state.settings.model:'';}
function invalidateModelRequest(clearModels=false){
  modelListEpoch++;modelListRequest?.abort();modelListRequest=null;state.loadingModels=false;$('#list-models').disabled=false;
  if(clearModels)state.models=[];
}
function settingsDraftKeyChanged(){
  invalidateModelRequest(true);renderModelOptions(false);
  $('#model-status').textContent='Ключ в черновике изменён. Нажмите «Показать модели», чтобы проверить это подключение.';
}
async function fetchModels(){
  if(state.loadingModels)return;
  const epoch=++modelListEpoch,controller=new AbortController();modelListRequest=controller;
  const settings={provider:$('#provider').value,baseUrl:$('#base-url').value.trim(),model:'',apiKey:$('#api-key').value.trim()};
  const current=()=>modelListEpoch===epoch&&modelListRequest===controller;
  state.loadingModels=true;$('#list-models').disabled=true;$('#model-status').textContent='Подключаемся и читаем список моделей…';
  try{
    if(settings.provider==='openrouter'&&!settings.apiKey)throw Error('Введите ключ OpenRouter. Запрос отправляется только после нажатия этой кнопки.');
    const models=await listModels(settings,{signal:controller.signal});
    if(!current())return;
    state.models=models;renderModelOptions(false);
    $('#model-status').textContent=models.length?`Найдено моделей: ${models.length}. Выберите нужную.`:'Сервис ответил, но доступных моделей нет. Для Ollama установите модель отдельно.';
  }catch(error){
    if(!current())return;
    $('#model-status').textContent='Не удалось проверить подключение: '+error.message+' Это не доказывает, что Ollama или другой сервис не установлен. Проверьте адрес, разрешение браузера и CORS сервиса. Другой сервис автоматически не используется.';
    if(settings.provider==='ollama'){$('#ollama-help').open=true;renderOllamaHelp();}
  }finally{if(current()){modelListRequest=null;state.loadingModels=false;$('#list-models').disabled=false;}}
}
function saveSettings(){try{const provider=$('#provider').value,model=$('#model-select').value,baseUrl=$('#base-url').value.trim(),apiKey=$('#api-key').value.trim();if(!model)throw Error('Выберите модель из списка.');const normalized=validateSettings({provider,baseUrl,model,...(provider!=='ollama'?{apiKey}: {})});state.settings={provider:normalized.provider,baseUrl:normalized.baseUrl,model:normalized.model};state.apiKey=normalized.provider!=='ollama'?(normalized.apiKey||''):'';rememberConnection();$('#settings-dialog').close();renderConnection();}catch(error){$('#model-status').textContent=error.message;}}

function continuationConnectionError(job,summary){
  const expected=validateSettings(job.request?.settings),current=validateSettings(state.settings);
  if(!expected.model||!current.model)return 'Выберите модель исходного запуска в настройках подключения.';
  if(['provider','baseUrl','model'].some(key=>expected[key]!==current[key]))return 'Подключение отличается от исходного запуска. Явно выберите тот же сервис, адрес и модель в настройках.';
  if(summary.remainingPairs>0&&current.provider==='openrouter'&&!state.apiKey)return 'Введите ключ выбранного OpenRouter в настройках. Он используется только из текущей сессии.';
  return '';
}
function renderTranslationContinuation(){
  const panel=$('#translation-continuation'),job=currentJob();
  panel.hidden=!(job?.task==='translate'&&['failed','cancelled'].includes(job.status));if(panel.hidden)return;
  const action=$('#continue-translation'),legacy=$('#continuation-legacy'),warnings=$('#continuation-warnings');warnings.replaceChildren();
  action.disabled=true;$('#continuation-settings').disabled=busy();legacy.disabled=busy();$('#continuation-legacy-label').hidden=true;
  $('#continuation-summary').textContent='';$('#continuation-status').textContent='';
  const settings=job.request?.settings||{};$('#continuation-connection').textContent=`Исходное подключение: ${providerName(settings.provider)} · ${settings.baseUrl||'адрес не указан'} · ${settings.model||'модель не указана'}. Текущее: ${providerName(state.settings.provider)} · ${state.settings.baseUrl} · ${state.settings.model||'модель не выбрана'}.`;
  try{
    const summary=inspectTranslationContinuation({sourceJob:job}),draft=resultDraft(job);
    $('#continuation-summary').textContent=`Сохранено языковых версий фрагментов: ${summary.readyPairs} из ${summary.totalPairs}; осталось ${summary.remainingPairs}. Полностью переведено фрагментов: ${summary.completeClauses} из ${summary.totalClauses}. Продолжение создаст отдельную обработку по исходникам и настройкам этого запуска.`;
    for(const warning of summary.warnings||[])warnings.append(note(warning,'warning'));
    warnings.append(note('Сохранённые ответы не переводятся повторно. Их наличие и связь с исходником не подтверждают точность смысла.'));
    $('#continuation-legacy-label').hidden=!summary.legacyPairs;legacy.checked=Boolean(draft.allowLegacyContinuation);
    action.textContent=summary.remainingPairs?'Продолжить перевод':'Завершить обработку без модели';
    const error=continuationConnectionError(job,summary)||(summary.legacyPairs&&!draft.allowLegacyContinuation?'Подтвердите использование сохранённых переводов прежнего запуска.':state.jobs.length>=12?'В истории помещается 12 обработок. Скачайте проект и удалите ненужную обработку перед продолжением.':'');
    $('#continuation-status').textContent=error||(summary.remainingPairs?'Будут запрошены только оставшиеся переводы; прежняя обработка сохранится в истории.':'Все языковые версии уже сохранены. Новый запрос модели не нужен.');
    action.disabled=busy()||Boolean(error);
  }catch(error){$('#continuation-status').textContent='Продолжение недоступно: '+error.message;}
}
async function prepareContinuation(){
  if(busy())return;const sourceJob=currentJob();if(!sourceJob)return;showError('');state.preparing=true;setBusyControls();let pending;
  try{
    const summary=inspectTranslationContinuation({sourceJob}),error=continuationConnectionError(sourceJob,summary);if(error)throw Error(error);
    if(state.jobs.length>=12)throw Error('В истории помещается 12 обработок. Скачайте проект и удалите ненужную обработку перед продолжением.');
    const prepared=prepareTranslationContinuation({sourceJob,newJobId:crypto.randomUUID(),confirmed:true,allowLegacy:Boolean(resultDraft(sourceJob).allowLegacyContinuation)});
    pending={requests:[clone(prepared.job.request)],documents:clone(prepared.job.documents),continuation:{job:clone(prepared.job),summary:prepared.summary,sourceJobId:sourceJob.id}};
    if(summary.remainingPairs>0&&state.settings.provider==='openrouter'){
      state.pendingCloudRun=pending;pending=null;const list=$('#consent-summary');list.replaceChildren(element('strong','',state.settings.model));
      list.append(element('p','field-hint','Продолжение перевода: '+sourceJob.documents.map(doc=>doc.name).join('; ')),element('p','field-hint',`Осталось языковых версий: ${summary.remainingPairs}. Для контекста передаётся текст исходного договора; готовые ответы повторно не переводятся.`));
      $('#cloud-consent').checked=false;$('#consent-run').disabled=true;$('#cloud-consent-dialog').showModal();
    }
  }catch(error){showError(error.message);}finally{state.preparing=false;setBusyControls();}
  if(pending)await executeRun(pending);
}

async function prepareRun(){
  if(busy())return;showError('');state.preparing=true;setBusyControls();
  let pending;
  try{
    for(const task of state.selectedTasks)if(legalTasks.has(task))await refreshLegal(task);
    const error=[...state.selectedTasks].map(requestError).find(Boolean);if(error)throw Error(error);
    const requests=TASKS.filter(task=>state.selectedTasks.has(task.id)).map(task=>buildTaskRequest(task.id));if(!requests.length)return;if(state.jobs.length+requests.length>12)throw Error('В истории помещается 12 обработок. Скачайте проект и удалите ненужные обработки перед новым запуском.');
    pending={requests,documents:clone(state.documents)};
    if(requests.some(request=>!legalTasks.has(request.task))&&state.settings.provider==='openrouter'){
      state.pendingCloudRun=pending;pending=null;
      const list=$('#consent-summary');list.replaceChildren(element('strong','',state.settings.model));
      const names=unique(requests.filter(request=>!legalTasks.has(request.task)).flatMap(request=>request.documentIds.map(id=>state.documents.find(doc=>doc.id===id)?.name)));
      list.append(element('p','field-hint','Документы: '+names.join('; ')),element('p','field-hint','Задачи: '+requests.filter(request=>!legalTasks.has(request.task)).map(request=>taskName(request.task)).join(', ')));
      $('#cloud-consent').checked=false;$('#consent-run').disabled=true;$('#cloud-consent-dialog').showModal();
    }
  }catch(error){showError(error.message);}
  finally{state.preparing=false;setBusyControls();}
  if(pending)await executeRun(pending);
}
async function executeRun({requests,documents,continuation}){
  if(busy())return;showError('');
  if(continuation){try{const parent=state.jobs.find(job=>job.id===continuation.sourceJobId);if(!parent)throw Error('Исходная обработка продолжения отсутствует в истории.');const error=continuationConnectionError(parent,continuation.summary);if(error)throw Error(error);}catch(error){showError(error.message);return;}}
  state.controller=new AbortController();
  const controller=state.controller,groupId=crypto.randomUUID(),credential=state.apiKey,startEpoch=state.storageFailureEpoch;
  let storageStopped=false;
  const storageMessage='Запуск остановлен: не удалось сохранить изменения в браузере. Готовые части остаются в этой вкладке; скачайте проект или отчёт.';
  const checkpoint=async()=>{const saved=await persist();if(!saved||state.storageFailureEpoch!==startEpoch){storageStopped=true;controller.abort();return false;}return true;};
  const jobs=continuation?[{...safeData(clone(continuation.job)),progress:{done:continuation.summary.completeClauses,total:continuation.summary.totalClauses,completedPairs:continuation.summary.readyPairs,totalPairs:continuation.summary.totalPairs,message:'Подготовлено продолжение по сохранённым ответам'},group:{id:groupId,position:1,total:1,inputPolicy:'original-documents'}}]:requests.map((request,index)=>({id:crypto.randomUUID(),task:request.task,status:'queued',createdAt:new Date().toISOString(),request:safeData(clone(request)),documents:documents.filter(doc=>request.documentIds.includes(doc.id)),results:[],warnings:[],progress:{done:0,total:1,message:'Ожидание запуска'},group:{id:groupId,position:index+1,total:requests.length,inputPolicy:'original-documents'},...(legalTasks.has(request.task)?{method:'deterministic'}:{})}));
  state.jobs.push(...jobs);state.batchJobIds=jobs.map(job=>job.id);state.viewJobId=jobs[0].id;
  if(continuation)$('#history-note').textContent='Открыта отдельная обработка продолжения. Она использует исходники и настройки прежнего запуска; прежний запуск остаётся в истории.';
  setBusyControls();renderHistory();renderQueue();renderResults();
  try{
    if(!await checkpoint())return;
    for(const job of jobs){
      if(controller.signal.aborted)break;
      job.status='running';job.startedAt=new Date().toISOString();job.progress.message='Подготовка обработки';state.viewJobId=job.id;renderQueue();renderResults();
      const updateRow=result=>{if(!result)return;const position=job.results.findIndex(row=>row.id===result.id);if(position<0)job.results.push(clone(result));else job.results[position]=clone(result);};
      const updateProgress=update=>{if(!update)return;for(const field of ['done','total','completedPairs','totalPairs'])if(typeof update[field]==='number')job.progress[field]=update[field];if(update.message)job.progress.message=update.message;if(update.warnings)job.warnings=unique([...job.warnings,...update.warnings]);};
      try{
        if(!await checkpoint())throw Error(storageMessage);
        let legalContext;
        if(legalTasks.has(job.task)){const source=getLegalSource();job.legalSource={mode:source.mode,...(source.mode==='local'?{baseUrl:source.baseUrl}:{})};legalContext=await loadLegalContext(job.task,job.request.jurisdiction,undefined,{signal:controller.signal});job.legalSource=legalContext.legalSource||job.legalSource;if(!legalContext.ready)throw Error((legalContext.warnings||['Правовой срез недоступен.']).join(' '));}
        if(controller.signal.aborted)throw Error(storageStopped?storageMessage:'Остановлено до запроса модели.');
        const result=await runJob({job,documents:job.documents,request:job.request,signal:controller.signal,legalContext,completeFn:async(settings,messages,options)=>{
          // CompleteFn is reached again for every clause: pending checkpoints must finish first.
          await state.saveChain;if(state.storageFailureEpoch!==startEpoch){storageStopped=true;controller.abort();throw Error(storageMessage);}
          if(controller.signal.aborted)throw Error('Обработка остановлена.');
          return complete({...settings,...(settings.provider!=='ollama'?{apiKey:credential}:{})},messages,options);
        },onCheckpoint:async update=>{
          updateRow(update.result);updateProgress(update.progress);job.translationCheckpoint=clone(update.translationCheckpoint);
          renderQueue();if(state.viewJobId===job.id)renderResults();
          if(!await checkpoint())throw Error(storageMessage);
        },onProgress:update=>{
          updateProgress(update);updateRow(update.result);if(update.method)job.method=update.method;
          renderQueue();if(state.viewJobId===job.id)renderResults();checkpoint();
        }});
        await state.saveChain;if(state.storageFailureEpoch!==startEpoch){storageStopped=true;controller.abort();throw Error(storageMessage);}
        job.results=clone(result.results);job.warnings=unique([...job.warnings,...(result.warnings||[])]);if(result.method)job.method=result.method;if(result.translationCheckpoint)job.translationCheckpoint=clone(result.translationCheckpoint);updateProgress(result.progress);
        job.status=controller.signal.aborted?'cancelled':'completed';job.progress.message=job.status==='completed'?'Обработка завершена':'Обработка остановлена';
      }catch(error){
        if(job.task==='translate'&&error.partial){for(const result of error.partial.results||[])updateRow(result);if(error.partial.translationCheckpoint)job.translationCheckpoint=clone(error.partial.translationCheckpoint);updateProgress(error.partial.progress);if(error.partial.warnings)job.warnings=unique([...job.warnings,...error.partial.warnings]);}
        job.status=storageStopped?'failed':controller.signal.aborted?'cancelled':'failed';job.error=storageStopped?storageMessage:error.message;job.progress.message=storageStopped?storageMessage:controller.signal.aborted?'Остановлено; готовые пункты доступны':'Обработка завершилась с ошибкой';
      }
      finally{job.completedAt=new Date().toISOString();await checkpoint();renderQueue();renderResults();renderHistory();}
    }
  }finally{
    state.controller=null;
    for(const job of jobs.filter(job=>job.status==='queued')){job.status='cancelled';job.completedAt=new Date().toISOString();job.progress.message=storageStopped?storageMessage:'Остановлено до начала обработки';if(storageStopped)job.error=storageMessage;}
    const saved=await persist();renderQueue();renderResults();renderHistory();setBusyControls();
    toast(storageStopped?storageMessage:!saved?'Результаты пока в памяти этой вкладки. Скачайте нужные файлы.':jobs.some(job=>job.status==='failed')?'Запуск завершён с ошибками. Готовые части доступны.':jobs.some(job=>job.status==='cancelled')?'Запуск остановлен. Готовые части сохранены.':'Результаты готовы к проверке.');
  }
}
function renderHistory(){
  const panel=$('#history-panel'),select=$('#history-select');panel.hidden=!state.jobs.length;select.replaceChildren();
  for(const job of [...state.jobs].reverse()){
    const name=job.documents?.map(doc=>doc.name).join('; ')||'Источник не указан';let detail='';
    if(job.task==='translate'){
      const languages=job.request?.targetLanguages||[],documents=job.documents||[];
      let total=0,complete=0;
      for(const document of documents)for(const clause of document.clauses||[]){
        total++;const rows=(job.results||[]).filter(row=>row.documentId===document.id&&row.clauseId===clause.id&&row.source===clause.text);
        if(languages.length&&rows.length===1&&languages.every(language=>rows[0].translations?.some(value=>value.language===language&&typeof value.text==='string'&&(value.tableTranslation||value.text.trim()))))complete++;
      }
      const date=new Date(job.createdAt||job.startedAt||job.completedAt||'');
      const when=Number.isFinite(date.getTime())?date.toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}):`запуск ${state.jobs.indexOf(job)+1}`;
      detail=` · ${complete}/${total} полных фрагментов · ${when}`;
    }
    select.add(new Option(`${taskName(job.task)} · ${name} · ${statusLabels[job.status]||job.status}${detail}`,job.id));
  }
  select.value=state.viewJobId||'';select.disabled=busy();$('#delete-job').disabled=busy()||!currentJob();
}
function jobSourceIds(job){return job.request?.documentIds||job.documents?.map(doc=>doc.id)||[];}
function sameIds(left,right){return left.length===right.length&&left.every(id=>right.includes(id));}
function seedJobDraft(job){
  const ids=jobSourceIds(job),request=job.request||{};
  if(multiTasks.has(job.task)){const draft=multiDraft(ids);draft.instructions[job.task]=request.instructions||'';if(request.partyRole)draft.partyRole=request.partyRole;return;}
  if(ids.length!==1)return;const draft=draftFor(ids[0]);draft.instructions[job.task]=request.instructions||'';
  if(request.partyRole)draft.partyRole=request.partyRole;
  if(legalTasks.has(job.task)){draft.jurisdiction=request.jurisdiction||'';draft.dealFacts={...(request.dealFacts||{})};}
  if(job.task==='translate'){draft.glossary=(request.terminology?.manualGlossary||request.glossary||[]).map(row=>({source:row.source,translations:{...row.translations}}));draft.terminology=request.terminology?clone({corpus:request.terminology.corpus,selections:request.terminology.selections,sourceLanguage:request.terminology.sourceLanguage}):undefined;}
  if(job.task==='edit')draft.editPlan={enabled:Array.isArray(request.editPlan),entries:Object.fromEntries((request.editPlan||[]).map(entry=>[entry.clauseId,entry.instructions]))};
}
function restoreJob(id){
  if(busy())return;const job=state.jobs.find(item=>item.id===id);if(!job)return;
  state.viewJobId=id;state.activeTask=job.task;
  const members=job.group?state.jobs.filter(item=>item.group?.id===job.group.id).sort((a,b)=>a.group.position-b.group.position):[job];
  const firstSingle=members.find(item=>!multiTasks.has(item.task)),firstMulti=members.find(item=>multiTasks.has(item.task));
  const primaryJob=multiTasks.has(job.task)?firstSingle:job,comparisonJob=multiTasks.has(job.task)?job:firstMulti;
  const primaryIds=primaryJob?jobSourceIds(primaryJob):[],primaryId=primaryIds.length===1?primaryIds[0]:null,comparisonIds=comparisonJob?jobSourceIds(comparisonJob):[];
  state.primaryId=state.documents.some(doc=>doc.id===primaryId)?primaryId:null;
  // Keep unavailable IDs visible as a readiness error; do not silently narrow the rerun scope.
  state.comparisonIds=new Set(comparisonIds);
  const compatible=members.filter(item=>multiTasks.has(item.task)?sameIds(jobSourceIds(item),comparisonIds):jobSourceIds(item).length===1&&jobSourceIds(item)[0]===primaryId);
  state.selectedTasks=new Set(compatible.map(item=>item.task));
  for(const member of members)seedJobDraft(member);
  // The viewed job wins when imported members have differing declarations for one scope.
  seedJobDraft(job);
  const translation=compatible.find(item=>item.task==='translate');if(translation)state.languages=[translation.request.targetLanguages?.[0]||'en',translation.request.targetLanguages?.[1]||''];
  state.mergeBaseId=compatible.find(item=>item.task==='merge')?.request.baseDocumentId||'';
  if(job.request?.settings&&!legalTasks.has(job.task)&&!(job.task==='translate'&&['failed','cancelled','interrupted'].includes(job.status))){const settings=job.request.settings;if(settings.provider!==state.settings.provider||settings.baseUrl!==state.settings.baseUrl)state.apiKey='';state.settings={provider:settings.provider,baseUrl:settings.baseUrl,model:settings.model};if(settings.provider==='ollama')state.apiKey='';}
  state.batchJobIds=job.group?members.map(item=>item.id):[];
  const notices=['Открыта сохранённая обработка. Модель автоматически не запускается.'];
  if(job.task==='translate'&&['failed','cancelled','interrupted'].includes(job.status))notices.push('Текущее подключение модели не изменено. Для продолжения нужно явно выбрать подключение исходного запуска.');
  if(members.some(item=>jobSourceIds(item).some(sourceId=>!state.documents.some(doc=>doc.id===sourceId))))notices.push('Некоторые исходники удалены из списка. Результаты содержат свои копии; для повторного запуска выберите доступные источники явно.');
  if(compatible.length<members.length)notices.push('Для повторного запуска задач с другими исходниками выберите соответствующий основной договор или набор для сравнения. Эти задачи сейчас не отмечены; все результаты доступны ниже.');
  if(job.group&&members.length<job.group.total)notices.push(`${job.group.total-members.length} обработок набора не в этой истории.`);
  $('#history-note').textContent=notices.join(' ');$('#language-one').value=state.languages[0];$('#language-two').value=state.languages[1];
  renderDocuments();renderTasks();renderConfiguration();renderSummary();renderConnection();renderQueue();renderResults();
}
function renderQueue(){const jobs=state.batchJobIds.map(id=>state.jobs.find(job=>job.id===id)).filter(Boolean);$('#queue-panel').hidden=!jobs.length;const terminal=jobs.filter(job=>!['queued','running'].includes(job.status)).length;$('#queue-summary').textContent=`Завершено ${terminal} из ${jobs.length}. Каждая задача использует свои выбранные исходники.`;$('#cancel-button').hidden=!state.controller;$('#cancel-button').disabled=!state.controller||state.controller.signal.aborted;$('#queue-jobs').replaceChildren();for(const job of jobs){const row=element('div','queue-job'),select=button(taskName(job.task),'',()=>{state.viewJobId=job.id;renderQueue();renderHistory();renderResults();});select.setAttribute('aria-pressed',String(state.viewJobId===job.id));row.append(select,element('span','',statusLabels[job.status]||job.status));$('#queue-jobs').append(row);}}

export function renderResultText(text){const raw=String(text??''),lines=raw.split(/\r?\n/);const wrapper=element('div','result-text');const first=lines[0]?.match(/^\[Таблица (\d+)\]$/),last=lines.at(-1)?.trim();if(first&&last===`[/Таблица ${first[1]}]`){const rows=[];let cells=null,cell=null,valid=true;for(const line of lines.slice(1,-1)){if(/^\[Строка \d+\]$/.test(line)){if(cells){valid=false;break;}cells=[];cell=null;}else if(line==='[/Строка]'){if(!cells||cells.length!==2){valid=false;break;}rows.push(cells);cells=null;cell=null;}else if(/^\[Столбец [12]\]$/.test(line)){if(!cells||Number(line.match(/\d/)[0])!==cells.length+1){valid=false;break;}cell=[];cells.push(cell);}else if(/^\[(?:Столбец|Строка|\/?Таблица)/.test(line)){valid=false;break;}else if(cell)cell.push(line);else if(line.trim()){valid=false;break;}}if(valid&&rows.length&&!cells){const table=element('table','contract-table'),body=element('tbody');for(const row of rows){const tr=element('tr');for(const value of row)tr.append(element('td','',value.join('\n')));body.append(tr);}table.append(body);wrapper.append(table);return wrapper;}}wrapper.textContent=raw;return wrapper;}
function rowSource(job,result,table=null){const source=element('div','result-column');source.append(element('span','column-label',job.method==='deterministic'?'Исходный договор':'Оригинал'));if(job.method==='deterministic')source.append(element('p','field-hint','Сведения для правил введены вручную; их соответствие тексту не подтверждено.'));source.append(table?renderTableValues(document,table):renderResultText(result.source||''));return source;}
function effectiveTranslations(job,row){try{return reviewedTranslations(job,row);}catch(error){showError('Не удалось проверить сохранённый перевод: '+error.message);return [];}}
function appendSources(card,job,row){const positions=row.negotiation?.sourcePositions||[];if(positions.length){const details=element('details','source-positions');details.append(element('summary','',`Исходные позиции сторон · ${positions.length}`));for(const position of positions){details.append(element('strong','',`${position.documentName||position.documentId} · пункт ${position.number||position.clauseId}`),element('blockquote','',position.text));}card.append(details);}const findings=row.negotiation?.contextFindings||[],context=row.negotiation?.contextSourcePositions||[];if(findings.length){const details=element('details','source-positions');details.append(element('summary','','Вопросы по контексту договора'),element('p','field-hint','Цитаты позволяют проверить источник. Они сами по себе не подтверждают интерпретацию модели.'));for(const finding of findings){const item=element('div','context-finding');item.append(element('p','',finding.text));for(const evidence of finding.evidence||[]){const position=context.find(p=>p.documentId===evidence.documentId&&p.clauseId===evidence.clauseId);item.append(element('p','field-hint',`${position?.documentName||evidence.documentId} · пункт ${position?.number||evidence.clauseId}`),element('blockquote','',evidence.quote));}details.append(item);}card.append(details);}if(row.citations?.length){const details=element('details','source-positions');details.append(element('summary','','Нормы и источники'));for(const citation of row.citations){let heading=element('strong','',citation.title||citation.id||'Источник');const url=citation.url||citation.source?.url;try{if(url&&['https:','http:'].includes(new URL(url).protocol)){heading=element('a','',citation.title||citation.id||'Источник');heading.href=url;heading.target='_blank';heading.rel='noreferrer noopener';}}catch{}details.append(heading);if(citation.provision)details.append(element('p','field-hint',citation.provision));if(citation.quote)details.append(element('blockquote','',citation.quote));}card.append(details);}}
function appendChanges(card,changes){if(!changes?.length)return;const details=element('details','source-positions');details.append(element('summary','',`Изменения · ${changes.length}`));for(const change of changes){details.append(element('p','field-hint','Было'),renderResultText(change.before??''),element('p','field-hint','Предложено'),renderResultText(change.after||'[Удаление]'));if(change.reason)details.append(element('p','field-hint',change.reason));}card.append(details);}
function displayRows(job){const rows=[...(job.results||[])];if(job.task==='edit'&&['failed','cancelled'].includes(job.status)){for(const doc of job.documents||[])for(const clause of doc.clauses||[])if(!rows.some(row=>row.documentId===doc.id&&row.clauseId===clause.id))rows.push({id:'unprocessed:'+clause.id,documentId:doc.id,clauseId:clause.id,number:clause.number,source:clause.text,proposedText:clause.text,method:'unprocessed',warnings:['Модель не обработала этот пункт — показан оригинал.']});}return rows;}
function renderResults(){renderAssistant();const job=currentJob();$('#results-section').hidden=!job;renderPacketActions();handoffController?.sync();if(!job)return;const draft=resultDraft(job),rows=displayRows(job);$('#results-heading').textContent=taskName(job.task);const model=job.method==='deterministic'?'Проверка по правилам · сведения из формы':`${providerName(job.request?.settings?.provider)} · ${job.request?.settings?.model||'модель не указана'}`;$('#results-meta').textContent=`${model} · ${job.documents?.map(doc=>doc.name).join('; ')||''}`;$('#progress-label').textContent=job.progress?.message||statusLabels[job.status];$('#progress-count').textContent=`${job.progress?.done||0} / ${job.progress?.total||1}`+(Number.isFinite(job.progress?.completedPairs)&&Number.isFinite(job.progress?.totalPairs)?` · языковых версий ${job.progress.completedPairs} / ${job.progress.totalPairs}`:'');$('#job-progress').max=job.progress?.total||1;$('#job-progress').value=job.progress?.done||0;const notices=$('#job-notices');notices.replaceChildren();if(job.legalSource){const source=job.legalSource;notices.append(note((source.mode==='local'?'Источник норм: локальный MCP · '+source.baseUrl:'Источник норм: опубликованный снимок')+(source.corpusVersion?' · '+source.corpusVersion:'')+(source.verifiedAt?' · проверен '+source.verifiedAt:'')));}if(job.error)notices.append(note(job.error,'error'));if(['failed','cancelled'].includes(job.status))notices.append(note('Обработка не завершена полностью. Готовые пункты доступны в отчёте; исходный статус сохранён.','warning'));if(experimentalTasks.has(job.task))notices.append(note('Экспериментальный черновик: проверяйте выводы и формулировки по исходникам.'));for(const warning of unique(job.warnings||[]))notices.append(note(warning,'warning'));const list=$('#result-list');list.replaceChildren();if(!rows.length)list.append(note(job.status==='running'?'Ожидаем первый готовый пункт. Модель может готовить ответ некоторое время.':'Готовых пунктов пока нет.'));for(const row of rows){const card=element('article','result-card'),head=element('div','result-card-header');head.append(element('strong','',row.negotiation?.kind==='addition'?'Предлагаемый дополнительный пункт':`Пункт ${row.number||row.clauseNumber||row.clauseId||''}`),element('span','',row.method==='unprocessed'?'Не обработан':row.negotiation?.status==='unresolved'?'Есть нерешённые вопросы':row.method==='preserved'?'Сохранён оригинал':'Для проверки'));card.append(head);let table=null;if(row.translations?.some(t=>t.tableTranslation)){try{const source=job.documents.find(d=>d.id===row.documentId);table=readTableContent(source,row.clauseId);}catch(error){card.append(note('Таблица не прошла проверку: '+error.message,'error'));list.append(card);continue;}}const columns=element('div','result-columns'+(table?' table-result-columns':''));columns.append(rowSource(job,row,table));if(job.task==='translate'){const translations=effectiveTranslations(job,row);if(translations.length===2)columns.classList.add('three');for(const translation of translations){const column=element('div','result-column');column.append(element('span','column-label',languages[translation.language]||translation.language),table?renderTableValues(document,table,translation.tableTranslation?.cells,translation.tableReviewDiagnostics||[]):renderResultText(translation.text));if(translation.operatorEdited)column.append(element('p','field-hint','Сохранена редакторская правка'));if(job.status==='completed'&&table){const key=JSON.stringify([row.id,translation.language]),savedReason=job.translationReview?.overrides.find(entry=>entry.resultId===row.id&&entry.language===translation.language)?.reason||'';column.append(renderTableTranslationEditor({dom:document,snapshot:table,cells:translation.tableTranslation.cells,originalCells:row.translations.find(t=>t.language===translation.language)?.tableTranslation?.cells,draft:draft.translations.get(key),savedReason,idPrefix:'translation-'+row.id+'-'+translation.language,disabled:busy(),onChange:value=>{if(value)draft.translations.set(key,{resultId:row.id,language:translation.language,...value});else draft.translations.delete(key);updateExportControls();}}));}else if(job.status==='completed'){const details=element('details','translation-editor'),key=JSON.stringify([row.id,translation.language]);details.append(element('summary','','Исправить перевод'));const label=element('label','',`Редакция перевода · ${languages[translation.language]||translation.language}`),textarea=element('textarea');textarea.id='translation-'+row.id+'-'+translation.language;label.htmlFor=textarea.id;textarea.value=draft.translations.get(key)?.text??translation.text;textarea.maxLength=40000;textarea.disabled=busy();const reasonLabel=element('label','','Причина исправления · необязательно'),reason=element('textarea');reason.id=textarea.id+'-reason';reasonLabel.htmlFor=reason.id;reason.rows=2;reason.maxLength=1000;reason.disabled=busy();const savedReason=job.translationReview?.overrides.find(entry=>entry.resultId===row.id&&entry.language===translation.language)?.reason||'';reason.value=draft.translations.get(key)?.reason??savedReason;
const update=()=>{if(textarea.value===translation.text&&reason.value===savedReason)draft.translations.delete(key);else draft.translations.set(key,{resultId:row.id,language:translation.language,text:textarea.value,reason:reason.value});updateExportControls();};textarea.addEventListener('input',update);reason.addEventListener('input',update);
details.append(label,textarea,reasonLabel,reason,element('p','field-hint','Правка применяется к выгрузке только после сохранения. Структурные обозначения таблиц нужно сохранить.'));const original=element('details','model-original');original.append(element('summary','','Первоначальный ответ модели'),renderResultText(row.translations.find(item=>item.language===translation.language)?.text||''));details.append(original);column.append(details);}columns.append(column);}}else{const right=element('div','result-column');right.append(element('span','column-label',job.method==='deterministic'?'Условный результат проверки по правилам':typeof row.proposedText==='string'?'Предлагаемая редакция':'Разбор'));right.append(renderResultText(row.proposedText??row.output??row.text??''));columns.append(right);}card.append(columns);const notes=unique([...(row.warnings||[]),...(row.missingFacts||[]),...(row.negotiation?.unresolved||[])].filter(item=>typeof item==='string'&&!(row.negotiation?.contextFindings||[]).some(finding=>finding.text===item)));if(row.negotiation?.tradeoff)notes.unshift(row.negotiation.tradeoff);if(notes.length){const box=element('div','result-notes');for(const text of unique(notes))box.append(element('p','change-note',text));card.append(box);}appendChanges(card,row.changes);appendSources(card,job,row);if(['edit','merge'].includes(job.task)&&typeof row.proposedText==='string'&&(job.task!=='merge'||row.negotiation)){const editor=element('div','result-editor'),label=element('label','','Редакция пункта для следующего шага'),textarea=element('textarea');textarea.id='proposal-'+row.id;label.htmlFor=textarea.id;textarea.maxLength=20000;textarea.value=draft.texts.get(row.id)??row.proposedText;textarea.disabled=busy()||['queued','running'].includes(job.status);textarea.addEventListener('input',()=>{if(textarea.value===row.proposedText)draft.texts.delete(row.id);else draft.texts.set(row.id,textarea.value);updateExportControls();});const choice=element('label','check-line'),check=element('input');check.type='checkbox';check.checked=draft.accepted.has(row.id);check.disabled=textarea.disabled;check.addEventListener('change',()=>{if(check.checked)draft.accepted.add(row.id);else draft.accepted.delete(row.id);updateExportControls();});choice.append(check,document.createTextNode(row.negotiation?.kind==='addition'?'Включить этот дополнительный пункт':'Принять эту редакцию пункта'));editor.append(label,textarea,choice);card.append(editor);}list.append(card);}$('#include-unprocessed').checked=draft.includeUnprocessed;updateExportControls();}
function translationComplete(job){if(job?.task!=='translate'||job.status!=='completed'||job.documents?.length!==1)return false;const langs=job.request?.targetLanguages||[];return langs.length>0&&job.documents[0].clauses.every(clause=>{const matching=job.results.filter(row=>row.documentId===job.documents[0].id&&row.clauseId===clause.id&&row.source===clause.text);return matching.length===1&&langs.every(language=>effectiveTranslations(job,matching[0]).some(value=>value.language===language&&!value.tableReviewDiagnostics?.length&&typeof value.text==='string'&&(value.tableTranslation||value.text.trim())));})&&job.results.length===job.documents[0].clauses.length;}
function structuredMerge(job){return job?.task==='merge'&&job.results?.length>0&&job.results.every(row=>row.negotiation&&typeof row.proposedText==='string');}
function updateExportControls(){renderAssistant();renderTranslationContinuation();const job=currentJob();if(!job)return;const draft=resultDraft(job),dirty=dirtyTranslations(job),active=['queued','running'].includes(job.status);$('#export-report').disabled=busy()||!job.results.length||dirty;$('#contract-export').hidden=job.task!=='translate';const complete=translationComplete(job),archiveReview=job.task==='translate'&&job.results.some(row=>effectiveTranslations(job,row).some(value=>value.tableReviewDiagnostics?.length));$('#contract-composition').textContent='Исходный текст + '+(job.request?.targetLanguages||[]).map(language=>languages[language]||language).join(' + ');$('#contract-export-hint').textContent=dirty?'Сначала сохраните исправления перевода.':archiveReview?'Исправьте отмеченные ячейки сохранённого перевода. Исходный ответ и отчёт доступны; чистовая выгрузка пока недоступна.':complete?'Полный текст по пунктам. Это рабочая версия для проверки и согласования.':'Сборка договора доступна после полного перевода всех исходных пунктов на выбранные языки.';$('#export-contract').disabled=busy()||!complete||dirty;$('#export-contract-txt').disabled=$('#export-contract').disabled;$('#translation-toolbar').hidden=job.task!=='translate'||job.status!=='completed';$('#save-translation').disabled=busy()||!dirty;$('#translation-review-status').textContent=dirty?`Несохранённых переводов: ${draft.translations.size}. Выгрузка временно недоступна.`:job.translationReview?`Сохранена редакторская версия ${job.translationReview.version}. Исходные ответы модели остаются в истории.`:'Исправления можно внести в раскрывающемся редакторе под каждым переводом.';const partial=job.task==='edit'&&['failed','cancelled'].includes(job.status);$('#revision-toolbar').hidden=!(job.task==='edit'||structuredMerge(job));$('#partial-originals-label').hidden=!partial;$('#include-unprocessed').disabled=busy();const missing=partial?displayRows(job).filter(row=>row.method==='unprocessed').length:0;$('#revision-help').textContent=partial?`Обработка не завершена. Необработанных пунктов: ${missing}. Для сборки явно включите их исходный текст; отдельные исправления можно внести вручную.`:job.task==='merge'?'Выберите предложения по базовым пунктам и добавления. Нерешённые вопросы остаются вопросами; принятие текста не подтверждает согласия другой стороны.':'Отметьте нужные редакции. Ручное изменение текста само по себе не выбирает пункт.';$('#assemble-revision').disabled=busy()||active||!(job.status==='completed'||partial&&draft.includeUnprocessed);}
async function saveTranslation(){const job=currentJob();if(!job||busy())return;try{const draft=resultDraft(job),review=applyTranslationReview(job,{expectedVersion:job.translationReview?.version||0,operator:$('#review-operator').value.trim(),overrides:[...draft.translations.values()]});const replacement={...job,translationReview:review};state.jobs[state.jobs.findIndex(item=>item.id===job.id)]=replacement;draft.translations.clear();const saved=await persist();renderResults();toast(saved?'Исправления перевода сохранены.':'Исправления доступны только в этой вкладке. Скачайте результат: сохранение браузера не удалось.');}catch(error){showError(error.message);}}
async function assembleRevision(){const job=currentJob();if(!job||busy())return;try{const draft=resultDraft(job),accepted=[...draft.accepted],overrides=Object.fromEntries([...draft.texts].filter(([id])=>draft.accepted.has(id)));const document=deriveRevision(job,accepted,overrides,{includeUnprocessedOriginals:draft.includeUnprocessed});const saved=await addDocument(document);draft.accepted.clear();draft.texts.clear();draft.includeUnprocessed=false;state.selectedTasks=new Set(['translate']);state.activeTask='translate';draftFor(document.id).instructions.translate='';renderTasks();renderConfiguration();renderSummary();toast(saved?'Новая редакция сохранена. Теперь можно перевести её отдельным запуском.':'Новая редакция доступна только в этой вкладке. Сохранение браузера не удалось.');$('#documents-heading').scrollIntoView({behavior:'smooth',block:'start'});}catch(error){showError(error.message);}}
async function download(format,layout){const job=currentJob();if(!job||busy())return;try{if(dirtyTranslations(job))throw Error('Сначала сохраните исправления перевода.');if(layout==='contract'&&!translationComplete(job))throw Error('Для сборки договора нужен полный завершённый перевод.');const result=await exportJob(safeData(job),format,layout);downloadBlob(result.blob,result.filename);toast(layout==='contract'?'Файл договора подготовлен.':'Отчёт подготовлен.');}catch(error){showError(error.message);}}
async function downloadSavedSourceDocument(documentId,format){
  if(busy())return;const source=state.documents.find(doc=>doc.id===documentId);if(!source||!['party-replacement','table-geometry-review'].includes(source.provenance?.kind)){showError('Сохранённая редакция не найдена.');return;}
  state.partiesBusy=true;showError('');setBusyControls();
  try{const file=await exportSourceDocument(clone(source),format);downloadBlob(file.blob,file.filename);toast('Файл сохранённой редакции подготовлен.');}catch(error){showError(error.message);}finally{state.partiesBusy=false;setBusyControls();}
}
function downloadBlob(blob,filename){const url=URL.createObjectURL(blob),link=element('a');link.href=url;link.download=filename;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}

function events(){$('#continue-translation').addEventListener('click',prepareContinuation);$('#continuation-settings').addEventListener('click',()=>{if(!busy())openSettings();});$('#continuation-legacy').addEventListener('change',()=>{const job=currentJob();if(job)resultDraft(job).allowLegacyContinuation=$('#continuation-legacy').checked;renderTranslationContinuation();});$('#legal-source-mode').addEventListener('change',()=>changeLegalSource($('#legal-source-mode').value));$('#legal-bridge-url').addEventListener('input',()=>{if(busy())return;$('#legal-bridge-token').value='';invalidateLegalConnection();});$('#legal-bridge-token').addEventListener('input',invalidateLegalConnection);$('#legal-bridge-connect').addEventListener('click',connectLegalSource);$('#legal-bridge-disconnect').addEventListener('click',()=>changeLegalSource('published'));for(const dialog of all('dialog'))for(const control of dialog.querySelectorAll('[data-close]'))control.addEventListener('click',()=>dialog.close());$('#help-button').addEventListener('click',()=>$('#help-dialog').showModal());$('#settings-button').addEventListener('click',openSettings);$('#connection-button').addEventListener('click',connectFromMain);$('#provider').addEventListener('change',settingsDraftProviderChanged);$('#base-url').addEventListener('input',settingsDraftEndpointChanged);$('#settings-dialog').addEventListener('close',()=>{invalidateModelRequest();$('#api-key').value='';});$('#api-key').addEventListener('input',settingsDraftKeyChanged);$('#list-models').addEventListener('click',fetchModels);$('#copy-ollama-command').addEventListener('click',()=>copyOllamaSetup('mac'));$('#copy-ollama-origin').addEventListener('click',()=>copyOllamaSetup('origin'));$('#save-settings').addEventListener('click',saveSettings);$('#forget-key').addEventListener('click',()=>{invalidateModelRequest(true);renderModelOptions(false);state.apiKey='';$('#api-key').value='';state.pendingCloudRun=null;if(state.controller&&state.settings.provider!=='ollama')state.controller.abort();renderConnection();toast('Ключ удалён из памяти вкладки.');});$('#file-input').addEventListener('change',event=>importFiles([...event.target.files]));for(const type of ['dragenter','dragover'])$('#dropzone').addEventListener(type,event=>{event.preventDefault();if(!busy())$('#dropzone').classList.add('dragover');});for(const type of ['dragleave','drop'])$('#dropzone').addEventListener(type,event=>{event.preventDefault();$('#dropzone').classList.remove('dragover');});$('#dropzone').addEventListener('drop',event=>{if(!busy())importFiles([...event.dataTransfer.files]);});$('#paste-button').addEventListener('click',()=>$('#paste-dialog').showModal());$('#add-pasted').addEventListener('click',async()=>{if(!$('#paste-text').value.trim()){showError('Вставьте текст договора.');return;}const file=new File([$('#paste-text').value],$('#paste-name').value.trim()||'Мой договор.txt',{type:'text/plain'});$('#paste-dialog').close();await importFiles([file]);});$('#sample-button').addEventListener('click',()=>importFiles([new File(['1. Учебный договор. Покупатель приобретает у Продавца 100 клапанов по цене 100 USD за единицу. Цена партии — 10 000 USD.\n\n2. Покупатель перечисляет 30% авансом в течение 5 календарных дней после подписания договора обеими Сторонами. Остаток 70% — после приёмки всей партии.\n\n3. Поставка всей партии — в течение 30 календарных дней после получения аванса. Частичная поставка требует предварительного письменного согласия Покупателя.\n\n4. Базис Incoterms, место поставки, применимое право и суд не согласованы.'], 'Учебный пример.txt',{type:'text/plain'})]));$('#language-one').addEventListener('change',()=>{state.languages[0]=$('#language-one').value;if(state.languages[1]===state.languages[0]){state.languages[1]='';$('#language-two').value='';}renderGlossary();renderSummary();updateReadiness();});$('#language-two').addEventListener('change',()=>{if($('#language-two').value===$('#language-one').value){$('#language-two').value='';toast('Для второго перевода выберите другой язык.');}state.languages[1]=$('#language-two').value;renderGlossary();renderSummary();updateReadiness();});$('#party-role').addEventListener('change',()=>setPartyRole('primary',$('#party-role').value));$('#comparison-party-role').addEventListener('change',()=>setPartyRole('comparison',$('#comparison-party-role').value));$('#jurisdiction').addEventListener('change',()=>{draftFor().jurisdiction=$('#jurisdiction').value;refreshLegal(state.activeTask);});$('#merge-base').addEventListener('change',()=>{state.mergeBaseId=$('#merge-base').value;renderSummary();updateReadiness();});$('#instructions').addEventListener('input',()=>{activeDraft().instructions[state.activeTask]=$('#instructions').value;updateReadiness();});$('#glossary-add').addEventListener('click',()=>{draftFor().glossary.push({source:'',translations:{}});renderGlossary();});$('#edit-plan-enabled').addEventListener('change',()=>{draftFor().editPlan.enabled=$('#edit-plan-enabled').checked;renderEditPlan();updateReadiness();});$('#run-button').addEventListener('click',()=>prepareRun().catch(error=>showError(error.message)));$('#cloud-consent').addEventListener('change',()=>{$('#consent-run').disabled=!$('#cloud-consent').checked;});$('#cloud-consent-dialog').addEventListener('close',()=>{state.pendingCloudRun=null;setBusyControls();});$('#consent-run').addEventListener('click',()=>{if(!$('#cloud-consent').checked||!state.pendingCloudRun)return;const pending=state.pendingCloudRun;state.pendingCloudRun=null;$('#cloud-consent-dialog').close();executeRun(pending).catch(error=>showError(error.message));});$('#cancel-button').addEventListener('click',()=>{state.controller?.abort();setBusyControls();renderQueue();});$('#history-select').addEventListener('change',()=>restoreJob($('#history-select').value));$('#delete-job').addEventListener('click',async()=>{if(busy()||!currentJob())return;const id=state.viewJobId;state.jobs=state.jobs.filter(job=>job.id!==id);state.resultDrafts.delete(id);state.batchJobIds=state.batchJobIds.filter(jobId=>jobId!==id);state.viewJobId=state.jobs.at(-1)?.id||null;const saved=await persist();renderHistory();renderQueue();renderResults();toast(saved?'Обработка удалена. Исходные документы сохранены.':'Обработка убрана из этой вкладки; изменение не удалось сохранить.');});$('#include-unprocessed').addEventListener('change',()=>{const job=currentJob();if(job)resultDraft(job).includeUnprocessed=$('#include-unprocessed').checked;updateExportControls();});$('#assemble-revision').addEventListener('click',assembleRevision);$('#save-translation').addEventListener('click',saveTranslation);$('#export-report').addEventListener('click',()=>download($('#export-format').value,'review'));$('#export-contract').addEventListener('click',()=>download('docx','contract'));$('#export-contract-txt').addEventListener('click',()=>download('txt','contract'));$('#clear-workspace').addEventListener('click',()=>{if(!busy())$('#clear-dialog').showModal();});$('#confirm-clear').addEventListener('click',clearCurrentWorkspace);window.addEventListener('beforeunload',event=>{if(busy()||packetController?.dirty()||packetController?.busy()||partiesController?.dirty()||geometryController?.dirty()||state.storageError||[...state.resultDrafts.values()].some(draft=>draft.translations.size||draft.texts.size)){event.preventDefault();event.returnValue='';}});}
export function recoverInterruptedJob(job){if(!['queued','running','interrupted','stopping'].includes(job.status))return false;job.status='failed';job.error='Вкладка была закрыта до завершения. Готовые пункты сохранены; автоматического повторного обращения к модели нет.';job.completedAt=new Date().toISOString();job.progress={...job.progress,message:'Восстановлена прерванная обработка'};return true;}
async function initialize(){restoreConnection();for(const [code,name] of Object.entries(languages))$('#language-one').add(new Option(name,code));$('#language-two').add(new Option('Без второго языка',''));for(const [code,name] of Object.entries(languages))$('#language-two').add(new Option(name,code));$('#language-one').value='en';$('#language-two').value='';events();projectEvents();renderLegalSource();terminologyController=mountTerminologyPanel({container:$('#terminology-panel-root'),getDraft:draftFor,getTargets:languagesChosen,isBusy:busy,onChange:()=>updateReadiness(),onBusyChange:()=>{updateReadiness();localTerminologyController?.sync();},onError:error=>showError(error.message||String(error))});localTerminologyController=mountLocalTerminology({container:$('#terminology-local-root'),isBusy:()=>busy()||Boolean(terminologyController?.busy()),setBusy:value=>{state.terminologyBusy=value;setBusyControls();},onCorpus:corpus=>terminologyController.setCorpus(corpus),onError:showError});ingestionController=mountIngestionPanel({container:$('#ingestion-panel-root'),isBusy:busy,setBusy:value=>{state.ingestionBusy=value;setBusyControls();},onError:showError});packetController=mountPackets({getDocuments:()=>state.documents,getPackets:()=>state.packets,savePackets,onError:error=>showError(error.message||String(error))});handoffController=mountHandoff({container:$('#handoff-actions'),getJob:currentJob,isBusy:busy,onError:showError});factsController=mountFactsPanel({container:$('#facts-panel-root'),getDocument:primary,getSettings:()=>({...state.settings,apiKey:state.apiKey}),isBusy:busy,setBusy:value=>{state.factsBusy=value;setBusyControls();},onApply:applySuggestedFacts,onError:showError});structureController=mountStructurePanel({container:$('#structure-panel-root'),getDocument:primary,getSettings:()=>({...state.settings,apiKey:state.apiKey}),isBusy:busy,setBusy:value=>{state.structureBusy=value;setBusyControls();},analyze:input=>analyzeStructuredContract({...input,completeFn:complete}),apply:materializeStructuredContract,onPrepared:document=>addDocument(document),onError:showError});partiesController=mountPartiesPanel({container:$('#parties-panel-root'),getDocument:primary,getSettings:()=>({...state.settings,apiKey:state.apiKey}),isBusy:busy,setBusy:value=>{state.partiesBusy=value;setBusyControls();},extract:input=>extractContractParties({...input,completeFn:complete}),plan:planPartyReplacement,apply:applyPartyReplacement,onPrepared:document=>addDocument(document),onExport:async(document,format)=>{const file=await exportSourceDocument(document,format);downloadBlob(file.blob,file.filename);},fieldLabels:PARTY_FIELDS,onError:showError});geometryController=mountTableGeometryPanel({container:$('#table-geometry-panel-root'),getDocument:primary,isBusy:busy,onBusyChange:value=>{state.geometryBusy=value;setBusyControls();},onCreated:document=>addDocument(document),onError:error=>showError(error.message||String(error)),onViewSource:async(document,clauseId)=>{const original=await geometryOriginalDocument(document,clauseId);if(primary()?.id!==document.id)throw Error('Выбран другой документ. Откройте его исходник.');await ingestionController.inspectDocument(original);}});const legalInfo=legalSnapshotInfo();$('#legal-status').textContent=`Срез ${legalInfo.snapshotAsOf} · ${legalInfo.normCount} норм. Проверка актуальности до ${legalInfo.reviewDue}. ${legalInfo.scope||''}`;renderTasks();renderDocuments();renderConfiguration();renderSummary();renderConnection();try{const saved=await loadWorkspace();state.documents=Array.isArray(saved.documents)?saved.documents:[];state.jobs=Array.isArray(saved.jobs)?saved.jobs:[];state.packets=Array.isArray(saved.packets)?saved.packets:[];packetController.sync();let recovered=false;for(const job of state.jobs)if(recoverInterruptedJob(job))recovered=true;if(state.jobs.length)restoreJob(state.jobs.at(-1).id);else{state.primaryId=state.documents[0]?.id||null;renderDocuments();renderConfiguration();renderSummary();}renderHistory();if(recovered)await persist();}catch(error){setStorageError(error.message);}setBusyControls();}
initialize().catch(error=>showError('Не удалось открыть рабочее место: '+error.message));
