import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';
import {parseTerminologyCard,buildTerminologyCorpus,validateTerminologyCorpus,selectTerminology} from '../core/terminology-corpus.js';

function term({id='term-bolt',status='draft',version=1,source='bolt',sourceLanguage='en',domain='Synthetic fixture: fasteners',meaning='Threaded fastener',exclusions='Not an electric discharge',example='A bolt holds the bracket.',rows='| ru | болт |\n| zh-Hans | 螺栓 |'}={}){
  return `---\nkind: terminology-term\nid: ${id}\nversion: ${version}\nstatus: ${status}\n---\n# Термин\n\n## Термин\n\n| Поле | Значение |\n| --- | --- |\n| Исходный язык | ${sourceLanguage} |\n| Исходный текст | ${source} |\n| Область | ${domain} |\n| Значение | ${meaning} |\n| Исключения | ${exclusions} |\n| Пример | ${example} |\n\n## Переводы\n\n| Язык | Перевод |\n| --- | --- |\n${rows}\n`;
}
function reference({status='draft',material='Словарь не подтверждает исполнение договора.\n'}={}){
  return `---\nkind: terminology-reference\nid: reference-boundaries\nversion: 1\nstatus: ${status}\n---\n# Справка\n\n## Справка\n\n| Поле | Значение |\n| --- | --- |\n| Область | Перевод |\n| Назначение | Пояснение границ |\n| Источник | Авторский синтетический пример |\n\n## Материал\n${material}`;
}
const file=(markdown,path='65 Термины/term.md')=>({path,markdown});
const corpus=(files=[file(term())])=>buildTerminologyCorpus({version:'synthetic-1',files});
const selection=card=>({id:card.id,version:card.version,cardSha256:card.source.sha256,domain:card.content.domain,meaning:card.content.meaning??card.content.purpose});
const sha=value=>createHash('sha256').update(value).digest('hex');
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}':JSON.stringify(value);

test('readable body tables are canonical; exact UTF8 source, CRLF, Unicode and line spans survive JSON',()=>{
  const markdown=term({source:'bolt 😀',meaning:'Металл / 中文 😀'}).replaceAll('\n','\r\n'),card=parseTerminologyCard(file(markdown));
  assert.equal(card.content.sourceText,'bolt 😀');assert.equal(card.content.meaning,'Металл / 中文 😀');
  assert.equal(card.source.markdown,markdown);assert.equal(card.source.sha256,sha(markdown));assert.equal(card.source.bytes,Buffer.byteLength(markdown));
  for(const span of [...Object.values(card.sourceEvidence.fields),...card.content.translations.flatMap(t=>Object.values(t.evidence))]){
    assert.equal(markdown.slice(span.start,span.end),span.raw);assert.equal(span.line,markdown.slice(0,span.start).split('\n').length);assert.equal(span.offsetUnit,'utf16');
  }
  const snapshot=corpus([file(markdown)]),roundtrip=JSON.parse(JSON.stringify(snapshot));
  assert.equal(validateTerminologyCorpus(roundtrip),roundtrip);assert.equal(roundtrip.cards[0].content.sourceText,'bolt 😀');
  assert.ok(Object.isFrozen(snapshot.cards[0].content.translations));
});

test('table escapes preserve pipe, literal backslash+n and intentional multiline without evaluating Markdown',()=>{
  const card=parseTerminologyCard(file(term({source:String.raw`A\|B`,meaning:String.raw`line one\nline two; literal \\n; path C:\\docs`,example:'<script>throw 1</script> [link](https://example.invalid) `code`'})));
  assert.equal(card.content.sourceText,'A|B');assert.equal(card.content.meaning,'line one\nline two; literal \\n; path C:\\docs');
  assert.equal(card.sourceEvidence.fields['Исходный текст'].raw,String.raw`A\|B`);
  assert.equal(card.content.example,'<script>throw 1</script> [link](https://example.invalid) `code`');
  assert.throws(()=>parseTerminologyCard(file(term({source:'A|B'}))),e=>e.code==='TERMINOLOGY_TABLE');
  assert.throws(()=>parseTerminologyCard(file(term({meaning:'first\nsecond'}))),e=>e.code==='TERMINOLOGY_TABLE');
});

