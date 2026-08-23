import { ClarioDesk } from '../index';
import { ClarioDeskCore } from '../core/clariodesk-core';
import { SoftwareDeviceKey } from '../device-key/software-device-key';
import { InMemorySecureStorage } from '../storage/secure-storage';

// Headless RN feedback module (docs/FEEDBACK_BOARD_IN_APP_SURFACE) — parity with
// the Flutter SDK's feedback module. Drives the public `ClarioDesk.feedback.*`
// facade end to end against a fake `/v1/sdk/feedback/*` server (the real signed
// request path, incl. device bootstrap). The prebuilt openBoard() UI on top of
// these is verified separately (widget + on-device).

interface Call {
  path: string;
  method: string;
  body: unknown;
}

function makeFetch() {
  const calls: Call[] = [];
  const fbStatus = (key: string, label: string) => ({
    key,
    label,
    colorHex: null,
  });
  const fbPost = (id: string, hasVoted = false) => ({
    id,
    title: 'Dark mode',
    body: 'Please add a dark theme',
    voteCount: 3,
    commentCount: 1,
    hasVoted,
    pinned: false,
    etaText: null,
    createdAt: '2026-07-12T00:00:00.000Z',
    status: fbStatus('open', 'Open'),
    category: { slug: 'ui', label: 'UI', colorHex: null },
    author: { name: 'Sam', avatarUrl: null },
  });

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : (input as Request).url;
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

    // Device bootstrap.
    if (path === '/v1/sdk/devices/challenge')
      return json({ challenge: 'Y2g=', challengeExpiresAt: 0, serverTime: 0 }, 201);
    if (path === '/v1/sdk/devices') return json({ deviceId: 'dev_test', serverTime: 0 }, 201);
    if (path === '/v1/sdk/devices/revoke') return new Response(null, { status: 204, headers });

    // Feedback board.
    if (path === '/v1/sdk/feedback/board')
      return json({
        board: {
          name: 'Acme Feedback',
          description: 'our roadmap',
          brandingAccentHex: '#93A85A',
          allowAnonymousVotes: true,
          hideVoteCounts: false,
          changelogEnabled: true,
          postGate: 'verified_only',
        },
        statuses: [fbStatus('open', 'Open'), fbStatus('shipped', 'Shipped')],
        categories: [{ slug: 'ui', label: 'UI', colorHex: null }],
      });
    if (path === '/v1/sdk/feedback/posts' && method === 'GET')
      return json({
        posts: [fbPost('p1'), fbPost('p2', true)],
        hasMore: false,
      });
    if (path === '/v1/sdk/feedback/posts' && method === 'POST')
      return json({ post: { id: 'p-new', held: false }, held: false }, 201);
    if (path === '/v1/sdk/feedback/changelog')
      return json({
        entries: [
          {
            id: 'e1',
            title: 'Shipped dark mode',
            body: 'It is here',
            publishedAt: '2026-07-11T00:00:00.000Z',
          },
        ],
      });
    const voteMatch = path.match(/^\/v1\/sdk\/feedback\/posts\/([^/]+)\/vote$/);
    if (voteMatch)
      return json({
        voteCount: method === 'POST' ? 4 : 3,
        hasVoted: method === 'POST',
      });
    const commentMatch = path.match(/^\/v1\/sdk\/feedback\/posts\/([^/]+)\/comments$/);
    if (commentMatch && method === 'POST')
      return json(
        {
          comment: {
            id: 'c-new',
            body: body.body,
            createdAt: '2026-07-12T03:00:00.000Z',
          },
        },
        201,
      );
    const detailMatch = path.match(/^\/v1\/sdk\/feedback\/posts\/([^/]+)$/);
    if (detailMatch && method === 'GET')
      return json({
        post: fbPost(detailMatch[1]!),
        comments: [
          {
            id: 'c1',
            body: 'me too',
            createdAt: '2026-07-12T01:00:00.000Z',
            isTeam: false,
            author: { name: 'Sam' },
          },
          {
            id: 'c2',
            body: 'coming soon',
            createdAt: '2026-07-12T02:00:00.000Z',
            isTeam: true,
            author: { name: null },
          },
        ],
      });

    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe('ClarioDesk.feedback (headless)', () => {
  let core: ClarioDeskCore;

  beforeEach(async () => {
    core = ClarioDeskCore.instance;
    const storage = new InMemorySecureStorage();
    const { fetchImpl } = makeFetch();
    await core.init({
      apiKey: 'pk_test_x',
      baseUrl: 'https://api.test',
      secureStorage: storage,
      deviceKey: new SoftwareDeviceKey(storage),
      fetchImpl,
      experimentalCentrifugo: false,
    });
  });

  afterEach(async () => {
    await core.reset();
  });

  it('board() returns config + taxonomy', async () => {
    const board = await ClarioDesk.feedback.board();
    expect(board.name).toBe('Acme Feedback');
    expect(board.hideVoteCounts).toBe(false);
    expect(board.postGate).toBe('verified_only');
    expect(board.statuses.map((s) => s.key)).toEqual(['open', 'shipped']);
    expect(board.categories[0]!.slug).toBe('ui');
  });

  it('listPosts() parses posts + hasMore + hasVoted', async () => {
    const page = await ClarioDesk.feedback.listPosts();
    expect(page.hasMore).toBe(false);
    expect(page.posts).toHaveLength(2);
    expect(page.posts[0]!.title).toBe('Dark mode');
    expect(page.posts[0]!.voteCount).toBe(3);
    expect(page.posts[0]!.hasVoted).toBe(false);
    expect(page.posts[1]!.hasVoted).toBe(true);
    expect(page.posts[0]!.category?.slug).toBe('ui');
    expect(page.posts[0]!.createdAt).toBeInstanceOf(Date);
  });

  it('post() returns detail + team vs user comments', async () => {
    const detail = await ClarioDesk.feedback.post('p1');
    expect(detail.post.id).toBe('p1');
    expect(detail.comments).toHaveLength(2);
    expect(detail.comments[0]!.isTeam).toBe(false);
    expect(detail.comments[0]!.authorName).toBe('Sam');
    expect(detail.comments[1]!.isTeam).toBe(true);
    expect(detail.comments[1]!.authorName).toBeNull();
  });

  it('vote()/unvote() return the new tally + state', async () => {
    const voted = await ClarioDesk.feedback.vote('p1');
    expect(voted.hasVoted).toBe(true);
    expect(voted.voteCount).toBe(4);
    const unvoted = await ClarioDesk.feedback.unvote('p1');
    expect(unvoted.hasVoted).toBe(false);
    expect(unvoted.voteCount).toBe(3);
  });

  it('submitPost() returns id + held', async () => {
    const created = await ClarioDesk.feedback.submitPost({
      title: 'New idea',
      body: 'details',
      category: 'ui',
    });
    expect(created.id).toBe('p-new');
    expect(created.held).toBe(false);
  });

  it('comment() echoes the submitted body', async () => {
    const c = await ClarioDesk.feedback.comment('p1', 'me three');
    expect(c.id).toBe('c-new');
    expect(c.body).toBe('me three');
  });

  it('changelog() parses published entries', async () => {
    const entries = await ClarioDesk.feedback.changelog();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.title).toBe('Shipped dark mode');
    expect(entries[0]!.publishedAt).toBeInstanceOf(Date);
  });
});
