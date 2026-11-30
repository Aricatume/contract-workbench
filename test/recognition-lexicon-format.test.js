import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {compileRecognitionLexicon,validateRecognitionLexicon} from '../core/recognition-lexicon-format.js';

const sha=text=>createHash('sha256').update(text,'utf8').digest('hex');
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const escape=value=>value.replaceAll('\\','\\\\').replaceAll('|','\\|');
function card({id='currency-main',version=1,category='currency-code',rows=[['USD','text-and-value'],['EUR','text-and-value']],source='Migrated synthetic application source at commit 0123456',title='# Synthetic lexical data'}={}){
  const headers=category==='legal-name-form'?['Форма','Позиция']:['Форма','Применение'];
  return ['---','kind: recognition-lexicon','id: '+id,'version: '+version,'---',title,'','## Назначение','','| Поле | Значение |','| --- | --- |','| Категория | '+category+' |','| Источник | '+source+' |','','## Формы','', '| '+headers.join(' | ')+' |','| '+headers.map(()=>'---').join(' | ')+' |',...rows.map(row=>'| '+row.map(escape).join(' | ')+' |'),''].join('\n');
}
const file=(markdown=card(),path='recognition/currency.md')=>({path,markdown});
const compile=(files=[file()])=>compileRecognitionLexicon({files});
const clone=value=>JSON.parse(JSON.stringify(value));
const rejects=(action,code)=>assert.throws(action,error=>code?error.code===code:/^RECOGNITION_/.test(error.code));
function resign(snapshot){const {sha256,...value}=snapshot;snapshot.sha256=sha(canonical(value));return snapshot;}
function padded(markdown,bytes){const remaining=bytes-Buffer.byteLength(markdown);assert.ok(remaining>=0);return markdown+'\n'.repeat(remaining);}

const fixture=()=>[
  file(card({id:'role-main',category:'party-role-form',rows:[['Buyer','name-prefix'],['bank','non-name']]}),'z/roles.md'),
  file(card({id:'name-main',category:'legal-name-form',rows:[['ООО','quoted-prefix'],['LLC','latin-suffix'],['L.L.C.','latin-suffix']]}),'m/names.md'),
  file(card(),'a/currency.md')
];

test('compiles all three literal registries with exact raw source hashes and deterministic sorted paths',()=>{
  const input=fixture(),before=clone(input),snapshot=compile(input);
  assert.deepEqual(input,before);assert.deepEqual(Object.keys(snapshot),['protocol','sha256','files','registries']);assert.equal(snapshot.protocol,'recognition-lexicon/1');
  assert.deepEqual(snapshot.files.map(x=>x.path),['a/currency.md','m/names.md','z/roles.md']);
  for(const saved of snapshot.files){assert.equal(saved.markdown,input.find(x=>x.path===saved.path).markdown);assert.equal(saved.sha256,sha(saved.markdown));assert.deepEqual(Object.keys(saved),['path','markdown','sha256']);}
  assert.deepEqual(snapshot.registries,{'currency-code':[{form:'USD',usage:'text-and-value'},{form:'EUR',usage:'text-and-value'}],'legal-name-form':[{form:'ООО',position:'quoted-prefix'},{form:'LLC',position:'latin-suffix'},{form:'L.L.C.',position:'latin-suffix'}],'party-role-form':[{form:'Buyer',usage:'name-prefix'},{form:'bank',usage:'non-name'}]});
  const {sha256,...payload}=snapshot;assert.equal(sha256,sha(canonical(payload)));assert.deepEqual(compile(input.toReversed()),snapshot);
});

test('compile and JSON replay return deeply frozen snapshots; explicit empty registry has no fallback',()=>{
  const original=compile(fixture()),parsed=clone(original),validated=validateRecognitionLexicon(parsed);
  assert.deepEqual(validated,original);assert.notEqual(validated,parsed);
  for(const value of [original,original.files,original.files[0],original.registries,original.registries['legal-name-form'],original.registries['legal-name-form'][0],validated,validated.files[0]])assert.equal(Object.isFrozen(value),true);
  assert.throws(()=>{validated.registries['currency-code'][0].form='CNY';},TypeError);
  const empty=compile([]);assert.deepEqual(empty.registries,{'currency-code':[],'legal-name-form':[],'party-role-form':[]});assert.deepEqual(validateRecognitionLexicon(clone(empty)),empty);
});

