import { Platform } from 'react-native';

/**
 * Structurally compatible with `@clariodesk/react-native`'s `PushTokenProvider`
 * — declared here so this package builds without a hard dependency on the core
 * package's types. Pass a `FirebaseTokenProvider` to `ClarioDesk.init({
 * pushTokenProvider })`.
 */
export interface PushTokenProvider {
  getToken(): Promise<string | null>;
  onTokenRefresh(listener: (token: string) => void): () => void;
}

/** The subset of `@react-native-firebase/messaging` we use. */
interface FirebaseMessaging {
  getToken(): Promise<string>;
  getAPNSToken?(): Promise<string | null>;
  onTokenRefresh(listener: (token: string) => void): () => void;
}

function loadMessaging(): FirebaseMessaging | null {
  try {
    // The default export is a factory returning the messaging module instance.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('@react-native-firebase/messaging') as
      | { default?: () => FirebaseMessaging }
      | (() => FirebaseMessaging);
    const factory = typeof mod === 'function' ? mod : mod.default;
    return factory ? factory() : null;
  } catch {
    return null;
  }
}

/**
 * `PushTokenProvider` backed by `@react-native-firebase/messaging`. The host
 * already owns its Firebase project + the messaging plugin; this just bridges
 * its token into ClarioDesk. ~Zero size cost beyond Firebase, which the host
 * installs explicitly (that's why push is its own package).
 *
 * ```ts
 * import { ClarioDesk } from '@clariodesk/react-native';
 * import { FirebaseTokenProvider } from '@clariodesk/react-native-push';
 *
 * await ClarioDesk.init({ apiKey: 'pk_live_…', pushTokenProvider: new FirebaseTokenProvider() });
 * ```
 */
export class FirebaseTokenProvider implements PushTokenProvider {
  private readonly messaging: FirebaseMessaging | null;

  /** Pass a messaging instance to inject one (tests); defaults to the autoloaded one. */
  constructor(messaging?: FirebaseMessaging) {
    this.messaging = messaging ?? loadMessaging();
  }

  async getToken(): Promise<string | null> {
    const m = this.messaging;
    if (m == null) return null;
    try {
      // iOS 10.4+: the APNs token must exist before getToken() or it returns
      // null. Gate on it so we retry once APNs is ready.
      if (Platform.OS === 'ios' && m.getAPNSToken && (await m.getAPNSToken()) == null) {
        return null;
      }
      return await m.getToken();
    } catch {
      return null;
    }
  }

  onTokenRefresh(listener: (token: string) => void): () => void {
    const m = this.messaging;
    if (m == null) return () => {};
    return m.onTokenRefresh(listener);
  }
}
