import { ClarioDeskCore } from '../core/clariodesk-core';
import type { CentrifugeFactory } from '../core/realtime/centrifugo-transport';
import type { MinimalXhr } from '../core/sse-client';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage } from '../storage/secure-storage';

const core = ClarioDeskCore.instance;

afterEach(async () => {
  if (core.isInitialized) await core.reset();
});

describe('retired Centrifugo selection', () => {
  it('ignores the legacy option and opens only one-time-grant SSE', async () => {
    const paths: string[] = [];
    const fetchImpl = (async (input: string | URL | Request): Promise<Response> => {
      const path = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
      ).pathname;
      paths.push(path);
      const serverHeaders = {
        'X-Server-Time': String(Math.floor(Date.now() / 1000)),
      };
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { ...serverHeaders, 'Content-Type': 'application/json' },
        });
      if (path === '/v1/sdk/devices/challenge') {
        return json({ challenge: 'Y2g=' }, 201);
      }
      if (path === '/v1/sdk/devices') return json({ deviceId: 'dev_test' }, 201);
      if (path === '/v1/sdk/realtime/connect-grant') {
        return json({ grant: 'one_use_grant' });
      }
      if (path === '/v1/sdk/devices/revoke') {
        return new Response(null, { status: 204, headers: serverHeaders });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    let centrifugoCreates = 0;
    const legacyFactory: CentrifugeFactory = {
      createClient: () => {
        centrifugoCreates++;
        throw new Error('legacy transport must not be selected');
      },
      UnauthorizedError: class extends Error {},
    };
    let openedUrl = '';
    const requestHeaders: Record<string, string> = {};
    const xhrFactory = (): MinimalXhr => {
      const xhr: MinimalXhr = {
        readyState: 0,
        status: 0,
        responseText: '',
        onreadystatechange: null,
        onerror: null,
        open(_method, url) {
          openedUrl = url;
        },
        setRequestHeader(name, value) {
          requestHeaders[name] = value;
        },
        send() {
          xhr.readyState = 2;
          xhr.status = 200;
          xhr.onreadystatechange?.();
        },
        abort() {
          xhr.onerror?.();
        },
        getResponseHeader() {
          return null;
        },
      };
      return xhr;
    };

    const storage = new InMemorySecureStorage();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: true,
      centrifugeFactory: legacyFactory,
      xhrFactory,
    });
    core.subscribeConnection(() => {});
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(centrifugoCreates).toBe(0);
    expect(paths).toContain('/v1/sdk/realtime/connect-grant');
    expect(paths).not.toContain('/v1/sdk/realtime/token');
    expect(openedUrl).toBe('https://api.test/v1/sdk/sse?grant=one_use_grant');
    expect(requestHeaders['X-ClarioDesk-Signature']).toBeUndefined();
    expect(requestHeaders['Last-Event-ID']).toBeUndefined();
  });
});
