// Reuse the reviewed contract engine/guards; the build redirects only its LLM transport.
export { parseFile, segmentText, extractPdfPageText } from './documents.js';
export { prepareStructure, analyzeStructure, materializeSourceDocument } from '../core/contract-structure.js';
export { analyzeStructuredContract, materializeStructuredContract } from '../core/contract-structure-routing.js';
export { PARTY_FIELDS, extractContractParties, planPartyReplacement, applyPartyReplacement } from '../core/contract-parties.js';
export { runJob, validateJobInput } from '../core/engine.js';
export { inspectTranslationContinuation, prepareTranslationContinuation } from '../core/translation-checkpoint.js';
export { deriveRevision } from '../core/revisions.js';
export { applyTranslationReview, validateTranslationReview, reviewedTranslations, translationReviewSummary } from '../core/translation-review.js';
export { extractDealFacts, validateDealFactSuggestions } from '../core/facts.js';
import { exportJob as exportOriginal } from '../core/export.js';
import { exportSourceDocument as exportSourceOriginal } from '../core/export.js';
export { packetSchema, packetSourceHash, createPacket, updatePacket, previewPacket, validatePacket, normalizePacketInput } from '../core/document-packets.js';
import { exportPacket as exportPacketOriginal } from '../core/packet-export.js';

export async function exportPacket(packet, options = {}) {
  const { buffer, contentType, filename } = await exportPacketOriginal(packet, options);
  return { blob: new Blob([buffer], { type: contentType }), filename };
}

export async function exportSourceDocument(document,format='docx') {
  const {buffer,contentType,filename}=await exportSourceOriginal(document,format);
  return {blob:new Blob([buffer],{type:contentType}),filename};
}

export async function exportJob(job, format = 'docx', layout = 'review') {
  const { buffer, contentType, filename } = await exportOriginal(job, format === 'txt' ? 'md' : format, layout);
  if (format === 'txt') {
    let text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    const generatedHeading = '# Рабочая редакция договора';
    // Only the known generated heading changes; no cleanup of original contract lines.
    if (layout === 'contract' && text.startsWith(generatedHeading + '\n')) text = generatedHeading.slice(2) + text.slice(generatedHeading.length);
    return { blob: new Blob([text], { type: 'text/plain; charset=utf-8' }), filename: filename.replace(/\.md$/i, '.txt') };
  }
  return { blob: new Blob([buffer], { type: contentType }), filename };
}
