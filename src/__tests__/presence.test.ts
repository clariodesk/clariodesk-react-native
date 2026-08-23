import { ClarioDeskCore } from '../core/clariodesk-core';
import type { MinimalXhr } from '../core/sse-client';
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

interface Call {
  path: string;
  method: string;
  body: unknown;
}

/**
 * Fake backend for the presence/read/typing surface. `agentsOnline` is what the
 * heartbeat (and the ticket list) reports; `boom` ids force a network failure so
 * the swallow paths can be exercised.
 */
function makeFetch(opts: { agentsOnline?: boolean } = {}) {
  const calls: Call[] = [];
  const agentsOnline = opts.agentsOnline ?? false;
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
    if (path === '/v1/sdk/tickets' && method === 'GET')
      return json({ tickets: [ticketJson()], agentsOnline });
    if (path === '/v1/sdk/presence/heartbeat') return json({ ok: true, agentsOnline });
    if (path === '/v1/sdk/presence/goodbye') return new Response(null, { status: 204, headers });
    if (/\/read$/.test(path)) {
      if (path.includes('boom')) throw new TypeError('Network request failed');
      return json({ ok: true });
    }
    if (/\/typing$/.test(path)) {
      if (path.includes('boom')) throw new TypeError('Network request failed');
      return json({ ok: true });
    }
    const getMatch = path.match(/^\/v1\/sdk\/tickets\/([^/]+)$/);
    if (getMatch && method === 'GET')
      return json({ ticket: ticketJson(getMatch[1]), messages: [] });
    if (path === '/v1/sdk/devices/revoke') return new Response(null, { status: 204, headers });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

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

/** XHR stub that completes a successful SSE handshake (200 → LOADING) and then
 *  holds the stream open, so the transport reaches the `connected` state. */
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
const core = ClarioDeskCore.instance;

async function boot(fetchImpl: typeof fetch, xhr: () => MinimalXhr = xhrFactory) {
  const storage = new InMemorySecureStorage();
  await core.init({
    apiKey: 'pk_test_x',
    baseUrl: 'https://api.test',
    secureStorage: storage,
    deviceKey: new SoftwareDeviceKey(storage),
    fetchImpl,
    xhrFactory: xhr,
    // These tests exercise the SSE/heartbeat path deterministically.
    experimentalCentrifugo: false,
    heartbeatIntervalMs: 5_000,
  });
}

afterEach(async () => {
  if (core.isInitialized) await core.reset();
});

describe('presence + read/typing', () => {
  it('markRead posts to /read and swallows network failures', async () => {
    const { fetchImpl, calls } = makeFetch();
    await boot(fetchImpl);

    await core.markRead('t1');
    expect(calls.some((c) => c.path === '/v1/sdk/tickets/t1/read' && c.method === 'POST')).toBe(
      true,
    );

    // A failing read must resolve, never throw.
    await expect(core.markRead('boom')).resolves.toBeUndefined();
  });

  it('setTyping posts {typing} and swallows network failures', async () => {
    const { fetchImpl, calls } = makeFetch();
    await boot(fetchImpl);

    await core.setTyping('t1', true);
    const call = calls.find((c) => c.path === '/v1/sdk/tickets/t1/typing');
    expect(call?.method).toBe('POST');
    expect(call?.body).toEqual({ typing: true });

    await expect(core.setTyping('boom', false)).resolves.toBeUndefined();
  });

  it('fetchTickets seeds agentPresence from agentsOnline (no realtime needed)', async () => {
    const { fetchImpl } = makeFetch({ agentsOnline: true });
    await boot(fetchImpl);

    let online = false;
    core.subscribeAgentPresence((v) => (online = v));
    await flush();
    await core.fetchTickets(); // GET /tickets → agentsOnline: true
    await flush();
    expect(online).toBe(true);
  });

  it('the presence heartbeat beats once the socket connects and drives presence', async () => {
    // A connecting socket so the transport reaches `connected` → heartbeat.
    const { fetchImpl, calls } = makeFetch({ agentsOnline: true });
    await boot(fetchImpl, connectingXhrFactory);

    let online = false;
    core.subscribeAgentPresence((v) => (online = v));
    // Opening a thread opens realtime; fetchTicket does NOT seed agentPresence,
    // so the heartbeat (which fires on `connected`) is the only driver here.
    core.subscribeMessages('t1', () => {});
    for (let i = 0; i < 6; i++) await flush();

    expect(calls.some((c) => c.path === '/v1/sdk/presence/heartbeat')).toBe(true);
    expect(online).toBe(true);
  });
});
