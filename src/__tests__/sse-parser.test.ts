import { SseEventParser } from '../core/sse-parser';

describe('SseEventParser', () => {
  it('dispatches a complete event on the blank line', () => {
    const p = new SseEventParser();
    const events = p.feed('id: 1\nevent: ticket.message_added\ndata: {"a":1}\n\n');
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      id: '1',
      event: 'ticket.message_added',
      data: '{"a":1}',
    });
    expect(p.lastEventId).toBe('1');
  });

  it('buffers partial lines across feeds', () => {
    const p = new SseEventParser();
    expect(p.feed('data: hel')).toHaveLength(0);
    expect(p.feed('lo\n')).toHaveLength(0); // line complete, event not dispatched yet
    const events = p.feed('\n');
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toBe('hello');
  });

  it('joins multiple data lines with \\n', () => {
    const p = new SseEventParser();
    const events = p.feed('data: line1\ndata: line2\n\n');
    expect(events[0]?.data).toBe('line1\nline2');
  });

  it('ignores comments and tolerates CRLF', () => {
    const p = new SseEventParser();
    const events = p.feed(': keep-alive\r\nevent: ping\r\ndata: {}\r\n\r\n');
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe('ping');
  });

  it('handles several events in one chunk', () => {
    const p = new SseEventParser();
    const events = p.feed('data: a\n\ndata: b\n\n');
    expect(events.map((e) => e.data)).toEqual(['a', 'b']);
  });

  it('strips exactly one leading space after the colon', () => {
    const p = new SseEventParser();
    const events = p.feed('data:  two-spaces\n\n');
    expect(events[0]?.data).toBe(' two-spaces');
  });
});
