import { ClarioDeskCore } from '../core/clariodesk-core';
import type { ClarioDeskConnectionState, ConversationSyncState, Message } from '../core/models';
import { SseClient, type MinimalXhr } from '../core/sse-client';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage } from '../storage/secure-storage';

const ISO = '2026-06-03T10:00:00.000Z';

function ticketJson(id = 't1') {
  return {
    id,
    type: 'ticket',
    subject: 'S',
    status: 'open',
    createdAt: ISO,
    updatedAt: ISO,
    lastMessageAt: ISO,
  };
}

/** A scriptable SSE socket: the test drives connect / push / drop by hand. */
class FakeSocket implements MinimalXhr {
  readyState = 0;
  status = 0;
  responseText = '';
  onreadystatechange: (() => void) | null = null;
  onerror: (() => void) | null = null;
  aborted = false;
  open(): void {}
  setRequestHeader(): void {}
  send(): void {}
  abort(): void {
    this.aborted = true;
    this.onerror?.();
  }
  getResponseHeader(name: string): string | null {
    return name === 'X-Server-Time' ? String(Math.floor(Date.now() / 1000)) : null;
  }
  /** Complete the handshake: HEADERS_RECEIVED (200) → LOADING. */
  connect(): void {
    this.readyState = 2;
    this.status = 200;
    this.onreadystatechange?.();
    this.readyState = 3;
    this.onreadystatechange?.();
  }
  /** Deliver one SSE event frame. */
  push(json: string): void {
    this.responseText += `data: ${json}\n\n`;
    this.onreadystatechange?.();
  }
  drop(): void {
    this.onerror?.();
  }
}

function makeFetch() {
  const calls: Array<{ path: string; method: string; body: Record<string, unknown> | null }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const path = new URL(url).pathname;
    const method = init?.method ?? 'GET';
    const body = init?.body != null ? JSON.parse(String(init.body)) : null;
    calls.push({ path, method, body });
    const headers = { 'X-Server-Time': String(Math.floor(Date.now() / 1000)) };
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), {
        status,
        headers: { ...headers, 'Content-Type': 'application/json' },
      });
    if (path === '/v1/sdk/devices/challenge')
      return json({ challenge: 'Y2g=', challengeExpiresAt: 0, serverTime: 0 }, 201);
    if (path === '/v1/sdk/devices') return json({ deviceId: 'dev_test', serverTime: 0 }, 201);
    if (path === '/v1/sdk/realtime/connect-grant') return json({ grant: 'grant_test' });
    if (path === '/v1/sdk/push/visibility' || path === '/v1/sdk/push/ack')
      return new Response(null, { status: 204, headers });
    if (path === '/v1/sdk/tickets' && method === 'GET')
      return json({ tickets: [ticketJson()], agentsOnline: false });
    if (path === '/v1/sdk/devices/revoke') return new Response(null, { status: 204, headers });
    const getMatch = path.match(/^\/v1\/sdk\/tickets\/([^/]+)$/);
    if (getMatch && method === 'GET')
      return json({ ticket: ticketJson(getMatch[1]), messages: [] });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  if (!cond()) throw new Error('waitFor timed out');
}
function dedupe<T>(xs: T[]): T[] {
  return xs.filter((x, i) => i === 0 || xs[i - 1] !== x);
}

const core = ClarioDeskCore.instance;

afterEach(async () => {
  if (core.isInitialized) await core.reset();
});

async function bootSse(factory: () => MinimalXhr, fetchImpl = makeFetch().fetchImpl): Promise<void> {
  const storage = new InMemorySecureStorage();
  await core.init({
    apiKey: 'pk_test_x',
    baseUrl: 'https://api.test',
    secureStorage: storage,
    deviceKey: new SoftwareDeviceKey(storage),
    fetchImpl,
    // SSE-event tests must NOT default to Centrifugo (see repo memory).
    experimentalCentrifugo: false,
    xhrFactory: factory,
  });
}

