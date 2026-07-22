import type { ClarioDeskConnectionState } from '../models';

/**
 * Transport-agnostic seam for the SDK's realtime connection. The SSE client
 * implements it today (`sse-transport.ts`); the Centrifugo transport
 * (Slice F) is the swap target selected by a flag at `init`. Keeping the
 * realtime layer behind this one interface means the SDK's public surface
 * never sees the concrete transport — replacing the underlying client later
 * touches exactly one class. Direct port of the Flutter `RealtimeTransport`.
 *
 * Both transports normalize at this boundary: the engine never sees a
 * transport's own state enum or event shape — it gets a single 5-state
 * `ClarioDeskConnectionState` and a raw JSON event envelope.
 */
export interface RealtimeTransportCallbacks {
  /** A realtime event payload (raw JSON string), identical across transports. */
  onEvent(rawJson: string): void;
  /**
   * Reconnected on a transport that does NOT replay history (SSE) → the engine
   * REST-pulls to fill the gap.
   */
  onReconnect(): void;
  /**
   * The transport replayed the gap from history on resubscribe (Centrifugo
   * `recovered: true`) → the missed events already merged, no REST pull needed.
   */
  onRecovered(): void;
  /** Mapped app-wide connection state on each transition. */
  onConnectionState(state: ClarioDeskConnectionState): void;
  /** `X-Server-Time` learned from the stream handshake (clock sync). */
  onServerTime(serverTimeSeconds: number): void;
  /**
   * The realtime tier reported it isn't enabled (Centrifugo 503) → the engine
   * should fall back to SSE for this session. Only the Centrifugo transport
   * fires it; SSE never does.
   */
  onUnavailable?(): void;
}

export interface RealtimeTransport {
  /**
   * Begins connecting and stays connected, reconnecting as needed. The returned
   * promise resolves only once the transport has fully wound down (after
   * `stop()`); callers fire-and-forget. Never throws upward.
   */
  start(): Promise<void>;

  /** Tears the connection down. Safe to call more than once. */
  stop(): Promise<void>;

  /**
   * Nudge the transport to re-establish NOW (connectivity returned / app
   * resumed): skip any backoff wait and drop a silently-dead socket. Returns
   * true when it acted, false when it judged the connection healthy. No-op
   * (false) on transports that own their reconnect timing (Centrifugo).
   */
  wake(): boolean;

  /**
   * Mark the end-user as "viewing" `ticketId` by joining its realtime channel
   * (R8 presence). No-op on transports without per-channel presence (SSE).
   * Best-effort — never throws.
   */
  joinTicket(ticketId: string): Promise<void>;

  /** Leave `ticketId`'s channel when the conversation is no longer open. */
  leaveTicket(ticketId: string): Promise<void>;
}
