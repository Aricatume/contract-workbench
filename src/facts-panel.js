import {extractDealFacts, validateDealFactSuggestions} from './core.js';
import {complete, validateSettings} from './transport.js';

const LABELS = {amount:'Сумма договора', currency:'Валюта договора', advancePercent:'Аванс, %', contractDate:'Дата договора', deliveryDate:'Дата поставки', productDescription:'Описание товара'};
const fingerprint = source => JSON.stringify([source?.id, source?.name, source?.clauses]);
const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };

/** The host owns the form, persistence and global busy state. Suggestions never
 * write those fields until onApply receives a separately selected, validated set.
 * The optional second argument is for controlled tests; production uses the same
 * extractor/transport as the browser contract engine. No credentials are retained
 * in suggestions, callback values, DOM attributes or persistence. */
export function mountFactsPanel({container, getDocument, getSettings, isBusy=()=>false, setBusy=()=>{}, onApply, onError=()=>{}}, {completeFn=complete}={}) {
  if (!container || ![getDocument,getSettings,onApply].every(fn=>typeof fn==='function')) throw new TypeError('Для предложений нужны источник, настройки и форма получателя.');
  const dom=container.ownerDocument || globalThis.document;
  const el=(tag,text,className) => { const node=dom.createElement(tag); if(text!==undefined)node.textContent=text; if(className)node.className=className; return node; };
  const button=(id,text) => {const node=el('button',text,'button quiet');node.id=id;node.type='button';return node;};
  const startButton=button('suggest-facts-button','Предложить сведения из договора');
  const cancelButton=button('facts-cancel-button','Отменить извлечение');
  const hint=el('p','Модель предложит до шести значений с точными цитатами. Ни одно значение не применяется автоматически. Резидентство и юридические выводы она не определяет.','field-hint');
  const status=el('p','','field-hint');status.id='facts-request-status';status.setAttribute('role','status');
  const errorBox=el('p','','notice error');errorBox.id='facts-error';errorBox.setAttribute('role','alert');errorBox.hidden=true;
  const proposals=el('div');proposals.id='facts-proposals';
  const warningBox=el('div');warningBox.id='facts-proposal-warnings';
  const list=el('div');list.id='facts-proposal-list';
  const applyButton=button('apply-facts-button','Внести выбранные сведения в форму');
  proposals.append(warningBox,list,applyButton);container.append(startButton,cancelButton,hint,status,errorBox,proposals);

  const consent=el('dialog');consent.id='facts-consent-dialog';
  const consentTitle=el('h2','Отправить договор для предложения сведений?');
  const consentSummary=el('p','','dialog-copy');
  const consentLabel=el('label',undefined,'check-line'), consentCheck=el('input');consentCheck.type='checkbox';consentCheck.id='facts-cloud-consent';
  consentLabel.append(consentCheck,dom.createTextNode('Разрешаю отправить указанный договор OpenRouter и провайдеру выбранной модели для одного извлечения сведений.'));
  const consentRun=button('facts-consent-run','Отправить один запрос'),consentCancel=button('facts-consent-cancel','Отмена');
  consent.append(consentTitle,consentSummary,consentLabel,el('p','Это предложения для проверки. Правовые правила не обращаются к модели; автоматического перехода к другому провайдеру нет.','field-hint'),consentCancel,consentRun);dom.body.append(consent);

  let operation=null, phase='', source=null, suggestions=[], warnings=[], selected=new Set(), applied=new Set(), error='';
  const currentMatches=ref => {const current=getDocument();return !!current && current.id===ref?.id && fingerprint(current)===ref?.fingerprint;};
  const fail=message => {error=String(message);onError(error);};
  const clearSuggestions=() => {source=null;suggestions=[];warnings=[];selected.clear();applied.clear();};
  function render() {
    const current=getDocument(), settings=getSettings()||{};
    startButton.disabled=!!phase || isBusy() || !current?.clauses?.length || !settings.model;
    cancelButton.hidden=!operation;cancelButton.disabled=!!operation?.cancelled;
    applyButton.disabled=!!phase || isBusy() || !source || !currentMatches(source) || !selected.size;
    proposals.hidden=!source;
    errorBox.textContent=error;errorBox.hidden=!error;
    warningBox.replaceChildren(...warnings.map(text=>el('p',text,'notice warning')));
    list.replaceChildren();
    if(source && !suggestions.length)list.append(el('p','Подходящих предложений нет. Сведения можно заполнить вручную.','field-hint'));
    suggestions.forEach((suggestion,index)=>{
      const card=el('article',undefined,'fact-proposal'),label=el('label',undefined,'check-line'),check=el('input');
      check.type='checkbox';check.dataset.factIndex=String(index);check.checked=selected.has(index);check.disabled=!!phase||isBusy();
      check.addEventListener('change',()=>{if(check.checked)selected.add(index);else selected.delete(index);render();});
      label.append(check,el('strong',LABELS[suggestion.field]),el('span',suggestion.value));
      card.append(label,el('p','Цитата · пункт '+(suggestion.clauseNumber||suggestion.clauseId),'field-hint'),el('blockquote',suggestion.quote,'citation-quote'));
      if(applied.has(index))card.append(el('p','Выбранное предложение внесено в форму. Это подтверждение пользователя, а не независимая проверка факта.','field-hint'));
      list.append(card);
    });
  }
  function finish(op) {
    if(operation!==op)return;
    op.settings=null;operation=null;phase='';setBusy(false);render();
  }
  function cancel() {
    const op=operation;if(!op)return;
    op.cancelled=true;op.controller.abort();status.textContent='Извлечение отменено. Сведения в форме не изменены.';
    if(consent.open)consent.close();
    if(phase==='consent')finish(op);else render(); // Wait for request finally before unlocking the host.
  }
  function sync() {
    if(operation && !currentMatches(operation))cancel();
    if(source && !currentMatches(source)){clearSuggestions();status.textContent='Источник изменён. Предложения предыдущего договора очищены.';error='';}
    render();
  }
  async function run(op) {
    if(operation!==op || op.cancelled || !currentMatches(op)) {if(operation===op)finish(op);return;}
    phase='request';status.textContent='Модель читает выбранный договор. Поля пока не изменяются.';render();
    try {
      const result=await extractDealFacts({document:op.document,settings:op.settings,signal:op.controller.signal,completeFn});
      if(operation!==op || op.cancelled || !currentMatches(op))return;
      // Revalidate the actual received structure against the pinned source, not
      // against model-provided identifiers; include the unique source clause ID.
      const checked=validateDealFactSuggestions(op.document,result);
      suggestions=checked.suggestions.map(item=>({...item,clauseId:op.document.clauses.find(clause=>clause.text.includes(item.quote)).id}));
      warnings=[...new Set([...(result.warnings||[]),...checked.warnings])];
      source={id:op.id,fingerprint:op.fingerprint};selected.clear();applied.clear();
      status.textContent='Предложения готовы. Сверьте смысл и цитаты, отметьте нужные значения и внесите их в форму. Правовая проверка запускается отдельно.';
    } catch(cause) {
      if(operation===op && !op.cancelled && currentMatches(op)){
        status.textContent='Предложения не приняты. Поля не изменены. Проверьте сообщение об ошибке; сведения можно заполнить вручную.';
        fail(String(cause?.message||cause).split(op.settings?.apiKey||'\0').join('[ключ скрыт]'));
      }
    } finally {finish(op);}
  }
  async function start() {
    if(operation || phase || isBusy())return;
    error='';clearSuggestions();status.textContent='';
    try {
      const original=getDocument();if(!original?.id || !original?.clauses?.length)throw Error('Выберите исходный договор.');
      const settings=validateSettings(getSettings()||{});if(!settings.model)throw Error('Выберите модель в настройках.');
      if(settings.provider==='openrouter'&&!settings.apiKey)throw Error('Введите ключ OpenRouter в настройках.');
      const snapshot=freeze(structuredClone(original));
      const op={id:snapshot.id,fingerprint:fingerprint(snapshot),document:snapshot,settings,controller:new AbortController(),cancelled:false};
      operation=op;phase=settings.provider==='openrouter'?'consent':'request';setBusy(true);
      if(operation!==op || op.cancelled)return;
      if(phase==='consent') {
        consentSummary.textContent=`Договор: ${snapshot.name||snapshot.id}. Модель: ${settings.model}. В запрос уйдут все текстовые пункты этого договора; текущие результаты и другие документы не отправляются.`;
        consentCheck.checked=false;consentRun.disabled=true;render();consent.showModal();
      } else await run(op);
    } catch(cause) {fail(cause?.message||cause);if(operation)finish(operation);else render();}
  }
  async function apply() {
    if(phase || isBusy() || !source || !currentMatches(source) || !selected.size)return;
    const ref=source, indices=[...selected];error='';phase='applying';setBusy(true);render();
    try {
      if(!currentMatches(ref))throw Error('Источник изменён. Запросите сведения заново.');
      const checked=validateDealFactSuggestions(getDocument(),{suggestions:indices.map(index=>suggestions[index])});
      const entries=checked.suggestions.map(item=>({...item,clauseId:getDocument().clauses.find(clause=>clause.text.includes(item.quote)).id}));
      await onApply(ref.id,structuredClone(entries));
      indices.forEach(index=>applied.add(index));selected.clear();status.textContent=`Внесено выбранных значений: ${entries.length}. Проверьте форму; правовая проверка запускается отдельно.`;
    } catch(cause) {fail(cause?.message||cause);}
    finally {phase='';setBusy(false);sync();}
  }
  startButton.addEventListener('click',start);cancelButton.addEventListener('click',cancel);applyButton.addEventListener('click',apply);
  consentCheck.addEventListener('change',()=>{consentRun.disabled=!consentCheck.checked;});
  consentCancel.addEventListener('click',cancel);consent.addEventListener('cancel',event=>{event.preventDefault();cancel();});
  consentRun.addEventListener('click',async()=>{const op=operation;if(phase!=='consent'||!consentCheck.checked||!op)return;consent.close();await run(op);});
  sync();return {sync,cancel};
}
