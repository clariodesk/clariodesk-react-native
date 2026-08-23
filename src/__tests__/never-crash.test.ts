import { ClarioDeskCore } from '../core/clariodesk-core';
import type { ClarioDeskDiagnostic } from '../core/errors';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage, type SecureStorage } from '../storage/secure-storage';

// Never-crash regression (B3, docs/PRE_PRODUCTION_AUDIT_2026-07.md). The outbox
// flush runs fire-and-forget from background callers (`void this.flushOutbox()`
// on connect / resume / connectivity-return). Its secure-storage touches
// (outboxRead at the top, outboxRemove in the terminal-drop path) used to sit
// under a try/finally with no catch, so a Keychain/Keystore throw (locked
// device, decrypt-after-restore) escaped as an unhandled rejection. This pins
// that a throwing storage is swallowed into a diagnostic instead.

function bootstrapFetch(): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const path = new URL(url).pathname;
    const headers = { 'X-Server-Time': String(Math.floor(Date.now() / 1000)) };
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), {
        status,
        headers: { ...headers, 'Content-Type': 'application/json' },
      });
    if (path === '/v1/sdk/devices/challenge')
      return json({ challenge: 'Y2g=', challengeExpiresAt: 0, serverTime: 0 }, 201);
    if (path === '/v1/sdk/devices') return json({ deviceId: 'dev_test', serverTime: 0 }, 201);
    if (path === '/v1/sdk/devices/revoke') return new Response(null, { status: 204, headers });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

const throwingStorage: SecureStorage = {
  read: async () => {
    throw new Error('errSecInteractionNotAllowed (keychain locked)');
  },
  write: async () => {
    throw new Error('errSecInteractionNotAllowed (keychain locked)');
  },
  delete: async () => {
    throw new Error('errSecInteractionNotAllowed (keychain locked)');
  },
};

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe('never-crash: flushOutbox', () => {
  const core = ClarioDeskCore.instance;

  afterEach(async () => {
    if (core.isInitialized) await core.reset();
  });

  it('swallows a secure-storage failure into a diagnostic instead of rejecting', async () => {
    const diagnostics: ClarioDeskDiagnostic[] = [];
    const storage = new InMemorySecureStorage();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl: bootstrapFetch(),
      experimentalCentrifugo: false,
      onDiagnostic: (d) => diagnostics.push(d),
    });
    await tick();

    // Simulate the Keychain going unreadable mid-session, then run the exact
    // background call the connect/resume paths make.
    (core as unknown as { secureStorage: SecureStorage }).secureStorage = throwingStorage;

    const flush = (core as unknown as { flushOutbox: () => Promise<void> }).flushOutbox();
    // The promise MUST resolve (not reject) — this is the unhandled-rejection guard.
    await expect(flush).resolves.toBeUndefined();
    expect(diagnostics.some((d) => d.code === 'outbox_flush_error')).toBe(true);
  });
});
