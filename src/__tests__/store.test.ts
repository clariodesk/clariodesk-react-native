import { ClarioDeskCore } from '../core/clariodesk-core';
import { ClarioDeskError } from '../core/errors';
import type { Message, Ticket } from '../core/models';
import { SignedClient } from '../core/signed-client';
import type { MinimalXhr } from '../core/sse-client';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage } from '../storage/secure-storage';

const ISO = '2026-06-03T10:00:00.000Z';

function ticketJson(id = 't1', lastMessageAt = ISO) {
  return {
    id,
    type: 'ticket',
    subject: 'Upload broken',
    status: 'open',
    createdAt: ISO,
    updatedAt: ISO,
    lastMessageAt,
  };
}

/**
 * Fake backend covering every endpoint the SDK touches. Ignores signatures.
 * `failSends` fails the first N message-POSTs (network-style) before letting
 * them through — used to exercise the failed-state + retry path.
 */
function makeFetch(
  opts: {
    failSends?: number;
    // 'network' kills the socket (→ code network); 'server'/'rate_limited'
    // return a transient 5xx/429 the outbox must KEEP queued; 'reject' is a
    // terminal 400 the outbox must DROP. See resilience gap #10.
    failMode?: 'network' | 'server' | 'rate_limited' | 'reject' | 'suspended';
    /** Fail the first N `GET /v1/sdk/tickets` with 503 — exercises the GET retry ladder. */
    failGets?: number;
  } = {}
) {
  let remainingFails = opts.failSends ?? 0;
  let remainingGetFails = opts.failGets ?? 0;
  const failMode = opts.failMode ?? 'network';
  const calls: { path: string; method: string }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const path = new URL(url).pathname;
    const method = init?.method ?? 'GET';
    calls.push({ path, method });
    const headers = { 'X-Server-Time': String(Math.floor(Date.now() / 1000)) };
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { ...headers, 'Content-Type': 'application/json' },
      });

    if (path === '/v1/sdk/devices/challenge')
      return json({ challenge: 'Y2g=', challengeExpiresAt: 0, serverTime: 0 }, 201);
    if (path === '/v1/sdk/devices') return json({ deviceId: 'dev_test', serverTime: 0 }, 201);
    if (path === '/v1/sdk/identify') return new Response(null, { status: 204, headers });
    if (path === '/v1/sdk/devices/revoke') return new Response(null, { status: 204, headers });
    if (path === '/v1/sdk/tickets' && method === 'GET') {
      if (remainingGetFails > 0) {
        remainingGetFails -= 1;
        return json({ error: 'unavailable' }, 503);
      }
      return json({ tickets: [ticketJson()] });
    }
    if (path === '/v1/sdk/tickets' && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      return json(
        {
          ticket: ticketJson('t-new'),
          message: {
            id: 'm-first',
            ticketId: 't-new',
            authorType: 'end_user',
            authorName: null,
            clientId: null,
            body: body.body,
            createdAt: ISO,
          },
        },
        201
      );
    }
    const msgMatch = path.match(/^\/v1\/sdk\/tickets\/([^/]+)\/messages$/);
    if (msgMatch && method === 'POST') {
      if (remainingFails > 0) {
        remainingFails -= 1;
        if (failMode === 'server') return json({ error: 'unavailable' }, 503);
        if (failMode === 'rate_limited') return json({ error: 'slow down' }, 429);
        if (failMode === 'reject') return json({ error: 'invalid' }, 400);
        if (failMode === 'suspended') return json({ error: 'app_suspended' }, 403);
        throw new TypeError('Network request failed');
      }
      const body = JSON.parse(String(init?.body));
      return json(
        {
          message: {
            id: 'server-msg-1',
            ticketId: msgMatch[1],
            authorType: 'end_user',
            authorName: null,
            clientId: body.clientId ?? null,
            body: body.body,
            createdAt: ISO,
          },
        },
        201
      );
    }
    const csatMatch = path.match(/^\/v1\/sdk\/tickets\/([^/]+)\/csat$/);
    if (csatMatch && method === 'POST') {
      const body = JSON.parse(String(init?.body));
      return json({
        ticket: {
          ...ticketJson(csatMatch[1]),
          status: 'closed',
          csatScore: body.score,
          csatComment: body.comment ?? null,
          csatRatedAt: ISO,
        },
      });
    }
    const getMatch = path.match(/^\/v1\/sdk\/tickets\/([^/]+)$/);
    if (getMatch && method === 'GET')
      return json({ ticket: ticketJson(getMatch[1]), messages: [] });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** XHR stub: stays pending until abort() (so SSE never spams the test loop). */
