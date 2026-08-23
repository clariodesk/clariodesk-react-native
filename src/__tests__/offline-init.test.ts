import { ClarioDeskCore } from '../core/clariodesk-core';
import { ClarioDeskError } from '../core/errors';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage } from '../storage/secure-storage';

// Offline-at-init wedge (B4, docs/PRE_PRODUCTION_AUDIT_2026-07.md). If the very
// first launch is offline, init()'s bootstrap fails once and nulls this.bootstrap.
// The bug: every later call then threw `not_initialized` forever — the SDK was
// permanently inert for the session, with nothing re-probing on retry. The fix
// re-probes a transiently-failed bootstrap from ensureReady (and on
// connectivity-return / foreground), so a plain host retry recovers once the
// network is back — no host re-init. Mirrors the Flutter _reprobeBootstrap fix.

/** A fetch whose reachability flips via the returned `online` handle. While
 *  offline the device-bootstrap challenge throws like a dropped connection (→ a
 *  transient `network` failure, NOT terminal); online it registers + serves the
 *  signed ticket list. */
function makeFlakyFetch() {
  const state = { online: false };
  let challengeCount = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const path = new URL(url).pathname;
    const method = init?.method ?? 'GET';
    if (!state.online) {
      // Simulate no network: the transport layer folds this into a transient
      // `network` ClarioDeskError, which must leave the SDK re-probeable.
      throw new TypeError('Network request failed');
    }
    const headers = { 'X-Server-Time': String(Math.floor(Date.now() / 1000)) };
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), {
        status,
        headers: { ...headers, 'Content-Type': 'application/json' },
      });
    if (path === '/v1/sdk/devices/challenge') {
      challengeCount++;
      return json({ challenge: 'Y2g=', challengeExpiresAt: 0, serverTime: 0 }, 201);
    }
    if (path === '/v1/sdk/devices') return json({ deviceId: 'dev_test', serverTime: 0 }, 201);
    if (path === '/v1/sdk/devices/revoke') return new Response(null, { status: 204, headers });
    if (path === '/v1/sdk/tickets' && method === 'GET')
      return json({ tickets: [], agentsOnline: false });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, state, challengeCount: () => challengeCount };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe('offline-at-init: bootstrap re-probe (B4)', () => {
  const core = ClarioDeskCore.instance;

  afterEach(async () => {
    if (core.isInitialized) await core.reset();
  });

  it('recovers on retry after a first-launch offline init — no host re-init', async () => {
    const { fetchImpl, state } = makeFlakyFetch();
    const storage = new InMemorySecureStorage();

    // First launch is offline: init() rejects with a transient network error.
    await expect(
      core.init({
        apiKey: 'pk_live_x',
        baseUrl: 'https://api.test',
        secureStorage: storage,
        deviceKey: new SoftwareDeviceKey(storage),
        fetchImpl,
        experimentalCentrifugo: false,
      }),
    ).rejects.toBeInstanceOf(ClarioDeskError);
    await tick();

    // The SDK must NOT be permanently inert: a session is active, and a retried
    // call re-probes bootstrap rather than throwing `not_initialized`. While
    // still offline it fails transiently again (network) — NOT not_initialized.
    await expect(core.fetchTickets()).rejects.toMatchObject({
      code: 'network',
    });

    // Network returns. A plain host retry (no re-init) re-probes bootstrap,
    // registers the device, and succeeds.
    state.online = true;
    const tickets = await core.fetchTickets();
    expect(tickets).toEqual([]);
    expect(core.isInitialized).toBe(true);
  });
});
