import {readTableContent} from '../core/table-content.js';
import {prepareTableGeometryReview,applyTableGeometryReview} from '../core/table-geometry-review.js';

const clone=value=>structuredClone(value);
const fingerprint=document=>document?JSON.stringify(document):'';
const range=cell=>({rowStart:cell.rowStart,rowEnd:cell.rowEnd,columnStart:cell.columnStart,columnEnd:cell.columnEnd});
const formatRange=value=>`строки ${value.rowStart+1}–${value.rowEnd}, столбцы ${value.columnStart+1}–${value.columnEnd}`;
const nativeProtocols=new Set(['docling-table/1','table-geometry-review/1']);

/** Explicit local geometry review; no model, upload, persistence or automatic edits.
 * The host adopts a NEW document through onCreated. Source viewing is optional. */
export function mountTableGeometryPanel({container,getDocument,isBusy=()=>false,onCreated,onError=()=>{},onBusyChange=()=>{},onViewSource,readTable=readTableContent,prepare=prepareTableGeometryReview,apply=applyTableGeometryReview}){
  if(!container||typeof getDocument!=='function'||typeof onCreated!=='function')throw TypeError('Нужны выбранный исходник и сохранение новой редакции.');
  const dom=container.ownerDocument||globalThis.document;
  const el=(tag,text,cls)=>{const node=dom.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
  const button=(id,text,action)=>{const node=el('button',text,'button quiet');node.type='button';node.id=id;node.addEventListener('click',action);return node;};
  const field=(text,input)=>{const label=el('label',undefined,'field');label.append(dom.createTextNode(text),input);return label;};
  const source=el('p','','field-hint'),status=el('p','','field-hint'),error=el('p','','notice error'),form=el('section');
  source.id='table-geometry-source';status.id='table-geometry-status';status.setAttribute('role','status');error.id='table-geometry-error';error.setAttribute('role','alert');
  const tableSelect=el('select'),cellSelect=el('select');tableSelect.id='table-geometry-table';cellSelect.id='table-geometry-cell';
  const originalButton=button('table-geometry-original','Сверить с оригиналом',viewSource);
  const before=el('p','','field-hint'),cellText=el('pre','','structure-source-text');before.id='table-geometry-before';cellText.id='table-geometry-cell-text';
  const bounds=el('div',undefined,'structure-actions'),inputs={};
  for(const [key,label] of [['rowStart','Первая строка'],['rowEnd','Последняя строка'],['columnStart','Первый столбец'],['columnEnd','Последний столбец']]){
    const input=el('input');input.type='number';input.step='1';input.min='1';input.id='table-geometry-'+key;input.addEventListener('input',()=>{if(locked())return;invalidatePlan();});inputs[key]=input;bounds.append(field(label,input));
  }
  const stageButton=button('table-geometry-stage','Добавить изменение',stage),proposals=el('div');proposals.id='table-geometry-proposals';
  const previewButton=button('table-geometry-preview','Проверить изменения',preview),previewArea=el('section');previewArea.id='table-geometry-preview-body';
  const operator=el('input');operator.type='text';operator.maxLength=200;operator.placeholder='Например, инициалы';operator.id='table-geometry-operator';operator.addEventListener('input',()=>{if(locked())return;draft().operatorLabel=operator.value;confirmation.checked=false;updateControls();});
  const confirmation=el('input');confirmation.type='checkbox';confirmation.id='table-geometry-confirm';confirmation.setAttribute('style','width:18px;height:18px;flex:0 0 18px');confirmation.addEventListener('change',updateControls);
  const confirmLabel=el('label',undefined,'check-line');confirmLabel.append(confirmation,dom.createTextNode('Сверил границы с оригиналом. Создать отдельную редакцию таблицы.'));
  const createButton=button('table-geometry-create','Создать новую редакцию',create);
  form.append(field('Таблица',tableSelect),originalButton,field('Ячейка',cellSelect),before,cellText,el('p','Номера начинаются с 1; последняя строка и столбец входят в диапазон. Можно только расширить выбранную ячейку в незаполненные позиции. Текст ячеек не меняется.','field-hint'),bounds,stageButton,proposals,previewButton,previewArea,field('Метка проверки для истории',operator),confirmLabel,createButton);
  container.append(el('h3','Границы ячеек таблицы'),el('p','Сверьте объединённые ячейки с исходным файлом. Изменения сохраняются в новом документе; исходное извлечение и прежние результаты остаются.','field-hint'),source,status,error,form);
  const drafts=new Map();let context=null,tables=[],active=null;
  const locked=()=>Boolean(active)||isBusy();
  const draft=()=>context?.tables.get(tableSelect.value);
  const snapshot=()=>tables.find(table=>table.clauseId===tableSelect.value)?.snapshot;
  const selectedCell=()=>snapshot()?.cells.find(cell=>cell.id===cellSelect.value);
  const matching=ref=>{const current=getDocument();return current?.id===ref.document.id&&fingerprint(current)===ref.fingerprint;};
  function report(cause){error.textContent=String(cause?.message||cause);error.hidden=false;onError(cause instanceof Error?cause:Error(error.textContent));}
  function invalidatePlan(){if(draft())draft().plan=null;confirmation.checked=false;previewArea.replaceChildren();updateControls();}
  function updateControls(){
    const blocked=locked(),current=draft(),cell=selectedCell();
    for(const node of [tableSelect,cellSelect,operator,...Object.values(inputs)])node.disabled=blocked||!current;
    originalButton.hidden=typeof onViewSource!=='function';originalButton.disabled=blocked||!getDocument();
    stageButton.disabled=blocked||!cell;previewButton.disabled=blocked||!current?.changes.size;
    confirmation.disabled=blocked||!current?.plan;
    createButton.disabled=blocked||!current?.plan||!confirmation.checked||!current.operatorLabel?.trim();
  }
  function renderPlan(){
    previewArea.replaceChildren();const proposed=draft()?.plan;if(!proposed)return;
    previewArea.append(el('h4','Изменения после проверки'));
    for(const change of proposed.changes){const cell=snapshot().cells.find(item=>item.id===change.cellId);previewArea.append(el('pre',cell.sourceText||'[пустая ячейка]','structure-source-text'),el('p','Было: '+formatRange(change.before)+'. Будет: '+formatRange(change.after)+'.'));
    }
    previewArea.append(el('p','Текст и числа ячеек сохраняются. Старые переводы относятся к прежнему документу.','field-hint'));
    for(const item of proposed.diagnostics||[])if(item.message)previewArea.append(el('p',item.message,'field-hint'));
  }
  function renderProposals(){
    proposals.replaceChildren();const current=draft();if(!current)return;
    proposals.append(el('p',current.changes.size?'Изменений в выбранной таблице: '+current.changes.size:'Изменения ещё не выбраны.','field-hint'));
    for(const change of current.changes.values()){
      const cell=snapshot().cells.find(item=>item.id===change.cellId),row=el('article');row.append(el('pre',cell.sourceText||'[пустая ячейка]','structure-source-text'),el('p','Было: '+formatRange(change.before)+'. Предложено: '+formatRange(change.after)+'.'));
      const remove=button('', 'Убрать изменение',()=>{if(locked())return;current.changes.delete(change.cellId);invalidatePlan();renderProposals();fillCell();});remove.dataset.geometryRemove=change.cellId;remove.disabled=locked();row.append(remove);proposals.append(row);
    }
  }
  function fillCell(){
    const cell=selectedCell(),current=draft(),table=snapshot();if(!cell)return;
    current.cellId=cell.id;const after=current.changes.get(cell.id)?.after||range(cell);
    before.textContent='Сейчас: '+formatRange(cell)+'.';cellText.textContent=cell.sourceText||'[пустая ячейка]';
    for(const [key,input] of Object.entries(inputs)){input.value=String(after[key]+(key.endsWith('Start')?1:0));input.max=String(key.startsWith('row')?table.numRows:table.numCols);}
    updateControls();
  }
  function renderTable(){
    cellSelect.replaceChildren();confirmation.checked=false;const table=snapshot(),current=draft();if(!table||!current)return;
    for(const [index,cell] of table.cells.entries()){const option=el('option',`Ячейка ${index+1} · ${formatRange(cell)} · ${cell.sourceText.slice(0,70)||'пусто'}`);option.value=cell.id;cellSelect.append(option);}
    cellSelect.value=table.cells.some(cell=>cell.id===current.cellId)?current.cellId:table.cells[0]?.id||'';
    operator.value=current.operatorLabel;renderProposals();renderPlan();fillCell();updateControls();
  }
  function sync(){
    const document=getDocument(),identity=fingerprint(document);if(context?.fingerprint===identity){renderProposals();updateControls();return;}
    confirmation.checked=false;previewArea.replaceChildren();proposals.replaceChildren();operator.value='';cellSelect.replaceChildren();cellText.textContent='';before.textContent='';for(const input of Object.values(inputs))input.value='';error.hidden=true;tables=[];context=null;tableSelect.replaceChildren();
    source.textContent=document?'Источник: '+document.name:'Выберите исходный документ.';
    if(document){const previous=drafts.get(document.id);context=previous?.fingerprint===identity?previous:{documentId:document.id,fingerprint:identity,tables:new Map(),selectedClauseId:''};drafts.set(document.id,context);
      if(previous&&previous.fingerprint!==identity)status.textContent='Источник изменился. Прежние предложения границ сброшены.';else status.textContent='';
      for(const [index,clause] of (document.clauses||[]).entries())if(nativeProtocols.has(clause.table?.protocol)){
        try{const table=readTable(document,clause.id);if(!table)continue;tables.push({clauseId:clause.id,snapshot:table});const option=el('option',`Таблица ${tables.length} · исходный фрагмент ${index+1} · ${table.numRows} × ${table.numCols}`);option.value=clause.id;tableSelect.append(option);if(!context.tables.has(clause.id))context.tables.set(clause.id,{changes:new Map(),plan:null,cellId:'',operatorLabel:''});}catch(cause){report(cause);}
      }
    }
    form.hidden=!tables.length;
    if(!tables.length){status.textContent=document?'Для этого документа нет доступной карты ячеек локального извлечения. Остальная работа с документом доступна.':'Добавьте документ, чтобы проверить таблицу.';updateControls();return;}
    tableSelect.value=tables.some(table=>table.clauseId===context.selectedClauseId)?context.selectedClauseId:tables[0].clauseId;context.selectedClauseId=tableSelect.value;renderTable();
  }
  function stage(){
    if(locked()||!selectedCell())return;error.hidden=true;const cell=selectedCell(),after={};
    try{for(const [key,input] of Object.entries(inputs)){const value=Number(input.value);if(!input.value.trim()||!Number.isSafeInteger(value)||value<1)throw Error('Введите целые положительные номера строк и столбцов.');after[key]=value-(key.endsWith('Start')?1:0);}
      const before=range(cell);if(JSON.stringify(before)===JSON.stringify(after))throw Error('Границы ячейки не изменились.');
      draft().changes.set(cell.id,{cellId:cell.id,before,after});invalidatePlan();renderProposals();status.textContent='Изменение добавлено в предложение. Проверьте весь выбранный набор перед созданием редакции.';
    }catch(cause){report(cause);}
  }
  function finish(op){if(active!==op)return;active=null;onBusyChange(false);sync();}
  async function preview(){
    if(locked()||!draft()?.changes.size)return;const current=draft(),document=clone(getDocument()),op={document,fingerprint:fingerprint(document)};active=op;invalidatePlan();error.hidden=true;onBusyChange(true);updateControls();
    try{const proposed=await prepare({document,clauseId:tableSelect.value,expectedSourceTableSha256:snapshot().sourceTableSha256,changes:clone([...current.changes.values()])});if(!matching(op)||draft()!==current)throw Error('Выбранный исходник изменился. Проверьте новую таблицу.');if(proposed?.source?.documentId!==document.id||proposed.source.clauseId!==tableSelect.value||!Array.isArray(proposed.changes))throw Error('Не получен план для выбранной таблицы.');current.plan=proposed;renderPlan();status.textContent='План проверен. Сверьте границы с исходником и подтвердите новую редакцию.';}catch(cause){report(cause);}finally{finish(op);}
  }
  async function create(){
    if(locked()||createButton.disabled)return;const current=draft(),document=clone(getDocument()),op={document,fingerprint:fingerprint(document)};active=op;error.hidden=true;onBusyChange(true);updateControls();
    try{const revised=await apply({document,plan:current.plan,decision:{confirmed:true,operatorLabel:current.operatorLabel.trim()}});if(!matching(op)||draft()!==current)throw Error('Источник изменился. Новая редакция не добавлена.');if(!revised?.id||revised.id===document.id||!Array.isArray(revised.clauses))throw Error('Не получена отдельная новая редакция.');const saved=await onCreated(revised);current.changes.clear();current.plan=null;confirmation.checked=false;sync();status.textContent=saved===false?'Новая редакция доступна только в этой вкладке: сохранение не удалось. Скачайте проект.':'Новая редакция создана отдельно. Исходник сохранён; перевод для новой редакции запускается отдельно.';}catch(cause){report(cause);}finally{finish(op);}
  }
  async function viewSource(){if(locked()||typeof onViewSource!=='function')return;try{await onViewSource(getDocument(),tableSelect.value);}catch(cause){report(cause);}}
  function reset(){if(active)return false;drafts.clear();context=null;sync();return true;}
  function discardDocument(documentId){if(locked()||typeof documentId!=='string')return false;drafts.delete(documentId);if(context?.documentId===documentId)context=null;sync();return true;}
  tableSelect.addEventListener('change',()=>{if(locked())return;context.selectedClauseId=tableSelect.value;renderTable();});cellSelect.addEventListener('change',()=>{if(locked())return;confirmation.checked=false;fillCell();});
  sync();return {sync,reset,discardDocument,busy:()=>Boolean(active),dirty:()=>[...drafts.values()].some(doc=>[...doc.tables.values()].some(table=>table.changes.size)),preview,create};
}
