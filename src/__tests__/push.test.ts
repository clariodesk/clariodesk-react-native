import { ClarioDeskCore } from '../core/clariodesk-core';
import {
  PushOpenedEmitter,
  hasQuietHours,
  notificationPreferencesFromJson,
  tryParsePushPayload,
} from '../core/push';
import type { MinimalXhr } from '../core/sse-client';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage } from '../storage/secure-storage';

describe('push payload parsing', () => {
  it('parses a ClarioDesk payload and rejects foreign ones', () => {
    const payload = {
      type: 'support_state_changed',
      deviceId: 'dev_1',
      identityEpoch: '7',
      eventNonce: 'nonce_1',
      deliveryId: 'd49e2f4e-cfb7-4a14-b26e-74d14d64fa12',
    };
    expect(tryParsePushPayload(payload)).toEqual({
      type: 'support_state_changed',
      deviceId: 'dev_1',
      identityEpoch: 7,
      eventNonce: 'nonce_1',
      deliveryId: 'd49e2f4e-cfb7-4a14-b26e-74d14d64fa12',
    });
    expect(tryParsePushPayload({ ...payload, type: 'clariodesk.reply' })).toBeNull();
    expect(tryParsePushPayload({ ...payload, deviceId: '' })).toBeNull();
    expect(tryParsePushPayload({ ...payload, identityEpoch: '-1' })).toBeNull();
    expect(tryParsePushPayload({ ...payload, eventNonce: '' })).toBeNull();
    // Content identifiers are not part of the accepted v3 envelope.
    expect(tryParsePushPayload({ type: 'clariodesk.reply', ticketId: 't1' })).toBeNull();
  });

  it('notification prefs default pushEnabled true', () => {
    const p = notificationPreferencesFromJson({});
    expect(p.pushEnabled).toBe(true);
    expect(hasQuietHours(p)).toBe(false);
    const q = notificationPreferencesFromJson({
      pushEnabled: false,
      quietHoursStart: '22:00',
      quietHoursEnd: '07:00',
      timezone: 'UTC',
    });
    expect(q.pushEnabled).toBe(false);
    expect(hasQuietHours(q)).toBe(true);
  });
});

describe('PushOpenedEmitter', () => {
  it('fans out and does not replay to late subscribers', () => {
    const e = new PushOpenedEmitter();
    const a: string[] = [];
    e.emit('t0'); // before any subscriber — dropped (non-replay)
    const off = e.subscribe((id) => a.push(id));
    e.emit('t1');
    off();
    e.emit('t2'); // after unsubscribe — not received
    expect(a).toEqual(['t1']);
  });
});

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

function makeProvider(token: string | null) {
  let cb: ((t: string) => void) | null = null;
  return {
    provider: {
      getToken: async () => token,
      onTokenRefresh: (fn: (t: string) => void) => {
        cb = fn;
        return () => {
          cb = null;
        };
      },
    },
    refresh: (t: string) => cb?.(t),
  };
}

interface Call {
  path: string;
  method: string;
  body: Record<string, unknown> | null;
}
function makeFetch() {
  const calls: Call[] = [];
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
    if (path === '/v1/sdk/devices/push-token') return json({ ok: true });
    if (path === '/v1/sdk/push/visibility') return new Response(null, { status: 204, headers });
    if (path === '/v1/sdk/push/resolve') return json({ kind: 'ticket', ticketId: 'ticket-7' });
    if (path === '/v1/sdk/push/preferences') {
      if (method === 'GET') return json({ preferences: { pushEnabled: true } });
      return json({ preferences: { pushEnabled: false, ...(body ?? {}) } });
    }
    if (path === '/v1/sdk/devices/revoke') return new Response(null, { status: 204, headers });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const core = ClarioDeskCore.instance;
afterEach(async () => {
  if (core.isInitialized) await core.reset();
});

describe('push registration', () => {
  it('registers the provider token after bootstrap, dedupes, and re-registers on rotation', async () => {
    const { provider, refresh } = makeProvider('tok-1');
    const { fetchImpl, calls } = makeFetch();
    const storage = new InMemorySecureStorage();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      pushTokenProvider: provider,
      xhrFactory,
    });
    for (let i = 0; i < 4; i++) await flush();

    const regs = () => calls.filter((c) => c.path === '/v1/sdk/devices/push-token');
    expect(regs()).toHaveLength(1);
    expect(regs()[0]!.body?.token).toBe('tok-1');

    // Same token → no re-register.
    await core.registerPushToken('tok-1');
    expect(regs()).toHaveLength(1);

    // Rotation → re-register.
    refresh('tok-2');
    await flush();
    expect(regs()).toHaveLength(2);
    expect(regs()[1]!.body?.token).toBe('tok-2');
  });

  it('reads and updates notification preferences', async () => {
    const { fetchImpl } = makeFetch();
    const storage = new InMemorySecureStorage();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
    });

    expect((await core.getNotificationPreferences()).pushEnabled).toBe(true);
    const updated = await core.setNotificationPreferences({
      pushEnabled: false,
    });
    expect(updated.pushEnabled).toBe(false);
  });

  it('a host with no provider runs push-free (no registration call)', async () => {
    const { fetchImpl, calls } = makeFetch();
    const storage = new InMemorySecureStorage();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
    });
    for (let i = 0; i < 3; i++) await flush();
    expect(calls.some((c) => c.path === '/v1/sdk/devices/push-token')).toBe(false);
  });

  it('asserts focused support visibility and securely resolves a push target', async () => {
    const { fetchImpl, calls } = makeFetch();
    const storage = new InMemorySecureStorage();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
      xhrFactory,
    });

    await core.setVisibleSupportSurface({ kind: 'ticket', ticketId: 'ticket-7' });
    expect(calls.find((c) => c.path === '/v1/sdk/push/visibility' && c.method === 'PUT')?.body)
      .toEqual({ kind: 'ticket', ticketId: 'ticket-7' });

    const lifecycle = core as unknown as { onAppStateChange(state: string): void };
    lifecycle.onAppStateChange('background');
    await flush();
    expect(calls.some((c) => c.path === '/v1/sdk/push/visibility' && c.method === 'DELETE'))
      .toBe(true);
    lifecycle.onAppStateChange('active');
    for (let i = 0; i < 3; i++) await flush();
    expect(calls.filter((c) => c.path === '/v1/sdk/push/visibility' && c.method === 'PUT'))
      .toHaveLength(2);

    const target = await core.resolvePushTarget({
      type: 'support_state_changed',
      deviceId: 'dev_test',
      identityEpoch: '0',
      eventNonce: 'nonce-7',
      deliveryId: 'd49e2f4e-cfb7-4a14-b26e-74d14d64fa12',
    });
    expect(target).toEqual({ kind: 'ticket', ticketId: 'ticket-7' });
    expect(calls.find((c) => c.path === '/v1/sdk/push/resolve')?.body).toEqual({
      deliveryId: 'd49e2f4e-cfb7-4a14-b26e-74d14d64fa12',
      deviceId: 'dev_test',
      identityEpoch: 0,
    });

    await core.clearVisibleSupportSurface();
    expect(calls.some((c) => c.path === '/v1/sdk/push/visibility' && c.method === 'DELETE'))
      .toBe(true);
  });
});
