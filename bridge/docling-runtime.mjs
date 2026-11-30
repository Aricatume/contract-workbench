import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';

export const DOCLING_VERSIONS=Object.freeze({serve:'1.40.0',docling:'2.154.0',core:'2.108.0'});
export const defaultDoclingProfile=()=>process.platform==='darwin'
  ?join(homedir(),'Library/Application Support/Contract Workbench/docling')
  :join(homedir(),'.local/share/contract-workbench/docling');
export const venvPython=venv=>join(venv,process.platform==='win32'?'Scripts/python.exe':'bin/python');
export async function inspectDoclingPython(python){
  const result=await promisify(execFile)(python,['-c','import json,sys,importlib.metadata as m; print(json.dumps({"python":list(sys.version_info[:3]),"versions":{"serve":m.version("docling-serve"),"docling":m.version("docling"),"core":m.version("docling-core")}}))'],{timeout:15000,maxBuffer:65536});
  const value=JSON.parse(result.stdout);
  if(value.python[0]!==3||value.python[1]!==12||Object.keys(DOCLING_VERSIONS).some(key=>value.versions[key]!==DOCLING_VERSIONS[key]))throw Error('Нужны Python 3.12 и закреплённые версии Docling. Запустите docling:install в отдельном окружении.');
  return value;
}
export async function installedDoclingPython(profile){
  try{
    const value=JSON.parse(await readFile(join(profile,'installation.json'),'utf8'));
    if(value.protocol!=='contract-docling-install/1'||typeof value.python!=='string'||!value.python)throw Error('Некорректный installation.json Docling.');
    return resolve(value.python);
  }catch(error){if(error.code==='ENOENT')return venvPython(join(profile,'venv'));throw error;}
}
