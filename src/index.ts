/**
 * ClarioDesk React Native SDK — headless surface.
 *
 * Quick start:
 * ```ts
 * import 'react-native-get-random-values'; // once, at the very top of entry
 * import { ClarioDesk } from '@clariodesk/react-native';
 *
 * // 1. Once at app start. Awaiting is optional — later calls transparently
 * //    wait on the in-flight bootstrap.
 * await ClarioDesk.init({ apiKey: 'pk_live_…' });
 *
 * // 2. After your own auth knows the user. Metadata only — the device's key
 * //    is the actual identity.
 * await ClarioDesk.identify({ externalId: user.id, email: user.email });
 *
 * // 3. Writes are imperative.
 * const { ticket } = await ClarioDesk.createTicket({
 *   subject: 'Upload broken',
 *   body: 'Tapping upload does nothing.',
 * });
 *
 * // 4. Reads are live — subscribe returns an unsubscribe fn.
 * const off = ClarioDesk.subscribeTickets((tickets) => render(tickets));
 * ```
 *
 * Auth model: Device-Is-Identity. On first launch the SDK
 * generates an ECDSA P-256 keypair (Secure Enclave / Keystore on a dev build or
 * bare app; a software key in Expo Go), registers it via challenge-response, and
 * signs every subsequent request. The publishable `pk_*` key only opens the door
 * to register a device — it can't read tickets or impersonate users.
 *
 * React hooks (`useTickets`, `useMessages`) live in the optional
 * `@clariodesk/react-native/hooks` entry point.
 */
import {
  ClarioDeskCore,
  type ClarioDeskState,
  type InitOptions,
  type UploadProgressHandle,
} from './core/clariodesk-core';
import type {
  Attachment,
  ClarioDeskConnectionState,
  ConversationSyncState,
  Message,
  OutgoingAttachment,
  Ticket,
} from './core/models';
import type {
  ClarioPushPayload,
  ClarioPushTarget,
  NotificationPreferences,
  SupportSurface,
} from './core/push';
import type { IdentityMode } from './core/identity';
import type {
  SdkFeatureFlags,
  SdkNotice,
} from './core/sdk-config';
import { MAX_ATTACHMENTS_PER_MESSAGE, type MediaPicker } from './core/attachments';
import { deriveBugSubject } from './ui/derive-subject';
import type {
  ChangelogEntry,
  FeedbackBoard,
  FeedbackComment,
  FeedbackPost,
  FeedbackPostCreated,
  FeedbackPostDetail,
} from './core/feedback-models';

export type { MediaPicker, ImageNormalizer, Uploader, PickedAsset } from './core/attachments';
export type { UploadProgressHandle } from './core/clariodesk-core';
export type { IdentityMode, IdentityTokenProvider } from './core/identity';
export type {
  FeedbackBoard,
  FeedbackStatus,
  FeedbackCategory,
  FeedbackPost,
  FeedbackComment,
  FeedbackPostDetail,
  ChangelogEntry,
  FeedbackPostCreated,
} from './core/feedback-models';

export type {
  Ticket,
  Message,
  TicketType,
  TicketStatus,
  MessageAuthor,
  Attachment,
  AttachmentKind,
  OutgoingAttachment,
  MessageReadState,
  ClarioDeskConnectionState,
  ConversationSyncState,
} from './core/models';
export {
  readStateOf,
  hasCsat,
  isLocalAttachment,
  isAttachmentUrlStale,
  isVideoReady,
} from './core/models';
export type {
  PushTokenProvider,
  NotificationPreferences,
  ClarioPushPayload,
  ClarioPushTarget,
  SupportSurface,
} from './core/push';
export { hasQuietHours } from './core/push';
import type { ClarioDeskDiagnostics } from './core/errors';
export {
  ClarioDeskError,
  type ClarioDeskErrorCode,
  type DiagnosticLevel,
  type DiagnosticCallback,
  type ClarioDeskDiagnostic,
  type ClarioDeskDiagnostics,
} from './core/errors';
export type { DeviceInfoProvider } from './core/client-context';
export type { DeviceKey, KeyAttestation, DevicePlatform } from './device-key';
export type { SecureStorage } from './storage/secure-storage';
export { InMemorySecureStorage } from './storage/secure-storage';
export type { InitOptions, ClarioDeskState, ConnectivityProvider } from './core/clariodesk-core';
export type {
  SdkFeatureFlags,
  SdkNotice,
  SdkRuntimeConfig,
} from './core/sdk-config';

