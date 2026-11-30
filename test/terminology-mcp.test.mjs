import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {readMcpTerminology,TERMINOLOGY_MCP_LIMITS} from '../bridge/terminology-client.mjs';
import {readTerminologyCorpus} from '../bridge/terminology-reader.mjs';
import {validateTerminologyCorpus,selectTerminology} from '../core/terminology-corpus.js';

const serverFile=fileURLToPath(new URL('../bridge/terminology-mcp.mjs',import.meta.url));
function term(text='bolt'){
  return ['---','kind: terminology-term','id: synthetic-bolt','version: 1','status: draft','---','# Synthetic',
    '## Термин','| Поле | Значение |','| --- | --- |','| Исходный язык | en |','| Исходный текст | '+text+' |','| Область | Synthetic fixture |','| Значение | A fixture only |','| Исключения | Unknown |','| Пример | Synthetic |',
    '## Переводы','| Язык | Перевод |','| --- | --- |','| ru | болт |',''].join('\n');
}
function reference(id,size=120000){return ['---','kind: terminology-reference','id: '+id,'version: 1','status: draft','---','# Synthetic reference','## Справка','| Поле | Значение |','| --- | --- |','| Область | Synthetic fixture |','| Назначение | Transport size test |','| Источник | Locally authored synthetic test |','## Материал','x'.repeat(size),''].join('\n');}
async function fixture(t){
  const base=await mkdtemp(join(tmpdir(),'terminology-mcp-')),root=join(base,'dictionary');
  t.after(()=>rm(base,{recursive:true,force:true}));
  await mkdir(join(root,'10 Термины'),{recursive:true});
  const path=join(root,'10 Термины','term.md');await writeFile(path,term());return {base,root,path};
}
async function connect(root){
  const client=new Client({name:'synthetic-terminology-test',version:'1.0.0'});
  const transport=new StdioClientTransport({command:process.execPath,args:[serverFile],env:{TERMINOLOGY_VAULT_PATH:root},stderr:'ignore'});
  await client.connect(transport);return {client,transport};
}
async function closes(client,transport){try{await client.close();}finally{await transport.close();}}
function childProcesses(){return process._getActiveHandles().filter(x=>x?.constructor?.name==='ChildProcess'&&x.exitCode===null&&x.signalCode===null);}

test('actual fixed MCP client returns the same validated raw snapshot and closes its own child',async t=>{
  const {base,root,path}=await fixture(t),before=new Set(childProcesses());
  const actual=await readMcpTerminology({terminologyPath:root});
  assert.deepEqual(actual,await readTerminologyCorpus(root));assert.equal(actual.cards[0].source.markdown,term());
  assert.equal(actual.automaticApplication,false);assert.equal(actual.semanticCorrectnessEstablished,false);assert.equal(actual.legalAuthorityEstablished,false);
  assert.equal(actual.cards[0].status,'draft');assert.ok(!JSON.stringify(actual).includes(base));assert.equal(await readFile(path,'utf8'),term());
  assert.equal(childProcesses().filter(x=>!before.has(x)).length,0);
  const card=actual.cards[0];assert.throws(()=>selectTerminology({corpus:actual,selections:[{id:card.id,version:card.version,cardSha256:card.source.sha256,domain:card.content.domain,meaning:card.content.meaning}],sourceLanguage:'en',targetLanguages:['ru']}));
});

test('one read-only no-argument tool; same MCP session reads new saved content without cache or status mutation',async t=>{
  const {base,root,path}=await fixture(t),{client,transport}=await connect(root);
  try{
    const tools=await client.listTools();assert.deepEqual(tools.tools.map(x=>x.name),['terminology_snapshot']);
    const tool=tools.tools[0];assert.deepEqual(tool.inputSchema.properties,{});assert.equal(tool.inputSchema.additionalProperties,false);assert.equal(tool.annotations.readOnlyHint,true);assert.equal(tool.annotations.destructiveHint,false);
    const first=await client.callTool({name:'terminology_snapshot',arguments:{}});validateTerminologyCorpus(first.structuredContent);assert.ok(!first.isError);assert.ok(first.content[0].text.length<300);
    await writeFile(path,term('nut'));
    const second=await client.callTool({name:'terminology_snapshot',arguments:{}});assert.equal(second.structuredContent.cards[0].content.sourceText,'nut');assert.notEqual(first.structuredContent.corpusSha256,second.structuredContent.corpusSha256);
    const illegal=await client.callTool({name:'terminology_snapshot',arguments:{path:base,command:'anything',status:'ready'}});assert.equal(illegal.isError,true);
    assert.equal(await readFile(path,'utf8'),term('nut'));
    await writeFile(path,'invalid Markdown');const invalid=await client.callTool({name:'terminology_snapshot',arguments:{}});assert.equal(invalid.isError,true);assert.equal(invalid.structuredContent,undefined);assert.ok(!invalid.content[0].text.includes(base));
  }finally{await closes(client,transport);}
});