test('preserves case, composed/decomposed Unicode, NBSP, internal spaces, CRLF and punctuation without alias expansion',()=>{
  const values=['LLC','llc','L.L.C.','A  B','A\u00a0B','\u00a0PLC\u00a0','é','e\u0301','中文 😀'];
  const markdown=card({id:'names',category:'legal-name-form',rows:values.map(x=>[x,'latin-suffix'])}).replaceAll('\n','\r\n');
  const snapshot=compile([file(markdown)]);assert.equal(snapshot.files[0].markdown,markdown);assert.equal(snapshot.files[0].sha256,sha(markdown));
  assert.deepEqual(snapshot.registries['legal-name-form'].map(x=>x.form),values);
});

test('pipe/backslash cell escapes and regex metacharacters stay literal data, with no executable regex schema',()=>{
  const values=['A|B','A\\B',String.raw`\d+`,'(a+)+$','[A-Z].*','/USD|EUR/i','Ltd.','__proto__','${throw 1}'];
  const snapshot=compile([file(card({id:'names',category:'legal-name-form',rows:values.map(x=>[x,'latin-suffix'])}))]);
  assert.deepEqual(snapshot.registries['legal-name-form'].map(x=>x.form),values);
  for(const entry of snapshot.registries['legal-name-form'])assert.equal(typeof entry.form,'string');
  rejects(()=>compile([file(card().replace('| Форма | Применение |','| Форма | Применение | Regex |'))]),'RECOGNITION_TABLE');
  rejects(()=>compile([file(card().replace('version: 1','version: 1\nregex: true'))]),'RECOGNITION_METADATA');
  const forged=clone(snapshot);forged.registries['legal-name-form'][0].flags='i';rejects(()=>validateRecognitionLexicon(forged),'RECOGNITION_BINDING');
});

test('rejects duplicate forms within same category and mode, including cross-card duplicates and decoded pipe duplicates',()=>{
  rejects(()=>compile([file(card({rows:[['USD','text-and-value'],['USD','text-and-value']]}))]),'RECOGNITION_DUPLICATE');
  rejects(()=>compile([file(card()),file(card({id:'second',rows:[['USD','text-and-value']]}),'second.md')]),'RECOGNITION_DUPLICATE');
  rejects(()=>compile([file(card({id:'roles',category:'party-role-form',rows:[['Buyer','name-prefix'],['Buyer','name-prefix']]}))]),'RECOGNITION_DUPLICATE');
  rejects(()=>compile([file(card({id:'names',category:'legal-name-form',rows:[['A|B','latin-suffix'],['A|B','latin-suffix']]}))]),'RECOGNITION_DUPLICATE');
  const allowed=compile([file(card({id:'roles',category:'party-role-form',rows:[['agent','name-prefix'],['agent','non-name']]})),file(card({id:'names',category:'legal-name-form',rows:[['agent','quoted-prefix'],['agent','latin-suffix']]}),'names.md')]);
  assert.equal(allowed.registries['party-role-form'].length,2);assert.equal(allowed.registries['legal-name-form'].length,2);
});

test('rejects repeated paths/IDs and invalid metadata instead of last-wins, status promotion or YAML evaluation',()=>{
  rejects(()=>compile([file(),file()]),'RECOGNITION_DUPLICATE');
  rejects(()=>compile([file(),file(card({rows:[['CNY','text-and-value']]}),'other.md')]),'RECOGNITION_DUPLICATE');
  for(const replacement of ['kind: recognition-lexicon\nstatus: ready','kind: terminology-term','kind: recognition-lexicon\nkind: recognition-lexicon','kind: !custom recognition-lexicon','kind: &anchor recognition-lexicon'])rejects(()=>compile([file(card().replace('kind: recognition-lexicon',replacement))]),'RECOGNITION_METADATA');
  for(const value of ['0','-1','1.5','9007199254740992','"1"','null'])rejects(()=>compile([file(card().replace('version: 1','version: '+value))]),'RECOGNITION_METADATA');
  rejects(()=>compile([file(card().replace('id: currency-main','id: [currency-main]'))]),'RECOGNITION_METADATA');
  rejects(()=>compile([file(card().replace('id: currency-main','id: currency-main\nextra: *missing'))]),'RECOGNITION_METADATA');
});

test('rejects unknown or omitted metadata tables, category, header, mode and non-table trailing prose',()=>{
  const base=card();
  for(const source of [base.replace('currency-code','CURRENCY-CODE'),base.replace('| Источник |','| Origin |'),base.replace('| Источник | Migrated synthetic application source at commit 0123456 |',''),base.replace('Migrated synthetic application source at commit 0123456',' '),base.replace('| Категория | currency-code |','| Категория | currency-code |\n| Категория | currency-code |'),base.replace('| Форма | Применение |','| Pattern | Применение |'),base+'\n## Extra\nNotes',base+'\n<script>throw 1</script>',base.replace('## Формы','## Другое'),base.replace('# Synthetic lexical data','# One\n# Two')])rejects(()=>compile([file(source)]));
  for(const [category,mode] of [['legal-name-form','suffix'],['legal-name-form','quoted_prefix'],['party-role-form','nonname'],['party-role-form','NAME-PREFIX']])rejects(()=>compile([file(card({category,rows:[['test',mode]]}))]),'RECOGNITION_MODE');
});

