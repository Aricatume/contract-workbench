#!/usr/bin/env node
import {lstat,realpath,readdir,open,mkdir,rename,unlink,readFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes,createHash} from 'node:crypto';
import JSZip from 'jszip';
import {compileRecognitionLexicon} from '../core/recognition-lexicon-format.js';

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const MAX=1_000_000, directory='10 Реестры';
const check=(ok,message)=>{if(!ok)throw new Error(message);};
const sha=text=>createHash('sha256').update(text).digest('hex');
const sameFile=(a,b)=>['dev','ino','size','mtimeNs','ctimeNs'].every(key=>a[key]===b[key]);
const privateText=text=>/\/Users\/|\/private\/var\/|[A-Za-z]:\\Users\\|-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/.test(text);
async function regularDirectory(path){const stat=await lstat(path,{bigint:true});check(stat.isDirectory()&&!stat.isSymbolicLink(),'Папка реестров должна быть обычным каталогом.');return stat;}
async function readRegular(path){
  const before=await lstat(path,{bigint:true});
  check(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&before.size<=128000n,'Карточка должна быть обычным файлом до 128 000 байт, без ссылок.');
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const opened=await handle.stat({bigint:true});check(sameFile(before,opened),'Карточка изменилась перед чтением.');
    const buffer=Buffer.alloc(Number(before.size)+1),{bytesRead}=await handle.read(buffer,0,buffer.length,0);
    const after=await handle.stat({bigint:true}),named=await lstat(path,{bigint:true});
    check(bytesRead===Number(before.size)&&sameFile(before,after)&&sameFile(before,named),'Карточка изменилась во время чтения.');
    const markdown=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,bytesRead));
    check(!privateText(markdown),'В публичном справочнике обнаружен приватный путь или похожая на секрет строка.');
    return markdown;
  }finally{await handle.close();}
}
async function atomicWrite(path,content){
  await mkdir(dirname(path),{recursive:true});
  try{const stat=await lstat(path);check(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1,'Выходной файл не должен быть ссылкой.');}catch(error){if(error.code!=='ENOENT')throw error;}
  const temporary=path+'.'+randomBytes(8).toString('hex')+'.tmp';
  let handle;
  try{handle=await open(temporary,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o644);await handle.writeFile(content);await handle.close();handle=null;await rename(temporary,path);}
  finally{await handle?.close();await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
}

/** Explicit source folder only; build default is the already exported public Markdown. */
export async function buildRecognitionSnapshot({projectRoot=ROOT,source=join(projectRoot,'public/recognition-vault')}={}){
  const sourcePath=resolve(source),sourceBefore=await regularDirectory(sourcePath),canonical=await realpath(sourcePath);
  const cardsPath=join(sourcePath,directory),cardsBefore=await regularDirectory(cardsPath);
  const entries=await readdir(cardsPath,{withFileTypes:true});
  check(entries.length<=32&&entries.length>0,'Нужны 1–32 карточки в папке «10 Реестры».');
  check(entries.every(entry=>entry.isFile()&&!entry.isSymbolicLink()&&!entry.name.startsWith('.')&&entry.name.endsWith('.md')),'В папке реестров допустимы только обычные видимые Markdown-карточки.');
  const names=entries.map(entry=>entry.name).sort(),files=[];let size=0;
  for(const name of names){const markdown=await readRegular(join(cardsPath,name));size+=Buffer.byteLength(markdown);check(size<=MAX,'Общий Markdown превышает 1 МБ.');files.push({path:directory+'/'+name,markdown});}
  const snapshot=compileRecognitionLexicon({files});
  for(const category of ['currency-code','legal-name-form','party-role-form'])check(snapshot.registries[category].length>0,'Необходимы все три реестра распознавания.');
  check(snapshot.registries['currency-code'].every(row=>/^[A-Z]{3}$/.test(row.form)),'Валютный реестр содержит запись, отличную от трёх заглавных латинских букв.');
  check(snapshot.registries['currency-code'].some(row=>row.usage==='text-and-value'),'Нужны валютные обозначения для текстовой защиты.');
  for(const mode of ['quoted-prefix','latin-suffix'])check(snapshot.registries['legal-name-form'].some(row=>row.position===mode),'Нужны обе позиции форм наименования.');
  for(const mode of ['name-prefix','non-name'])check(snapshot.registries['party-role-form'].some(row=>row.usage===mode),'Нужны оба применения форм роли.');
  const supplementary=[];
  for(const name of ['00 Индекс.md','AGENTS.md'])supplementary.push({path:name,markdown:await readRegular(join(sourcePath,name))});
  check(sameFile(sourceBefore,await lstat(sourcePath,{bigint:true}))&&sameFile(cardsBefore,await lstat(cardsPath,{bigint:true}))&&await realpath(sourcePath)===canonical,'Папка справочника изменилась во время чтения.');
  const all=[...files,...supplementary].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  const zip=new JSZip();
  for(const file of all)zip.file('recognition-vault/'+file.path,file.markdown,{createFolders:false,date:new Date('2000-01-01T00:00:00Z'),unixPermissions:0o100644});
  const zipBytes=await zip.generateAsync({type:'nodebuffer',platform:'UNIX',compression:'DEFLATE',compressionOptions:{level:6}});
  const reopened=await JSZip.loadAsync(zipBytes,{checkCRC32:true});
  check(Object.keys(reopened.files).length===all.length,'Неверный состав архива словарей.');
  for(const file of all)check(await reopened.file('recognition-vault/'+file.path)?.async('string')===file.markdown,'Архив словарей не воспроизводит Markdown.');
  const inventory={protocol:'recognition-export/1',snapshotSha256:snapshot.sha256,files:all.map(file=>({path:file.path,sha256:sha(file.markdown),bytes:Buffer.byteLength(file.markdown)})),archive:{file:'recognition-vault.zip',sha256:sha(zipBytes),bytes:zipBytes.length,roundtripVerified:true},sourceOfTruth:'Markdown; JSON is generated, not an independent dictionary.',scope:'Inherited application recognition forms; no legal or linguistic attestation.'};
  const publicRoot=join(projectRoot,'public'),destination=join(publicRoot,'recognition-vault');
  await mkdir(publicRoot,{recursive:true});await regularDirectory(publicRoot);
  // Validate all source data and archive before replacing any exported artifact.
  if(resolve(destination)!==sourcePath){
    for(const folder of [destination,join(destination,directory)]){await mkdir(folder,{recursive:true});await regularDirectory(folder);}
    // Obsolete entries must not silently remain in the published folder.
    const targetCards=join(destination,directory);
    try{const present=await readdir(targetCards);check(present.every(name=>names.includes(name)),'В экспортной папке есть удалённые из источника карточки. Удалите их явно перед экспортом.');}catch(error){if(error.code!=='ENOENT')throw error;}
    for(const file of all)await atomicWrite(join(destination,file.path),file.markdown);
  }
  await atomicWrite(join(publicRoot,'recognition-snapshot.json'),JSON.stringify(snapshot,null,2)+'\n');
  await atomicWrite(join(publicRoot,'recognition-vault.zip'),zipBytes);
  await atomicWrite(join(publicRoot,'recognition-inventory.json'),JSON.stringify(inventory,null,2)+'\n');
  return {snapshotSha256:snapshot.sha256,registries:Object.fromEntries(Object.entries(snapshot.registries).map(([key,values])=>[key,values.length])),files:all.length,archiveRoundtrip:true};
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2);
  check(args.length===0 || args.length===2&&args[0]==='--source'&&args[1]&&!args[1].startsWith('--'),'Usage: node scripts/build-recognition-snapshot.mjs [--source <recognition-vault>]');
  console.log(JSON.stringify(await buildRecognitionSnapshot(args.length?{source:args[1]}:{})));
}
