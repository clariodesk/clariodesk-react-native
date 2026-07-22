import type { SecureStorage } from '../storage/secure-storage';
import type { DeviceKey } from './device-key';
import {
  type ClariodeskDeviceKeyNativeModule,
  NativeDeviceKey,
} from './native-device-key';
import { SoftwareDeviceKey } from './software-device-key';

export type { DeviceKey, KeyAttestation, DevicePlatform } from './device-key';
export { NativeDeviceKey } from './native-device-key';
export { SoftwareDeviceKey } from './software-device-key';

/**
 * Probe for the linked native module without statically importing
 * `react-native` (so the SDK core stays loadable in plain Node for tests). On a
 * bare app or Expo dev build the module is present → hardware-backed keys. In
 * Expo Go or Node it is absent → `null`.
 */
function tryLoadNativeModule(): ClariodeskDeviceKeyNativeModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { NativeModules } = require('react-native') as {
      NativeModules: Record<string, unknown>;
    };
    const mod = NativeModules.ClariodeskDeviceKey as
      | ClariodeskDeviceKeyNativeModule
      | undefined;
    return mod ?? null;
  } catch {
    return null;
  }
}

/**
 * Pick the strongest available `DeviceKey`: the hardware-backed native module
 * when linked, otherwise the pure-JS software key persisted in `storage`. This
 * is the one decision that makes the SDK "just work" in Expo Go while staying
 * hardware-backed in production — with no public API difference.
 */
export function selectDeviceKey(storage: SecureStorage): DeviceKey {
  const native = tryLoadNativeModule();
  if (native) return new NativeDeviceKey(native);
  return new SoftwareDeviceKey(storage);
}
