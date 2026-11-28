import { corpusSchema, evaluateCorpus, today } from './legal-runtime/corpus.js';
import { sha256 } from './legal-runtime/integrity.js';
import { SNAPSHOT_SHA256, SNAPSHOT_AS_OF, REVIEW_DUE } from './legal-runtime/snapshot-meta.js';
import {fetchLocalLegalContext,validateLocalLegalSettings,DEFAULT_LEGAL_BRIDGE} from './local-legal.js';
export { evaluateLegalRules, renderLegalReport } from '../core/legal-rules.js';

const MAX_FILE_BYTES = 30_000_000;
let verifiedSnapshot;
// Pairing credentials intentionally live outside app state, jobs and project exports.
let selectedSource={mode:'published',baseUrl:DEFAULT_LEGAL_BRIDGE},pairingToken='',sourceGeneration=0;
const pendingLocalRequests=new Set();
export function getLegalSource(){return {...selectedSource,configured:Boolean(pairingToken),generation:sourceGeneration};}
export function selectLegalSource(mode){
  if(!['published','local'].includes(mode))throw Error('Неизвестный источник норм.');
  sourceGeneration++;for(const controller of pendingLocalRequests)controller.abort();pendingLocalRequests.clear();
  pairingToken='';selectedSource={mode,baseUrl:DEFAULT_LEGAL_BRIDGE};return getLegalSource();
}
export function configureLocalLegalSource(settings){
  const config=validateLocalLegalSettings(settings);selectLegalSource('local');
  selectedSource={mode:'local',baseUrl:config.baseUrl};pairingToken=config.token;return getLegalSource();
}
function publicUrl(relative) {
  const base = import.meta.env?.BASE_URL || './';
  return new URL(relative, new URL(base, document.baseURI));
}
async function bytes(relative, maximum) {
  const response = await fetch(publicUrl(relative), { cache: 'no-cache', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error('Не удалось получить правовой снимок или его источник.');
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > maximum) throw new Error('Источник превышает допустимый размер.');
  const value = await response.arrayBuffer();
  if (value.byteLength > maximum) throw new Error('Источник превышает допустимый размер.');
  return value;
}
async function verifySnapshot() {
  const data = await bytes('legal-snapshot.json', 2_000_000);
  if (await sha256(data) !== SNAPSHOT_SHA256) throw new Error('Хеш опубликованного правового снимка не совпал.');
  const snapshot = JSON.parse(new TextDecoder().decode(data));
  if (snapshot.protocol !== 'legal-browser-snapshot/1' || snapshot.snapshotAsOf !== SNAPSHOT_AS_OF || snapshot.reviewDue !== REVIEW_DUE || snapshot.files.length !== 28 || snapshot.cards.length !== 12 || snapshot.sources.length !== 12) throw new Error('Неизвестный состав правового снимка.');
  // The pinned snapshot is built from reviewed MD fingerprints. Check actual included
  // Markdown, metadata, journal and all official PDF bytes before admitting it.
  for (let offset = 0; offset < snapshot.files.length; offset += 4) {
    await Promise.all(snapshot.files.slice(offset, offset + 4).map(async file => {
      if (typeof file.file !== 'string' || file.file.startsWith('/') || file.file.includes('\\') || file.file.split('/').some(part => !part || part === '.' || part === '..') || file.bytes > MAX_FILE_BYTES) throw new Error('Некорректный путь правового источника.');
      const raw = await bytes('legal-vault/' + file.file.split('/').map(encodeURIComponent).join('/'), file.bytes);
      if (raw.byteLength !== file.bytes || await sha256(raw) !== file.sha256) throw new Error('Markdown, метаданные или PDF изменены после проверки.');
    }));
  }
  const corpus = corpusSchema.parse(snapshot.corpus);
  if (corpus.atoms.length !== 5 || corpus.rules.length !== 5 || corpus.coverage.length !== 2) throw new Error('Опубликованное правовое покрытие отличается от разрешённого.');
  return { ...snapshot, corpus };
}
export function legalSnapshotInfo() {
  return { snapshotAsOf: SNAPSHOT_AS_OF, reviewDue: REVIEW_DUE, normCount: 5, ruleCount: 5, scope: 'РФ · импорт товаров: отдельные требования 181-И и кандидаты 11100/11200. ТН ВЭД не покрыт.' };
}
async function loadPublishedLegalContext(task, jurisdiction = 'RU', asOf = today()) {
  const unavailable = message => ({ protocol: 'contract-legal/1', corpusVersion: null, jurisdiction, task, asOf, ready: false, atomCount: 0, atoms: [], rules: [], coverage: [], warnings: [message] });
  if (jurisdiction !== 'RU' || !['compliance', 'codes'].includes(task)) return unavailable('Для этой юрисдикции или задачи нет опубликованного правового покрытия.');
  // A historical asOf cannot bypass expiration of the published review today.
  if (today() > REVIEW_DUE || today() < SNAPSHOT_AS_OF) return unavailable('Срок проверки опубликованного правового снимка истёк либо дата устройства предшествует снимку. Нужен новый проверенный выпуск; модель не заменяет правовую базу.');
  try {
    verifiedSnapshot ||= verifySnapshot().catch(error => { verifiedSnapshot = undefined; throw error; });
    const snapshot = await verifiedSnapshot;
    if (today() > REVIEW_DUE) return unavailable('Срок проверки правового снимка истёк.');
    const context = evaluateCorpus(snapshot.corpus, { task, jurisdiction, asOf });
    return { ...context, publication: { snapshotSha256: SNAPSHOT_SHA256, snapshotAsOf: SNAPSHOT_AS_OF, reviewDue: REVIEW_DUE, verifiedFiles: snapshot.files.length } };
  } catch (error) {
    return unavailable('Правовой снимок недоступен или не прошёл проверку целостности: ' + (error instanceof Error ? error.message : 'неизвестная ошибка'));
  }
}
export async function loadLegalContext(task,jurisdiction='RU',asOf=today(),{signal}={}){
  const generation=sourceGeneration,source={...selectedSource};
  let context;
  if(source.mode==='local'){
    if(!pairingToken)throw Error('Подключите локальную базу кнопкой «Подключить MCP». Опубликованный снимок не подставлялся.');
    const controller=new AbortController();pendingLocalRequests.add(controller);
    try{context=await fetchLocalLegalContext({baseUrl:source.baseUrl,token:pairingToken},{task,jurisdiction,asOf},{signal:signal?AbortSignal.any([signal,controller.signal]):controller.signal});}
    finally{pendingLocalRequests.delete(controller);}
  }else{
    context=await loadPublishedLegalContext(task,jurisdiction,asOf);
    context={...context,legalSource:{mode:'published',...(context.corpusVersion?{verifiedAt:new Date().toISOString(),corpusVersion:context.corpusVersion}:{})}};
  }
  if(generation!==sourceGeneration||signal?.aborted)throw new DOMException('Источник норм изменён; ответ не применён.','AbortError');
  return context;
}
