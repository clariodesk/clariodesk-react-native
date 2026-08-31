/**
 * Push notification seam. ClarioDesk NEVER imports a
 * messaging plugin: push is bound to the host's
 * bundle id / Firebase project, so the host owns the messaging plugin and hands
 * the SDK a token through this interface. A host with no push pays zero cost.
 *
 * The canonical Firebase implementation lives in the separate
 * `@clariodesk/react-native-push` package (so Firebase's native code never
 * autolinks into a headless host's binary), or a host writes ~15 lines itself.
 */
export interface PushTokenProvider {
  /**
   * Resolve the current registration token, or null if it isn't available yet
   * (iOS before the APNs token arrives, or permission not granted). The SDK
   * retries on the next init/foreground and via onTokenRefresh.
   */
  getToken(): Promise<string | null>;
  /**
   * Subscribe to token rotations. The SDK re-registers the new value and
   * retires the old one server-side. Returns an unsubscribe function.
   */
  onTokenRefresh(listener: (token: string) => void): () => void;
}

/** The end user's notification preferences. */
export interface NotificationPreferences {
  readonly pushEnabled: boolean;
  /** `HH:MM` 24h in `timezone`; null when no quiet-hours window is set. */
  readonly quietHoursStart: string | null;
  readonly quietHoursEnd: string | null;
  readonly timezone: string | null;
}

export function hasQuietHours(p: NotificationPreferences): boolean {
  return p.quietHoursStart != null && p.quietHoursEnd != null;
}

export function notificationPreferencesFromJson(
  json: Record<string, unknown>,
): NotificationPreferences {
  return {
    pushEnabled: json.pushEnabled !== false,
    quietHoursStart: (json.quietHoursStart as string | null) ?? null,
    quietHoursEnd: (json.quietHoursEnd as string | null) ?? null,
    timezone: (json.timezone as string | null) ?? null,
  };
}

/** A parsed ClarioDesk push payload (the FCM `message.data` map). */
export interface ClarioPushPayload {
  /** Content-free invalidation discriminator. */
  readonly type: 'support_state_changed';
  readonly deviceId: string;
  readonly identityEpoch: number;
  readonly eventNonce: string;
  /** Opaque signed-resolution handle; never a ticket/message/customer id. */
  readonly deliveryId?: string;
}

/** The exact support route currently visible on this installation. */
export type SupportSurface =
  | { readonly kind: 'inbox' }
  | { readonly kind: 'ticket'; readonly ticketId: string };

/** Authenticated notification destination returned by the signed resolver. */
export type ClarioPushTarget =
  | { readonly kind: 'inbox' }
  | { readonly kind: 'ticket'; readonly ticketId: string };

/**
 * Parse the exact privacy-safe v3 envelope. It deliberately contains no
 * ticket, message, post, customer, preview, badge, or deep-link identifier.
 */
export function tryParsePushPayload(data: Record<string, unknown>): ClarioPushPayload | null {
  if (data.type !== 'support_state_changed') return null;
  const deviceId = data.deviceId;
  const rawEpoch = data.identityEpoch;
  const identityEpoch =
    typeof rawEpoch === 'number' ? rawEpoch : typeof rawEpoch === 'string' ? Number(rawEpoch) : NaN;
  const eventNonce = data.eventNonce;
  const deliveryId = data.deliveryId;
  if (
    typeof deviceId !== 'string' ||
    deviceId === '' ||
    !Number.isSafeInteger(identityEpoch) ||
    identityEpoch < 0 ||
    typeof eventNonce !== 'string' ||
    eventNonce === ''
  ) {
    return null;
  }
  return {
    type: 'support_state_changed',
    deviceId,
    identityEpoch,
    eventNonce,
    ...(typeof deliveryId === 'string' && deliveryId !== '' ? { deliveryId } : {}),
  };
}

/**
 * Reserved non-replay navigation emitter. The privacy-safe identity-v3 push
 * carries no ticket id, so current generic invalidations do not emit here.
 */
export class PushOpenedEmitter {
  private readonly listeners = new Set<(ticketId: string) => void>();

  subscribe(listener: (ticketId: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(ticketId: string): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(ticketId);
      } catch {
        // A throwing listener must not break fan-out.
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}
