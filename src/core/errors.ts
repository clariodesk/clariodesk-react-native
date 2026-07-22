/**
 * Single error type the SDK throws across every public method. `code` lets the
 * host branch programmatically (auth retry vs surfacing to the user); `message`
 * is for logging. Mirrors the Flutter SDK's `ClarioDeskException`.
 */

export type ClarioDeskErrorCode =
  | 'not_initialized'
  | 'not_identified'
  | 'network'
  | 'unauthorized'
  | 'not_found'
  | 'bad_request'
  | 'rate_limited'
  | 'server'
  // Terminal, server-declared end state (§3): device revoked / key expired /
  // app suspended. Stops retries + quiet-fatals the SDK, but queued writes are
  // preserved and flush on the next successful re-probe.
  | 'unavailable'
  | 'unknown';

export class ClarioDeskError extends Error {
  readonly code: ClarioDeskErrorCode;

  constructor(code: ClarioDeskErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'ClarioDeskError';
    // Restore prototype chain for instanceof across the TS→ES5 down-level path.
    Object.setPrototypeOf(this, ClarioDeskError.prototype);
  }

  override toString(): string {
    return `ClarioDeskError(${this.code}): ${this.message}`;
  }
}

/** Severity of a {@link ClarioDeskDiagnostic}. Advisory — branch on `code`. */
export type DiagnosticLevel = 'info' | 'warning' | 'error';

/**
 * A non-fatal event the SDK would otherwise swallow silently — a best-effort
 * failure, an exhausted retry, a dropped queued write, a fatal transition.
 * Delivered to the host's `onDiagnostic` hook (wired at init) so it can pipe SDK
 * internals into Sentry/Crashlytics: "swallow with a receipt". `code` is a
 * stable machine key; `message` is for logs; `context` carries structured extras.
 */
export interface ClarioDeskDiagnostic {
  level: DiagnosticLevel;
  code: string;
  message: string;
  context?: Record<string, unknown>;
}

/**
 * Optional host hook passed to `ClarioDesk.init({ onDiagnostic })`. The SDK
 * invokes it inside a guard, so a sink that itself throws can't crash the SDK.
 */
export type DiagnosticCallback = (d: ClarioDeskDiagnostic) => void;

/**
 * A point-in-time snapshot of SDK health, from `ClarioDesk.diagnostics()`.
 * Field names match the Flutter SDK so a pasted support ticket reads the same
 * on both SDKs.
 */
export interface ClarioDeskDiagnostics {
  sdkVersion: string;
  sdkPlatform: 'react-native';
  platform: string;
  connectionState: string;
  realtimeTransport: 'centrifugo' | 'sse';
  outboxDepth: number;
  isInitialized: boolean;
  isIdentified: boolean;
  deviceId: string | null;
  lastErrorCodes: string[];
}
