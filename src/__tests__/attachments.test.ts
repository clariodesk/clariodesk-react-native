import type { ImageNormalizer, Uploader } from '../core/attachments';
import { ClarioDeskCore } from '../core/clariodesk-core';
import type { Message } from '../core/models';
import type { MinimalXhr } from '../core/sse-client';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage } from '../storage/secure-storage';

const ISO = '2026-06-03T10:00:00.000Z';
const ticketJson = (id = 't1') => ({
  id,
  type: 'ticket',
  subject: 'S',
  status: 'open',
  createdAt: ISO,
  updatedAt: ISO,
  lastMessageAt: ISO,
});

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
    if (path === '/v1/sdk/attachments/sign') {
      const mime = (body?.mime as string) ?? '';
      return json({
        attachmentId: `att-${signSeq++}`,
        uploadUrl: 'https://r2.test/put',
        kind: mime.startsWith('video') ? 'video' : mime.startsWith('image') ? 'image' : 'file',
      });
    }
    const msg = path.match(/^\/v1\/sdk\/tickets\/([^/]+)\/messages$/);
    if (msg && method === 'POST') {
      const ids = (body?.attachmentIds as string[]) ?? [];
      return json(
        {
          message: {
            id: 'srv-1',
            ticketId: msg[1],
            authorType: 'end_user',
            authorName: null,
            clientId: body?.clientId ?? null,
            body: body?.body ?? '',
            createdAt: ISO,
            attachments: ids.map((id) => ({
              id,
              kind: 'image',
              mimeType: 'image/jpeg',
              sizeBytes: 100,
              url: 'https://r2/x',
            })),
          },
        },
        201
      );
    }
    const refresh = path.match(/^\/v1\/sdk\/attachments\/([^/]+)\/url$/);
    if (refresh && method === 'GET')
      return json({
        attachment: {
          id: refresh[1],
          kind: 'image',
          mimeType: 'image/jpeg',
          sizeBytes: 100,
          url: 'https://r2/fresh',
          urlExpiresAt: '2099-01-01T00:00:00.000Z',
        },
      });
    const get = path.match(/^\/v1\/sdk\/tickets\/([^/]+)$/);
    if (get && method === 'GET') return json({ ticket: ticketJson(get[1]), messages: [] });
    if (path === '/v1/sdk/devices/revoke') return new Response(null, { status: 204, headers });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const normalizer: ImageNormalizer = {
  toJpeg: async (uri) => ({ uri: `${uri}.jpg`, width: 100, height: 80, sizeBytes: 1234 }),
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

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const core = ClarioDeskCore.instance;
afterEach(async () => {
  if (core.isInitialized) await core.reset();
});

async function boot(fetchImpl: typeof fetch, uploader: Uploader): Promise<void> {
  const storage = new InMemorySecureStorage();
  await core.init({
    apiKey: 'pk_test_x',
    baseUrl: 'https://api.test',
    secureStorage: storage,
    deviceKey: new SoftwareDeviceKey(storage),
    fetchImpl,
    experimentalCentrifugo: false,
    attachments: { uploader, normalizer },
    xhrFactory,
  });
}

describe('attachments', () => {
  it('uploads + binds attachmentIds, shows optimistic stubs, then reconciles', async () => {
    const { fetchImpl, calls } = makeFetch();
    const uploads: string[] = [];
    const uploader: Uploader = {
      put: async (_url, file, o) => {
        o.onProgress?.(1);
        uploads.push(file.mime);
      },
    };
    await boot(fetchImpl, uploader);

    const emissions: Message[][] = [];
    core.subscribeMessages('t1', (m) => emissions.push(m));
    await flush();

    await core.sendMessage('t1', 'pics', {
      attachments: [
        { uri: 'file:///a.heic', mime: 'image/heic', kind: 'image' },
        { uri: 'file:///b.png', mime: 'image/png', kind: 'image' },
      ],
    });
    await flush();

    // Optimistic emission had 2 local stubs with a localPath preview.
    const optimistic = emissions.find((e) => e.some((m) => m.pending && m.attachments.length === 2));
    expect(optimistic).toBeDefined();
    const stub = optimistic!.find((m) => m.pending)!;
    expect(stub.attachments[0]!.localPath).toBe('file:///a.heic');

    // Both images were normalized to JPEG and uploaded.
    expect(uploads).toEqual(['image/jpeg', 'image/jpeg']);

    // The message POST bound the two signed attachment ids.
    const post = calls.find((c) => /\/messages$/.test(c.path) && c.method === 'POST');
    expect(post?.body?.attachmentIds).toEqual(['att-0', 'att-1']);

    // Final state is the reconciled server row with its attachments.
    const last = emissions[emissions.length - 1]!;
    expect(last).toHaveLength(1);
    expect(last[0]!.id).toBe('srv-1');
    expect(last[0]!.attachments).toHaveLength(2);
  });

  it('reports upload progress on the stub id mid-flight', async () => {
    const { fetchImpl } = makeFetch();
    let release: (() => void) | null = null;
    const uploader: Uploader = {
      put: (_url, _file, o) =>
        new Promise<void>((resolve) => {
          o.onProgress?.(0.5);
          release = () => {
            o.onProgress?.(1);
            resolve();
          };
        }),
    };
    await boot(fetchImpl, uploader);

    let stubId: string | null = null;
    core.subscribeMessages('t1', (m) => {
      const p = m.find((x) => x.pending && x.attachments.length === 1);
      if (p) stubId = p.attachments[0]!.id;
    });
    await flush();

    const send = core.sendMessage('t1', '', {
      attachments: [{ uri: 'file:///a.png', mime: 'image/png', kind: 'image' }],
    });
    await flush();

    expect(stubId).not.toBeNull();
    const progress = core.attachmentUploadProgress(stubId!);
    expect(progress?.current()).toBe(0.5);

    release!();
    await send;
    await flush();
    // Cleared once the send confirms.
    expect(core.attachmentUploadProgress(stubId!)).toBeNull();
  });

  it('refreshAttachmentUrl re-presigns without mutating the cache', async () => {
    const { fetchImpl } = makeFetch();
    await boot(fetchImpl, { put: async () => {} });
    const fresh = await core.refreshAttachmentUrl('att-x');
    expect(fresh.url).toBe('https://r2/fresh');
    expect(fresh.id).toBe('att-x');
  });
});
