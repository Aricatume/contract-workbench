import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink,link,lstat,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readTerminologyCorpus} from '../bridge/terminology-reader.mjs';
import {exportTerminologySnapshot} from '../scripts/build-terminology-snapshot.mjs';
import {validateTerminologyCorpus} from '../core/terminology-corpus.js';

const exec=promisify(execFile);
const script=new URL('../scripts/build-terminology-snapshot.mjs',import.meta.url).pathname;
function term(id='term-a',text='bolt',status='draft'){
  return ['---','kind: terminology-term','id: '+id,'version: 1','status: '+status,'---','# Synthetic',
    '## Термин','| Поле | Значение |','| --- | --- |','| Исходный язык | en |','| Исходный текст | '+text+' |','| Область | Synthetic test |','| Значение | Fixture, not reviewed |','| Исключения | Unknown |','| Пример | Synthetic only |',
    '## Переводы','| Язык | Перевод |','| --- | --- |','| ru | болт |',''].join('\n');
}
async function fixture(t){
  const base=await mkdtemp(join(tmpdir(),'terminology-reader-'));t.after(()=>rm(base,{recursive:true,force:true}));
  const root=join(base,'dictionary');await mkdir(join(root,'10 Термины'),{recursive:true});return {base,root};
}
const put=(root,name,body)=>writeFile(join(root,'10 Термины',name),body);
const rejected=(p,code)=>assert.rejects(p,error=>error.code===code);

test('reads only selected visible Markdown subdirectories; stable sorted content version contains no host paths',async t=>{
  const {base,root}=await fixture(t);await mkdir(join(root,'20 Справки'));await mkdir(join(root,'10 Термины','nested'));
  await put(root,'z.md',term('term-z'));await writeFile(join(root,'10 Термины','nested','a.MD'),term('term-a','货物 😀').replaceAll('\n','\r\n'));
  await writeFile(join(root,'10 Термины','notes.txt'),'PRIVATE-NOT-A-CARD');await put(root,'.hidden.md','PRIVATE-HIDDEN');
  await mkdir(join(root,'10 Термины','.private'));await writeFile(join(root,'10 Термины','.private','ignored.md'),'SECRET');
  await writeFile(join(root,'AGENTS.md'),'SECRET ROOT');await mkdir(join(root,'.obsidian'));await writeFile(join(root,'.obsidian','settings.md'),'SECRET SETTINGS');
  const first=await readTerminologyCorpus(root),again=await readTerminologyCorpus(root);
  assert.deepEqual(first,again);assert.match(first.version,/^sha256:[a-f0-9]{64}$/);assert.deepEqual(first.cards.map(c=>c.id),['term-a','term-z']);
  assert.ok(first.cards[0].source.markdown.includes('\r\n'));assert.equal(first.cards[0].content.sourceText,'货物 😀');assert.equal(validateTerminologyCorpus(JSON.parse(JSON.stringify(first))).corpusSha256,first.corpusSha256);
  assert.ok(!JSON.stringify(first).includes(base));assert.ok(!JSON.stringify(first).includes('SECRET'));assert.ok(first.cards.every(c=>c.status==='draft'&&!c.selectable));
  await put(root,'z.md',term('term-z','changed'));const changed=await readTerminologyCorpus(root);assert.notEqual(changed.version,first.version);assert.notEqual(changed.corpusSha256,first.corpusSha256);
  assert.equal((await readTerminologyCorpus(root,{version:'explicit-v1'})).version,'explicit-v1');
});

test('empty selected folder is explicit empty data; wrong root does not silently scan its children',async t=>{
  const {base,root}=await fixture(t);const empty=await readTerminologyCorpus(root);assert.equal(empty.cards.length,0);assert.equal(empty.automaticApplication,false);
  await rejected(readTerminologyCorpus(base),'TERMINOLOGY_READER_ROOT');await rejected(readTerminologyCorpus('relative/path'),'TERMINOLOGY_READER_ROOT');
});

test('symlink root including trailing slash, selected subdir, nested dir and file never reads outside targets',async t=>{
  const {base,root}=await fixture(t),outside=join(base,'outside');await mkdir(outside);await writeFile(join(outside,'card.md'),term('outside-secret'));
  const alias=join(base,'alias');await symlink(root,alias);
  for(const path of [alias,alias+'/'])await rejected(readTerminologyCorpus(path),'TERMINOLOGY_READER_ROOT');
  const file=join(root,'10 Термины','card.md');await symlink(join(outside,'card.md'),file);await rejected(readTerminologyCorpus(root),'TERMINOLOGY_READER_PATH');await rm(file);
  const dir=join(root,'10 Термины','outside');await symlink(outside,dir);await rejected(readTerminologyCorpus(root),'TERMINOLOGY_READER_PATH');await rm(dir);
  await symlink(outside,join(root,'20 Справки'));await rejected(readTerminologyCorpus(root),'TERMINOLOGY_READER_PATH');
});

