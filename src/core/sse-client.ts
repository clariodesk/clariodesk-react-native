import { base64Encode } from './bytes';
import { requestCanonical } from './canonical';
import { SDK_VERSION } from './client-context';
import { randomNonceBase64 } from './rng';
import { SseEventParser } from './sse-parser';
import type { DeviceKey } from '../device-key';

/** Minimal structural subset of XMLHttpRequest we depend on (testable). */
export interface MinimalXhr {
  open(method: string, url: string): void;
  setRequestHeader(name: string, value: string): void;
  send(): void;
  abort(): void;
  getResponseHeader(name: string): string | null;
  readyState: number;
  status: number;
  responseText: string;
  onreadystatechange: (() => void) | null;
  onerror: (() => void) | null;
}

export type XhrFactory = () => MinimalXhr;

export interface SseClientOptions {
  endpoint: string;
  /** Production identity-v1 path: mint a fresh one-time credential per connect. */
  grantProvider?: () => Promise<string>;
  deviceIdProvider: () => Promise<string | null>;
  deviceKey: DeviceKey;
  /** Current `localTime + offset` in unix seconds, shared with the REST path. */
  serverTimestamp: () => number;
  onEvent: (data: string) => void;
  onReconnect?: () => void;
  onServerTime?: (serverTimeSeconds: number) => void;
  /** Fired when a handshake confirms (HTTP 200) — the stream is live. */
  onOpen?: () => void;
  /** Fired when a live/in-flight attempt ends while the loop keeps retrying. */
  onClose?: () => void;
  /**
   * Fired when a handshake is permanently refused — a 401 carrying
   * `X-ClarioDesk-Auth-Error: invalid_device` (the device row was revoked).
   * Terminal: the host must reset(). The loop keeps retrying (a generic 401 is
   * `clock_skew` and recovers), but the transport latches `fatal` so the UI
   * shows "Session ended" instead of "Reconnecting…".
   */
  onFatal?: () => void;
  xhrFactory?: XhrFactory;
  /**
   * Force a reconnect when no bytes (not even a keepalive `ping`) arrive for
   * this long — the socket has silently died (OS freeze, NAT rebind, network
   * switch). Default 40s (comfortably over the server's keepalive cadence).
   */
  readTimeoutMs?: number;
}

/**
 * Mobile EventSource clone. The browser's `EventSource` handles reconnect,
 * Last-Event-ID replay and ping filtering for free; RN/Hermes has no streaming
 * `fetch`, so we drive it over XHR (incremental `responseText`) and re-sign
 * every handshake ourselves — react-native-sse can't, because our per-request
 * signature embeds a single-use nonce + 60s-windowed timestamp that a library
 * reconnect would replay stale. Direct port of the Flutter SDK's `SseClient`.
 *
 * Reconnect policy: exponential backoff 1s → 2s → 4s → 8s, capped at 15s; reset
 * to 1s on every dispatched non-ping event. A read watchdog force-reconnects a
 * silently-dead socket; `wake()` drops a held socket and reconnects now.
 */
export class SseClient {
  private readonly opts: SseClientOptions;
  private readonly xhrFactory: XhrFactory;
  private readonly parser = new SseEventParser();
  private readonly readTimeoutMs: number;

  private stopped = false;
  private hasConnectedBefore = false;
  private backoffSeconds = 1;
  private activeXhr: MinimalXhr | null = null;
  /** True only between a confirmed 200 handshake and that attempt ending — so
   *  `wake()` can tell a live stream from one still handshaking. */
  private connected = false;
  /** True while parked in the backoff `sleep()`, so `wake()` cuts it short. */
  private sleeping = false;
  private wakeRequested = false;
  private lastActivityMs = 0;
  private watchdog: ReturnType<typeof setInterval> | null = null;

  constructor(opts: SseClientOptions) {
    this.opts = opts;
    this.readTimeoutMs = opts.readTimeoutMs ?? 40_000;
    this.xhrFactory =
      opts.xhrFactory ??
      (() => new (globalThis as { XMLHttpRequest: new () => MinimalXhr }).XMLHttpRequest());
  }

  get lastEventId(): string | null {
    return this.parser.lastEventId;
  }

