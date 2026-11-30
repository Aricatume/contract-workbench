import { randomBytes } from 'node:crypto';
import { currencyPattern, legalNamePattern, partyRolePrefixPattern } from './recognition-lexicon.js';

/** Protect recognized entity names and currency literals before translation. */
export function protectTranslationText(source, kind, glossary = [], language) {
  if (/__CW_[A-Z0-9_]+__/i.test(source)) throw new Error('Исходный текст содержит обозначения, похожие на служебные маркеры перевода. Удалите эти маркеры или переименуйте их.');
  const namespace = randomBytes(5).toString('hex').toUpperCase();
  const protectedValues = [];
  const protect = (value, kind, originalValue = value) => {
    const token = `__CW_${kind}_${namespace}_${String(protectedValues.length + 1).padStart(3, '0')}__`;
    protectedValues.push({ token, value, kind, originalValue });
    return token;
  };
  let text = source.replace(legalNamePattern('quoted-prefix'), name => protect(name, 'NAME'));
  text = text.replace(legalNamePattern('latin-suffix'), name => {
    const prefix = name.match(partyRolePrefixPattern())?.[0] || '';
    return prefix + protect(name.slice(prefix.length), 'NAME');
  });
  text = text.replace(currencyPattern(), code => protect(code, 'CURRENCY'));
  if(kind==='table') text=text.replace(/^\[(?:\/?Таблица \d+|Строка \d+|Столбец \d+|\/Строка)\]$/gm, marker=>protect(marker,'STRUCT'));
  for(const entry of [...glossary].sort((a,b)=>b.source.length-a.source.length)) {
    const target=entry.translations?.[language];
    if(typeof entry.source!=='string'||!entry.source.trim()||typeof target!=='string'||!target.trim()||/__CW_/i.test(entry.source+target)) throw new Error('Словарь содержит пустой термин или служебный маркер.');
    const literal=entry.source.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const pattern=new RegExp(`(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])`,'gu');
    text=text.replace(pattern,term=>protect(target,'TERM',term));
  }
  return { text, protectedValues, source };
}

export function restoreTranslationText(output, protectedText) {
  const known = new Set(protectedText.protectedValues.map(item => item.token));
  const encountered = output.match(/__CW_[A-Z0-9_]+__/gi) || [];
  if (encountered.some(token => !known.has(token))) throw new Error('Модель изменила или придумала защищённый маркер имени/валюты. Перевод не принят.');
  let text = output;
  for (const { token, value } of protectedText.protectedValues) {
    const count = text.split(token).length - 1;
    if (count !== 1) throw new Error('Модель потеряла или продублировала защищённое имя/валюту. Перевод не принят.');
    text = text.replace(token, () => value);
  }
  if (protectedText.source.includes('\n') && !protectedText.source.includes('\\n')) text = text.replace(/\\n/g, '\n');
  return text;
}
