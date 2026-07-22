/**
 * Pure SSE wire-format parser (RFC 6202 / Hono `streamSSE`). Kept separate from
 * the transport so it can be unit-tested without an HTTP client.
 *
 * ```
 *   id: <event-id>
 *   event: <name>          // 'ping' is filtered by the caller, not here
 *   data: <json>           // multiple data: lines join with '\n'
 *   <blank line>           // dispatches the buffered event
 * ```
 *
 * `feed()` accepts the cumulative-or-incremental text an XHR exposes and only
 * dispatches once a complete line terminator (`\n`) is seen, buffering any
 * trailing partial line until more bytes arrive.
 */
export interface SseEvent {
  id: string | null;
  event: string | null;
  data: string;
}

export class SseEventParser {
  private buffer = '';
  private currentId: string | null = null;
  private currentEvent: string | null = null;
  private dataLines: string[] = [];

  /** Last `id:` seen across all dispatched events — drives Last-Event-ID. */
  lastEventId: string | null = null;

  /**
   * Feed a chunk of raw text. Returns every event whose dispatching blank line
   * was completed in this chunk (often zero or one, occasionally several).
   */
  feed(chunk: string): SseEvent[] {
    this.buffer += chunk;
    const out: SseEvent[] = [];
    let nl: number;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      let line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      // Tolerate CRLF.
      if (line.endsWith('\r')) line = line.slice(0, -1);
      const ev = this.consumeLine(line);
      if (ev) out.push(ev);
    }
    return out;
  }

  private consumeLine(line: string): SseEvent | null {
    if (line === '') {
      // Blank line dispatches the buffered event.
      if (this.dataLines.length === 0 && this.currentEvent === null) {
        return null;
      }
      const ev: SseEvent = {
        id: this.currentId,
        event: this.currentEvent,
        data: this.dataLines.join('\n'),
      };
      if (this.currentId !== null) this.lastEventId = this.currentId;
      this.currentId = null;
      this.currentEvent = null;
      this.dataLines = [];
      return ev;
    }
    if (line.startsWith(':')) return null; // comment
    const colon = line.indexOf(':');
    if (colon < 0) return null; // malformed
    const field = line.slice(0, colon);
    let value = line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    switch (field) {
      case 'id':
        this.currentId = value;
        break;
      case 'event':
        this.currentEvent = value;
        break;
      case 'data':
        this.dataLines.push(value);
        break;
    }
    return null;
  }
}
