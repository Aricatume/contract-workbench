import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { parseCard } from '../src/legal-runtime/card.js';
import { corpusSchema, evaluateCorpus } from '../src/legal-runtime/corpus.js';
import { canonicalJson } from '../src/legal-runtime/integrity.js';
import { APPROVED_INDEX_SHA, APPROVED_SOURCES_SHA, APPROVED_CARDS, SOURCE_IDS } from '../src/legal-runtime/allowlist.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const journal = '40 Источники/Проверка редакций.md';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fingerprint = value => sha(canonicalJson(value));
const encode = value => JSON.stringify(value, null, 2) + '\n';
function requireValue(condition, reason) { if (!condition) throw new Error(reason); }
function privateText(text) { return /\/Users\/|\/private\/var\/|[A-Za-z]:\\Users\\|-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/.test(text); }
async function inventory(directory, prefix = '') {
  const files = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    requireValue(!entry.isSymbolicLink(), 'Public vault must not contain symlinks');
    const relative = prefix + entry.name;
    if (entry.isDirectory()) files.push(...await inventory(path.join(directory, entry.name), relative + '/'));
    else { requireValue(entry.isFile(), 'Unexpected public vault entry'); files.push(relative); }
  }
  return files.sort();
}

export async function buildLegalSnapshot({ projectRoot = root } = {}) {
  const publicRoot = path.join(projectRoot, 'public'), vault = path.join(publicRoot, 'legal-vault');
  const read = async file => { const bytes = await fs.readFile(path.join(vault, file)); if (!file.endsWith('.pdf')) requireValue(!privateText(bytes.toString('utf8')), `Personal path or credential pattern in ${file}`); return bytes; };
  const index = JSON.parse(await read('_meta/vault.json')), sources = JSON.parse(await read('_meta/sources.json')), reviews = JSON.parse(await read('_meta/reviews.json'));
  requireValue(fingerprint(index) === APPROVED_INDEX_SHA && fingerprint(sources) === APPROVED_SOURCES_SHA, 'Index/source manifest differs from the reviewed release allowlist');
  requireValue(reviews.protocol === 'contract-legal-reviews/1' && reviews.indexSha256 === APPROVED_INDEX_SHA && reviews.sourcesSha256 === APPROVED_SOURCES_SHA, 'Review manifest identity mismatch');
  requireValue(JSON.stringify([...index.cards].sort()) === JSON.stringify(Object.keys(APPROVED_CARDS).sort()), 'Exactly twelve approved Markdown cards are required');
  requireValue(JSON.stringify(sources.map(s => s.id).sort()) === JSON.stringify([...SOURCE_IDS].sort()), 'Exactly twelve official source PDFs are required');
  requireValue(JSON.stringify(Object.keys(reviews.cards).sort()) === JSON.stringify([...index.cards].sort()), 'Unexpected or missing review entry');
  const expected = ['_meta/vault.json', '_meta/sources.json', '_meta/reviews.json', journal, ...index.cards, ...sources.map(s => s.file)].sort();
  requireValue(new Set(expected).size === 28 && JSON.stringify(await inventory(vault)) === JSON.stringify(expected), 'Public vault inventory differs from the explicit 28-file release allowlist');
  const files = [];
  for (const file of expected) {
    const bytes = await read(file); requireValue(bytes.length <= 30_000_000, 'Public source exceeds size limit');
    files.push({ file, sha256: sha(bytes), bytes: bytes.length });
  }
  for (const source of sources) {
    const actual = files.find(f => f.file === source.file);
    requireValue(actual?.sha256 === source.sha256 && actual.bytes === source.bytes && new URL(source.url).protocol === 'https:', 'Official PDF hash/size/source URL mismatch');
  }
  const cards = [];
  for (const file of index.cards) {
    const card = parseCard((await read(file)).toString('utf8')), attestation = reviews.cards[file], digest = fingerprint(card);
    requireValue(digest === APPROVED_CARDS[file] && attestation.sha256 === digest, `Card content needs a new review: ${file}`);
    requireValue(attestation.reviewedBy === card.payload.review.reviewedBy && attestation.reviewedAt === card.payload.review.reviewedAt && attestation.evidence === journal && card.payload.review.status === 'reviewed', 'Card review provenance mismatch');
    if (card.kind === 'norm') requireValue(sources.some(s => s.url === card.payload.source.url && s.sha256 === card.payload.source.sha256), 'Atom source is outside the verified manifest');
    cards.push({ file, ...card, payloadSha256: digest });
  }
  const corpus = corpusSchema.parse({ protocol: 'contract-legal/1', corpusVersion: index.corpusVersion, atoms: cards.filter(c => c.kind === 'norm').map(c => c.payload), rules: cards.filter(c => c.kind === 'rule').map(c => c.payload), coverage: cards.filter(c => c.kind === 'coverage').map(c => c.payload) });
  requireValue(corpus.atoms.length === 5 && corpus.rules.length === 5 && corpus.coverage.length === 2, 'Unexpected coverage expansion');
  for (const task of ['compliance', 'codes']) requireValue(evaluateCorpus(corpus, { task, jurisdiction: 'RU', asOf: '2026-11-28' }).ready, 'Reviewed snapshot does not reproduce original readiness');
  const snapshot = { protocol: 'legal-browser-snapshot/1', snapshotAsOf: '2026-11-28', reviewDue: '2026-12-04', corpus, cards: cards.map(({ file, kind, payloadSha256 }) => ({ file, kind, payloadSha256 })), sources, files, provenance: { indexSha256: APPROVED_INDEX_SHA, sourcesSha256: APPROVED_SOURCES_SHA, journal, review: 'Existing assistant source verification; no new legal review or review-date refresh.', sourceOfTruth: 'The included Markdown cards; JSON is generated and must not be edited independently.' } };
  const snapshotBytes = Buffer.from(encode(snapshot)), snapshotSha256 = sha(snapshotBytes);
  requireValue(!privateText(snapshotBytes.toString()), 'Private material in generated snapshot');
  const proof = JSON.parse(await fs.readFile(path.join(publicRoot, 'legal-export-proof.json'), 'utf8'));
  requireValue(proof.files.length === files.length && proof.files.every(p => files.some(f => f.file === p.file && f.sha256 === p.publicSha256)), 'Export source proof does not match actual public files');
  const zip = new JSZip();
  for (const file of files) zip.file('legal-vault/' + file.file, await read(file.file), { createFolders: false, date: new Date('2026-11-28T00:00:00Z'), unixPermissions: 0o100644 });
  const zipBytes = await zip.generateAsync({ type: 'nodebuffer', platform: 'UNIX', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  const reopened = await JSZip.loadAsync(zipBytes, { checkCRC32: true });
  requireValue(JSON.stringify(Object.keys(reopened.files).sort()) === JSON.stringify(files.map(f => 'legal-vault/' + f.file).sort()), 'Obsidian ZIP inventory mismatch');
  for (const file of files) requireValue(sha(await reopened.file('legal-vault/' + file.file).async('nodebuffer')) === file.sha256, 'Obsidian ZIP file hash mismatch');
  const inventoryReport = { protocol: 'legal-public-inventory/1', snapshotSha256, normCount: 5, ruleCount: 5, coverageCount: 2, sourceCount: 12, markdownCount: 12, vaultFileCount: files.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0), files, privacy: { strategy: 'Exact release allowlist plus text-pattern scan; PDFs byte-identical to official sources.', scannedTextFiles: files.filter(f => !f.file.endsWith('.pdf')).length, forbiddenPatternsFound: 0, excluded: ['Client documents and personal deal facts', 'Draft atomization and internal proof directories', 'Obsidian settings and hidden files', 'Credentials, profiles and absolute user paths'] }, activeCorpusModified: false, newLegalReview: false, snapshotAsOf: snapshot.snapshotAsOf, reviewDue: snapshot.reviewDue, limits: ['Hashes are release-integrity checks, not an independent legal attestation or a digital signature.', 'Future/historical PDFs in the source manifest do not themselves become executable norms.'] };
  await fs.writeFile(path.join(publicRoot, 'legal-snapshot.json'), snapshotBytes);
  await fs.writeFile(path.join(publicRoot, 'legal-vault.zip'), zipBytes);
  inventoryReport.download = { file: 'legal-vault.zip', sha256: sha(zipBytes), bytes: zipBytes.length, files: files.length, roundtripVerified: true };
  await fs.writeFile(path.join(publicRoot, 'legal-inventory.json'), encode(inventoryReport));
  await fs.mkdir(path.join(projectRoot, 'src/legal-runtime'), { recursive: true });
  await fs.writeFile(path.join(projectRoot, 'src/legal-runtime/snapshot-meta.js'), `// Generated from the reviewed Markdown slice; do not hand-edit.\nexport const SNAPSHOT_SHA256 = ${JSON.stringify(snapshotSha256)};\nexport const SNAPSHOT_AS_OF = '2026-11-28';\nexport const REVIEW_DUE = '2026-12-04';\n`);
  return { snapshotSha256, files: files.length, bytes: inventoryReport.bytes, readyAtSnapshot: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) throw new Error('Usage: node scripts/build-legal-snapshot.mjs');
  console.log(JSON.stringify(await buildLegalSnapshot()));
}
