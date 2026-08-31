import { base64Encode, utf8Encode } from './bytes';
import { challengeCanonical, p256JwkThumbprint, requestCanonicalV2, sha256Hex } from './canonical';
import { SDK_VERSION } from './client-context';
import type { IdentityMode } from './identity';
import { ClarioDeskError } from './errors';
import {
  type Attachment,
  type AttachmentKind,
  type Message,
  type Ticket,
  type TicketType,
  attachmentFromJson,
  messageFromJson,
  ticketFromJson,
} from './models';
import {
  sdkRuntimeConfigFromJson,
  type SdkRuntimeConfig,
} from './sdk-config';
import {
  type ChangelogEntry,
  type FeedbackBoard,
  type FeedbackComment,
  type FeedbackPost,
  type FeedbackPostCreated,
  type FeedbackPostDetail,
  changelogEntryFromJson,
  feedbackBoardFromJson,
  feedbackCommentFromJson,
  feedbackPostCreatedFromJson,
  feedbackPostDetailFromJson,
  feedbackPostFromJson,
} from './feedback-models';
import {
  type ClarioPushPayload,
  type ClarioPushTarget,
  type NotificationPreferences,
  type SupportSurface,
  notificationPreferencesFromJson,
} from './push';
import { randomNonceBase64 } from './rng';
import type { DeviceKey, DevicePlatform, KeyAttestation } from '../device-key';
import type { SecureStorage } from '../storage/secure-storage';

/** Persisted handle for the `devices` table row. Single key in SecureStorage. */
const STORED_DEVICE_ID_KEY = 'clariodesk:device_id';
const IDENTITY_EPOCH_KEY = 'clariodesk:identity:v1:epoch';
const IDENTITY_TRANSITION_SEQ_KEY = 'clariodesk:identity:v1:transition_seq';
const MAX_SAFE_SEQUENCE = Number.MAX_SAFE_INTEGER;

export type BootstrapOutcome = 'reused' | 'registered';

export interface SignedClientOptions {
  baseUrl: string;
  apiKey: string;
  platform: DevicePlatform;
  appVersion?: string | null;
  deviceKey: DeviceKey;
  secureStorage: SecureStorage;
  /** Injectable for tests; defaults to global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Per-request total timeout (ms); a hung request aborts as a network error. */
  requestTimeoutMs?: number;
}

/**
 * REST surface for `/v1/sdk/*` on the Device-Is-Identity protocol.
 * Every authenticated request is signed by the device's
 * `DeviceKey`. Direct port of the Flutter SDK's `SignedClient`.
 */
