// Pure adapter for Docling 2.154.0 / docling-core 2.108.0 (document schema 1.12.0).
// No grid expansion as truth, OCR, network, model, file access or legal inference.
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';

export const DOCLING_ADAPTER_VERSION='docling-adapter/1';
export const DOCLING_LIMITS=Object.freeze({rawBytes:16*1024*1024,textCharacters:180000,clauses:600,sourceBlocks:6000,pages:150,depth:60,tableCells:10000,tableSlots:200000,jsonValues:500000});
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const copy=x=>JSON.parse(JSON.stringify(x));
const fail=(code,message,details={})=>{throw Object.assign(new Error(message),{code,...details});};
const check=(ok,code,message,details)=>{if(!ok)fail(code,message,details);};
const size=x=>new TextEncoder().encode(typeof x==='string'?x:JSON.stringify(x)).length;
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':object(x)?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const hash=x=>bytesToHex(sha256(new TextEncoder().encode(canonical(x))));
const hashText=x=>bytesToHex(sha256(new TextEncoder().encode(x)));
const isText=x=>typeof x==='string'&&!x.includes('\0');
const integer=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const own=(o,k)=>Object.hasOwn(o,k);

function jsonValue(value){
  let count=0;const active=new Set();
  const visit=(v,depth)=>{check(++count<=DOCLING_LIMITS.jsonValues&&depth<=DOCLING_LIMITS.depth,'DOCLING_LIMIT','JSON извлекателя слишком велик или глубоко вложен.');
    if(v===null||typeof v==='boolean'||isText(v))return;
    if(typeof v==='number'){check(Number.isFinite(v)&&(!Number.isInteger(v)||Number.isSafeInteger(v)),'DOCLING_JSON','JSON содержит нечисловое значение или целое вне точности JavaScript. Нужна передача без потери native числа.');return;}
    check(Array.isArray(v)||object(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v)),'DOCLING_JSON','Ожидались только JSON-значения.');
    check(!active.has(v),'DOCLING_CYCLE','Циклический JSON извлекателя.');active.add(v);
    for(const key of Object.keys(v)){check(!['__proto__','prototype','constructor'].includes(key),'DOCLING_JSON','Недопустимый ключ JSON.');visit(v[key],depth+1);}active.delete(v);
  };visit(value,0);check(size(value)<=DOCLING_LIMITS.rawBytes,'DOCLING_LIMIT','JSON Docling превышает 16 МиБ.');return copy(value);
}
/** Parse exact JSON text, retaining the wire and the only supported uint64 coercion. */
export function parseDoclingResponse(raw){
  check(typeof raw==='string'&&size(raw)<=DOCLING_LIMITS.rawBytes,'DOCLING_LIMIT','JSON Docling отсутствует или превышает 16 МиБ.');
  let parsed;try{parsed=JSON.parse(raw);}catch{fail('DOCLING_JSON','Некорректный JSON Docling.');}
  // JSON.parse alone silently accepts duplicate keys, including escaped aliases.
  let i=0;const ws=()=>{while(/\s/.test(raw[i]||'x'))i++;};
  const str=()=>{const start=i++;while(i<raw.length){if(raw[i]==='\\'){i+=2;continue;}if(raw[i++]==='"')break;}return JSON.parse(raw.slice(start,i));};
  const numericNormalizations=[];
  const scan=(depth,path)=>{check(depth<=DOCLING_LIMITS.depth,'DOCLING_LIMIT','JSON Docling слишком глубоко вложен.');ws();if(raw[i]==='{'){i++;ws();const seen=new Set();while(raw[i]!=='}'){const key=str();check(!seen.has(key),'DOCLING_JSON','Повторный ключ JSON Docling.');seen.add(key);ws();i++;scan(depth+1,[...path,key]);ws();if(raw[i]===','){i++;ws();}else break;}i++;}else if(raw[i]==='['){i++;ws();let n=0;while(raw[i]!==']'){scan(depth+1,[...path,n++]);ws();if(raw[i]===','){i++;ws();}else break;}i++;}else if(raw[i]==='"')str();else{
      const start=i;while(i<raw.length&&!/[\s,}\]]/.test(raw[i]))i++;const lexeme=raw.slice(start,i);
      if(/^-?\d/.test(lexeme)){const n=Number(lexeme),pointer='/'+path.join('/'),originHash=['/origin/binary_hash','/document/json_content/origin/binary_hash'].includes(pointer);check(Number.isFinite(n),'DOCLING_JSON','Нечисловой JSON number.');
        if(originHash)check(/^(?:0|[1-9]\d*)$/.test(lexeme)&&BigInt(lexeme)<=18446744073709551615n,'DOCLING_JSON','origin.binary_hash требует точный беззнаковый целочисленный JSON lexeme.');
        if(Number.isInteger(n)&&!Number.isSafeInteger(n)){
        check(originHash&&/^(?:0|[1-9]\d*)$/.test(lexeme),'DOCLING_JSON','Целое вне точности JavaScript допускается только как origin.binary_hash uint64.');
        const exact=BigInt(lexeme);check(exact<=18446744073709551615n,'DOCLING_JSON','origin.binary_hash выходит за uint64.');const hexValue=exact.toString(16);
        let owner=parsed;for(const key of path.slice(0,-1))owner=owner[key];owner[path.at(-1)]=hexValue;
        numericNormalizations.push({path:pointer,wireStart:start,wireEnd:i,decimalLexeme:lexeme,hexValue,reason:'uint64_origin_as_supported_hex_string'});
      }}
    }};scan(0,[]);
  parsed=jsonValue(parsed);
  let document,documentPath,format;
  if(parsed.schema_name==='DoclingDocument'){document=parsed;documentPath='';format='docling-document-json/1';}
  else{check(object(parsed)&&parsed.status==='success'&&Array.isArray(parsed.errors)&&parsed.errors.length===0&&object(parsed.document)&&object(parsed.document.json_content),'DOCLING_RESPONSE','Нужен завершённый success-ответ Docling Serve с json_content без ошибок.');document=parsed.document.json_content;documentPath='/document/json_content';format='docling-serve-result/1';}
  return {protocol:'docling-response/1',document,wire:{format,text:raw,sha256:hashText(raw),documentPath,numericNormalizations}};
}
function readInput(input){
  if(typeof input==='string')return parseDoclingResponse(input);
  if(object(input)&&input.protocol==='docling-response/1'){
    const replay=parseDoclingResponse(input.wire?.text);check(canonical(replay)===canonical(input),'DOCLING_BINDING','Parsed response изменён после чтения wire JSON.');return replay;
  }
  return {document:jsonValue(input),wire:null};
}
function keys(o,required,optional=[],where=''){check(object(o)&&required.every(k=>own(o,k))&&Object.keys(o).every(k=>required.includes(k)||optional.includes(k)),'DOCLING_SCHEMA','Неизвестные или отсутствующие поля Docling: '+where);}
const ROOT_KEYS=['schema_name','version','name','origin','body','furniture','groups','texts','tables','pictures','key_value_items','form_items','field_regions','field_items','tracks','pages'];
const NODE_KEYS=['self_ref','parent','children','content_layer','meta','label','prov','source','comments'];
const TEXT_KEYS=['orig','text','formatting','hyperlink','level','enumerated','marker','code_language','kind','captions','references','footnotes','image'];
const GROUP_LABELS=new Set(['unspecified','list','ordered_list','chapter','section','sheet','slide','form_area','key_value_area','comment_section','inline','picture_area']);
const TEXT_LABELS=new Set(['caption','checkbox_selected','checkbox_unselected','footnote','page_footer','page_header','paragraph','reference','text','empty_value','field_key','field_hint','marker','handwritten_text','title','section_header','list_item','code','formula','field_heading','field_value']);
const LAYERS=new Set(['body','furniture','background','invisible','notes']);
const unsupportedCollections=['pictures','key_value_items','form_items','field_regions','field_items','tracks'];
const refString=value=>{keys(value,['$ref']);check(typeof value.$ref==='string'&&/^#\/(?:body|furniture|(?:groups|texts|tables)\/(?:0|[1-9]\d*))$/.test(value.$ref),'DOCLING_REF','Неподдерживаемая или внешняя ссылка Docling.');return value.$ref;};

function bbox(value,where){
  keys(value,['l','t','r','b','coord_origin'],[],where);
  check(['l','t','r','b'].every(k=>Number.isFinite(value[k]))&&['TOPLEFT','BOTTOMLEFT'].includes(value.coord_origin)&&value.l<=value.r&&(value.coord_origin==='TOPLEFT'?value.t<=value.b:value.b<=value.t),'DOCLING_BOUNDS','Некорректная область страницы: '+where);
}
function pagesFor(raw){const pages=raw.pages??{};check(object(pages)&&Object.keys(pages).length<=DOCLING_LIMITS.pages,'DOCLING_LIMIT','Не более 150 страниц.');
  for(const [key,page] of Object.entries(pages)){keys(page,['size','page_no'],['image'],'page');check(/^[1-9]\d*$/.test(key)&&Number(key)===page.page_no&&integer(page.page_no,1,DOCLING_LIMITS.pages),'DOCLING_BOUNDS','Неверный номер страницы.');keys(page.size,['width','height']);check(Number.isFinite(page.size.width)&&page.size.width>0&&Number.isFinite(page.size.height)&&page.size.height>0,'DOCLING_BOUNDS','Неверный размер страницы.');}return pages;
}
function nativeProvenance(node,pages){const prov=node.prov??[];check(Array.isArray(prov),'DOCLING_SCHEMA','prov должен быть массивом.');for(const p of prov){keys(p,['page_no','bbox','charspan']);check(integer(p.page_no,1,150)&&own(pages,String(p.page_no)),'DOCLING_BOUNDS','Provenance ссылается на отсутствующую страницу.');bbox(p.bbox,node.self_ref);check(Array.isArray(p.charspan)&&p.charspan.length===2&&integer(p.charspan[0],0,180000)&&integer(p.charspan[1],p.charspan[0],180000),'DOCLING_BOUNDS','Некорректный native charspan.');
    const s=pages[String(p.page_no)].size;check(p.bbox.l>=0&&p.bbox.r<=s.width&&p.bbox.t>=0&&p.bbox.t<=s.height&&p.bbox.b>=0&&p.bbox.b<=s.height,'DOCLING_BOUNDS','Область выходит за страницу.');
  }return copy(prov);
}
function artifactFor(raw,{sourceFileHash,filename,extractorVersion,options={}},wire=null){
  check(hex(sourceFileHash)&&isText(filename)&&filename.trim()&&filename.length<=500&&isText(extractorVersion)&&extractorVersion.length>0&&extractorVersion.length<=200,'DOCLING_INPUT','Нужны SHA-256 исходного файла, имя и версия извлекателя.');
  check(extractorVersion==='docling/2.154.0;docling-core/2.108.0','DOCLING_VERSION','Адаптер проверен только с docling 2.154.0 / docling-core 2.108.0.');
  check(object(options),'DOCLING_INPUT','Параметры извлекателя должны быть объектом.');options=jsonValue(options);check(size(options)<=64000,'DOCLING_LIMIT','Параметры извлекателя слишком велики.');
  const meta={protocol:'docling-artifact/1',adapterVersion:DOCLING_ADAPTER_VERSION,rawSha256:hash(raw),rawHashMode:'canonical-json-sorted-keys/1',rawRepresentation:wire?.numericNormalizations.length?'docling-json-view-with-uint64-hex/1':'docling-json-object/1',sourceFileSha256:sourceFileHash,sourceFileHashVerification:'supplied_by_caller',filename:filename.replace(/\\/g,'/').split('/').at(-1)||'Документ',extractorVersion,options,...(wire?{wire}: {})};
  const artifactSha256=hash(meta);return {...meta,id:'sha256:'+artifactSha256,artifactSha256,raw};
}

function derive(raw,artifact){
  keys(raw,['schema_name','version','name','body'],ROOT_KEYS.filter(k=>!['schema_name','version','name','body'].includes(k)),'document');
  check(raw.schema_name==='DoclingDocument'&&raw.version==='1.12.0','DOCLING_VERSION','Нужен DoclingDocument schema 1.12.0.');check(isText(raw.name),'DOCLING_SCHEMA','Неизвестное имя документа.');
  if(raw.origin!=null){keys(raw.origin,['mimetype','binary_hash','filename'],['uri'],'origin');const h=raw.origin.binary_hash;check(isText(raw.origin.mimetype)&&isText(raw.origin.filename)&&(typeof h==='string'&&/^[a-fA-F0-9]{1,16}$/.test(h)||integer(h,0,Number.MAX_SAFE_INTEGER))&&(raw.origin.uri==null||isText(raw.origin.uri)),'DOCLING_SCHEMA','Некорректный origin или uint64 hash.');}
  for(const name of unsupportedCollections)check(raw[name]===undefined||Array.isArray(raw[name])&&raw[name].length===0,'DOCLING_UNSUPPORTED','Содержимое '+name+' пока не поддержано; импорт не выполнен.');
  const pages=pagesFor(raw),registry=new Map(),relations=[],warnings=[];
  const add=(node,ref,type)=>{check(object(node)&&node.self_ref===ref&&!registry.has(ref),'DOCLING_REF','self_ref не совпадает с адресом либо повторяется.',{nodeRef:ref});check(Array.isArray(node.children??[])&&(node.parent===undefined||node.parent===null||object(node.parent)),'DOCLING_SCHEMA','Некорректные ссылки дерева.');check(LAYERS.has(node.content_layer??'body'),'DOCLING_UNSUPPORTED','Неизвестный content_layer.');
    if(type==='group'){keys(node,['self_ref'],NODE_KEYS.filter(k=>k!=='self_ref').concat(['name']),'group');check(GROUP_LABELS.has(node.label??'unspecified'),'DOCLING_UNSUPPORTED','Неизвестный тип группы.');}
    else if(type==='text'){keys(node,['self_ref','label','orig','text'],NODE_KEYS.filter(k=>!['self_ref','label'].includes(k)).concat(TEXT_KEYS.filter(k=>!['orig','text'].includes(k))),'text');check(TEXT_LABELS.has(node.label)&&isText(node.text)&&isText(node.orig),'DOCLING_UNSUPPORTED','Неподдерживаемый текстовый элемент.');check((node.children??[]).length===0,'DOCLING_UNSUPPORTED','Вложенный текстовый элемент требует отдельного адаптера; текст не объединён.');}
    else{keys(node,['self_ref','label','data'],NODE_KEYS.filter(k=>!['self_ref','label'].includes(k)).concat(['captions','references','footnotes','image','annotations']),'table');check(['table','document_index'].includes(node.label),'DOCLING_UNSUPPORTED','Неизвестный тип таблицы.');}
    for(const k of ['comments','source'])check(node[k]===undefined||Array.isArray(node[k])&&node[k].length===0,'DOCLING_UNSUPPORTED','Источник содержит неподдержанные '+k+'.');
    registry.set(ref,{node,type});
  };
  add(raw.body,'#/body','group');if(raw.furniture!==undefined)add(raw.furniture,'#/furniture','group');
  for(const [name,type] of [['groups','group'],['texts','text'],['tables','table']]){const list=raw[name]??[];check(Array.isArray(list),'DOCLING_SCHEMA',name+' должен быть массивом.');for(const [i,node] of list.entries())add(node,'#/'+name+'/'+i,type);}
  check(registry.size<=DOCLING_LIMITS.sourceBlocks,'DOCLING_LIMIT','Слишком много native элементов Docling.');
  for(const [ref,{node}] of registry){for(const k of ['children','captions','references','footnotes']){check(node[k]===undefined||Array.isArray(node[k]),'DOCLING_SCHEMA','Некорректные '+k);for(const r of node[k]??[]){const target=refString(r);check(registry.has(target),'DOCLING_REF','Ссылка указывает на отсутствующий элемент.',{nodeRef:ref,target});if(k!=='children')relations.push({from:ref,kind:k,to:target});}}
    if(node.parent!=null)check(registry.has(refString(node.parent)),'DOCLING_REF','Родитель отсутствует.');
  }
  const blocks=[],visited=new Set(),active=new Set(),traversal=[],normalizedTextRefs=[];
  let totalCells=0;
  const buildTable=node=>{
    const data=node.data;keys(data,['table_cells','num_rows','num_cols'],['orientation','grid'],'table.data');
    check(integer(data.num_rows,0,DOCLING_LIMITS.tableSlots)&&integer(data.num_cols,0,DOCLING_LIMITS.tableSlots)&&data.num_rows*data.num_cols<=DOCLING_LIMITS.tableSlots&&Array.isArray(data.table_cells)&&data.table_cells.length<=DOCLING_LIMITS.tableCells,'DOCLING_LIMIT','Таблица превышает предел размеров.');
    totalCells+=data.table_cells.length;check(totalCells<=DOCLING_LIMITS.tableCells,'DOCLING_LIMIT','Не более 10 000 native ячеек во всём документе.');
    const orientation=data.orientation??'rot_0';check(['rot_0','rot_90','rot_180','rot_270'].includes(orientation),'DOCLING_UNSUPPORTED','Неизвестная ориентация таблицы.');
    const occupied=new Map(),cells=[];let text='';const textSpans=[],generatedSpans=[];
    const generated=value=>{const start=text.length;text+=value;generatedSpans.push({start,end:text.length,kind:'adapter_label_or_separator'});};
    generated(`[Docling table ${node.self_ref}; rows=${data.num_rows}; columns=${data.num_cols}; orientation=${orientation}]\n`);
    for(const [i,cell] of data.table_cells.entries()){
      check(object(cell),'DOCLING_SCHEMA','Native ячейка должна быть объектом.');check(!own(cell,'ref'),'DOCLING_UNSUPPORTED','RichTableCell.ref пока не поддержан; placeholder text не принят.');
      keys(cell,['start_row_offset_idx','end_row_offset_idx','start_col_offset_idx','end_col_offset_idx','text'],['bbox','row_span','col_span','column_header','row_header','row_section','fillable'],'table cell');
      const r0=cell.start_row_offset_idx,r1=cell.end_row_offset_idx,c0=cell.start_col_offset_idx,c1=cell.end_col_offset_idx;
      check(isText(cell.text)&&integer(r0,0,data.num_rows-1)&&integer(r1,r0+1,data.num_rows)&&integer(c0,0,data.num_cols-1)&&integer(c1,c0+1,data.num_cols)&&(cell.row_span===undefined||cell.row_span===r1-r0)&&(cell.col_span===undefined||cell.col_span===c1-c0),'DOCLING_BOUNDS','Неверный диапазон native ячейки.');
      for(const key of ['column_header','row_header','row_section','fillable'])check(cell[key]===undefined||typeof cell[key]==='boolean','DOCLING_SCHEMA','Флаг ячейки должен быть boolean.');if(cell.bbox!=null)bbox(cell.bbox,node.self_ref+'/data/table_cells/'+i);
      const id=node.self_ref+'/data/table_cells/'+i;
      for(let r=r0;r<r1;r++)for(let c=c0;c<c1;c++){const key=r+':'+c;check(!occupied.has(key),'DOCLING_OVERLAP','Две native ячейки перекрываются; выбор последней запрещён.',{cellIds:[occupied.get(key),id]});occupied.set(key,id);}
      generated(`[Cell ${i}; rows ${r0}..${r1} exclusive; columns ${c0}..${c1} exclusive; column_header=${cell.column_header??false}; row_header=${cell.row_header??false}; row_section=${cell.row_section??false}]\n`);
      const start=text.length;text+=cell.text;textSpans.push({start,end:text.length,ref:id,textField:'text',nativeStart:0,nativeEnd:cell.text.length});generated('\n');cells.push({id,nativeIndex:i,...copy(cell)});
    }
    const holes=[];for(let r=0;r<data.num_rows;r++){let start=null;for(let c=0;c<=data.num_cols;c++){if(c<data.num_cols&&!occupied.has(r+':'+c)){if(start===null)start=c;}else if(start!==null){holes.push({row:r,startColumn:start,endColumn:c});start=null;}}}
    generated('[/Docling table]\n');if(holes.length)warnings.push(`Таблица ${node.self_ref}: ${holes.length} незаполненных диапазонов не превращены в пустые native ячейки.`);
    return {text,textSpans,generatedSpans,table:{protocol:'docling-table/1',nodeRef:node.self_ref,numRows:data.num_rows,numCols:data.num_cols,orientation,cells,holes}};
  };
  const walk=(ref,parent,path,depth)=>{
    check(depth<=DOCLING_LIMITS.depth,'DOCLING_LIMIT','Слишком глубокое дерево Docling.');check(!active.has(ref),'DOCLING_CYCLE','Циклические body references.');check(!visited.has(ref),'DOCLING_DUPLICATE','Один native элемент включён в reading order повторно.',{nodeRef:ref});
    const {node,type}=registry.get(ref);if(parent!==null)check(node.parent!=null&&refString(node.parent)===parent,'DOCLING_REF','Родитель не совпадает с путём reading order.',{nodeRef:ref});else check(node.parent==null,'DOCLING_REF','Корень имеет родителя.');
    active.add(ref);visited.add(ref);traversal.push({ref,parent,path:[...path],disposition:type==='group'?'container':'source_block'});
    if(type!=='group'){
      let payload;if(type==='table')payload=buildTable(node);else{
        let text='',textSpans=[],generatedSpans=[];
        if(node.label==='list_item'){check(isText(node.marker),'DOCLING_SCHEMA','ListItem требует буквальный marker.');if(node.marker.length){text=node.marker;textSpans.push({start:0,end:text.length,ref,textField:'marker',nativeStart:0,nativeEnd:text.length});generatedSpans.push({start:text.length,end:text.length+1,kind:'adapter_separator'});text+=' ';}}
        if(['checkbox_selected','checkbox_unselected'].includes(node.label)){text='[';generatedSpans.push({start:0,end:1,kind:'adapter_label_or_separator'});text+=node.label;textSpans.push({start:1,end:text.length,ref,textField:'label',nativeStart:0,nativeEnd:node.label.length});generatedSpans.push({start:text.length,end:text.length+2,kind:'adapter_label_or_separator'});text+=']\n';}
        const start=text.length;text+=node.text;textSpans.push({start,end:text.length,ref,textField:'text',nativeStart:0,nativeEnd:node.text.length});payload={text,textSpans,generatedSpans};if(node.orig!==node.text)normalizedTextRefs.push(ref);
      }
      const prov=nativeProvenance(node,pages),pageNos=[...new Set(prov.map(p=>p.page_no))];
      const block={id:'docling-'+ref.slice(2).replaceAll('/','-'),kind:type==='table'?'table':['title','section_header'].includes(node.label)?'heading':'paragraph',text:payload.text,sourcePart:ref,sourceLabel:node.label,readingOrder:'docling-body-tree-unverified',...(pageNos.length===1?{sourcePage:pageNos[0]}:{}),sourceEvidence:{protocol:'docling-source/1',artifactId:artifact.id,nodeRef:ref,bodyPath:[...path],nativeProvenance:prov,contentLayer:node.content_layer??'body',nativeLabel:node.label,offsetUnit:'utf16_code_units',textSpans:payload.textSpans,generatedSpans:payload.generatedSpans},...(payload.table?{table:payload.table}:{})};blocks.push(block);
    }
    for(const [i,child] of (node.children??[]).entries())walk(refString(child),ref,[...path,'children',i],depth+1);
    active.delete(ref);
  };
  walk('#/body',null,['body'],0);if(registry.has('#/furniture'))walk('#/furniture',null,['furniture'],0);
  const missing=[...registry.keys()].filter(r=>!visited.has(r));check(missing.length===0,'DOCLING_COVERAGE','Native элементы не включены в body/furniture reading order.',{nodeRefs:missing});
  check(blocks.length>0&&blocks.length<=DOCLING_LIMITS.sourceBlocks&&blocks.some(b=>b.text.trim()),'DOCLING_EMPTY','Нет поддержанного непустого содержимого.');
  const clauses=blocks.filter(b=>b.text.trim()).map((b,i)=>({...copy(b),id:'clause-'+(i+1),number:'§'+(i+1),structureBlockId:b.id}));
  const text=blocks.map(b=>b.text).join('\n\n');check(clauses.length<=DOCLING_LIMITS.clauses&&text.length<=DOCLING_LIMITS.textCharacters,'DOCLING_LIMIT','Документ превышает 600 пунктов или 180 000 символов; импорт не обрезает текст.');
  warnings.unshift('Порядок и текст получены от Docling и требуют сверки с файлом; оригинальная верстка и полнота OCR не установлены.');
  if(normalizedTextRefs.length)warnings.push(`Docling text отличается от orig в ${normalizedTextRefs.length} элементах. Оба значения сохранены в raw; рабочий текст использует text.`);
  if(raw.furniture?.children?.length)warnings.push('Furniture сохранён отдельно после body, без выдуманного объединения по координатам страницы.');
  return {name:artifact.filename,type:'docling',text,clauses,sourceBlocks:blocks,sourceArtifacts:[artifact],warnings,ingestion:{protocol:DOCLING_ADAPTER_VERSION,artifactId:artifact.id,coverage:{registeredNodes:registry.size,visitedNodes:visited.size,sourceBlocks:blocks.length,nativeCells:totalCells,allNativeNodesAccounted:true,readingOrder:'body_depth_first_then_furniture_depth_first',sourceExtractionCompletenessEstablished:false},traversal,relations,normalizedTextRefs,outputSeparators:blocks.slice(1).map((b,i)=>({afterBlockId:blocks[i].id,beforeBlockId:b.id,text:'\n\n',kind:'adapter_separator'}))}};
}

/** JSON string or plain DoclingDocument object. Original binary SHA is caller supplied. */
export async function importDoclingDocument(raw,parameters){
  const {document:source,wire}=readInput(raw),artifact=artifactFor(source,parameters??{},wire),document=derive(source,artifact);
  return {id:globalThis.crypto.randomUUID(),createdAt:new Date().toISOString(),...document};
}

/** Verify an archived native artifact, also usable from derived documents. */
export function validateDoclingArtifact(artifact){
  check(object(artifact),'DOCLING_BINDING','Артефакт Docling отсутствует.');
  const input=artifact.wire?parseDoclingResponse(artifact.wire.text):{document:jsonValue(artifact.raw),wire:null};
  const expected=artifactFor(input.document,{sourceFileHash:artifact.sourceFileSha256,filename:artifact.filename,extractorVersion:artifact.extractorVersion,options:artifact.options},input.wire);
  check(canonical(expected)===canonical(artifact),'DOCLING_BINDING','Артефакт или его параметры изменены.');derive(input.document,expected);return artifact;
}

/** Evidence addresses the native parent block, not arbitrary transformed text. */
export function validateDoclingEvidence(evidence,artifact,{text,table}={}){
  return createDoclingEvidenceValidator([artifact])(evidence,{text,table});
}

/** One replay per artifact, then bounded lookups for many native citations. */
export function createDoclingEvidenceValidator(artifacts){
  check(Array.isArray(artifacts)&&artifacts.length>0&&artifacts.length<=20,'DOCLING_BINDING','Нужны исходные артефакты Docling.');
  const expectedBlocks=new Map(),ids=new Set();for(const artifact of artifacts){validateDoclingArtifact(artifact);check(!ids.has(artifact.id),'DOCLING_BINDING','Повторный артефакт.');ids.add(artifact.id);for(const b of derive(artifact.raw,artifact).sourceBlocks)expectedBlocks.set(JSON.stringify([artifact.id,b.sourceEvidence.nodeRef]),b);}
  return (evidence,{text,table}={})=>{
  const expected=expectedBlocks.get(JSON.stringify([evidence?.artifactId,evidence?.nodeRef]));
  check(expected&&canonical(expected.sourceEvidence)===canonical(evidence),'DOCLING_BINDING','Native evidence не соответствует артефакту.');
  if(text!==undefined)check(text===expected.text,'DOCLING_BINDING','Текст не равен native блоку.');
  if(table!==undefined)check(canonical(table)===canonical(expected.table),'DOCLING_BINDING','Таблица не равна native ячейкам.');return evidence;};
}

/** Synchronous native-import replay for project/workspace validation. No inference. */
export function validateDoclingDocument(document){
  check(object(document)&&Array.isArray(document.sourceArtifacts)&&document.sourceArtifacts.length===1,'DOCLING_BINDING','Нужен один исходный артефакт Docling.');
  const artifact=validateDoclingArtifact(document.sourceArtifacts[0]);
  const expected=derive(artifact.raw,artifact),actual=Object.fromEntries(Object.entries(document).filter(([k])=>!['id','createdAt'].includes(k)));
  check(typeof document.id==='string'&&document.id.length>0&&document.id.length<=200&&typeof document.createdAt==='string'&&Number.isFinite(Date.parse(document.createdAt))&&canonical(expected)===canonical(actual),'DOCLING_BINDING','Текст, порядок, ячейки или происхождение не соответствуют raw Docling.');return document;
}
