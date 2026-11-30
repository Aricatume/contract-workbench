#!/usr/bin/env node
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,access,chmod,writeFile,rename} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {defaultDoclingProfile,venvPython,inspectDoclingPython} from '../bridge/docling-runtime.mjs';

const flags=process.argv.slice(2),options={python:'python3.12',profile:defaultDoclingProfile()};
if(flags.includes('--help')){
  console.log('npm run docling:install -- [--python /path/to/python3.12] [--profile /private/path] [--venv /new/or/existing/venv]\nУстанавливает отдельное Python-окружение. Совместимое существующее окружение проверяет без переустановки. Системный Python не меняется.');
  process.exit(0);
}
const run=(command,args)=>new Promise((resolve,reject)=>{
  const child=spawn(command,args,{stdio:'inherit'});
  child.once('error',reject);child.once('exit',(code,signal)=>code===0?resolve():reject(Error('Установка остановлена: '+(signal||'код '+code))));
});
try{
  const seen=new Set();for(let i=0;i<flags.length;i+=2){const key=flags[i]?.slice(2);if(!flags[i]?.startsWith('--')||!['python','profile','venv'].includes(key)||seen.has(key)||!flags[i+1])throw Error('Неизвестный, повторный или неполный параметр. Используйте --help.');seen.add(key);options[key]=flags[i+1];}
  options.profile=resolve(options.profile);const venv=resolve(options.venv||join(options.profile,'venv')),python=venvPython(venv);
  let exists=false;try{await access(venv);exists=true;}catch(error){if(error.code!=='ENOENT')throw error;}
  if(!exists){
    const probe=await promisify(execFile)(options.python,['-c','import json,sys;print(json.dumps(list(sys.version_info[:2])))'],{timeout:10000,maxBuffer:4096});
    if(JSON.stringify(JSON.parse(probe.stdout))!=='[3,12]')throw Error('Укажите Python 3.12 через --python. Другие версии этим профилем не проверены.');
    await mkdir(options.profile,{recursive:true,mode:0o700});await chmod(options.profile,0o700);
    await run(options.python,['-m','venv',venv]);
    await run(python,['-m','pip','install','--disable-pip-version-check','--requirement',fileURLToPath(new URL('../bridge/requirements-docling.txt',import.meta.url))]);
  }
  let inspected;try{inspected=await inspectDoclingPython(python);}catch{throw Error('Окружение не соответствует профилю. Оно не изменено: выберите новую папку --venv. Если предыдущая установка прервалась, удалите только её незавершённое окружение или выберите другую папку.');}
  await run(python,['-m','pip','check']);
  const freeze=await promisify(execFile)(python,['-m','pip','freeze'],{timeout:30000,maxBuffer:1024*1024});
  await mkdir(options.profile,{recursive:true,mode:0o700});await chmod(options.profile,0o700);
  await writeFile(join(options.profile,'environment.lock.txt'),freeze.stdout,{mode:0o600});
  const manifest=join(options.profile,'installation.json'),temp=manifest+'.'+process.pid+'.tmp';
  await writeFile(temp,JSON.stringify({protocol:'contract-docling-install/1',python,venv,versions:inspected.versions,pythonVersion:inspected.python,checkedAt:new Date().toISOString()},null,2)+'\n',{mode:0o600});await rename(temp,manifest);
  console.log('Docling установлен и проверен в отдельном окружении.\nПрофиль: '+options.profile+'\nЗапуск: npm run docling:serve');
}catch(error){console.error(error.message);process.exitCode=1;}
