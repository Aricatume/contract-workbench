#!/usr/bin/env node
import {randomBytes} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {realpath} from 'node:fs/promises';
import {createLegalBridge,allowedOrigin} from './http.mjs';
import {createDoclingImports} from './docling-imports.mjs';

const flags=process.argv.slice(2),options={port:'4381'};
if(flags.includes('--help')){
  console.log('node bridge/start.mjs --origin https://your-name.github.io [--vault "/path/to/Obsidian vault"] [--docling-profile "/private/Docling profile"] [--terminology "/path/to/65 Термины и переводы"] [--port 4381]\nУкажите vault, Docling profile и/или папку terminology. Помощник слушает только 127.0.0.1. Docling запускается отдельно; его закрытый ключ браузеру не передаётся. Ctrl+C завершает эту копию после ожидания уже принятого импорта.');
  process.exit(0);
}
let imports;
try{
  const seen=new Set();for(let i=0;i<flags.length;i+=2){const key=flags[i].slice(2);if(!flags[i].startsWith('--')||!['vault','origin','port','docling-profile','terminology'].includes(key)||seen.has(key)||!flags[i+1])throw new Error('Неизвестный, повторный или неполный параметр. Используйте --help.');seen.add(key);options[key]=flags[i+1];}
  if(!options.origin||!options.vault&&!options['docling-profile']&&!options.terminology)throw new Error('Явно укажите --origin и хотя бы --vault, --docling-profile или --terminology.');
  const origin=allowedOrigin(options.origin),vaultPath=options.vault?await realpath(options.vault):undefined,port=Number(options.port);
  if(!/^\d+$/.test(options.port)||!Number.isInteger(port)||port<1024||port>65535)throw new Error('Порт должен быть целым числом от 1024 до 65535.');
  if(options['docling-profile'])imports=createDoclingImports({profileDirectory:await realpath(options['docling-profile'])});
  const terminologyPath=options.terminology;
  if(terminologyPath&&(!isAbsolute(terminologyPath)||terminologyPath.includes('\0')))throw new Error('Для --terminology нужен абсолютный путь к папке словаря.');
  const token=randomBytes(32).toString('hex'),server=createLegalBridge({origin,token,vaultPath,imports,terminologyPath});
  server.on('error',async error=>{console.error(error.code==='EADDRINUSE'?'Этот локальный порт уже занят. Используйте текущую копию сервиса или явно выберите другой --port.':'Локальный помощник не удалось запустить.');await imports?.close();process.exitCode=1;});
  server.listen(port,'127.0.0.1',()=>{
    console.log(`Локальный помощник: http://127.0.0.1:${port}\nРазрешённая страница: ${origin}\nПравовая база: ${vaultPath?'подключена':'не подключена'}; Docling: ${imports?'настроен':'не включён'}; Словарь: ${terminologyPath?'настроен':'не подключён'}\nКод подключения (только для текущего запуска):\n${token}\nВставьте этот код в настройках соответствующего локального источника.\n${imports?'Файлы передаются только по явному действию импорта. Отмена не останавливает Docling: помощник ожидает завершения и сохраняет незавершённую квитанцию.':'Договоры этому сервису не передаются.'}\nCtrl+C — завершить.`);
  });
  let stopping=false;const stop=()=>{if(stopping)return;stopping=true;void server.stopCompanion().catch(()=>{console.error('Не удалось подтвердить завершение импорта; сохранённая квитанция блокирует повторную отправку.');process.exitCode=1;});};process.once('SIGINT',stop);process.once('SIGTERM',stop);
}catch(error){await imports?.close();console.error(error.message);process.exitCode=1;}
