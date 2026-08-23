/**
 * Parity regression tests for the Flutter→RN catch-up:
 *  - C2/C3/C4: the SSE handler dispatches agent.typing / agent_presence.changed /
 *    ticket.read (previously dropped → dead streams).
 *  - C5: a revoked-device 401 (`X-ClarioDesk-Auth-Error: invalid_device`) latches
 *    the connection state to `fatal` instead of retrying as "offline" forever.
 */
import { ClarioDeskCore } from '../core/clariodesk-core';
import type { ClarioDeskConnectionState, Ticket } from '../core/models';
import type { MinimalXhr } from '../core/sse-client';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage } from '../storage/secure-storage';

const ISO = '2026-06-03T10:00:00.000Z';

function ticketJson(id = 't1', extra: Record<string, unknown> = {}) {
  return {
    id,
    type: 'ticket',
    subject: 'S',
    status: 'open',
    createdAt: ISO,
    updatedAt: ISO,
    lastMessageAt: ISO,
    ...extra,
  };
}

class FakeSocket implements MinimalXhr {
  readyState = 0;
  status = 0;
  responseText = '';
  onreadystatechange: (() => void) | null = null;
  onerror: (() => void) | null = null;
  aborted = false;
  /** When set, the handshake fails with this status + auth-error header. */
  failStatus: number | null = null;
  authError: string | null = null;
  open(): void {}
  setRequestHeader(): void {}
  send(): void {}
  abort(): void {
    this.aborted = true;
    this.onerror?.();
  }
  getResponseHeader(name: string): string | null {
    if (name === 'X-ClarioDesk-Auth-Error') return this.authError;
    if (name === 'X-Server-Time') return String(Math.floor(Date.now() / 1000));
    return null;
  }
  connect(): void {
    this.readyState = 2;
    this.status = this.failStatus ?? 200;
    this.onreadystatechange?.();
    if (this.failStatus != null) return;
    this.readyState = 3;
    this.onreadystatechange?.();
  }
  push(json: string): void {
    this.responseText += `data: ${json}\n\n`;
    this.onreadystatechange?.();
  }
}

function makeFetch() {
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
    if (path === '/v1/sdk/realtime/connect-grant') return json({ grant: 'grant_test' });
    if (path === '/v1/sdk/devices/revoke') return new Response(null, { status: 204, headers });
    if (path === '/v1/sdk/tickets' && method === 'GET')
      return json({ tickets: [ticketJson()], agentsOnline: false });
    const getMatch = path.match(/^\/v1\/sdk\/tickets\/([^/]+)$/);
    if (getMatch && method === 'GET')
      return json({ ticket: ticketJson(getMatch[1]), messages: [] });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  if (!cond()) throw new Error('waitFor timed out');
}

const core = ClarioDeskCore.instance;

afterEach(async () => {
  if (core.isInitialized) await core.reset();
});

async function bootSse(factory: () => MinimalXhr): Promise<void> {
  const storage = new InMemorySecureStorage();
  await core.init({
    apiKey: 'pk_test_x',
    baseUrl: 'https://api.test',
    secureStorage: storage,
    deviceKey: new SoftwareDeviceKey(storage),
    fetchImpl: makeFetch().fetchImpl,
    experimentalCentrifugo: false,
    xhrFactory: factory,
  });
}

describe('SSE event dispatch parity (C2/C3/C4)', () => {
  let sockets: FakeSocket[];
  const factory = () => {
    const s = new FakeSocket();
    sockets.push(s);
    return s;
  };
  beforeEach(() => {
    sockets = [];
  });

  it('agent.typing flips subscribeTyping true, then a stop event clears it', async () => {
    await bootSse(factory);
    const seen: boolean[] = [];
    core.subscribeTyping('t1', (t) => seen.push(t));
    await waitFor(() => sockets.length >= 1);
    sockets[0]!.connect();
    await flush();

    sockets[0]!.push(JSON.stringify({ kind: 'agent.typing', ticketId: 't1', typing: true }));
    await waitFor(() => seen.includes(true));

    sockets[0]!.push(JSON.stringify({ kind: 'agent.typing', ticketId: 't1', typing: false }));
    await waitFor(() => seen[seen.length - 1] === false);

    expect(seen).toContain(true);
    expect(seen[seen.length - 1]).toBe(false);
  });

  it('agent_presence.changed flips subscribeAgentPresence', async () => {
    await bootSse(factory);
    const seen: boolean[] = [];
    core.subscribeAgentPresence((o) => seen.push(o));
    await waitFor(() => sockets.length >= 1);
    sockets[0]!.connect();
    await flush();

    sockets[0]!.push(JSON.stringify({ kind: 'agent_presence.changed', online: true }));
    await waitFor(() => seen.includes(true));
    expect(seen).toContain(true);
  });

  it('ticket.read merges the advanced read pointer into the ticket cache', async () => {
    await bootSse(factory);
    let tickets: Ticket[] = [];
    core.subscribeTickets((t) => (tickets = t));
    await waitFor(() => sockets.length >= 1);
    sockets[0]!.connect();
    await flush();

    sockets[0]!.push(
      JSON.stringify({
        kind: 'ticket.read',
        ticket: ticketJson('t1', { lastReadAt: ISO, hasUnreadReply: false }),
      }),
    );
    await waitFor(() => tickets.some((t) => t.id === 't1' && t.lastReadAt != null));
    expect(tickets.find((t) => t.id === 't1')?.lastReadAt).not.toBeNull();
  });
});

describe('SSE revoked-device fatal (C5)', () => {
  it('a 401 invalid_device latches connection state to fatal', async () => {
    const sockets: FakeSocket[] = [];
    const factory = () => {
      const s = new FakeSocket();
      s.failStatus = 401;
      s.authError = 'invalid_device';
      sockets.push(s);
      return s;
    };
    await bootSse(factory);

    const states: ClarioDeskConnectionState[] = [];
    core.subscribeConnection((s) => states.push(s));
    await waitFor(() => sockets.length >= 1);
    sockets[0]!.connect(); // 401 + invalid_device → fatal

    await waitFor(() => states.includes('fatal'));
    expect(states).toContain('fatal');
    // Latched: no later transition downgrades it back below fatal.
    expect(states[states.length - 1]).toBe('fatal');
  });
});
