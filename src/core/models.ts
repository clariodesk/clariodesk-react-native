/**
 * Wire-level types mirroring the server's SDK payload shapes
 * and the Flutter SDK's `lib/src/models.dart` 1:1. Admin-only fields (`appId`,
 * `endUserId`, `agentUserId`) are stripped on the server and have no
 * counterpart here by design.
 *
 * Dates arrive as ISO-8601 strings on the wire; we keep them as `Date` on the
 * public surface (parsed in the `*FromJson` helpers) to match Flutter's
 * `DateTime`-typed models. Parsing is deliberately tolerant — unknown enum
 * values and absent fields fall back to safe defaults so a newer server can add
 * fields without breaking an older SDK.
 */

export type TicketType = 'ticket' | 'bug' | 'unknown';
export type TicketStatus = 'open' | 'pending' | 'resolved' | 'closed' | 'unknown';
export type MessageAuthor = 'end_user' | 'agent' | 'system' | 'ai' | 'unknown';

/**
 * Server-derived discriminator the bubble and viewer switch on. The wire also
 * carries legacy `screenshot`/`log` values which collapse to `file`.
 */
export type AttachmentKind = 'image' | 'video' | 'file' | 'unknown';

/**
 * App-wide realtime connection health (mirrors Flutter `ClarioDeskConnectionState`).
 * One realtime connection exists per app process, so this is global, not
 * per-conversation. `fatal` is latched — the device was revoked and the host
 * must call `reset()`.
 */
export type ClarioDeskConnectionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'fatal';

/**
 * Per-conversation sync lifecycle (mirrors Flutter `ConversationSyncState`).
 * Distinct from `ClarioDeskConnectionState`: a connected socket doesn't mean a
 * given thread is caught up.
 */
export type ConversationSyncState =
  | 'loading'
  | 'live'
  | 'recovering'
  | 'catchingUp'
  | 'stale'
  | 'error';

/**
 * One file/photo/video on a `Message`. Mirrors the API's `AttachmentPayload`.
 * image/file carry a short-lived presigned R2 GET (`url` + `urlExpiresAt`,
 * refreshable); video carries the Cloudflare Stream fields
 * (`playbackUrl`/`posterUrl`/`processingStatus`).
 *
 * Local-only optimistic stubs (set while an outgoing attachment uploads) use
 * `localPath` for an instant on-device preview and leave the network URLs null
 * until the server payload replaces the whole message via `clientId`.
 */
export interface Attachment {
  readonly id: string;
  readonly kind: AttachmentKind;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly filename: string | null;
  readonly width: number | null;
  readonly height: number | null;
  /**
   * image/file: presigned R2 GET URL (or a local file uri on an optimistic
   * stub — see `localPath` / `isLocalAttachment`).
   */
  readonly url: string | null;
  readonly urlExpiresAt: Date | null;
  /** video (Cloudflare Stream). */
  readonly playbackUrl: string | null;
  readonly posterUrl: string | null;
  /** uploading | processing | ready | failed */
  readonly processingStatus: string | null;
  /**
   * Set only on a locally-constructed optimistic stub: the on-device uri of the
   * file being uploaded, so the bubble can render it before the upload
   * completes. Never present on a wire payload.
   */
  readonly localPath: string | null;
  /**
   * On-device uri carried forward onto the *server* attachment when an
   * optimistic send reconciles. Unlike `localPath` this does NOT flip
   * `isLocalAttachment` — it's a render-only hint so the media tile keeps
   * painting the local image under the freshly-presigned network image while
   * that downloads, killing the blank-then-reappear flicker. Never on the wire.
   */
  readonly localPreviewPath: string | null;
}

/** True for a locally-constructed optimistic stub (mirrors Flutter `isLocal`). */
export function isLocalAttachment(a: Attachment): boolean {
  return a.localPath != null;
}

/**
 * True once the presigned GET is within a minute of expiry — the bubble
 * refreshes via `refreshAttachmentUrl` on an image-load error or when stale.
 * Mirrors Flutter `Attachment.urlStale`.
 */
export function isAttachmentUrlStale(a: Attachment, now: Date = new Date()): boolean {
  if (a.urlExpiresAt == null) return false;
  return now.getTime() > a.urlExpiresAt.getTime() - 60_000;
}

/** Video transcode finished and a playback URL is available. */
export function isVideoReady(a: Attachment): boolean {
  return a.kind === 'video' && a.processingStatus === 'ready';
}

/**
 * A file the host has picked and handed to `ClarioDesk.sendMessage` /
 * `createTicket` to attach. The SDK reads its bytes, uploads them (sign →
 * direct PUT / Stream), and binds the resulting id when the message is sent.
 *
 * Images should already be normalized by the picker (JPEG, ≤2048px, EXIF
 * stripped), so `mime` is typically `image/jpeg`.
 */
