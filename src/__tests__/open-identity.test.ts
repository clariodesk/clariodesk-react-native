import { ClarioDeskCore } from '../core/clariodesk-core';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage } from '../storage/secure-storage';

// Open identity posture: when /v1/sdk/config announces
// `openIdentity: true`, a tokenless identify({ externalId }) must ride the
// transition rails (durable sequence, no token, epoch adopted) instead of
// being a label write. Without the flag the wire bytes are unchanged.

function makeOpenFetch(openIdentity: boolean) {
  const identifyBodies: Array<Record<string, unknown>> = [];
  const state = { openIdentity, failNextJoinWith: null as string | null };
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
    if (path === '/v1/sdk/devices/challenge') {
      return json({ challenge: 'Y2g=', challengeExpiresAt: 0, serverTime: 0 }, 201);
    }
    if (path === '/v1/sdk/devices') return json({ deviceId: 'dev_open', serverTime: 0 }, 201);
    if (path === '/v1/sdk/devices/revoke') return new Response(null, { status: 204, headers });
    if (path === '/v1/sdk/config') {
      return json({
        configVersion: 1,
        features: { realtime: false, attachments: true, csat: true, pushRegistration: true },
        openIdentity: state.openIdentity,
        notice: null,
      });
    }
    if (path === '/v1/sdk/identify' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      identifyBodies.push(body);
      if (
        state.failNextJoinWith &&
        'identityTransitionSeq' in body &&
        !('identityToken' in body)
      ) {
        const reason = state.failNextJoinWith;
        state.failNextJoinWith = null;
        return json({ error: reason }, 409);
      }
      // Like the real server: only a transition response carries the epoch.
      return new Response(null, {
        status: 204,
        headers:
          'identityTransitionSeq' in body
            ? { ...headers, 'X-ClarioDesk-Identity-Epoch': '1' }
            : headers,
      });
    }
    if (path === '/v1/sdk/tickets' && method === 'GET')
      return json({ tickets: [], agentsOnline: false });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, identifyBodies, state };
}

describe('open identity posture', () => {
  const core = ClarioDeskCore.instance;

  afterEach(async () => {
    if (core.isInitialized) await core.reset();
  });

  it('rides the transition rails when the config announces openIdentity', async () => {
    const { fetchImpl, identifyBodies } = makeOpenFetch(true);
    const storage = new InMemorySecureStorage();
    await core.init({
      apiKey: 'pk_live_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
    });

    await core.identify({ externalId: 'open-user-1', name: 'Open User' });
    const join = identifyBodies.at(-1)!;
    expect(join.externalId).toBe('open-user-1');
    expect(typeof join.identityTransitionSeq).toBe('number');
    expect('identityToken' in join).toBe(false);

    // Same id again: a fresh, strictly higher sequence per transition.
    await core.identify({ externalId: 'open-user-1' });
    const again = identifyBodies.at(-1)!;
    expect(again.identityTransitionSeq as number).toBeGreaterThan(
      join.identityTransitionSeq as number,
    );

    // A traits-only identify stays a plain label call — no sequence.
    await core.identify({ traits: { plan: 'pro' } });
    const label = identifyBodies.at(-1)!;
    expect('identityTransitionSeq' in label).toBe(false);

    // identityMode qualifies a token; a tokenless open join drops it
    // instead of tripping the server's mode-requires-token rule.
    await core.identify({ externalId: 'open-user-1', identityMode: 'host' });
    const modeless = identifyBodies.at(-1)!;
    expect(typeof modeless.identityTransitionSeq).toBe('number');
    expect('identityMode' in modeless).toBe(false);
    expect('identityToken' in modeless).toBe(false);
  });

  it('keeps the label-call bytes unchanged without the flag', async () => {
    const { fetchImpl, identifyBodies } = makeOpenFetch(false);
    const storage = new InMemorySecureStorage();
    await core.init({
      apiKey: 'pk_live_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
    });

    await core.identify({ externalId: 'label-user-1' });
    const body = identifyBodies.at(-1)!;
    expect(body.externalId).toBe('label-user-1');
    // Exactly the label keys — no new field may ride along.
    expect(Object.keys(body)).toEqual(['externalId']);
  });

  it('self-heals via a config refetch when the posture flips mid-session', async () => {
    const { fetchImpl, identifyBodies, state } = makeOpenFetch(true);
    const storage = new InMemorySecureStorage();
    await core.init({
      apiKey: 'pk_live_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
    });

    await core.identify({ externalId: 'flip-user-1' });
    expect('identityTransitionSeq' in identifyBodies.at(-1)!).toBe(true);

    // The owner turns the posture off mid-session: the server refuses the
    // join and the refreshed config stops announcing openIdentity.
    state.openIdentity = false;
    state.failNextJoinWith = 'identity_config_changed';
    await expect(core.identify({ externalId: 'flip-user-1' })).rejects.toMatchObject({
      message: 'identity_config_changed',
    });

    // Self-healed without a relaunch: the next identify is a label call.
    await core.identify({ externalId: 'flip-user-1' });
    expect('identityTransitionSeq' in identifyBodies.at(-1)!).toBe(false);
  });

  // Pausing new attaches is a *different* server answer from turning open
  // off, and it was not refreshing the cached posture: every later tokenless
  // identify in the session kept retrying the join and failing, instead of
  // degrading to a label call the way a flipped posture does.
  it('self-heals when the owner pauses new attaches', async () => {
    const { fetchImpl, identifyBodies, state } = makeOpenFetch(true);
    const storage = new InMemorySecureStorage();
    await core.init({
      apiKey: 'pk_live_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
    });

    await core.identify({ externalId: 'paused-user-1' });
    expect('identityTransitionSeq' in identifyBodies.at(-1)!).toBe(true);

    state.openIdentity = false;
    state.failNextJoinWith = 'identity_attach_paused';
    await expect(core.identify({ externalId: 'paused-user-1' })).rejects.toMatchObject({
      message: 'identity_attach_paused',
    });

    // The refusal is surfaced to the host, but the posture is refreshed, so
    // the next call degrades rather than retrying a join that cannot succeed.
    await core.identify({ externalId: 'paused-user-1' });
    expect('identityTransitionSeq' in identifyBodies.at(-1)!).toBe(false);
  });
});
