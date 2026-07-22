/**
 * Persists tiny pieces of identity state across launches — the `deviceId`
 * minted at registration and, on the software key path, the device private key.
 * Mirrors the Flutter SDK's `SecureStorage`.
 *
 * The default implementation auto-detects whichever secure store the host
 * already ships: `expo-secure-store` (Expo) or `react-native-keychain` (bare).
 * Both are optional peer deps — if neither is present, the SDK throws a clear
 * error telling the host to install one (or inject a custom `SecureStorage`).
 */
export interface SecureStorage {
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** expo-secure-store only allows `[A-Za-z0-9._-]` keys; normalize defensively. */
function sanitizeKey(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]/g, '_');
}

interface ExpoSecureStore {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

interface KeychainModule {
  getGenericPassword(opts: {
    service: string;
  }): Promise<{ password: string } | false>;
  setGenericPassword(
    username: string,
    password: string,
    opts: { service: string }
  ): Promise<unknown>;
  resetGenericPassword(opts: { service: string }): Promise<unknown>;
}

// Each optional peer is required with a LITERAL string inside try/catch. Metro
// only treats a `require` as an optional dependency (warn instead of fail) when
// the argument is statically analyzable — `require(variableName)` is rejected
// at bundle time with "Invalid call: require(name)".
function tryRequireExpoSecureStore(): ExpoSecureStore | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('expo-secure-store') as ExpoSecureStore;
  } catch {
    return null;
  }
}

function tryRequireKeychain(): KeychainModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('react-native-keychain') as KeychainModule;
  } catch {
    return null;
  }
}

class ExpoSecureStorage implements SecureStorage {
  constructor(private readonly store: ExpoSecureStore) {}
  read(key: string): Promise<string | null> {
    return this.store.getItemAsync(sanitizeKey(key));
  }
  write(key: string, value: string): Promise<void> {
    return this.store.setItemAsync(sanitizeKey(key), value);
  }
  delete(key: string): Promise<void> {
    return this.store.deleteItemAsync(sanitizeKey(key));
  }
}

class KeychainStorage implements SecureStorage {
  constructor(private readonly keychain: KeychainModule) {}
  async read(key: string): Promise<string | null> {
    const res = await this.keychain.getGenericPassword({
      service: sanitizeKey(key),
    });
    return res ? res.password : null;
  }
  async write(key: string, value: string): Promise<void> {
    // Username is unused; the service scopes each key to its own entry.
    await this.keychain.setGenericPassword('clariodesk', value, {
      service: sanitizeKey(key),
    });
  }
  async delete(key: string): Promise<void> {
    await this.keychain.resetGenericPassword({ service: sanitizeKey(key) });
  }
}

/** In-memory store — used by the test suite and as a last-resort fallback. */
export class InMemorySecureStorage implements SecureStorage {
  private readonly data = new Map<string, string>();
  async read(key: string): Promise<string | null> {
    return this.data.has(key) ? (this.data.get(key) as string) : null;
  }
  async write(key: string, value: string): Promise<void> {
    this.data.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }
}

/**
 * Resolve the default `SecureStorage` from whatever the host installed. Lazy so
 * importing the SDK never hard-depends on either optional peer module.
 */
export function defaultSecureStorage(): SecureStorage {
  const expo = tryRequireExpoSecureStore();
  if (expo && typeof expo.getItemAsync === 'function') {
    return new ExpoSecureStorage(expo);
  }
  const keychain = tryRequireKeychain();
  if (keychain && typeof keychain.getGenericPassword === 'function') {
    return new KeychainStorage(keychain);
  }
  throw new Error(
    'ClarioDesk: no secure storage available. Install `expo-secure-store` (Expo) ' +
      'or `react-native-keychain` (bare RN), or pass a custom `secureStorage` to init().'
  );
}
