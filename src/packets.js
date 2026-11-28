/* Browser port of the original packet editor. All data operations are local. */
import { packetSchema, packetSourceHash, createPacket, updatePacket, previewPacket, validatePacket } from '../core/document-packets.js';
import { exportPacket as exportPacketBlob } from './core.js';

  const copy=value=>JSON.parse(JSON.stringify(value));
  const empty=()=>({value:'',origin:{kind:'unknown'}});
  const inputOf=packet=>({fields:packet.fields,items:packet.items,packages:packet.packages});
  const fingerprint=value=>JSON.stringify(inputOf(value));
  const originLabel=entry=>entry?.origin?.kind==='quote'?'Из цитаты договора':entry?.origin?.kind==='user'?'Введено вручную':'Не установлено';
  export function manualEntry(value,previous){return value===previous?.value?previous:{value,origin:{kind:value.trim()?'user':'unknown'}};}
  export function quoteEntry(source,clauseId,quote,value){
    value=value.trim();const clause=source.document.clauses.find(item=>item.id===clauseId);
    if(!value||!quote||quote.length>4000||!clause?.text.includes(quote)||!quote.includes(value))throw Error('Значение должно точно входить в цитату, а цитата — в выбранный пункт исходника.');
    return {value,origin:{kind:'quote',documentId:source.documentId,clauseId,quote}};
  }
  const factMappings={sellerCountry:'sellerCountry',contractDate:'contractDate',currency:'currency',amount:'contractAmount',deliveryDate:'deliveryPeriod'};
  export function factChanges(facts,draft,schema){
    return Object.entries(factMappings).flatMap(([fact,key])=>{const value=facts?.[fact];if(typeof value!=='string'||!value.trim()||value==='unknown'||value.length>(schema.fields.find(def=>def.key===key)?.maxLength||0)||value===draft.fields[key]?.value)return [];return [{key,label:schema.fields.find(def=>def.key===key).label,before:draft.fields[key]?.value||'',value}];});
  }
  function mountEditor({repository,downloadBlob,onError}){
    const $=id=>document.getElementById(id);const make=(tag,className,text)=>{const element=document.createElement(tag);if(className)element.className=className;if(text!==undefined)element.textContent=text;return element;};
    const state={schema:null,packet:null,draft:null,preview:null,savedPreview:null,previewDirty:false,metadata:[],loading:false,stale:false,message:'',facts:null,changes:[],quoteTarget:null,sequence:0};
    const dirty=()=>!!state.packet&&fingerprint(state.packet)!==fingerprint(state.draft);
    const blocked=()=>state.loading;
    const requestBody=()=>({expectedVersion:state.packet.version,...copy(state.draft)});
    const status=message=>{state.message=message;$('packet-status').textContent=message;};
    const unsavedMessage=()=>dirty()?'Сначала сохраните пакет или отмените несохранённые изменения. Исходник пакета остаётся прежним.':'';
    function remember(packet){const meta={id:packet.id,version:packet.version,documentId:packet.source.documentId,sourceName:packet.source.name,sourceSha256:packet.source.sha256,updatedAt:packet.updatedAt};const index=state.metadata.findIndex(item=>item.id===packet.id);if(index<0)state.metadata.push(meta);else state.metadata[index]=meta;}
    function controls(){
      $('packet-save').disabled=blocked()||!dirty()||state.stale;
      $('packet-discard').disabled=blocked()||!dirty();$('packet-preview-button').disabled=blocked()||!state.packet;
      $('packet-reload').disabled=blocked()||!state.packet||dirty();$('packet-delete').disabled=blocked()||!state.packet||dirty()||state.stale;
      $('packet-history-select').disabled=blocked();$('packet-close').disabled=blocked();
      for(const element of $('packet-panel').querySelectorAll('[data-packet-export]'))element.disabled=blocked()||dirty()||state.stale||!state.packet;
      for(const element of $('packet-editor').querySelectorAll('input,textarea,select,button'))element.disabled=blocked();
      $('packet-add-item').disabled=blocked()||(state.draft?.items.length||0)>=state.schema?.maxRows;
      $('packet-add-package').disabled=blocked()||(state.draft?.packages.length||0)>=state.schema?.maxRows;
      $('packet-import-facts').disabled=blocked()||!state.facts||!state.packet;
      $('packet-preview-state').textContent=state.previewDirty?'Значения изменены. Обновите проверку заполнения; перед скачиванием сохраните пакет.':'Проверка относится к показанным значениям. Полнота макета не подтверждает юридическую достаточность.';
      $('packet-save-state').textContent=state.packet?(dirty()?'Есть несохранённые изменения.':'Сохранена версия '+state.packet.version+'.')+(state.stale?' Сохранённая версия пакета изменилась. Отмените местные изменения и загрузите её заново.':''):'';
      sync();
    }
    function history(){
      $('packet-history').hidden=!state.metadata.length;const select=$('packet-history-select');select.replaceChildren();const placeholder=make('option','','Выберите сохранённый пакет');placeholder.value='';select.append(placeholder);
      for(const meta of [...state.metadata].reverse()){const option=make('option','',meta.sourceName+' · версия '+meta.version);option.value=meta.id;select.append(option);}select.value=state.packet?.id||'';
    }
    function reset(){
      if(blocked()||dirty())return false;
      state.packet=null;state.draft=null;state.preview=null;state.savedPreview=null;state.facts=null;state.stale=false;state.changes=[];state.quoteTarget=null;state.previewDirty=false;
      $('packet-panel').hidden=true;$('packet-quote-dialog').close();status('');return true;
    }
    function sync(){
      const packets=repository.list();state.metadata=packets.map(packetMetadata);
      if(state.packet){const saved=packets.find(p=>p.id===state.packet.id);
        if(!saved&&!dirty()&&!blocked())reset();
        else if(!saved||JSON.stringify(saved)!==JSON.stringify(state.packet))state.stale=true;
      }
      history();
    }
    function load(response,facts=null){state.packet=response.packet;state.draft=copy(inputOf(response.packet));state.preview=response.preview;state.savedPreview=copy(response.preview);state.previewDirty=false;state.stale=false;state.facts=facts?copy(facts):null;state.changes=[];state.quoteTarget=null;remember(state.packet);status('');history();render();}
    async function schema(){if(!state.schema)state.schema=copy(packetSchema);return state.schema;}
    async function operation(action){if(blocked())return;state.loading=true;status('');controls();try{await action();}catch(error){if(error.status===409)state.stale=!!state.packet;status(error.message||'Не удалось выполнить действие с пакетом.');onError?.(error);}finally{state.loading=false;controls();}}
    async function open(source){
      if(!source?.documentId||blocked())return;const reason=unsavedMessage();if(reason){status(reason);$('packet-panel').hidden=false;return;}
      await operation(async()=>{await schema();load(await repository.open(source),source.facts);$('packet-panel').scrollIntoView({behavior:'smooth',block:'start'});});
    }
    async function openSaved(id){
      if(!id||blocked())return;const reason=unsavedMessage();if(reason){status(reason);history();return;}
      await operation(async()=>{await schema();load(repository.get(id));});
    }
    function resolve(path){if(path[0]==='fields')return state.draft.fields;return state.draft[path[0]].find(row=>row.id===path[1])?.fields;}
    function entryAt(path){return resolve(path)?.[path.at(-1)];}
    function edited(){state.previewDirty=true;controls();}
    function field(def,path){
      const entry=entryAt(path)||empty();const wrapper=make('div','packet-field field');wrapper.dataset.packetPath=path.join('.');const label=make('label','',def.label);const input=make(def.maxLength>500?'textarea':'input');input.id='packet-field-'+(++state.sequence);label.htmlFor=input.id;input.value=entry.value;input.maxLength=def.maxLength;if(input.tagName==='TEXTAREA')input.rows=3;else input.type='text';input.placeholder='Не установлено';
      const origin=make('div','packet-origin');const renderOrigin=()=>{const current=entryAt(path);origin.replaceChildren(make('span','',originLabel(current)));if(current?.origin.kind==='quote'){const details=make('details');details.append(make('summary','','Показать цитату · пункт '+(state.packet.source.document.clauses.find(c=>c.id===current.origin.clauseId)?.number||current.origin.clauseId)),make('blockquote','citation-quote',current.origin.quote));origin.append(details);}};
      input.addEventListener('input',()=>{resolve(path)[def.key]=manualEntry(input.value,entryAt(path));renderOrigin();edited();});
      const cite=make('button','text-button','Выбрать из цитаты');cite.type='button';cite.addEventListener('click',()=>openQuote(def,path));wrapper.append(label,input,origin,cite);renderOrigin();return wrapper;
    }
    function renderFields(){
      const host=$('packet-fields');const expanded=new Set([...host.querySelectorAll('[data-packet-group]')].filter(details=>details.open).map(details=>details.dataset.packetGroup));host.replaceChildren();for(const group of [...new Set(state.schema.fields.map(def=>def.group))]){const details=make('details','packet-section');details.dataset.packetGroup=group;details.open=expanded.has(group);details.append(make('summary','',group));const grid=make('div','packet-fields-grid');for(const def of state.schema.fields.filter(def=>def.group===group))grid.append(field(def,['fields',def.key]));details.append(grid);host.append(details);}
    }
    function renderRows(kind){
      const packing=kind==='packages';const defs=packing?state.schema.packageFields:state.schema.itemFields;const host=$(packing?'packet-packages':'packet-items');host.replaceChildren();
      for(const [index,row]of state.draft[kind].entries()){
        const details=make('details','packet-section packet-row');details.open=true;details.append(make('summary','',(packing?'Упаковочная строка ':'Товар ')+(index+1)));
        const body=make('div','packet-row-body');
        if(packing){const fieldset=make('fieldset','packet-links');fieldset.append(make('legend','','Какие товары входят в эту строку упаковки?'));if(!state.draft.items.length)fieldset.append(make('p','field-hint','Сначала добавьте товар. Связь не устанавливается автоматически.'));
          for(const [itemIndex,item]of state.draft.items.entries()){const label=make('label');const check=make('input');check.type='checkbox';check.checked=row.itemIds.includes(item.id);check.addEventListener('change',()=>{row.itemIds=check.checked?[...row.itemIds,item.id]:row.itemIds.filter(id=>id!==item.id);edited();});label.append(check,document.createTextNode('Товар '+(itemIndex+1)+' · '+(item.fields.description?.value||'наименование не установлено')));fieldset.append(label);}body.append(fieldset);}
        const grid=make('div','packet-fields-grid');for(const def of defs)grid.append(field(def,[kind,row.id,def.key]));body.append(grid);
        const remove=make('button','text-button','Удалить '+(packing?'упаковочную строку':'товарную строку'));remove.type='button';remove.addEventListener('click',()=>{state.draft[kind]=state.draft[kind].filter(item=>item.id!==row.id);if(!packing)for(const pack of state.draft.packages)pack.itemIds=pack.itemIds.filter(id=>id!==row.id);renderRows(kind);if(!packing)renderRows('packages');edited();});body.append(remove);details.append(body);host.append(details);
      }
      if(!state.draft[kind].length)host.append(make('p','field-hint',packing?'Упаковка не установлена. Добавьте только известные сведения; макет можно скачать с незаполненными полями.':'Товары пока не указаны. Добавьте строку вручную; сведения из образцов не подставляются.'));
    }
    function addRow(kind){
      if(blocked()||!state.draft||state.draft[kind].length>=state.schema.maxRows)return;const packing=kind==='packages',defs=packing?state.schema.packageFields:state.schema.itemFields;
      const row={id:'row_'+Date.now()+'_'+(++state.sequence),fields:Object.fromEntries(defs.map(def=>[def.key,empty()]))};if(packing)row.itemIds=[];state.draft[kind].push(row);renderRows(kind);if(!packing)renderRows('packages');edited();
    }
    function renderPreview(){
      const host=$('packet-preview');host.replaceChildren();if(!state.preview)return;
      const total=state.preview.totals||{};host.append(make('p','packet-totals','Итого товарных строк: '+(total.amount??'не установлено')+(total.currency?' '+total.currency:' · валюта не установлена')));
      host.append(make('p','field-hint','Мест: '+(total.packageCount??'не установлено')+' · Нетто: '+(total.netWeight??'не установлено')+' кг · Брутто: '+(total.grossWeight??'не установлено')+' кг. Налоги, перевозка и пересчёт валют в сумму товарных строк не включены.'));
      for(const issue of state.preview.issues||[])host.append(make('p','notice '+(issue.severity==='conflict'?'error':'warning'),issue.message));
      const titles={specification:'Черновик спецификации',invoice:'Проект инвойса для согласования',packing:'Макет упаковочного листа'};const grid=make('div','packet-preview-grid');
      for(const [type,title]of Object.entries(titles)){const data=state.preview.documents?.[type];if(!data)continue;const card=make('section','packet-preview-card');card.append(make('h4','',title),make('p','field-hint',`Заполнено ${data.filledCount} из ${data.expectedCount} полей макета`));
        const details=make('details');details.append(make('summary','','Что нужно уточнить: '+data.missing.length));const list=make('ul');for(const missing of data.missing)list.append(make('li','',missing.label));details.append(list);card.append(details);
        const button=make('button','button button-quiet','Скачать DOCX');button.type='button';button.dataset.packetExport=type;button.addEventListener('click',()=>exportPacket(type,'docx'));card.append(button);grid.append(card);
      }host.append(grid);host.append(make('p','field-hint',state.preview.scope||''));
    }
    function render(){
      $('packet-panel').hidden=!state.packet;if(!state.packet)return;
      $('packet-source').textContent=state.packet.source.name+' · сохранённый исходник · версия пакета '+state.packet.version;
      $('packet-original').replaceChildren(...state.packet.source.document.clauses.map(clause=>make('p','source-clause',clause.text)));
      renderFields();renderRows('items');renderRows('packages');renderPreview();$('packet-fact-diff').hidden=true;
      $('packet-versions').replaceChildren(...(state.packet.history||[]).map(entry=>make('li','',`Версия ${entry.version} · ${entry.savedAt}`)));$('packet-history-note').textContent='История сохранённых значений и их происхождения входит в JSON пакета. Наличие цитаты подтверждает текстовую связь, а не правильность толкования.';controls();
    }
    async function save(){if(blocked()||!dirty()||state.stale)return;await operation(async()=>{const facts=state.facts;load(await repository.save(state.packet.id,requestBody()),facts);status('Пакет сохранён. Исходный договор и результаты обработки не изменены.');});}
    async function preview(){if(blocked()||!state.packet)return;await operation(async()=>{const response=repository.preview(state.packet.id,requestBody());if(response.version!==state.packet.version){state.stale=true;throw Error('Сохранённая версия изменилась. Сначала загрузите её; текущие введённые значения пока остаются на экране.');}state.preview=response.preview;state.previewDirty=false;renderPreview();});}
    function discard(){if(blocked()||!state.packet)return;state.draft=copy(inputOf(state.packet));state.preview=copy(state.savedPreview);state.previewDirty=false;state.changes=[];render();status('Несохранённые изменения отменены. Для получения новой сохранённой версии нажмите «Загрузить сохранённую версию».');}
    async function reload(){if(blocked()||!state.packet)return;const reason=unsavedMessage();if(reason){status(reason);return;}await openSaved(state.packet.id);}
    async function remove(){if(blocked()||!state.packet)return;const reason=unsavedMessage();if(reason){status(reason);return;}await operation(async()=>{await repository.remove(state.packet.id,state.packet.version);state.metadata=state.metadata.filter(meta=>meta.id!==state.packet.id);state.packet=null;state.draft=null;state.preview=null;state.facts=null;state.stale=false;history();render();status('Пакет удалён. Договоры и обработки сохранены.');});}
    async function exportPacket(type,format){
      if(blocked()||!state.packet)return;const reason=unsavedMessage();if(reason){status(reason);return;}if(state.stale){status('Загрузите сохранённую версию перед скачиванием.');return;}
      await operation(async()=>{const result=await repository.export(state.packet.id,state.packet.version,{type,format});
        downloadBlob(result.blob,result.filename);status('Черновик скачан. Значения не переведены автоматически; факт отгрузки не подтверждён.');});
    }

    function openQuote(def,path){if(blocked())return;state.quoteTarget={def,path};$('packet-quote-title').textContent='Из цитаты: '+def.label;const select=$('packet-quote-clause');select.replaceChildren();for(const clause of state.packet.source.document.clauses){const option=make('option','','Пункт '+clause.number+' · '+clause.text.slice(0,80));option.value=clause.id;select.append(option);}select.value=entryAt(path)?.origin?.clauseId||state.packet.source.document.clauses[0]?.id||'';$('packet-quote-value').value=entryAt(path)?.value||'';$('packet-quote-value').maxLength=def.maxLength;$('packet-quote-text').value='';$('packet-quote-error').textContent='';quoteClause();$('packet-quote-dialog').showModal();}
    function quoteClause(){const clause=state.packet?.source.document.clauses.find(item=>item.id===$('packet-quote-clause').value);$('packet-quote-source').textContent=clause?.text||'';$('packet-quote-whole').disabled=!clause||clause.text.length>4000;$('packet-quote-text').value='';}
    function applyQuote(){try{const target=state.quoteTarget;if(!target)return;resolve(target.path)[target.def.key]=quoteEntry(state.packet.source,$('packet-quote-clause').value,$('packet-quote-text').value,$('packet-quote-value').value);renderFields();renderRows('items');renderRows('packages');edited();$('packet-quote-dialog').close();}catch(error){$('packet-quote-error').textContent=error.message;}}
    function showFactChanges(){
      if(blocked()||!state.facts)return;state.changes=factChanges(state.facts,state.draft,state.schema);const host=$('packet-fact-list');host.replaceChildren();
      for(const [index,change]of state.changes.entries()){const label=make('label','packet-fact-choice');const check=make('input');check.type='checkbox';check.dataset.packetFact=String(index);label.append(check,make('span','',change.label+': '+(change.before||'не установлено')+' → '+change.value));host.append(label);}
      if(!state.changes.length)host.append(make('p','field-hint','Нет новых подходящих значений. Стороны, товары, сведения об отгрузке и код товара не выводятся из общих фактов сделки.'));
      $('packet-fact-diff').hidden=false;$('packet-apply-facts').disabled=!state.changes.length;
    }
    function applyFacts(){if(blocked())return;const selected=[...$('packet-fact-list').querySelectorAll('[data-packet-fact]:checked')].map(check=>state.changes[Number(check.dataset.packetFact)]).filter(Boolean);if(selected.some(change=>state.draft.fields[change.key]?.value!==change.before)){showFactChanges();status('Поля пакета изменились после показа списка. Проверьте обновлённые изменения и отметьте значения заново.');return;}let count=0;for(const check of $('packet-fact-list').querySelectorAll('[data-packet-fact]:checked')){const change=state.changes[Number(check.dataset.packetFact)];if(change){state.draft.fields[change.key]={value:change.value,origin:{kind:'user'}};count++;}}renderFields();$('packet-fact-diff').hidden=true;state.changes=[];edited();status(count?'Перенесено значений: '+count+'. Происхождение — введено вручную; текст договора автоматически не подтверждён.':'Значения не выбраны; пакет не изменён.');}
    $('packet-history-select').addEventListener('change',event=>openSaved(event.target.value));$('packet-save').addEventListener('click',save);$('packet-discard').addEventListener('click',discard);$('packet-reload').addEventListener('click',reload);$('packet-delete').addEventListener('click',remove);$('packet-preview-button').addEventListener('click',preview);
    $('packet-close').addEventListener('click',()=>{const reason=unsavedMessage();if(reason){status(reason);return;}$('packet-panel').hidden=true;});
    $('packet-add-item').addEventListener('click',()=>addRow('items'));$('packet-add-package').addEventListener('click',()=>addRow('packages'));
    $('packet-import-facts').addEventListener('click',showFactChanges);$('packet-apply-facts').addEventListener('click',applyFacts);
    $('packet-quote-clause').addEventListener('change',quoteClause);$('packet-quote-whole').addEventListener('click',()=>{$('packet-quote-text').value=$('packet-quote-source').textContent;});$('packet-quote-apply').addEventListener('click',applyQuote);$('packet-quote-close').addEventListener('click',()=>$('packet-quote-dialog').close());
    for(const element of $('packet-panel').querySelectorAll('[data-packet-export]'))element.addEventListener('click',()=>exportPacket(element.dataset.packetExport,element.dataset.packetFormat));
    globalThis.addEventListener?.('beforeunload',event=>{if(dirty()){event.preventDefault();event.returnValue='';}});
    return {sync,reset,busy:blocked,state,dirty,open,openSaved,save,preview,discard,reload,remove,exportPacket,addRow,showFactChanges,applyFacts,applyQuote};
  }


