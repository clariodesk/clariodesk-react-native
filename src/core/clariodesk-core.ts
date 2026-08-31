import { SDK_VERSION, collectClientContext, type DeviceInfoProvider } from './client-context';
import { ClarioDeskError } from './errors';
import type { ClarioDeskDiagnostics, DiagnosticCallback, DiagnosticLevel } from './errors';
import {
  IMAGE_JPEG_QUALITY,
  IMAGE_MAX_EDGE,
  type ImageNormalizer,
  type MediaPicker,
  type Uploader,
  xhrUploader,
} from './attachments';
import {
  type Attachment,
  type ClarioDeskConnectionState,
  type ConversationSyncState,
  type Message,
  type OutgoingAttachment,
  type Ticket,
  type TicketType,
  messageFromJson,
  outgoingAttachmentStub,
  ticketFromJson,
} from './models';
import type { CentrifugeFactory } from './realtime/centrifugo-transport';
import { SseTransport } from './realtime/sse-transport';
import type { RealtimeTransport, RealtimeTransportCallbacks } from './realtime/transport';
import {
  type ClarioPushPayload,
  type ClarioPushTarget,
  type NotificationPreferences,
  type PushTokenProvider,
  type SupportSurface,
  PushOpenedEmitter,
  tryParsePushPayload,
} from './push';
import { ReplaySubject } from './replay-subject';
import { uuidV4 } from './rng';
import { SignedClient } from './signed-client';
import type { IdentityMode, IdentityTokenProvider } from './identity';
import { type XhrFactory } from './sse-client';
import {
  DEFAULT_SDK_RUNTIME_CONFIG,
  type SdkFeatureFlags,
  type SdkNotice,
  type SdkRuntimeConfig,
} from './sdk-config';
import { type DeviceKey, type DevicePlatform, selectDeviceKey } from '../device-key';
import { type SecureStorage, defaultSecureStorage } from '../storage/secure-storage';

const DEFAULT_BASE_URL = 'https://api.clariodesk.com';
/** Self-heal window for a stuck agent-typing indicator (matches Flutter). */
const AGENT_TYPING_TTL_MS = 6000;

let outgoingSeq = 0;
/** Stable per-send id for an optimistic attachment stub + its progress notifier. */
function newLocalAttachmentId(): string {
  return `local-${Date.now()}-${outgoingSeq++}`;
}

/**
 * When an optimistic send reconciles into its server row, copy each optimistic
 * stub's on-device file path onto the matching server attachment as a
 * render-only `localPreviewPath` (positional — the API binds attachments in
 * send order). The media tile then keeps painting the local image under the
 * freshly-presigned network image while it downloads, so the image never blanks
 * out and reappears on send. Mirrors the Flutter `_carryLocalPreviews`.
 */
function carryLocalPreviews(optimistic: Message, real: Message): Message {
  if (real.attachments.length === 0 || optimistic.attachments.length === 0) {
    return real;
  }
  let changed = false;
  const merged: Attachment[] = real.attachments.map((r, i) => {
    const stub = optimistic.attachments[i];
    const preview = stub != null ? (stub.localPreviewPath ?? stub.localPath) : null;
    if (preview != null && r.localPreviewPath == null) {
      changed = true;
      return { ...r, localPreviewPath: preview };
    }
    return r;
  });
  return changed ? { ...real, attachments: merged } : real;
}

/**
 * Network-reachability seam. The host subscribes the SDK to connectivity
 * changes (e.g. via `@react-native-community/netinfo`); `listener(true)` fires
 * when a usable network returns, `listener(false)` when it's lost. `subscribe`
 * returns an unsubscribe function. Keeps the native networking dep out of the
 * core (mirrors the `connectivity_plus` role in the Flutter SDK).
 */
export interface ConnectivityProvider {
  subscribe(listener: (online: boolean) => void): () => void;
}

export interface InitOptions {
  apiKey: string;
  baseUrl?: string;
  /** App version sent on the device-registration audit row. */
  appVersion?: string;
  /**
   * Route realtime over the Centrifugo transport (default true, Flutter
   * parity). On a server where realtime isn't enabled (token endpoint 503) the
   * SDK transparently falls back to SSE. Pass false to pin to SSE.
   */
  experimentalCentrifugo?: boolean;
  /** Test seam — inject a fake `centrifuge` factory; production loads the real one. */
  centrifugeFactory?: CentrifugeFactory | null;
  /**
   * Wire push notifications. The host owns the messaging plugin (the SDK never
   * imports Firebase); the SDK resolves a token through this seam after
   * bootstrap and re-registers on rotation. Null/absent → realtime-only.
   */
  pushTokenProvider?: PushTokenProvider;
  /** Verified-identity proof source. Called with the RFC 7638 thumbprint of
   * this SDK installation's P-256 device key. */
  identityTokenProvider?: IdentityTokenProvider;
  /**
   * Attachment seams. The host injects a picker (to pick files) + an image
   * normalizer (JPEG); the uploader defaults to an XHR uploader. All optional —
   * a host that never attaches files needs none.
   */
  attachments?: {
    picker?: MediaPicker;
    normalizer?: ImageNormalizer;
    uploader?: Uploader;
  };
  /** Fills richer client_context fields on createTicket. */
  deviceInfoProvider?: DeviceInfoProvider;
  /**
   * Bug-report log seam. Called only on
   * `submitBugReport`; the returned string is truncated to a 16 KB tail and
   * uploaded as a `clariodesk-logs.txt` file attachment. Absent → no logs,
   * silently. Never blocks the submit — a throw or hang leaves logs off.
   */
  logCollector?: () => Promise<string | null>;
  /**
   * Screen-name seam. Returns the host's current
   * screen/route name; captured into `client_context.screen_name` on every
   * ticket create (harmless + useful beyond bugs). Sync + best-effort — a throw
   * just leaves the field null.
   *
   * `device_model` / `network_type` stay a separate host `deviceInfoProvider`
   * seam (null by default).
   */
  screenNameProvider?: () => string | null;
  /**
   * Network-reachability seam (Flutter parity for `connectivity_plus`). The
   * core ships no native networking dep; a host wires e.g.
   * `@react-native-community/netinfo` here so that when the device regains a
   * usable network the SDK reconnects the socket and drains the offline outbox
   * immediately, rather than waiting out the transport's backoff. Absent →
   * reconnect still happens on app-foreground (AppState), just less eagerly.
   */
  connectivityProvider?: ConnectivityProvider;
  /** Injection seams — production hosts leave these unset. */
  secureStorage?: SecureStorage;
  deviceKey?: DeviceKey;
  fetchImpl?: typeof fetch;
  xhrFactory?: XhrFactory;
  /** Test seam — presence-heartbeat cadence (ms). Production uses 25s. */
  heartbeatIntervalMs?: number;
  /**
   * Optional hook for non-fatal SDK events (§6 "swallow with a receipt") —
   * best-effort failures, dropped queued writes, fatal transitions. Pipe it
   * into Sentry/Crashlytics. Absent → today's silent-swallow behavior.
   */
  onDiagnostic?: DiagnosticCallback;
}

/** Reactive snapshot of the SDK's lifecycle flags (drives `useClarioDesk`). */
export interface ClarioDeskState {
  readonly isInitialized: boolean;
  readonly isIdentified: boolean;
}

/** Live upload progress (0..1) for an optimistic attachment, by its stub id. */
export interface UploadProgressHandle {
  current(): number;
  subscribe(listener: (fraction: number) => void): () => void;
}

/** Internal per-send upload descriptor (so a retry skips finished uploads). */
interface PendingUpload {
  att: OutgoingAttachment;
  localId: string;
  attachmentId?: string;
}

/**
 * One queued send in the persisted offline outbox. Carries everything needed to
 * re-POST after an app restart with the original `clientId` so the server
 * upsert on `(ticketId, clientId)` dedupes it — never a duplicate row.
 */
interface OutboxEntry {
  clientId: string;
  ticketId: string;
  body: string;
  createdAt: string;
  attachmentIds?: string[];
}

const OUTBOX_KEY = 'clariodesk:outbox';

function detectPlatform(): DevicePlatform {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { Platform } = require('react-native') as {
      Platform?: { OS?: string };
    };
    return Platform?.OS === 'ios' ? 'ios' : 'android';
  } catch {
    // Node / unknown — pick a valid wire value; the host shouldn't run here.
    return 'android';
  }
}

function sortTickets(list: Ticket[]): Ticket[] {
  return [...list].sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());
}

