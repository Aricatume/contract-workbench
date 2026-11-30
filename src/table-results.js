// Cell identities/geometry are never editable here. Only translated strings are.
const element=(dom,tag,text,className)=>{const node=dom.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
const coordinate=cell=>{
 const range=(start,end)=>end===start+1?String(start+1):`${start+1}–${end}`;
 return `${cell.rowEnd===cell.rowStart+1?'Строка':'Строки'} ${range(cell.rowStart,cell.rowEnd)}, ${cell.columnEnd===cell.columnStart+1?'столбец':'столбцы'} ${range(cell.columnStart,cell.columnEnd)}`;
};
function valuesFor(snapshot,cells){
 if(!Array.isArray(snapshot?.cells)||!snapshot.cells.length)throw Error('Нет проверенных ячеек таблицы.');
 if(cells===undefined)return new Map(snapshot.cells.map(c=>[c.id,c.sourceText]));
 if(!Array.isArray(cells)||cells.length!==snapshot.cells.length)throw Error('Перевод не покрывает все ячейки таблицы.');
 const values=new Map();for(const c of cells){if(typeof c?.cellId!=='string'||typeof c.text!=='string'||values.has(c.cellId))throw Error('Повреждён перевод ячеек.');values.set(c.cellId,c.text);}
 if(snapshot.cells.some(c=>!values.has(c.id)))throw Error('Перевод относится к другим ячейкам.');return values;
}
function explainHoles(dom,snapshot,container){if(snapshot.holes?.length)container.append(element(dom,'p','В извлечении есть незаполненные позиции. Их содержимое не установлено; перевод не восстанавливает его автоматически.','notice warning'));}

export function renderTableValues(dom,snapshot,cells,reviewDiagnostics=[]){
 const values=valuesFor(snapshot,cells),container=element(dom,'div',undefined,'table-values');explainHoles(dom,snapshot,container);
 if(reviewDiagnostics.length)container.append(element(dom,'p','Сохранённый перевод требует проверки. Исходный ответ сохранён; исправьте отмеченные ячейки перед скачиванием договора.','notice warning'));
 for(const cell of snapshot.cells){const item=element(dom,'div',undefined,'table-value');item.append(element(dom,'strong',coordinate(cell),'table-cell-coordinate'));const text=values.get(cell.id);item.append(element(dom,'div',text===''?'[Пустая ячейка]':text,'table-cell-text'+(text===''?' muted':'')));for(const issue of reviewDiagnostics.filter(issue=>issue.cellId===cell.id))item.append(element(dom,'p',issue.message,'notice warning'));container.append(item);}return container;
}

export function renderTableTranslationEditor({dom,snapshot,cells,originalCells,draft,savedReason='',idPrefix,disabled=false,onChange}){
 const base=valuesFor(snapshot,cells),current=valuesFor(snapshot,draft?.cells||cells),container=element(dom,'details',undefined,'translation-editor table-translation-editor');
 container.append(element(dom,'summary','Исправить перевод по ячейкам'),element(dom,'p','Редактируется только текст. Расположение и объединения ячеек остаются как в выбранном исходнике. Изменения попадут в выгрузку после сохранения.','field-hint'));
 const inputs=new Map();let reason;
 const update=()=>{const next=snapshot.cells.map(c=>({cellId:c.id,text:inputs.get(c.id).value}));const changed=next.some(c=>c.text!==base.get(c.cellId))||reason.value!==savedReason;onChange(changed?{cells:next,reason:reason.value}:null);};
 snapshot.cells.forEach((cell,index)=>{
  const item=element(dom,'div',undefined,'table-cell-editor'),label=element(dom,'label',coordinate(cell)),input=element(dom,'textarea');input.id=`${idPrefix}-cell-${index+1}`;label.htmlFor=input.id;input.dataset.tableCellId=cell.id;input.value=current.get(cell.id);input.rows=Math.min(8,Math.max(2,input.value.split('\n').length));input.maxLength=40000;input.disabled=disabled;inputs.set(cell.id,input);input.addEventListener('input',update);
  const source=element(dom,'details',undefined,'table-cell-source');source.append(element(dom,'summary','Исходный текст'),element(dom,'div',cell.sourceText===''?'[Пустая ячейка]':cell.sourceText,'table-cell-text'));
  item.append(label,source,input);container.append(item);
 });
 const reasonLabel=element(dom,'label','Причина исправления · необязательно');reason=element(dom,'textarea');reason.id=idPrefix+'-reason';reasonLabel.htmlFor=reason.id;reason.rows=2;reason.maxLength=1000;reason.value=draft?.reason??savedReason;reason.disabled=disabled;reason.addEventListener('input',update);container.append(reasonLabel,reason);
 if(originalCells){const original=element(dom,'details',undefined,'model-original');original.append(element(dom,'summary','Первоначальный перевод'),renderTableValues(dom,snapshot,originalCells));container.append(original);}return container;
}
