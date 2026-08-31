/**
 * Best-effort snapshot of the host app + device at ticket-creation time. The
 * wire shape (snake_case) matches the server's validator and the Flutter SDK's
 * `client_context.ts`.
 *
 * To stay inside the size budget the SDK forces NO heavy native deps: the
 * zero-dependency defaults come from RN core (`Platform`, `Dimensions`) plus
 * `Intl`. Richer fields (`app_version`, `device_model`, `network_type`) are
 * supplied by an optional host-injected `DeviceInfoProvider` — every collector
 * is wrapped so a missing or hung source just leaves that field null instead of
 * blocking the ticket.
 */

/** Pinned to the package version; bumped on release for dashboard triage. */
export const SDK_VERSION = '0.3.0';

const PER_CALL_TIMEOUT_MS = 1500;

/**
 * Optional richer-context source. Hosts that already depend on
 * `react-native-device-info` / `expo-application` / netinfo can implement this
 * to fill `app_version`, `device_model`, `network_type`, etc. Returned keys are
 * merged over (and win against) the zero-dep defaults.
 */
export interface DeviceInfoProvider {
  collect(): Promise<Record<string, unknown>>;
}

async function withTimeout<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await Promise.race([
      p,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), PER_CALL_TIMEOUT_MS)),
    ]);
  } catch {
    return null;
  }
}

function rnCore(): { Platform?: { OS?: string; Version?: unknown }; Dimensions?: { get(k: string): { width: number; height: number; scale: number } } } {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('react-native');
  } catch {
    return {};
  }
}

function screen(): Record<string, unknown> | null {
  try {
    const { Dimensions } = rnCore();
    if (!Dimensions) return null;
    const s = Dimensions.get('screen');
    return {
      width: Number.isFinite(s.width) ? Math.round(s.width) : null,
      height: Number.isFinite(s.height) ? Math.round(s.height) : null,
      pixel_ratio: s.scale,
    };
  } catch {
    return null;
  }
}

function timezone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? null;
  } catch {
    return null;
  }
}

function locale(): string | null {
  // Flutter parity: always populate the BCP-47 tag (e.g. `en-US`). `Intl` is in
  // every RN runtime (Hermes ships it), so this never needs a native dep.
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || null;
  } catch {
    return null;
  }
}

function platformOs(): string | null {
  try {
    return rnCore().Platform?.OS ?? null;
  } catch {
    return null;
  }
}

function osVersion(): string | null {
  try {
    const v = rnCore().Platform?.Version;
    return v == null ? null : String(v);
  } catch {
    return null;
  }
}

/**
 * Best-effort read of the host's current screen/route name.
 * Sync + guarded — a throwing provider just leaves the field null; it never
 * blocks the ticket create.
 */
function screenName(provider?: () => string | null): string | null {
  if (!provider) return null;
  try {
    return provider() ?? null;
  } catch {
    return null;
  }
}

export async function collectClientContext(
  provider?: DeviceInfoProvider,
  appVersion?: string | null,
  screenNameProvider?: () => string | null
): Promise<Record<string, unknown>> {
  const base: Record<string, unknown> = {
    // `app_version` falls back to the value the host passed to init() (the same
    // one stamped on the device-registration row) so it's populated even with no
    // DeviceInfoProvider — Flutter reads this from PackageInfo automatically.
    app_version: appVersion ?? null,
    build_number: null,
    platform: platformOs(),
    os_version: osVersion(),
    // `device_model` / `network_type` stay null unless a host DeviceInfoProvider
    // fills them.
    device_model: null,
    locale: locale(),
    timezone: timezone(),
    // The `screen` key = dimensions; `screen_name` = the host's
    // current route, from screenNameProvider.
    screen: screen(),
    screen_name: screenName(screenNameProvider),
    network_type: null,
    sdk_version: SDK_VERSION,
    sdk_platform: 'react-native',
  };

  if (provider) {
    const extra = await withTimeout(provider.collect());
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        if (v !== undefined) base[k] = v;
      }
    }
  }
  return base;
}
