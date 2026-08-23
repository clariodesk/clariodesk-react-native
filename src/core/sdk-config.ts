export interface SdkFeatureFlags {
  realtime: boolean;
  attachments: boolean;
  csat: boolean;
  pushRegistration: boolean;
}

export interface SdkNotice {
  message: string;
  kind: 'info' | 'update_required';
  minSupportedVersion: string | null;
}

export interface SdkRuntimeConfig {
  configVersion: number;
  features: SdkFeatureFlags;
  /**
   * The app's identity posture is open: `identify({ externalId })` without a
   * token rides the transition rails and joins the app-wide claimed
   * customer. Off by default — absent on older servers.
   */
  openIdentity: boolean;
  notice: SdkNotice | null;
}

export const DEFAULT_SDK_RUNTIME_CONFIG: SdkRuntimeConfig = {
  configVersion: 1,
  features: {
    realtime: true,
    attachments: true,
    csat: true,
    pushRegistration: true,
  },
  openIdentity: false,
  notice: null,
};

export function sdkRuntimeConfigFromJson(
  value: Record<string, unknown>,
): SdkRuntimeConfig {
  const rawFeatures =
    value.features != null && typeof value.features === 'object'
      ? (value.features as Record<string, unknown>)
      : {};
  const rawNotice =
    value.notice != null && typeof value.notice === 'object'
      ? (value.notice as Record<string, unknown>)
      : null;
  const kind =
    rawNotice?.kind === 'update_required' ? 'update_required' : 'info';
  return {
    configVersion:
      typeof value.configVersion === 'number' ? value.configVersion : 1,
    features: {
      realtime: rawFeatures.realtime !== false,
      attachments: rawFeatures.attachments !== false,
      csat: rawFeatures.csat !== false,
      pushRegistration: rawFeatures.pushRegistration !== false,
    },
    openIdentity: value.openIdentity === true,
    notice:
      rawNotice != null && typeof rawNotice.message === 'string'
        ? {
            message: rawNotice.message,
            kind,
            minSupportedVersion:
              typeof rawNotice.minSupportedVersion === 'string'
                ? rawNotice.minSupportedVersion
                : null,
          }
        : null,
  };
}
