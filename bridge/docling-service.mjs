#!/usr/bin/env node
// Local external converter. Node clients read its private key; browsers never need it.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {chmod,mkdir,readFile,writeFile,realpath} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createServer} from 'node:net';
import {defaultDoclingProfile,installedDoclingPython,inspectDoclingPython} from './docling-runtime.mjs';

const flags=process.argv.slice(2),config={port:'5001',profile:defaultDoclingProfile()};
if(flags.includes('--help')){console.log('node bridge/docling-service.mjs [--python /path/to/venv/bin/python] [--port 5001] [--profile /private/path]\nStarts pinned Docling Serve on 127.0.0.1. Ctrl+C stops this process.');process.exit(0);}
const seen=new Set();for(let i=0;i<flags.length;i+=2){const key=flags[i]?.slice(2);if(!flags[i]?.startsWith('--')||!['python','port','profile'].includes(key)||seen.has(key)||!flags[i+1])throw Error('Unknown, repeated or incomplete option. Use --help.');seen.add(key);config[key]=flags[i+1];}
if(!/^\d+$/.test(config.port)||Number(config.port)<1024||Number(config.port)>65535)throw Error('Invalid local port.');
// Fail before changing the connection profile when another service owns this port.
try{await new Promise((resolve,reject)=>{const probe=createServer();probe.once('error',reject);probe.listen(Number(config.port),'127.0.0.1',()=>probe.close(resolve));});}
catch(error){console.error(error.code==='EADDRINUSE'?'Порт 127.0.0.1:'+config.port+' уже занят. Если Docling запущен, используйте его: второй запуск не нужен. Для отдельного экземпляра выберите другой --port и --profile.':'Не удалось открыть локальный порт Docling.');process.exit(1);}
// Keep the venv executable path: resolving its symlink would bypass the environment.
config.python=resolve(config.python||await installedDoclingPython(resolve(config.profile)));await realpath(config.python);
const {versions}=await inspectDoclingPython(config.python);
config.profile=resolve(config.profile);await mkdir(config.profile,{recursive:true,mode:0o700});await chmod(config.profile,0o700);
const keyPath=join(config.profile,'api-key');let apiKey;
try{apiKey=(await readFile(keyPath,'utf8')).trim();if(!/^[a-f0-9]{64}$/.test(apiKey))throw Error('Invalid private Docling key.');}
catch(error){if(error.code!=='ENOENT')throw error;apiKey=randomBytes(32).toString('hex');await writeFile(keyPath,apiKey+'\n',{flag:'wx',mode:0o600});}
await chmod(keyPath,0o600);await mkdir(join(config.profile,'scratch'),{recursive:true,mode:0o700});
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('DOCLING_')&&!key.startsWith('UVICORN_')));
Object.assign(env,{
 PYTHONUNBUFFERED:'1',HF_HUB_DISABLE_TELEMETRY:'1',HF_HOME:join(config.profile,'cache/huggingface'),
 UVICORN_HOST:'127.0.0.1',UVICORN_PORT:config.port,UVICORN_WORKERS:'1',
 DOCLING_SERVE_API_KEY:apiKey,DOCLING_SERVE_CORS_ORIGINS:'[]',DOCLING_SERVE_CORS_METHODS:'["GET","POST"]',DOCLING_SERVE_CORS_HEADERS:'["Content-Type","X-Api-Key"]',
 DOCLING_SERVE_ENABLE_UI:'false',DOCLING_SERVE_LOAD_MODELS_AT_BOOT:'false',DOCLING_SERVE_ENABLE_REMOTE_SERVICES:'false',DOCLING_SERVE_ALLOW_EXTERNAL_PLUGINS:'false',DOCLING_SERVE_ENABLE_CALLBACKS:'false',
 DOCLING_SERVE_MAX_DOCUMENT_TIMEOUT:'600',DOCLING_SERVE_MAX_NUM_PAGES:'150',DOCLING_SERVE_MAX_FILE_SIZE:String(12*1024*1024),DOCLING_SERVE_MAX_SOURCES_PER_REQUEST:'1',
 DOCLING_SERVE_ALLOWED_IMAGE_EXPORT_MODES:'["placeholder"]',DOCLING_SERVE_ALLOWED_PIPELINES:'["standard"]',DOCLING_SERVE_DEFAULT_PIPELINE:'standard',DOCLING_SERVE_ENG_LOC_NUM_WORKERS:'1',DOCLING_SERVE_OPTIONS_CACHE_SIZE:'1',DOCLING_SERVE_IDLE_UNLOAD_SECONDS:'60',
 DOCLING_SERVE_SCRATCH_PATH:join(config.profile,'scratch'),DOCLING_SERVE_LOG_HEADER_PREFIX:'X-Contract-Internal-',DOCLING_SERVE_OTEL_ENABLE_METRICS:'false',DOCLING_SERVE_OTEL_ENABLE_TRACES:'false',DOCLING_SERVE_OTEL_ENABLE_PROMETHEUS:'false',
});
const endpoint='http://127.0.0.1:'+config.port;
await writeFile(join(config.profile,'connection.json'),JSON.stringify({protocol:'contract-docling-service/1',endpoint,keyFile:keyPath,python:config.python,versions,originPolicy:'Node-only; browser CORS disabled'},null,2)+'\n',{mode:0o600});
const child=spawn(config.python,['-m','docling_serve','run','--host','127.0.0.1','--port',config.port,'--workers','1'],{cwd:config.profile,env,stdio:'inherit'});
console.log(JSON.stringify({event:'starting',endpoint,profile:config.profile,pid:child.pid,note:'No browser origin allowed. The private API key is not printed.'}));
let stopping=false;for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>{if(stopping)return;stopping=true;child.kill(sig);});
child.once('error',error=>{console.error('Docling process failed: '+error.message);process.exitCode=1;});
child.once('exit',(code,signal)=>{console.log(JSON.stringify({event:'stopped',code,signal}));process.exitCode=code||0;});
