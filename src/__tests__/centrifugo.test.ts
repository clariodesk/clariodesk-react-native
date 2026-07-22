import { ClarioDeskCore } from '../core/clariodesk-core';
import type { ClarioDeskConnectionState, Message } from '../core/models';
import type {
  CentrifugeClientLike,
  CentrifugeEventCtx,
  CentrifugeFactory,
  CentrifugeSubscriptionLike,
} from '../core/realtime/centrifugo-transport';
import type { MinimalXhr } from '../core/sse-client';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage } from '../storage/secure-storage';

const ISO = '2026-06-03T10:00:00.000Z';
const ticketJson = (id = 't1') => ({
  id,
  type: 'ticket',
  subject: 'S',
  status: 'open',
  createdAt: ISO,
  updatedAt: ISO,
  lastMessageAt: ISO,
});

class FakeSub implements CentrifugeSubscriptionLike {
  private readonly handlers: Record<string, (ctx: CentrifugeEventCtx) => void> = {};
  on(event: string, handler: (ctx: CentrifugeEventCtx) => void): void {
    this.handlers[event] = handler;
  }
  subscribe(): void {}
  unsubscribe(): void {}
  emitPublication(data: unknown): void {
    this.handlers.publication?.({ data });
  }
  emitSubscribed(recovered: boolean): void {
    this.handlers.subscribed?.({ recovered });
  }
}

class FakeClient implements CentrifugeClientLike {
  private readonly handlers: Record<string, (ctx: CentrifugeEventCtx) => void> = {};
  readonly subs: FakeSub[] = [];
  on(event: string, handler: (ctx: CentrifugeEventCtx) => void): void {
    this.handlers[event] = handler;
  }
  newSubscription(): FakeSub {
    const s = new FakeSub();
    this.subs.push(s);
    return s;
  }
  removeSubscription(): void {}
  connect(): void {}
  disconnect(): void {}
  emitConnecting(): void {
    this.handlers.connecting?.({});
  }
  emitConnected(): void {
    this.handlers.connected?.({});
  }
  emitDisconnected(code: number): void {
    this.handlers.disconnected?.({ code });
  }
}

function makeFactory() {
  const clients: FakeClient[] = [];
  const factory: CentrifugeFactory = {
    createClient: () => {
      const c = new FakeClient();
      clients.push(c);
      return c;
    },
    UnauthorizedError: class extends Error {},
  };
  return { clients, factory };
}

function makeFetch(opts: { realtimeDisabled?: boolean } = {}) {
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const path = new URL(url).pathname;
    const method = init?.method ?? 'GET';
    const headers = { 'X-Server-Time': String(Math.floor(Date.now() / 1000)) };
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), {
        status,
        headers: { ...headers, 'Content-Type': 'application/json' },
      });
    if (path === '/v1/sdk/devices/challenge')
      return json({ challenge: 'Y2g=', challengeExpiresAt: 0, serverTime: 0 }, 201);
    if (path === '/v1/sdk/devices') return json({ deviceId: 'dev_test', serverTime: 0 }, 201);
    if (path === '/v1/sdk/realtime/token') {
      if (opts.realtimeDisabled) return json({ error: 'realtime not enabled' }, 503);
      return json({ token: 'cf_tok', url: 'https://rt.test', channel: 'personal:test' });
    }
    if (path === '/v1/sdk/realtime/subscribe')
      return json({ token: 'sub_tok', channel: 'ticket:test' });
    if (path === '/v1/sdk/tickets' && method === 'GET')
      return json({ tickets: [ticketJson()], agentsOnline: false });
    if (path === '/v1/sdk/devices/revoke') return new Response(null, { status: 204, headers });
    const get = path.match(/^\/v1\/sdk\/tickets\/([^/]+)$/);
    if (get && method === 'GET') return json({ ticket: ticketJson(get[1]), messages: [] });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl };
}

