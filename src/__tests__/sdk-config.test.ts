import { DEFAULT_SDK_RUNTIME_CONFIG, sdkRuntimeConfigFromJson } from '../core/sdk-config';
import { ClarioDeskCore } from '../core/clariodesk-core';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage } from '../storage/secure-storage';

describe('SDK runtime config tolerant reader', () => {
  it('defaults missing and future fields without throwing', () => {
    expect(
      sdkRuntimeConfigFromJson({
        configVersion: 2,
        features: { realtime: false, futureSubsystem: false },
        futureField: { anything: true },
      }),
    ).toEqual({
      configVersion: 2,
      features: {
        realtime: false,
        attachments: true,
        csat: true,
        pushRegistration: true,
      },
      openIdentity: false,
      notice: null,
    });
  });

  it('decodes the open identity posture only when explicitly true', () => {
    expect(sdkRuntimeConfigFromJson({ openIdentity: true }).openIdentity).toBe(true);
    expect(sdkRuntimeConfigFromJson({ openIdentity: 'yes' }).openIdentity).toBe(false);
    expect(DEFAULT_SDK_RUNTIME_CONFIG.openIdentity).toBe(false);
  });

  it('decodes a generic update notice', () => {
    expect(
      sdkRuntimeConfigFromJson({
        features: {},
        notice: {
          message: 'Please update.',
          kind: 'update_required',
          minSupportedVersion: '2.0.0',
          future: true,
        },
      }).notice,
    ).toEqual({
      message: 'Please update.',
      kind: 'update_required',
      minSupportedVersion: '2.0.0',
    });
  });

  it('keeps fail-open defaults explicit', () => {
    expect(DEFAULT_SDK_RUNTIME_CONFIG.features).toEqual({
      realtime: true,
      attachments: true,
      csat: true,
      pushRegistration: true,
    });
  });

  it('gates a feature without quiet-fataling the SDK', async () => {
    const storage = new InMemorySecureStorage();
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: {
          'Content-Type': 'application/json',
          'X-Server-Time': String(Math.floor(Date.now() / 1000)),
        },
      });
    const fetchImpl = (async (input: string | URL | Request) => {
      const raw =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      switch (new URL(raw).pathname) {
        case '/v1/sdk/devices/challenge':
          return json({ challenge: 'Y2g=' }, 201);
        case '/v1/sdk/devices':
          return json({ deviceId: 'dev_config' }, 201);
        case '/v1/sdk/config':
          return json({
            configVersion: 1,
            features: {
              realtime: false,
              attachments: false,
              csat: false,
              pushRegistration: false,
            },
            notice: {
              message: 'Please update.',
              kind: 'update_required',
              minSupportedVersion: '0.2.0',
            },
          });
        case '/v1/sdk/devices/revoke':
          return new Response(null, { status: 204 });
        default:
          return json({ error: 'not_found' }, 404);
      }
    }) as typeof fetch;
    const core = ClarioDeskCore.instance;
    await core.init({
      apiKey: 'pk_test_config',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
    });

    expect(core.currentNotice?.message).toBe('Please update.');
    expect(core.isFeatureEnabled('realtime')).toBe(false);
    expect(core.isFeatureEnabled('attachments')).toBe(false);
    expect(core.isFeatureEnabled('csat')).toBe(false);
    expect(core.isFeatureEnabled('pushRegistration')).toBe(false);
    await expect(core.submitCsat('ticket-id', 5)).rejects.toMatchObject({
      code: 'bad_request',
      message: 'csat_disabled',
    });
    expect(core.isAvailable).toBe(true);
    await core.reset();
  });

  it('does not start realtime from defaults while disabled config is loading', async () => {
    let releaseConfig!: () => void;
    let markConfigRequested!: () => void;
    const configGate = new Promise<void>((resolve) => {
      releaseConfig = resolve;
    });
    const configRequested = new Promise<void>((resolve) => {
      markConfigRequested = resolve;
    });
    let grantCalls = 0;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: {
          'Content-Type': 'application/json',
          'X-Server-Time': String(Math.floor(Date.now() / 1000)),
        },
      });
    const fetchImpl = (async (input: string | URL | Request) => {
      const raw =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      switch (new URL(raw).pathname) {
        case '/v1/sdk/devices/challenge':
          return json({ challenge: 'Y2g=' }, 201);
        case '/v1/sdk/devices':
          return json({ deviceId: 'dev_config_race' }, 201);
        case '/v1/sdk/config':
          markConfigRequested();
          await configGate;
          return json({
            configVersion: 1,
            features: { realtime: false },
            notice: null,
          });
        case '/v1/sdk/realtime/connect-grant':
          grantCalls += 1;
          return json({ grant: 'unexpected' });
        case '/v1/sdk/devices/revoke':
          return new Response(null, { status: 204 });
        default:
          return json({ error: 'not_found' }, 404);
      }
    }) as typeof fetch;
    const storage = new InMemorySecureStorage();
    const core = ClarioDeskCore.instance;
    const boot = core.init({
      apiKey: 'pk_test_config_race',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
    });

    await configRequested;
    const unsubscribe = core.subscribeConnection(() => {});
    releaseConfig();
    await boot;
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(grantCalls).toBe(0);
    unsubscribe();
    await core.reset();
  });

  it('keeps terminal config responses terminal instead of failing open', async () => {
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: {
          'Content-Type': 'application/json',
          'X-Server-Time': String(Math.floor(Date.now() / 1000)),
        },
      });
    const fetchImpl = (async (input: string | URL | Request) => {
      const raw =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      switch (new URL(raw).pathname) {
        case '/v1/sdk/devices/challenge':
          return json({ challenge: 'Y2g=' }, 201);
        case '/v1/sdk/devices':
          return json({ deviceId: 'dev_config_terminal' }, 201);
        case '/v1/sdk/config':
          return json({ error: 'app_suspended' }, 403);
        case '/v1/sdk/devices/revoke':
          return new Response(null, { status: 204 });
        default:
          return json({ error: 'not_found' }, 404);
      }
    }) as typeof fetch;
    const storage = new InMemorySecureStorage();
    const core = ClarioDeskCore.instance;

    await expect(
      core.init({
        apiKey: 'pk_test_config_terminal',
        baseUrl: 'https://api.test',
        secureStorage: storage,
        deviceKey: new SoftwareDeviceKey(storage),
        fetchImpl,
        experimentalCentrifugo: false,
      }),
    ).rejects.toMatchObject({
      code: 'unavailable',
      message: 'app_suspended',
    });
    expect(core.isAvailable).toBe(false);
    await core.reset();
  });
});
