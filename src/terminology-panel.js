// Browser-only chooser. Markdown remains the lexical source; loading never selects a card.
import {buildTerminologyCorpus, validateTerminologyCorpus, selectTerminology} from '../core/terminology-corpus.js';

const clone = value => structuredClone(value);
const bindCard = card => ({id:card.id,version:card.version,cardSha256:card.source.sha256,domain:card.content.domain,meaning:card.kind==='terminology-term'?card.content.meaning:card.content.purpose});
const canonicalLanguage = value => {try{return Intl.getCanonicalLocales(value)[0]||'';}catch{return '';}};
const fail = message => {throw new Error(message);};
const FILE_LIMIT = 64 * 1024 * 1024;

/** getDraft must return the stable, mutable draft for the exact current document.
 * Only draft.terminology is changed. onChange(terminology, draft) lets the host
 * persist/update readiness; sync/reset themselves never alter any draft.
 * onBusyChange only notifies the host to refresh run readiness. Do not include
 * this panel's busy() in isBusy(): that callback represents other host work.
 * setCorpus accepts a validated snapshot from a later explicit local MCP action.
 */
export function mountTerminologyPanel({container,getDraft,getTargets=()=>[],isBusy=()=>false,onChange=()=>{},onBusyChange=()=>{},onError=()=>{}}){
  if(!container||typeof getDraft!=='function')throw TypeError('Нужны контейнер и черновик выбранного договора.');
  const dom=container.ownerDocument||globalThis.document;
  const el=(tag,text,cls)=>{const node=dom.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
  const button=(id,text)=>{const node=el('button',text,'button quiet');node.id=id;node.type='button';return node;};
  const choose=button('terminology-choose','Выбрать карточки словаря'),clear=button('terminology-clear','Снять все отметки');
  const fileInput=el('input');fileInput.id='terminology-files';fileInput.type='file';fileInput.accept='.md,.json';fileInput.multiple=true;fileInput.hidden=true;fileInput.setAttribute('aria-label','Markdown-карточки или JSON-снимок словаря');
  const actions=el('div',undefined,'structure-actions');actions.append(choose,clear,fileInput);
  const languageLabel=el('label','Исходный язык терминов','field'),sourceLanguage=el('select');sourceLanguage.id='terminology-source-language';languageLabel.htmlFor=sourceLanguage.id;languageLabel.append(sourceLanguage);
  const targetsLabel=el('p','','field-hint'),status=el('p','','field-hint'),errorBox=el('p','','notice error'),validationBox=el('p','','notice warning'),cards=el('div'),conflicts=el('div');
  status.id='terminology-status';status.setAttribute('role','status');errorBox.id='terminology-error';errorBox.setAttribute('role','alert');validationBox.id='terminology-validation';validationBox.setAttribute('role','status');cards.id='terminology-cards';conflicts.id='terminology-conflicts';targetsLabel.id='terminology-targets';
  container.append(el('h3','Словарь перевода'),el('p','Выберите Markdown-карточки из Obsidian или JSON-снимок. Сначала проверьте область, смысл и переводы, затем отметьте нужные карточки для этого договора.','field-hint'),el('p','Карточки редактируются в Obsidian. После изменения загрузите их заново: прежние отметки будут сняты. Статус ready задан в карточке и не подтверждает правильность перевода.','field-hint'),actions,languageLabel,targetsLabel,status,errorBox,validationBox,conflicts,cards);
  let currentDraft=null,epoch=0,operation=null,error='',notice='',cardControls=[];
  const draft=()=>getDraft()||null;
  const locked=()=>!!operation||isBusy();
  const state=()=>draft()?.terminology;
  function report(cause){error=String(cause?.message||cause||'Словарь не загружен.');onError(cause instanceof Error?cause:new Error(error));}
  function notify(ref){onChange(ref.terminology,ref);}
  function validate(){
    const value=state();if(!value)return null;
    if(!Array.isArray(value.selections))fail('Не сохранён явный список выбранных карточек. Загрузите словарь заново.');
    return selectTerminology({corpus:value.corpus,selections:value.selections,sourceLanguage:value.sourceLanguage||undefined,targetLanguages:getTargets()});
  }
  function cardReason(card,value){
    if(card.status!=='ready')return 'Черновик: сначала заполните карточку и явно измените её статус в Markdown.';
    if(card.kind==='terminology-reference')return '';
    if(!value.sourceLanguage)return 'Выберите исходный язык терминов.';
    if(canonicalLanguage(value.sourceLanguage)!==card.content.sourceLanguage)return 'Исходный язык карточки: '+card.content.sourceLanguage+'.';
    const targets=getTargets();if(!Array.isArray(targets)||!targets.length)return 'Выберите языки перевода в настройках задачи.';
    const missing=targets.filter(tag=>!card.content.translations.some(item=>item.language===canonicalLanguage(tag)));
    return missing.length?'Нет точного перевода для: '+missing.join(', ')+'. Языковые варианты автоматически не подставляются.':'';
  }
  function updateControls(){
    const ref=draft(),value=ref?.terminology,disabled=locked()||!ref;
    choose.disabled=disabled;fileInput.disabled=disabled;sourceLanguage.disabled=disabled||!value?.corpus;clear.disabled=disabled||!value?.selections?.length;
    targetsLabel.textContent='Языки перевода: '+(getTargets()?.join(', ')||'ещё не выбраны')+'. Метки zh и zh-Hans различаются.';
    for(const row of cardControls){const reason=cardReason(row.card,value),selected=!!value?.selections?.some(item=>item.id===row.card.id);row.input.checked=selected;row.input.disabled=disabled||row.card.status!=='ready'||(!selected&&!!reason);row.reason.textContent=reason;row.reason.hidden=!reason;}
    errorBox.textContent=error;errorBox.hidden=!error;let invalid='';
    if(value)try{validate();}catch(cause){invalid=String(cause.message||cause);}
    validationBox.textContent=invalid;validationBox.hidden=!invalid;
    if(operation)status.textContent='Читаем выбранные файлы словаря…';
    else if(!ref)status.textContent='Выберите основной договор. Выбор карточек хранится отдельно для каждого договора.';
    else if(!value)status.textContent='Словарь не загружен. Никакие карточки не выбраны.';
    else status.textContent=(notice?notice+' ':'')+'Карточек: '+(value.corpus?.cards?.length||0)+'. Отмечено: '+(value.selections?.length||0)+(invalid?'. Выбор требует исправления.':'.');
  }
  function detail(label,text,parent){const row=el('p');row.append(el('strong',label+': '),dom.createTextNode(text||'не указано'));parent.append(row);}
  function render(){
    cards.replaceChildren();conflicts.replaceChildren();sourceLanguage.replaceChildren();cardControls=[];
    const placeholder=el('option','Выберите исходный язык');placeholder.value='';sourceLanguage.append(placeholder);
    const value=state();let corpus;
    if(value){try{corpus=validateTerminologyCorpus(value.corpus);}catch(cause){error=String(cause.message||cause);}}
    const languages=new Set((corpus?.cards||[]).filter(card=>card.kind==='terminology-term').map(card=>card.content.sourceLanguage).filter(Boolean));
    if(value?.sourceLanguage)languages.add(value.sourceLanguage);
    for(const tag of [...languages].sort()){const option=el('option',tag);option.value=tag;sourceLanguage.append(option);}sourceLanguage.value=value?.sourceLanguage||'';
    if(corpus){
      for(const conflict of corpus.conflicts){const row=el('details',undefined,'notice warning');row.append(el('summary','Несколько карточек: '+conflict.sourceText+' · '+conflict.targetLanguage));row.append(el('p','Выберите один подходящий смысл. Загрузка словаря не разрешает это различие автоматически.'));for(const entry of conflict.entries)detail(entry.id,entry.domain+' / '+entry.meaning+' / '+entry.target,row);conflicts.append(row);}
      for(const card of corpus.cards){
        const article=el('article',undefined,'structure-block');article.dataset.terminologyCard=card.id;
        article.append(el('h4',card.title||card.content.sourceText||card.id),el('p',(card.status==='ready'?'Готова к выбору (ready)':'Черновик (draft)')+' · '+card.id+' · версия '+card.version,'field-hint'));
        const check=el('input');check.type='checkbox';check.id='terminology-card-'+card.id;const label=el('label',undefined,'check-line');label.htmlFor=check.id;label.append(check,dom.createTextNode(card.kind==='terminology-reference'?'Использовать эту справку':'Использовать этот смысл и переводы'));
        const reason=el('p','','field-hint');reason.id='terminology-reason-'+card.id;check.setAttribute('aria-describedby',reason.id);article.append(label,reason);
        detail('Область',card.content.domain,article);
        if(card.kind==='terminology-term'){
          detail('Исходный термин',card.content.sourceText+' ('+(card.content.sourceLanguage||'язык не указан')+')',article);detail('Значение',card.content.meaning,article);detail('Исключения',card.content.exclusions,article);detail('Пример',card.content.example,article);
          const translations=el('ul');for(const item of card.content.translations)translations.append(el('li',(item.language||'язык не указан')+': '+item.text));article.append(translations);
        }else{detail('Назначение',card.content.purpose,article);detail('Источник справки',card.content.referenceSource,article);const material=el('details');material.append(el('summary','Текст справки'),el('pre',card.content.material,'structure-source-text'));article.append(material);}
        article.append(el('p','Файл: '+card.source.path,'field-hint'));const raw=el('details');raw.append(el('summary','Исходный Markdown'),el('pre',card.source.markdown,'structure-source-text'));article.append(raw);
        check.addEventListener('change',()=>{
          if(locked()||draft()!==currentDraft){sync();return;}const ref=draft(),previous=ref.terminology;
          try{if(check.checked&&cardReason(card,previous))fail(cardReason(card,previous));const next=previous.selections.filter(item=>item.id!==card.id);if(check.checked)next.push(bindCard(card));if(check.checked)selectTerminology({corpus:previous.corpus,selections:next,sourceLanguage:previous.sourceLanguage||undefined,targetLanguages:getTargets()});ref.terminology={...previous,selections:next};error='';notice='';notify(ref);}catch(cause){report(cause);}updateControls();
        });
        cardControls.push({input:check,reason,card});cards.append(article);
      }
    }
    updateControls();
  }
  function sync(){const next=draft();if(next!==currentDraft){epoch++;const wasLoading=!!operation;operation=null;currentDraft=next;error='';notice='';fileInput.value='';if(wasLoading)onBusyChange(false);}render();}
  function reset(){epoch++;const wasLoading=!!operation;operation=null;currentDraft=draft();error='';notice='';fileInput.value='';if(wasLoading)onBusyChange(false);render();return true;}
  function installCorpus(snapshot,ref){
    const copy=clone(snapshot);validateTerminologyCorpus(copy);
    ref.terminology={corpus:copy,selections:[],sourceLanguage:ref.terminology?.sourceLanguage||''};
    error='';notice='Словарь загружен. Карточки не выбраны.';notify(ref);render();return copy;
  }
  function setCorpus(snapshot){if(locked())fail('Дождитесь завершения текущего действия.');const ref=draft();if(!ref)fail('Выберите основной договор.');if(ref!==currentDraft)sync();return installCorpus(snapshot,ref);}
  async function loadFiles(files){
    if(locked())return false;const ref=draft();if(!ref){report(Error('Выберите основной договор.'));updateControls();return false;}if(ref!==currentDraft)sync();
    const op={epoch,ref};operation=op;error='';updateControls();onBusyChange(true);
    const valid=()=>operation===op&&epoch===op.epoch&&draft()===ref&&!isBusy();
    try{
      const list=Array.from(files||[]);if(!list.length)return false;
      const json=list.length===1&&/\.json$/i.test(list[0].name);if(!json&&!list.every(file=>/\.md$/i.test(file.name)))fail('Выберите несколько .md-карточек или один .json-снимок. Не смешивайте форматы.');
      if(list.length>6000||list.some(file=>!Number.isSafeInteger(file.size)||file.size<0)||list.reduce((sum,file)=>sum+file.size,0)>(json?FILE_LIMIT:8000000))fail('Слишком большой словарь: до 6000 карточек и 8 МБ Markdown; JSON-снимок — до 64 МиБ.');
      const loaded=[];for(const file of list){if(!json&&file.size>128000)fail('Карточка '+file.name+' превышает 128 000 байт.');const bytes=await file.arrayBuffer();if(!valid())return false;if(bytes.byteLength!==file.size)fail('Размер прочитанного файла изменился. Выберите его заново.');const markdown=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);loaded.push({path:file.webkitRelativePath||file.name,markdown});}
      const snapshot=json?JSON.parse(loaded[0].markdown):buildTerminologyCorpus({version:'browser-import:'+new Date().toISOString(),files:loaded});
      if(!valid())return false;installCorpus(snapshot,ref);return true;
    }catch(cause){if(valid())report(cause);return false;}finally{if(operation===op){operation=null;fileInput.value='';updateControls();onBusyChange(false);}}
  }
  choose.addEventListener('click',()=>{if(!locked()&&draft())fileInput.click();});
  fileInput.addEventListener('change',()=>loadFiles(fileInput.files));
  sourceLanguage.addEventListener('change',()=>{if(locked()||draft()!==currentDraft){sync();return;}const ref=draft();if(!ref?.terminology)return;ref.terminology={...ref.terminology,sourceLanguage:sourceLanguage.value};error='';notice='';notify(ref);updateControls();});
  clear.addEventListener('click',()=>{if(locked()||draft()!==currentDraft){sync();return;}const ref=draft();if(!ref?.terminology)return;ref.terminology={...ref.terminology,selections:[]};error='';notice='Отметки сняты.';notify(ref);updateControls();});
  sync();
  return {sync,reset,setCorpus,loadFiles,validate,busy:()=>!!operation};
}