/** SSE handshake-completing XHR (for the 503-fallback test). */
function connectingXhrFactory(): MinimalXhr {
  const xhr: MinimalXhr = {
    readyState: 0,
    status: 0,
    responseText: '',
    onreadystatechange: null,
    onerror: null,
    open() {},
    setRequestHeader() {},
    send() {
      setTimeout(() => {
        xhr.readyState = 2;
        xhr.status = 200;
        xhr.onreadystatechange?.();
        xhr.readyState = 3;
        xhr.onreadystatechange?.();
      }, 0);
    },
    abort() {
      xhr.onerror?.();
    },
    getResponseHeader(name) {
      return name === 'X-Server-Time' ? String(Math.floor(Date.now() / 1000)) : null;
    },
  };
  return xhr;
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
async function waitFor(cond: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  if (!cond()) throw new Error('waitFor timed out');
}
const dedupe = <T>(xs: T[]): T[] => xs.filter((x, i) => i === 0 || xs[i - 1] !== x);
const core = ClarioDeskCore.instance;

afterEach(async () => {
  if (core.isInitialized) await core.reset();
});

async function bootCentrifugo(
  factory: CentrifugeFactory,
  fetchImpl: typeof fetch,
  xhr?: () => MinimalXhr
): Promise<void> {
  const storage = new InMemorySecureStorage();
  await core.init({
    apiKey: 'pk_test_x',
    baseUrl: 'https://api.test',
    secureStorage: storage,
    deviceKey: new SoftwareDeviceKey(storage),
    fetchImpl,
    experimentalCentrifugo: true,
    centrifugeFactory: factory,
    xhrFactory: xhr,
  });
}

describe('Centrifugo transport', () => {
  it('selects Centrifugo, reaches connected, and a publication mutates the cache', async () => {
    const { clients, factory } = makeFactory();
    await bootCentrifugo(factory, makeFetch().fetchImpl);

    const conn: ClarioDeskConnectionState[] = [];
    core.subscribeConnection((s) => conn.push(s));
    let msgs: Message[] = [];
    core.subscribeMessages('t1', (m) => (msgs = m));

    await waitFor(() => clients.length >= 1); // token minted → client created
    const client = clients[0]!;
    client.emitConnected();
    await flush();
    expect(conn).toContain('connected');

    // A publication on the always-on personal channel feeds the event handler.
    client.subs[0]!.emitPublication({
      kind: 'ticket.message_added',
      ticket: ticketJson('t1'),
      message: {
        id: 'cf-msg',
        ticketId: 't1',
        authorType: 'agent',
        authorName: 'Sam',
        body: 'via centrifugo',
        createdAt: ISO,
      },
    });
    await flush();
    expect(msgs.some((m) => m.id === 'cf-msg' && m.body === 'via centrifugo')).toBe(true);
  });

  it('maps centrifuge states and latches fatal on an unauthorized disconnect', async () => {
    const { clients, factory } = makeFactory();
    await bootCentrifugo(factory, makeFetch().fetchImpl);

    const conn: ClarioDeskConnectionState[] = [];
    core.subscribeConnection((s) => conn.push(s));
    await waitFor(() => clients.length >= 1);
    const c = clients[0]!;

    c.emitConnected();
    await flush();
    c.emitConnecting(); // after a connect → transient drop
    await flush();
    c.emitConnected();
    await flush();
    c.emitDisconnected(1); // unauthorized code → fatal
    await flush();
    c.emitConnecting(); // must NOT downgrade a latched fatal
    await flush();

    expect(dedupe(conn)).toEqual([
      'connecting',
      'connected',
      'reconnecting',
      'connected',
      'fatal',
    ]);
  });

  it('a non-first re-subscribe without recovery triggers a REST catch-up', async () => {
    const { clients, factory } = makeFactory();
    const fetchSpy: string[] = [];
    const base = makeFetch().fetchImpl;
    const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchSpy.push(new URL(url).pathname);
      return base(input, init);
    }) as typeof fetch;

    await bootCentrifugo(factory, fetchImpl);
    core.subscribeMessages('t1', () => {});
    await waitFor(() => clients.length >= 1);
    const sub = clients[0]!.subs[0]!;

    clients[0]!.emitConnected();
    await flush();
    sub.emitSubscribed(false); // first subscribe — covered by the prime, no catch-up
    await flush();
    const before = fetchSpy.filter((p) => p === '/v1/sdk/tickets').length;

    sub.emitSubscribed(false); // a real re-subscribe without recovery → REST since-pull
    await waitFor(
      () => fetchSpy.filter((p) => p === '/v1/sdk/tickets').length > before
    );
    expect(fetchSpy.filter((p) => p === '/v1/sdk/tickets').length).toBeGreaterThan(before);
  });

  it('falls back to SSE when the realtime token endpoint returns 503', async () => {
    const { clients, factory } = makeFactory();
    await bootCentrifugo(
      factory,
      makeFetch({ realtimeDisabled: true }).fetchImpl,
      connectingXhrFactory
    );

    const conn: ClarioDeskConnectionState[] = [];
    core.subscribeConnection((s) => conn.push(s));

    // Centrifugo mint → 503 → onUnavailable → SSE, which the connecting XHR opens.
    await waitFor(() => conn.includes('connected'));
    expect(conn).toContain('connected');
    expect(clients.length).toBe(0); // no centrifuge client was ever created
  });
});
