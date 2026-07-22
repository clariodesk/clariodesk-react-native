import { p256 } from '@noble/curves/p256';
import { sha256 } from '@noble/hashes/sha256';

import { base64Decode, base64Encode } from '../core/bytes';
import type { SecureStorage } from '../storage/secure-storage';
import {
  type DeviceKey,
  type KeyAttestation,
  SPKI_P256_PREFIX,
} from './device-key';

/** Storage key for the persisted software private key (32 raw bytes, base64). */
const PRIV_KEY = 'clariodesk:device_priv_key';

/**
 * Pure-JS ECDSA P-256 key, used when the native module isn't available — i.e.
 * Expo Go and engines without a dev build. The private key is generated with
 * the host's CSPRNG and persisted (base64) in `SecureStorage` (Keychain /
 * EncryptedSharedPreferences / expo-secure-store), so it survives launches but
 * is — unlike the Secure Enclave path — extractable. The backend already
 * records `attestation: "software"` for these, so the wire contract is
 * unchanged; production apps that ship a dev build transparently get the
 * hardware-backed `NativeDeviceKey` instead with no API difference.
 */
export class SoftwareDeviceKey implements DeviceKey {
  private readonly storage: SecureStorage;
  private cachedPriv: Uint8Array | null = null;

  constructor(storage: SecureStorage) {
    this.storage = storage;
  }

  private async loadOrCreatePriv(): Promise<Uint8Array> {
    if (this.cachedPriv) return this.cachedPriv;
    const stored = await this.storage.read(PRIV_KEY);
    if (stored) {
      this.cachedPriv = base64Decode(stored);
      return this.cachedPriv;
    }
    const priv = p256.utils.randomPrivateKey();
    await this.storage.write(PRIV_KEY, base64Encode(priv));
    this.cachedPriv = priv;
    return priv;
  }

  async publicKeySpkiDer(): Promise<Uint8Array> {
    const priv = await this.loadOrCreatePriv();
    // Uncompressed point: 0x04 || X || Y (65 bytes).
    const point = p256.getPublicKey(priv, false);
    const out = new Uint8Array(SPKI_P256_PREFIX.length + point.length);
    out.set(SPKI_P256_PREFIX, 0);
    out.set(point, SPKI_P256_PREFIX.length);
    return out;
  }

  async sign(message: Uint8Array): Promise<Uint8Array> {
    const priv = await this.loadOrCreatePriv();
    // WebCrypto ECDSA-verify hashes the message with SHA-256 internally, so we
    // sign over SHA-256(message). noble expects the prehashed digest. lowS
    // (default) keeps the signature WebCrypto-acceptable. Emit the raw 64-byte
    // P-1363 form — the server takes it as-is (length === 64 fast path).
    const digest = sha256(message);
    const sig = p256.sign(digest, priv);
    return sig.toCompactRawBytes();
  }

  async exists(): Promise<boolean> {
    if (this.cachedPriv) return true;
    return (await this.storage.read(PRIV_KEY)) != null;
  }

  async attestation(): Promise<KeyAttestation> {
    return 'software';
  }

  async delete(): Promise<void> {
    this.cachedPriv = null;
    await this.storage.delete(PRIV_KEY);
  }
}
