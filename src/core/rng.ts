import { base64Encode, bytesToHex } from './bytes';

/**
 * Cryptographically-secure random bytes.
 *
 * Uses the WebCrypto `getRandomValues` exposed on `globalThis.crypto`. On bare
 * RN and Expo the host must install + import `react-native-get-random-values`
 * once at app entry (Hermes ships no CSPRNG by default); Node and Expo Go's
 * runtime provide it natively. We fail loudly rather than silently downgrading
 * to `Math.random()` — both the device-key signing path and the request nonce
 * depend on this being secure.
 */
export function randomBytes(length: number): Uint8Array {
  const g = globalThis as { crypto?: Crypto };
  if (!g.crypto || typeof g.crypto.getRandomValues !== 'function') {
    throw new Error(
      'ClarioDesk: no secure random source. Install `react-native-get-random-values` ' +
        "and `import 'react-native-get-random-values'` once at the top of your app entry file."
    );
  }
  const out = new Uint8Array(length);
  g.crypto.getRandomValues(out);
  return out;
}

/** 128-bit nonce, base64-encoded. */
export function randomNonceBase64(): string {
  return base64Encode(randomBytes(16));
}

/**
 * RFC 4122 v4 UUID. Used as the opaque correlation token for optimistic sends —
 * not security-sensitive, but sourced from the same CSPRNG as the auth path.
 */
export function uuidV4(): string {
  const b = randomBytes(16);
  b[6] = ((b[6] as number) & 0x0f) | 0x40;
  b[8] = ((b[8] as number) & 0x3f) | 0x80;
  const h = bytesToHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
