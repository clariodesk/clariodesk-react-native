import { base64Decode, base64Encode } from '../core/bytes';
import {
  type DeviceKey,
  type KeyAttestation,
} from './device-key';

/**
 * The native-module contract. Bytes cross the RN bridge as base64 strings (the
 * bridge has no first-class binary type that survives every RN version). The
 * Swift/Kotlin sides are ports of the Flutter plugins' MethodChannel handlers.
 */
export interface ClariodeskDeviceKeyNativeModule {
  /** SPKI-DER public key, base64. Generates the keypair on first call. */
  publicKeySpkiDer(): Promise<string>;
  /** DER ECDSA signature over SHA-256(message). Input + output are base64. */
  sign(messageBase64: string): Promise<string>;
  exists(): Promise<boolean>;
  /** "secure_enclave" | "strongbox" | "tee" | "software". */
  attestation(): Promise<string>;
  delete(): Promise<void>;
}

function toAttestation(raw: string | null | undefined): KeyAttestation {
  switch (raw) {
    case 'secure_enclave':
      return 'secure_enclave';
    case 'strongbox':
      return 'strongbox';
    case 'tee':
      return 'tee';
    default:
      return 'software';
  }
}

/**
 * Hardware-backed `DeviceKey` delegating to the native module (Secure Enclave /
 * Android Keystore). Only constructed when the native module is actually
 * linked — see `selectDeviceKey`.
 */
export class NativeDeviceKey implements DeviceKey {
  private readonly native: ClariodeskDeviceKeyNativeModule;

  constructor(native: ClariodeskDeviceKeyNativeModule) {
    this.native = native;
  }

  async publicKeySpkiDer(): Promise<Uint8Array> {
    return base64Decode(await this.native.publicKeySpkiDer());
  }

  async sign(message: Uint8Array): Promise<Uint8Array> {
    return base64Decode(await this.native.sign(base64Encode(message)));
  }

  async exists(): Promise<boolean> {
    return this.native.exists();
  }

  async attestation(): Promise<KeyAttestation> {
    return toAttestation(await this.native.attestation());
  }

  async delete(): Promise<void> {
    await this.native.delete();
  }
}
