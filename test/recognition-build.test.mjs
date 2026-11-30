import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,cp,readFile,writeFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import JSZip from 'jszip';
import {buildRecognitionSnapshot} from '../scripts/build-recognition-snapshot.mjs';
import {createRecognitionLexicon,recognitionLexiconInfo} from '../core/recognition-lexicon.js';
import {compileRecognitionLexicon} from '../core/recognition-lexicon-format.js';

const publicVault=fileURLToPath(new URL('../public/recognition-vault',import.meta.url));
async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'contract-recognition-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const source=join(root,'source'),projectRoot=join(root,'project');
  await cp(publicVault,source,{recursive:true});await mkdir(projectRoot);
  return {root,source,projectRoot};
}
const parsed=async path=>JSON.parse(await readFile(path,'utf8'));

test('published runtime is reproduced from actual Markdown, no separate list or Intl dependency',async()=>{
  const names=['currency-code','legal-name-form','party-role-form'];
  const files=await Promise.all(names.map(async name=>{const path='10 Реестры/'+name+'.md';return {path,markdown:await readFile(join(publicVault,path),'utf8')};}));
  const compiled=compileRecognitionLexicon({files});
  assert.equal(compiled.sha256,recognitionLexiconInfo.sha256);
  assert.equal(compiled.registries['currency-code'].length,163);
});

test('saved Markdown edit changes rebuilt runtime; archives contain exact source and excluded folders stay unread',async t=>{
  const {source,projectRoot}=await setup(t);
  await mkdir(join(source,'.obsidian'));await writeFile(join(source,'.obsidian','private.json'),'DO NOT EXPORT');
  await mkdir(join(source,'client-documents'));await writeFile(join(source,'client-documents','contract.md'),'DO NOT READ');
  const before=await buildRecognitionSnapshot({source,projectRoot});
  const currency=join(source,'10 Реестры/currency-code.md');
  await writeFile(currency,(await readFile(currency,'utf8')).replace('| AUD | text-and-value |','| ZZQ | text-and-value |'));
  const after=await buildRecognitionSnapshot({source,projectRoot});assert.notEqual(after.snapshotSha256,before.snapshotSha256);
  const snapshot=await parsed(join(projectRoot,'public/recognition-snapshot.json'));
  const runtime=createRecognitionLexicon(snapshot);
  assert.equal(runtime.currencyPattern().test('10 AUD'),false);
  assert.equal(runtime.currencyPattern().test('10 ZZQ'),true);
  const raw=JSON.stringify(snapshot);assert.ok(!raw.includes(source));assert.ok(!raw.includes('DO NOT'));
  const zip=await JSZip.loadAsync(await readFile(join(projectRoot,'public/recognition-vault.zip')),{checkCRC32:true});
  assert.equal(Object.keys(zip.files).length,5);
  assert.equal(await zip.file('recognition-vault/10 Реестры/currency-code.md').async('string'),await readFile(currency,'utf8'));
  assert.ok(Object.keys(zip.files).every(path=>!path.includes('client-documents')&&!path.includes('.obsidian')));
  // Existing runtime remains bound to its immutable snapshot, not edited in place.
  assert.equal(recognitionLexiconInfo.sha256,before.snapshotSha256);
});

test('bad card, missing mode, private path and symlink refuse before replacing export',async t=>{
  const {source,projectRoot,root}=await setup(t);
  await buildRecognitionSnapshot({source,projectRoot});
  const output=join(projectRoot,'public/recognition-snapshot.json'),original=await readFile(output,'utf8');
  const currency=join(source,'10 Реестры/currency-code.md'),currencyText=await readFile(currency,'utf8');
  await writeFile(currency,currencyText+'| AUD | text-and-value |\n');
  await assert.rejects(buildRecognitionSnapshot({source,projectRoot}),/повторена/);
  assert.equal(await readFile(output,'utf8'),original);
  await writeFile(currency,currencyText.replace('| AUD | text-and-value |','| USDollar | text-and-value |'));
  await assert.rejects(buildRecognitionSnapshot({source,projectRoot}),/трёх заглавных/);
  await writeFile(currency,currencyText);
  const roles=join(source,'10 Реестры/party-role-form.md'),rolesText=await readFile(roles,'utf8');
  await writeFile(roles,rolesText.split('\n').filter(line=>!line.includes('non-name')).join('\n'));
  await assert.rejects(buildRecognitionSnapshot({source,projectRoot}),/оба применения/);
  await writeFile(roles,rolesText);
  await writeFile(currency,currencyText.replace('Перенос данных','/Users/private/secret Перенос данных'));
  await assert.rejects(buildRecognitionSnapshot({source,projectRoot}),/приватный путь/);
  await writeFile(currency,'\uFEFF'+currencyText);
  await assert.rejects(buildRecognitionSnapshot({source,projectRoot}),/Unicode|frontmatter/);
  await writeFile(currency,currencyText);await rm(currency);
  await writeFile(join(root,'alias.md'),currencyText);await symlink(join(root,'alias.md'),currency);
  await assert.rejects(buildRecognitionSnapshot({source,projectRoot}),/обычные видимые/);
  assert.equal(await readFile(output,'utf8'),original);
});

test('literal forms do not become regex and names inside longer Unicode words are not cut out',async()=>{
  const snapshot=await parsed(new URL('../public/recognition-snapshot.json',import.meta.url));
  const files=snapshot.files.map(({path,markdown})=>({path,markdown:path.endsWith('legal-name-form.md')?markdown.replace('| LLC | latin-suffix |','| L.L.C. | latin-suffix |'):markdown}));
  const runtime=createRecognitionLexicon(compileRecognitionLexicon({files}));
  assert.ok(runtime.legalNamePattern('latin-suffix').test('Acme L.L.C.'));
  assert.equal(runtime.legalNamePattern('latin-suffix').test('Acme LxLyCz'),false);
  assert.equal(runtime.legalNamePattern('latin-suffix').test('客户Acme Ltd'),false);
  assert.equal(runtime.legalNamePattern('latin-suffix').test('éAcme Ltd'),false);
});
