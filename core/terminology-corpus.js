// Editable Markdown is the only lexical source. This parser does not execute,
// fetch, attest, or automatically apply anything from a card.
import {parseDocument, visit, isAlias} from 'yaml';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';

const LIMITS = Object.freeze({cardBytes:128000, corpusBytes:8000000, cards:6000, translations:64});
const encoder = new TextEncoder();
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype,null].includes(Object.getPrototypeOf(value));
const freeze = value => {if(value && typeof value === 'object'){Object.values(value).forEach(freeze);Object.freeze(value);}return value;};
const fail = (code,message) => {throw Object.assign(new Error(message),{code});};
const check = (condition,code,message) => {if(!condition)fail(code,message);};
function canonical(value,seen=new Set(),depth=0){
  check(depth<100,'TERMINOLOGY_SCHEMA','Слишком глубокий JSON снимка.');
  if(value===null || ['string','boolean'].includes(typeof value))return JSON.stringify(value);
  if(typeof value==='number'){check(Number.isFinite(value),'TERMINOLOGY_SCHEMA','Нечисловое значение в снимке.');return JSON.stringify(value);}
  check(Array.isArray(value)||plain(value),'TERMINOLOGY_SCHEMA','Снимок должен содержать только JSON-значения.');
  check(!seen.has(value),'TERMINOLOGY_SCHEMA','Циклический снимок не поддерживается.');seen.add(value);
  const result=Array.isArray(value)?'['+value.map(item=>canonical(item,seen,depth+1)).join(',')+']':'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key],seen,depth+1)).join(',')+'}';
  seen.delete(value);return result;
}
const hash = value => bytesToHex(sha256(encoder.encode(typeof value==='string'?value:canonical(value))));
const keys = (value,names) => plain(value) && Object.keys(value).length===names.length && names.every(key=>Object.hasOwn(value,key));
function relativePath(path){
  check(typeof path==='string' && path.length<=1000 && /\.md$/i.test(path) && !/[\\\0\r\n]/.test(path) && !path.startsWith('/') && !/^[a-z]+:/i.test(path) && path.split('/').every(part=>part && part!=='.' && part!=='..'),'TERMINOLOGY_PATH','Нужен относительный путь Markdown внутри выбранного словаря.');
  return path;
}
function language(value,{empty=false}={}){
  if(empty && value==='')return '';
  check(typeof value==='string' && value.length<=80 && value.trim()===value,'TERMINOLOGY_LANGUAGE','Неверная языковая метка.');
  let result;try{result=Intl.getCanonicalLocales(value);}catch{fail('TERMINOLOGY_LANGUAGE','Нужна языковая метка BCP 47, например en, ru или zh-Hans.');}
  check(result.length===1 && !['und','zxx','mul'].includes(result[0]),'TERMINOLOGY_LANGUAGE','Для термина нужен конкретный язык.');
  return result[0];
}
function linesOf(markdown){
  const lines=[];let start=0;
  while(start<markdown.length){const next=markdown.indexOf('\n',start),end=next===-1?markdown.length:next,contentEnd=end>start&&markdown[end-1]==='\r'?end-1:end;lines.push({text:markdown.slice(start,contentEnd),start,end:contentEnd,line:lines.length+1});start=next===-1?markdown.length:next+1;}
  return lines;
}
const evidence = (markdown,line,start=0,end=line.text.length) => ({line:line.line,start:line.start+start,end:line.start+end,raw:markdown.slice(line.start+start,line.start+end),offsetUnit:'utf16'});
function decodeCell(raw){
  // Only these escapes have meaning. HTML, links, templates, backticks and all
  // other backslash sequences remain literal data. Literal backslash+n is \\n.
  return raw.replace(/\\([\\|n])/g,(_,char)=>char==='n'?'\n':char);
}
function tableRow(markdown,line){
  const trimmed=line.text.trim();
  check(trimmed.startsWith('|') && trimmed.endsWith('|'),'TERMINOLOGY_TABLE',`Строка ${line.line}: нужна строка таблицы с | по краям; перенос внутри ячейки записывается как \\n.`);
  const edges=[];
  for(let i=0;i<line.text.length;i++)if(line.text[i]==='|'){
    let slashes=0;for(let j=i-1;j>=0&&line.text[j]==='\\';j--)slashes++;
    if(slashes%2===0)edges.push(i);
  }
  check(edges.length>=3 && line.text.slice(0,edges[0]).trim()==='' && line.text.slice(edges.at(-1)+1).trim()==='','TERMINOLOGY_TABLE',`Строка ${line.line}: неоднозначные границы ячеек.`);
  return edges.slice(0,-1).map((left,i)=>{
    const raw=line.text.slice(left+1,edges[i+1]),prefix=raw.length-raw.trimStart().length,suffix=raw.length-raw.trimEnd().length;
    const start=left+1+prefix,end=Math.max(start,edges[i+1]-suffix),source=evidence(markdown,line,start,end);
    return {value:decodeCell(source.raw),source};
  });
}
function table(markdown,lines,headers){
  const rows=lines.filter(line=>line.text.trim());
  check(rows.length>=2,'TERMINOLOGY_TABLE','Таблица должна содержать заголовок и разделитель.');
  const first=tableRow(markdown,rows[0]),separator=tableRow(markdown,rows[1]);
  check(first.length===headers.length && first.every((cell,i)=>cell.value===headers[i]) && separator.length===headers.length && separator.every(cell=>/^:?-{3,}:?$/.test(cell.value)),'TERMINOLOGY_TABLE','Неизвестные колонки или разделитель таблицы.');
  return rows.slice(2).map(line=>{const cells=tableRow(markdown,line);check(cells.length===headers.length,'TERMINOLOGY_TABLE',`Строка ${line.line}: неверное число ячеек; экранируйте символ | как \\|.`);return cells;});
}
function fields(markdown,lines,labels){
  const result={},sources={};
  for(const [key,value] of table(markdown,lines,['Поле','Значение'])){
    check(labels.includes(key.value) && !Object.hasOwn(result,key.value),'TERMINOLOGY_TABLE','Неизвестное или повторное поле: '+key.value);
    result[key.value]=value.value;sources[key.value]=value.source;
  }
  check(labels.every(label=>Object.hasOwn(result,label)),'TERMINOLOGY_TABLE','В таблице отсутствует обязательная строка. Пустые значения разрешены в черновике.');
  return {values:result,sources};
}
function bodySections(markdown,lines,expected){
  const first=lines.findIndex(line=>line.text===`## ${expected[0]}`);
  check(first>=0,'TERMINOLOGY_SECTION','Не найден раздел: '+expected[0]);
  const prefix=lines.slice(0,first).filter(line=>line.text.trim());
  check(prefix.length<=1 && prefix.every(line=>/^# [^#\r\n]/.test(line.text)),'TERMINOLOGY_SECTION','Перед первым разделом допустим только один заголовок #.');
  const second=lines.findIndex((line,i)=>i>first && line.text===`## ${expected[1]}`);
  check(second>first,'TERMINOLOGY_SECTION','Не найден раздел: '+expected[1]);
  return {title:prefix[0]?.text.slice(2)||'',first:lines.slice(first+1,second),second:lines.slice(second+1),secondHeading:lines[second]};
}

/** YAML: kind/id/version/status only. All lexical content lives in body tables.
 * Table escapes: \| pipe, \\ backslash, \n newline. No Markdown/HTML execution.
 * Source offsets count JavaScript UTF-16 units; hashes cover exact UTF-8 Markdown.
 */
export function parseTerminologyCard({path,markdown}){
  relativePath(path);
  check(typeof markdown==='string' && !markdown.includes('\0') && !/\r(?!\n)/.test(markdown),'TERMINOLOGY_SOURCE','Нужен Markdown-текст без NUL; используйте LF или CRLF.');
  const bytes=encoder.encode(markdown).length;check(bytes<=LIMITS.cardBytes,'TERMINOLOGY_LIMIT','Карточка превышает 128 000 байт.');
  const lines=linesOf(markdown);check(lines[0]?.text==='---','TERMINOLOGY_METADATA','Нужен YAML frontmatter в начале карточки.');
  const end=lines.findIndex((line,i)=>i>0&&line.text==='---');check(end>1,'TERMINOLOGY_METADATA','Не закрыт YAML frontmatter.');
  let metadata;
  try{
    const parsed=parseDocument(markdown.slice(lines[1].start,lines[end].start),{uniqueKeys:true});
    check(!parsed.errors.length && !parsed.warnings.length,'TERMINOLOGY_METADATA','Некорректный YAML или неизвестный тег.');
    visit(parsed,(_,node)=>check(!isAlias(node)&&!node?.anchor,'TERMINOLOGY_METADATA','YAML anchors/aliases не поддерживаются.'));
    metadata=parsed.toJS({maxAliasCount:0});
  }catch(error){if(error?.code)throw error;fail('TERMINOLOGY_METADATA','Не удалось разобрать YAML карточки.');}
  check(keys(metadata,['kind','id','version','status']) && ['terminology-term','terminology-reference'].includes(metadata.kind) && typeof metadata.id==='string' && /^[a-z0-9][a-z0-9._-]{0,119}$/.test(metadata.id) && Number.isSafeInteger(metadata.version)&&metadata.version>0 && ['draft','ready'].includes(metadata.status),'TERMINOLOGY_METADATA','Ожидались только kind, id, положительная version и status: draft|ready.');
  const source={path,markdown,sha256:hash(markdown),bytes};
  const body=lines.slice(end+1),ready=metadata.status==='ready';let content,sourceEvidence,title;
  if(metadata.kind==='terminology-term'){
    const sections=bodySections(markdown,body,['Термин','Переводы']);title=sections.title;
    const row=fields(markdown,sections.first,['Исходный язык','Исходный текст','Область','Значение','Исключения','Пример']),v=row.values;
    const translations=table(markdown,sections.second,['Язык','Перевод']).map(([lang,text])=>({language:language(lang.value,{empty:!ready}),text:text.value,evidence:{language:lang.source,text:text.source}}));
    check(translations.length<=LIMITS.translations,'TERMINOLOGY_LIMIT','В карточке больше 64 вариантов перевода.');
    const tags=translations.map(t=>t.language).filter(Boolean);check(new Set(tags).size===tags.length,'TERMINOLOGY_CONFLICT','Язык перевода повторён в одной карточке. Создайте отдельную карточку смысла.');
    check(!ready || ([v['Исходный текст'],v['Область'],v['Значение']].every(value=>value.trim()) && translations.length>0 && translations.every(t=>t.text.trim())),'TERMINOLOGY_READY','Пустую карточку или перевод нельзя отметить ready.');
    content={sourceLanguage:language(v['Исходный язык'],{empty:!ready}),sourceText:v['Исходный текст'],domain:v['Область'],meaning:v['Значение'],exclusions:v['Исключения'],example:v['Пример'],translations};
    sourceEvidence={fields:row.sources};
  }else{
    const sections=bodySections(markdown,body,['Справка','Материал']);title=sections.title;
    const row=fields(markdown,sections.first,['Область','Назначение','Источник']);
    const start=sections.second[0]?.start??markdown.length,material=markdown.slice(start);
    check(!ready || [row.values['Область'],row.values['Назначение'],row.values['Источник'],material].every(value=>value.trim()),'TERMINOLOGY_READY','Пустую справку нельзя отметить ready.');
    content={domain:row.values['Область'],purpose:row.values['Назначение'],referenceSource:row.values['Источник'],material};
    sourceEvidence={fields:row.sources,material:{start,end:markdown.length,line:sections.secondHeading.line+1,raw:material,offsetUnit:'utf16'}};
  }
  return freeze({protocol:'terminology-card/1',...metadata,title,content,sourceEvidence,source,selectable:ready,semanticCorrectnessEstablished:false,legalAuthorityEstablished:false});
}

function corpusConflicts(cards){
  const bySource=new Map(),result=[];
  for(const card of cards.filter(card=>card.kind==='terminology-term'))for(const target of card.content.translations){
    if(!card.content.sourceLanguage || !card.content.sourceText || !target.language || !target.text)continue;
    const key=canonical([card.content.sourceLanguage,card.content.sourceText,target.language]);
    if(!bySource.has(key))bySource.set(key,[]);
    bySource.get(key).push({id:card.id,status:card.status,domain:card.content.domain,meaning:card.content.meaning,target:target.text});
  }
  for(const [key,entries] of bySource){
    if(entries.length<2)continue;
    const [sourceLanguage,sourceText,targetLanguage]=JSON.parse(key),scopeCount=new Set(entries.map(e=>canonical([e.domain,e.meaning]))).size,targetCount=new Set(entries.map(e=>e.target)).size;
    result.push({kind:scopeCount>1?'scope_ambiguity':targetCount>1?'translation_disagreement':'duplicate_entry',sourceLanguage,sourceText,targetLanguage,entries,requiresExplicitSelection:true});
  }
  return result.sort((a,b)=>{const left=canonical([a.sourceLanguage,a.sourceText,a.targetLanguage]),right=canonical([b.sourceLanguage,b.sourceText,b.targetLanguage]);return left<right?-1:left>right?1:0;});
}

/** Node readers supply UTF-8 files; browsers supply the same {path,markdown} JSON.
 * No filesystem, URL, includes, executable templates or automatic activation here.
 */
export function buildTerminologyCorpus({version,files}){
  check(typeof version==='string'&&version.trim()===version&&version.length>0&&version.length<=200,'TERMINOLOGY_SCHEMA','Нужна непустая версия снимка словаря.');
  check(Array.isArray(files)&&files.length<=LIMITS.cards,'TERMINOLOGY_LIMIT','В снимке больше 6000 карточек.');
  check(files.every(file=>keys(file,['path','markdown'])&&typeof file.markdown==='string'),'TERMINOLOGY_SCHEMA','Ожидались файлы {path, markdown}.');
  check(files.reduce((sum,file)=>sum+encoder.encode(file.markdown).length,0)<=LIMITS.corpusBytes,'TERMINOLOGY_LIMIT','Словарь превышает 8 МБ.');
  files.forEach(file=>relativePath(file.path));check(new Set(files.map(f=>f.path)).size===files.length,'TERMINOLOGY_CONFLICT','Путь карточки повторён.');
  const cards=files.map(parseTerminologyCard).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  check(new Set(cards.map(card=>card.id)).size===cards.length,'TERMINOLOGY_CONFLICT','ID карточки повторён; последняя запись не заменяла предыдущую.');
  const value={protocol:'terminology-corpus/1',version,cards,conflicts:corpusConflicts(cards),automaticApplication:false,semanticCorrectnessEstablished:false,legalAuthorityEstablished:false};
  return freeze({...value,corpusSha256:hash(value)});
}

/** Recompute every derived field from exact raw cards. SHA is integrity, not an attestation. */
export function validateTerminologyCorpus(snapshot){
  check(plain(snapshot)&&snapshot.protocol==='terminology-corpus/1'&&Array.isArray(snapshot.cards),'TERMINOLOGY_BINDING','Неизвестный снимок словаря.');
  const rebuilt=buildTerminologyCorpus({version:snapshot.version,files:snapshot.cards.map(card=>({path:card?.source?.path,markdown:card?.source?.markdown}))});
  check(canonical(snapshot)===canonical(rebuilt),'TERMINOLOGY_BINDING','Производные термины, конфликты или хеш не совпали с Markdown-источниками.');
  return snapshot;
}

/** An explicit source-bound choice only; result is not automatically inserted in a job.
 * Every selection binds id/version/cardSha256 and exact domain/meaning (reference: purpose).
 * Language tags are canonical BCP47, without implicit base-language fallback.
 */
export function selectTerminology({corpus,selections,sourceLanguage,targetLanguages=[]}){
  validateTerminologyCorpus(corpus);
  check(Array.isArray(selections)&&new Set(selections.map(s=>s?.id)).size===selections.length,'TERMINOLOGY_SELECTION','Нужен явный список неповторяющихся выбранных карточек.');
  check(Array.isArray(targetLanguages)&&targetLanguages.length<=32,'TERMINOLOGY_SELECTION','Неверный список языков назначения.');
  const targets=targetLanguages.map(tag=>language(tag));check(new Set(targets).size===targets.length,'TERMINOLOGY_SELECTION','Язык назначения повторён.');
  const sourceTag=sourceLanguage===undefined?undefined:language(sourceLanguage),terms=[],references=[];
  for(const selection of selections){
    check(keys(selection,['id','version','cardSha256','domain','meaning']),'TERMINOLOGY_SELECTION','Выбор должен включать ID, версию, SHA карточки, область и смысл.');
    const card=corpus.cards.find(card=>card.id===selection.id);
    check(card&&card.status==='ready','TERMINOLOGY_SELECTION','Черновая или отсутствующая карточка не разрешена для применения.');
    const meaning=card.kind==='terminology-term'?card.content.meaning:card.content.purpose;
    check(selection.version===card.version&&selection.cardSha256===card.source.sha256&&selection.domain===card.content.domain&&selection.meaning===meaning,'TERMINOLOGY_SELECTION','Карточка или выбранный смысл изменились; нужен новый явный выбор.');
    const provenance={id:card.id,version:card.version,cardSha256:card.source.sha256,path:card.source.path};
    if(card.kind==='terminology-reference'){references.push({...card.content,provenance});continue;}
    check(sourceTag===card.content.sourceLanguage&&targets.length>0,'TERMINOLOGY_SELECTION','Нужно явно выбрать исходный язык карточки и языки перевода.');
    const translations=Object.fromEntries(targets.map(tag=>{const target=card.content.translations.find(t=>t.language===tag);check(target?.text.trim(),'TERMINOLOGY_SELECTION','Для выбранного языка нет непустого перевода.');return [tag,target.text];}));
    check(!terms.some(term=>term.source===card.content.sourceText),'TERMINOLOGY_CONFLICT','Выбраны несколько смыслов или записей одного исходного термина; выберите одну карточку.');
    terms.push({source:card.content.sourceText,sourceLanguage:sourceTag,translations,domain:card.content.domain,meaning,exclusions:card.content.exclusions,example:card.content.example,provenance});
  }
  return freeze({protocol:'terminology-selection/1',corpusSha256:corpus.corpusSha256,sourceLanguage:sourceTag??null,targetLanguages:targets,terms,references,automaticApplication:false,semanticCorrectnessEstablished:false,legalAuthorityEstablished:false});
}
