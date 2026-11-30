import {buildTerminologyCorpus,selectTerminology} from './terminology-corpus.js';

const fail=message=>{throw Object.assign(new Error(message),{code:'TERMINOLOGY_REQUEST'});};
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const same=(a,b)=>canonical(a)===canonical(b);
function manualRows(rows,targets){
  if(!Array.isArray(rows)||rows.length>40)fail('В словаре допускается до 40 терминов.');
  const seen=new Set();let size=0;
  const result=rows.map(row=>{
    if(!row||typeof row.source!=='string'||!row.source.trim()||row.source.length>200||!row.translations||typeof row.translations!=='object')fail('Заполните исходный термин и его переводы.');
    if(seen.has(row.source))fail('Повторный исходный термин: '+row.source);seen.add(row.source);
    const translations=Object.fromEntries(targets.map(language=>{const text=row.translations[language];if(typeof text!=='string'||!text.trim()||text.length>300)fail('Для каждого выбранного языка нужен непустой перевод термина.');return [language,text];}));
    if(/__CW_/i.test(row.source+Object.values(translations).join('')))fail('Термин содержит служебное обозначение.');
    size+=row.source.length+Object.values(translations).join('').length;
    return {source:row.source,translations};
  });
  if(size>12000)fail('Словарь превышает 12 000 символов.');
  return result;
}
function resolved(binding,targetLanguages){
  const allowed=['protocol','corpus','selections','sourceLanguage','manualGlossary'];
  if(!binding||Object.keys(binding).length!==allowed.length||allowed.some(k=>!Object.hasOwn(binding,k))||binding.protocol!=='terminology-request/1')fail('Повреждён выбор карточек для перевода.');
  const selection=selectTerminology({corpus:binding.corpus,selections:binding.selections,sourceLanguage:binding.sourceLanguage||undefined,targetLanguages});
  if(!binding.selections.length||binding.corpus.cards.length!==binding.selections.length||binding.corpus.cards.some(card=>!binding.selections.some(s=>s.id===card.id)))fail('В обработке должны храниться только явно выбранные карточки.');
  if(selection.references.length>8)fail('За один запуск можно выбрать до восьми справок.');
  if(new TextEncoder().encode(JSON.stringify(selection.references)).length>16000)fail('Выбранные справки превышают 16 000 байт. Выберите меньший набор; текст не обрезается.');
  const manual=manualRows(binding.manualGlossary,targetLanguages);
  const glossary=manualRows([...manual,...selection.terms.map(t=>({source:t.source,translations:t.translations}))],targetLanguages);
  return {selection,glossary};
}

/** Freeze the chosen Markdown with a job, never the whole unselected library. */
export function createTerminologyRequest(draft,targetLanguages,manualGlossary=[]){
  if(!draft?.selections?.length)return {glossary:manualGlossary};
  const selection=selectTerminology({...draft,targetLanguages});
  const ids=new Set(draft.selections.map(s=>s.id));
  const corpus=buildTerminologyCorpus({version:draft.corpus.version,files:draft.corpus.cards.filter(c=>ids.has(c.id)).map(c=>({path:c.source.path,markdown:c.source.markdown}))});
  const terminology={protocol:'terminology-request/1',corpus,selections:structuredClone(draft.selections),sourceLanguage:selection.sourceLanguage,manualGlossary:manualRows(manualGlossary,targetLanguages)};
  return {terminology,glossary:resolved(terminology,targetLanguages).glossary};
}

/** Integrity replay, not proof that an operator's chosen meaning is appropriate. */
export function validateRequestTerminology(request){
  if(request.terminology===undefined)return null;
  if(request.task!=='translate'||!Array.isArray(request.targetLanguages)||!request.targetLanguages.length)fail('Карточки терминологии разрешены для выбранных языков перевода.');
  const value=resolved(request.terminology,request.targetLanguages);
  if(!same(request.glossary,value.glossary))fail('Словарь задания не совпадает с выбранным Markdown. Повторно выберите карточки.');
  return value.selection;
}

/** Only lexical data reaches the model. Never raw metadata or executable content. */
export function terminologyContextFor(request,language){
  const selected=validateRequestTerminology(request);
  if(!selected)return undefined;
  if(!selected.targetLanguages.includes(language))fail('Язык не входит в сохранённый выбор терминологии.');
  return {terms:selected.terms.map(t=>({source:t.source,translation:t.translations[language],domain:t.domain,meaning:t.meaning,exclusions:t.exclusions,example:t.example})),references:selected.references.map(r=>({domain:r.domain,purpose:r.purpose,source:r.referenceSource,material:r.material}))};
}
