#!/usr/bin/env node
import {randomBytes} from 'node:crypto';
import {realpath} from 'node:fs/promises';
import {createLegalBridge,allowedOrigin} from './http.mjs';

const flags=process.argv.slice(2),options={port:'4381'};
if(flags.includes('--help')){
  console.log('node bridge/start.mjs --vault "/path/to/Obsidian vault" --origin https://your-name.github.io [--port 4381]\nСервис читает только допущенные правовые карточки и слушает 127.0.0.1. Ctrl+C завершает эту копию.');
  process.exit(0);
}
try {
  const seen=new Set();
  for(let i=0;i<flags.length;i+=2){const key=flags[i].slice(2);if(!flags[i].startsWith('--')||!['vault','origin','port'].includes(key)||seen.has(key)||!flags[i+1])throw new Error('Неизвестный, повторный или неполный параметр. Используйте --help.');seen.add(key);options[key]=flags[i+1];}
  if(!options.vault||!options.origin)throw new Error('Явно укажите --vault и --origin.');
  const origin=allowedOrigin(options.origin),vaultPath=await realpath(options.vault),port=Number(options.port);
  if(!/^\d+$/.test(options.port)||!Number.isInteger(port)||port<1024||port>65535)throw new Error('Порт должен быть целым числом от 1024 до 65535.');
  const token=randomBytes(32).toString('hex'),server=createLegalBridge({origin,token,vaultPath});
  server.on('error',error=>{console.error(error.code==='EADDRINUSE'?'Этот локальный порт уже занят. Используйте текущую копию сервиса или явно выберите другой --port.':'Локальный правовой сервис не удалось запустить.');process.exitCode=1;});
  server.listen(port,'127.0.0.1',()=>{
    console.log(`Локальная правовая база: http://127.0.0.1:${port}\nРазрешённая страница: ${origin}\nКод подключения (только для текущего запуска):\n${token}\nВ настройках источника норм выберите локальную базу и вставьте этот код.\nДоговоры этому сервису не передаются. Ctrl+C — завершить.`);
  });
  let stopping=false;
  const stop=()=>{if(stopping)return;stopping=true;server.close();server.closeAllConnections();};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
} catch(error){console.error(error.message);process.exitCode=1;}