/** Tail cap for host-collected logs: the last 16 KB (bytes). */
const BUG_LOGS_TAIL_BYTES = 16 * 1024;

/** Minimal shape of `expo-file-system` we depend on (legacy file API). */
interface FileSystemModule {
  cacheDirectory?: string | null;
  writeAsStringAsync?: (uri: string, contents: string) => Promise<void>;
}

/**
 * Probe for the optional `expo-file-system` peer via a guarded `require` (same
 * fallback pattern as `react-native-view-shot` in `ui/capture.ts` and the native
 * device-key module in `device-key/index.ts`). Absent → null, and logs are
 * silently skipped. Never throws.
 */
function tryLoadFileSystem(): FileSystemModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('expo-file-system') as FileSystemModule | { default?: FileSystemModule };
    const resolved =
      typeof (mod as FileSystemModule).writeAsStringAsync === 'function'
        ? (mod as FileSystemModule)
        : ((mod as { default?: FileSystemModule }).default ?? null);
    return resolved ?? null;
  } catch {
    return null;
  }
}

/** Monotonic suffix so concurrent submits don't collide on the temp filename. */
let bugLogsSeq = 0;

/**
 * Take the last {@link BUG_LOGS_TAIL_BYTES} **bytes** (not UTF-16 code units) of
 * `raw`, snapping the start forward to a UTF-8 lead byte so a multi-byte
 * codepoint is never split. Matches the Flutter/Swift UTF-8 byte tail. Returns
 * the decoded tail plus its exact UTF-8 byte length.
 */
function utf8ByteTail(raw: string): { text: string; sizeBytes: number } {
  const full = new TextEncoder().encode(raw);
  if (full.length <= BUG_LOGS_TAIL_BYTES) {
    return { text: raw, sizeBytes: full.length };
  }
  let start = full.length - BUG_LOGS_TAIL_BYTES;
  // Continuation bytes are 0b10xxxxxx; advance past them to a lead byte.
  while (start < full.length && (full[start]! & 0xc0) === 0x80) start++;
  const slice = full.subarray(start);
  return { text: new TextDecoder().decode(slice), sizeBytes: slice.length };
}

/**
 * Run the host's `logCollector` and package its output as a `clariodesk-logs.txt`
 * text/plain file attachment. Truncated to the 16 KB UTF-8 byte
 * tail and written to a real `file://` temp file under
 * `${FileSystem.cacheDirectory}` via the optional `expo-file-system` peer (a
 * `data:` URI would fail the Android XHR uploader, which resolves body URIs
 * through `ContentResolver.openInputStream`). Any absence/throw — collector
 * missing, `expo-file-system` absent, encode/write error — returns null (logs
 * are opt-in and best-effort, never an error). **Never throws.**
 */
async function buildBugLogsAttachment(
  collector: (() => Promise<string | null>) | undefined,
): Promise<OutgoingAttachment | null> {
  if (!collector) return null;
  try {
    const raw = await collector();
    if (raw == null || raw.length === 0) return null;
    const fs = tryLoadFileSystem();
    if (fs?.writeAsStringAsync == null || !fs.cacheDirectory) return null;
    const { text, sizeBytes } = utf8ByteTail(raw);
    const uri = `${fs.cacheDirectory}clariodesk-logs-${bugLogsSeq++}.txt`;
    await fs.writeAsStringAsync(uri, text);
    return {
      uri,
      mime: 'text/plain',
      kind: 'file',
      filename: 'clariodesk-logs.txt',
      sizeBytes,
    };
  } catch {
    return null;
  }
}

