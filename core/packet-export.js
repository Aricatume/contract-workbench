import {packetSchema,validatePacket,previewPacket} from './document-packets.js';
const UNKNOWN='[Не указано / Not set]';
const names={specification:'Проект спецификации',invoice:'Проект коммерческого инвойса',packing:'Макет упаковочного листа',checklist:'Вопросы для согласования пакета'};
const english={specification:'Specification draft',invoice:'Commercial invoice draft',packing:'Packing list draft',checklist:'Document preparation checklist'};
const filenames={specification:'specification-draft.docx',invoice:'invoice-draft.docx',packing:'packing-list-draft.docx',checklist:'document-checklist.docx'};
const err=message=>{throw Object.assign(new Error(message),{status:400});};
const v=(fields,key)=>fields[key]?.value||UNKNOWN;

export async function packetDocx(packet,type,{docx}={}){
 validatePacket(packet);if(!names[type])err('Неизвестный вид документа пакета.');
 const d=docx||await import('docx');
 const {Document,Packer,Paragraph,TextRun,Table,TableRow,TableCell,WidthType,HeadingLevel,AlignmentType,VerticalAlign,Footer,PageNumber,BorderStyle}=d;
 const preview=previewPacket(packet),fields=packet.fields;
 const p=(text,options={})=>new Paragraph({...options,spacing:{after:110,line:260,...options.spacing},children:String(text).split('\n').map((line,index)=>new TextRun({text:line,font:{name:'Calibri',eastAsia:'Songti SC'},size:22,...options.run,...(index?{break:1}:{})}))});
 const h=text=>p(text,{heading:HeadingLevel.HEADING_1,spacing:{before:240,after:100},keepNext:true,run:{bold:true,size:26,color:'000000'}});
 const field=key=>{const def=packetSchema.fields.find(item=>item.key===key);return p(def.label+' / '+def.en+': '+v(fields,key));};
 const border={style:BorderStyle.SINGLE,size:4,color:'D9D9D9'};
 const table=(headers,rows,widths)=>new Table({width:{size:9360,type:WidthType.DXA},columnWidths:widths,layout:'fixed',borders:{top:border,bottom:border,left:border,right:border,insideHorizontal:border,insideVertical:border},rows:[headers,...rows].map((row,index)=>new TableRow({tableHeader:index===0,cantSplit:false,children:row.map((text,column)=>new TableCell({width:{size:widths[column],type:WidthType.DXA},verticalAlign:VerticalAlign.CENTER,shading:{fill:index===0?'DCE6F1':'FFFFFF'},margins:{top:100,bottom:100,left:110,right:110},children:String(text).split('\n').map(line=>p(line,{alignment:column===0?AlignmentType.CENTER:AlignmentType.LEFT,spacing:{after:50,line:240},run:{size:20,bold:index===0,color:'000000'}}))}))}))});
 const body=[p(names[type],{heading:HeadingLevel.TITLE,spacing:{after:90},run:{size:34,bold:true,color:'000000'}}),p(english[type],{run:{size:24,color:'000000'}}),p('Для согласования и заполнения. Сведения об отгрузке не подтверждены.\nFor review and completion. Shipment details are not confirmed.',{run:{bold:true,size:21}})];
 const parties=()=>{
  body.push(h('Стороны / Parties'));
  for(const key of ['sellerName','sellerAddress','sellerCountry','sellerRegistrationId','buyerName','buyerAddress','buyerCountry','buyerRegistrationId'])body.push(field(key));
 };
 const sourceRef=()=>body.push(p('Исходник / Source: '+packet.source.name+'\nВерсия пакета / Packet version: '+packet.version,{run:{size:18}}));
 const goods=()=>{
  body.push(h('Товарные строки / Goods'));
  const rows=packet.items.map((row,index)=>{
   const calc=preview.itemAmounts.find(item=>item.itemId===row.id);
   const amount=calc.conflict?'Не согласовано / Unresolved\nЗаявлено / Declared: '+v(row.fields,'amount')+'\nРасчёт / Calculated: '+(calc.calculated||UNKNOWN):calc.effective||UNKNOWN;
   return [String(index+1),v(row.fields,'description')+'\nМодель / Model: '+v(row.fields,'model')+'\nХарактеристики / Specifications: '+v(row.fields,'characteristics'),v(row.fields,'quantity')+'\n'+v(row.fields,'unit'),v(row.fields,'unitPrice'),amount];
  });
  body.push(table(['№','Наименование и характеристики\nDescription and specifications','Количество\nQuantity','Цена за единицу\nUnit price','Сумма строки\nLine amount'],rows.length?rows:[['1',UNKNOWN,UNKNOWN,UNKNOWN,UNKNOWN]],[400,3780,1340,1700,2140]));
  body.push(p('Валюта / Currency: '+v(fields,'currency'),{spacing:{before:150}}));
  body.push(p('Итого товарных строк / Goods lines total: '+(preview.totals.amount||UNKNOWN)+' '+(preview.totals.currency||''),{run:{bold:true}}));
  body.push(p('Сумма строки используется как заявленная, если введена; иначе рассчитана как количество × цена. При расхождении обе суммы остаются несогласованными. Налоги, перевозка и конвертация валют не рассчитаны.\nA declared line amount is used when provided; otherwise quantity × unit price is calculated. Discrepancies remain unresolved. Taxes, freight and currency conversion are not calculated.',{run:{size:19}}));
  for(const [index,row]of packet.items.entries())if(row.fields.originCountry.value||row.fields.hsCode.value)body.push(p('Строка / Line '+(index+1)+' — страна происхождения / origin: '+v(row.fields,'originCountry')+'; заявленный код / declared commodity code: '+v(row.fields,'hsCode')+'. Классификация не проверена / Classification not verified.',{run:{size:19}}));
 };
 if(type==='specification'){
  for(const key of ['contractNumber','contractDate','specNumber','specDate'])body.push(field(key));parties();goods();body.push(h('Условия партии / Consignment terms'));
  for(const key of ['paymentTerms','deliveryTerms','deliveryPlace','deliveryPeriod'])body.push(field(key));
  body.push(p('Полная сумма договора, если заявлена / Total contract amount, if declared: '+v(fields,'contractAmount')+' '+(fields.currency.value||'')));
  body.push(h('Согласование / Approval'),p('За продавца / For seller: ____________________\nЗа покупателя / For buyer: ____________________\nДата согласования / Approval date: ____________________'));
 }else if(type==='invoice'){
  for(const key of ['invoiceNumber','invoiceDate','contractNumber','contractDate'])body.push(field(key));parties();goods();body.push(h('Условия / Terms'));
  for(const key of ['paymentTerms','deliveryTerms','deliveryPlace'])body.push(field(key));
  if(['sellerBankName','sellerAccount','sellerSwift','sellerBeneficiary'].some(key=>fields[key].value)){body.push(h('Платёжные реквизиты / Payment details'));for(const key of ['sellerBeneficiary','sellerBankName','sellerAccount','sellerSwift'])body.push(field(key));}
  body.push(p('Проект подлежит проверке и оформлению продавцом. Сам по себе не является выставленным продавцом счётом.\nTo be reviewed and issued by the seller. This draft is not an invoice issued by the seller.'));
 }else if(type==='packing'){
  for(const key of ['packingListNumber','packingListDate','invoiceNumber','contractNumber','shipperName','shipperAddress','consigneeName','consigneeAddress','shipmentDate','transportMode','carrier','routeFrom','routeTo'])body.push(field(key));
  body.push(h('Упаковочные строки / Packing details'));
  const rows=packet.packages.map((row,index)=>[String(index+1),v(row.fields,'marks')+'\n'+v(row.fields,'kind'),row.itemIds.length?row.itemIds.map(id=>{const item=packet.items.find(value=>value.id===id);return 'Строка / Line '+(packet.items.indexOf(item)+1)+': '+v(item.fields,'description');}).join('\n'):UNKNOWN,v(row.fields,'count'),v(row.fields,'quantity')+'\n'+v(row.fields,'unit'),v(row.fields,'netWeight')+' / '+v(row.fields,'grossWeight')]);
  body.push(table(['№','Маркировка и упаковка\nMarks and package type','Товар\nGoods','Места\nPackages','Количество товара\nGoods quantity','Нетто / Брутто кг\nNet / Gross kg'],rows.length?rows:[['1',UNKNOWN,UNKNOWN,UNKNOWN,UNKNOWN,UNKNOWN]],[400,1780,2500,1100,1540,2040]));
  body.push(p('Количество мест / Package count: '+(preview.totals.packageCount||UNKNOWN)+'\nВес нетто кг / Net weight kg: '+(preview.totals.netWeight||UNKNOWN)+'\nВес брутто кг / Gross weight kg: '+(preview.totals.grossWeight||UNKNOWN),{spacing:{before:180},run:{bold:true}}));
  body.push(p('Вес относится ко всей упаковочной строке, без умножения на число мест.\nWeights refer to the entire packing row and are not multiplied by the package count.'));
  for(const [index,row]of packet.packages.entries())if(row.fields.dimensions.value)body.push(p('Габариты строки / Dimensions for row '+(index+1)+': '+row.fields.dimensions.value));
 }else{
  sourceRef();body.push(p('Это список незаполненных полей макетов и расхождений введённых данных. Он не подтверждает полноту обязательных документов для конкретного товара, маршрута, банка или юрисдикции.'));
  body.push(h('Состояние заполнения'));
  for(const [kind,detail]of Object.entries(preview.documents)){
   body.push(h(names[kind]));
   body.push(p('Заполнено полей макета: '+detail.filledCount+' из '+detail.expectedCount+'.'));
   if(detail.missing.length)body.push(p('Уточнить: '+detail.missing.map(missing=>missing.label).join('; ')+'.'));else body.push(p('Поля этого макета заполнены. Правовая достаточность и достоверность значений отдельно не проверены.'));
  }
  body.push(h('Расхождения и вопросы'));if(preview.issues.length)for(const issue of preview.issues)body.push(p(issue.message));else body.push(p('Числовых расхождений в проверяемых заполненных полях не обнаружено. Неизвестные значения не проверялись.'));
  body.push(h('Что получить и подтвердить'),p('Согласовать спецификацию с продавцом. Получить оформленный продавцом инвойс и упаковочный лист с фактическими данными партии. Уточнить у перевозчика или таможенного представителя перечень транспортных, товарных и разрешительных документов для конкретного товара и маршрута. Отдельно согласовать документы для банка. Этот пакет не создаёт такие подтверждения и не устанавливает код ТН ВЭД.'));
  body.push(h('Происхождение заполненных значений'));
  const sources=[...packetSchema.fields.map(def=>({label:def.label,entry:fields[def.key]})),...packet.items.flatMap((row,index)=>packetSchema.itemFields.map(def=>({label:'Товар '+(index+1)+' — '+def.label,entry:row.fields[def.key]}))),...packet.packages.flatMap((row,index)=>packetSchema.packageFields.map(def=>({label:'Упаковка '+(index+1)+' — '+def.label,entry:row.fields[def.key]})))];
  for(const {label,entry}of sources.filter(item=>item.entry.value)){
   body.push(p(label+': '+entry.value,{keepNext:true,run:{bold:true}}));
   body.push(p(entry.origin.kind==='quote'?'Из точной цитаты пункта '+(packet.source.document.clauses.find(clause=>clause.id===entry.origin.clauseId)?.number||entry.origin.clauseId)+':\n'+entry.origin.quote:'Введено вручную. Подтверждающий документ не приложен.',{run:{size:20}}));
  }
 }
 if(type!=='checklist'){
  if(fields.notes.value)body.push(h('Дополнительные сведения / Additional information'),p(fields.notes.value));
  const detail=preview.documents[type];body.push(h('Перед оформлением / Before issuance'),p('Не заполнено полей макета / Unfilled template fields: '+detail.missing.length+'. Подробный список и происхождение значений включены в отдельный чеклист.\nThe separate checklist lists missing fields and the provenance of entered values.'));
  for(const issue of preview.issues)body.push(p('Проверить / Review: '+issue.message,{run:{size:20}}));sourceRef();
 }
 const footer=new Footer({children:[new Paragraph({alignment:AlignmentType.CENTER,children:[new TextRun({text:'DRAFT  Сведения об отгрузке не подтверждены  |  ',size:17,color:'444444'}),new TextRun({children:[PageNumber.CURRENT],size:17})]})]});
 const document=new Document({creator:'Contract Workbench',title:names[type],description:'Draft for agreement and completion',
  styles:{default:{document:{run:{font:'Calibri',size:22,color:'000000'},paragraph:{spacing:{after:110,line:260}}}}},
  sections:[{properties:{page:{size:{width:12240,height:15840},margin:{top:1080,bottom:1080,left:1440,right:1440}}},footers:{default:footer},children:body}]});
 return Packer.toBuffer(document);
}
export async function exportPacket(packet,{type='all',format='zip',docx,zipLibrary}={}){
 validatePacket(packet);
 if(format==='json')return {filename:'document-packet-'+packet.id+'.json',contentType:'application/json; charset=utf-8',buffer:Buffer.from(JSON.stringify({packet,preview:previewPacket(packet)},null,2))};
 if(format==='docx'&&names[type])return {filename:filenames[type],contentType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',buffer:await packetDocx(packet,type,{docx})};
 if(type!=='all'||format!=='zip')err('Выберите DOCX отдельного макета, JSON или ZIP всего пакета.');
 const JSZip=zipLibrary||(await import('jszip')).default,zip=new JSZip();
 for(const kind of Object.keys(names))zip.file(filenames[kind],await packetDocx(packet,kind,{docx}));
 zip.file('document-packet.json',JSON.stringify({packet,preview:previewPacket(packet)},null,2));
 return {filename:'document-drafts-'+packet.id+'.zip',contentType:'application/zip',buffer:await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'})};
}
