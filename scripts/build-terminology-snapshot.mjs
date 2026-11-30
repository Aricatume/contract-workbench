#!/usr/bin/env node
import {lstat,realpath,mkdir,open,rename,unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {dirname,basename,resolve,relative,sep,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';
import {readTerminologyCorpus} from '../bridge/terminology-reader.mjs';

const fail=(code,message)=>{throw Object.assign(new Error(message),{code});};
const inside=(root,path)=>{const r=relative(root,path);return r===''||(!r.startsWith('..'+sep)&&r!=='..'&&!isAbsolute(r));};
const usage='node scripts/build-terminology-snapshot.mjs --source <dictionary-folder> --output <snapshot.json> [--version <label>]';
function argumentsFor(argv){
  const args={};
  for(let i=0;i<argv.length;i++){
    const flag=argv[i],key={'--source':'source','--output':'output','--version':'version'}[flag];
    if(!key||Object.hasOwn(args,key)||typeof argv[i+1]!=='string'||!argv[i+1]||argv[i+1].startsWith('--'))fail('TERMINOLOGY_EXPORT_ARGUMENT','Укажите --source и --output явно, без повторов и неизвестных параметров.');
    args[key]=argv[++i];
  }
  if(!args.source||!args.output)fail('TERMINOLOGY_EXPORT_ARGUMENT',usage);
  return args;
}
async function regularDestination(path){
  try{const stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)fail('TERMINOLOGY_EXPORT_PATH','Выходной путь должен быть обычным файлом, не ссылкой.');return stat;}
  catch(error){if(error?.code==='ENOENT')return null;throw error;}
}

async function outputParent(path,source){
  let ancestor=dirname(path);const missing=[];
  while(true){
    try{await lstat(ancestor);break;}
    catch(error){if(error?.code!=='ENOENT')throw error;missing.unshift(basename(ancestor));const up=dirname(ancestor);if(up===ancestor)throw error;ancestor=up;}
  }
  const canonicalAncestor=await realpath(ancestor),parent=resolve(canonicalAncestor,...missing);
  if(inside(source,resolve(parent,basename(path))))fail('TERMINOLOGY_EXPORT_PATH','Выходной путь ведёт внутрь канонического словаря.');
  // Resolve existing aliases before creating any output directories.
  await mkdir(parent,{recursive:true});
  if(await realpath(parent)!==parent)fail('TERMINOLOGY_EXPORT_CHANGED','Выходной путь изменился во время создания папки.');
  return parent;
}

/** Local export only. It neither publishes nor selects any terminology card. */
export async function exportTerminologySnapshot({source,output,version}){
  const sourcePath=resolve(source),outputPath=resolve(output);
  if(inside(sourcePath,outputPath))fail('TERMINOLOGY_EXPORT_PATH','Снимок нельзя записывать внутрь канонического словаря.');
  const corpus=await readTerminologyCorpus(sourcePath,{version});
  const canonicalSource=await realpath(sourcePath);
  const parent=await outputParent(outputPath,canonicalSource),destination=resolve(parent,basename(outputPath));
  if(inside(canonicalSource,destination))fail('TERMINOLOGY_EXPORT_PATH','Ссылка выходного пути ведёт внутрь канонического словаря.');
  const parentBefore=await lstat(parent,{bigint:true});
  await regularDestination(destination);
  const payload=JSON.stringify(corpus,null,2)+'\n';
  if(Buffer.byteLength(payload)>64*1024*1024)fail('TERMINOLOGY_EXPORT_LIMIT','Снимок превышает 64 МиБ; он не обрезался.');
  const temporary=resolve(parent,'.'+basename(outputPath)+'.'+randomBytes(12).toString('hex')+'.tmp');
  let handle,committed=false;
  try{
    handle=await open(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
    await handle.writeFile(payload,'utf8');await handle.sync();await handle.close();handle=null;
    const parentAfter=await lstat(parent,{bigint:true});
    if(!parentAfter.isDirectory()||parentAfter.isSymbolicLink()||parentBefore.dev!==parentAfter.dev||parentBefore.ino!==parentAfter.ino||await realpath(parent)!==parent)fail('TERMINOLOGY_EXPORT_CHANGED','Выходная папка изменилась во время записи.');
    await regularDestination(destination);
    await rename(temporary,destination);committed=true;
    return {cards:corpus.cards.length,version:corpus.version,corpusSha256:corpus.corpusSha256};
  }finally{
    await handle?.close();
    if(!committed)await unlink(temporary).catch(error=>{if(error?.code!=='ENOENT')throw error;});
  }
}
export async function main(argv=process.argv.slice(2)){
  if(argv.length===1&&argv[0]==='--help'){process.stdout.write(usage+'\n');return;}
  const args=argumentsFor(argv),result=await exportTerminologySnapshot(args);
  process.stdout.write(JSON.stringify(result)+'\n');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main().catch(error=>{process.stderr.write((error.code||'TERMINOLOGY_EXPORT_ERROR')+': '+error.message+'\n');process.exitCode=1;});
}