/**
 * Static facade backed by a process singleton. Every method delegates to the
 * shared `ClarioDeskCore`, mirroring the Flutter SDK's `ClarioDesk`.
 */
export const ClarioDesk = {
  /**
   * Call once at app start. The first call of a session generates the device's
   * key + registers (one challenge-response round-trip); subsequent launches
   * reuse the existing key and skip the network. Awaiting is optional.
   */
  init(opts: InitOptions): Promise<void> {
    return ClarioDeskCore.instance.init(opts);
  },

  /** Attach verified identity when a token/provider is supplied. Without one,
   * only unverified display metadata is updated. Proof failure never falls
   * back to labels.
   *
   * `externalId` must be your auth system's stable user id (Firebase
   * `user.uid`, Clerk `user.id`, Auth0 `user.sub`) — never an auth token,
   * which rotates, and never an email, which is reassignable. See
   * https://docs.clariodesk.com/concepts/identity-lifecycle. */
  identify(opts: {
    externalId?: string;
    name?: string;
    email?: string;
    traits?: Record<string, unknown>;
    identityToken?: string;
    identityMode?: IdentityMode;
  }): Promise<void> {
    return ClarioDeskCore.instance.identify(opts);
  },

  /** RFC 7638 thumbprint that the host identity token must bind in `cnf.jkt`. */
  deviceThumbprint(): Promise<string> {
    return ClarioDeskCore.instance.deviceThumbprint();
  },

  /** Detach this installation from the verified subject and continue as a
   * fresh anonymous customer, without rotating the device key. */
  clearIdentity(): Promise<void> {
    return ClarioDeskCore.instance.clearIdentity();
  },

  createTicket(opts: {
    subject: string;
    body: string;
    type?: 'ticket' | 'bug';
    attachments?: OutgoingAttachment[];
  }): Promise<{ ticket: Ticket; message: Message }> {
    return ClarioDeskCore.instance.createTicket(opts);
  },

  /**
   * File a bug report. Thin wrapper over
   * `createTicket` — no new wire route. Derives a subject from the first line
   * of `description`, gathers the host `logCollector` output into a
   * `clariodesk-logs.txt` attachment, and creates a `type: 'bug'` ticket with
   * `[screenshot?, logs?, ...attachments]` (capped at 4). Identical bytes to the
   * Flutter / Swift `submitBugReport`.
   *
   * Logs are best-effort: if the create fails **and** a logs attachment
   * was included, the report is retried once **without** the logs (keeping the
   * screenshot + user attachments), so a logs upload failure never sinks the
   * bug report. Screenshot / user-attachment failures still propagate.
   */
  submitBugReport(opts: {
    description: string;
    screenshot?: OutgoingAttachment;
    attachments?: OutgoingAttachment[];
  }): Promise<{ ticket: Ticket; message: Message }> {
    return (async () => {
      const core = ClarioDeskCore.instance;
      const subject = deriveBugSubject(opts.description);
      const logs = await buildBugLogsAttachment(core.bugLogCollector);
      const extras = opts.attachments ?? [];
      const build = (includeLogs: boolean): OutgoingAttachment[] => {
        const out: OutgoingAttachment[] = [];
        if (opts.screenshot) out.push(opts.screenshot);
        if (includeLogs && logs) out.push(logs);
        for (const a of extras) out.push(a);
        return out.slice(0, MAX_ATTACHMENTS_PER_MESSAGE);
      };
      const submit = (includeLogs: boolean) =>
        core.createTicket({
          type: 'bug',
          subject,
          body: opts.description,
          attachments: build(includeLogs),
        });
      try {
        return await submit(true);
      } catch (err) {
        // Retry once without logs only if logs were part of this attempt;
        // otherwise the failure is on the screenshot / user attachments → rethrow.
        if (!logs) throw err;
        return submit(false);
      }
    })();
  },

  sendMessage(
    ticketId: string,
    body: string,
    opts?: { attachments?: OutgoingAttachment[] },
  ): Promise<Message> {
    return ClarioDeskCore.instance.sendMessage(ticketId, body, opts);
  },

  /** Live upload progress (0..1) for an optimistic attachment by its stub id, or
   *  null once the send confirms. Watch it to draw an upload ring on a tile. */
  attachmentUploadProgress(localId: string): UploadProgressHandle | null {
    return ClarioDeskCore.instance.attachmentUploadProgress(localId);
  },

  /** Re-presign a sent image/file attachment whose short-lived GET URL expired. */
  refreshAttachmentUrl(id: string): Promise<Attachment> {
    return ClarioDeskCore.instance.refreshAttachmentUrl(id);
  },

  /**
   * The media picker configured at `init({ attachments: { picker } })`, or
   * undefined if none. The prebuilt `<ClarioDeskProvider>` reads this to decide
   * whether to show the composer's attach button, so configuring attachments
   * once at init is enough — no separate `picker` prop required.
   */
  get attachmentPicker(): MediaPicker | undefined {
    return ClarioDeskCore.instance.attachmentPicker;
  },

  /**
   * Re-send a message whose optimistic write previously failed (its `failed`
   * flag is true). Pass the failed Message straight from the thread; the
   * original send correlation is reused so the existing bubble flips back to
   * "sending…" and is reconciled in place on success — no duplicate.
   * Tap-to-retry only; the SDK never auto-retries.
   */
  retryMessage(message: Message): Promise<Message> {
    return ClarioDeskCore.instance.retryMessage(message);
  },

  /**
   * Report that the end user has read `ticketId` (drives agent read receipts).
   * Best-effort and safe to call repeatedly — failures are swallowed.
   */
  markRead(ticketId: string): Promise<void> {
    return ClarioDeskCore.instance.markRead(ticketId);
  },

  /**
   * Relay the end user's typing state on `ticketId` to support. Best-effort and
   * high-frequency — throttle calls and fire-and-forget; failures are swallowed.
   */
  setTyping(ticketId: string, typing: boolean): Promise<void> {
    return ClarioDeskCore.instance.setTyping(ticketId, typing);
  },

  /**
   * Submit the customer's satisfaction rating for `ticketId` (1=😔…5=😄) with an
   * optional private comment. Only valid once the conversation is resolved/closed
   * (the pre-built UI gates this). Throws on failure so the caller can surface a
   * retry; on success the cached ticket updates with the rating.
   */
  submitCsat(ticketId: string, score: number, opts?: { comment?: string }): Promise<void> {
    return ClarioDeskCore.instance.submitCsat(ticketId, score, opts);
  },

  // — Push ———————————————————————————————————

  /** Register a push token directly (hosts not using a `pushTokenProvider`, or
   *  driving registration from their own messaging callback). Deduped + best-effort. */
  registerPushToken(token: string): Promise<void> {
    return ClarioDeskCore.instance.registerPushToken(token);
  },

  /** True if an FCM `message.data` map is a ClarioDesk push. Route by this in
   *  your shared background/foreground handler so our messages don't collide. */
  isClarioMessage(data: Record<string, unknown>): boolean {
    return ClarioDeskCore.instance.isClarioMessage(data);
  },

  /** Parse a ClarioDesk push `data` map, or null if it isn't ours. */
  parsePushPayload(data: Record<string, unknown>): ClarioPushPayload | null {
    return ClarioDeskCore.instance.parsePushPayload(data);
  },

  /** Call from your notification-tap handler. Validates the current
   *  device/identity invalidation and refreshes authorized state. Identity-v3
   *  payloads contain no ticket id; custom UI opens its support inbox. */
  openTicketFromPush(data: Record<string, unknown>): ClarioPushPayload | null {
    return ClarioDeskCore.instance.openTicketFromPush(data);
  },

  /** Resolve a notification tap through the signed backend. The raw push
   *  remains target-free; old/expired deliveries safely open the inbox. */
  resolvePushTarget(data: Record<string, unknown>): Promise<ClarioPushTarget | null> {
    return ClarioDeskCore.instance.resolvePushTarget(data);
  },

  /** Assert the exact focused support route. Prebuilt UI calls this
   *  automatically; custom navigation should call it on focus. */
  setVisibleSupportSurface(surface: SupportSurface): Promise<void> {
    return ClarioDeskCore.instance.setVisibleSupportSurface(surface);
  },

  /** Clear the focused-route hint on blur/dismiss. */
  clearVisibleSupportSurface(): Promise<void> {
    return ClarioDeskCore.instance.clearVisibleSupportSurface();
  },

  /** Reserved non-replay navigation stream. Generic v3 pushes emit no ids. */
  subscribePushOpened(listener: (ticketId: string) => void): () => void {
    return ClarioDeskCore.instance.subscribePushOpened(listener);
  },

  /** Read the end user's notification preferences. */
  getNotificationPreferences(): Promise<NotificationPreferences> {
    return ClarioDeskCore.instance.getNotificationPreferences();
  },

  /** Update the end user's notification preferences (only the fields you pass
   *  change; `clearQuietHours` removes the window). */
  setNotificationPreferences(p: {
    pushEnabled?: boolean;
    quietHoursStart?: string;
    quietHoursEnd?: string;
    clearQuietHours?: boolean;
    timezone?: string;
  }): Promise<NotificationPreferences> {
    return ClarioDeskCore.instance.setNotificationPreferences(p);
  },

  /** Imperative read of all tickets (replaces the cache). Prefer subscribe. */
  fetchTickets(): Promise<Ticket[]> {
    return ClarioDeskCore.instance.fetchTickets();
  },

  /** Imperative read of one ticket + its full thread. */
  fetchTicket(id: string): Promise<{ ticket: Ticket; messages: Message[] }> {
    return ClarioDeskCore.instance.fetchTicket(id);
  },

  /**
   * Subscribe to the live inbox. First subscriber primes via fetchTickets and
   * opens the SSE connection; new tickets / messages / status changes re-emit
   * a fresh sorted list. Returns an unsubscribe function.
   */
  subscribeTickets(listener: (tickets: Ticket[]) => void): () => void {
    return ClarioDeskCore.instance.subscribeTickets(listener);
  },

  /** Subscribe to a single ticket's live message thread. */
  subscribeMessages(ticketId: string, listener: (messages: Message[]) => void): () => void {
    return ClarioDeskCore.instance.subscribeMessages(ticketId, listener);
  },

  /** Subscribe to lifecycle changes (init / identify / reset). */
  subscribeState(listener: (state: ClarioDeskState) => void): () => void {
    return ClarioDeskCore.instance.subscribeState(listener);
  },

  /**
   * Subscribe to app-wide realtime connection health: `connecting` →
   * `connected`, `reconnecting` on a transient drop, `disconnected` when
   * offline, `fatal` when the device is revoked (the host must call `reset()`).
   */
  subscribeConnection(listener: (state: ClarioDeskConnectionState) => void): () => void {
    return ClarioDeskCore.instance.subscribeConnection(listener);
  },

  /** Subscribe to whether at least one support agent is currently online. */
  subscribeAgentPresence(listener: (online: boolean) => void): () => void {
    return ClarioDeskCore.instance.subscribeAgentPresence(listener);
  },

  /** Subscribe to whether support is currently typing in `ticketId`. */
  subscribeTyping(ticketId: string, listener: (typing: boolean) => void): () => void {
    return ClarioDeskCore.instance.subscribeTyping(ticketId, listener);
  },

  /** Subscribe to the per-conversation sync lifecycle for `ticketId`. */
  subscribeSync(ticketId: string, listener: (state: ConversationSyncState) => void): () => void {
    return ClarioDeskCore.instance.subscribeSync(ticketId, listener);
  },

  /**
   * Tear down all state: best-effort revoke the device server-side, wipe the
   * key + stored deviceId, close SSE, empty caches. The next init() registers a
   * fresh device. This deprovisions one installation; verified-identity
   * logout/switch uses clearIdentity(), and customer erase is separate.
   */
  reset(): Promise<void> {
    return ClarioDeskCore.instance.reset();
  },

  /** A pasteable snapshot of SDK health for a support ticket. Never throws. */
  diagnostics(): Promise<ClarioDeskDiagnostics> {
    return ClarioDeskCore.instance.diagnostics();
  },

  /** Quiet-fatal availability (§4.0): false once ClarioDesk is terminally
   *  unavailable for this device (key revoked, app suspended) — hide your
   *  support entry point. Recovers on the next cold start / re-probe. */
  get isAvailable(): boolean {
    return ClarioDeskCore.instance.isAvailable;
  },

  /** [isAvailable] as a stream (§4.0) — for reactive hosts; the pre-built UI
   *  consumes it to self-hide the launcher when support goes unavailable. */
  subscribeAvailability(listener: (available: boolean) => void): () => void {
    return ClarioDeskCore.instance.subscribeAvailability(listener);
  },

  /** Server-driven compatibility/update notice for this SDK session. */
  get currentNotice(): SdkNotice | null {
    return ClarioDeskCore.instance.currentNotice;
  },

  /** Replays the current server-driven notice, then emits session changes. */
  subscribeNotice(listener: (notice: SdkNotice | null) => void): () => void {
    return ClarioDeskCore.instance.subscribeNotice(listener);
  },

  /** Whether a remotely controlled subsystem is enabled for this SDK/version. */
  isFeatureEnabled(feature: keyof SdkFeatureFlags): boolean {
    return ClarioDeskCore.instance.isFeatureEnabled(feature);
  },

  get isInitialized(): boolean {
    return ClarioDeskCore.instance.isInitialized;
  },
  get isIdentified(): boolean {
    return ClarioDeskCore.instance.isIdentified;
  },

  /** The in-app feedback board (docs/FEEDBACK_BOARD_IN_APP_SURFACE) — browse,
   *  post, vote, and comment from inside the host app with zero login (the
   *  device's `end_user` is the identity). Parity with the Flutter SDK's
   *  `ClarioDesk.feedback`. The prebuilt `openBoard()` UI sits on top of these. */
  feedback: {
    board(): Promise<FeedbackBoard> {
      return ClarioDeskCore.instance.feedbackBoard();
    },
    listPosts(q?: {
      sort?: string;
      status?: string;
      category?: string;
      search?: string;
      limit?: number;
      offset?: number;
    }): Promise<{ posts: FeedbackPost[]; hasMore: boolean }> {
      return ClarioDeskCore.instance.feedbackPosts(q ?? {});
    },
    post(id: string): Promise<FeedbackPostDetail> {
      return ClarioDeskCore.instance.feedbackPost(id);
    },
    vote(id: string): Promise<{ voteCount: number | null; hasVoted: boolean }> {
      return ClarioDeskCore.instance.voteFeedback(id);
    },
    unvote(id: string): Promise<{ voteCount: number | null; hasVoted: boolean }> {
      return ClarioDeskCore.instance.unvoteFeedback(id);
    },
    submitPost(args: {
      title: string;
      body?: string;
      category?: string;
    }): Promise<FeedbackPostCreated> {
      return ClarioDeskCore.instance.submitFeedbackPost(args);
    },
    comment(id: string, body: string): Promise<FeedbackComment> {
      return ClarioDeskCore.instance.commentFeedback(id, body);
    },
    requestEarlyAccess(id: string): Promise<void> {
      return ClarioDeskCore.instance.earlyAccessFeedback(id);
    },
    changelog(): Promise<ChangelogEntry[]> {
      return ClarioDeskCore.instance.feedbackChangelog();
    },
  },
};
