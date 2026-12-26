// Version 1 uses the same fixed parameters for enrollment and verification.
// No remote KDF parameters are accepted. Unsupported versions must fail closed.
export type Verifier = { hash_version: 1; salt: string; password_hash: string };
const encoder = new TextEncoder();
const purpose = encoder.encode('shoug-link/password-verifier/v1');
const hex = (bytes: Uint8Array) => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
const unhex = (value: string) => Uint8Array.from(value.match(/../g)!, pair => Number.parseInt(pair, 16));

export function normalizedPassword(input: unknown) {
  if (typeof input !== 'string' || input.length > 512 || /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(input)) return null;
  const normalized = input.normalize('NFC');
  const length = Array.from(normalized).length;
  return length >= 15 && length <= 128 && normalized.trim() ? normalized : null;
}

async function derive(input: string, salt: Uint8Array<ArrayBuffer>) {
  const password = normalizedPassword(input);
  if (!password) throw new Error('Invalid password format');
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000, salt }, material,
    { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify'],
  );
}

export async function createVerifier(input: string): Promise<Verifier> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await derive(input, salt);
  const mac = await crypto.subtle.sign('HMAC', key, purpose);
  return { hash_version: 1, salt: hex(salt), password_hash: hex(new Uint8Array(mac)) };
}

export function validVerifier(value: Verifier) {
  return value.hash_version === 1 && /^[a-f0-9]{32}$/.test(value.salt) && /^[a-f0-9]{64}$/.test(value.password_hash);
}

export async function verifyPassword(input: string, value: Verifier) {
  if (!validVerifier(value)) throw new Error('Unsupported verifier');
  if (!normalizedPassword(input)) return false;
  const key = await derive(input, unhex(value.salt));
  return crypto.subtle.verify('HMAC', key, unhex(value.password_hash), purpose);
}