export interface OutgoingAttachment {
  /** On-device uri/path of the file. */
  readonly uri: string;
  readonly mime: string;
  readonly kind: AttachmentKind;
  readonly filename?: string;
  readonly width?: number;
  readonly height?: number;
  /** Byte size when the host knows it (video/file); images are measured after
   *  the SDK normalizes them to JPEG. */
  readonly sizeBytes?: number;
}

/**
 * Build the local optimistic `Attachment` the bubble renders until the server
 * payload replaces the message. Images expose `localPath` for an instant
 * preview; video shows an `uploading` placeholder.
 */
export function outgoingAttachmentStub(localId: string, att: OutgoingAttachment): Attachment {
  return {
    id: localId,
    kind: att.kind,
    mimeType: att.mime,
    sizeBytes: att.sizeBytes ?? 0,
    filename: att.filename ?? null,
    width: att.width ?? null,
    height: att.height ?? null,
    url: null,
    urlExpiresAt: null,
    playbackUrl: null,
    posterUrl: null,
    processingStatus: att.kind === 'video' ? 'uploading' : null,
    localPath: att.kind === 'image' ? att.uri : null,
    localPreviewPath: null,
  };
}

export interface Ticket {
  readonly id: string;
  readonly type: TicketType;
  readonly subject: string;
  readonly status: TicketStatus;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly lastMessageAt: Date;
  /**
   * Denormalized one-line preview of the newest message — the chat-style "last
   * message" line under the conversation title in the inbox. Null on older
   * payloads (the row falls back to `subject`). Pairs with `lastMessageAuthor`
   * to render "You: …" for the customer's own message.
   */
  readonly lastMessagePreview: string | null;
  /** Who sent the message `lastMessagePreview` summarizes. `end_user` ⇒ "You:". */
  readonly lastMessageAuthor: MessageAuthor | null;
  /**
   * Team-level read pointer — when support last read this thread. Null until
   * first read. Used by `readStateOf` to mark the end-user's own messages as
   * "read". Not per-agent by design (one unified "support" identity).
   */
  readonly lastReadAt: Date | null;
  /**
   * True when support has the latest word and the customer hasn't read it yet —
   * i.e. it's the customer's turn. Server-computed, refreshed on every merge.
   * Defaults false for older payloads.
   */
  readonly hasUnreadReply: boolean;
  /**
   * Customer satisfaction: 1=😔 2=😕 3=😐 4=🙂 5=😄. Null
   * until rated. `csatComment` is the optional private feedback; `csatRatedAt`
   * is when they rated. Refreshed on every ticket merge.
   */
  readonly csatScore: number | null;
  readonly csatComment: string | null;
  readonly csatRatedAt: Date | null;
}

/** Whether this customer has rated the conversation (the CSAT prompt hides once true). */
export function hasCsat(t: Ticket): boolean {
  return t.csatScore != null;
}

export interface Message {
  readonly id: string;
  /**
   * Server-assigned total order within a thread (`bigserial`). Lets the SDK
   * request an O(gap) catch-up via `?since_seq=` after a reconnect. Null on
   * locally-constructed optimistic sends and on older payloads.
   */
  readonly seq: number | null;
  readonly ticketId: string;
  readonly authorType: MessageAuthor;
  /**
   * Display name of the author when the server can resolve one — typically the
   * agent's name on a dashboard reply. Null for end-user/system/ai messages.
   */
  readonly authorName: string | null;
  /**
   * Opaque correlation token the SDK supplied when sending. Echoed by the
   * server on both the HTTP response and the SSE fan-out so an optimistic
   * message can be reconciled with its server-confirmed row regardless of which
   * arrives first. Null on messages read back from a fetch and on agent/system
   * messages.
   */
  readonly clientId: string | null;
  readonly body: string;
  readonly createdAt: Date;
  /**
   * Photos/videos/files on this message. Always present (`[]` default);
   * populated from the wire `attachments[]`, or with local optimistic stubs
   * while an outgoing send's files upload.
   */
  readonly attachments: readonly Attachment[];
  /**
   * True only for locally-constructed optimistic sends not yet confirmed by the
   * server. Never set from wire payloads. Hosts can render a subtle "sending…"
   * affordance when this is true.
   */
  readonly pending: boolean;
  /**
   * True when an optimistic send threw before the server confirmed it. Like
   * `pending`, this is local-only — wire payloads always land with
   * `failed: false`. Mutually exclusive with `pending`. Hosts render a
   * tap-to-retry affordance and pass the message back to `retryMessage()`.
   */
  readonly failed: boolean;
}

