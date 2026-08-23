/**
 * Bug-report pipeline. Drives the real
 * `ClarioDeskCore` singleton (via the `ClarioDesk.submitBugReport` facade) over
 * a recording fetch — asserting the `POST /v1/sdk/tickets` wire bytes:
 * `type:'bug'`, the derived subject, `client_context.screen_name`, and the
 * screenshot + logs attachment ids. Plus `deriveBugSubject` parity vectors
 * shared with the Flutter/Swift tests.
 */
import type { ImageNormalizer, Uploader } from '../core/attachments';
import { ClarioDeskCore } from '../core/clariodesk-core';
import type { MinimalXhr } from '../core/sse-client';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { ClarioDesk } from '../index';
import { InMemorySecureStorage } from '../storage/secure-storage';
import { deriveBugSubject } from '../ui/derive-subject';

// Optional `expo-file-system` peer (not installed) — mocked virtually so the
// logs attachment writes to a real `file://` temp file. `mock`-prefixed name is
// the only kind jest lets the hoisted factory close over.
const mockWriteAsStringAsync = jest.fn(async (_uri: string, _contents: string) => {});
jest.mock(
  'expo-file-system',
  () => ({
    cacheDirectory: 'file:///cache/',
    writeAsStringAsync: (uri: string, contents: string) => mockWriteAsStringAsync(uri, contents),
  }),
  { virtual: true },
);

const ISO = '2026-06-03T10:00:00.000Z';
const ticketJson = (id = 't-bug', type = 'bug') => ({
  id,
  type,
  subject: 'S',
  status: 'open',
  createdAt: ISO,
  updatedAt: ISO,
  lastMessageAt: ISO,
});

