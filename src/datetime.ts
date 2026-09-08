/**
 * Local-time date/time formatters shared by the repository (frontmatter
 * `created`/`updated`, change-log timestamps) and the in-note widgets. The
 * canonical formats are defined in `docs/stream-format.md`.
 */

/** Zero-pads a number to two digits. */
export function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}

/** `YYYY-MM-DD`. */
export function formatDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** `YYYY-MM-DDTHH:mm:ss` (local time) — used for `created`/`updated`. */
export function formatDateTime(date: Date): string {
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
  return `${formatDate(date)}T${time}`;
}

/** `YYYY-MM-DD HH:mm` (local time, minute precision) — used for change-log entries. */
export function formatLogTimestamp(date: Date): string {
  return `${formatDate(date)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * Parses a change-log timestamp (`YYYY-MM-DD HH:mm`, local time) back into a
 * `Date`, or `null` when the text is not in that format.
 */
export function parseLogTimestamp(timestamp: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(timestamp.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  const date = new Date(y, mo - 1, d, h, mi);
  return Number.isNaN(date.getTime()) ? null : date;
}
