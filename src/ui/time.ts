/**
 * Dependency-free time formatters, ported verbatim from the Flutter
 * `cd_time.dart`. All convert to local time first (JS `Date` getters are local).
 */

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** Inbox rows: `now` / `5m` / `3h` / `2d` / `12/5` (day/month, no leading zeros). */
export function relativeShort(when: Date, now: Date = new Date()): string {
  const diffMs = now.getTime() - when.getTime();
  const min = Math.floor(diffMs / 60_000);
  if (min < 1) return 'now';
  if (min < 60) return `${min}m`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return `${when.getDate()}/${when.getMonth() + 1}`;
}

/** Message bubbles: 12-hour `9:41 AM`. */
export function clockTime(when: Date): string {
  const h = when.getHours();
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  const minute = String(when.getMinutes()).padStart(2, '0');
  const period = h < 12 ? 'AM' : 'PM';
  return `${hour12}:${minute} ${period}`;
}

/** True when `a` and `b` fall on the same local calendar day. */
export function sameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** Thread day dividers: `Today` / `Yesterday` / `12 May` (+ ` 2024` if not this year). */
export function dayLabel(when: Date, now: Date = new Date()): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(when.getFullYear(), when.getMonth(), when.getDate());
  const deltaDays = Math.round(
    (today.getTime() - day.getTime()) / 86_400_000
  );
  if (deltaDays === 0) return 'Today';
  if (deltaDays === 1) return 'Yesterday';
  const base = `${when.getDate()} ${MONTHS[when.getMonth()]}`;
  return when.getFullYear() === now.getFullYear()
    ? base
    : `${base} ${when.getFullYear()}`;
}