export class SignedClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly platform: DevicePlatform;
  private readonly appVersion: string | null;
  private readonly deviceKey: DeviceKey;
  private readonly storage: SecureStorage;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;

  /** `localTime + offset ≈ serverTime`, from the `X-Server-Time` header. */
  private clockOffsetSeconds = 0;
  private deviceIdValue: string | null = null;
  private attestationValue: KeyAttestation | null = null;
  private identityEpochValue = 0;
  private identityTransitionSeq = 0;
  private identityTransitionTail: Promise<void> = Promise.resolve();

  constructor(opts: SignedClientOptions) {
    this.baseUrl = opts.baseUrl;
    this.apiKey = opts.apiKey;
    this.platform = opts.platform;
    this.appVersion = opts.appVersion ?? null;
    this.deviceKey = opts.deviceKey;
    this.storage = opts.secureStorage;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 15_000;
  }

  get deviceId(): string | null {
    return this.deviceIdValue;
  }

  get isRegistered(): boolean {
    return this.deviceIdValue != null;
  }

  get keyAttestation(): KeyAttestation | null {
    return this.attestationValue;
  }

  get identityEpoch(): number {
    return this.identityEpochValue;
  }

  /** Current `localTime + offset` in unix seconds. Drives the signing window. */
  currentServerTimestamp(): number {
    return Math.floor(Date.now() / 1000) + this.clockOffsetSeconds;
  }

  setClockOffset(offsetSeconds: number): void {
    this.clockOffsetSeconds = offsetSeconds;
  }

  // — Bootstrap / registration ——————————————————

  async bootstrap(): Promise<BootstrapOutcome> {
    const stored = await this.storage.read(STORED_DEVICE_ID_KEY);
    if (stored != null && (await this.deviceKey.exists())) {
      this.deviceIdValue = stored;
      this.identityEpochValue = SignedClient.storedSafeInt(
        await this.storage.read(IDENTITY_EPOCH_KEY),
      );
      this.identityTransitionSeq = SignedClient.storedSafeInt(
        await this.storage.read(IDENTITY_TRANSITION_SEQ_KEY),
      );
      return 'reused';
    }
    // No stored deviceId, or the key is gone (reinstall / factory reset). Drop
    // both pieces of state and register fresh — the only path that mints a row.
    await this.storage.delete(STORED_DEVICE_ID_KEY);
    await this.deviceKey.delete();
    this.deviceIdValue = await this.registerNewDevice();
    await this.storage.write(STORED_DEVICE_ID_KEY, this.deviceIdValue);
    this.identityEpochValue = 0;
    this.identityTransitionSeq = 0;
    await this.persistIdentityState();
    return 'registered';
  }

  async sdkRuntimeConfig(): Promise<SdkRuntimeConfig> {
    const response = await this.signedRequest('GET', '/v1/sdk/config');
    return sdkRuntimeConfigFromJson(response.json as Record<string, unknown>);
  }

  private async registerNewDevice(): Promise<string> {
    // Step 1: challenge, authed by the publishable API key.
    const challengeRes = await this.sendApiKey('POST', '/v1/sdk/devices/challenge', {
      platform: this.platform,
      ...(this.appVersion != null ? { appVersion: this.appVersion } : {}),
    });
    this.maybeUpdateClock(challengeRes.headers);
    const challenge = (challengeRes.json as { challenge: string }).challenge;

    // Step 2: prove possession of the new key + submit the SPKI-DER public key.
    const pubKey = await this.deviceKey.publicKeySpkiDer();
    const attestation = await this.deviceKey.attestation();
    const signature = await this.deviceKey.sign(
      challengeCanonical({
        challengeBase64: challenge,
        devicePublicKeyDer: pubKey,
      }),
    );

    const registerRes = await this.sendApiKey('POST', '/v1/sdk/devices', {
      challenge,
      devicePublicKey: base64Encode(pubKey),
      platform: this.platform,
      ...(this.appVersion != null ? { appVersion: this.appVersion } : {}),
      challengeSignature: base64Encode(signature),
    });
    this.maybeUpdateClock(registerRes.headers);
    this.attestationValue = attestation;
    return (registerRes.json as { deviceId: string }).deviceId;
  }

  // — Authenticated CRUD ——————————————————————————————————————————————

  async identify(args: {
    externalId?: string;
    name?: string;
    email?: string;
    traits?: Record<string, unknown>;
    identityToken?: string;
    identityMode?: IdentityMode;
    forceRefreshIdentityToken?: () => Promise<string | null>;
    openJoin?: boolean;
  }): Promise<void> {
    const body: Record<string, unknown> = {};
    if (args.externalId !== undefined) body.externalId = args.externalId;
    if (args.name !== undefined) body.name = args.name;
    if (args.email !== undefined) body.email = args.email;
    if (args.traits !== undefined) body.traits = args.traits;
    // Open-mode join: the runtime config announced `openIdentity`, so a
    // tokenless identify with an externalId is a transition (sequence
    // reserved, epoch adopted), not a label write.
    const openTransition =
      args.identityToken == null &&
      args.openJoin === true &&
      typeof args.externalId === 'string' &&
      args.externalId.length > 0;
    if (args.identityToken == null && !openTransition) {
      await this.signedRequest('POST', '/v1/sdk/identify', body);
      return;
    }
    await this.serializeIdentityTransition(async () => {
      const seq = await this.reserveIdentityTransitionSequence();
      if (args.identityToken != null) {
        body.identityToken = args.identityToken;
        // identityMode qualifies a token; on a tokenless open join it must
        // be dropped (the server rejects mode-without-token as invalid).
        if (args.identityMode != null) body.identityMode = args.identityMode;
      }
      body.identityTransitionSeq = seq;
      try {
        await this.signedRequest('POST', '/v1/sdk/identify', body, true);
      } catch (error) {
        if (
          !(error instanceof ClarioDeskError) ||
          error.message !== 'identity_proof_already_bound' ||
          args.identityMode !== 'oidc' ||
          args.forceRefreshIdentityToken == null
        ) {
          throw error;
        }
        const refreshed = await args.forceRefreshIdentityToken();
        if (refreshed == null) throw error;
        // Proof binding failed before commit, so retry the same persisted
        // intent/sequence once with a fresh provider token and request nonce.
        await this.signedRequest(
          'POST',
          '/v1/sdk/identify',
          { ...body, identityToken: refreshed },
          true,
        );
      }
    });
  }

  async clearIdentity(): Promise<void> {
    await this.serializeIdentityTransition(async () => {
      const seq = await this.reserveIdentityTransitionSequence();
      await this.signedRequest(
        'POST',
        '/v1/sdk/identity/clear',
        { identityTransitionSeq: seq },
        true,
      );
    });
  }

  async deviceThumbprint(): Promise<string> {
    return p256JwkThumbprint(await this.deviceKey.publicKeySpkiDer());
  }

  async listTickets(): Promise<{ tickets: Ticket[]; agentsOnline: boolean }> {
    const res = await this.signedRequest('GET', '/v1/sdk/tickets');
    const decoded = res.json as {
      tickets: Record<string, unknown>[];
      agentsOnline?: boolean;
    };
    return {
      tickets: decoded.tickets.map(ticketFromJson),
      // Seed for the "Active now" header; false on an older server.
      agentsOnline: decoded.agentsOnline ?? false,
    };
  }

  async getTicket(
    id: string,
    opts?: { sinceSeq?: number | null },
  ): Promise<{ ticket: Ticket; messages: Message[] }> {
    // With sinceSeq, ask only for rows newer than the last cached seq (R1's
    // `?since_seq=` cursor) — an O(gap) reconnect catch-up vs the full thread.
    const path =
      opts?.sinceSeq != null
        ? `/v1/sdk/tickets/${id}?since_seq=${opts.sinceSeq}`
        : `/v1/sdk/tickets/${id}`;
    const res = await this.signedRequest('GET', path);
    const decoded = res.json as {
      ticket: Record<string, unknown>;
      messages: Record<string, unknown>[];
    };
    return {
      ticket: ticketFromJson(decoded.ticket),
      messages: decoded.messages.map(messageFromJson),
    };
  }

  async createTicket(args: {
    type: TicketType;
    subject: string;
    body: string;
    clientContext?: Record<string, unknown> | null;
    attachmentIds?: string[];
  }): Promise<{ ticket: Ticket; message: Message }> {
    const body: Record<string, unknown> = {
      type: args.type,
      subject: args.subject,
      body: args.body,
    };
    if (args.clientContext != null) body.client_context = args.clientContext;
    if (args.attachmentIds != null && args.attachmentIds.length > 0) {
      body.attachmentIds = args.attachmentIds;
    }
    const res = await this.signedRequest('POST', '/v1/sdk/tickets', body);
    const decoded = res.json as {
      ticket: Record<string, unknown>;
      message: Record<string, unknown>;
    };
    return {
      ticket: ticketFromJson(decoded.ticket),
      message: messageFromJson(decoded.message),
    };
  }

  async sendMessage(
    ticketId: string,
    body: string,
    opts?: { clientId?: string; attachmentIds?: string[] },
  ): Promise<Message> {
    const payload: Record<string, unknown> = { body };
    if (opts?.clientId !== undefined) payload.clientId = opts.clientId;
    if (opts?.attachmentIds != null && opts.attachmentIds.length > 0) {
      payload.attachmentIds = opts.attachmentIds;
    }
    const res = await this.signedRequest('POST', `/v1/sdk/tickets/${ticketId}/messages`, payload);
    return messageFromJson((res.json as { message: Record<string, unknown> }).message);
  }

  /** Advance the server's end-user read pointer for `ticketId` (read receipts). */
  async markRead(ticketId: string): Promise<void> {
    await this.signedRequest('POST', `/v1/sdk/tickets/${ticketId}/read`);
  }

  /** Relay the end user's typing state to the agent dashboard (ephemeral). */
  async setTyping(ticketId: string, typing: boolean): Promise<void> {
    await this.signedRequest('POST', `/v1/sdk/tickets/${ticketId}/typing`, {
      typing,
    });
  }

  /**
   * Submit a CSAT rating: score 1=😔…5=😄 + optional private
   * comment. Returns the updated ticket so the impl can merge the cached rating
   * (and any resolved→closed advance) without a second round-trip.
   */
  async submitCsat(ticketId: string, score: number, opts?: { comment?: string }): Promise<Ticket> {
    const payload: Record<string, unknown> = { score };
    if (opts?.comment != null) payload.comment = opts.comment;
    const res = await this.signedRequest('POST', `/v1/sdk/tickets/${ticketId}/csat`, payload);
    return ticketFromJson((res.json as { ticket: Record<string, unknown> }).ticket);
  }

  /**
   * Client-driven liveness beat behind the dashboard's "active now" dot. Reads
   * back the app-level agent presence (`agentsOnline`) the server piggybacks on
   * the response — the self-correcting refresh for the conversation header's
   * "Active now" subtitle. Returns false on an older server.
   */
  async presenceHeartbeat(supportSurface?: SupportSurface): Promise<boolean> {
    const res = await this.signedRequest('POST', '/v1/sdk/presence/heartbeat', {
      ...(supportSurface == null ? {} : { supportSurface }),
    });
    return (res.json as { agentsOnline?: boolean }).agentsOnline ?? false;
  }

  /** Explicit best-effort "going away" so the dashboard dot clears at once. */
  async presenceGoodbye(): Promise<void> {
    await this.signedRequest('POST', '/v1/sdk/presence/goodbye');
  }

  // — Push ——————————————————————————————————

  /** Register (or refresh) this device's push token. Idempotent server-side. */
  async registerPushToken(token: string, opts?: { sdkVersion?: string }): Promise<void> {
    const payload: Record<string, unknown> = { token };
    if (opts?.sdkVersion != null) payload.sdkVersion = opts.sdkVersion;
    await this.signedRequest('POST', '/v1/sdk/devices/push-token', payload);
  }

  async setVisibleSupportSurface(surface: SupportSurface): Promise<void> {
    await this.signedRequest('PUT', '/v1/sdk/push/visibility', surface);
  }

  async clearVisibleSupportSurface(): Promise<void> {
    await this.signedRequest('DELETE', '/v1/sdk/push/visibility');
  }

  async acknowledgeVisibleDelivery(deliveryId: string): Promise<void> {
    if (this.deviceIdValue == null || deliveryId === '') return;
    await this.signedRequest('POST', '/v1/sdk/push/ack', {
      deliveryId,
      deviceId: this.deviceIdValue,
      identityEpoch: this.identityEpochValue,
    });
  }

  async resolvePushTarget(payload: ClarioPushPayload): Promise<ClarioPushTarget> {
    if (payload.deliveryId == null) return { kind: 'inbox' };
    const res = await this.signedRequest('POST', '/v1/sdk/push/resolve', {
      deliveryId: payload.deliveryId,
      deviceId: payload.deviceId,
      identityEpoch: payload.identityEpoch,
    });
    const target = res.json as { kind?: unknown; ticketId?: unknown };
    return target.kind === 'ticket' && typeof target.ticketId === 'string'
      ? { kind: 'ticket', ticketId: target.ticketId }
      : { kind: 'inbox' };
  }

  async getNotificationPreferences(): Promise<NotificationPreferences> {
    const res = await this.signedRequest('GET', '/v1/sdk/push/preferences');
    return notificationPreferencesFromJson(
      (res.json as { preferences: Record<string, unknown> }).preferences,
    );
  }

  /** Update preferences; only the fields passed change. `clearQuietHours` nulls
   *  both bounds explicitly. */
  async updateNotificationPreferences(p: {
    pushEnabled?: boolean;
    quietHoursStart?: string;
    quietHoursEnd?: string;
    clearQuietHours?: boolean;
    timezone?: string;
  }): Promise<NotificationPreferences> {
    const payload: Record<string, unknown> = {};
    if (p.pushEnabled !== undefined) payload.pushEnabled = p.pushEnabled;
    if (p.clearQuietHours) {
      payload.quietHoursStart = null;
      payload.quietHoursEnd = null;
    } else {
      if (p.quietHoursStart !== undefined) payload.quietHoursStart = p.quietHoursStart;
      if (p.quietHoursEnd !== undefined) payload.quietHoursEnd = p.quietHoursEnd;
    }
    if (p.timezone !== undefined) payload.timezone = p.timezone;
    const res = await this.signedRequest('PUT', '/v1/sdk/push/preferences', payload);
    return notificationPreferencesFromJson(
      (res.json as { preferences: Record<string, unknown> }).preferences,
    );
  }

  // — Feedback board (/v1/sdk/feedback/*) —————————————————————————————————

  async feedbackBoard(): Promise<FeedbackBoard> {
    const res = await this.signedRequest('GET', '/v1/sdk/feedback/board');
    return feedbackBoardFromJson(res.json as Record<string, unknown>);
  }

  async feedbackPosts(
    q: {
      sort?: string;
      status?: string;
      category?: string;
      search?: string;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<{ posts: FeedbackPost[]; hasMore: boolean }> {
    const params = new URLSearchParams({
      sort: q.sort ?? 'top',
      limit: String(q.limit ?? 20),
      offset: String(q.offset ?? 0),
    });
    if (q.status) params.set('status', q.status);
    if (q.category) params.set('category', q.category);
    if (q.search) params.set('search', q.search);
    const res = await this.signedRequest('GET', `/v1/sdk/feedback/posts?${params.toString()}`);
    const decoded = res.json as {
      posts: Record<string, unknown>[];
      hasMore?: boolean;
    };
    return {
      posts: decoded.posts.map(feedbackPostFromJson),
      hasMore: decoded.hasMore === true,
    };
  }

  async feedbackPost(id: string): Promise<FeedbackPostDetail> {
    const res = await this.signedRequest('GET', `/v1/sdk/feedback/posts/${id}`);
    return feedbackPostDetailFromJson(res.json as Record<string, unknown>);
  }

  async voteFeedback(id: string): Promise<{ voteCount: number | null; hasVoted: boolean }> {
    const res = await this.signedRequest('POST', `/v1/sdk/feedback/posts/${id}/vote`);
    const d = res.json as { voteCount: number | null; hasVoted?: boolean };
    return { voteCount: d.voteCount ?? null, hasVoted: d.hasVoted ?? true };
  }

  async unvoteFeedback(id: string): Promise<{ voteCount: number | null; hasVoted: boolean }> {
    const res = await this.signedRequest('DELETE', `/v1/sdk/feedback/posts/${id}/vote`);
    const d = res.json as { voteCount: number | null; hasVoted?: boolean };
    return { voteCount: d.voteCount ?? null, hasVoted: d.hasVoted ?? false };
  }

  async submitFeedbackPost(args: {
    title: string;
    body?: string;
    category?: string;
  }): Promise<FeedbackPostCreated> {
    const body: Record<string, unknown> = { title: args.title };
    if (args.body) body.body = args.body;
    if (args.category) body.category = args.category;
    const res = await this.signedRequest('POST', '/v1/sdk/feedback/posts', body);
    return feedbackPostCreatedFromJson(res.json as Record<string, unknown>);
  }

  async commentFeedback(id: string, body: string): Promise<FeedbackComment> {
    const res = await this.signedRequest('POST', `/v1/sdk/feedback/posts/${id}/comments`, { body });
    return feedbackCommentFromJson((res.json as { comment: Record<string, unknown> }).comment);
  }

  async earlyAccessFeedback(id: string): Promise<void> {
    await this.signedRequest('POST', `/v1/sdk/feedback/posts/${id}/early-access`);
  }

  async feedbackChangelog(): Promise<ChangelogEntry[]> {
    const res = await this.signedRequest('GET', '/v1/sdk/feedback/changelog');
    const decoded = res.json as { entries: Record<string, unknown>[] };
    return decoded.entries.map(changelogEntryFromJson);
  }

  // — Centrifugo realtime token broker ——————————————————————————————————

  /**
   * Mint a Centrifugo connection token for this device, plus the realtime
   * server URL and the single user-limited personal channel to subscribe to.
   * Returns `'disabled'` when the server reports realtime isn't enabled (503) —
   * the cue to fall back to SSE. Throws on auth refusal (revoked device) or
   * network, so the transport can latch fatal / go offline respectively.
   */
  async mintRealtimeToken(): Promise<{ token: string; url: string; channel: string } | 'disabled'> {
    try {
      const res = await this.signedRequest('POST', '/v1/sdk/realtime/token', {});
      const d = res.json as { token: string; url: string; channel: string };
      return { token: d.token, url: d.url, channel: d.channel };
    } catch (e) {
      if (
        e instanceof ClarioDeskError &&
        e.code === 'server' &&
        /realtime not enabled/i.test(e.message)
      ) {
        return 'disabled';
      }
      throw e;
    }
  }

  /** Mint the one-use, short-lived grant used as the sole SSE credential. */
  async mintRealtimeConnectGrant(): Promise<string> {
    const res = await this.signedRequest('POST', '/v1/sdk/realtime/connect-grant');
    return (res.json as { grant: string }).grant;
  }

  /**
   * Mint a subscription token for a ticket channel (R8 native presence). The
   * end-user gets one only for a ticket they own; being subscribed is what makes
   * them "present" in that conversation.
   */
  async mintTicketSubToken(ticketId: string): Promise<{ token: string; channel: string }> {
    const res = await this.signedRequest('POST', '/v1/sdk/realtime/subscribe', {
      ticketId,
    });
    const d = res.json as { token: string; channel: string };
    return { token: d.token, channel: d.channel };
  }

  // — Attachments (MESSAGE_ATTACHMENTS_PLAN §3.2/§3.4) ———————————————————

  /** Phase 1: mint a pending attachment row + the URL to PUT bytes to. `kind` is
   *  server-derived from `mime`; for video the uploadUrl is a Cloudflare Stream
   *  one-time endpoint, otherwise an R2 presigned PUT. The server signs
   *  ContentType + ContentLength, so the bytes must match mime/size. */
  async signAttachment(args: {
    mime: string;
    size: number;
    filename?: string;
    width?: number;
    height?: number;
  }): Promise<{
    attachmentId: string;
    uploadUrl: string;
    kind: AttachmentKind;
  }> {
    const payload: Record<string, unknown> = {
      mime: args.mime,
      size: args.size,
    };
    if (args.filename != null) payload.filename = args.filename;
    if (args.width != null) payload.width = args.width;
    if (args.height != null) payload.height = args.height;
    const res = await this.signedRequest('POST', '/v1/sdk/attachments/sign', payload);
    const d = res.json as {
      attachmentId: string;
      uploadUrl: string;
      kind?: string;
    };
    return {
      attachmentId: d.attachmentId,
      uploadUrl: d.uploadUrl,
      kind: (d.kind as AttachmentKind) ?? 'file',
    };
  }

  /** Re-presign a sent image/file attachment whose short-lived GET expired. */
  async refreshAttachmentUrl(id: string): Promise<Attachment> {
    const res = await this.signedRequest('GET', `/v1/sdk/attachments/${id}/url`);
    return attachmentFromJson((res.json as { attachment: Record<string, unknown> }).attachment);
  }

  /** Acknowledged, ordered device revocation. Local key material is retained
   * when the server does not commit, allowing the host to retry safely. */
  async revokeDevice(): Promise<void> {
    if (this.deviceIdValue == null) return;
    await this.serializeIdentityTransition(async () => {
      const seq = await this.reserveIdentityTransitionSequence();
      await this.signedRequest(
        'POST',
        '/v1/sdk/devices/revoke',
        { identityTransitionSeq: seq },
        true,
      );
    });
  }

  // — Internals ————————————————————————————————————————————————————————

  private static readonly GET_MAX_ATTEMPTS = 3; // 1 + 2 idempotent-GET retries.

  /** Build + sign + send, with a bounded transient-retry ladder for idempotent
   *  GETs (network / 5xx / 429) using short jittered backoff that honours a
   *  server `Retry-After` (F2/F3/F4). Writes are sent ONCE — the durable outbox
   *  + the server-side nonce idempotency cache is their retry path (§6). */
  private async signedRequest(
    method: string,
    path: string,
    body?: unknown,
    identityTransition = false,
  ): Promise<{ json: unknown; headers: Headers }> {
    const maxAttempts = method === 'GET' ? SignedClient.GET_MAX_ATTEMPTS : 1;
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        res = await this.attemptSigned(method, path, body, false, identityTransition);
      } catch (e) {
        if (
          e instanceof ClarioDeskError &&
          e.code === 'network' &&
          method === 'GET' &&
          attempt < maxAttempts
        ) {
          await new Promise<void>((r) => setTimeout(r, this.retryDelayMs(attempt, null)));
          continue;
        }
        throw e;
      }
      if (res.status >= 200 && res.status < 300) {
        await this.acceptResponseEpoch(res, identityTransition);
        return { json: await this.parseJson(res), headers: res.headers };
      }
      const retryable = res.status >= 500 || res.status === 429;
      if (retryable && method === 'GET' && attempt < maxAttempts) {
        await new Promise<void>((r) => setTimeout(r, this.retryDelayMs(attempt, res)));
        continue;
      }
      await this.observeIdentityConflict(res);
      throw await this.mapError(res);
    }
  }

  /** Backoff (ms) before the next idempotent GET retry — honours `Retry-After`
   *  (integer seconds), else short jittered exponential (~100ms·2^(n-1), ±25%). */
  private retryDelayMs(attempt: number, res: Response | null): number {
    const ra = res?.headers.get('retry-after');
    const secs = ra == null ? NaN : parseInt(ra.trim(), 10);
    if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 30000);
    const baseMs = Math.min(100 * 2 ** (attempt - 1), 4000);
    const jitter = baseMs * 0.25 * (Math.random() * 2 - 1);
    return Math.max(0, Math.min(Math.round(baseMs + jitter), 6000));
  }

  /** One signed attempt: build + sign + send (+ transparent `clock_skew` re-sign
   *  + 401 terminal mapping). Returns the raw Response for the loop to interpret
   *  (2xx / 5xx / 429 / other); throws only `network` on transport/timeout, or
   *  `unauthorized` / `unavailable` on a 401. */
  private async attemptSigned(
    method: string,
    path: string,
    body?: unknown,
    clockResynced = false,
    identityTransition = false,
  ): Promise<Response> {
    const deviceId = this.deviceIdValue;
    if (deviceId == null) {
      throw new ClarioDeskError(
        'not_initialized',
        `bootstrap() must complete before ${method} ${path}`,
      );
    }

    // Serialize once: the canonical hashes these exact bytes, so re-serializing
    // between sign and send would desync the server's reconstruction.
    const bodyStr = body == null ? '' : JSON.stringify(body);
    const bodyBytes = bodyStr === '' ? new Uint8Array(0) : utf8Encode(bodyStr);

    const ts = this.currentServerTimestamp().toString();
    const nonce = randomNonceBase64();
    const contentType = bodyBytes.length === 0 ? '' : 'application/json';
    const bodyHashHex = bodyBytes.length === 0 ? '' : sha256Hex(bodyBytes);

    const url = new URL(path, this.baseUrl);
    const pathAndQuery = url.pathname + url.search;

    const requestEpoch = this.identityEpochValue;
    const canonical = requestCanonicalV2({
      method,
      pathAndQuery,
      timestamp: ts,
      nonce,
      contentType,
      bodyHashHex,
      identityEpoch: identityTransition ? '' : String(requestEpoch),
    });
    const signature = await this.deviceKey.sign(canonical);

    const headers: Record<string, string> = {
      'X-ClarioDesk-Device': deviceId,
      'X-ClarioDesk-Timestamp': ts,
      'X-ClarioDesk-Nonce': nonce,
      'X-ClarioDesk-Signature': base64Encode(signature),
      'X-ClarioDesk-Signature-Version': '2',
      'X-ClarioDesk-SDK': `react-native/${SDK_VERSION}`,
      'X-ClarioDesk-Identity-Protocol': '1',
      Accept: 'application/json',
    };
    if (!identityTransition) {
      headers['X-ClarioDesk-Identity-Epoch'] = String(requestEpoch);
    }
    if (bodyBytes.length > 0) headers['Content-Type'] = contentType;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method,
        headers,
        signal: controller.signal,
        ...(bodyBytes.length > 0 ? { body: bodyStr } : {}),
      });
    } catch (e) {
      // A hung request that hit the timeout aborts → treat as a transient
      // network error (the durable outbox covers a write; a GET retries).
      throw new ClarioDeskError(
        'network',
        controller.signal.aborted
          ? `request timed out after ${this.requestTimeoutMs}ms`
          : ((e as Error).message ?? 'network error'),
      );
    } finally {
      clearTimeout(timer);
    }
    this.maybeUpdateClock(res.headers);

    if (res.status === 401) {
      const reason = res.headers.get('x-clariodesk-auth-error');
      // clock_skew: offset realigned above; one transparent re-sign recovers
      // (bounded — a persistent skew falls through to `unauthorized`).
      if (reason === 'clock_skew' && !clockResynced) {
        return this.attemptSigned(method, path, body, true, identityTransition);
      }
      // A terminal 401 body (§3: device_revoked / key_expired) maps to
      // `unavailable`; a generic/forgeable 401 stays `unauthorized`.
      const mapped = await this.mapError(res);
      if (mapped.code === 'unavailable') throw mapped;
      if (reason == null) throw mapped;
      throw new ClarioDeskError(
        'unauthorized',
        `device signature rejected (${reason ?? 'unknown'})`,
      );
    }
    // 2xx / 5xx / 429 / other → return raw; the retry/interpret loop decides.
    return res;
  }

  private async sendApiKey(
    method: string,
    path: string,
    body: unknown,
  ): Promise<{ json: unknown; headers: Headers }> {
    const url = new URL(path, this.baseUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method,
        headers: {
          Authorization: `ApiKey ${this.apiKey}`,
          Accept: 'application/json',
          'X-ClarioDesk-SDK': `react-native/${SDK_VERSION}`,
          ...(body != null ? { 'Content-Type': 'application/json' } : {}),
        },
        signal: controller.signal,
        ...(body != null ? { body: JSON.stringify(body) } : {}),
      });
    } catch (e) {
      // A hung bootstrap (cold-start blackhole / captive portal) aborts at the
      // total timeout — surface as a transient network error so bootstrap fails
      // cleanly and the SDK can re-probe on the next launch, instead of hanging.
      throw new ClarioDeskError(
        'network',
        controller.signal.aborted
          ? `request timed out after ${this.requestTimeoutMs}ms`
          : ((e as Error).message ?? 'network error'),
      );
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 200 && res.status < 300) {
      return { json: await this.parseJson(res), headers: res.headers };
    }
    throw await this.mapError(res);
  }

  private async parseJson(res: Response): Promise<unknown> {
    const text = await res.text();
    if (text === '') return {};
    try {
      return JSON.parse(text);
    } catch {
      // Captive-portal / proxy returned non-JSON on a 2xx (usually an HTML
      // login page) — fold into a transient network error (F6) so the outbox
      // keeps the write and the caller retries, instead of yielding `{}` and a
      // confusing downstream undefined (Flutter `_decodeJson` parity).
      throw new ClarioDeskError(
        'network',
        `malformed response (expected JSON, got ${text.length} bytes)`,
      );
    }
  }

  private async mapError(res: Response): Promise<ClarioDeskError> {
    let message = `HTTP ${res.status}`;
    let errorCode: string | undefined;
    try {
      const decoded = JSON.parse(await res.text());
      if (decoded && typeof decoded.error === 'string') {
        message = decoded.error;
        errorCode = decoded.error;
      }
    } catch {
      // Non-JSON body — keep the generic message.
    }
    // Terminal, server-declared end states (§3) — carved into one machine-
    // readable `unavailable` so the SDK quiet-fatals instead of hot-looping,
    // while the outbox preserves any queued write.
    if (
      errorCode === 'device_revoked' ||
      errorCode === 'key_expired' ||
      errorCode === 'app_suspended' ||
      errorCode === 'app_unavailable'
    ) {
      return new ClarioDeskError('unavailable', message);
    }
    // 401 on the signed path is handled in signedRequest (clock-skew retry).
    // This branch covers the API-key path (challenge/register) where a 401
    // means a bad/expired publishable key — surface it as unauthorized, not
    // unknown, so hosts can branch on it.
    const code =
      res.status === 400
        ? 'bad_request'
        : res.status === 401 || res.status === 403 || res.status === 426
          ? 'unauthorized'
          : res.status === 404
            ? 'not_found'
            : res.status === 429
              ? 'rate_limited'
              : res.status >= 500
                ? 'server'
                : 'unknown';
    return new ClarioDeskError(code, message);
  }

  private maybeUpdateClock(headers: Headers): void {
    const raw = headers.get('x-server-time');
    if (raw == null) return;
    const serverSec = Number.parseInt(raw, 10);
    if (Number.isNaN(serverSec)) return;
    this.clockOffsetSeconds = serverSec - Math.floor(Date.now() / 1000);
  }

  /** Drop in-memory state but leave the hardware key + stored deviceId. */
  clearInMemory(): void {
    this.deviceIdValue = null;
    this.attestationValue = null;
    this.clockOffsetSeconds = 0;
    this.identityEpochValue = 0;
    this.identityTransitionSeq = 0;
  }

  /** Hard reset: revoke server-side, wipe the local key + stored deviceId. */
  async wipeAll(): Promise<void> {
    await this.revokeDevice();
    this.clearInMemory();
    await this.storage.delete(STORED_DEVICE_ID_KEY);
    await this.storage.delete(IDENTITY_EPOCH_KEY);
    await this.storage.delete(IDENTITY_TRANSITION_SEQ_KEY);
    await this.deviceKey.delete();
  }

  private async serializeIdentityTransition<T>(operation: () => Promise<T>): Promise<T> {
    const predecessor = this.identityTransitionTail;
    let release!: () => void;
    this.identityTransitionTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await predecessor;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private async reserveIdentityTransitionSequence(): Promise<number> {
    const persisted = SignedClient.storedSafeInt(
      await this.storage.read(IDENTITY_TRANSITION_SEQ_KEY),
    );
    const floor = Math.max(persisted, this.identityTransitionSeq);
    if (floor >= MAX_SAFE_SEQUENCE) {
      throw new ClarioDeskError(
        'unavailable',
        'identity transition counter exhausted; acknowledged reset required',
      );
    }
    this.identityTransitionSeq = floor + 1;
    // Reserve before network I/O. Sequence gaps are safe; reuse is not.
    await this.storage.write(IDENTITY_TRANSITION_SEQ_KEY, String(this.identityTransitionSeq));
    return this.identityTransitionSeq;
  }

  private async acceptResponseEpoch(
    response: Response,
    identityTransition: boolean,
  ): Promise<void> {
    const raw = response.headers.get('x-clariodesk-identity-epoch');
    if (raw == null || raw === '') return;
    const epoch = Number(raw);
    if (!Number.isSafeInteger(epoch) || epoch < 0) return;
    if (!identityTransition && epoch !== this.identityEpochValue) {
      throw new ClarioDeskError('unauthorized', 'identity_epoch_stale');
    }
    if (identityTransition) {
      this.identityEpochValue = epoch;
      await this.storage.write(IDENTITY_EPOCH_KEY, String(epoch));
    }
  }

  private async observeIdentityConflict(response: Response): Promise<void> {
    if (response.status !== 409) return;
    try {
      const body = (await response.clone().json()) as Record<string, unknown>;
      const currentSeq = body.currentSeq;
      if (
        typeof currentSeq === 'number' &&
        Number.isSafeInteger(currentSeq) &&
        currentSeq > this.identityTransitionSeq
      ) {
        this.identityTransitionSeq = currentSeq;
      }
      const currentEpoch = body.currentEpoch;
      if (
        typeof currentEpoch === 'number' &&
        Number.isSafeInteger(currentEpoch) &&
        currentEpoch >= 0
      ) {
        this.identityEpochValue = currentEpoch;
      }
      await this.persistIdentityState();
    } catch {
      // Error mapping below remains the public failure path.
    }
  }

  private async persistIdentityState(): Promise<void> {
    await this.storage.write(IDENTITY_EPOCH_KEY, String(this.identityEpochValue));
    await this.storage.write(IDENTITY_TRANSITION_SEQ_KEY, String(this.identityTransitionSeq));
  }

  private static storedSafeInt(raw: string | null): number {
    const value = Number(raw ?? '0');
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }
}