/**
 * Delivery state of an end-user's own outgoing message, for status-tick
 * rendering. A failed send is signalled separately by `Message.failed`; this
 * covers the success path only. Mirrors Flutter `MessageReadState`.
 */
export type MessageReadState = 'sending' | 'sent' | 'read';

/**
 * Derives the `MessageReadState` of `m` within `t`. Meaningful only for the
 * end-user's own messages; callers gate on author/`failed` first. Ported
 * verbatim from Flutter `readStateOf`.
 */
export function readStateOf(m: Message, t: Ticket): MessageReadState {
  if (m.pending) return 'sending';
  const readAt = t.lastReadAt;
  if (readAt != null && m.createdAt.getTime() <= readAt.getTime()) {
    return 'read';
  }
  return 'sent';
}

// — Wire parsing ————————————————————————————————————————————————————————

const TICKET_TYPES: ReadonlySet<string> = new Set(['ticket', 'bug']);
const TICKET_STATUSES: ReadonlySet<string> = new Set(['open', 'pending', 'resolved', 'closed']);
const MESSAGE_AUTHORS: ReadonlySet<string> = new Set(['end_user', 'agent', 'system', 'ai']);

function ticketType(s: unknown): TicketType {
  return TICKET_TYPES.has(s as string) ? (s as TicketType) : 'unknown';
}

function ticketStatus(s: unknown): TicketStatus {
  return TICKET_STATUSES.has(s as string) ? (s as TicketStatus) : 'unknown';
}

function messageAuthor(s: unknown): MessageAuthor {
  return MESSAGE_AUTHORS.has(s as string) ? (s as MessageAuthor) : 'unknown';
}

function attachmentKind(s: unknown): AttachmentKind {
  if (s === 'image' || s === 'video' || s === 'file') return s;
  // Known legacy wire values retain their established generic-file behavior.
  if (s === 'screenshot' || s === 'log') return 'file';
  return 'unknown';
}

/** Tolerant int: accepts number or numeric string, else null. */
function intOrNull(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  }
  return null;
}

function dateOrNull(v: unknown): Date | null {
  return typeof v === 'string' && v !== '' ? new Date(v) : null;
}

export function attachmentFromJson(json: Record<string, unknown>): Attachment {
  return {
    id: json.id as string,
    kind: attachmentKind(json.kind),
    mimeType: (json.mimeType as string) ?? 'application/octet-stream',
    sizeBytes: intOrNull(json.sizeBytes) ?? 0,
    filename: (json.filename as string | null) ?? null,
    width: intOrNull(json.width),
    height: intOrNull(json.height),
    url: (json.url as string | null) ?? null,
    urlExpiresAt: dateOrNull(json.urlExpiresAt),
    playbackUrl: (json.playbackUrl as string | null) ?? null,
    posterUrl: (json.posterUrl as string | null) ?? null,
    processingStatus: (json.processingStatus as string | null) ?? null,
    localPath: null,
    localPreviewPath: null,
  };
}

export function ticketFromJson(json: Record<string, unknown>): Ticket {
  return {
    id: json.id as string,
    type: ticketType(json.type),
    subject: json.subject as string,
    status: ticketStatus(json.status),
    createdAt: new Date(json.createdAt as string),
    updatedAt: new Date(json.updatedAt as string),
    lastMessageAt: new Date(json.lastMessageAt as string),
    lastMessagePreview: (json.lastMessagePreview as string | null) ?? null,
    lastMessageAuthor:
      json.lastMessageAuthor == null ? null : messageAuthor(json.lastMessageAuthor),
    lastReadAt: dateOrNull(json.lastReadAt),
    hasUnreadReply: json.hasUnreadReply === true,
    csatScore: intOrNull(json.csatScore),
    csatComment: (json.csatComment as string | null) ?? null,
    csatRatedAt: dateOrNull(json.csatRatedAt),
  };
}

export function messageFromJson(json: Record<string, unknown>): Message {
  const rawAttachments = json.attachments;
  return {
    id: json.id as string,
    // `seq` is an int on the wire; tolerate num/string/absent for older payloads.
    seq: intOrNull(json.seq),
    ticketId: json.ticketId as string,
    authorType: messageAuthor(json.authorType),
    authorName: (json.authorName as string | null) ?? null,
    clientId: (json.clientId as string | null) ?? null,
    body: json.body as string,
    createdAt: new Date(json.createdAt as string),
    attachments: Array.isArray(rawAttachments)
      ? rawAttachments.map((a) => attachmentFromJson(a as Record<string, unknown>))
      : [],
    // pending/failed are local-only — the wire shape never carries them.
    pending: false,
    failed: false,
  };
}
