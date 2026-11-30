import { randomBytes } from 'node:crypto';
import { currencyPattern, legalNamePattern, partyRolePrefixPattern } from './recognition-lexicon.js';

// Runs are structural blank-field literals, not a dictionary or inferred data.
export const blankFieldRuns = text => (text.match(/_{2,}/g)||[]).sort();
const tokenSource='__CW_[A-Z][A-Z0-9]*_[A-F0-9]{10}_[0-9]{3,}__';
export const translationTokenPattern=({capture=false,caseInsensitive=false}={})=>new RegExp(capture?'('+tokenSource+')':tokenSource,caseInsensitive?'gi':'g');

/** Protect recognized entity names and currency literals before translation. */
export function protectTranslationText(source, kind, glossary = [], language) {
  if (/__CW_/i.test(source)) throw new Error('Исходный текст содержит обозначения, похожие на служебные маркеры перевода. Удалите эти маркеры или переименуйте их.');
  const namespace = randomBytes(5).toString('hex').toUpperCase();
  const protectedValues = [];
  const protect = (value, kind, originalValue = value) => {
    const token = `__CW_${kind}_${namespace}_${String(protectedValues.length + 1).padStart(3, '0')}__`;
    protectedValues.push({ token, value, kind, originalValue });
    return token;
  };
  // All spans refer to the unchanged source. No later recognizer can read an
  // inserted token as a company name or protect a token inside another token.
  const spans=[],nameCandidates=[],occupied=new Uint8Array(source.length);
  const claim=(start,end,kind,value=source.slice(start,end))=>{
    for(let at=start;at<end;at++)if(occupied[at])return;
    occupied.fill(1,start,end);
    spans.push({start,end,kind,value,originalValue:source.slice(start,end)});
  };
  for(const match of source.matchAll(legalNamePattern('quoted-prefix')))nameCandidates.push({start:match.index,end:match.index+match[0].length});
  for(const match of source.matchAll(legalNamePattern('quoted-name-prefix')))nameCandidates.push({start:match.index+match.groups.legalForm.length,end:match.index+match[0].length});
  for(const match of source.matchAll(legalNamePattern('latin-suffix'))){const prefix=match[0].match(partyRolePrefixPattern())?.[0]||'';nameCandidates.push({start:match.index+prefix.length,end:match.index+match[0].length});}
  // Outermost quoted identity wins over a nested legal-form mention. Adjacent
  // identities remain separate because their source intervals do not overlap.
  nameCandidates.sort((a,b)=>a.start-b.start||b.end-a.end).forEach(s=>claim(s.start,s.end,'NAME'));
  for(const match of source.matchAll(currencyPattern()))claim(match.index,match.index+match[0].length,'CURRENCY');
  for(const match of source.matchAll(/_{2,}/g))claim(match.index,match.index+match[0].length,'BLANK');
  if(kind==='table')for(const match of source.matchAll(/^\[(?:\/?Таблица \d+|Строка \d+|Столбец \d+|\/Строка)\]$/gm))claim(match.index,match.index+match[0].length,'STRUCT');
  for(const entry of [...glossary].sort((a,b)=>b.source.length-a.source.length)) {
    const target=entry.translations?.[language];
    if(typeof entry.source!=='string'||!entry.source.trim()||typeof target!=='string'||!target.trim()||/__CW_/i.test(entry.source+target)) throw new Error('Словарь содержит пустой термин или служебный маркер.');
    const literal=entry.source.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const pattern=new RegExp(`(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])`,'gu');
    for(const match of source.matchAll(pattern))claim(match.index,match.index+match[0].length,'TERM',target);
  }
  let text='',cursor=0;for(const s of spans.sort((a,b)=>a.start-b.start)){text+=source.slice(cursor,s.start)+protect(s.value,s.kind,s.originalValue);cursor=s.end;}text+=source.slice(cursor);
  return { text, protectedValues, source };
}

export function restoreTranslationText(output, protectedText) {
  const known = new Map(protectedText.protectedValues.map(item => [item.token,item.value]));
  const encountered = output.match(translationTokenPattern({caseInsensitive:true})) || [];
  if (encountered.some(token => !known.has(token))||/__CW_/i.test(output.replace(translationTokenPattern({caseInsensitive:true}),''))) throw new Error('Модель изменила или придумала защищённый маркер имени/валюты. Перевод не принят.');
  const counts=new Map();for(const token of encountered)counts.set(token,(counts.get(token)||0)+1);
  for (const { token } of protectedText.protectedValues) {
    const count = counts.get(token)||0;
    if (count !== 1) throw new Error('Модель потеряла или продублировала защищённое имя/валюту. Перевод не принят.');
  }
  let text=output.replace(translationTokenPattern(),token=>known.get(token));
  if (protectedText.source.includes('\n') && !protectedText.source.includes('\\n')) text = text.replace(/\\n/g, '\n');
  if(JSON.stringify(blankFieldRuns(text))!==JSON.stringify(blankFieldRuns(protectedText.source)))throw new Error('Модель изменила, заполнила или добавила поле из подчёркиваний. Перевод не принят.');
  return text;
}
