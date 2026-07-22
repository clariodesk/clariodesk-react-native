import { ClarioDeskError } from '../errors';
import type { ClarioDeskConnectionState } from '../models';
import type { SignedClient } from '../signed-client';
import type { RealtimeTransport, RealtimeTransportCallbacks } from './transport';

// Minimal structural subset of the `centrifuge` (centrifuge-js) API we use, so
// the transport doesn't hard-depend on the package's types and a fake client
// can be injected in tests. All `centrifuge` usage is confined to this file —
// (single-maintainer dependency risk), and keeping it
// behind the RealtimeTransport seam means swapping it later touches one class.
export interface CentrifugeEventCtx {
  code?: number;
  data?: unknown;
  recovered?: boolean;
}
export interface CentrifugeSubscriptionLike {
  on(event: string, handler: (ctx: CentrifugeEventCtx) => void): void;
  subscribe(): void;
  unsubscribe(): void;
}
export interface CentrifugeClientLike {
  on(event: string, handler: (ctx: CentrifugeEventCtx) => void): void;
  newSubscription(
    channel: string,
    opts?: { getToken?: (ctx: { channel: string }) => Promise<string> }
  ): CentrifugeSubscriptionLike;
  removeSubscription(sub: CentrifugeSubscriptionLike): void;
  connect(): void;
  disconnect(): void;
}
export interface CentrifugeClientConfig {
  getToken: () => Promise<string>;
  minReconnectDelay: number;
  maxReconnectDelay: number;
}
/** Injection seam: creates a client + the UnauthorizedError to throw in getToken. */
export interface CentrifugeFactory {
  createClient(url: string, config: CentrifugeClientConfig): CentrifugeClientLike;
  UnauthorizedError: new (message?: string) => Error;
}

/** Load the real `centrifuge` package, or null if it isn't installed. */
export function defaultCentrifugeFactory(): CentrifugeFactory | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('centrifuge') as {
      Centrifuge: new (url: string, config: CentrifugeClientConfig) => CentrifugeClientLike;
      UnauthorizedError: new (message?: string) => Error;
    };
    return {
      createClient: (url, config) => new mod.Centrifuge(url, config),
      UnauthorizedError: mod.UnauthorizedError,
    };
  } catch {
    return null;
  }
}

export interface CentrifugoTransportOptions {
  api: SignedClient;
  callbacks: RealtimeTransportCallbacks;
  /** Test seam; defaults to loading the real `centrifuge` package. */
  factory?: CentrifugeFactory | null;
}

const WS_UNAUTHORIZED_CODE = 1; // centrifuge-js disconnect code for unauthorized.
const MIN_RECONNECT_DELAY_MS = 300;
const MAX_RECONNECT_DELAY_MS = 30_000;

/**
 * Centrifugo implementation of RealtimeTransport, selected by
 * `experimentalCentrifugo` at init. `centrifuge-js` owns the reconnect loop, so
 * `wake()` is a no-op; the backend dual-publishes the SAME JSON envelope to
 * Centrifugo that the SSE stream sends, so `onEvent` feeds the unchanged event
 * handler. When the server reports realtime isn't enabled (503), it fires
 * `onUnavailable` so the engine can fall back to SSE for the session.
 */
export class CentrifugoTransport implements RealtimeTransport {
  private readonly api: SignedClient;
  private readonly cb: RealtimeTransportCallbacks;
  private readonly factory: CentrifugeFactory | null;

  private client: CentrifugeClientLike | null = null;
  private stopped = false;
  private fatal = false;
  private lastState: ClarioDeskConnectionState | null = null;
  private hasConnectedBefore = false;
  private hasSubscribedBefore = false;
  private readonly wantedTickets = new Set<string>();
  private readonly ticketSubs = new Map<string, CentrifugeSubscriptionLike>();
  private doneResolve: (() => void) | null = null;

  constructor(opts: CentrifugoTransportOptions) {
    this.api = opts.api;
    this.cb = opts.callbacks;
    this.factory = opts.factory === undefined ? defaultCentrifugeFactory() : opts.factory;
  }