test('empty/whitespace-only forms and malformed row boundaries never silently disappear',()=>{
  for(const rows of [[],[['','text-and-value']],[['   ','text-and-value']],[['\u00a0','text-and-value']]])rejects(()=>compile([file(card({rows}))]),'RECOGNITION_FORM');
  for(const source of [card().replace('| USD | text-and-value |','USD'),card().replace('| USD | text-and-value |','| USD | text-and-value | EXTRA |'),card().replace('| USD | text-and-value |','| U\nSD | text-and-value |'),card().replace('| USD | text-and-value |','| A|B | text-and-value |')])rejects(()=>compile([file(source)]),'RECOGNITION_TABLE');
});

test('safe relative paths permit nested Unicode but reject traversal, URL/Windows/absolute/control paths',()=>{
  assert.equal(compile([file(card(),'лексика/Валюты.md')]).files[0].path,'лексика/Валюты.md');
  for(const path of ['/absolute.md','../outside.md','a/../b.md','a/./b.md','a//b.md','https://example.test/a.md','C:/a.md','C:a.md','a\\b.md','a.md:stream','a/ b.md','a /b.md','a./b.md','a\0.md','a\n.md','a\u007f.md','no-extension','a/','\ud800.md'])rejects(()=>compile([file(card(),path)]),'RECOGNITION_PATH');
});

test('raw source and object shape reject malformed Unicode, controls, lone CR, extra fields, sparse or accessor data',()=>{
  for(const suffix of ['\ud800','\udfff','\0','\u0001','\r'])rejects(()=>compile([file(card()+suffix)]),'RECOGNITION_SOURCE');
  for(const value of [undefined,null,{},[],{files:[],status:'ready'}])rejects(()=>compileRecognitionLexicon(value),'RECOGNITION_SCHEMA');
  rejects(()=>compile([{...file(),regex:'.*'}]),'RECOGNITION_SCHEMA');
  const sparse=[];sparse.length=1;rejects(()=>compile(sparse),'RECOGNITION_SCHEMA');
  const symbolFile={...file(),[Symbol('hidden')]:'x'};rejects(()=>compile([symbolFile]),'RECOGNITION_SCHEMA');
  let called=false;const accessor={path:'a.md',get markdown(){called=true;return card();}};rejects(()=>compile([accessor]),'RECOGNITION_SCHEMA');assert.equal(called,false);
  const items=[];Object.defineProperty(items,'0',{get(){called=true;return file();},enumerable:true});rejects(()=>compile(items),'RECOGNITION_SCHEMA');assert.equal(called,false);
});

test('file count, UTF8 card bytes and total raw Markdown budgets fail closed at exact boundaries',()=>{
  const atCard=padded(card(),128000);assert.equal(compile([file(atCard)]).files[0].markdown,atCard);rejects(()=>compile([file(atCard+'x')]),'RECOGNITION_LIMIT');
  rejects(()=>compile([file(card()+'中'.repeat(43000))]),'RECOGNITION_LIMIT');
  const full=Array.from({length:8},(_,i)=>file(padded(card({id:'card-'+i,rows:[['FORM'+i,'text-and-value']]}),125000),'c'+i+'.md'));
  assert.equal(compile(full).files.length,8);full[7].markdown+='\n';rejects(()=>compile(full),'RECOGNITION_LIMIT');
  const many=Array.from({length:33},(_,i)=>file(card({id:'card-'+i,rows:[['FORM'+i,'text-and-value']]}),'f'+i+'.md'));
  assert.equal(compile(many.slice(0,32)).files.length,32);rejects(()=>compile(many),'RECOGNITION_SCHEMA');
});

test('replay rejects altered raw, file hash, order, version, registries and unknown fields, even self-rehashed derivations',()=>{
  const snapshot=compile(fixture());
  const mutations=[s=>s.files[0].markdown+='\n',s=>s.files[0].sha256='0'.repeat(64),s=>s.files.reverse(),s=>s.files[0].markdown=s.files[0].markdown.replace('version: 1','version: 2'),s=>s.registries['currency-code'][0].form='CNY',s=>s.registries['currency-code'][0].usage='value-only',s=>delete s.registries['currency-code'][0].usage,s=>s.registries['legal-name-form'][0].position='latin-suffix',s=>s.registries['party-role-form'][0].usage='non-name',s=>s.registries['currency-code'].pop(),s=>s.registries['currency-code'].reverse(),s=>s.registries.regex=[],s=>s.files[0].status='ready',s=>s.status='ready'];
  for(const mutate of mutations){const forged=clone(snapshot);mutate(forged);rejects(()=>validateRecognitionLexicon(forged));resign(forged);rejects(()=>validateRecognitionLexicon(forged));}
  const huge=clone(snapshot);huge.registries['currency-code']=Array(1000000);rejects(()=>validateRecognitionLexicon(huge),'RECOGNITION_BINDING');
  const cyclic=clone(snapshot);cyclic.registries['currency-code'][0].form=cyclic;rejects(()=>validateRecognitionLexicon(cyclic),'RECOGNITION_BINDING');
});

