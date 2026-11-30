import {constants} from 'node:fs';
import {lstat,realpath,open,opendir} from 'node:fs/promises';
import {isAbsolute,join,relative,sep,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {buildTerminologyCorpus,validateTerminologyCorpus} from '../core/terminology-corpus.js';

export const TERMINOLOGY_CARD_DIRECTORIES=Object.freeze(['10 Термины','20 Справки']);
export const TERMINOLOGY_READER_LIMITS=Object.freeze({
  cardBytes:128000,corpusBytes:8000000,cards:6000,directoryEntries:20000,depth:16
});
const fail=(code,message)=>{throw Object.assign(new Error(message),{code});};
const check=(condition,code,message)=>{if(!condition)fail(code,message);};
const sha=value=>createHash('sha256').update(value).digest('hex');
const inside=(root,path)=>{const r=relative(root,path);return r===''||(!r.startsWith('..'+sep)&&r!=='..'&&!isAbsolute(r));};
const sameIdentity=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
const sameFile=(a,b)=>sameIdentity(a,b)&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const decoder=()=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
function utf8(bytes,where){
  try{return decoder().decode(bytes);}catch{fail('TERMINOLOGY_READER_UTF8','Неверный UTF-8: '+where);}
}
function entryName(value){
  const name=Buffer.isBuffer(value)?utf8(value,'имя файла'):value;
  check(typeof name==='string'&&name&&name!=='.'&&name!=='..'&&!/[\\/\0\r\n]/.test(name),'TERMINOLOGY_READER_PATH','Неподдерживаемое имя внутри словаря.');
  return name;
}
async function directory(path,root){
  const stat=await lstat(path,{bigint:true});
  check(!stat.isSymbolicLink()&&stat.isDirectory(),'TERMINOLOGY_READER_PATH','Ожидалась обычная папка словаря, не символическая ссылка.');
  const resolved=await realpath(path);
  check(inside(root,resolved)&&resolved===path,'TERMINOLOGY_READER_PATH','Папка выходит за выбранный словарь или проходит через символическую ссылку.');
  return stat;
}
async function unchangedDirectory(path,root,before){
  const after=await directory(path,root);
  check(sameIdentity(before,after)&&before.mtimeNs===after.mtimeNs&&before.ctimeNs===after.ctimeNs,'TERMINOLOGY_READER_CHANGED','Папка словаря изменилась во время чтения; повторите чтение.');
}
async function readCard(path,relativePath,root,before){
  check(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n,'TERMINOLOGY_READER_FILE','Карточка должна быть обычным файлом без символических или жёстких ссылок: '+relativePath);
  check(before.size<=BigInt(TERMINOLOGY_READER_LIMITS.cardBytes),'TERMINOLOGY_READER_LIMIT','Карточка превышает 128 000 байт: '+relativePath);
  check(await realpath(path)===path&&inside(root,path),'TERMINOLOGY_READER_PATH','Карточка выходит за выбранный словарь.');
  check(typeof constants.O_NOFOLLOW==='number'&&constants.O_NOFOLLOW!==0,'TERMINOLOGY_READER_PLATFORM','Эта платформа не предоставляет O_NOFOLLOW; безопасное чтение не выполнено.');
  let handle;
  try{
    handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
    const opened=await handle.stat({bigint:true});
    check(opened.isFile()&&opened.nlink===1n&&sameFile(before,opened),'TERMINOLOGY_READER_CHANGED','Карточка была заменена перед чтением: '+relativePath);
    check(await realpath(path)===path,'TERMINOLOGY_READER_PATH','Путь карточки изменился перед чтением.');
    // Fixed upper bound: growing files cannot make readFile allocate freely.
    const buffer=Buffer.alloc(TERMINOLOGY_READER_LIMITS.cardBytes+1);let length=0;
    while(length<buffer.length){
      const {bytesRead}=await handle.read(buffer,length,buffer.length-length,null);
      if(!bytesRead)break;
      length+=bytesRead;
    }
    check(length<=TERMINOLOGY_READER_LIMITS.cardBytes,'TERMINOLOGY_READER_LIMIT','Карточка выросла сверх допустимого размера: '+relativePath);
    const after=await handle.stat({bigint:true}),pathAfter=await lstat(path,{bigint:true});
    check(pathAfter.isFile()&&!pathAfter.isSymbolicLink()&&sameFile(opened,after)&&sameFile(opened,pathAfter)&&BigInt(length)===after.size&&await realpath(path)===path,'TERMINOLOGY_READER_CHANGED','Карточка изменилась во время чтения: '+relativePath);
    return {markdown:utf8(buffer.subarray(0,length),relativePath),bytes:length,sha256:sha(buffer.subarray(0,length))};
  }catch(error){
    if(error?.code==='ELOOP')fail('TERMINOLOGY_READER_PATH','Символическая ссылка вместо карточки: '+relativePath);
    throw error;
  }finally{await handle?.close();}
}

/**
 * Explicit absolute dictionary root (the "65" folder, not the whole vault).
 * Ancestors chosen by the caller are resolved once; root and traversed entries
 * must not be symlinks. Only visible .md cards under the two allowed subdirs are
 * read. Returned provenance has relative paths only; no credentials or options.
 */
export async function readTerminologyCorpus(root,{version}={}){
  check(typeof root==='string'&&isAbsolute(root)&&!root.includes('\0'),'TERMINOLOGY_READER_ROOT','Передайте явный абсолютный путь папки словаря.');
  const chosenRoot=resolve(root),rootStat=await lstat(chosenRoot,{bigint:true});
  check(rootStat.isDirectory()&&!rootStat.isSymbolicLink(),'TERMINOLOGY_READER_ROOT','Корень словаря должен быть обычной папкой, не символической ссылкой.');
  const resolvedRoot=await realpath(chosenRoot),rootIdentity=await directory(resolvedRoot,resolvedRoot);
  check(sameIdentity(rootStat,rootIdentity),'TERMINOLOGY_READER_CHANGED','Корень словаря изменился.');
  const files=[],manifest=[],directories=[],readFiles=[];let entries=0,totalBytes=0,foundRoots=0;
  async function walk(path,prefix,depth){
    check(depth<=TERMINOLOGY_READER_LIMITS.depth,'TERMINOLOGY_READER_LIMIT','Вложенность словаря превышает 16 уровней.');
    const before=await directory(path,resolvedRoot);directories.push({path,before});
    const names=[];
    // Iterate with a global cap even for ignored files; do not allocate an
    // unbounded directory listing before enforcing the limit.
    const dir=await opendir(path,{encoding:'buffer'});
    for await(const entry of dir){
      check(++entries<=TERMINOLOGY_READER_LIMITS.directoryEntries,'TERMINOLOGY_READER_LIMIT','В выбранных папках слишком много файлов и папок.');
      const name=entryName(entry.name);
      if(!name.startsWith('.'))names.push(name);
    }
    names.sort();
    for(const name of names){
      const child=join(path,name),rel=prefix+'/'+name,stat=await lstat(child,{bigint:true});
      check(!stat.isSymbolicLink(),'TERMINOLOGY_READER_PATH','Символические ссылки внутри словаря не поддерживаются: '+rel);
      if(stat.isDirectory()){await walk(child,rel,depth+1);continue;}
      if(!/\.md$/i.test(name))continue;
      check(files.length<TERMINOLOGY_READER_LIMITS.cards,'TERMINOLOGY_READER_LIMIT','В словаре больше 6000 карточек.');
      check(stat.isFile()&&stat.nlink===1n,'TERMINOLOGY_READER_FILE','Карточка не является обычным файлом: '+rel);
      check(stat.size<=BigInt(TERMINOLOGY_READER_LIMITS.cardBytes)&&BigInt(totalBytes)+stat.size<=BigInt(TERMINOLOGY_READER_LIMITS.corpusBytes),'TERMINOLOGY_READER_LIMIT','Словарь превышает предел размера; ничего не обрезано.');
      const result=await readCard(child,rel,resolvedRoot,stat);totalBytes+=result.bytes;
      check(totalBytes<=TERMINOLOGY_READER_LIMITS.corpusBytes,'TERMINOLOGY_READER_LIMIT','Словарь превышает 8 000 000 байт.');
      readFiles.push({path:child,stat});files.push({path:rel,markdown:result.markdown});manifest.push({path:rel,bytes:result.bytes,sha256:result.sha256});
    }
    await unchangedDirectory(path,resolvedRoot,before);
  }
  for(const name of TERMINOLOGY_CARD_DIRECTORIES){
    const path=join(resolvedRoot,name);let stat;
    try{stat=await lstat(path,{bigint:true});}catch(error){if(error?.code==='ENOENT')continue;throw error;}
    check(stat.isDirectory()&&!stat.isSymbolicLink(),'TERMINOLOGY_READER_PATH','Выбранный раздел должен быть обычной папкой: '+name);
    foundRoots++;await walk(path,name,1);
  }
  check(foundRoots>0,'TERMINOLOGY_READER_ROOT','Не найдены папки «10 Термины» или «20 Справки». Корень всего vault не подставляется автоматически.');
  // Repeat identities at the end so no partial snapshot is returned after a
  // directory swap. This is a local reader, not an OS sandbox against a hostile
  // process concurrently mutating all filesystem operations.
  for(const file of readFiles){const latest=await lstat(file.path,{bigint:true});check(latest.isFile()&&!latest.isSymbolicLink()&&sameFile(file.stat,latest)&&await realpath(file.path)===file.path,'TERMINOLOGY_READER_CHANGED','Карточка изменилась до завершения снимка.');}
  for(const item of directories)await unchangedDirectory(item.path,resolvedRoot,item.before);
  await unchangedDirectory(resolvedRoot,resolvedRoot,rootIdentity);
  const sorted=manifest.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  const snapshotVersion=version===undefined?'sha256:'+sha(JSON.stringify(sorted)):version;
  const corpus=buildTerminologyCorpus({version:snapshotVersion,files:files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)});
  return validateTerminologyCorpus(corpus);
}