test('hardlinked card, non-UTF8 text, invalid Markdown and duplicate IDs fail rather than skip or last-wins',async t=>{
  const {base,root}=await fixture(t),outside=join(base,'source.md'),path=join(root,'10 Термины','a.md');
  await writeFile(outside,term());await link(outside,path);await rejected(readTerminologyCorpus(root),'TERMINOLOGY_READER_FILE');await rm(path);
  await writeFile(path,Buffer.from([0xff,0xfe,0x61]));await rejected(readTerminologyCorpus(root),'TERMINOLOGY_READER_UTF8');
  await writeFile(path,'not a card');await rejected(readTerminologyCorpus(root),'TERMINOLOGY_METADATA');
  await writeFile(path,term());await put(root,'b.md',term());await rejected(readTerminologyCorpus(root),'TERMINOLOGY_CONFLICT');
});

test('oversized cards and cumulative bytes reject before producing a partial corpus',async t=>{
  const {root}=await fixture(t);await put(root,'big.md','x'.repeat(128001));await rejected(readTerminologyCorpus(root),'TERMINOLOGY_READER_LIMIT');await rm(join(root,'10 Термины','big.md'));
  const body='x'.repeat(127000);for(let i=0;i<63;i++)await put(root,'c'+String(i).padStart(2,'0')+'.md',body);
  await rejected(readTerminologyCorpus(root),'TERMINOLOGY_READER_LIMIT');
});

test('nested traversal has an explicit depth bound',async t=>{
  const {root}=await fixture(t);let dir=join(root,'10 Термины');for(let i=0;i<17;i++){dir=join(dir,'d');await mkdir(dir);}
  await rejected(readTerminologyCorpus(root),'TERMINOLOGY_READER_LIMIT');
});

test('CLI needs explicit source/output and exports same replayable raw-plus-derived corpus, with no autoactivation',async t=>{
  const {base,root}=await fixture(t);await put(root,'a.md',term());const output=join(base,'result','snapshot.json');
  const result=await exec(process.execPath,[script,'--source',root,'--output',output]);const summary=JSON.parse(result.stdout),snapshot=JSON.parse(await readFile(output,'utf8'));
  assert.equal(validateTerminologyCorpus(snapshot).corpusSha256,summary.corpusSha256);assert.deepEqual(snapshot,await readTerminologyCorpus(root));assert.equal(snapshot.cards[0].source.markdown,term());assert.equal(snapshot.automaticApplication,false);
  assert.ok(!result.stdout.includes(base));assert.equal((await lstat(output)).mode&0o777,0o600);
  for(const args of [[],['--source',root],['--output',output],['--source',root,'--output',output,'--unknown','x'],['--source',root,'--source',root,'--output',output]])await assert.rejects(exec(process.execPath,[script,...args]));
});

test('failed parse leaves previous export intact; direct/aliased source destinations are refused before mkdir',async t=>{
  const {base,root}=await fixture(t),output=join(base,'snapshot.json');await put(root,'a.md',term());await writeFile(output,'PREVIOUS');
  await put(root,'bad.md','bad');await assert.rejects(exportTerminologySnapshot({source:root,output}));assert.equal(await readFile(output,'utf8'),'PREVIOUS');assert.ok(!(await readdir(base)).some(n=>n.endsWith('.tmp')));await rm(join(root,'10 Термины','bad.md'));
  await rejected(exportTerminologySnapshot({source:root,output:join(root,'10 Термины','a.md')}),'TERMINOLOGY_EXPORT_PATH');assert.equal(await readFile(join(root,'10 Термины','a.md'),'utf8'),term());
  const alias=join(base,'output-alias');await symlink(root,alias);
  await rejected(exportTerminologySnapshot({source:root,output:join(alias,'must-not-be-created','snapshot.json')}),'TERMINOLOGY_EXPORT_PATH');
  await assert.rejects(lstat(join(root,'must-not-be-created')),{code:'ENOENT'});
});

test('symlink output is rejected without overwriting its target; exports never mutate source status',async t=>{
  const {base,root}=await fixture(t);const raw=term('term-ready','bolt','ready');await put(root,'a.md',raw);
  const target=join(base,'target.json'),output=join(base,'alias.json');await writeFile(target,'KEEP');await symlink(target,output);
  await rejected(exportTerminologySnapshot({source:root,output}),'TERMINOLOGY_EXPORT_PATH');assert.equal(await readFile(target,'utf8'),'KEEP');assert.equal(await readFile(join(root,'10 Термины','a.md'),'utf8'),raw);
  await rm(output);await exportTerminologySnapshot({source:root,output});assert.equal(JSON.parse(await readFile(output,'utf8')).cards[0].status,'ready');
});
