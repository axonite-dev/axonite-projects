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
 * Reformats a stored `YYYY-MM-DDTHH:mm:ss` value (frontmatter `created`/`updated`)
 * for display as `DD.MM.YYYY HH:mm` — day-first, dropping the seconds. Falls back
 * to the raw value when it doesn't match the expected shape. Display-only: sorting
 * still runs on the raw (lexically ordered) stored value, so it stays correct.
 */
export function displayDateTime(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(value);
  if (!match) return value;
  const [, year, month, day, time] = match;
  return `${day}.${month}.${year} ${time}`;
}