const PACKET_TEMPLATE = '<section id="packet-history" class="job-history" aria-label="Сохранённые пакеты документов" hidden><div class="field"><label for="packet-history-select">Пакеты документов</label><select id="packet-history-select"></select></div><p class="field-hint">Отдельные черновики с сохранённым исходником. Удаление договора или обработки не удаляет пакет.</p></section>\n        <p id="packet-status" class="packet-status" role="status"></p>\n        <section id="packet-panel" class="card packet-panel" aria-label="Подготовка пакета документов" hidden>\n          <div class="section-head"><div><h2>Пакет для согласования</h2><p id="packet-source" class="muted"></p></div><button type="button" id="packet-close" class="text-button">Свернуть пакет</button></div>\n          <p class="notice warning">Черновики для проверки и заполнения. Факт отгрузки и юридическая достаточность не подтверждены. Подписи полей — RU/EN; введённые значения автоматически не переводятся.</p>\n          <p class="field-hint">Пакет закреплён за указанным исходником и остаётся открытым при выборе другого договора. Чтобы сменить пакет, откройте его отдельно.</p>\n          <details class="source-details"><summary>Исходник пакета — только чтение</summary><div id="packet-original" class="source-details-body"></div></details>\n          <div class="packet-toolbar"><button type="button" id="packet-save" class="button button-primary" disabled>Сохранить пакет</button><button type="button" id="packet-discard" class="text-button" disabled>Отменить несохранённое</button><button type="button" id="packet-reload" class="text-button">Загрузить сохранённую версию</button></div><p id="packet-save-state" class="field-hint" aria-live="polite"></p>\n          <div id="packet-editor">\n            <section class="packet-facts-import"><button type="button" id="packet-import-facts" class="button button-quiet">Посмотреть сведения сделки для переноса</button><p class="field-hint">Покажем изменения до подстановки. Значения общей формы не считаются подтверждёнными цитатами договора.</p><div id="packet-fact-diff" hidden><div id="packet-fact-list"></div><button type="button" id="packet-apply-facts" class="button button-quiet">Перенести выбранные значения</button></div></section>\n            <div id="packet-fields"></div>\n            <details class="packet-section" open><summary>Товарные строки</summary><div class="packet-row-body"><p class="field-hint">Сумма партии складывается из строк. Неизвестное количество, цена или сумма не заменяются нулём. HS/ТН ВЭД вводится только вручную и не классифицируется приложением.</p><div id="packet-items"></div><button type="button" id="packet-add-item" class="button button-quiet">Добавить товар</button></div></details>\n            <details class="packet-section"><summary>Упаковка</summary><div class="packet-row-body"><p class="field-hint">Места, веса и связь с товаром укажите по известным сведениям. Вес в кг относится ко всей строке упаковки; он не умножается на число мест.</p><div id="packet-packages"></div><button type="button" id="packet-add-package" class="button button-quiet">Добавить упаковочную строку</button></div></details>\n          </div>\n          <section class="packet-check"><div class="section-head"><h3>Проверка заполнения</h3><button type="button" id="packet-preview-button" class="button button-quiet">Обновить проверку заполнения</button></div><p id="packet-preview-state" class="field-hint"></p><div id="packet-preview"></div></section>\n          <div class="packet-toolbar"><button type="button" data-packet-export="all" data-packet-format="zip" class="button button-primary">Скачать пакет черновиков ZIP</button><button type="button" data-packet-export="checklist" data-packet-format="docx" class="button button-quiet">Скачать чеклист DOCX</button><button type="button" data-packet-export="all" data-packet-format="json" class="button button-quiet">Скачать значения и историю JSON</button></div>\n          <details class="source-details"><summary>Версии и происхождение</summary><p id="packet-history-note" class="field-hint"></p><ul id="packet-versions"></ul></details><button type="button" id="packet-delete" class="text-button packet-delete">Удалить этот пакет</button>\n        </section>\n<dialog id="packet-quote-dialog" class="dialog packet-quote-dialog" aria-labelledby="packet-quote-title"><div class="dialog-heading"><h2 id="packet-quote-title">Из цитаты договора</h2><button type="button" id="packet-quote-close" class="icon-button" aria-label="Закрыть выбор цитаты">×</button></div><p class="field-hint">Выберите буквальное значение и его контекст. Цитата подтверждает текстовую связь, а не правильность толкования.</p><div class="field"><label for="packet-quote-clause">Пункт исходника</label><select id="packet-quote-clause"></select></div><pre id="packet-quote-source" class="packet-quote-source"></pre><button type="button" id="packet-quote-whole" class="text-button">Взять весь пункт как цитату</button><div class="field"><label for="packet-quote-text">Точная цитата из пункта</label><textarea id="packet-quote-text" rows="4" maxlength="4000"></textarea></div><div class="field"><label for="packet-quote-value">Значение для поля — точный фрагмент цитаты</label><textarea id="packet-quote-value" rows="2"></textarea></div><p id="packet-quote-error" class="inline-warning" role="alert"></p><div class="dialog-actions"><button type="button" id="packet-quote-apply" class="button button-primary">Использовать цитату</button></div></dialog>';
const PACKET_STYLES = '.packet-config-entry{margin-top:20px;padding:16px;border:1px solid var(--line);border-radius:9px;background:#f8fbfa}.packet-config-entry h3{font-size:.9375rem}.packet-config-entry .button{margin:12px 0}.packet-panel{padding:24px;margin-top:24px}.packet-panel .section-head{gap:12px;flex-wrap:wrap;align-items:start}.packet-source,.packet-status,.packet-panel .muted{overflow-wrap:anywhere}.packet-status:empty{display:none}.packet-status{font-size:.875rem;line-height:1.7;background:#f2f6f7;padding:13px 17px;border-radius:8px;margin-top:16px}.packet-toolbar{display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin:18px 0 10px}.packet-toolbar .button,.packet-config-entry .button{white-space:normal}.packet-section{border:1px solid var(--line);border-radius:8px;margin-top:16px;background:#fff}.packet-section>summary{padding:14px 16px;cursor:pointer;color:var(--ink);font-size:.9375rem;font-weight:600}.packet-fields-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px 22px;padding:16px}.packet-fields-grid .field{min-width:0}.packet-field input,.packet-field textarea{width:100%}.packet-origin{font-size:.75rem;color:var(--muted);line-height:1.6;margin:7px 0}.packet-origin details{margin-top:5px}.packet-origin summary{cursor:pointer;color:var(--teal)}.packet-origin blockquote{font-size:.8125rem}.packet-field>.text-button{font-size:.75rem}.packet-row-body{padding:0 16px 16px}.packet-row .packet-fields-grid{padding:16px 0 0}.packet-links{border:0;padding:12px 0;margin:0;min-width:0}.packet-links legend{font-size:.875rem;font-weight:600;padding:0 0 8px}.packet-links label,.packet-fact-choice{display:flex;gap:9px;align-items:flex-start;line-height:1.6;font-size:.8125rem;margin:8px 0;overflow-wrap:anywhere}.packet-links input,.packet-fact-choice input{appearance:auto;accent-color:var(--teal);width:17px;height:17px;flex-shrink:0;margin:4px 0 0;padding:0}.packet-facts-import{margin-top:20px;padding:16px;background:var(--canvas);border-radius:8px}.packet-facts-import .field-hint{margin-top:10px}.packet-facts-import>.button{white-space:normal}.packet-check{margin-top:24px;border-top:1px solid var(--line);padding-top:22px}.packet-check h3{font-size:1rem}.packet-preview-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-top:16px}.packet-preview-card{border:1px solid var(--line);border-radius:8px;padding:16px;min-width:0}.packet-preview-card h4{font-size:.9375rem;line-height:1.5}.packet-preview-card details{font-size:.8125rem;line-height:1.7;margin:13px 0}.packet-preview-card summary{cursor:pointer}.packet-preview-card ul{padding-left:18px}.packet-preview-card li{overflow-wrap:anywhere}.packet-totals{font-weight:600;line-height:1.6;margin:15px 0 8px}.packet-delete{margin-top:18px;color:var(--muted)}.packet-quote-dialog{max-width:760px}.packet-quote-source{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;font-size:.875rem;line-height:1.7;padding:16px;background:var(--canvas);max-height:240px;overflow:auto;margin:12px 0}.packet-quote-dialog .field{margin-top:15px}.packet-quote-dialog select{width:100%;text-overflow:ellipsis}.packet-panel #packet-versions{padding-left:20px;font-size:.8125rem;line-height:1.8}@media(max-width:790px){.packet-preview-grid{grid-template-columns:1fr}.packet-fields-grid{gap:8px 15px}}@media(max-width:550px){.packet-panel{padding:17px}.packet-panel h2{font-size:1.0625rem}.packet-fields-grid{grid-template-columns:1fr;padding:13px}.packet-section>summary{padding:13px}.packet-row-body{padding:0 13px 13px}.packet-toolbar{align-items:stretch;flex-direction:column}.packet-toolbar button{width:100%;font-size:.8125rem}.packet-config-entry{padding:13px}.packet-facts-import{padding:13px}.packet-check .button{width:100%;font-size:.8125rem}.packet-preview-card .button{width:100%}.packet-origin{font-size:.8125rem}}\n#packets-root .button-primary{background:var(--teal,#167568);color:white}#packets-root .button-quiet{background:#f1f6f5}#packets-root .field label{display:block}#packets-root .field input,#packets-root .field textarea,#packets-root select{padding:9px;border:1px solid var(--line,#ccd7d4);border-radius:6px;font:inherit}#packets-root .source-details-body{max-height:320px;overflow:auto;white-space:pre-wrap}#packets-root .citation-quote{white-space:pre-wrap}#packets-root dialog{width:min(760px,90vw);border:1px solid #ccd7d4;border-radius:12px;padding:24px;max-height:85vh;overflow:auto}#packets-root .packet-preview-card button{margin-top:12px}#packets-root{margin:24px 0}#packets-root [hidden]{display:none!important}';

