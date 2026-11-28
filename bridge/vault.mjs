import { readFile, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import { atomSchema, coverageSchema, ruleSchema, corpusSchema } from './corpus.mjs';

export const defaultVaultPath = fileURLToPath(new URL('../public/legal-vault/', import.meta.url));
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
export const fingerprint = value => createHash('sha256').update(canonicalJson(value)).digest('hex');
async function localFile(root, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) throw new Error('Invalid vault relative path');
  const resolved = await realpath(path.join(root,relative));
  if (!resolved.startsWith(`${root}${path.sep}`)) throw new Error('Vault path escapes root');
  return resolved;
}
async function readLimited(root, relative, max = 250000) {
  const raw = await readFile(await localFile(root,relative),'utf8');
  if (Buffer.byteLength(raw)>max) throw new Error('Vault metadata exceeds size limit');
  return raw;
}
export function parseCard(raw) {
  const match = raw.replace(/\r\n/g,'\n').match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw new Error('Card needs YAML frontmatter');
  const document = parseDocument(match[1],{uniqueKeys:true});
  if (document.errors.length) throw new Error('Invalid card YAML');
  const metadata = document.toJS({maxAliasCount:0});
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw new Error('Invalid card metadata');
  const {kind,...payload} = metadata;
  if (kind==='norm') {
    const sections = [...match[2].matchAll(/<!-- norm:start -->\n([\s\S]*?)\n<!-- norm:end -->/g)];
    if (sections.length!==1 || 'text' in payload) throw new Error('Norm must have one canonical text section');
    return {kind,payload:atomSchema.parse({...payload,text:sections[0][1]})};
  }
  if (kind==='coverage') return {kind,payload:coverageSchema.parse(payload)};
  if (kind==='rule') return {kind,payload:ruleSchema.parse(payload)};
  throw new Error('Unknown executable vault card kind');
}
export async function inspectVault(vaultPath = defaultVaultPath) {
  const root=await realpath(vaultPath);
  const index=JSON.parse(await readLimited(root,'_meta/vault.json'));
  if (index.protocol!=='contract-legal-vault/1' || typeof index.corpusVersion!=='string' || !Array.isArray(index.cards) || index.cards.length>600) throw new Error('Invalid vault index');
  if (new Set(index.cards).size!==index.cards.length) throw new Error('Duplicate vault card path');
  const cards=[];
  for(const file of index.cards) {
    if (!file.endsWith('.md')) throw new Error('Vault cards must be Markdown');
    const card=parseCard(await readLimited(root,file));
    cards.push({file,...card,sha256:fingerprint(card)});
  }
  const sources=JSON.parse(await readLimited(root,'_meta/sources.json'));
  if (!Array.isArray(sources) || sources.length>100) throw new Error('Invalid vault source manifest');
  for(const source of sources) {
    if(!source.file?.endsWith('.pdf') || !/^[a-f0-9]{64}$/.test(source.sha256)) throw new Error('Invalid vault source entry');
    const bytes=await readFile(await localFile(root,source.file));
    if(bytes.length>30000000 || createHash('sha256').update(bytes).digest('hex')!==source.sha256) throw new Error('Official source checksum mismatch');
  }
  for(const card of cards.filter(c=>c.kind==='norm')) {
    if(!sources.some(s=>s.url===card.payload.source.url && s.sha256===card.payload.source.sha256)) throw new Error('Atom source absent from verified vault sources');
  }
  return {root,index,cards,sources,indexSha256:fingerprint(index),sourcesSha256:fingerprint(sources)};
}
export async function readVault(vaultPath = defaultVaultPath) {
  const inspected=await inspectVault(vaultPath);
  const reviews=JSON.parse(await readLimited(inspected.root,'_meta/reviews.json'));
  if(reviews.protocol!=='contract-legal-reviews/1' || reviews.indexSha256!==inspected.indexSha256 || reviews.sourcesSha256!==inspected.sourcesSha256) throw new Error('Vault index or source manifest needs review');
  const cards=inspected.cards.map(card=>{
    const attestation=reviews.cards?.[card.file];
    const accepted=attestation?.sha256===card.sha256 && attestation.reviewedBy===card.payload.review.reviewedBy && attestation.reviewedAt===card.payload.review.reviewedAt && typeof attestation.evidence==='string' && attestation.evidence.trim().length>0;
    return {...card,payload:accepted ? card.payload : {...card.payload,review:{...card.payload.review,status:'unreviewed'}}};
  });
  return corpusSchema.parse({protocol:'contract-legal/1',corpusVersion:inspected.index.corpusVersion,atoms:cards.filter(c=>c.kind==='norm').map(c=>c.payload),coverage:cards.filter(c=>c.kind==='coverage').map(c=>c.payload),rules:cards.filter(c=>c.kind==='rule').map(c=>c.payload)});
}