interface SignBody {
  mime?: string;
}
interface Call {
  path: string;
  method: string;
  body: Record<string, unknown> | null;
}
function makeFetch() {
  let signSeq = 0;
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
    if (path === '/v1/sdk/devices/revoke') return new Response(null, { status: 204, headers });
    if (path === '/v1/sdk/attachments/sign') {
      const mime = ((body as SignBody)?.mime as string) ?? '';
      return json({
        attachmentId: `att-${signSeq++}`,
        uploadUrl: 'https://r2.test/put',
        kind: mime.startsWith('video') ? 'video' : mime.startsWith('image') ? 'image' : 'file',
      });
    }
    if (path === '/v1/sdk/tickets' && method === 'POST') {
      const ids = (body?.attachmentIds as string[]) ?? [];
      return json(
        {
          ticket: ticketJson('t-bug', (body?.type as string) ?? 'ticket'),
          message: {
            id: 'srv-1',
            ticketId: 't-bug',
            authorType: 'end_user',
            authorName: null,
            clientId: body?.clientId ?? null,
            body: body?.body ?? '',
            createdAt: ISO,
            attachments: ids.map((id) => ({
              id,
              kind: 'file',
              mimeType: 'text/plain',
              sizeBytes: 100,
              url: 'https://r2/x',
            })),
          },
        },
        201,
      );
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const normalizer: ImageNormalizer = {
  toJpeg: async (uri) => ({
    uri: `${uri}.jpg`,
    width: 100,
    height: 80,
    sizeBytes: 1234,
  }),
};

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

const noopUploader: Uploader = { put: async () => {} };
const core = ClarioDeskCore.instance;
beforeEach(() => {
  mockWriteAsStringAsync.mockReset();
  mockWriteAsStringAsync.mockResolvedValue(undefined);
});
afterEach(async () => {
  if (core.isInitialized) await core.reset();
});

async function boot(
  fetchImpl: typeof fetch,
  opts: {
    screenName?: string | null;
    logs?: (() => Promise<string | null>) | undefined;
    uploader?: Uploader;
  } = {},
): Promise<void> {
  const storage = new InMemorySecureStorage();
  await core.init({
    apiKey: 'pk_live_x',
    baseUrl: 'https://api.test',
    secureStorage: storage,
    deviceKey: new SoftwareDeviceKey(storage),
    fetchImpl,
    experimentalCentrifugo: false,
    attachments: { uploader: opts.uploader ?? noopUploader, normalizer },
    xhrFactory,
    screenNameProvider: opts.screenName !== undefined ? () => opts.screenName ?? null : undefined,
    logCollector: opts.logs,
  });
}

describe('submitBugReport', () => {
  it('posts type:bug + D8 subject + screen_name + screenshot & logs ids', async () => {
    const { fetchImpl, calls } = makeFetch();
    const uploaded: string[] = [];
    const uploader: Uploader = {
      put: async (_url, file) => {
        uploaded.push(file.mime);
      },
    };
    await boot(fetchImpl, {
      screenName: 'CheckoutScreen',
      logs: async () => 'log line 1\nlog line 2',
      uploader,
    });

    const res = await ClarioDesk.submitBugReport({
      description: 'App crashes on checkout\nmore detail on the next line',
      screenshot: {
        uri: 'file:///shot.jpg',
        mime: 'image/jpeg',
        kind: 'image',
      },
    });
    expect(res.ticket.id).toBe('t-bug');

    const post = calls.find((c) => c.path === '/v1/sdk/tickets' && c.method === 'POST');
    expect(post).toBeDefined();
    expect(post!.body?.type).toBe('bug');
    // D8: first line only, trimmed, ≤60 chars.
    expect(post!.body?.subject).toBe('App crashes on checkout');
    const ctx = post!.body?.client_context as Record<string, unknown>;
    expect(ctx?.screen_name).toBe('CheckoutScreen');
    // Screenshot (att-0) + logs (att-1), in order.
    expect(post!.body?.attachmentIds).toEqual(['att-0', 'att-1']);

    // The screenshot was normalized to JPEG; the logs went up as text/plain.
    expect(uploaded).toEqual(['image/jpeg', 'text/plain']);
    const signMimes = calls
      .filter((c) => c.path === '/v1/sdk/attachments/sign')
      .map((c) => (c.body as SignBody)?.mime);
    expect(signMimes).toEqual(['image/jpeg', 'text/plain']);

    // Logs were written to a real file:// temp file (not a data: URI), and the
    // full (sub-16 KB) tail round-tripped verbatim.
    expect(mockWriteAsStringAsync).toHaveBeenCalledTimes(1);
    const [logUri, logContents] = mockWriteAsStringAsync.mock.calls[0]!;
    expect(logUri).toMatch(/^file:\/\/\/cache\/clariodesk-logs-\d+\.txt$/);
    expect(logContents).toBe('log line 1\nlog line 2');
  });

  it('still submits with no screenshot and no logCollector (capture-absent path)', async () => {
    const { fetchImpl, calls } = makeFetch();
    await boot(fetchImpl, {}); // no screenName provider, no logs

    const res = await ClarioDesk.submitBugReport({ description: 'Bug!' });
    expect(res.ticket.id).toBe('t-bug');

    const post = calls.find((c) => c.path === '/v1/sdk/tickets' && c.method === 'POST');
    expect(post!.body?.type).toBe('bug');
    expect(post!.body?.subject).toBe('Bug!');
    // No attachments were bound.
    expect(post!.body?.attachmentIds).toBeUndefined();
    // No sign calls at all.
    expect(calls.some((c) => c.path === '/v1/sdk/attachments/sign')).toBe(false);
    // client_context present, screen_name null (no provider).
    const ctx = post!.body?.client_context as Record<string, unknown>;
    expect(ctx).toBeDefined();
    expect(ctx.screen_name).toBeNull();
  });

  it('a logCollector that throws still submits (logs simply omitted)', async () => {
    const { fetchImpl, calls } = makeFetch();
    await boot(fetchImpl, {
      logs: async () => {
        throw new Error('collector blew up');
      },
    });

    const res = await ClarioDesk.submitBugReport({ description: 'Boom' });
    expect(res.ticket.id).toBe('t-bug');
    const post = calls.find((c) => c.path === '/v1/sdk/tickets' && c.method === 'POST');
    expect(post!.body?.attachmentIds).toBeUndefined();
    // The collector threw before any write.
    expect(mockWriteAsStringAsync).not.toHaveBeenCalled();
  });

  it('a temp-file write error omits logs but still submits', async () => {
    const { fetchImpl, calls } = makeFetch();
    mockWriteAsStringAsync.mockRejectedValueOnce(new Error('disk full'));
    await boot(fetchImpl, { logs: async () => 'some logs' });

    const res = await ClarioDesk.submitBugReport({ description: 'Boom' });
    expect(res.ticket.id).toBe('t-bug');
    const post = calls.find((c) => c.path === '/v1/sdk/tickets' && c.method === 'POST');
    // Write failed → no logs attachment bound, but the report went through.
    expect(post!.body?.attachmentIds).toBeUndefined();
  });

  it('a logs upload failure retries once without logs and still submits', async () => {
    const { fetchImpl, calls } = makeFetch();
    // Fail only the text/plain (logs) upload; the screenshot uploads fine.
    const uploader: Uploader = {
      put: async (_url, file) => {
        if (file.mime === 'text/plain') throw new Error('logs PUT failed');
      },
    };
    await boot(fetchImpl, { logs: async () => 'some logs', uploader });

    const res = await ClarioDesk.submitBugReport({
      description: 'Crash on save',
      screenshot: {
        uri: 'file:///shot.jpg',
        mime: 'image/jpeg',
        kind: 'image',
      },
    });
    expect(res.ticket.id).toBe('t-bug');

    // The first attempt threw while uploading logs (before its POST); the retry
    // dropped the logs and reached the server exactly once with only the
    // screenshot bound (re-signed → att-2).
    const posts = calls.filter((c) => c.path === '/v1/sdk/tickets' && c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body?.attachmentIds).toEqual(['att-2']);
  });

  it('a screenshot upload failure propagates (not retried)', async () => {
    const { fetchImpl } = makeFetch();
    const uploader: Uploader = {
      put: async (_url, file) => {
        if (file.mime === 'image/jpeg') throw new Error('screenshot PUT failed');
      },
    };
    await boot(fetchImpl, { logs: async () => 'some logs', uploader });

    await expect(
      ClarioDesk.submitBugReport({
        description: 'Crash',
        screenshot: {
          uri: 'file:///shot.jpg',
          mime: 'image/jpeg',
          kind: 'image',
        },
      }),
    ).rejects.toThrow();
  });

  it('tails logs to 16 KB of UTF-8 bytes, not UTF-16 chars (CJK parity vector)', async () => {
    const { fetchImpl } = makeFetch();
    // 20000 × '好' (3 UTF-8 bytes each) = 60000 bytes / 20000 UTF-16 units.
    const big = '好'.repeat(20000);
    await boot(fetchImpl, { logs: async () => big });

    await ClarioDesk.submitBugReport({ description: 'x' });

    expect(mockWriteAsStringAsync).toHaveBeenCalledTimes(1);
    const written = mockWriteAsStringAsync.mock.calls[0]![1];
    const byteLen = new TextEncoder().encode(written).length;
    // The tail is capped by BYTES, not chars: ≤ 16 KB (a char-based slice would
    // have shipped ~48 KB here).
    expect(byteLen).toBeLessThanOrEqual(16 * 1024);
    expect(byteLen).toBeGreaterThan(16 * 1024 - 3);
    // Start snapped to a codepoint boundary — no split char / replacement char.
    expect(written.startsWith('�')).toBe(false);
    expect(written[0]).toBe('好');
  });
});

describe('deriveBugSubject (D8 parity vectors)', () => {
  it('returns a simple description unchanged', () => {
    expect(deriveBugSubject('Simple bug')).toBe('Simple bug');
  });
  it('trims surrounding whitespace', () => {
    expect(deriveBugSubject('   padded   ')).toBe('padded');
  });
  it('uses only the first line', () => {
    expect(deriveBugSubject('first line\nsecond line')).toBe('first line');
  });
  it('handles CRLF newlines', () => {
    expect(deriveBugSubject('line one\r\nline two')).toBe('line one');
  });
  it('caps at 60 chars with no ellipsis', () => {
    const long = 'a'.repeat(80);
    const out = deriveBugSubject(long);
    expect(out).toBe('a'.repeat(60));
    expect(out.length).toBe(60);
    expect(out).not.toContain('…');
  });
  it('falls back to "Bug report" on an empty description', () => {
    expect(deriveBugSubject('')).toBe('Bug report');
  });
  it('falls back on whitespace-only', () => {
    expect(deriveBugSubject('   ')).toBe('Bug report');
  });
  it('falls back when the first line is blank', () => {
    expect(deriveBugSubject('\n\nreal content below')).toBe('Bug report');
  });
});
