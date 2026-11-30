import {createHash,randomUUID} from 'node:crypto';
import {parseDecimal} from './legal-rules.js';
import {sourceArtifactState} from './source-artifacts.js';

const field=(key,label,en,group,maxLength=500)=>({key,label,en,group,maxLength});
export const packetSchema={version:1,maxRows:30,
 fields:[
  field('sellerName','Продавец — наименование','Seller','Стороны'),field('sellerCountry','Страна продавца','Seller country','Стороны',100),field('sellerAddress','Адрес продавца','Seller address','Стороны',1000),field('sellerRegistrationId','Регистрационный или налоговый номер продавца','Seller registration or tax ID','Стороны',100),
  field('buyerName','Покупатель — наименование','Buyer','Стороны'),field('buyerCountry','Страна покупателя','Buyer country','Стороны',100),field('buyerAddress','Адрес покупателя','Buyer address','Стороны',1000),field('buyerRegistrationId','Регистрационный или налоговый номер покупателя','Buyer registration or tax ID','Стороны',100),
  field('shipperName','Грузоотправитель','Shipper','Стороны'),field('shipperAddress','Адрес грузоотправителя','Shipper address','Стороны',1000),field('consigneeName','Грузополучатель','Consignee','Стороны'),field('consigneeAddress','Адрес грузополучателя','Consignee address','Стороны',1000),
  field('sellerBankName','Банк продавца','Seller bank','Банковские реквизиты'),field('sellerAccount','Счёт продавца','Seller account','Банковские реквизиты',200),field('sellerSwift','SWIFT BIC банка продавца','Seller bank SWIFT BIC','Банковские реквизиты',50),field('sellerBeneficiary','Получатель платежа','Payment beneficiary','Банковские реквизиты'),
  field('contractNumber','Номер договора','Contract number','Договор и партия',100),field('contractDate','Дата договора','Contract date','Договор и партия',80),field('specNumber','Номер спецификации','Specification number','Договор и партия',100),field('specDate','Дата спецификации','Specification date','Договор и партия',80),
  field('currency','Валюта стоимости партии','Currency','Договор и партия',30),field('contractAmount','Полная сумма договора если известна','Total contract amount if known','Договор и партия',80),field('paymentTerms','Условия оплаты без изменения смысла','Payment terms','Договор и партия',2000),field('deliveryTerms','Условия поставки и редакция Incoterms если согласованы','Delivery terms and Incoterms edition if agreed','Договор и партия',1000),field('deliveryPlace','Названное место поставки','Named place of delivery','Договор и партия',500),field('deliveryPeriod','Срок и событие начала его отсчёта','Delivery period and starting event','Договор и партия',1000),
  field('invoiceNumber','Номер инвойса','Invoice number','Отгрузочные сведения',100),field('invoiceDate','Дата инвойса','Invoice date','Отгрузочные сведения',80),field('packingListNumber','Номер упаковочного листа','Packing list number','Отгрузочные сведения',100),field('packingListDate','Дата упаковочного листа','Packing list date','Отгрузочные сведения',80),field('shipmentDate','Дата отгрузки если установлена','Shipment date if established','Отгрузочные сведения',80),field('transportMode','Вид транспорта','Mode of transport','Отгрузочные сведения',100),field('carrier','Перевозчик','Carrier','Отгрузочные сведения'),field('routeFrom','Пункт отправления','Place of dispatch','Отгрузочные сведения'),field('routeTo','Пункт назначения','Destination','Отгрузочные сведения'),field('notes','Дополнительные согласованные сведения','Additional agreed information','Дополнительно',2000)
 ],
 itemFields:[field('description','Наименование товара','Goods description','Товар',2000),field('model','Модель или артикул','Model or article','Товар',300),field('characteristics','Характеристики и комплектация','Specifications','Товар',2000),field('quantity','Количество','Quantity','Товар',80),field('unit','Единица количества','Unit','Товар',60),field('unitPrice','Цена за единицу','Unit price','Товар',80),field('amount','Заявленная сумма строки если известна','Declared line amount if known','Товар',80),field('originCountry','Страна происхождения товара','Country of origin','Товар',100),field('hsCode','Заявленный HS или ТН ВЭД без автоматической классификации','Declared HS or commodity code','Товар',100)],
 packageFields:[field('marks','Маркировка мест','Package marks','Упаковка',500),field('kind','Вид упаковки','Type of package','Упаковка',200),field('count','Количество мест в этой строке','Packages in this row','Упаковка',80),field('quantity','Количество товара в этой строке упаковки','Goods quantity in this packing row','Упаковка',80),field('unit','Единица количества товара','Goods quantity unit','Упаковка',60),field('netWeight','Общий вес нетто этой строки в кг','Total net weight for this row kg','Упаковка',80),field('grossWeight','Общий вес брутто этой строки в кг','Total gross weight for this row kg','Упаковка',80),field('dimensions','Габариты с единицами измерения','Dimensions including units','Упаковка',300)],
 references:[{title:'ITA Common Export Documents',url:'https://www.trade.gov/common-export-documents',checkedAt:'2026-11-28',use:'General document vocabulary only; US legal requirements are not applied to Russia or China.'}],
 scope:'Подготовительные макеты для согласования. Полнота юридических требований и факт отгрузки не подтверждаются.'
};
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const empty=()=>({value:'',origin:{kind:'unknown'}});
const emptyFields=definitions=>Object.fromEntries(definitions.map(def=>[def.key,empty()]));
// Exact text alone does not protect against taking “10” out of “10000”.
// A quoted selection must also preserve each numerical token it touches.
const containsCompleteNumbers=(text,selection)=>{
 const spans=[...text.matchAll(/[+-]?\d+(?:[.,]\d+|[ \u00a0\u202f]\d{3}(?!\d))*/gu)].map(match=>[match.index,match.index+match[0].length]);
 for(let start=text.indexOf(selection);start!==-1;start=text.indexOf(selection,start+1)){
  const end=start+selection.length;
  if(!spans.some(([left,right])=>left<start&&start<right||left<end&&end<right))return true;
 }
 return false;
};
const initialInput=()=>({fields:emptyFields(packetSchema.fields),items:[],packages:[]});
export const packetSourceHash=document=>{const state=sourceArtifactState(document);return hash({id:document.id,name:document.name,clauses:document.clauses,...(state?{sourceArtifactManifest:state.manifest}:{})});};
export function createPacket(document){
 const now=new Date().toISOString();return {id:randomUUID(),schemaVersion:1,version:0,source:{documentId:document.id,name:document.name,sha256:packetSourceHash(document),document:structuredClone(document)},...initialInput(),history:[],createdAt:now,updatedAt:now};
}
function normalizeFields(raw,definitions,source){
 if(!object(raw)||Object.keys(raw).some(key=>!definitions.some(def=>def.key===key)))fail('Пакет содержит неизвестные поля.');
 return Object.fromEntries(definitions.map(def=>{
  const entry=raw[def.key]??empty();
  if(!object(entry)||Object.keys(entry).some(key=>!['value','origin'].includes(key))||typeof entry.value!=='string'||entry.value.length>def.maxLength||/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(entry.value))fail('Проверьте значение поля «'+def.label+'».');
  const value=entry.value.trim(),origin=entry.origin;
  if(!object(origin)||!['unknown','user','quote'].includes(origin.kind))fail('Не указано происхождение поля «'+def.label+'».');
  if(!value){if(origin.kind!=='unknown')fail('Пустое поле должно оставаться неизвестным.');return [def.key,empty()];}
  if(origin.kind==='unknown')fail('Для заполненного поля укажите источник значения.');
  if(origin.kind==='user'){if(Object.keys(origin).some(key=>key!=='kind'))fail('Введённое вручную значение не должно сохранять чужую цитату.');return [def.key,{value,origin:{kind:'user'}}];}
  if(Object.keys(origin).some(key=>!['kind','documentId','clauseId','quote'].includes(key))||origin.documentId!==source.id||typeof origin.clauseId!=='string'||typeof origin.quote!=='string'||!origin.quote||origin.quote.length>4000)fail('Цитата поля должна относиться к выбранному исходнику.');
  const clause=source.clauses.find(item=>item.id===origin.clauseId);
  if(!clause||!containsCompleteNumbers(clause.text,origin.quote)||!containsCompleteNumbers(origin.quote,value))fail('Значение и точная цитата не найдены целиком в указанном пункте. Числа нельзя обрезать внутри значения. После ручного изменения отметьте значение как введённое вручную.');
  return [def.key,{value,origin:{kind:'quote',documentId:source.id,clauseId:origin.clauseId,quote:origin.quote}}];
 }));
}
export function normalizePacketInput(raw,source){
 if(!object(raw)||!Array.isArray(raw.items)||!Array.isArray(raw.packages)||raw.items.length>packetSchema.maxRows||raw.packages.length>packetSchema.maxRows)fail('В пакете допускается до 30 товарных и 30 упаковочных строк.');
 const seen=new Set();
 const rows=(values,definitions,packing=false)=>values.map(row=>{
  if(!object(row)||typeof row.id!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(row.id)||seen.has(row.id))fail('Идентификаторы строк пакета должны быть различными.');seen.add(row.id);
  if(Object.keys(row).some(key=>!['id','fields',...(packing?['itemIds']:[])].includes(key)))fail('Неизвестное свойство строки пакета.');
  const result={id:row.id,fields:normalizeFields(row.fields,definitions,source)};
  if(packing){if(!Array.isArray(row.itemIds)||new Set(row.itemIds).size!==row.itemIds.length||row.itemIds.some(id=>!raw.items.some(item=>item.id===id)))fail('Упаковочная строка ссылается на неизвестный или повторный товар.');result.itemIds=[...row.itemIds];}
  return result;
 });
 return {fields:normalizeFields(raw.fields,packetSchema.fields,source),items:rows(raw.items,packetSchema.itemFields),packages:rows(raw.packages,packetSchema.packageFields,true)};
}
const inputOf=packet=>({fields:packet.fields,items:packet.items,packages:packet.packages});
export function validatePacket(packet){
 if(!object(packet)||packet.schemaVersion!==1||typeof packet.id!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(packet.id)||!Number.isInteger(packet.version)||packet.version<0||packet.version>50||!object(packet.source)||!object(packet.source.document)||!Array.isArray(packet.source.document.clauses)||packet.source.documentId!==packet.source.document.id||packet.source.name!==packet.source.document.name||packet.source.sha256!==packetSourceHash(packet.source.document)||!Array.isArray(packet.history)||packet.history.length!==packet.version)fail('Повреждён сохранённый пакет документов.');
 let previous=initialInput();
 for(const [index,entry]of packet.history.entries()){
  if(!object(entry)||entry.version!==index+1||entry.previousSha256!==hash(previous)||typeof entry.savedAt!=='string')fail('Повреждена история пакета документов.');
  const next=normalizePacketInput(entry.snapshot,packet.source.document);
  if(hash(next)!==entry.sha256||hash(next)!==hash(entry.snapshot))fail('Снимок истории пакета не соответствует контрольной сумме.');previous=next;
 }
 const current=normalizePacketInput(inputOf(packet),packet.source.document);
 if(hash(current)!==hash(previous)||hash(current)!==hash(inputOf(packet)))fail('Текущие значения пакета изменены без записи в историю.');
 if(Buffer.byteLength(JSON.stringify(packet),'utf8')>2_000_000)fail('История пакета превысила 2 МБ. Скачайте JSON перед созданием нового пакета.');
 return packet;
}
export function updatePacket(packet,request){
 validatePacket(packet);if(request?.expectedVersion!==packet.version)fail('Пакет уже изменён в другой вкладке. Загрузите сохранённую версию перед редактированием.',409);
 const next=normalizePacketInput(request,packet.source.document);if(hash(next)===hash(inputOf(packet)))return packet;
 if(packet.version>=50)fail('В пакете сохранено 50 версий. Скачайте JSON перед созданием нового пакета.');
 const now=new Date().toISOString(),version=packet.version+1;
 return validatePacket({...packet,...next,version,updatedAt:now,history:[...packet.history,{version,savedAt:now,previousSha256:hash(inputOf(packet)),sha256:hash(next),snapshot:structuredClone(next)}]});
}
function decimalText(decimal){if(!decimal)return null;const digits=decimal.units.toString().padStart(decimal.scale+1,'0');return decimal.scale?(digits.slice(0,-decimal.scale)+'.'+digits.slice(-decimal.scale)).replace(/\.?0+$/,''):digits;}
function add(values){if(!values.length||values.some(value=>!value))return null;const scale=Math.max(...values.map(value=>value.scale));return {units:values.reduce((sum,value)=>sum+value.units*10n**BigInt(scale-value.scale),0n),scale};}
const equal=(a,b)=>a.units*10n**BigInt(b.scale)===b.units*10n**BigInt(a.scale);
const less=(a,b)=>a.units*10n**BigInt(b.scale)<b.units*10n**BigInt(a.scale);
export function previewPacket(packet,input=inputOf(packet)){
 const data=normalizePacketInput(input,packet.source.document),issues=[];const value=(fields,key)=>fields[key]?.value||'';
 const issue=(message,path,severity='warning')=>issues.push({severity,message,path});
 const numeric=(fields,key,path,positive=false,integer=false)=>{
  const raw=value(fields,key);if(!raw)return null;const number=parseDecimal(raw);
  if(!number||positive&&number.units===0n||integer&&number.units%10n**BigInt(number.scale)!==0n){issue('Проверьте числовое значение без валюты и единиц измерения: '+raw,path,'conflict');return null;}return number;
 };
 const rows=data.items.map(row=>{
  const quantity=numeric(row.fields,'quantity','items.'+row.id+'.quantity',true),price=numeric(row.fields,'unitPrice','items.'+row.id+'.unitPrice'),declared=numeric(row.fields,'amount','items.'+row.id+'.amount');
  const calculated=quantity&&price?{units:quantity.units*price.units,scale:quantity.scale+price.scale}:null;
  const mismatch=!!declared&&!!calculated&&!equal(declared,calculated),conflict=mismatch||!!value(row.fields,'amount')&&!declared||!!value(row.fields,'quantity')&&!quantity||!!value(row.fields,'unitPrice')&&!price;
  if(mismatch)issue('Заявленная сумма строки не совпадает с количеством, умноженным на цену.','items.'+row.id+'.amount','conflict');
  const effective=conflict?null:declared||calculated;
  if(value(row.fields,'hsCode'))issue('Товарный код введён пользователем; классификация и применимость не проверены.','items.'+row.id+'.hsCode');
  return {itemId:row.id,declared:decimalText(declared),calculated:decimalText(calculated),effective:decimalText(effective),conflict,decimal:effective};
 });
 const total=add(rows.map(row=>row.decimal));
 const contract=numeric(data.fields,'contractAmount','fields.contractAmount');if(contract&&total&&!equal(contract,total))issue('Сумма партии отличается от полной суммы договора. Это может быть отдельная партия; назначение сумм нужно согласовать.','fields.contractAmount');
 const weights=data.packages.map(row=>{
  const net=numeric(row.fields,'netWeight','packages.'+row.id+'.netWeight'),gross=numeric(row.fields,'grossWeight','packages.'+row.id+'.grossWeight'),count=numeric(row.fields,'count','packages.'+row.id+'.count',true,true);
  numeric(row.fields,'quantity','packages.'+row.id+'.quantity',true);
  if(net&&gross&&less(gross,net))issue('Вес брутто меньше веса нетто этой упаковочной строки.','packages.'+row.id+'.grossWeight','conflict');
  if(!row.itemIds.length)issue('Упаковочная строка пока не связана с товаром.','packages.'+row.id+'.itemIds');
  if(value(row.fields,'dimensions')&&!/[A-Za-zА-Яа-яЁё]/u.test(value(row.fields,'dimensions')))issue('Укажите единицы измерения габаритов.','packages.'+row.id+'.dimensions');
  return {net,gross,count};
 });
 const parties=['sellerName','sellerAddress','sellerCountry','sellerRegistrationId','buyerName','buyerAddress','buyerCountry','buyerRegistrationId'];
 const bank=['sellerBeneficiary','sellerBankName','sellerAccount','sellerSwift'];
 const requirements={specification:['contractNumber','contractDate','specNumber','specDate',...parties,'currency','paymentTerms','deliveryTerms','deliveryPlace','deliveryPeriod','contractAmount'],invoice:['invoiceNumber','invoiceDate','contractNumber','contractDate',...parties,'currency','paymentTerms','deliveryTerms','deliveryPlace',...(bank.some(key=>value(data.fields,key))?bank:[])],packing:['packingListNumber','packingListDate','invoiceNumber','contractNumber','shipperName','shipperAddress','consigneeName','consigneeAddress','shipmentDate','transportMode','carrier','routeFrom','routeTo']};
 if(value(data.fields,'notes'))for(const keys of Object.values(requirements))keys.push('notes');
 const documents={};
 for(const [type,keys]of Object.entries(requirements)){
  const missing=keys.filter(key=>!value(data.fields,key)).map(key=>({path:'fields.'+key,label:packetSchema.fields.find(def=>def.key===key).label}));let expectedCount=keys.length;
  if(!data.items.length){missing.push({path:'items',label:'Строки товара'});expectedCount++;}
  for(const row of data.items){
   const keys=type==='packing'?['description']:['description','model','characteristics','quantity','unit','unitPrice',...(value(row.fields,'originCountry')||value(row.fields,'hsCode')?['originCountry','hsCode']:[])];
   for(const key of keys){expectedCount++;if(!value(row.fields,key))missing.push({path:'items.'+row.id+'.'+key,label:'Товар '+(data.items.indexOf(row)+1)+' — '+packetSchema.itemFields.find(def=>def.key===key).label});}
   if(type!=='packing'){expectedCount++;if(rows.find(item=>item.itemId===row.id).effective===null)missing.push({path:'items.'+row.id+'.amount',label:'Товар '+(data.items.indexOf(row)+1)+' — сумма строки: заявленная либо рассчитанная без расхождений'});}
  }
  if(type==='packing'){
   if(!data.packages.length){missing.push({path:'packages',label:'Строки упаковки'});expectedCount++;}
   for(const row of data.packages)for(const key of ['marks','kind','count','quantity','unit','netWeight','grossWeight',...(value(row.fields,'dimensions')?['dimensions']:[])]){expectedCount++;if(!value(row.fields,key))missing.push({path:'packages.'+row.id+'.'+key,label:'Упаковка '+(data.packages.indexOf(row)+1)+' — '+packetSchema.packageFields.find(def=>def.key===key).label});}
  }
  documents[type]={missing,filledCount:expectedCount-missing.length,expectedCount};
 }
 const provenance={unknown:0,user:0,quote:0};for(const fields of [data.fields,...data.items.map(row=>row.fields),...data.packages.map(row=>row.fields)])for(const entry of Object.values(fields))provenance[entry.origin.kind]++;
 return {documents,issues,totals:{currency:value(data.fields,'currency')||null,amount:decimalText(total),netWeight:decimalText(add(weights.map(row=>row.net))),grossWeight:decimalText(add(weights.map(row=>row.gross))),packageCount:decimalText(add(weights.map(row=>row.count)))},itemAmounts:rows.map(({decimal,...row})=>row),provenance,scope:packetSchema.scope,shipmentConfirmed:false,legalCompleteness:'not_assessed',calculations:'Точные десятичные значения без округления, налогов и конвертации валют. Веса указаны для всей упаковочной строки, без умножения на число мест.'};
}
