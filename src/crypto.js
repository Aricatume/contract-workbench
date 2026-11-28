import { sha256 } from '@noble/hashes/sha2.js';
import { Buffer } from 'buffer';
export const randomUUID = () => globalThis.crypto.randomUUID();
export function randomBytes(size) { return Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(size))); }
export function createHash(algorithm) {
  if (algorithm !== 'sha256') throw new Error('Unsupported hash algorithm');
  const instance = sha256.create();
  const wrapper = {
    update(data, encoding='utf8') { instance.update(typeof data==='string'?Buffer.from(data,encoding):data);return wrapper; },
    digest(encoding) { const value=Buffer.from(instance.digest());return encoding?value.toString(encoding):value; }
  };
  return wrapper;
}
