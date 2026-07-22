/**
 * A device-resident ECDSA P-256 keypair. On a dev build / bare app it is
 * backed by iOS Secure Enclave / Android Keystore (non-extractable) via the
 * native module; in Expo Go or on engines without the native module it falls
 * back to a software key (`SoftwareDeviceKey`). Every operation that needs the
 * private key goes through this interface so the rest of the SDK is agnostic to
 * where the key lives. Mirrors the Flutter SDK's `DeviceKey`.
 */
export interface DeviceKey {
  /**
   * SPKI-DER bytes of the public key. Idempotent — generates the keypair on
   * first call, returns the same bytes thereafter.
   */
  publicKeySpkiDer(): Promise<Uint8Array>;

  /**
   * SHA-256 over `message`, then ECDSA P-256 sign with the device's private
   * key. The native path returns a DER signature; the software path returns a
   * raw 64-byte P-1363 signature. The server accepts either,
   * so callers never convert.
   */
  sign(message: Uint8Array): Promise<Uint8Array>;

  /** True if a keypair already exists. Decides register-vs-reuse at bootstrap. */
  exists(): Promise<boolean>;

  /** Where this key actually lives. Recorded server-side at registration. */
  attestation(): Promise<KeyAttestation>;

  /** Wipe the keypair. Safe to call when no key exists. */
  delete(): Promise<void>;
}

/**
 * Where the private key lives, weakest → strongest. The server records the same
 * enum on `devices.key_attestation`.
 */
export type KeyAttestation = 'software' | 'tee' | 'strongbox' | 'secure_enclave';

/** Wire enum matching `device_platform_enum` in the backend schema. */
export type DevicePlatform = 'ios' | 'android';

/**
 * SPKI-DER prefix for an EC P-256 (prime256v1) public key. Concatenated with
 * the 65-byte uncompressed point (`0x04 || X || Y`) it produces the 91-byte
 * SPKI structure the server's `importDevicePublicKey` expects via WebCrypto's
 * "spki" format. Identical to the prefix hardcoded in the iOS native plugin.
 */
export const SPKI_P256_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);