const fail = (message,status=400) => { throw Object.assign(new Error(message),{status}); };
export const packetMetadata = packet => ({id:packet.id,version:packet.version,documentId:packet.source.documentId,sourceName:packet.source.name,sourceSha256:packet.source.sha256,updatedAt:packet.updatedAt});

/** In-memory view over the app's durable callback. Never mutate a retained packet or
 * source. Mutation acknowledgement is returned only after persistence succeeds. */
export function createPacketRepository({getDocuments,getPackets,savePackets,exporter=exportPacketBlob}) {
  if(![getDocuments,getPackets,savePackets].every(fn=>typeof fn==='function'))throw new TypeError('Packet repository requires document, packet and persistence callbacks.');
  let queue=Promise.resolve();
  const serial=action=>{const next=queue.then(action);queue=next.catch(()=>{});return next;};
  const all=()=>{const values=structuredClone(getPackets());if(!Array.isArray(values)||values.length>20)fail('Повреждён список пакетов документов.');const ids=new Set();for(const packet of values){validatePacket(packet);if(ids.has(packet.id))fail('Повторяется идентификатор пакета.');ids.add(packet.id);}return values;};
  const find=(values,id)=>values.find(packet=>packet.id===id)||fail('Пакет документов не найден.',404);
  const view=packet=>({packet:structuredClone(packet),preview:previewPacket(packet)});
  const version=(packet,expected)=>{if(expected!==packet.version)fail('Версия пакета изменилась. Отмените несохранённые изменения и загрузите сохранённую версию.',409);};
  const commit=async values=>{for(const packet of values)validatePacket(packet);const result=await savePackets(structuredClone(values));if(result===false)fail('Изменения пакета не сохранены в браузере. Прежние данные оставлены без изменений.',507);};
  function sourceOf({documentId,document:explicit,job,jobId}={}){
    if(typeof documentId!=='string'||!documentId)fail('Выберите точный исходный договор.');
    if(jobId!==undefined&&(typeof jobId!=='string'||!jobId))fail('Неверная ссылка на обработку.');
    if(job&&jobId&&job.id!==jobId)fail('Обработка не соответствует выбранному исходнику.');
    const jobSource=job?.documents?.find(document=>document.id===documentId);
    if(job&&!jobSource)fail('В сохранённой обработке нет выбранного исходника.',404);
    if(explicit&&jobSource&&packetSourceHash(explicit)!==packetSourceHash(jobSource))fail('Переданный исходник отличается от снимка обработки.');
    // A result may outlive its uploaded document. Never substitute the current
    // document for a missing historical snapshot with the same identifier.
    if(jobId&&!explicit&&!jobSource)fail('Для пакета из обработки нужен её сохранённый исходник.',404);
    const document=explicit||jobSource||getDocuments().find(item=>item.id===documentId);
    if(!document||document.id!==documentId||typeof document.name!=='string'||!Array.isArray(document.clauses)||!document.clauses.length)fail('Исходный документ не найден или повреждён.',404);
    const seen=new Set();for(const clause of document.clauses){if(!clause||typeof clause.id!=='string'||!clause.id||seen.has(clause.id)||typeof clause.text!=='string'||!clause.text.trim())fail('Повреждены пункты исходного документа.');seen.add(clause.id);}
    return structuredClone(document);
  }
  return {
    list:all,
    get:id=>view(find(all(),id)),
    open:source=>{const pinned=sourceOf(source);return serial(async()=>{const values=all(),sha=packetSourceHash(pinned);const old=values.find(packet=>packet.source.documentId===pinned.id&&packet.source.sha256===sha);if(old)return view(old);if(values.length>=20)fail('Сохранено 20 пакетов. Скачайте нужные и явно удалите ненужный пакет.',409);const packet=createPacket(pinned);await commit([...values,packet]);return view(packet);});},
    save:(id,body)=>{const input=structuredClone(body);return serial(async()=>{const values=all(),previous=find(values,id),next=updatePacket(previous,input);if(next!==previous)await commit(values.map(packet=>packet.id===id?next:packet));return view(next);});},
    preview:(id,body)=>{const packet=find(all(),id);version(packet,body?.expectedVersion);return {preview:previewPacket(packet,body),version:packet.version};},
    remove:(id,expected)=>serial(async()=>{const values=all(),packet=find(values,id);version(packet,expected);await commit(values.filter(item=>item.id!==id));return {ok:true};}),
    export:async(id,expected,options)=>{const packet=find(all(),id);version(packet,expected);const fingerprint=JSON.stringify(packet),result=await exporter(structuredClone(packet),options);const current=find(all(),id);version(current,expected);if(JSON.stringify(current)!==fingerprint)fail('Пакет заменён во время подготовки файла. Скачивание отменено.',409);return result;}
  };
}

function downloadBlob(blob,filename){const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=filename;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}

export function mountPackets({getDocuments,getPackets,savePackets,onError}={}){
  let host=document.getElementById('packets-root');
  if(!host){host=document.createElement('section');host.id='packets-root';(document.querySelector('.page-content')||document.querySelector('main')||document.body).append(host);}
  if(host.dataset.mounted==='true')throw Error('Редактор пакетов уже открыт.');
  host.dataset.mounted='true';
  // Only trusted, static markup is injected; all document/user data uses textContent.
  host.innerHTML=PACKET_TEMPLATE;
  const style=document.createElement('style');style.textContent=PACKET_STYLES;host.prepend(style);
  const repository=createPacketRepository({getDocuments,getPackets,savePackets});
  const controller=mountEditor({repository,downloadBlob,onError});controller.sync();return controller;
}