describe('realtime connection + sync state', () => {
  it('connectionStream: connecting → connected → reconnecting → connected across a drop', async () => {
    const sockets: FakeSocket[] = [];
    const factory = () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    };
    await bootSse(factory);

    const states: ClarioDeskConnectionState[] = [];
    core.subscribeConnection((s) => states.push(s));
    await flush();

    await waitFor(() => sockets.length >= 1);
    sockets[0]!.connect();
    await flush();

    sockets[0]!.drop();
    await flush();

    // Reconnect after the ~1s backoff, then complete the new handshake.
    await waitFor(() => sockets.length >= 2);
    sockets[sockets.length - 1]!.connect();
    await flush();

    expect(dedupe(states)).toEqual(['connecting', 'connected', 'reconnecting', 'connected']);
  });

  it('syncStream: loading → live, → stale on a drop, → live after reconnect catch-up', async () => {
    const sockets: FakeSocket[] = [];
    const factory = () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    };
    await bootSse(factory);

    const sync: ConversationSyncState[] = [];
    core.subscribeSync('t1', (s) => sync.push(s));
    core.subscribeMessages('t1', () => {});
    await waitFor(() => sync.includes('live')); // prime resolved

    await waitFor(() => sockets.length >= 1);
    sockets[0]!.connect();
    await flush();

    sockets[0]!.drop();
    await waitFor(() => sync.includes('stale'));

    await waitFor(() => sockets.length >= 2);
    sockets[sockets.length - 1]!.connect();
    await waitFor(() => sync[sync.length - 1] === 'live');

    expect(sync).toContain('loading');
    expect(sync).toContain('live');
    expect(sync).toContain('stale');
    expect(sync[sync.length - 1]).toBe('live');
  });

  it('a pushed SSE event mutates the thread cache', async () => {
    const sockets: FakeSocket[] = [];
    const factory = () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    };
    await bootSse(factory);

    let latest: Message[] = [];
    core.subscribeMessages('t1', (m) => (latest = m));
    await waitFor(() => sockets.length >= 1);
    sockets[0]!.connect();
    await flush();

    sockets[0]!.push(
      JSON.stringify({
        kind: 'ticket.message_added',
        ticket: ticketJson('t1'),
        message: {
          id: 'srv-1',
          ticketId: 't1',
          authorType: 'agent',
          authorName: 'Sam',
          body: 'live reply',
          createdAt: ISO,
        },
      }),
    );
    await flush();

    expect(latest.some((m) => m.id === 'srv-1' && m.body === 'live reply')).toBe(true);
  });

  it('acks only after a realtime event reaches the asserted support route', async () => {
    const sockets: FakeSocket[] = [];
    const backend = makeFetch();
    await bootSse(() => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    }, backend.fetchImpl);

    core.subscribeMessages('t1', () => {});
    await waitFor(() => sockets.length >= 1);
    sockets[0]!.connect();
    await core.setVisibleSupportSurface({ kind: 'ticket', ticketId: 't1' });

    sockets[0]!.push(JSON.stringify({
      kind: 'ticket.message_added',
      deliveryId: 'd49e2f4e-cfb7-4a14-b26e-74d14d64fa12',
      ticket: ticketJson('t1'),
      message: {
        id: 'srv-ack', ticketId: 't1', authorType: 'agent', body: 'render me', createdAt: ISO,
      },
    }));

    await waitFor(() => backend.calls.some((c) => c.path === '/v1/sdk/push/ack'));
    expect(backend.calls.find((c) => c.path === '/v1/sdk/push/ack')?.body).toEqual({
      deliveryId: 'd49e2f4e-cfb7-4a14-b26e-74d14d64fa12',
      deviceId: 'dev_test',
      identityEpoch: 0,
    });
  });

  it('silently skips a future SSE event kind', async () => {
    const sockets: FakeSocket[] = [];
    await bootSse(() => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    });

    let latest: Message[] = [];
    core.subscribeMessages('t1', (messages) => (latest = messages));
    await waitFor(() => sockets.length >= 1);
    sockets[0]!.connect();
    await waitFor(() => latest.length >= 0);
    const before = latest;

    sockets[0]!.push(
      JSON.stringify({
        kind: 'ticket.some_future_event',
        futureField: { nested: true },
      }),
    );
    await flush();

    expect(latest).toBe(before);
  });
});

describe('SseClient read watchdog', () => {
  it('aborts a silent socket so the loop reconnects', async () => {
    const sockets: FakeSocket[] = [];
    const storage = new InMemorySecureStorage();
    const client = new SseClient({
      endpoint: 'https://api.test/v1/sdk/sse',
      deviceIdProvider: async () => 'dev_test',
      deviceKey: new SoftwareDeviceKey(storage),
      serverTimestamp: () => Math.floor(Date.now() / 1000),
      onEvent: () => {},
      readTimeoutMs: 1200,
      xhrFactory: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
    });
    void client.start();

    await waitFor(() => sockets.length >= 1);
    sockets[0]!.connect(); // opens → watchdog arms
    // No bytes arrive → the watchdog aborts the socket within ~timeout + tick.
    await waitFor(() => sockets[0]!.aborted, 4000);
    expect(sockets[0]!.aborted).toBe(true);

    await client.stop();
  });
});