function sortMessages(list: Message[]): Message[] {
  return [...list].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/**
 * Singleton state holder behind the `ClarioDesk` facade. Port of the Flutter
 * SDK's `ClarioDeskImpl`, including the optimistic-send + `clientId`
 * reconciliation and the generation guard that keeps a `reset()` racing a
 * priming fetch from repopulating an already-cleared cache.
 */
export class ClarioDeskCore {
  private static singleton: ClarioDeskCore | null = null;
  static get instance(): ClarioDeskCore {
    return (ClarioDeskCore.singleton ??= new ClarioDeskCore());
  }

  private baseUrl = DEFAULT_BASE_URL;
  private apiKey: string | null = null;
  private api: SignedClient | null = null;
  private deviceKey: DeviceKey | null = null;
  private secureStorage: SecureStorage | null = null;
  private deviceInfoProvider?: DeviceInfoProvider;
  private logCollector?: () => Promise<string | null>;
  private screenNameProvider?: () => string | null;
  private appVersion: string | null = null;
  private xhrFactory?: XhrFactory;
  private flushingOutbox = false;

  /** Host hook for non-fatal SDK events (§6). Undefined = silent swallow. */
  private onDiagnostic?: DiagnosticCallback;
  /** Bounded ring buffer of recent error-level diagnostic codes, for diagnostics(). */
  private readonly recentErrorCodes: string[] = [];

  /** Quiet-fatal availability (§4.0). False once the server declares a terminal
   *  end state (`unavailable`); hosts read isAvailable to hide their entry point. */
  private available = true;

  // Push (host owns the messaging plugin; the SDK owns the contract).
  private pushTokenProvider?: PushTokenProvider;
  private identityTokenProvider?: IdentityTokenProvider;
  private registeredToken: string | null = null;
  private tokenRefreshUnsub: (() => void) | null = null;
  private readonly pushOpened = new PushOpenedEmitter();
  private visibleSupportSurface: SupportSurface | null = null;
  private surfaceMutationTail: Promise<void> = Promise.resolve();
  private readonly visibilityAcksInFlight = new Set<string>();

  // Attachments (seams + per-send upload state).
  private mediaPicker?: MediaPicker;
  private imageNormalizer?: ImageNormalizer;
  private uploader: Uploader = xhrUploader;
  private readonly uploadProgress = new Map<string, ReplaySubject<number>>();
  private readonly pendingUploads = new Map<string, PendingUpload[]>();

  private transport: RealtimeTransport | null = null;
  private transportRunner: Promise<void> | null = null;
  private deferredRealtimeStartGeneration: number | null = null;
  private connState: ClarioDeskConnectionState = 'connecting';
  /** In-flight bootstrap future. Null between resets AND after a transient
   *  failure (so it can be re-probed — see {@link reprobeBootstrap}). */
  private bootstrap: Promise<void> | null = null;
  /** Set when bootstrap failed TERMINALLY (app suspended / device revoked / key
   *  expired → `unavailable`). Suppresses the offline-at-init re-probe so a
   *  genuinely-dead device stays quiet-fatal instead of hammering register. */
  private bootstrapTerminal = false;
  /** True between a successful {@link init} and the next {@link reset}.
   *  Distinguishes an active session whose bootstrap failed transiently (→
   *  re-probe, B4) from a never-initialized / post-reset SDK (→ not_initialized).
   *  Necessary because `reset()` leaves `api`/`apiKey` set, so `bootstrap == null`
   *  alone can't tell the two apart. */
  private sessionActive = false;
  private identifyCalled = false;

  // Per-conversation §9 sync bookkeeping (drives the syncByTicket subjects).
  private readonly ticketViewers = new Map<string, number>();
  private readonly fetchedThreads = new Set<string>();

  // Presence heartbeat (REALTIME_ARCHITECTURE §8). Beats while the app is
  // foregrounded with realtime open; the response's `agentsOnline` reconciles
  // the "Active now" header. Foreground is tracked via an optional AppState
  // seam (assumed true when react-native isn't present, e.g. Node tests).
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatIntervalMs = 25_000;
  private foregrounded = true;
  private appStateSub: { remove: () => void } | null = null;
  // Hold the socket briefly through a backgrounding for a cheap resume; tear it
  // down only if still backgrounded when this grace timer fires.
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private backgroundGraceMs = 45_000;
  private connectivityProvider?: ConnectivityProvider;
  private connectivityUnsub: (() => void) | null = null;
  /** Last connectivity signal seen; optimistic until told otherwise. Gates the
   *  resume catch-up so a foreground while offline doesn't thrash the transport. */
  private lastKnownOnline = true;

  private readonly tickets = new ReplaySubject<Ticket[]>();
  private readonly messagesByTicket = new Map<string, ReplaySubject<Message[]>>();
  private primingTickets: Promise<void> | null = null;
  private readonly primingMessages = new Map<string, Promise<void>>();

  // Reactive UI-hint slices. The realtime producers land in later slices
  // (connection/sync in the RealtimeTransport seam, typing/presence with the
  // presence heartbeat); these subjects + their `subscribe*` accessors exist
  // now so hosts and hooks can bind today and light up when producers arrive.
  private readonly stateSubject = new ReplaySubject<ClarioDeskState>();
  private readonly connection = new ReplaySubject<ClarioDeskConnectionState>();
  private readonly agentPresence = new ReplaySubject<boolean>();
  /** Quiet-fatal availability (§4.0) as a stream — mirrors isAvailable so
   *  reactive hosts / the pre-built launcher hide their entry point on a
   *  terminal transition and restore it on recovery. */
  private readonly availabilitySubject = new ReplaySubject<boolean>();
  private readonly noticeSubject = new ReplaySubject<SdkNotice | null>();
  private runtimeConfig: SdkRuntimeConfig = DEFAULT_SDK_RUNTIME_CONFIG;
  private readonly typingByTicket = new Map<string, ReplaySubject<boolean>>();
  /** Per-ticket self-heal timers that clear a stuck agent-typing indicator. */
  private readonly typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly syncByTicket = new Map<string, ReplaySubject<ConversationSyncState>>();

  /** Bumped on every reset/init; stale async merges drop on mismatch. */
  private generation = 0;

  private constructor() {
    // Prime the lifecycle snapshot so `useClarioDesk` has a stable value to read
    // on first render (and a stable reference between transitions).
    this.stateSubject.next({ isInitialized: false, isIdentified: false });
    this.availabilitySubject.next(true);
    this.noticeSubject.next(null);
  }

  get isInitialized(): boolean {
    return this.apiKey != null;
  }
  get isIdentified(): boolean {
    return this.identifyCalled;
  }

  /**
   * Report a non-fatal event to the host's onDiagnostic hook (if any) instead
   * of swallowing it silently (§6). Records error-level codes in the
   * diagnostics ring buffer. Guarded: a host sink that throws can't crash us.
   */
  private emitDiagnostic(
    level: DiagnosticLevel,
    code: string,
    message: string,
    context?: Record<string, unknown>,
  ): void {
    if (level === 'error') {
      this.recentErrorCodes.push(code);
      if (this.recentErrorCodes.length > 10) this.recentErrorCodes.shift();
    }
    try {
      this.onDiagnostic?.({ level, code, message, context });
    } catch {
      // The host's own diagnostic sink threw — never let observability crash
      // the SDK (never-crash §8.1).
    }
  }

  /** The host's bug-report log collector, or undefined. Read by
   *  the `submitBugReport` facade to gather logs at submit time. */
  get bugLogCollector(): (() => Promise<string | null>) | undefined {
    return this.logCollector;
  }

  /** Emit a non-fatal diagnostic from the prebuilt-UI layer (e.g. a shake-sensor
   *  probe that failed). Routes through the host's onDiagnostic sink (§6). */
  reportUiDiagnostic(code: string, message: string): void {
    this.emitDiagnostic('warning', code, message);
  }

  /** A cheap snapshot of SDK health for a support ticket. Never throws. */
  async diagnostics(): Promise<ClarioDeskDiagnostics> {
    let outboxDepth = 0;
    try {
      outboxDepth = (await this.outboxRead()).length;
    } catch {
      outboxDepth = 0;
    }
    return {
      sdkVersion: SDK_VERSION,
      sdkPlatform: 'react-native',
      platform: detectPlatform(),
      connectionState: this.connState,
      realtimeTransport: 'sse',
      outboxDepth,
      isInitialized: this.isInitialized,
      isIdentified: this.isIdentified,
      deviceId: this.api?.deviceId ?? null,
      lastErrorCodes: [...this.recentErrorCodes],
    };
  }

  /** Quiet-fatal availability (§4.0): false once the server has declared a
   *  terminal end state (revoked / expired / suspended). Hosts read this to
   *  hide their support entry point. Recovers on the next re-probe. */
  get isAvailable(): boolean {
    return this.available;
  }

  /** [isAvailable] as a stream — emits the current value on subscribe, then on
   *  every quiet-fatal transition (§4.0). */
  subscribeAvailability(listener: (available: boolean) => void): () => void {
    return this.availabilitySubject.subscribe(listener);
  }

  get currentNotice(): SdkNotice | null {
    return this.runtimeConfig.notice;
  }

  subscribeNotice(listener: (notice: SdkNotice | null) => void): () => void {
    return this.noticeSubject.subscribe(listener);
  }

  isFeatureEnabled(feature: keyof SdkFeatureFlags): boolean {
    return this.runtimeConfig.features[feature];
  }

  private setAvailable(v: boolean): void {
    this.available = v;
    this.availabilitySubject.next(v);
  }

  /** The media picker for the pre-built UI's attach button, or null if the host
   *  didn't provide one (the attach affordance is then hidden). */
  get attachmentPicker(): MediaPicker | undefined {
    return this.runtimeConfig.features.attachments ? this.mediaPicker : undefined;
  }

  /** Current lifecycle snapshot (the `useClarioDesk` getSnapshot source). */
  get state(): ClarioDeskState {
    return (
      this.stateSubject.current ?? {
        isInitialized: this.isInitialized,
        isIdentified: this.identifyCalled,
      }
    );
  }

  private emitState(): void {
    this.stateSubject.next({
      isInitialized: this.isInitialized,
      isIdentified: this.identifyCalled,
    });
  }

  init(opts: InitOptions): Promise<void> {
    // Best-effort teardown so a repeat init (hot reload, baseUrl/key swap)
    // doesn't strand the old SSE loop.
    void this.transport?.stop();
    this.transport = null;
    this.transportRunner = null;
    this.connState = 'connecting';
    this.stopHeartbeat();
    this.teardownAppState();
    this.teardownConnectivity();
    this.teardownPush();
    this.visibleSupportSurface = null;
    this.visibilityAcksInFlight.clear();
    this.surfaceMutationTail = Promise.resolve();
    this.generation++;
    this.tickets.next([]);
    this.messagesByTicket.forEach((s) => s.clearListeners());
    this.messagesByTicket.clear();
    this.disposeTypingTimers();
    this.typingByTicket.forEach((s) => s.clearListeners());
    this.typingByTicket.clear();
    this.syncByTicket.forEach((s) => s.clearListeners());
    this.syncByTicket.clear();
    this.ticketViewers.clear();
    this.fetchedThreads.clear();
    this.uploadProgress.clear();
    this.pendingUploads.clear();
    this.primingTickets = null;
    this.primingMessages.clear();
    this.identifyCalled = false;

    this.apiKey = opts.apiKey;
    this.baseUrl = opts.baseUrl ?? DEFAULT_BASE_URL;
    this.deviceInfoProvider = opts.deviceInfoProvider;
    this.logCollector = opts.logCollector;
    this.screenNameProvider = opts.screenNameProvider;
    this.appVersion = opts.appVersion ?? null;
    this.xhrFactory = opts.xhrFactory;
    this.onDiagnostic = opts.onDiagnostic;
    this.recentErrorCodes.length = 0;
    this.available = true;
    this.runtimeConfig = DEFAULT_SDK_RUNTIME_CONFIG;
    this.noticeSubject.next(null);
    this.availabilitySubject.next(true);
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs ?? 25_000;
    // Kept as deprecated input compatibility only. Verified identity v1 uses
    // one device/epoch-bound transport: one-time-grant SSE.
    this.pushTokenProvider = opts.pushTokenProvider;
    this.identityTokenProvider = opts.identityTokenProvider;
    this.registeredToken = null;
    this.mediaPicker = opts.attachments?.picker;
    this.imageNormalizer = opts.attachments?.normalizer;
    this.uploader = opts.attachments?.uploader ?? xhrUploader;
    this.connectivityProvider = opts.connectivityProvider;
    this.setupAppState();
    this.setupConnectivity();

    const storage = opts.secureStorage ?? defaultSecureStorage();
    const deviceKey = opts.deviceKey ?? selectDeviceKey(storage);
    this.deviceKey = deviceKey;
    this.secureStorage = storage;

    const api = new SignedClient({
      baseUrl: this.baseUrl,
      apiKey: opts.apiKey,
      platform: detectPlatform(),
      appVersion: opts.appVersion ?? null,
      deviceKey,
      secureStorage: storage,
      fetchImpl: opts.fetchImpl,
    });
    this.api = api;

    // Kick off bootstrap. On a transient failure startBootstrap nulls
    // this.bootstrap so it can be re-probed (offline-at-init recovery, B4); on a
    // terminal failure it latches bootstrapTerminal so it stays quiet-fatal.
    this.bootstrapTerminal = false;
    this.sessionActive = true;
    const boot = this.startBootstrap(api);
    this.emitState();
    return boot;
  }

  /**
   * Start (or restart) the bootstrap round-trip and store it in
   * {@link bootstrap}. On a transient failure (network / server / rate_limited)
   * {@link bootstrap} is nulled so it can be re-probed; on a terminal failure
   * (a {@link ClarioDeskError} with code `unavailable` —
   * device_revoked/key_expired/app_suspended) {@link bootstrapTerminal} latches
   * so it is NOT re-probed. Callers await the returned future.
   */
  private startBootstrap(api: SignedClient): Promise<void> {
    const boot = api
      .bootstrap()
      .then(async () => {
        try {
          this.runtimeConfig = await api.sdkRuntimeConfig();
          this.noticeSubject.next(this.runtimeConfig.notice);
        } catch (error) {
          if (error instanceof ClarioDeskError && error.code === 'unavailable') {
            throw error;
          }
          // Compatibility controls fail open if an older server or a transient
          // network error cannot serve config. The next session re-reads it.
          this.runtimeConfig = DEFAULT_SDK_RUNTIME_CONFIG;
          this.noticeSubject.next(null);
        }
        // Register push once the device exists (best-effort, never throws up).
        if (this.runtimeConfig.features.pushRegistration) {
          void this.registerPush();
        }
      })
      .catch((err) => {
        // Null the future so the offline-at-init re-probe can restart it (B4) —
        // a transient network failure must not leave the SDK permanently inert.
        // A terminal end-state latches instead so we stay quiet-fatal.
        if (this.bootstrap === boot) this.bootstrap = null;
        if (err instanceof ClarioDeskError && err.code === 'unavailable') {
          this.bootstrapTerminal = true;
          this.setAvailable(false);
        }
        throw err;
      });
    this.bootstrap = boot;
    // Mark handled so a fire-and-forget caller doesn't trip unhandledRejection;
    // awaiters of the returned promise still observe the rejection.
    boot.catch(() => {});
    return boot;
  }

  /**
   * Return the current bootstrap future, starting a fresh attempt if a prior one
   * failed transiently (the offline-at-init recovery, B4). Returns null only
   * when the SDK was never initialized / was reset ({@link sessionActive} false)
   * or bootstrap failed terminally — both of which callers surface as
   * not-ready / unavailable.
   */
  private reprobeBootstrap(): Promise<void> | null {
    const api = this.api;
    if (api == null || !this.sessionActive) return null;
    const existing = this.bootstrap;
    if (existing != null) return existing; // in-flight or already succeeded
    if (this.bootstrapTerminal) return null; // stay fatal — don't hammer register
    return this.startBootstrap(api);
  }

  async identify(args: {
    externalId?: string;
    name?: string;
    email?: string;
    traits?: Record<string, unknown>;
    identityToken?: string;
    identityMode?: IdentityMode;
  }): Promise<void> {
    const api = await this.ensureReady();
    let token: string | undefined = args.identityToken;
    if (token == null && this.identityTokenProvider != null) {
      const provided = await this.identityTokenProvider.getToken(await api.deviceThumbprint(), {
        forceRefresh: false,
      });
      if (provided == null) {
        await this.quarantineIdentityState();
        this.emitDiagnostic(
          'error',
          'identity_token_unavailable',
          'identity token provider returned no token',
        );
        throw new ClarioDeskError('unauthorized', 'identity_token_unavailable');
      }
      token = provided;
    }
    // Open posture (runtime config): a tokenless identify with an externalId
    // joins the app-wide claimed customer over the same transition rails a
    // verified identify uses.
    const openJoin =
      token == null &&
      this.runtimeConfig.openIdentity &&
      typeof args.externalId === 'string' &&
      args.externalId.length > 0;
    try {
      const thumbprint =
        token != null && this.identityTokenProvider != null ? await api.deviceThumbprint() : null;
      await api.identify({
        ...args,
        identityToken: token,
        forceRefreshIdentityToken:
          args.identityMode === 'oidc' && this.identityTokenProvider != null && thumbprint != null
            ? () =>
                this.identityTokenProvider!.getToken(thumbprint, {
                  forceRefresh: true,
                })
            : undefined,
        openJoin,
      });
      this.identifyCalled = true;
      this.emitState();
      if (token != null || openJoin) await this.afterIdentityBoundaryChanged();
    } catch (error) {
      if (
        (token != null || openJoin) &&
        error instanceof ClarioDeskError &&
        [
          'identity_token_invalid',
          'identity_transition_stale',
          'sdk_identity_upgrade_required',
        ].includes(error.message)
      ) {
        await this.quarantineIdentityState();
        this.emitDiagnostic('error', error.message, 'verified identity transition failed closed');
      }
      if (
        openJoin &&
        error instanceof ClarioDeskError &&
        ['identity_config_changed', 'identity_attach_paused'].includes(
          error.message,
        )
      ) {
        // The posture flipped under us. Two distinct server answers mean it:
        // `identity_config_changed` when open was turned off, and
        // `identity_attach_paused` when new attaches were paused. Both must
        // refresh, or every later tokenless identify in this session keeps
        // retrying the join instead of degrading to a label call.
        try {
          this.runtimeConfig = await api.sdkRuntimeConfig();
          this.noticeSubject.next(this.runtimeConfig.notice);
        } catch {
          // Best effort — the next session start fetches it again.
        }
      }
      throw error;
    }
  }

  async deviceThumbprint(): Promise<string> {
    return (await this.ensureReady()).deviceThumbprint();
  }

  async clearIdentity(): Promise<void> {
    const api = await this.ensureReady();
    await this.stopRealtimeForIdentityTransition();
    await this.quarantineIdentityState();
    await api.clearIdentity();
    this.identifyCalled = false;
    this.emitState();
    if (this.foregrounded && this.sessionActive) this.ensureRealtimeOpen();
  }

  async createTicket(args: {
    subject: string;
    body: string;
    type?: TicketType;
    attachments?: OutgoingAttachment[];
  }): Promise<{ ticket: Ticket; message: Message }> {
    const api = await this.ensureReady();
    const gen = this.generation;
    let clientContext: Record<string, unknown> | null = null;
    try {
      clientContext = await collectClientContext(
        this.deviceInfoProvider,
        this.appVersion,
        this.screenNameProvider,
      );
    } catch {
      clientContext = null;
    }
    // Upload any attachments first (a new conversation has no thread yet to show
    // optimistic stubs in, so this is inline rather than progress-tracked).
    const attachmentIds: string[] = [];
    for (const att of args.attachments ?? []) {
      attachmentIds.push(await this.uploadOne(api, { att, localId: newLocalAttachmentId() }));
    }
    const result = await api.createTicket({
      type: args.type ?? 'ticket',
      subject: args.subject,
      body: args.body,
      clientContext,
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
    });
    if (gen === this.generation) {
      this.mergeTicket(result.ticket);
      this.mergeMessage(result.message);
    }
    return result;
  }

  // ── Feedback board (headless passthrough) ──────────────────────────────────
  // Stateless in v1 (the openBoard UI fetches on open + refresh), so these just
  // funnel through the ready signed client, inheriting its auth + resilience.

  async feedbackBoard() {
    return (await this.ensureReady()).feedbackBoard();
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
  ) {
    return (await this.ensureReady()).feedbackPosts(q);
  }

  async feedbackPost(id: string) {
    return (await this.ensureReady()).feedbackPost(id);
  }

  async voteFeedback(id: string) {
    return (await this.ensureReady()).voteFeedback(id);
  }

  async unvoteFeedback(id: string) {
    return (await this.ensureReady()).unvoteFeedback(id);
  }

  async submitFeedbackPost(args: { title: string; body?: string; category?: string }) {
    return (await this.ensureReady()).submitFeedbackPost(args);
  }

  async commentFeedback(id: string, body: string) {
    return (await this.ensureReady()).commentFeedback(id, body);
  }

  async earlyAccessFeedback(id: string) {
    return (await this.ensureReady()).earlyAccessFeedback(id);
  }

  async feedbackChangelog() {
    return (await this.ensureReady()).feedbackChangelog();
  }

  async fetchTickets(): Promise<Ticket[]> {
    const api = await this.ensureReady();
    const gen = this.generation;
    const { tickets, agentsOnline } = await api.listTickets();
    if (gen === this.generation) {
      this.replaceTickets(tickets);
      // Seed the "Active now" header immediately instead of waiting a heartbeat.
      this.setAgentPresence(agentsOnline);
    }
    return tickets;
  }

  /**
   * Report that the end user has read `ticketId` so the agent dashboard shows
   * read receipts. Best-effort — fire-and-forget; failures are swallowed and
   * never surface to the host.
   */
  async markRead(ticketId: string): Promise<void> {
    try {
      const api = await this.ensureReady();
      await api.markRead(ticketId);
    } catch {
      // Best-effort, still swallowed — but with a receipt (§6) so an integrator
      // whose read pointers consistently fail can see it.
      this.emitDiagnostic('warning', 'read_pointer_failed', 'failed to advance read pointer', {
        ticketId,
      });
    }
  }

  private async afterIdentityBoundaryChanged(): Promise<void> {
    this.visibleSupportSurface = null;
    this.visibilityAcksInFlight.clear();
    await this.clearRemoteVisibleSupportSurface();
    await this.stopRealtimeForIdentityTransition();
    await this.quarantineIdentityState();
    try {
      await this.fetchTickets();
    } catch {
      // The regular prime/reconnect path retries authorized state.
    }
    if (this.foregrounded && this.sessionActive) this.ensureRealtimeOpen();
  }

  private async stopRealtimeForIdentityTransition(): Promise<void> {
    // A transport may be waiting for bootstrap/config rather than installed in
    // `transport` yet. Invalidate that deferred start before the first await.
    this.generation++;
    this.deferredRealtimeStartGeneration = null;
    const runner = this.transportRunner;
    await this.transport?.stop();
    this.transport = null;
    this.transportRunner = null;
    if (runner != null) await runner.catch(() => {});
  }

  /** Drop all state that could have been authorized under the previous epoch.
   * The durable outbox is intentionally discarded: its ticket identifiers and
   * pending attachment bindings cannot cross an account boundary safely. */
  private async quarantineIdentityState(): Promise<void> {
    this.visibleSupportSurface = null;
    this.visibilityAcksInFlight.clear();
    this.generation++;
    this.tickets.next([]);
    this.messagesByTicket.forEach((subject) => subject.clearListeners());
    this.messagesByTicket.clear();
    this.fetchedThreads.clear();
    this.primingTickets = null;
    this.primingMessages.clear();
    this.ticketViewers.clear();
    if (this.secureStorage != null) {
      await this.secureStorage.delete(OUTBOX_KEY);
    }
  }

  /**
   * Relay the end user's typing state on `ticketId` to support. Best-effort and
   * high-frequency — the caller (the composer) throttles and fire-and-forgets;
   * failures are swallowed.
   */
  async setTyping(ticketId: string, typing: boolean): Promise<void> {
    try {
      const api = await this.ensureReady();
      await api.setTyping(ticketId, typing);
    } catch {
      // Intentionally swallowed — a typing-relay hiccup must never surface.
    }
  }

  /**
   * Submit the customer's CSAT rating for `ticketId` (1=😔…5=😄, optional
   * comment). Unlike markRead/setTyping this does NOT swallow errors — the UI
   * surfaces a "couldn't save — tap to retry". On success the returned ticket
   * (carrying csat fields + any resolved→closed advance) is merged so the cache
   * reflects the rating at once.
   */
  async submitCsat(ticketId: string, score: number, opts?: { comment?: string }): Promise<void> {
    if (!this.runtimeConfig.features.csat) {
      throw new ClarioDeskError('bad_request', 'csat_disabled');
    }
    const api = await this.ensureReady();
    const gen = this.generation;
    const updated = await api.submitCsat(ticketId, score, opts);
    if (gen === this.generation) this.mergeTicket(updated);
  }

  async fetchTicket(id: string): Promise<{ ticket: Ticket; messages: Message[] }> {
    const api = await this.ensureReady();
    const gen = this.generation;
    const result = await api.getTicket(id);
    if (gen === this.generation) {
      this.mergeTicket(result.ticket);
      this.replaceMessages(result.ticket.id, result.messages);
    }
    return result;
  }

  async sendMessage(
    ticketId: string,
    body: string,
    opts?: { attachments?: OutgoingAttachment[] },
  ): Promise<Message> {
    const api = await this.ensureReady();
    const gen = this.generation;
    const clientId = uuidV4();
    const optimisticId = `optimistic-${clientId}`;
    const outgoing = opts?.attachments ?? [];

    // Create the stub ids + progress notifiers BEFORE the optimistic paints, so
    // a tile that's already uploading can draw its progress ring immediately.
    const descriptors = outgoing.map((att) => ({
      att,
      localId: newLocalAttachmentId(),
    }));
    for (const d of descriptors) this.uploadProgress.set(d.localId, this.newProgress());
    if (descriptors.length > 0) this.pendingUploads.set(clientId, descriptors);

    // Optimistic bubble before the round-trip (OPTIMISTIC_SEND_UI §3). The
    // server echoes clientId on both the POST response and the SSE event, so
    // whichever wins swaps this stub without flicker.
    const optimistic: Message = {
      id: optimisticId,
      seq: null,
      clientId,
      ticketId,
      authorType: 'end_user',
      authorName: null,
      body,
      createdAt: new Date(),
      attachments: descriptors.map((d) => outgoingAttachmentStub(d.localId, d.att)),
      pending: true,
      failed: false,
    };
    if (gen === this.generation) this.mergeMessage(optimistic);

    // Upload the attachments (sign → PUT/Stream) and bind their ids. An upload
    // failure flags the bubble for tap-to-retry (the failed uploads re-run).
    let attachmentIds: string[];
    try {
      attachmentIds = await this.runPendingUploads(api, clientId);
    } catch (e) {
      if (gen === this.generation) {
        this.setMessageState(ticketId, optimisticId, {
          pending: false,
          failed: true,
        });
      }
      throw e;
    }

    // Persist to the durable outbox before the POST so an offline send (or an
    // app kill mid-flight) survives and auto-flushes on the next reconnect.
    await this.outboxAdd({
      clientId,
      ticketId,
      body,
      createdAt: optimistic.createdAt.toISOString(),
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
    });

    return this.deliver(api, ticketId, body, clientId, optimisticId, gen, attachmentIds);
  }

  /**
   * Re-send a message whose optimistic write previously failed (`message.failed`
   * is true). Pass the failed Message straight from the thread subscription; the
   * original `clientId` is reused so the existing bubble flips back to
   * "sending…" and is reconciled in place on success — no duplicate. Tap-to-retry
   * only; the SDK never auto-retries (§16.2 D6 — "no auto-retry storm").
   */
  async retryMessage(message: Message): Promise<Message> {
    const clientId = message.clientId;
    if (clientId == null) {
      throw new ClarioDeskError(
        'bad_request',
        'retryMessage requires a message this device sent (clientId == null)',
      );
    }
    const api = await this.ensureReady();
    const gen = this.generation;
    if (gen === this.generation) {
      this.setMessageState(message.ticketId, message.id, {
        pending: true,
        failed: false,
      });
    }
    // Re-run only the uploads that didn't finish (finished ones already carry an
    // attachmentId and are skipped); flip back to failed if one fails again.
    let attachmentIds: string[];
    try {
      attachmentIds = await this.runPendingUploads(api, clientId);
    } catch (e) {
      if (gen === this.generation) {
        this.setMessageState(message.ticketId, message.id, {
          pending: false,
          failed: true,
        });
      }
      throw e;
    }
    // Re-enqueue (dedupes by clientId) so a retry that fails on the network
    // also benefits from the auto-flush, not just tap-to-retry.
    await this.outboxAdd({
      clientId,
      ticketId: message.ticketId,
      body: message.body,
      createdAt: message.createdAt.toISOString(),
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
    });
    return this.deliver(
      api,
      message.ticketId,
      message.body,
      clientId,
      message.id,
      gen,
      attachmentIds,
    );
  }

  /**
   * Shared POST-and-reconcile tail for sendMessage / retryMessage. On success
   * the optimistic stub (matched by clientId) is swapped for the server row; on
   * failure it is left in the thread marked `failed` so the host can render
   * tap-to-retry. Silently losing the user's typed message is the worse failure
   * mode, so we never roll the bubble back — the error still surfaces to the
   * caller.
   */
  private async deliver(
    api: SignedClient,
    ticketId: string,
    body: string,
    clientId: string,
    optimisticId: string,
    gen: number,
    attachmentIds: string[] = [],
  ): Promise<Message> {
    try {
      const real = await api.sendMessage(ticketId, body, {
        clientId,
        attachmentIds,
      });
      if (gen === this.generation) this.reconcileMessage(real);
      await this.outboxRemove(clientId); // confirmed → drop from the queue
      this.clearUploads(clientId);
      return real;
    } catch (e) {
      if (e instanceof ClarioDeskError && e.code === 'unavailable') {
        this.setAvailable(false);
      }
      if (
        e instanceof ClarioDeskError &&
        (e.code === 'network' ||
          e.code === 'server' ||
          e.code === 'rate_limited' ||
          e.code === 'unavailable')
      ) {
        // Transient (offline / 5xx / 429) OR terminal-but-recoverable
        // (`unavailable`). Either way the write is deferred, not rejected:
        // leave the bubble `pending` and keep the outbox entry; it flushes on
        // the next reconnect/re-probe (resilience gap #10 + §3). The error still
        // surfaces to the caller.
        throw e;
      }
      // Genuinely terminal (e.g. a 400 validation reject). Keep the optimistic
      // bubble visible flagged `failed` for tap-to-retry, and drop it from the
      // auto-flush queue (retryMessage re-enqueues).
      if (!(e instanceof ClarioDeskError)) {
        // Unknown (non-typed) error — mirror Flutter: do NOT drop or flag
        // failed. Leave the entry queued + the bubble pending, leave a receipt,
        // and propagate; the auto-flush retries it (never silently lost).
        this.emitDiagnostic('error', 'send_failed_unexpected', 'unexpected send error', {
          clientId,
          ticketId,
          error: String(e),
        });
        throw e;
      }
      // Genuinely terminal (typed ClarioDeskError) — flag failed + drop.
      if (gen === this.generation) {
        this.setMessageState(ticketId, optimisticId, {
          pending: false,
          failed: true,
        });
      }
      this.emitDiagnostic('warning', 'send_failed_terminal', 'message send rejected (terminal)', {
        clientId,
        ticketId,
        code: e.code,
      });
      await this.outboxRemove(clientId);
      throw e;
    }
  }

  subscribeTickets(listener: (tickets: Ticket[]) => void): () => void {
    this.requireInitialized('subscribeTickets');
    this.ensureRealtimeOpen();
    if (this.primingTickets == null) {
      this.primingTickets = this.fetchTickets()
        .then(
          () => {},
          () => {},
        )
        .finally(() => {
          this.primingTickets = null;
        });
    }
    return this.tickets.subscribe(listener);
  }

  subscribeMessages(ticketId: string, listener: (messages: Message[]) => void): () => void {
    this.requireInitialized('subscribeMessages');
    this.ensureRealtimeOpen();
    const subject = this.messageSubject(ticketId);
    // Prime the FULL thread the first time it's opened this session — keyed on
    // an explicit fetch (`fetchedThreads`), NOT on isPrimed: a live
    // message_added for an unopened thread "primes" the cache with one message,
    // and guarding on isPrimed would then skip the initial history fetch.
    if (!this.fetchedThreads.has(ticketId) && !this.primingMessages.has(ticketId)) {
      if (!subject.isPrimed) this.setSync(ticketId, 'loading');
      const p = this.fetchTicket(ticketId)
        .then(
          () => {
            this.fetchedThreads.add(ticketId);
            this.setSync(ticketId, 'live');
          },
          () => {
            // Surface a failed initial load (error/retry) only when nothing's
            // cached yet; a refetch failure keeps the existing thread visible.
            if (!subject.isPrimed) this.setSync(ticketId, 'error');
          },
        )
        .finally(() => {
          this.primingMessages.delete(ticketId);
        });
      this.primingMessages.set(ticketId, p);
    } else if (subject.isPrimed) {
      this.setSync(ticketId, 'live');
    }
    return this.trackViewing(ticketId, subject, listener);
  }

  /** Wrap a thread subscription so the SDK knows when a conversation is open:
   *  the first listener joins the ticket's realtime channel (R8 presence), the
   *  last to leave departs it. Best-effort — transport failures are swallowed. */
  private trackViewing(
    ticketId: string,
    subject: ReplaySubject<Message[]>,
    listener: (messages: Message[]) => void,
  ): () => void {
    const n = (this.ticketViewers.get(ticketId) ?? 0) + 1;
    this.ticketViewers.set(ticketId, n);
    if (n === 1) {
      void this.transport?.joinTicket(ticketId).then(
        () => {},
        () => {},
      );
    }
    const unsubscribe = subject.subscribe(listener);
    return () => {
      unsubscribe();
      const m = (this.ticketViewers.get(ticketId) ?? 1) - 1;
      if (m <= 0) {
        this.ticketViewers.delete(ticketId);
        void this.transport?.leaveTicket(ticketId).then(
          () => {},
          () => {},
        );
      } else {
        this.ticketViewers.set(ticketId, m);
      }
    };
  }

  /** Subscribe to lifecycle changes (init / identify / reset). */
  subscribeState(listener: (state: ClarioDeskState) => void): () => void {
    return this.stateSubject.subscribe(listener);
  }

  /**
   * Subscribe to app-wide realtime connection health. Opening it brings the
   * realtime connection up (so a host that only watches connectivity still
   * connects). Replays the current state to late listeners.
   */
  subscribeConnection(listener: (state: ClarioDeskConnectionState) => void): () => void {
    this.ensureRealtimeOpen();
    if (!this.connection.isPrimed) this.connection.next(this.connState);
    return this.connection.subscribe(listener);
  }

  /** Subscribe to whether at least one support agent is currently online. */
  subscribeAgentPresence(listener: (online: boolean) => void): () => void {
    this.ensureRealtimeOpen();
    return this.agentPresence.subscribe(listener);
  }

  /** Subscribe to whether support is currently typing in `ticketId`. */
  subscribeTyping(ticketId: string, listener: (typing: boolean) => void): () => void {
    this.ensureRealtimeOpen();
    const subject = this.typingSubject(ticketId);
    if (!subject.isPrimed) subject.next(false);
    return subject.subscribe(listener);
  }

  /**
   * Subscribe to the per-conversation sync lifecycle for `ticketId`. Seeds from
   * what's already known: a primed thread is `live`, else `loading`.
   */
  subscribeSync(ticketId: string, listener: (state: ConversationSyncState) => void): () => void {
    this.ensureRealtimeOpen();
    const subject = this.syncSubject(ticketId);
    if (!subject.isPrimed) {
      subject.next(this.messagesByTicket.get(ticketId)?.isPrimed ? 'live' : 'loading');
    }
    return subject.subscribe(listener);
  }

  async reset(): Promise<void> {
    // Bootstrap can finish while reset waits to revoke the device. Invalidate
    // deferred realtime and in-flight cache merges before the first await so it
    // cannot create a fresh transport during teardown.
    this.sessionActive = false;
    this.generation++;
    this.deferredRealtimeStartGeneration = null;
    const runner = this.transportRunner;
    this.stopHeartbeat();
    this.teardownAppState();
    this.teardownConnectivity();
    this.teardownPush();
    this.pushOpened.clear();
    this.visibleSupportSurface = null;
    this.visibilityAcksInFlight.clear();
    this.surfaceMutationTail = Promise.resolve();
    await this.transport?.stop();
    this.transport = null;
    this.transportRunner = null;
    this.connState = 'disconnected';
    if (runner) await runner.catch(() => {});
    if (this.bootstrap) await this.bootstrap.catch(() => {});

    const api = this.api;
    if (api) await api.wipeAll();

    this.bootstrap = null;
    this.bootstrapTerminal = false;
    this.identifyCalled = false;
    // Detach the prior host's diagnostic hook + clear session observability
    // state so it doesn't leak across a reset (Flutter-parity).
    this.onDiagnostic = undefined;
    this.logCollector = undefined;
    this.screenNameProvider = undefined;
    this.recentErrorCodes.length = 0;
    this.available = true;
    this.runtimeConfig = DEFAULT_SDK_RUNTIME_CONFIG;
    this.noticeSubject.next(null);
    this.tickets.next([]);
    this.messagesByTicket.forEach((s) => {
      s.next([]);
      s.clearListeners();
    });
    this.messagesByTicket.clear();
    this.disposeTypingTimers();
    this.typingByTicket.forEach((s) => s.clearListeners());
    this.typingByTicket.clear();
    this.syncByTicket.forEach((s) => s.clearListeners());
    this.syncByTicket.clear();
    this.ticketViewers.clear();
    this.fetchedThreads.clear();
    this.uploadProgress.clear();
    this.pendingUploads.clear();
    this.connection.next('disconnected');
    this.agentPresence.next(false);
    this.primingTickets = null;
    this.primingMessages.clear();
    this.emitState();
  }

  // — Internals ————————————————————————————————————————————————————————

  private requireInitialized(method: string): void {
    if (this.api == null || !this.sessionActive) {
      throw new ClarioDeskError(
        'not_initialized',
        `ClarioDesk.init() must be called before ${method}`,
      );
    }
    // Re-probe a transient offline-at-init failure so subscribing recovers once
    // the network returns, instead of a permanent not-initialized dead state
    // (B4). A terminal failure leaves this null → surface unavailable.
    if (this.reprobeBootstrap() == null) {
      throw new ClarioDeskError('unavailable', 'ClarioDesk is unavailable');
    }
  }

  private async ensureReady(): Promise<SignedClient> {
    const api = this.api;
    if (api == null || !this.sessionActive) {
      throw new ClarioDeskError(
        'not_initialized',
        'ClarioDesk.init() must be called before any other method',
      );
    }
    // Re-probe: a prior bootstrap that failed transiently (offline at init)
    // nulled this.bootstrap. Rather than latching a permanent not-initialized
    // dead state, start a fresh attempt here so the host simply retrying the
    // action recovers once the network is back (B4).
    const boot = this.reprobeBootstrap();
    if (boot == null) {
      // api is non-null + session active, so a null future means bootstrap
      // failed terminally (suspended / revoked / expired). Stay quiet-fatal.
      this.setAvailable(false);
      throw new ClarioDeskError('unavailable', 'ClarioDesk is unavailable');
    }
    try {
      await boot;
    } catch (e) {
      // A terminal bootstrap failure (app suspended / key revoked / expired)
      // quiet-fatals the SDK — flip availability so hosts hide their entry
      // point (§4.0 fail-to-invisible), then surface the error.
      if (e instanceof ClarioDeskError && e.code === 'unavailable') {
        this.setAvailable(false);
      }
      throw e;
    }
    return api;
  }

  /** Realtime callbacks are identical across transports — built once here. */
  private realtimeCallbacks(api: SignedClient): RealtimeTransportCallbacks {
    return {
      onEvent: (raw) => this.handleSseEvent(raw),
      onReconnect: () => this.catchUpAfterReconnect(),
      onRecovered: () => this.onRecovered(),
      onConnectionState: (s) => this.onConnectionState(s),
      onServerTime: (serverSec) => api.setClockOffset(serverSec - Math.floor(Date.now() / 1000)),
      onUnavailable: () => this.fallBackToSse(),
    };
  }

  private ensureRealtimeOpen(): void {
    if (!this.runtimeConfig.features.realtime) return;
    const api = this.api;
    const deviceKey = this.deviceKey;
    if (api == null || deviceKey == null || this.transport != null) return;
    const boot = this.bootstrap;
    if (boot == null) return;
    const generation = this.generation;
    if (this.deferredRealtimeStartGeneration === generation) return;
    this.deferredRealtimeStartGeneration = generation;
    void boot.then(
      () => this.finishDeferredRealtimeStart(api, deviceKey, generation),
      () => this.clearDeferredRealtimeStart(generation),
    );
  }

  private clearDeferredRealtimeStart(generation: number): void {
    if (this.deferredRealtimeStartGeneration === generation) {
      this.deferredRealtimeStartGeneration = null;
    }
  }

  private finishDeferredRealtimeStart(
    api: SignedClient,
    deviceKey: DeviceKey,
    generation: number,
  ): void {
    this.clearDeferredRealtimeStart(generation);
    if (
      generation !== this.generation ||
      !this.sessionActive ||
      !this.runtimeConfig.features.realtime ||
      api !== this.api ||
      deviceKey !== this.deviceKey ||
      this.transport != null
    ) {
      return;
    }
    this.openSse(api, deviceKey);
  }

  private openSse(api: SignedClient, deviceKey: DeviceKey): void {
    if (this.transport != null) return;
    const endpoint = new URL('/v1/sdk/sse', this.baseUrl).toString();
    this.transport = new SseTransport({
      endpoint,
      grantProvider: () => api.mintRealtimeConnectGrant(),
      deviceIdProvider: async () => {
        try {
          await this.bootstrap;
        } catch {
          return null;
        }
        return api.deviceId;
      },
      deviceKey,
      serverTimestamp: () => api.currentServerTimestamp(),
      xhrFactory: this.xhrFactory,
      callbacks: this.realtimeCallbacks(api),
    });
    this.transportRunner = this.transport.start();
  }

  /** Centrifugo reported realtime-not-enabled → swap to SSE for this session. */
  private fallBackToSse(): void {
    const api = this.api;
    const deviceKey = this.deviceKey;
    if (api == null || deviceKey == null) return;
    const old = this.transport;
    this.transport = null;
    this.transportRunner = null;
    if (old != null) void old.stop();
    this.openSse(api, deviceKey);
  }

  // — Connection + sync state machine (REALTIME_ARCHITECTURE §8–9) ————————

  /** Sink for the transport's mapped connection state. Drives the heartbeat
   *  (presence) and the per-thread §9 sync state for open conversations. */
  private onConnectionState(state: ClarioDeskConnectionState): void {
    this.connState = state;
    this.connection.next(state);
    switch (state) {
      case 'reconnecting':
      case 'disconnected':
        this.stopHeartbeat();
        this.transitionOpenThreads(new Set(['live', 'recovering', 'catchingUp']), 'stale');
        break;
      case 'connected':
        if (this.foregrounded) this.startHeartbeat();
        this.transitionOpenThreads(new Set(['stale']), 'recovering');
        // Back online → drain any sends queued while offline.
        void this.flushOutbox();
        break;
      case 'connecting':
        break;
      case 'fatal':
        // Host must reset(); stop beating — the device is revoked. Quiet-fatal:
        // unify with the REST `unavailable` path and flip availability (§4.0).
        this.stopHeartbeat();
        this.setAvailable(false);
        break;
    }
  }

  /** SSE reconnected (no history replay) → REST-pull open threads to fill the
   *  gap (incrementally via since_seq) + drain the offline outbox. Guarded vs
   *  reset; fire-and-forget. */
  private catchUpAfterReconnect(): void {
    const gen = this.generation;
    void this.fetchTickets().then(
      () => {},
      () => {},
    );
    for (const id of [...this.messagesByTicket.keys()]) {
      if (gen !== this.generation) return;
      void this.catchUpThread(id).then(
        () => {},
        () => {},
      );
    }
  }

  /** The highest server `seq` cached for `ticketId`, or null when no seq-bearing
   *  row is cached (empty thread / only optimistic sends) → full fetch. */
  private lastSeqFor(ticketId: string): number | null {
    const msgs = this.messagesByTicket.get(ticketId)?.current;
    if (msgs == null) return null;
    let max: number | null = null;
    for (const m of msgs) {
      if (m.seq != null && (max == null || m.seq > max)) max = m.seq;
    }
    return max;
  }

  /** Incrementally reconcile a thread after a reconnect: pull only rows newer
   *  than the last cached seq (`?since_seq=`) and MERGE (never replace, so a
   *  still-pending optimistic send isn't dropped). Full fetch when no cursor. */
  private async catchUpThread(ticketId: string): Promise<void> {
    const api = await this.ensureReady();
    const gen = this.generation;
    if (this.syncByTicket.has(ticketId)) this.setSync(ticketId, 'catchingUp');
    const sinceSeq = this.lastSeqFor(ticketId);
    const result = await api.getTicket(ticketId, { sinceSeq });
    if (gen !== this.generation) return;
    this.mergeTicket(result.ticket);
    this.mergeMessages(ticketId, result.messages);
    this.setSync(ticketId, 'live');
  }

  /** Fold a batch of server rows into a thread in one emission: dedupe by id,
   *  reconcile an optimistic row by clientId, sort. Never drops existing rows. */
  private mergeMessages(ticketId: string, incoming: Message[]): void {
    if (incoming.length === 0) return;
    const subject = this.messageSubject(ticketId);
    const next = [...(subject.current ?? [])];
    for (const m of incoming) {
      const byId = next.findIndex((x) => x.id === m.id);
      if (byId >= 0) {
        next[byId] = m;
        continue;
      }
      const byClient =
        m.clientId == null
          ? -1
          : next.findIndex((x) => x.clientId != null && x.clientId === m.clientId);
      if (byClient >= 0) next[byClient] = m;
      else next.push(m);
    }
    subject.next(sortMessages(next));
  }

  // — Offline outbox (durable, survives app restart) ————————————————————

  private async outboxRead(): Promise<OutboxEntry[]> {
    const raw = await this.secureStorage?.read(OUTBOX_KEY);
    if (raw == null) return [];
    let list: unknown;
    try {
      list = JSON.parse(raw);
    } catch {
      list = undefined;
    }
    if (!Array.isArray(list)) {
      // The whole blob is unparseable / not an array. Quarantine it aside
      // (recoverable) and start clean — don't wedge every future send, and
      // don't silently nuke the queue without a receipt (F14).
      await this.secureStorage?.write(`${OUTBOX_KEY}:quarantine`, raw);
      await this.secureStorage?.delete(OUTBOX_KEY);
      this.emitDiagnostic('error', 'outbox_corrupt', 'outbox payload unparseable — quarantined', {
        bytes: raw.length,
      });
      return [];
    }
    // Per-record tolerance: keep well-formed entries, drop only malformed ones —
    // a single bad record must not lose the whole queue (F14).
    const entries: OutboxEntry[] = [];
    let dropped = 0;
    for (const e of list) {
      if (e != null && typeof e === 'object' && typeof (e as OutboxEntry).clientId === 'string') {
        entries.push(e as OutboxEntry);
      } else {
        dropped++;
      }
    }
    if (dropped > 0) {
      this.emitDiagnostic(
        'error',
        'outbox_corrupt',
        `dropped ${dropped} malformed outbox record(s)`,
        {
          dropped,
          kept: entries.length,
        },
      );
    }
    return entries;
  }

  private async outboxWrite(entries: OutboxEntry[]): Promise<void> {
    const s = this.secureStorage;
    if (s == null) return;
    if (entries.length === 0) await s.delete(OUTBOX_KEY);
    else await s.write(OUTBOX_KEY, JSON.stringify(entries));
  }

  private async outboxAdd(entry: OutboxEntry): Promise<void> {
    const entries = await this.outboxRead();
    if (entries.some((e) => e.clientId === entry.clientId)) return; // dedupe
    entries.push(entry);
    await this.outboxWrite(entries);
  }

  private async outboxRemove(clientId: string): Promise<void> {
    const entries = await this.outboxRead();
    const next = entries.filter((e) => e.clientId !== clientId);
    if (next.length !== entries.length) await this.outboxWrite(next);
  }

  /** Re-POST every queued send in order with its original clientId (server
   *  upserts → no duplicate). Stops on a transient error (network offline, a
   *  5xx server blip, or a 429 rate-limit) leaving the entry queued for the
   *  next flush; only a genuinely terminal per-message reject (e.g. 400
   *  validation) drops + flags the bubble for tap-to-retry. Single-flight. */
  private async flushOutbox(): Promise<void> {
    if (this.flushingOutbox) return;
    this.flushingOutbox = true;
    try {
      const entries = await this.outboxRead();
      for (const entry of entries) {
        const api = this.api;
        if (api == null) break; // reset() landed
        try {
          const real = await api.sendMessage(entry.ticketId, entry.body, {
            clientId: entry.clientId,
            attachmentIds: entry.attachmentIds,
          });
          this.reconcileMessage(real);
          await this.outboxRemove(entry.clientId);
          this.clearUploads(entry.clientId);
        } catch (e) {
          // Transient — offline, a 5xx server blip, or a 429 rate-limit. Stop
          // the flush and leave every remaining entry queued; it retries on the
          // next reconnect/flush. Dropping these would silently lose the user's
          // message (resilience gap #10).
          if (e instanceof ClarioDeskError && e.code === 'unavailable') {
            this.setAvailable(false);
          }
          if (
            e instanceof ClarioDeskError &&
            (e.code === 'network' ||
              e.code === 'server' ||
              e.code === 'rate_limited' ||
              e.code === 'unavailable')
          ) {
            break;
          }
          // Genuinely terminal (e.g. a 400 validation reject for this one
          // message) — drop it + flag the bubble for tap-to-retry.
          if (!(e instanceof ClarioDeskError)) {
            // Unknown (non-typed) flush error — mirror Flutter: stop the drain
            // and KEEP the queue (don't drop). Leave a receipt with the
            // underlying error; it retries on the next reconnect/flush.
            this.emitDiagnostic('error', 'outbox_flush_error', 'unexpected outbox flush error', {
              error: String(e),
            });
            break;
          }
          // Genuinely terminal (typed) — drop just this entry + flag its bubble.
          this.setMessageState(entry.ticketId, `optimistic-${entry.clientId}`, {
            pending: false,
            failed: true,
          });
          this.emitDiagnostic(
            'error',
            'outbox_message_dropped',
            'queued message dropped (terminal)',
            {
              clientId: entry.clientId,
              ticketId: entry.ticketId,
              code: e.code,
            },
          );
          await this.outboxRemove(entry.clientId);
        }
      }
    } catch (e) {
      // The per-entry send is wrapped above; this outer catch covers the
      // secure-storage touches around it (outboxRead at the top, outboxRemove
      // in the terminal-drop path). A Keychain/Keystore failure (locked device,
      // decrypt-after-restore) must never escape this background call as an
      // unhandled rejection (never-crash, F13/#6) — the queue stays put and
      // retries on the next flush.
      this.emitDiagnostic('error', 'outbox_flush_error', 'outbox flush aborted (storage error)', {
        error: String(e),
      });
    } finally {
      this.flushingOutbox = false;
    }
  }

  // — Attachments (two-phase upload: sign → PUT/Stream → bind) ——————————

  /** Re-presign a sent image/file attachment whose short-lived GET expired. Does
   *  NOT mutate the cache — the caller swaps it in. */
  async refreshAttachmentUrl(id: string): Promise<Attachment> {
    const api = await this.ensureReady();
    return api.refreshAttachmentUrl(id);
  }

  /** Live upload progress (0..1) for an optimistic attachment by its stub id, or
   *  null once the send confirms / for an already-uploaded server attachment. */
  attachmentUploadProgress(localId: string): UploadProgressHandle | null {
    const subject = this.uploadProgress.get(localId);
    if (subject == null) return null;
    return {
      current: () => subject.current ?? 0,
      subscribe: (listener) => subject.subscribe(listener),
    };
  }

  /** Run a send's pending uploads, skipping any that already finished (so a
   *  retry only re-uploads the failures). Returns the bound attachment ids. */
  private async runPendingUploads(api: SignedClient, clientId: string): Promise<string[]> {
    const descriptors = this.pendingUploads.get(clientId) ?? [];
    const ids: string[] = [];
    for (const d of descriptors) {
      if (d.attachmentId != null) {
        ids.push(d.attachmentId);
        continue;
      }
      const id = await this.uploadOne(api, d);
      d.attachmentId = id;
      ids.push(id);
    }
    return ids;
  }

  /** Normalize (image→JPEG) → sign → upload one attachment; returns its id. */
  private async uploadOne(api: SignedClient, d: PendingUpload): Promise<string> {
    if (!this.runtimeConfig.features.attachments) {
      throw new ClarioDeskError('bad_request', 'attachments_disabled');
    }
    let { uri, mime, width, height } = {
      uri: d.att.uri,
      mime: d.att.mime,
      width: d.att.width,
      height: d.att.height,
    };
    let size = d.att.sizeBytes ?? 0;
    if (d.att.kind === 'image' && this.imageNormalizer != null) {
      const n = await this.imageNormalizer.toJpeg(d.att.uri, {
        maxEdge: IMAGE_MAX_EDGE,
        quality: IMAGE_JPEG_QUALITY,
      });
      uri = n.uri;
      mime = 'image/jpeg';
      width = n.width;
      height = n.height;
      size = n.sizeBytes;
    }
    const signed = await api.signAttachment({
      mime,
      size,
      filename: d.att.filename,
      width,
      height,
    });
    await this.uploader.put(
      signed.uploadUrl,
      { uri, mime, name: d.att.filename ?? 'file', kind: signed.kind },
      { onProgress: (p) => this.setUploadProgress(d.localId, p) },
    );
    this.setUploadProgress(d.localId, 1);
    return signed.attachmentId;
  }

  private newProgress(): ReplaySubject<number> {
    const s = new ReplaySubject<number>();
    s.next(0);
    return s;
  }

  private setUploadProgress(localId: string, fraction: number): void {
    let subject = this.uploadProgress.get(localId);
    if (subject == null) {
      subject = this.newProgress();
      this.uploadProgress.set(localId, subject);
    }
    subject.next(fraction);
  }

  private clearUploads(clientId: string): void {
    const descriptors = this.pendingUploads.get(clientId);
    if (descriptors == null) return;
    for (const d of descriptors) this.uploadProgress.delete(d.localId);
    this.pendingUploads.delete(clientId);
  }

  /** Centrifugo replayed the gap from history on resubscribe → open threads are
   *  caught up: `recovering`/`stale` → `live`. (SSE never calls this.) */
  private onRecovered(): void {
    this.transitionOpenThreads(new Set(['recovering', 'stale']), 'live');
  }

  /** Set `ticketId`'s sync state if a host is tracking it (no-op otherwise). */
  private setSync(ticketId: string, state: ConversationSyncState): void {
    const subject = this.syncByTicket.get(ticketId);
    if (subject == null || subject.current === state) return;
    subject.next(state);
  }

  /** Bulk-move every open thread currently in one of `from` to `to`. */
  private transitionOpenThreads(from: Set<ConversationSyncState>, to: ConversationSyncState): void {
    for (const subject of this.syncByTicket.values()) {
      const current = subject.current;
      if (current != null && from.has(current)) subject.next(to);
    }
  }

  // — Presence heartbeat (REALTIME_ARCHITECTURE §8) ————————————————————

  /** Skip redundant repaints — the heartbeat re-asserts the same value ~every
   *  25s, and only a genuine change should wake the "Active now" header. */
  private setAgentPresence(online: boolean): void {
    if (this.agentPresence.current === online) return;
    this.agentPresence.next(online);
  }

  private maybeStartHeartbeat(): void {
    if (this.foregrounded && this.connState === 'connected') this.startHeartbeat();
  }

  /** Begin beating presence every `heartbeatIntervalMs`. Beats once immediately
   *  so a fresh connection lights the dashboard dot without waiting a full
   *  interval. Idempotent. */
  private startHeartbeat(): void {
    if (this.heartbeatTimer != null) return;
    this.sendHeartbeat();
    const timer = setInterval(() => this.sendHeartbeat(), this.heartbeatIntervalMs);
    // Don't let the beat keep a Node process (tests) alive; no-op in RN.
    (timer as { unref?: () => void }).unref?.();
    this.heartbeatTimer = timer;
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer != null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private sendHeartbeat(): void {
    const api = this.api;
    if (api == null) return;
    const gen = this.generation;
    // Best-effort: presence is cosmetic and must never surface to the host.
    void api.presenceHeartbeat(this.visibleSupportSurface ?? undefined).then(
      (agentsOnline) => {
        if (gen === this.generation) this.setAgentPresence(agentsOnline);
      },
      () => {},
    );
  }

  /** Best-effort "going away" so the dashboard dot clears at once on background
   *  rather than decaying over the presence TTL. */
  private sendGoodbye(): void {
    const api = this.api;
    if (api == null) return;
    void api.presenceGoodbye().then(
      () => {},
      () => {},
    );
  }

  // — Push ——————————————————————————————————

  /** Resolve a token from the host's provider + register it; subscribe to
   *  rotations once per session. Best-effort — every failure is swallowed
   *  (push is an enhancement; the SDK works realtime-only without it). */
  private async registerPush(): Promise<void> {
    if (!this.runtimeConfig.features.pushRegistration) return;
    const provider = this.pushTokenProvider;
    if (provider == null) return;
    if (this.tokenRefreshUnsub == null) {
      try {
        this.tokenRefreshUnsub = provider.onTokenRefresh((t) => {
          void this.registerPushToken(t);
        });
      } catch (e) {
        // A throwing host provider seam must never reject the fire-and-forget
        // registerPush() caller as an unhandled rejection (never-crash, #6).
        this.emitDiagnostic(
          'warning',
          'push_register_failed',
          'push token-refresh subscribe failed',
          {
            error: String(e),
          },
        );
      }
    }
    try {
      const token = await provider.getToken();
      if (token != null && token !== '') await this.registerPushToken(token);
    } catch {
      // Token not ready yet (iOS pre-APNs / permission). onTokenRefresh and the
      // next foreground resync will catch it.
      this.emitDiagnostic('info', 'push_token_unavailable', 'push token not yet available');
    }
  }

  /** Register a push token directly. Deduped against the last value; best-effort. */
  async registerPushToken(token: string): Promise<void> {
    if (!this.runtimeConfig.features.pushRegistration) return;
    if (token === '' || token === this.registeredToken) return;
    try {
      const api = await this.ensureReady();
      await api.registerPushToken(token, { sdkVersion: SDK_VERSION });
      this.registeredToken = token;
    } catch {
      // Swallowed — retries on the next refresh/resume.
      this.emitDiagnostic('warning', 'push_register_failed', 'push token registration failed');
    }
  }

  isClarioMessage(data: Record<string, unknown>): boolean {
    return tryParsePushPayload(data) != null;
  }

  parsePushPayload(data: Record<string, unknown>): ClarioPushPayload | null {
    return this.currentPushPayload(data);
  }

  openTicketFromPush(data: Record<string, unknown>): ClarioPushPayload | null {
    const payload = this.currentPushPayload(data);
    if (payload != null) this.catchUpAfterReconnect();
    return payload;
  }

  /** Resolve a valid notification to an authorized destination. Old payloads
   *  and expired targets safely fall back to the support inbox. */
  async resolvePushTarget(data: Record<string, unknown>): Promise<ClarioPushTarget | null> {
    const payload = this.currentPushPayload(data);
    if (payload == null) return null;
    if (payload.deliveryId == null) {
      this.catchUpAfterReconnect();
      return { kind: 'inbox' };
    }
    try {
      const api = await this.ensureReady();
      const target = await api.resolvePushTarget(payload);
      this.catchUpAfterReconnect();
      return target;
    } catch {
      this.catchUpAfterReconnect();
      return { kind: 'inbox' };
    }
  }

  async setVisibleSupportSurface(surface: SupportSurface): Promise<void> {
    if (surface.kind === 'ticket' && surface.ticketId === '') return;
    this.visibleSupportSurface = surface;
    if (!this.foregrounded) return;
    await this.writeVisibleSupportSurface(surface);
  }

  async clearVisibleSupportSurface(): Promise<void> {
    this.visibleSupportSurface = null;
    await this.clearRemoteVisibleSupportSurface();
  }

  private async writeVisibleSupportSurface(surface: SupportSurface): Promise<void> {
    try {
      const api = await this.ensureReady();
      const gen = this.generation;
      await this.serializeSurfaceMutation(async () => {
        if (gen !== this.generation || api !== this.api || !this.foregrounded) return;
        await api.setVisibleSupportSurface(surface);
      });
    } catch {
      this.emitDiagnostic(
        'info',
        'support_visibility_unavailable',
        'support visibility lease was not updated',
      );
    }
  }

  private async clearRemoteVisibleSupportSurface(): Promise<void> {
    const api = this.api;
    if (api == null) return;
    const gen = this.generation;
    try {
      await this.serializeSurfaceMutation(async () => {
        if (gen !== this.generation || api !== this.api) return;
        await api.clearVisibleSupportSurface();
      });
    } catch {
      // Lease expiry plus the bounded server fallback make this fail-safe.
    }
  }

  private serializeSurfaceMutation(action: () => Promise<void>): Promise<void> {
    const next = this.surfaceMutationTail.then(action);
    this.surfaceMutationTail = next.catch(() => {});
    return next;
  }

  private currentPushPayload(data: Record<string, unknown>): ClarioPushPayload | null {
    const payload = tryParsePushPayload(data);
    const api = this.api;
    if (
      payload == null ||
      api == null ||
      payload.deviceId !== api.deviceId ||
      payload.identityEpoch !== api.identityEpoch
    ) {
      return null;
    }
    return payload;
  }

  subscribePushOpened(listener: (ticketId: string) => void): () => void {
    return this.pushOpened.subscribe(listener);
  }

  async getNotificationPreferences(): Promise<NotificationPreferences> {
    const api = await this.ensureReady();
    return api.getNotificationPreferences();
  }

  async setNotificationPreferences(p: {
    pushEnabled?: boolean;
    quietHoursStart?: string;
    quietHoursEnd?: string;
    clearQuietHours?: boolean;
    timezone?: string;
  }): Promise<NotificationPreferences> {
    const api = await this.ensureReady();
    return api.updateNotificationPreferences(p);
  }

  private teardownPush(): void {
    this.tokenRefreshUnsub?.();
    this.tokenRefreshUnsub = null;
    this.registeredToken = null;
  }

  // — App lifecycle (foreground gate for the heartbeat) ————————————————

  private setupAppState(): void {
    this.foregrounded = true;
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const rn = require('react-native') as {
        AppState?: {
          currentState?: string | null;
          addEventListener?: (
            type: 'change',
            handler: (state: string) => void,
          ) => { remove: () => void } | void;
        };
      };
      const appState = rn.AppState;
      if (appState?.addEventListener == null) return;
      this.foregrounded = appState.currentState == null || appState.currentState === 'active';
      const sub = appState.addEventListener('change', (state) => this.onAppStateChange(state));
      this.appStateSub = sub && typeof sub.remove === 'function' ? sub : null;
    } catch {
      // No react-native (Node tests) — assume foreground; the heartbeat then
      // gates on realtime-open only.
      this.foregrounded = true;
    }
  }

  private teardownAppState(): void {
    this.appStateSub?.remove();
    this.appStateSub = null;
    if (this.graceTimer != null) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
    this.foregrounded = true;
  }

  // — Connectivity-driven reconnect (Flutter `connectivity_plus` parity) ————

  private setupConnectivity(): void {
    this.lastKnownOnline = true;
    const provider = this.connectivityProvider;
    if (provider == null) return;
    try {
      this.connectivityUnsub = provider.subscribe((online) => {
        this.lastKnownOnline = online;
        if (!online) return;
        if (this.api == null) return;
        // Network's back — skip the transport's backoff and reconnect now.
        this.transport?.wake();
        // Recover a transient offline-at-init bootstrap failure now that we're
        // back online (B4); only then drain (the flush needs a registered
        // device). If bootstrap already succeeded this is the resolved future,
        // so the flush runs immediately.
        const boot = this.reprobeBootstrap();
        boot?.then(
          () => {
            this.transport?.wake();
            void this.flushOutbox();
          },
          () => {
            // Still failing — the next connectivity event retries.
          },
        );
      });
    } catch {
      // A misbehaving provider must never break init — the transport's own
      // loop still recovers, just less eagerly.
      this.connectivityUnsub = null;
    }
  }

  private teardownConnectivity(): void {
    try {
      this.connectivityUnsub?.();
    } catch {
      // ignore
    }
    this.connectivityUnsub = null;
    this.lastKnownOnline = true;
  }

  private onAppStateChange(state: string): void {
    const active = state === 'active';
    if (active === this.foregrounded) return;
    this.foregrounded = active;
    if (active) this.onResumed();
    else this.onBackgrounded();
  }

  private onResumed(): void {
    if (this.graceTimer != null) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
    if (this.api == null) return;
    // Recover a transient offline-at-init bootstrap failure on foreground (B4).
    // A null future means never-init'd / post-reset / terminal — nothing to
    // resume.
    const boot = this.reprobeBootstrap();
    if (boot == null) return;
    // Connectivity gate: if the radio is off, don't thrash — the connectivity
    // listener (or the transport's own loop) reconnects when it returns.
    if (!this.lastKnownOnline) return;
    // Rebuild the socket if the grace timer tore it down; nudge a held-but-dead
    // one; reconcile any gap.
    this.ensureRealtimeOpen();
    this.transport?.wake();
    this.catchUpAfterReconnect();
    if (this.connState === 'connected') this.maybeStartHeartbeat();
    // Gate the outbox flush behind the bootstrap resolving (the flush needs a
    // registered device); on a fresh re-probe also re-wake so the newly
    // registered device reconnects at once. If bootstrap already succeeded this
    // is the resolved future, so the flush runs immediately.
    boot.then(
      () => {
        this.transport?.wake();
        const surface = this.visibleSupportSurface;
        if (surface != null && this.foregrounded) void this.writeVisibleSupportSurface(surface);
        void this.flushOutbox();
      },
      () => {},
    );
  }

  private onBackgrounded(): void {
    if (this.api == null) return;
    // Stop asserting presence the instant we leave the foreground.
    this.stopHeartbeat();
    // Stop suppressing alerts immediately, while retaining the desired local
    // route so foregrounding can restore its short-lived lease.
    void this.clearRemoteVisibleSupportSurface();
    // Hold the socket for a quick app flip; tear it down only if still
    // backgrounded when the grace timer fires.
    if (this.graceTimer == null) {
      const timer = setTimeout(() => {
        this.graceTimer = null;
        this.suspendTransport();
      }, this.backgroundGraceMs);
      (timer as { unref?: () => void }).unref?.();
      this.graceTimer = timer;
    }
  }

  /** Tear the socket down while backgrounded to free the server connection +
   *  battery. Caches stay so resume paints instantly; onResumed rebuilds it. */
  private suspendTransport(): void {
    this.sendGoodbye();
    const t = this.transport;
    this.transport = null;
    this.transportRunner = null;
    if (t != null) void t.stop();
  }

  private handleSseEvent(raw: string): void {
    let json: Record<string, unknown>;
    try {
      json = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (json.type === 'support_state_changed') {
      const api = this.api;
      if (
        api == null ||
        json.deviceId !== api.deviceId ||
        json.identityEpoch !== api.identityEpoch
      ) {
        return;
      }
      this.catchUpAfterReconnect();
      return;
    }
    const kind = json.kind as string | undefined;
    if (kind == null) return;
    // Wire shape mirrors the server's publish to
    // ch.user (SDK shape — appId / endUserId / agentUserId stripped). The user
    // channel receives 'ticket.message_added' from agent writes, 'ticket.read'
    // when support advances the read pointer, 'agent.typing' while support is
    // composing, 'agent_presence.changed' when an agent connects/leaves, plus
    // 'device.revoked' from server-side revocation; 'ticket.created' /
    // 'ticket.status_changed' are handled defensively in case the topology grows.
    switch (kind) {
      case 'ticket.created':
      case 'ticket.message_added': {
        const ticketJson = json.ticket as Record<string, unknown> | undefined;
        const messageJson = json.message as Record<string, unknown> | undefined;
        if (ticketJson) this.mergeTicket(ticketFromJson(ticketJson));
        if (messageJson) this.mergeMessage(messageFromJson(messageJson));
        break;
      }
      case 'ticket.status_changed':
      case 'ticket.read': {
        // 'ticket.read' carries the advanced lastReadAt pointer (SDK shape) so
        // own-message "read" ticks light up live; both kinds are a ticket merge.
        const ticketJson = json.ticket as Record<string, unknown> | undefined;
        if (ticketJson) this.mergeTicket(ticketFromJson(ticketJson));
        break;
      }
      case 'agent.typing': {
        const ticketId = json.ticketId as string | undefined;
        const typing = json.typing as boolean | undefined;
        if (ticketId != null && typing != null) this.applyAgentTyping(ticketId, typing);
        break;
      }
      case 'agent_presence.changed': {
        // App-level: a support agent connected (dashboard/agent app) or the last
        // one left. Flips the "Active now" header live for every open thread.
        const online = json.online as boolean | undefined;
        if (online != null) this.setAgentPresence(online);
        break;
      }
      case 'device.revoked':
        // Server revoked this device — tear down so the next call re-registers.
        // reset() touches secure storage (wipeAll); guard the fire-and-forget
        // call so a storage failure can't surface as an unhandled rejection
        // (never-crash, #6). Hosts that await reset() directly still see errors.
        void this.reset().catch((e) => {
          this.emitDiagnostic('error', 'reset_failed', 'device.revoked reset failed', {
            error: String(e),
          });
        });
        break;
    }
    const deliveryId = json.deliveryId;
    const ticketId = (json.ticket as Record<string, unknown> | undefined)?.id;
    if (typeof deliveryId === 'string' && deliveryId !== '' && typeof ticketId === 'string') {
      this.scheduleVisibilityAck(deliveryId, ticketId);
    }
  }

  private scheduleVisibilityAck(deliveryId: string, ticketId: string): void {
    if (
      !this.foregrounded ||
      !this.surfaceMatchesTicket(this.visibleSupportSurface, ticketId) ||
      this.visibilityAcksInFlight.has(deliveryId)
    ) {
      return;
    }
    this.visibilityAcksInFlight.add(deliveryId);
    const afterFrame = (callback: () => void) => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => callback());
      else setTimeout(callback, 0);
    };
    afterFrame(() => {
      if (!this.foregrounded || !this.surfaceMatchesTicket(this.visibleSupportSurface, ticketId)) {
        this.visibilityAcksInFlight.delete(deliveryId);
        return;
      }
      const api = this.api;
      if (api == null) {
        this.visibilityAcksInFlight.delete(deliveryId);
        return;
      }
      void api.acknowledgeVisibleDelivery(deliveryId).then(
        () => this.visibilityAcksInFlight.delete(deliveryId),
        () => this.visibilityAcksInFlight.delete(deliveryId),
      );
    });
  }

  private surfaceMatchesTicket(surface: SupportSurface | null, ticketId: string): boolean {
    return surface?.kind === 'inbox' || (surface?.kind === 'ticket' && surface.ticketId === ticketId);
  }

  /**
   * Apply an inbound agent-typing event to `ticketId`'s typing subject. Mirrors
   * the Flutter `_setTyping`: flips to the event value and, when `true`, arms a
   * 6s self-heal timer so a lost "stopped typing" event never sticks the
   * indicator on forever. Distinct from the public `setTyping`, which relays the
   * END USER's own typing to the server.
   */
  private applyAgentTyping(ticketId: string, typing: boolean): void {
    const subject = this.typingSubject(ticketId);
    const existing = this.typingTimers.get(ticketId);
    if (existing != null) {
      clearTimeout(existing);
      this.typingTimers.delete(ticketId);
    }
    subject.next(typing);
    if (typing) {
      this.typingTimers.set(
        ticketId,
        setTimeout(() => {
          this.typingByTicket.get(ticketId)?.next(false);
          this.typingTimers.delete(ticketId);
        }, AGENT_TYPING_TTL_MS),
      );
    }
  }

  /** Cancel every pending agent-typing self-heal timer. */
  private disposeTypingTimers(): void {
    this.typingTimers.forEach((t) => clearTimeout(t));
    this.typingTimers.clear();
  }

  private messageSubject(ticketId: string): ReplaySubject<Message[]> {
    let subject = this.messagesByTicket.get(ticketId);
    if (!subject) {
      subject = new ReplaySubject<Message[]>();
      this.messagesByTicket.set(ticketId, subject);
    }
    return subject;
  }

  private typingSubject(ticketId: string): ReplaySubject<boolean> {
    let subject = this.typingByTicket.get(ticketId);
    if (!subject) {
      subject = new ReplaySubject<boolean>();
      this.typingByTicket.set(ticketId, subject);
    }
    return subject;
  }

  private syncSubject(ticketId: string): ReplaySubject<ConversationSyncState> {
    let subject = this.syncByTicket.get(ticketId);
    if (!subject) {
      subject = new ReplaySubject<ConversationSyncState>();
      this.syncByTicket.set(ticketId, subject);
    }
    return subject;
  }

  private replaceTickets(list: Ticket[]): void {
    this.tickets.next(sortTickets(list));
  }

  private mergeTicket(t: Ticket): void {
    const current = this.tickets.current ?? [];
    const idx = current.findIndex((x) => x.id === t.id);
    const next = [...current];
    if (idx >= 0) next[idx] = t;
    else next.push(t);
    this.tickets.next(sortTickets(next));
  }

  private replaceMessages(ticketId: string, list: Message[]): void {
    this.messageSubject(ticketId).next(sortMessages(list));
  }

  private mergeMessage(m: Message): void {
    const subject = this.messageSubject(m.ticketId);
    const current = subject.current ?? [];
    if (current.some((x) => x.id === m.id)) return;
    if (m.clientId != null) {
      const idx = current.findIndex((x) => x.clientId != null && x.clientId === m.clientId);
      if (idx >= 0) {
        const next = [...current];
        next[idx] = carryLocalPreviews(current[idx]!, m);
        subject.next(next);
        return;
      }
    }
    subject.next(sortMessages([...current, m]));
  }

  private reconcileMessage(real: Message): void {
    const subject = this.messageSubject(real.ticketId);
    const current = subject.current ?? [];
    if (current.some((x) => x.id === real.id)) return;
    const idx =
      real.clientId == null
        ? -1
        : current.findIndex((x) => x.clientId != null && x.clientId === real.clientId);
    if (idx >= 0) {
      const next = [...current];
      next[idx] = carryLocalPreviews(current[idx]!, real);
      subject.next(next);
      return;
    }
    subject.next(sortMessages([...current, real]));
  }

  /** Override the local-only send-state flags on a cached optimistic message in
   *  place (matched by id). Every other field is server-owned and immutable. */
  private setMessageState(
    ticketId: string,
    id: string,
    flags: { pending: boolean; failed: boolean },
  ): void {
    const subject = this.messagesByTicket.get(ticketId);
    if (!subject) return;
    const current = subject.current ?? [];
    const idx = current.findIndex((x) => x.id === id);
    if (idx < 0) return;
    const next = [...current];
    next[idx] = {
      ...current[idx]!,
      pending: flags.pending,
      failed: flags.failed,
    };
    subject.next(next);
  }
}