function xhrFactory(): MinimalXhr {
  return {
    readyState: 0,
    status: 0,
    responseText: '',
    onreadystatechange: null,
    onerror: null,
    open() {},
    setRequestHeader() {},
    send() {},
    abort() {
      this.onerror?.();
    },
    getResponseHeader() {
      return null;
    },
  };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const core = ClarioDeskCore.instance;

afterEach(async () => {
  if (core.isInitialized) await core.reset();
});

describe('ClarioDeskCore lifecycle', () => {
  it('bootstraps a fresh device and stores the deviceId', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl, calls } = makeFetch();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      xhrFactory,
    });
    expect(core.isInitialized).toBe(true);
    expect(await storage.read('clariodesk:device_id')).toBe('dev_test');
    expect(calls.some((c) => c.path === '/v1/sdk/devices/challenge')).toBe(true);
  });

  it('reuses an existing registration on re-init (no new challenge)', async () => {
    const storage = new InMemorySecureStorage();
    const deviceKey = new SoftwareDeviceKey(storage);
    const first = makeFetch();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey,
      fetchImpl: first.fetchImpl,
      xhrFactory,
    });
    const second = makeFetch();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey,
      fetchImpl: second.fetchImpl,
      xhrFactory,
    });
    expect(second.calls.some((c) => c.path === '/v1/sdk/devices/challenge')).toBe(false);
  });

  it('identify sets isIdentified', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      xhrFactory,
    });
    expect(core.isIdentified).toBe(false);
    await core.identify({ externalId: 'u1', email: 'u@x.com' });
    expect(core.isIdentified).toBe(true);
  });

  it('createTicket optimistically merges into the live inbox', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      xhrFactory,
    });

    let latest: Ticket[] = [];
    core.subscribeTickets((t) => (latest = t));
    await core.createTicket({ subject: 'S', body: 'B' });
    await flush();

    expect(latest.some((t) => t.id === 't-new')).toBe(true);
  });

  it('sendMessage replaces the optimistic bubble with the server row', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      xhrFactory,
    });

    let latest: Message[] = [];
    core.subscribeMessages('t1', (m) => (latest = m));
    await flush(); // prime (returns empty thread)

    await core.sendMessage('t1', 'hello');
    await flush();

    expect(latest).toHaveLength(1);
    expect(latest[0]?.id).toBe('server-msg-1');
    expect(latest[0]?.pending).toBe(false);
    expect(latest[0]?.body).toBe('hello');
  });

  it('a terminal (400) send rejection flags the bubble failed (tap-to-retry)', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch({ failSends: 1, failMode: 'reject' });
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
    });

    let latest: Message[] = [];
    core.subscribeMessages('t1', (m) => (latest = m));
    await flush(); // prime (returns empty thread)

    await expect(core.sendMessage('t1', 'hello')).rejects.toBeDefined();
    await flush();

    // Bubble survives (not rolled back), flagged failed not pending, and is
    // dropped from the auto-flush queue (a terminal error won't self-heal).
    expect(latest).toHaveLength(1);
    expect(latest[0]?.body).toBe('hello');
    expect(latest[0]?.pending).toBe(false);
    expect(latest[0]?.failed).toBe(true);
    expect(latest[0]?.clientId).not.toBeNull();
    expect(await storage.read('clariodesk:outbox')).toBeNull();
  });

  it('an offline (network) send stays pending + queued, then flushes on reconnect', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch({ failSends: 1 }); // network failure
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
    });

    let latest: Message[] = [];
    core.subscribeMessages('t1', (m) => (latest = m));
    await flush();

    // Offline send: rejects, but the bubble stays pending (NOT failed) and the
    // outbox holds it for an auto-flush.
    await expect(core.sendMessage('t1', 'hello')).rejects.toBeDefined();
    await flush();
    expect(latest[0]?.pending).toBe(true);
    expect(latest[0]?.failed).toBe(false);
    const queued = JSON.parse((await storage.read('clariodesk:outbox'))!);
    expect(queued).toHaveLength(1);
    expect(queued[0].body).toBe('hello');

    // Reconnect (second POST now succeeds) → the queued send flushes, the
    // bubble reconciles to the server row, and the outbox empties — no dup.
    await core['flushOutbox']();
    await flush();
    expect(latest).toHaveLength(1);
    expect(latest[0]?.id).toBe('server-msg-1');
    expect(latest[0]?.pending).toBe(false);
    expect(await storage.read('clariodesk:outbox')).toBeNull();
  });

  it('a 5xx (server) send stays pending + queued, not dropped (gap #10)', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch({ failSends: 1, failMode: 'server' });
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
    });

    let latest: Message[] = [];
    core.subscribeMessages('t1', (m) => (latest = m));
    await flush();

    // A 5xx is transient: the send rejects but the bubble stays pending (NOT
    // failed) and the durable outbox keeps it — the old bug dropped it here.
    const err = await core.sendMessage('t1', 'hello').then(
      () => null,
      (e) => e
    );
    expect(err?.code).toBe('server');
    await flush();
    expect(latest[0]?.pending).toBe(true);
    expect(latest[0]?.failed).toBe(false);
    const queued = JSON.parse((await storage.read('clariodesk:outbox'))!);
    expect(queued).toHaveLength(1);
    expect(queued[0].body).toBe('hello');

    // Flush (retry now succeeds) → reconciles to the server row, outbox empties.
    await core['flushOutbox']();
    await flush();
    expect(latest).toHaveLength(1);
    expect(latest[0]?.id).toBe('server-msg-1');
    expect(latest[0]?.pending).toBe(false);
    expect(await storage.read('clariodesk:outbox')).toBeNull();
  });

  it('a 429 (rate_limited) send stays pending + queued, not dropped (gap #10)', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch({ failSends: 1, failMode: 'rate_limited' });
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
    });

    let latest: Message[] = [];
    core.subscribeMessages('t1', (m) => (latest = m));
    await flush();

    const err = await core.sendMessage('t1', 'hello').then(
      () => null,
      (e) => e
    );
    expect(err?.code).toBe('rate_limited');
    await flush();
    expect(latest[0]?.pending).toBe(true);
    expect(latest[0]?.failed).toBe(false);
    const queued = JSON.parse((await storage.read('clariodesk:outbox'))!);
    expect(queued).toHaveLength(1);

    await core['flushOutbox']();
    await flush();
    expect(latest[0]?.id).toBe('server-msg-1');
    expect(await storage.read('clariodesk:outbox')).toBeNull();
  });

  it('sendApiKey bootstrap aborts at the timeout instead of hanging (gap #1)', async () => {
    // A cold-start blackhole: fetch never resolves but honours the abort signal,
    // exactly like a captive portal that holds the socket open and never replies.
    const hangingFetch = ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError'))
        );
      })) as typeof fetch;
    const storage = new InMemorySecureStorage();
    const client = new SignedClient({
      baseUrl: 'https://api.test',
      apiKey: 'pk_test_x',
      platform: 'ios',
      deviceKey: new SoftwareDeviceKey(storage),
      secureStorage: storage,
      fetchImpl: hangingFetch,
      requestTimeoutMs: 20,
    });
    const err = await client.bootstrap().then(
      () => null,
      (e) => e
    );
    expect(err).toBeInstanceOf(ClarioDeskError);
    expect(err.code).toBe('network');
    expect(String(err.message)).toMatch(/timed out/);
  });

  it('retryMessage re-sends in place and reconciles to the server row', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch({ failSends: 1, failMode: 'reject' });
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
    });

    let latest: Message[] = [];
    core.subscribeMessages('t1', (m) => (latest = m));
    await flush();

    await expect(core.sendMessage('t1', 'hello')).rejects.toBeDefined();
    await flush();
    expect(latest[0]?.failed).toBe(true);

    // Retry the failed bubble — second send succeeds; no duplicate row.
    await core.retryMessage(latest[0]!);
    await flush();

    expect(latest).toHaveLength(1);
    expect(latest[0]?.id).toBe('server-msg-1');
    expect(latest[0]?.failed).toBe(false);
    expect(latest[0]?.pending).toBe(false);
    expect(latest[0]?.body).toBe('hello');
  });

  it('retryMessage rejects a message with no clientId', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      xhrFactory,
    });

    const fromFetch: Message = {
      id: 'm-1',
      seq: null,
      ticketId: 't1',
      authorType: 'end_user',
      authorName: null,
      clientId: null,
      body: 'x',
      createdAt: new Date(),
      attachments: [],
      pending: false,
      failed: true,
    };
    await expect(core.retryMessage(fromFetch)).rejects.toThrow(/clientId/);
  });

  it('reset clears caches and identity', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      xhrFactory,
    });
    await core.identify({ externalId: 'u1' });

    let latest: Ticket[] = [];
    core.subscribeTickets((t) => (latest = t));
    await core.fetchTickets();
    await flush();
    expect(latest.length).toBeGreaterThan(0);

    await core.reset();
    expect(core.isIdentified).toBe(false);
    expect(await storage.read('clariodesk:device_id')).toBeNull();
    expect(latest).toHaveLength(0);
  });

  it('subscribeState emits init → identify transitions (backs useClarioDesk)', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch();
    const states: { isInitialized: boolean; isIdentified: boolean }[] = [];
    core.subscribeState((s) => states.push(s));
    await flush();
    // Ignore the replayed baseline — its value depends on prior tests' history
    // on this shared singleton. We assert only the transitions this test causes.
    states.length = 0;

    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      xhrFactory,
    });
    await core.identify({ externalId: 'u1' });
    await flush();

    expect(states).toContainEqual({ isInitialized: true, isIdentified: false });
    expect(states.at(-1)).toEqual({ isInitialized: true, isIdentified: true });
  });

  it('submitCsat merges the rating into the cached ticket', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
    });

    let latest: Ticket[] = [];
    core.subscribeTickets((t) => (latest = t));
    await core.fetchTickets();
    await flush();

    await core.submitCsat('t1', 5, { comment: 'great' });
    await flush();

    const t = latest.find((x) => x.id === 't1');
    expect(t?.csatScore).toBe(5);
    expect(t?.csatComment).toBe('great');
    expect(t?.status).toBe('closed');
  });

  it('onDiagnostic fires with a receipt when a send is terminally rejected', async () => {
    const seen: { level: string; code: string }[] = [];
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch({ failSends: 1, failMode: 'reject' }); // 400
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
      onDiagnostic: (d) => seen.push(d),
    });
    core.subscribeMessages('t1', () => {});
    await flush();
    await expect(core.sendMessage('t1', 'bad')).rejects.toBeDefined();
    await flush();
    expect(seen.some((d) => d.code === 'send_failed_terminal')).toBe(true);
  });

  it('diagnostics() returns a pasteable health snapshot', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
    });
    const d = await core.diagnostics();
    expect(d.sdkPlatform).toBe('react-native');
    expect(d.isInitialized).toBe(true);
    expect(d.outboxDepth).toBe(0);
    expect(Array.isArray(d.lastErrorCodes)).toBe(true);
    expect(typeof d.sdkVersion).toBe('string');
  });

  it('a host onDiagnostic sink that throws cannot crash the SDK (never-crash §8.1)', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch({ failSends: 1, failMode: 'reject' });
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
      onDiagnostic: () => {
        throw new Error('host sink blew up');
      },
    });
    core.subscribeMessages('t1', () => {});
    await flush();
    // The terminal send still rejects with a ClarioDeskError — NOT the host's
    // thrown Error — because the diagnostic emit is guarded.
    await expect(core.sendMessage('t1', 'bad')).rejects.toBeInstanceOf(ClarioDeskError);
  });

  it('a terminal app_suspended keeps the queued write + flips availability', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch({ failSends: 1, failMode: 'suspended' });
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
    });
    expect(core.isAvailable).toBe(true);
    core.subscribeMessages('t1', () => {});
    await flush();

    const err = await core.sendMessage('t1', 'during suspension').then(
      () => null,
      (e) => e
    );
    expect(err?.code).toBe('unavailable');
    await flush();
    // §3: a terminal state stops new activity but the queued write is preserved.
    const stored = await storage.read('clariodesk:outbox');
    expect(JSON.parse(stored!)).toHaveLength(1);
    expect(core.isAvailable).toBe(false);
  });

  it('a corrupt outbox is quarantined, not wedged, and reported (F14)', async () => {
    const seen: { code: string }[] = [];
    const storage = new InMemorySecureStorage();
    await storage.write('clariodesk:outbox', '{ this is not json');
    const { fetchImpl } = makeFetch();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
      onDiagnostic: (d) => seen.push(d),
    });
    const d = await core.diagnostics();
    expect(d.outboxDepth).toBe(0); // queue not wedged
    expect(seen.some((x) => x.code === 'outbox_corrupt')).toBe(true);
    expect(await storage.read('clariodesk:outbox:quarantine')).toContain('not json');
  });

  it('a transient 5xx on a GET self-heals via the inline retry ladder (F2/F3)', async () => {
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch({ failGets: 1 }); // one 503 then success
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
    });
    const tickets = await core.fetchTickets();
    expect(tickets.length).toBeGreaterThan(0); // retried inline, recovered
  });

  it('throws not_initialized before init', () => {
    const fresh = ClarioDeskCore.instance; // same singleton; just assert guard
    void fresh;
    expect(() => core.subscribeTickets(() => {})).toThrow(/init\(\)/);
  });
});
