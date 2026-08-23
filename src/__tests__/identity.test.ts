import { ClarioDeskError } from '../core/errors';
import { SignedClient } from '../core/signed-client';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage } from '../storage/secure-storage';

type Seen = {
  path: string;
  body: Record<string, unknown> | null;
  headers: Record<string, string>;
};

function makeHarness() {
  const seen: Seen[] = [];
  let rejectIdentity = false;
  let rejectRevoke = false;
  let proofCollision = false;
  let proofCollisionConsumed = false;
  const fetchImpl = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
    );
    const requestHeaders: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, name) => {
      requestHeaders[name] = value;
    });
    const body =
      init?.body == null ? null : (JSON.parse(String(init.body)) as Record<string, unknown>);
    seen.push({ path: url.pathname, body, headers: requestHeaders });
    const baseHeaders = {
      'X-Server-Time': String(Math.floor(Date.now() / 1000)),
    };
    const json = (value: unknown, status = 200, identityEpoch?: number) =>
      new Response(JSON.stringify(value), {
        status,
        headers: {
          ...baseHeaders,
          'Content-Type': 'application/json',
          ...(identityEpoch == null
            ? {}
            : { 'X-ClarioDesk-Identity-Epoch': String(identityEpoch) }),
        },
      });
    if (url.pathname === '/v1/sdk/devices/challenge') {
      return json({ challenge: 'Y2g=' }, 201);
    }
    if (url.pathname === '/v1/sdk/devices') {
      return json({ deviceId: 'dev_identity' }, 201);
    }
    if (url.pathname === '/v1/sdk/identify') {
      if (rejectIdentity) return json({ error: 'identity_token_invalid' }, 401);
      if (proofCollision && !proofCollisionConsumed) {
        proofCollisionConsumed = true;
        return json({ error: 'identity_proof_already_bound' }, 409);
      }
      return new Response(null, {
        status: 204,
        headers: { ...baseHeaders, 'X-ClarioDesk-Identity-Epoch': '1' },
      });
    }
    if (url.pathname === '/v1/sdk/identity/clear') {
      return new Response(null, {
        status: 204,
        headers: { ...baseHeaders, 'X-ClarioDesk-Identity-Epoch': '2' },
      });
    }
    if (url.pathname === '/v1/sdk/tickets') {
      return json({ tickets: [], agentsOnline: false }, 200, 1);
    }
    if (url.pathname === '/v1/sdk/devices/revoke') {
      if (rejectRevoke) return json({ error: 'temporary' }, 503);
      return new Response(null, {
        status: 204,
        headers: { ...baseHeaders, 'X-ClarioDesk-Identity-Epoch': '3' },
      });
    }
    return json({ error: 'not_found' }, 404);
  }) as typeof fetch;
  return {
    seen,
    fetchImpl,
    rejectIdentity: (value: boolean) => {
      rejectIdentity = value;
    },
    rejectRevoke: (value: boolean) => {
      rejectRevoke = value;
    },
    proofCollision: (value: boolean) => {
      proofCollision = value;
    },
  };
}

function client(
  storage: InMemorySecureStorage,
  fetchImpl: typeof fetch,
  key = new SoftwareDeviceKey(storage),
) {
  return new SignedClient({
    baseUrl: 'https://api.test',
    apiKey: 'pk_test_x',
    platform: 'android',
    deviceKey: key,
    secureStorage: storage,
    fetchImpl,
  });
}

describe('verified identity protocol', () => {
  it('uses signature v2 everywhere and reserves ordered transitions durably', async () => {
    const storage = new InMemorySecureStorage();
    const harness = makeHarness();
    const api = client(storage, harness.fetchImpl);
    await api.bootstrap();
    await api.identify({ identityToken: 'jwt', identityMode: 'host' });
    expect(api.identityEpoch).toBe(1);
    await api.listTickets();
    await api.clearIdentity();

    const privateCalls = harness.seen.filter(
      (call) =>
        call.path.startsWith('/v1/sdk/') &&
        !['/v1/sdk/devices/challenge', '/v1/sdk/devices'].includes(call.path),
    );
    expect(
      privateCalls.every(
        (call) =>
          call.headers['x-clariodesk-signature-version'] === '2' &&
          call.headers['x-clariodesk-identity-protocol'] === '1',
      ),
    ).toBe(true);
    expect(privateCalls.find((c) => c.path === '/v1/sdk/identify')?.body).toMatchObject({
      identityTransitionSeq: 1,
      identityToken: 'jwt',
    });
    expect(
      privateCalls.find((c) => c.path === '/v1/sdk/identify')?.headers[
        'x-clariodesk-identity-epoch'
      ],
    ).toBeUndefined();
    expect(
      privateCalls.find((c) => c.path === '/v1/sdk/tickets')?.headers[
        'x-clariodesk-identity-epoch'
      ],
    ).toBe('1');
    expect(privateCalls.find((c) => c.path === '/v1/sdk/identity/clear')?.body).toEqual({
      identityTransitionSeq: 2,
    });
  });

  it('preserves route-level identity token errors instead of blaming the device signature', async () => {
    const storage = new InMemorySecureStorage();
    const harness = makeHarness();
    const api = client(storage, harness.fetchImpl);
    await api.bootstrap();
    harness.rejectIdentity(true);
    await expect(api.identify({ identityToken: 'bad' })).rejects.toMatchObject({
      code: 'unauthorized',
      message: 'identity_token_invalid',
    } satisfies Partial<ClarioDeskError>);
  });

  it('does not destroy the key or device handle when acknowledged revoke fails', async () => {
    const storage = new InMemorySecureStorage();
    const harness = makeHarness();
    const key = new SoftwareDeviceKey(storage);
    const api = client(storage, harness.fetchImpl, key);
    await api.bootstrap();
    harness.rejectRevoke(true);
    await expect(api.wipeAll()).rejects.toMatchObject({ code: 'server' });
    expect(await key.exists()).toBe(true);

    const after = client(storage, harness.fetchImpl, key);
    await expect(after.bootstrap()).resolves.toBe('reused');
    expect(after.deviceId).toBe('dev_identity');
  });

  it('force-refreshes OIDC once and retries the same persisted sequence', async () => {
    const storage = new InMemorySecureStorage();
    const harness = makeHarness();
    harness.proofCollision(true);
    const api = client(storage, harness.fetchImpl);
    await api.bootstrap();
    let refreshes = 0;
    await api.identify({
      identityToken: 'cached-token',
      identityMode: 'oidc',
      forceRefreshIdentityToken: async () => {
        refreshes++;
        return 'fresh-token';
      },
    });

    const calls = harness.seen.filter((call) => call.path === '/v1/sdk/identify');
    expect(refreshes).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.body?.identityTransitionSeq).toBe(1);
    expect(calls[1]?.body?.identityTransitionSeq).toBe(1);
    expect(calls[1]?.body?.identityToken).toBe('fresh-token');
  });
});
