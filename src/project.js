import {validateWorkspace,validateJobLegalSource} from '../core/workspace-validation.js';
import {withoutCredentials} from './storage.js';

export const PROJECT_PROTOCOL='contract-workbench-project/1';
export const MAX_PROJECT_BYTES=64*1024*1024;
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const byteSize=text=>new TextEncoder().encode(text).byteLength;
function serialized(value){let text;try{text=JSON.stringify(value);}catch{throw Error('Проект не удалось представить как JSON.');}if(typeof text!=='string'||byteSize(text)>MAX_PROJECT_BYTES)throw Error('Проект превышает 64 МБ. Скачайте отдельные результаты и удалите ненужные обработки.');return text;}
function checkedWorkspace(input){
  if(!object(input)||!Array.isArray(input.documents)||!Array.isArray(input.jobs)||!Array.isArray(input.packets))throw Error('В проекте нужны массивы документов, обработок и пакетов.');
  // Reject forged provenance before general credential stripping can hide extra keys.
  input.jobs.forEach(validateJobLegalSource);
  // Clone first: neither validation nor recovery may alter the current application state.
  const clean=withoutCredentials(JSON.parse(serialized({documents:input.documents,jobs:input.jobs,packets:input.packets})));
  validateWorkspace({schemaVersion:2,revision:0,...clean});
  return {version:1,...clean};
}
function recoverJobs(jobs,originalStatuses){let interrupted=0;for(const job of jobs){if(!['queued','running','interrupted','stopping'].includes(job.status))continue;const previousStatus=originalStatuses?.get(job.id)||job.status;job.status='failed';job.recovery={previousStatus,detectedAt:new Date().toISOString(),reason:'project_import',automaticModelResume:false};job.error='В проекте сохранена незавершённая обработка. Готовые пункты перенесены; модель автоматически не запускается.';job.progress={...job.progress,message:'Импортирована незавершённая обработка'};interrupted++;}return interrupted;}
export function summarizeProject(workspace,{sourceFormat='portable',interruptedJobs=0}={}){
  return {sourceFormat,documents:workspace.documents.length,jobs:workspace.jobs.length,packets:workspace.packets.length,documentNames:workspace.documents.map(doc=>doc.name),resultRows:workspace.jobs.reduce((total,job)=>total+job.results.length,0),translations:workspace.jobs.reduce((total,job)=>total+job.results.reduce((sum,row)=>sum+(row.translations?.length||0),0),0),translationReviewOverrides:workspace.jobs.reduce((total,job)=>total+(job.translationReview?.overrides.length||0),0),packetVersions:workspace.packets.reduce((total,packet)=>total+packet.version,0),interruptedJobs};
}
export function createProject(workspace){
  const clean=checkedWorkspace({...workspace,packets:workspace.packets||[]});
  const project={protocol:PROJECT_PROTOCOL,version:1,exportedAt:new Date().toISOString(),documents:clean.documents,jobs:clean.jobs,packets:clean.packets};
  serialized(project);return project;
}
export function parseProject(text){
  if(typeof text!=='string')throw Error('Ожидался текст JSON-проекта.');
  if(byteSize(text)>MAX_PROJECT_BYTES)throw Error('Файл проекта превышает 64 МБ.');
  let data;try{data=JSON.parse(text);}catch{throw Error('Файл не является корректным JSON-проектом.');}
  if(!object(data))throw Error('Неизвестный формат проекта.');
  let sourceFormat;
  if(data.protocol===PROJECT_PROTOCOL){if(data.version!==1)throw Error('Версия переносимого проекта не поддерживается.');sourceFormat='portable';}
  else if(data.protocol===undefined&&data.schemaVersion===2&&Number.isInteger(data.revision)&&data.revision>=0)sourceFormat='local-workspace-v2';
  else throw Error('Неизвестный формат. Откройте переносимый проект приложения или workspace.json локальной версии (schemaVersion 2).');
  if(Array.isArray(data.jobs))data.jobs.forEach(validateJobLegalSource);
  const candidate=withoutCredentials(JSON.parse(serialized({documents:data.documents,jobs:data.jobs,packets:data.packets})));
  // A browser may have persisted the interruption label; normalize it before the
  // original validator, which otherwise admits the original queued/running states.
  const originalStatuses=new Map();
  if(Array.isArray(candidate.jobs))for(const job of candidate.jobs)if(object(job)){originalStatuses.set(job.id,job.status);if(['interrupted','stopping'].includes(job.status))job.status='running';}
  const workspace=checkedWorkspace(candidate),interruptedJobs=recoverJobs(workspace.jobs,originalStatuses);
  return {workspace,summary:summarizeProject(workspace,{sourceFormat,interruptedJobs})};
}
export function exportProject(workspace){
  const project=createProject(workspace),text=JSON.stringify(project,null,2)+'\n';
  if(byteSize(text)>MAX_PROJECT_BYTES)throw Error('JSON с форматированием превышает 64 МБ. Уменьшите проект.');
  return {blob:new Blob([text],{type:'application/json;charset=utf-8'}),filename:`contract-workbench-project-${new Date().toISOString().slice(0,10)}.json`,summary:summarizeProject(project)};
}

/** Call commit only after the existing store authorizes and completes the write.
 * The caller serializes this after any pending writes and explicitly confirms replacement.
 */
export async function commitProjectReplacement(workspace,{save,commit}){
  if(typeof save!=='function'||typeof commit!=='function')throw Error('Не настроено сохранение проекта.');
  const checked=checkedWorkspace(workspace);
  await save(checked);
  commit(checked);
  return checked;
}