test('drafts and empty cards remain visible but explicit selection never promotes them',()=>{
  const draft=corpus([file(term({source:'',sourceLanguage:'',domain:'',meaning:'',rows:'| | |'}))]);
  assert.equal(draft.cards[0].selectable,false);assert.equal(draft.automaticApplication,false);
  assert.deepEqual(selectTerminology({corpus:draft,selections:[]}).terms,[]);
  assert.throws(()=>selectTerminology({corpus:draft,selections:[selection(draft.cards[0])],sourceLanguage:'en',targetLanguages:['ru']}),e=>e.code==='TERMINOLOGY_SELECTION');
  for(const options of [{source:''},{sourceLanguage:''},{domain:''},{meaning:''},{rows:''},{rows:'| ru | |'}])assert.throws(()=>parseTerminologyCard(file(term({status:'ready',...options}))),e=>['TERMINOLOGY_READY','TERMINOLOGY_LANGUAGE'].includes(e.code));
});

test('ready only allows an exact explicit source-bound meaning and language choice; it is not certification',()=>{
  const value=corpus([file(term({status:'ready'}))]),card=value.cards[0],chosen=selection(card);
  const result=selectTerminology({corpus:value,selections:[chosen],sourceLanguage:'EN',targetLanguages:['ru','zh-Hans']});
  assert.deepEqual(result.terms[0].translations,{ru:'болт','zh-Hans':'螺栓'});
  assert.equal(result.terms[0].provenance.cardSha256,sha(card.source.markdown));assert.equal(result.terms[0].exclusions,card.content.exclusions);
  assert.equal(result.semanticCorrectnessEstablished,false);assert.equal(result.legalAuthorityEstablished,false);assert.equal(result.automaticApplication,false);
  for(const mutation of [{domain:'another domain'},{meaning:'another meaning'},{version:2},{cardSha256:'0'.repeat(64)}])assert.throws(()=>selectTerminology({corpus:value,selections:[{...chosen,...mutation}],sourceLanguage:'en',targetLanguages:['ru']}),e=>e.code==='TERMINOLOGY_SELECTION');
  for(const settings of [{sourceLanguage:'fr',targetLanguages:['ru']},{sourceLanguage:'en',targetLanguages:['zh-CN']},{sourceLanguage:'en',targetLanguages:[]}])assert.throws(()=>selectTerminology({corpus:value,selections:[chosen],...settings}),e=>e.code==='TERMINOLOGY_SELECTION');
});

test('same spelling with different meaning/domain and translations remains explicit ambiguous records',()=>{
  const files=[file(term({id:'bolt-metal',status:'ready'}),'metal.md'),file(term({id:'bolt-light',status:'ready',domain:'Weather',meaning:'Lightning discharge',rows:'| ru | молния |'}),'light.md')],value=corpus(files);
  assert.equal(value.cards.length,2);assert.equal(value.conflicts.length,1);assert.equal(value.conflicts[0].kind,'scope_ambiguity');assert.equal(value.conflicts[0].entries.length,2);
  assert.throws(()=>selectTerminology({corpus:value,selections:value.cards.map(selection),sourceLanguage:'en',targetLanguages:['ru']}),e=>e.code==='TERMINOLOGY_CONFLICT');
  const card=value.cards.find(c=>c.id==='bolt-metal');assert.equal(selectTerminology({corpus:value,selections:[selection(card)],sourceLanguage:'en',targetLanguages:['ru']}).terms[0].translations.ru,'болт');
  assert.equal(corpus(files.toReversed()).corpusSha256,value.corpusSha256);
});

test('same scope conflicting target and exact duplicate entries are reported rather than last-wins',()=>{
  const a=file(term({id:'term-a',rows:'| ru | болт |'}),'a.md');
  const disagree=corpus([a,file(term({id:'term-b',rows:'| ru | винт |'}),'b.md')]);assert.equal(disagree.conflicts[0].kind,'translation_disagreement');
  const duplicate=corpus([a,file(term({id:'term-b',rows:'| ru | болт |'}),'b.md')]);assert.equal(duplicate.conflicts[0].kind,'duplicate_entry');
  assert.throws(()=>corpus([a,file(term({id:'term-a'}),'b.md')]),e=>e.code==='TERMINOLOGY_CONFLICT');
  assert.throws(()=>corpus([a,a]),e=>e.code==='TERMINOLOGY_CONFLICT');
});

test('JSON replays raw sources and refuses recomputed-hash forgery of targets, conflicts, status or evidence',()=>{
  const original=corpus([file(term({status:'ready'}))]);
  for(const mutate of [v=>v.cards[0].content.translations[0].text='forged',v=>v.cards[0].sourceEvidence.fields['Значение'].line++,v=>v.conflicts.push({kind:'invented'}),v=>v.cards[0].status='draft',v=>v.cards[0].source.markdown+='\nChanged',v=>v.automaticApplication=true]){
    const bad=structuredClone(original);mutate(bad);const {corpusSha256,...rest}=bad;bad.corpusSha256=sha(canonical(rest));
    assert.throws(()=>validateTerminologyCorpus(bad),e=>['TERMINOLOGY_BINDING','TERMINOLOGY_TABLE'].includes(e.code));
  }
});

