import {
  type Message,
  type Ticket,
  hasCsat,
  isAttachmentUrlStale,
  isLocalAttachment,
  isVideoReady,
  messageFromJson,
  readStateOf,
  ticketFromJson,
} from '../core/models';

const ISO = '2026-06-03T10:00:00.000Z';

function ticket(over: Partial<Ticket> = {}): Ticket {
  return {
    id: 't1',
    type: 'ticket',
    subject: 'S',
    status: 'open',
    createdAt: new Date(ISO),
    updatedAt: new Date(ISO),
    lastMessageAt: new Date(ISO),
    lastMessagePreview: null,
    lastMessageAuthor: null,
    lastReadAt: null,
    hasUnreadReply: false,
    csatScore: null,
    csatComment: null,
    csatRatedAt: null,
    ...over,
  };
}

function message(over: Partial<Message> = {}): Message {
  return {
    id: 'm1',
    seq: null,
    ticketId: 't1',
    authorType: 'end_user',
    authorName: null,
    clientId: null,
    body: 'hi',
    createdAt: new Date('2026-06-03T10:00:05.000Z'),
    attachments: [],
    pending: false,
    failed: false,
    ...over,
  };
}

describe('readStateOf', () => {
  it('is `sending` while the optimistic message is pending', () => {
    expect(readStateOf(message({ pending: true }), ticket())).toBe('sending');
  });

  it('is `sent` when confirmed but support has no read pointer', () => {
    expect(readStateOf(message(), ticket({ lastReadAt: null }))).toBe('sent');
  });

  it('is `sent` when the read pointer is before the message', () => {
    const t = ticket({ lastReadAt: new Date('2026-06-03T10:00:04.000Z') });
    expect(readStateOf(message(), t)).toBe('sent');
  });

  it('is `read` when the read pointer is at or past the message', () => {
    const atSame = ticket({ lastReadAt: new Date('2026-06-03T10:00:05.000Z') });
    const after = ticket({ lastReadAt: new Date('2026-06-03T10:00:06.000Z') });
    expect(readStateOf(message(), atSame)).toBe('read');
    expect(readStateOf(message(), after)).toBe('read');
  });

  it('prefers `sending` over `read` (pending dominates)', () => {
    const t = ticket({ lastReadAt: new Date('2026-06-03T11:00:00.000Z') });
    expect(readStateOf(message({ pending: true }), t)).toBe('sending');
  });
});

describe('ticketFromJson', () => {
  it('round-trips the new fields and tolerates absence', () => {
    const minimal = ticketFromJson({
      id: 't1',
      type: 'ticket',
      subject: 'S',
      status: 'open',
      createdAt: ISO,
      updatedAt: ISO,
      lastMessageAt: ISO,
    });
    expect(minimal.lastReadAt).toBeNull();
    expect(minimal.hasUnreadReply).toBe(false);
    expect(minimal.csatScore).toBeNull();
    expect(hasCsat(minimal)).toBe(false);

    const full = ticketFromJson({
      id: 't1',
      type: 'bug',
      status: 'resolved',
      subject: 'S',
      createdAt: ISO,
      updatedAt: ISO,
      lastMessageAt: ISO,
      lastMessagePreview: 'You: hi',
      lastMessageAuthor: 'end_user',
      lastReadAt: ISO,
      hasUnreadReply: true,
      csatScore: 5,
      csatComment: 'great',
      csatRatedAt: ISO,
    });
    expect(full.type).toBe('bug');
    expect(full.lastReadAt).toEqual(new Date(ISO));
    expect(full.hasUnreadReply).toBe(true);
    expect(full.csatScore).toBe(5);
    expect(hasCsat(full)).toBe(true);
  });

  it('maps future enum values to explicit unknown fallbacks', () => {
    const t = ticketFromJson({
      id: 't1',
      type: 'weird',
      status: 'nonsense',
      subject: 'S',
      createdAt: ISO,
      updatedAt: ISO,
      lastMessageAt: ISO,
      lastMessageAuthor: 'martian',
    });
    expect(t.type).toBe('unknown');
    expect(t.status).toBe('unknown');
    expect(t.lastMessageAuthor).toBe('unknown');
  });
});

describe('messageFromJson', () => {
  it('keeps future author and attachment kinds readable', () => {
    const m = messageFromJson({
      id: 'm-future',
      ticketId: 't1',
      authorType: 'future_author',
      body: 'hello',
      createdAt: ISO,
      futureField: true,
      attachments: [
        { id: 'a-future', kind: 'future_kind', futureField: true },
        { id: 'a-legacy', kind: 'screenshot' },
      ],
    });
    expect(m.authorType).toBe('unknown');
    expect(m.attachments[0]?.kind).toBe('unknown');
    expect(m.attachments[1]?.kind).toBe('file');
  });

  it('parses seq + attachments and defaults the local-only flags', () => {
    const m = messageFromJson({
      id: 'm1',
      ticketId: 't1',
      authorType: 'agent',
      authorName: 'Sam',
      body: 'hello',
      createdAt: ISO,
      seq: 42,
      attachments: [
        {
          id: 'a1',
          kind: 'image',
          mimeType: 'image/jpeg',
          sizeBytes: 1234,
          width: 100,
          height: 80,
          url: 'https://r2/x',
          urlExpiresAt: '2099-01-01T00:00:00.000Z',
        },
      ],
    });
    expect(m.seq).toBe(42);
    expect(m.pending).toBe(false);
    expect(m.failed).toBe(false);
    expect(m.attachments).toHaveLength(1);
    const a = m.attachments[0]!;
    expect(a.kind).toBe('image');
    expect(a.sizeBytes).toBe(1234);
    expect(isLocalAttachment(a)).toBe(false);
    expect(isVideoReady(a)).toBe(false);
    // urlExpiresAt is 2099 → stale only within a minute of (or past) that.
    expect(isAttachmentUrlStale(a, new Date('2099-06-01T00:00:00.000Z'))).toBe(true);
    expect(isAttachmentUrlStale(a, new Date('2026-01-01T00:00:00.000Z'))).toBe(false);
  });

  it('tolerates a missing attachments array and legacy kinds', () => {
    const m = messageFromJson({
      id: 'm1',
      ticketId: 't1',
      authorType: 'end_user',
      body: 'no files',
      createdAt: ISO,
    });
    expect(m.attachments).toEqual([]);
    expect(m.seq).toBeNull();
  });
});
