export * from '../src/legal-runtime/corpus.js';
export async function readCorpus() {
  const {readVault}=await import('./vault.mjs');
  if(!process.env.LEGAL_VAULT_PATH)throw new Error('Set an explicit LEGAL_VAULT_PATH for this MCP instance.');
  return readVault(process.env.LEGAL_VAULT_PATH);
}
