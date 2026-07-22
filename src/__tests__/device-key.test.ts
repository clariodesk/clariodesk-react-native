import { webcrypto } from 'node:crypto';

import { utf8Encode } from '../core/bytes';
import { SPKI_P256_PREFIX } from '../device-key/device-key';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage } from '../storage/secure-storage';

const subtle = webcrypto.subtle;

/**
 * Copy into a fresh ArrayBuffer-backed view — WebCrypto's lib.dom types require
 * a strict `ArrayBuffer` (not `ArrayBufferLike`). This mirrors the server's own
 * `toBufferSource` boundary copy.
 */
function buf(u8: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(u8.byteLength));
  copy.set(u8);
  return copy;
}

/**
 * The golden test: a signature from SoftwareDeviceKey must verify under the
 * exact WebCrypto call the server's `verifyDeviceSignature` makes (ECDSA /
 * SHA-256 over the raw message, 64-byte P-1363 fast path). If this passes, the
 * JS crypto path is byte-compatible with the live backend.
 */
describe('SoftwareDeviceKey', () => {
  it('produces a server-importable SPKI public key', async () => {
    const key = new SoftwareDeviceKey(new InMemorySecureStorage());
    const spki = await key.publicKeySpkiDer();

    expect(spki.length).toBe(91);
    expect([...spki.slice(0, SPKI_P256_PREFIX.length)]).toEqual([
      ...SPKI_P256_PREFIX,
    ]);
    // WebCrypto accepts it as a P-256 verify key — same as the server.
    await expect(
      subtle.importKey('spki', buf(spki), { name: 'ECDSA', namedCurve: 'P-256' }, false, [
        'verify',
      ])
    ).resolves.toBeDefined();
  });

  it('signs such that the server WebCrypto verify accepts it', async () => {
    const key = new SoftwareDeviceKey(new InMemorySecureStorage());
    const spki = await key.publicKeySpkiDer();
    const pub = await subtle.importKey(
      'spki',
      buf(spki),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );

    const message = utf8Encode('POST\n/v1/sdk/tickets\n1700000000\nn\napplication/json\nabcd');
    const sig = await key.sign(message);
    expect(sig.length).toBe(64); // raw P-1363, the server's fast path

    const ok = await subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pub,
      buf(sig),
      buf(message)
    );
    expect(ok).toBe(true);
  });

  it('persists the key across instances sharing storage', async () => {
    const storage = new InMemorySecureStorage();
    const a = new SoftwareDeviceKey(storage);
    const spkiA = await a.publicKeySpkiDer();
    expect(await a.exists()).toBe(true);

    const b = new SoftwareDeviceKey(storage);
    expect(await b.exists()).toBe(true);
    const spkiB = await b.publicKeySpkiDer();
    expect([...spkiB]).toEqual([...spkiA]);
  });

  it('delete() wipes the key so the next instance regenerates', async () => {
    const storage = new InMemorySecureStorage();
    const a = new SoftwareDeviceKey(storage);
    const spkiA = await a.publicKeySpkiDer();
    await a.delete();
    expect(await a.exists()).toBe(false);

    const b = new SoftwareDeviceKey(storage);
    const spkiB = await b.publicKeySpkiDer();
    expect([...spkiB]).not.toEqual([...spkiA]);
  });

  it('reports software attestation', async () => {
    const key = new SoftwareDeviceKey(new InMemorySecureStorage());
    expect(await key.attestation()).toBe('software');
  });
});
