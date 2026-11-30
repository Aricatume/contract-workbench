// Markdown lexical data, not legal authority or semantic attestation. No I/O,
// regex construction, normalization, includes, code execution or activation.
import {createHash} from 'node:crypto';
import {parseDocument,visit,isAlias} from 'yaml';

const LIMITS=Object.freeze({files:32,cardBytes:128000,totalBytes:1000000,pathLength:1000});
const CATEGORIES=['currency-code','legal-name-form','party-role-form'];
const POSITIONS=['quoted-prefix','quoted-name-prefix','latin-suffix'],USAGES=['name-prefix','non-name'];
const CURRENCY_USAGES=['text-and-value','value-only'];
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const fail=(code,message)=>{throw Object.assign(new Error(message),{code});};
const check=(value,code,message)=>{if(!value)fail(code,message);};
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
function exact(value,names){
  if(!plain(value))return false;
  const keys=Reflect.ownKeys(value);
  return keys.length===names.length&&names.every(key=>{const p=Object.getOwnPropertyDescriptor(value,key);return p&&Object.hasOwn(p,'value')&&p.enumerable;});
}
function array(value,maximum){
  return Array.isArray(value)&&value.length<=maximum&&Reflect.ownKeys(value).length===value.length+1&&Array.from({length:value.length},(_,i)=>{const p=Object.getOwnPropertyDescriptor(value,i);return p&&Object.hasOwn(p,'value')&&p.enumerable;}).every(Boolean);
}
const deepFreeze=value=>{if(value&&typeof value==='object'){Object.values(value).forEach(deepFreeze);Object.freeze(value);}return value;};
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':plain(value)?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const hash=value=>createHash('sha256').update(value,'utf8').digest('hex');
const validUnicode=value=>decoder.decode(encoder.encode(value))===value;
function safePath(path){
  check(typeof path==='string'&&path.length>0&&path.length<=LIMITS.pathLength&&validUnicode(path)&&/\.md$/i.test(path)&&!/[\\:\u0000-\u001f\u007f]/.test(path)&&!path.startsWith('/')&&path.split('/').every(part=>part&&part!=='.'&&part!=='..'&&part.trim()===part&&!part.endsWith('.')),'RECOGNITION_PATH','Нужен безопасный относительный путь Markdown без ссылок на родительские папки.');
}
function source(markdown){
  check(typeof markdown==='string'&&markdown.length<=LIMITS.cardBytes,'RECOGNITION_LIMIT','Карточка превышает 128 000 байт или не является строкой.');
  check(validUnicode(markdown)&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(markdown)&&!/\r(?!\n)/.test(markdown),'RECOGNITION_SOURCE','Нужен Unicode Markdown без управляющих символов, с LF или CRLF.');
  const bytes=encoder.encode(markdown).length;
  check(bytes<=LIMITS.cardBytes,'RECOGNITION_LIMIT','Карточка превышает 128 000 байт.');return bytes;
}
function row(text){
  // ASCII spaces/tabs around cells are Markdown padding, not form characters.
  // Other whitespace (including NBSP), case and Unicode are preserved exactly.
  const edges=[];
  for(let i=0;i<text.length;i++)if(text[i]==='|'){
    let preceding=0;for(let j=i-1;j>=0&&text[j]==='\\';j--)preceding++;
    if(preceding%2===0)edges.push(i);
  }
  check(edges.length>=2&&/^[ \t]*$/.test(text.slice(0,edges[0]))&&/^[ \t]*$/.test(text.slice(edges.at(-1)+1)),'RECOGNITION_TABLE','Нужна строка таблицы с | по краям; буквальный | записывается как \\|.');
  return edges.slice(0,-1).map((left,i)=>text.slice(left+1,edges[i+1]).replace(/^[ \t]+|[ \t]+$/g,'').replace(/\\([\\|])/g,'$1'));
}
function table(lines,headers){
  const content=lines.filter(line=>!/^[ \t]*$/.test(line));
  check(content.length>=2,'RECOGNITION_TABLE','Нужны заголовок и разделитель таблицы.');
  const first=row(content[0]),separator=row(content[1]);
  check(first.length===headers.length&&first.every((value,i)=>value===headers[i])&&separator.length===headers.length&&separator.every(value=>/^:?-{3,}:?$/.test(value)),'RECOGNITION_TABLE','Неизвестные колонки или разделитель таблицы.');
  return content.slice(2).map(line=>{const values=row(line);check(values.length===headers.length,'RECOGNITION_TABLE','Неверное количество колонок; regex/flags и дополнительные поля не поддерживаются.');return values;});
}
function parseCard(markdown){
  const lines=markdown.split(/\r?\n/);
  check(lines[0]==='---','RECOGNITION_METADATA','Нужен YAML frontmatter в начале файла.');
  const end=lines.findIndex((line,i)=>i>0&&line==='---');check(end>1,'RECOGNITION_METADATA','Не закрыт YAML frontmatter.');
  let metadata;
  try{
    const doc=parseDocument(lines.slice(1,end).join('\n'),{uniqueKeys:true});
    check(!doc.errors.length&&!doc.warnings.length,'RECOGNITION_METADATA','Некорректный YAML или неизвестный тег.');
    visit(doc,(_,node)=>check(!isAlias(node)&&!node?.anchor,'RECOGNITION_METADATA','YAML anchors и aliases не поддерживаются.'));
    metadata=doc.toJS({maxAliasCount:0});
  }catch(error){if(error?.code==='RECOGNITION_METADATA')throw error;fail('RECOGNITION_METADATA','Не удалось разобрать YAML.');}
  check(exact(metadata,['kind','id','version'])&&metadata.kind==='recognition-lexicon'&&typeof metadata.id==='string'&&/^[a-z0-9][a-z0-9._-]{0,119}$/.test(metadata.id)&&Number.isSafeInteger(metadata.version)&&metadata.version>0,'RECOGNITION_METADATA','Ожидались только kind: recognition-lexicon, id и положительная целая version.');
  const body=lines.slice(end+1),purpose=body.indexOf('## Назначение'),forms=body.indexOf('## Формы');
  check(purpose>=0&&forms>purpose,'RECOGNITION_SECTION','Нужны разделы «## Назначение», затем «## Формы».');
  const prefix=body.slice(0,purpose).filter(line=>!/^[ \t]*$/.test(line));
  check(prefix.length<=1&&prefix.every(line=>/^# [^#\r\n]/.test(line)),'RECOGNITION_SECTION','Перед разделами допустим только один заголовок #.');
  const fields={};
  for(const [key,value] of table(body.slice(purpose+1,forms),['Поле','Значение'])){
    check(['Категория','Источник'].includes(key)&&!Object.hasOwn(fields,key),'RECOGNITION_METADATA','Неизвестная или повторная строка назначения.');fields[key]=value;
  }
  check(exact(fields,['Категория','Источник'])&&CATEGORIES.includes(fields['Категория'])&&fields['Источник'].trim(),'RECOGNITION_CATEGORY','Нужны известная категория и непустой источник происхождения данных.');
  const category=fields['Категория'],headers=category==='legal-name-form'?['Форма','Позиция']:['Форма','Применение'];
  const entries=table(body.slice(forms+1),headers).map(values=>{
    const [form,mode]=values;
    check(form.trim().length>0,'RECOGNITION_FORM','Пустая форма не допускается.');
    if(category==='currency-code'){check(CURRENCY_USAGES.includes(mode),'RECOGNITION_MODE','Для валюты нужно явное применение text-and-value или value-only.');return {form,usage:mode};}
    if(category==='legal-name-form'){check(POSITIONS.includes(mode),'RECOGNITION_MODE','Неизвестная позиция формы имени.');return {form,position:mode};}
    check(USAGES.includes(mode),'RECOGNITION_MODE','Неизвестное применение формы роли.');return {form,usage:mode};
  });
  check(entries.length>0,'RECOGNITION_FORM','Карточка должна содержать хотя бы одну буквальную форму.');
  return {id:metadata.id,category,entries};
}

/** Forms are literal strings. Consumers MUST escape them before constructing
 * any regex. Only table padding and \| / \\ escapes are syntax; there is no
 * trimming of NBSP, case folding, Unicode normalization, stemming or regex DSL.
 * Currency usage is mandatory data, never inferred from the spelling or ISO
 * membership: text-and-value includes prose; value-only is explicit fields.
 * Empty input is an explicit empty registry, not a fallback to built-in data.
 */
export function compileRecognitionLexicon(input){
  check(exact(input,['files'])&&array(input.files,LIMITS.files),'RECOGNITION_SCHEMA','Ожидался объект {files}, не более 32 файлов.');
  const files=[],ids=new Set(),paths=new Set(),seen=new Set();let total=0;
  for(const file of input.files){
    check(exact(file,['path','markdown']),'RECOGNITION_SCHEMA','Ожидались только path и markdown.');safePath(file.path);total+=source(file.markdown);
    check(total<=LIMITS.totalBytes,'RECOGNITION_LIMIT','Markdown превышает 1 000 000 байт суммарно.');
    check(!paths.has(file.path),'RECOGNITION_DUPLICATE','Путь файла повторён.');paths.add(file.path);files.push({path:file.path,markdown:file.markdown,sha256:hash(file.markdown)});
  }
  files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  const registries={'currency-code':[],'legal-name-form':[],'party-role-form':[]};
  for(const file of files){
    const card=parseCard(file.markdown);check(!ids.has(card.id),'RECOGNITION_DUPLICATE','ID карточки повторён.');ids.add(card.id);
    for(const entry of card.entries){
      // Currency usages overlap in value fields: one exact code has one explicit
      // usage, never two competing rows. Name/role positions remain distinct.
      const key=canonical([card.category,card.category==='currency-code'?null:entry.position??entry.usage??null,entry.form]);
      check(!seen.has(key),'RECOGNITION_DUPLICATE','Буквальная форма повторена: для валюты нужно одно применение, для имени или роли — одна запись режима.');seen.add(key);registries[card.category].push(entry);
    }
  }
  const value={protocol:'recognition-lexicon/1',files,registries};
  return deepFreeze({protocol:value.protocol,sha256:hash(canonical(value)),files,registries});
}

/** Rebuild from exact raw Markdown. Hashes establish integrity, not truth or
 * authorship. Does not accept self-asserted derived registries, regex settings,
 * statuses or extra properties. Returns a fresh deeply frozen validated copy.
 */
export function validateRecognitionLexicon(snapshot){
  check(exact(snapshot,['protocol','sha256','files','registries'])&&snapshot.protocol==='recognition-lexicon/1'&&typeof snapshot.sha256==='string'&&/^[a-f0-9]{64}$/.test(snapshot.sha256)&&array(snapshot.files,LIMITS.files)&&exact(snapshot.registries,CATEGORIES),'RECOGNITION_BINDING','Неизвестный снимок словаря распознавания.');
  const files=snapshot.files.map(file=>{check(exact(file,['path','markdown','sha256'])&&typeof file.sha256==='string'&&/^[a-f0-9]{64}$/.test(file.sha256),'RECOGNITION_BINDING','Неверные исходные файлы снимка.');return {path:file.path,markdown:file.markdown};});
  const rebuilt=compileRecognitionLexicon({files});
  check(rebuilt.sha256===snapshot.sha256&&rebuilt.files.every((file,i)=>file.path===snapshot.files[i].path&&file.sha256===snapshot.files[i].sha256),'RECOGNITION_BINDING','Исходный Markdown, порядок файлов или SHA изменились.');
  for(const category of CATEGORIES){
    const actual=snapshot.registries[category],expected=rebuilt.registries[category],names=category==='legal-name-form'?['form','position']:['form','usage'];
    check(array(actual,expected.length)&&actual.length===expected.length&&actual.every((entry,i)=>exact(entry,names)&&names.every(key=>entry[key]===expected[i][key])),'RECOGNITION_BINDING','Производные формы, режимы или порядок не совпали с Markdown.');
  }
  return rebuilt;
}
