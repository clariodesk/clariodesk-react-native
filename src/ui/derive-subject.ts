/**
 * Derive a scannable subject from the first message body (truncate ~60 chars).
 *
 * Client-side stopgap, byte-identical to the Flutter SDK's `deriveSubject`
 * (`cd_util.dart`): the canonical derivation is server-side once
 * `tickets.subject` goes nullable (V1_LOCKED Slice 10 "subject optional").
 * The end user is never asked for a subject — but the create-ticket endpoint
 * still requires `subject` (min 1), so the UI must supply one here.
 */
export function deriveSubject(body: string): string {
  const s = body.trim().replace(/\n/g, ' ');
  if (s.length <= 60) return s;
  return `${s.slice(0, 60)}…`;
}

/**
 * Bug-report subject rule, frozen to match the
 * Flutter and Swift SDKs: **first line** of the description, trimmed, max 60
 * chars (no ellipsis), fallback `"Bug report"` when the description is empty.
 * The end user never types a title. Used by `ClarioDesk.submitBugReport`.
 *
 * Splits on `\n` only — same as Flutter/Swift. A trailing `\r` from a `\r\n`
 * line ending is stripped by the subsequent `trim()`; a bare `\r` is not a line
 * break (matching the other two SDKs).
 */
export function deriveBugSubject(description: string): string {
  const firstLine = description.split('\n', 1)[0] ?? '';
  const trimmed = firstLine.trim();
  if (trimmed.length === 0) return 'Bug report';
  return trimmed.slice(0, 60);
}