  /** Runs the reconnect loop until stop(). Fire-and-forget; never throws up. */
  async start(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.connectOnce();
      } catch {
        // Swallow — connection failures just trigger a backoff below.
      }
      if (this.stopped) break;
      await this.sleep(this.backoffSeconds);
      this.backoffSeconds = Math.min(this.backoffSeconds * 2, 15);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.stopWatchdog();
    if (this.activeXhr) {
      try {
        this.activeXhr.abort();
      } catch {
        // ignore
      }
      this.activeXhr = null;
    }
  }

  /**
   * Network returned or the app resumed — don't wait out the current backoff,
   * and if a "connected" stream has actually gone silent (no bytes past the
   * staleness window) drop it so the loop re-handshakes now instead of trusting
   * a half-open socket. A HEALTHY live stream is left untouched so a foreground
   * flick costs nothing. Returns true when it acted. Mirrors Flutter's `wake()`.
   */
  wake(): boolean {
    if (this.stopped) return false;
    // Mid-backoff: cut the wait short; the loop reconnects on the next turn.
    if (this.sleeping) {
      this.wakeRequested = true;
      return true;
    }
    // Live connection: only force a reconnect if it's gone stale. A healthy
    // stream is left untouched.
    if (this.connected && this.activeXhr != null) {
      const silent = Date.now() - this.lastActivityMs >= this.readTimeoutMs;
      if (silent) {
        try {
          this.activeXhr.abort();
        } catch {
          // ignore — the readystatechange/error handler finishes the attempt
        }
        return true;
      }
      return false;
    }
    // Handshaking or between attempts — the loop is already racing to connect.
    return true;
  }

  private async connectOnce(): Promise<void> {
    const url = new URL(this.opts.endpoint);
    let deviceId: string | null = null;
    let ts = '';
    let nonce = '';
    let signature: Uint8Array | null = null;
    if (this.opts.grantProvider != null) {
      const grant = await this.opts.grantProvider();
      if (this.stopped) return;
      url.search = '';
      url.searchParams.set('grant', grant);
    } else {
      // Legacy test/backward-compatibility path. Production uses only the
      // one-time grant above so reconnects never replay signature material.
      deviceId = await this.opts.deviceIdProvider();
      if (deviceId == null || this.stopped) return;
      const pathAndQuery = url.pathname + url.search;
      ts = this.opts.serverTimestamp().toString();
      nonce = randomNonceBase64();
      const canonical = requestCanonical({
        method: 'GET',
        pathAndQuery,
        timestamp: ts,
        nonce,
        contentType: '',
        bodyHashHex: '',
      });
      signature = await this.opts.deviceKey.sign(canonical);
      if (this.stopped) return;
    }

    const xhr = this.xhrFactory();
    this.activeXhr = xhr;

    return new Promise<void>((resolve) => {
      let settled = false;
      let parsedLen = 0;
      let headersHandled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        this.activeXhr = null;
        this.connected = false;
        this.stopWatchdog();
        // Any attempt ending while the loop keeps retrying (a drop, a refused
        // handshake, or a failed-to-connect) is a connection-state event for the
        // transport — distinct from a clean stop() (which sets stopped first).
        if (!this.stopped) {
          try {
            this.opts.onClose?.();
          } catch {
            // host handler must never kill the loop
          }
        }
        resolve();
      };

      xhr.onreadystatechange = () => {
        // HEADERS_RECEIVED: capture clock + decide accept/reject once.
        if (xhr.readyState >= 2 && !headersHandled) {
          headersHandled = true;
          this.maybeUpdateClockFromHeader(xhr);
          if (xhr.status !== 200) {
            // A 401 carrying `invalid_device` is terminal (the device row was
            // revoked) → surface `fatal` so the UI prompts a reopen; the loop
            // still ends + backs off, and the host's reset() does teardown. A
            // bare 401 is `clock_skew`, recoverable next tick (the header
            // realigned us); anything else just backs off.
            if (
              xhr.status === 401 &&
              xhr.getResponseHeader('X-ClarioDesk-Auth-Error') === 'invalid_device'
            ) {
              try {
                this.opts.onFatal?.();
              } catch {
                // host handler must never kill the loop
              }
            }
            try {
              xhr.abort();
            } catch {
              // ignore
            }
            finish();
            return;
          }
          this.connected = true;
          this.markActivity();
          this.startWatchdog();
          try {
            this.opts.onOpen?.();
          } catch {
            // host handler must never kill the loop
          }
          if (this.hasConnectedBefore) {
            try {
              this.opts.onReconnect?.();
            } catch {
              // host handler must never kill the loop
            }
          }
          this.hasConnectedBefore = true;
        }
        // LOADING / DONE: drain whatever new text arrived.
        if (xhr.readyState >= 3 && xhr.status === 200) {
          const text = xhr.responseText;
          if (text.length > parsedLen) {
            const chunk = text.slice(parsedLen);
            parsedLen = text.length;
            this.handleChunk(chunk);
          }
        }
        if (xhr.readyState === 4) finish();
      };
      xhr.onerror = finish;

      try {
        xhr.open('GET', url.toString());
        xhr.setRequestHeader('Accept', 'text/event-stream');
        xhr.setRequestHeader('Cache-Control', 'no-cache');
        xhr.setRequestHeader('X-ClarioDesk-SDK', `react-native/${SDK_VERSION}`);
        if (this.opts.grantProvider == null && deviceId != null && signature != null) {
          xhr.setRequestHeader('X-ClarioDesk-Device', deviceId);
          xhr.setRequestHeader('X-ClarioDesk-Timestamp', ts);
          xhr.setRequestHeader('X-ClarioDesk-Nonce', nonce);
          xhr.setRequestHeader('X-ClarioDesk-Signature', base64Encode(signature));
          const last = this.parser.lastEventId;
          if (last != null) xhr.setRequestHeader('Last-Event-ID', last);
        }
        xhr.send();
      } catch {
        finish();
      }
    });
  }

  private handleChunk(chunk: string): void {
    // Any bytes — including a filtered keepalive `ping` — prove the socket is
    // alive, so they pet the read watchdog.
    this.markActivity();
    const events = this.parser.feed(chunk);
    for (const ev of events) {
      if (ev.event === 'ping') continue;
      if (ev.data === '') continue;
      // A real event means the connection is healthy — reset backoff.
      this.backoffSeconds = 1;
      try {
        this.opts.onEvent(ev.data);
      } catch {
        // Don't let a host handler exception kill the SSE loop.
      }
    }
  }

  private markActivity(): void {
    this.lastActivityMs = Date.now();
  }

  private startWatchdog(): void {
    this.stopWatchdog();
    // Check several times per timeout window; abort a silently-dead socket so
    // the loop reconnects. Abort triggers finish() → onClose → backoff → retry.
    // (Production 40s → 5s tick, matching Flutter's watchdog cadence; floored at
    // 1s so a short test timeout stays responsive.)
    const tick = Math.max(1_000, Math.floor(this.readTimeoutMs / 8));
    const timer = setInterval(() => {
      if (this.stopped || this.activeXhr == null) return;
      if (Date.now() - this.lastActivityMs > this.readTimeoutMs) {
        try {
          this.activeXhr.abort();
        } catch {
          // ignore — finish() runs via the abort's error/readystate callback
        }
      }
    }, tick);
    (timer as { unref?: () => void }).unref?.();
    this.watchdog = timer;
  }

  private stopWatchdog(): void {
    if (this.watchdog != null) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
  }

  private maybeUpdateClockFromHeader(xhr: MinimalXhr): void {
    const raw = xhr.getResponseHeader('X-Server-Time');
    if (raw == null) return;
    const serverSec = Number.parseInt(raw, 10);
    if (Number.isNaN(serverSec)) return;
    try {
      this.opts.onServerTime?.(serverSec);
    } catch {
      // ignore
    }
  }

  private async sleep(seconds: number): Promise<void> {
    // Poll every 250ms so stop() / wake() take effect during a long backoff.
    this.sleeping = true;
    // ±25% jitter so a fleet dropped by one deploy doesn't reconnect in
    // lockstep and thundering-herd the fresh instance.
    const end = Date.now() + seconds * 1000 * (0.75 + Math.random() * 0.5);
    while (!this.stopped && !this.wakeRequested && Date.now() < end) {
      await new Promise<void>((r) => setTimeout(r, 250));
    }
    this.wakeRequested = false;
    this.sleeping = false;
  }
}
