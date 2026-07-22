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
  json: Record<string, unknown>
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
  /** The discriminator, e.g. `clariodesk.reply` / `clariodesk.status`. */
  readonly type: string;
  /** The ticket the notification is about (what openTicketFromPush navigates to). */
  readonly ticketId: string;
  /** The specific message, when the push was a reply (absent for status pushes). */
  readonly messageId: string | null;
}

/**
 * Parse a raw FCM data map. Returns null unless it's a ClarioDesk payload
 * carrying a ticket id. Tolerant of stringly-typed wire values. Hosts route by
 * this in their shared background/foreground handler so ClarioDesk messages
 * don't collide with the app's own.
 */
export function tryParsePushPayload(
  data: Record<string, unknown>
): ClarioPushPayload | null {
  const type = data.type;
  if (typeof type !== 'string' || !type.startsWith('clariodesk.')) return null;
  const ticketId = data.ticketId;
  if (typeof ticketId !== 'string' || ticketId === '') return null;
  const messageId = data.messageId;
  return {
    type,
    ticketId,
    messageId: typeof messageId === 'string' && messageId !== '' ? messageId : null,
  };
}

/**
 * Non-replay one-shot emitter for "open this ticket" events from a notification
 * tap. Unlike the data subjects this does NOT replay to late subscribers — a tap
 * is a discrete navigation intent, not retained state.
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
