import type { ClarioDeskConnectionState } from '../models';
import { SseClient, type XhrFactory } from '../sse-client';
import type { DeviceKey } from '../../device-key';
import type { RealtimeTransport, RealtimeTransportCallbacks } from './transport';

export interface SseTransportOptions {
  endpoint: string;
  grantProvider?: () => Promise<string>;
  deviceIdProvider: () => Promise<string | null>;
  deviceKey: DeviceKey;
  serverTimestamp: () => number;
  xhrFactory?: XhrFactory;
  readTimeoutMs?: number;
  callbacks: RealtimeTransportCallbacks;
}

/**
 * SSE implementation of `RealtimeTransport`. Wraps the raw `SseClient` and maps
 * its connect / open / close / backoff lifecycle onto the 5-state
 * `ClarioDeskConnectionState`. SSE replays no history and has no per-channel
 * presence, so `onRecovered` never fires and `joinTicket`/`leaveTicket` are
 * no-ops — viewing presence rides the presence heartbeat instead.
 */
export class SseTransport implements RealtimeTransport {
  private readonly cb: RealtimeTransportCallbacks;
  private readonly sse: SseClient;
  private everConnected = false;
  /** Latched on a revoked-device 401 so later non-fatal transitions can't
   *  downgrade `fatal` back to `reconnecting`. Mirrors Flutter's `_fatal`. */
  private fatalLatched = false;
  private lastState: ClarioDeskConnectionState | null = null;

  constructor(opts: SseTransportOptions) {
    this.cb = opts.callbacks;
    this.sse = new SseClient({
      endpoint: opts.endpoint,
      grantProvider: opts.grantProvider,
      deviceIdProvider: opts.deviceIdProvider,
      deviceKey: opts.deviceKey,
      serverTimestamp: opts.serverTimestamp,
      xhrFactory: opts.xhrFactory,
      readTimeoutMs: opts.readTimeoutMs,
      onEvent: (data) => this.cb.onEvent(data),
      onReconnect: () => this.cb.onReconnect(),
      onServerTime: (s) => this.cb.onServerTime(s),
      onOpen: () => this.onOpen(),
      onClose: () => this.onClose(),
      onFatal: () => this.onFatal(),
    });
  }

  async start(): Promise<void> {
    this.emit('connecting');
    await this.sse.start();
  }

  /** De-duped state emission — the SSE loop can produce repeated identical
   *  phases (e.g. successive failed attempts) that the engine shouldn't see.
   *  Once `fatal` is latched, non-fatal transitions are suppressed. */
  private emit(state: ClarioDeskConnectionState): void {
    if (this.fatalLatched && state !== 'fatal') return;
    if (this.lastState === state) return;
    this.lastState = state;
    this.cb.onConnectionState(state);
  }

  stop(): Promise<void> {
    return this.sse.stop();
  }

  wake(): boolean {
    return this.sse.wake();
  }

  // SSE has no per-channel presence — these are intentional no-ops.
  async joinTicket(): Promise<void> {}
  async leaveTicket(): Promise<void> {}

  private onOpen(): void {
    this.everConnected = true;
    this.emit('connected');
  }

  private onClose(): void {
    // SSE keeps retrying, so a drop reads as `reconnecting` (once we've been
    // connected) or still `connecting` (first handshake) — never `disconnected`.
    // Flutter parity: `disconnected` is reserved for the connectivity listener
    // detecting no network, not for the SSE loop's own retry failures, so a
    // long outage on SSE stays `reconnecting`.
    this.emit(this.everConnected ? 'reconnecting' : 'connecting');
  }

  private onFatal(): void {
    this.fatalLatched = true;
    this.emit('fatal');
  }
}