test('legitimate recompile changes the digest for form, provenance, path or version without asserting authority',()=>{
  const original=compile();
  for(const changed of [file(card({rows:[['CNY','text-and-value']]})),file(card({source:'Another explicitly declared inherited source'})),file(card({version:2})),file(card(),'other.md')]){
    const next=compile([changed]);assert.notEqual(next.sha256,original.sha256);assert.deepEqual(validateRecognitionLexicon(clone(next)),next);assert.equal(Object.hasOwn(next,'ready'),false);assert.equal(Object.hasOwn(next,'legalAuthorityEstablished'),false);
  }
});

test('browser bundle with the existing crypto alias compiles and validates exactly the Node snapshot',async()=>{
  const modulePath=fileURLToPath(new URL('../core/recognition-lexicon-format.js',import.meta.url)),cryptoPath=fileURLToPath(new URL('../src/crypto.js',import.meta.url));
  const result=await build({stdin:{contents:'export * from '+JSON.stringify(modulePath)+';',resolveDir:process.cwd()},bundle:true,platform:'browser',format:'esm',write:false,target:'es2022',plugins:[{name:'existing-crypto-alias',setup(b){b.onResolve({filter:/^node:crypto$/},()=>({path:cryptoPath}));}}]});
  const browser=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
  const input=fixture(),node=compile(input),web=browser.compileRecognitionLexicon({files:input});assert.deepEqual(web,node);assert.deepEqual(browser.validateRecognitionLexicon(clone(node)),node);
});


test('currency prose/value scope is explicit Markdown data, not inferred from a valid code or word',()=>{
  const rows=[['USD','text-and-value'],['AUD','text-and-value'],['ALL','value-only'],['TRY','value-only'],['TOP','value-only'],['PEN','value-only']];
  const snapshot=compile([file(card({rows}))]);
  assert.deepEqual(snapshot.registries['currency-code'],rows.map(([form,usage])=>({form,usage})));
  assert.deepEqual(validateRecognitionLexicon(clone(snapshot)),snapshot);
  const changed=compile([file(card({rows:rows.map(([form,usage])=>[form,form==='ALL'?'text-and-value':usage])}))]);
  assert.notEqual(changed.files[0].sha256,snapshot.files[0].sha256);assert.notEqual(changed.sha256,snapshot.sha256);
  assert.equal(changed.registries['currency-code'].find(x=>x.form==='ALL').usage,'text-and-value');
  const forged=clone(snapshot);forged.registries['currency-code'].find(x=>x.form==='ALL').usage='text-and-value';
  rejects(()=>validateRecognitionLexicon(forged),'RECOGNITION_BINDING');rejects(()=>validateRecognitionLexicon(resign(forged)),'RECOGNITION_BINDING');
});

test('currency usage has no implicit legacy/default mode and unknown or competing usages fail closed',()=>{
  const legacy=card().replace('| Форма | Применение |','| Форма |').replace('| --- | --- |\n| USD','| --- |\n| USD').replaceAll(' | text-and-value |',' |');
  rejects(()=>compile([file(legacy)]),'RECOGNITION_TABLE');
  rejects(()=>compile([file(card({rows:[['USD']]}))]),'RECOGNITION_TABLE');
  for(const usage of ['', 'text', 'value', 'all', 'TEXT-AND-VALUE', 'name-prefix', 'value-only, text-and-value'])rejects(()=>compile([file(card({rows:[['USD',usage]]}))]),'RECOGNITION_MODE');
  rejects(()=>compile([file(card({rows:[['ALL','value-only'],['ALL','text-and-value']]}))]),'RECOGNITION_DUPLICATE');
  rejects(()=>compile([file(card({rows:[['ALL','value-only']]})),file(card({id:'second',rows:[['ALL','text-and-value']]}),'second.md')]),'RECOGNITION_DUPLICATE');
  const oldSnapshot=clone(compile());for(const entry of oldSnapshot.registries['currency-code'])delete entry.usage;
  rejects(()=>validateRecognitionLexicon(oldSnapshot),'RECOGNITION_BINDING');
});