  async start(): Promise<void> {
    if (this.stopped) return;
    this.emit('connecting');

    const factory = this.factory;
    if (factory == null) {
      // `centrifuge` isn't installed → let the engine use SSE.
      this.cb.onUnavailable?.();
      return;
    }

    let initial: { token: string; url: string; channel: string } | 'disabled';
    try {
      initial = await this.api.mintRealtimeToken();
    } catch (e) {
      // Auth refusal = revoked device → fatal. Anything else (network) → offline;
      // the lifecycle retries on the next resume.
      this.emit(isAuthRefusal(e) ? 'fatal' : 'disconnected');
      return;
    }
    if (initial === 'disabled') {
      this.cb.onUnavailable?.();
      return;
    }
    if (this.stopped) return;

    const client = factory.createClient(toWebSocketUrl(initial.url), {
      // Re-mint per (re)connect so an expired token never wedges the connection.
      getToken: async () => {
        let t: { token: string; url: string; channel: string } | 'disabled';
        try {
          t = await this.api.mintRealtimeToken();
        } catch (e) {
          if (isAuthRefusal(e)) {
            this.emit('fatal');
            void this.stop();
            throw new factory.UnauthorizedError('device revoked');
          }
          throw e;
        }
        if (t === 'disabled') throw new factory.UnauthorizedError('realtime disabled');
        return t.token;
      },
      minReconnectDelay: MIN_RECONNECT_DELAY_MS,
      maxReconnectDelay: MAX_RECONNECT_DELAY_MS,
    });
    this.client = client;

    client.on('connecting', () => {
      // connecting after a prior connect = a transient drop; before it = the
      // first handshake still in flight.
      this.emit(this.hasConnectedBefore ? 'reconnecting' : 'connecting');
    });
    client.on('connected', () => {
      this.emit('connected');
      this.hasConnectedBefore = true;
      // Join any conversation opened before the client was ready.
      for (const t of this.wantedTickets) {
        if (!this.ticketSubs.has(t)) void this.ensureTicketSub(t);
      }
    });
    client.on('disconnected', (ctx) => {
      this.emit(ctx.code === WS_UNAUTHORIZED_CODE ? 'fatal' : 'disconnected');
    });

    const sub = client.newSubscription(initial.channel);
    sub.on('publication', (ctx) => {
      try {
        // centrifuge-js decodes JSON to a value; re-stringify so onEvent gets
        // the same raw-JSON envelope the SSE `data:` line carries.
        this.cb.onEvent(JSON.stringify(ctx.data));
      } catch {
        // Don't let a decode/handler exception kill the connection.
      }
    });
    sub.on('subscribed', (ctx) => {
      // §12 recovery fork. The first subscribe is covered by the prime fetch, so
      // only a RE-subscribe (after a drop) triggers catch-up: recovered → the
      // gap was replayed from history (no REST); not recovered → REST since_seq.
      if (this.hasSubscribedBefore) {
        try {
          if (ctx.recovered) this.cb.onRecovered();
          else this.cb.onReconnect();
        } catch {
          // Fire-and-forget.
        }
      }
      this.hasSubscribedBefore = true;
    });

    sub.subscribe();
    try {
      client.connect();
    } catch {
      // Initial connect failed; centrifuge-js retries internally. Stay pending.
    }

    await new Promise<void>((resolve) => {
      this.doneResolve = resolve;
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.ticketSubs.clear();
    this.wantedTickets.clear();
    const client = this.client;
    this.client = null;
    if (client != null) {
      try {
        client.disconnect();
      } catch {
        // Best-effort teardown.
      }
    }
    if (this.doneResolve != null) {
      this.doneResolve();
      this.doneResolve = null;
    }
  }

  // centrifuge-js owns its reconnect loop + WS ping/pong dead-socket detection,
  // so there's no backoff for us to short-circuit.
  wake(): boolean {
    return false;
  }

  async joinTicket(ticketId: string): Promise<void> {
    this.wantedTickets.add(ticketId);
    await this.ensureTicketSub(ticketId);
  }

  async leaveTicket(ticketId: string): Promise<void> {
    this.wantedTickets.delete(ticketId);
    const sub = this.ticketSubs.get(ticketId);
    if (sub == null) return;
    this.ticketSubs.delete(ticketId);
    try {
      sub.unsubscribe();
      this.client?.removeSubscription(sub);
    } catch {
      // Best-effort teardown.
    }
  }

  private async ensureTicketSub(ticketId: string): Promise<void> {
    const client = this.client;
    if (client == null || this.stopped || this.ticketSubs.has(ticketId)) return;
    let channel: string;
    try {
      channel = (await this.api.mintTicketSubToken(ticketId)).channel;
    } catch {
      return; // not owned / revoked / offline — presence is best-effort.
    }
    if (
      this.stopped ||
      !this.wantedTickets.has(ticketId) ||
      this.ticketSubs.has(ticketId)
    ) {
      return;
    }
    const sub = client.newSubscription(channel, {
      getToken: async () => (await this.api.mintTicketSubToken(ticketId)).token,
    });
    this.ticketSubs.set(ticketId, sub);
    sub.subscribe();
  }

  /** De-duped, fatal-latched state emission (mirrors the SSE transport). */
  private emit(state: ClarioDeskConnectionState): void {
    // centrifuge-js can fire `connecting`/`disconnected` after `disconnect()`;
    // the structural client interface exposes no listener removal, so we drop
    // post-stop emissions here instead (Flutter cancels its stream subs first).
    if (this.stopped) return;
    if (this.fatal && state !== 'fatal') return;
    if (state === this.lastState) return;
    if (state === 'fatal') this.fatal = true;
    this.lastState = state;
    try {
      this.cb.onConnectionState(state);
    } catch {
      // Never let a host handler kill the connection.
    }
  }
}

function isAuthRefusal(e: unknown): boolean {
  return e instanceof ClarioDeskError && e.code === 'unauthorized';
}

/** Token broker returns the HTTP API base; the client needs the WS endpoint. */
function toWebSocketUrl(httpUrl: string): string {
  const u = new URL(httpUrl);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = '/connection/websocket';
  return u.toString();
}
