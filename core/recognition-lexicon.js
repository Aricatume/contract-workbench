import snapshot from '../public/recognition-snapshot.json' with {type: 'json'};
import {validateRecognitionLexicon} from './recognition-lexicon-format.js';

const literal = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const alternatives = forms => [...forms].sort((a,b)=>b.length-a.length || (a<b?-1:a>b?1:0)).map(literal).join('|');
// Prefix words are literal dictionary data. The only flexible syntax is a
// bounded run of spacing between those words; no intervening prose is allowed.
const prefixForm = form => form.split(/([\p{Zs}\t]+)/u).map(part=>/^[\p{Zs}\t]+$/u.test(part)?'[\\p{Zs}\\t\\r\\n]{1,16}':literal(part)).join('');
const prefixAlternatives = forms => [...forms].sort((a,b)=>b.length-a.length || (a<b?-1:a>b?1:0)).map(prefixForm).join('|');
const quotedName = '(?:«[^»\\r\\n]{1,180}»|"[^"\\r\\n]{1,180}"|„[^“\\r\\n]{1,180}“|“[^”\\r\\n]{1,180}”)';

/** Finite literal dictionaries; no executable patterns or instructions from Markdown. */
export function createRecognitionLexicon(source) {
  // Validation replays every derived value from the exact stored Markdown.
  const data = validateRecognitionLexicon(source);
  const codes = Object.freeze(data.registries['currency-code'].map(row=>row.form));
  if (!codes.length || codes.some(code=>!/^[A-Z]{3}$/.test(code))) throw new Error('Реестр валют должен содержать точные трёхбуквенные обозначения.');
  const quoted = data.registries['legal-name-form'].filter(row=>row.position==='quoted-prefix').map(row=>row.form);
  const quotedOnly = data.registries['legal-name-form'].filter(row=>row.position==='quoted-name-prefix').map(row=>row.form);
  const suffix = data.registries['legal-name-form'].filter(row=>row.position==='latin-suffix').map(row=>row.form);
  const prefixes = data.registries['party-role-form'].filter(row=>row.usage==='name-prefix').map(row=>row.form);
  const nonNames = data.registries['party-role-form'].filter(row=>row.usage==='non-name').map(row=>row.form);
  if (![quoted,suffix,prefixes,nonNames].every(forms=>forms.length>0)) throw new Error('В снимке словарей отсутствует необходимый список форм.');
  const textCodes=data.registries['currency-code'].filter(row=>row.usage==='text-and-value').map(row=>row.form);
  if(!textCodes.length)throw new Error('Отсутствуют валютные обозначения для текстовой защиты.');
  const fullPolicy=new Set(quoted.map(form=>form.replace(/[\p{Zs}\t]+/gu,' ').toLowerCase()));
  if(quotedOnly.some(form=>fullPolicy.has(form.replace(/[\p{Zs}\t]+/gu,' ').toLowerCase())))throw new Error('Одна форма имени имеет конфликтующие режимы: quoted-prefix и quoted-name-prefix. Выберите один режим в Markdown.');
  const codeChoices=alternatives(codes), textCodeChoices=alternatives(textCodes), quotedChoices=prefixAlternatives(quoted), quotedOnlyChoices=prefixAlternatives(quotedOnly), suffixChoices=alternatives(suffix), prefixChoices=alternatives(prefixes);
  const bareRole = new RegExp('^(?:'+alternatives(nonNames)+')$', 'iu');
  const info = Object.freeze({protocol:data.protocol,sha256:data.sha256,files:Object.freeze(data.files.map(file=>Object.freeze({path:file.path,sha256:file.sha256}))),counts:Object.freeze({currencies:codes.length,textCurrencies:textCodes.length,legalNameForms:quoted.length+quotedOnly.length+suffix.length,partyRoleForms:prefixes.length+nonNames.length})});
  return Object.freeze({
    currencyCodes:codes,
    currencyPattern({caseInsensitive=false,scope='text'}={}){
      if(!['text','value'].includes(scope))throw new Error('Неизвестная область распознавания валюты.');
      return new RegExp('(?<![\\p{L}\\p{N}_])(?:'+(scope==='value'?codeChoices:textCodeChoices)+')(?![\\p{L}\\p{N}_])',caseInsensitive?'giu':'gu');
    },
    legalNamePattern(position){
      if(position==='quoted-prefix')return new RegExp('(?<![\\p{L}\\p{N}_])(?:'+quotedChoices+')[\\p{Zs}\\t\\r\\n]{0,64}'+quotedName, 'giu');
      // Full form remains available for translation. Only quotedName is frozen;
      // this is not an asserted official foreign-language company name.
      if(position==='quoted-name-prefix')return new RegExp(quotedOnlyChoices?'(?<![\\p{L}\\p{N}_])(?<legalForm>(?:'+quotedOnlyChoices+')[\\p{Zs}\\t\\r\\n]{0,64})(?<quotedName>'+quotedName+')':'(?!)','giu');
      if(position==='latin-suffix')return new RegExp('(?<![\\p{L}\\p{N}_])(?:[A-Z][A-Za-z0-9&\'’-]*[.,]?[ \\t]+){1,8}(?:'+suffixChoices+')(?![\\p{L}\\p{N}_])','gu');
      throw new Error('Неизвестная позиция формы наименования.');
    },
    partyRolePrefixPattern:()=>new RegExp('^(?:(?:The[ \\t]+)?(?:'+prefixChoices+')[ \\t]+)+'),
    isPartyRoleName:value=>typeof value==='string'&&bareRole.test(value.trim()),
    info,
  });
}

const bundled = createRecognitionLexicon(snapshot);
export const currencyCodes = bundled.currencyCodes;
export const currencyPattern = bundled.currencyPattern;
export const legalNamePattern = bundled.legalNamePattern;
export const partyRolePrefixPattern = bundled.partyRolePrefixPattern;
export const isPartyRoleName = bundled.isPartyRoleName;
export const recognitionLexiconInfo = bundled.info;
