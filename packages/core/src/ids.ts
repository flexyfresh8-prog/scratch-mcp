import { randomBytes } from 'node:crypto';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** Generate a Scratch-style block id (20 chars, base62-ish). */
export function newBlockId(): string {
  const bytes = randomBytes(20);
  let out = '';
  for (let i = 0; i < 20; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

export function newAssetId(): string {
  // Scratch asset ids are md5 hex of content; callers should use md5() for
  // content-addressed assets. This is for mutable/non-content ids.
  return randomBytes(16).toString('hex');
}