test('bad roots, external links and malformed source refuse rather than fall back or expose partial cards',async t=>{
  const {base,root,path}=await fixture(t);
  await assert.rejects(readMcpTerminology({terminologyPath:'relative'}),{code:'TERMINOLOGY_MCP_PATH'});
  await assert.rejects(readMcpTerminology({}),{code:'TERMINOLOGY_MCP_PATH'});
  await assert.rejects(readMcpTerminology({terminologyPath:base}),{code:'TERMINOLOGY_MCP_SOURCE'});
  await writeFile(path,'invalid');await assert.rejects(readMcpTerminology({terminologyPath:root}),{code:'TERMINOLOGY_MCP_SOURCE'});
  await rm(path);const external=join(base,'outside.md');await writeFile(external,term('PRIVATE-OUTSIDE'));await symlink(external,path);
  await assert.rejects(readMcpTerminology({terminologyPath:root}),{code:'TERMINOLOGY_MCP_SOURCE'});assert.equal(await readFile(external,'utf8'),term('PRIVATE-OUTSIDE'));
});

test('cancel before start and during connection leaves no owned child alive',async t=>{
  const {root}=await fixture(t),before=new Set(childProcesses());
  await assert.rejects(readMcpTerminology({terminologyPath:root,signal:AbortSignal.abort()}),{name:'AbortError'});
  const controller=new AbortController(),pending=readMcpTerminology({terminologyPath:root,signal:controller.signal});setTimeout(()=>controller.abort(),5);
  await assert.rejects(pending);assert.equal(childProcesses().filter(x=>!before.has(x)).length,0);
});

test('snapshot larger than legal transport 4 MB succeeds losslessly under dedicated 32 MB bound',async t=>{
  const {root}=await fixture(t);await mkdir(join(root,'20 Справки'));
  for(let i=0;i<15;i++)await writeFile(join(root,'20 Справки','r'+i+'.md'),reference('ref-'+i));
  const corpus=await readMcpTerminology({terminologyPath:root}),bytes=Buffer.byteLength(JSON.stringify(corpus));
  assert.ok(bytes>4_000_000);assert.ok(bytes<TERMINOLOGY_MCP_LIMITS.payloadBytes);assert.equal(corpus.cards.length,16);
  assert.equal(corpus.corpusSha256,(await readTerminologyCorpus(root)).corpusSha256);
});


test('abort also releases SDK initialization timers so an isolated caller exits promptly',async t=>{
  const {root}=await fixture(t),url=new URL('../bridge/terminology-client.mjs',import.meta.url).href;
  const code=`import {readMcpTerminology} from ${JSON.stringify(url)}; const c=new AbortController(); const p=readMcpTerminology({terminologyPath:process.argv[1],signal:c.signal}); setTimeout(()=>c.abort(),5); try {await p;process.exitCode=2;} catch {}`;
  await promisify(execFile)(process.execPath,['--input-type=module','-e',code,root],{timeout:4000});
});

test('raw corpus within 8 MB but escaped serialized result over 32 MB fails without truncation',async t=>{
  const {root}=await fixture(t);await mkdir(join(root,'20 Справки'));
  for(let i=0;i<45;i++)await writeFile(join(root,'20 Справки','r'+i+'.md'),reference('ref-'+i).replace('x'.repeat(120000),String.fromCharCode(92).repeat(120000)));
  await assert.rejects(readMcpTerminology({terminologyPath:root}),{code:'TERMINOLOGY_MCP_SOURCE'});
});