test('edited raw card/version creates a new source binding and requires a new selection',()=>{
  const before=corpus([file(term({status:'ready'}))]),old=selection(before.cards[0]);
  const after=corpus([file(term({status:'ready',version:2,rows:'| ru | другой вариант |'}))]);
  assert.notEqual(before.corpusSha256,after.corpusSha256);assert.notEqual(old.cardSha256,after.cards[0].source.sha256);
  assert.throws(()=>selectTerminology({corpus:after,selections:[old],sourceLanguage:'en',targetLanguages:['ru']}),e=>e.code==='TERMINOLOGY_SELECTION');
});

test('reference material is exact inert Markdown, has evidence and is never converted to glossary terms',()=>{
  const material='\n## Nested heading\n```js\nglobalThis.__lexicalExecuted=true;\n```\n![[secret.md]]\n<script>alert(1)</script>\nhttps://example.invalid\n';
  const value=corpus([file(reference({status:'ready',material}),'reference.md')]),card=value.cards[0];
  assert.equal(card.content.material,material);assert.equal(card.source.markdown.slice(card.sourceEvidence.material.start),material);
  const selected=selectTerminology({corpus:value,selections:[selection(card)]});assert.deepEqual(selected.terms,[]);assert.equal(selected.references[0].material,material);assert.equal(globalThis.__lexicalExecuted,undefined);
  assert.throws(()=>parseTerminologyCard(file(reference({status:'ready',material:''}))),e=>e.code==='TERMINOLOGY_READY');
});

test('schema rejects executable/custom YAML, aliases, duplicated/unknown metadata and ambiguous tables',()=>{
  const good=term();
  for(const bad of [good.replace('version: 1','version: 1\nversion: 2'),good.replace('id: term-bolt','id: &a term-bolt'),good.replace('id: term-bolt','id: !!js/function >\n  function(){}'),good.replace('status: draft','status: ready\nruntimeEnabled: true'),good.replace('status: draft','status: reviewed'),good.replace('| Значение | Threaded fastener |','| Значение | Threaded fastener |\n| Значение | another |'),good.replace('| Пример | A bolt holds the bracket. |',''),good.replace('## Переводы','## Other')])assert.throws(()=>parseTerminologyCard(file(bad)));
  assert.throws(()=>parseTerminologyCard(file(good.replace('sourceLanguage','whatever').replace('| zh-Hans | 螺栓 |','| RU | второй |'))),e=>e.code==='TERMINOLOGY_CONFLICT');
  for(const tag of ['english language','und','mul','en_US'])assert.throws(()=>parseTerminologyCard(file(term({sourceLanguage:tag}))),e=>e.code==='TERMINOLOGY_LANGUAGE');
});

test('paths and size caps are explicit; no read/include/fetch path is accepted as a source card',()=>{
  for(const path of ['/tmp/a.md','../a.md','folder/../a.md','C:\\a.md','https://example.invalid/a.md','folder//a.md','folder/./a.md','a.txt'])assert.throws(()=>parseTerminologyCard(file(term(),path)),e=>e.code==='TERMINOLOGY_PATH');
  assert.throws(()=>parseTerminologyCard(file(term({meaning:'x'.repeat(128000)}))),e=>e.code==='TERMINOLOGY_LIMIT');
  assert.throws(()=>parseTerminologyCard(file(term()+'\0')),e=>e.code==='TERMINOLOGY_SOURCE');
  assert.throws(()=>buildTerminologyCorpus({version:'v',files:Array.from({length:6001},()=>file(''))}),e=>e.code==='TERMINOLOGY_LIMIT');
});

test('Node file reader and browser JSON snapshot use identical pure parser and integrity result',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'terminology-synthetic-'));
  try{
    const path=join(dir,'term.md');await writeFile(path,term());
    const node=corpus([{path:'term.md',markdown:await readFile(path,'utf8')}]),browser=JSON.parse(JSON.stringify(node));
    assert.equal(validateTerminologyCorpus(browser).corpusSha256,node.corpusSha256);
    const bundle=await build({entryPoints:[new URL('../core/terminology-corpus.js',import.meta.url).pathname],bundle:true,write:false,platform:'browser',format:'esm',logLevel:'silent'});
    assert.ok(bundle.outputFiles[0].text.includes('parseTerminologyCard'));assert.ok(!bundle.outputFiles[0].text.includes('node:fs'));
  }finally{await rm(dir,{recursive:true,force:true});}
});
