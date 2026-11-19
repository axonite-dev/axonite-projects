/**
 * The burndown of a stream's tasks: the story points left day by day against the
 * planned straight line to the stream's `end`. Pure logic — the drawing is
 * `StreamTasksView.renderBurndown`.
 *
 * Days are the axis' cells; a **boundary** `b` is the moment between them — `0` before
 * the first day, `b` the end of day `b - 1`. The fact is read at the boundaries:
 * a task is in scope from the day it was created (the tracker's `tracker_created`, else
 * the note's `created`; before the first day — from boundary 0), a `done` one burns on
 * the day it `finished`, a `canceled` one leaves the scope that day. Only tasks with an
 * estimate count; a closed task without `finished` cannot be placed and is left out.
 * Estimates are today's — there is no history of them.
 */

import type { StreamTask } from "@/tasks";

const DAY_MS = 86_400_000;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})/;

/** A `YYYY-MM-DD…` value's day as a whole number of days; `undefined` when it has none. */
export function dayNumber(value: string | undefined): number | undefined {
  const match = value === undefined ? null : DAY_RE.exec(value.trim());
  if (!match) return undefined;
  return Math.round(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS);
}

/** A day number as `YYYY-MM-DD`. */
export function dayString(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** A day number's weekday, 0 = Sunday. */
export function weekday(day: number): number {
  return new Date(day * DAY_MS).getUTCDay();
}

export interface Burndown {
  /** The first day of the axis. */
  start: number;
  /** The number of days on the axis (at least one). */
  days: number;
  /** The stream's `end` (the deadline), when it has one. */
  end?: number;
  /** Today, as a day number (may lie off the axis). */
  today: number;
  /**
   * The points left at boundaries `0 … actual.length - 1` — up to the end of today, or
   * the axis' end, whichever is earlier.
   */
  actual: number[];
  /** Points added to the scope on each day of the axis (by index). */
  added: number[];
  /** Points burnt (done) on each day. */
  burnt: number[];
  /** Points taken out of the scope (canceled) on each day. */
  dropped: number[];
  /**
   * The plan: a straight line from `from` (the first boundary with points in scope) to
   * zero at the end of the deadline's day; absent without a deadline or any scope
   * before it.
   */
  ideal?: { from: number; value: number; to: number };
  /** The scope now (points not canceled). */
  scope: number;
  /** Points left now. */
  remaining: number;
  /** Tasks without an estimate — not on the chart. */
  unestimated: number;
  /** Closed tasks with an estimate but no `finished` — not on the chart. */
  undated: number;
}

interface TaskSpan {
  points: number;
  /** Day index (relative to the axis' start) it entered the scope; negative = before. */
  added: number;
  /** Day index it was closed, when it is. */
  closed?: number;
  canceled: boolean;
}

/** The plan's value at boundary `b`; `undefined` outside it. */
export function idealAt(burndown: Burndown, b: number): number | undefined {
  const ideal = burndown.ideal;
  if (!ideal || b < ideal.from || b > ideal.to) return undefined;
  if (ideal.to === ideal.from) return 0;
  return ideal.value * (1 - (b - ideal.from) / (ideal.to - ideal.from));
}

/**
 * The burndown of `tasks` (every task of the stream, whatever the board's filter) for
 * a stream planned `streamStart` … `streamEnd` (`YYYY-MM-DD`, either may be absent),
 * read on `today` (`YYYY-MM-DD`).
 */
export function computeBurndown(
  tasks: readonly StreamTask[],
  streamStart: string | undefined,
  streamEnd: string | undefined,
  today: string,
): Burndown {
  const todayDay = dayNumber(today) as number;
  let unestimated = 0;
  let undated = 0;
  const raw: Array<{ points: number; added?: number; closed?: number; canceled: boolean }> = [];
  for (const task of tasks) {
    if (task.estimate === undefined) {
      if (task.status !== "canceled") unestimated++;
      continue;
    }
    const closedStatus = task.status === "done" || task.status === "canceled";
    const added = dayNumber(task.trackerCreated ?? task.created);
    let closed: number | undefined;
    if (closedStatus) {
      closed = dayNumber(task.finished);
      if (closed === undefined) {
        undated++;
        continue;
      }
      if (added !== undefined && closed < added) closed = added;
    }
    raw.push({ points: task.estimate, added, closed, canceled: task.status === "canceled" });
  }

  const known = raw.flatMap((t) => [t.added, t.closed]).filter((d): d is number => d !== undefined);
  const end = dayNumber(streamEnd);
  const start =
    dayNumber(streamStart) ??
    (raw.some((t) => t.added !== undefined)
      ? Math.min(...raw.flatMap((t) => (t.added === undefined ? [] : [t.added])))
      : Math.min(todayDay, end ?? todayDay));
  const last = Math.max(start, todayDay, end ?? start, ...known);
  const days = last - start + 1;

  const spans: TaskSpan[] = raw.map((t) => ({
    points: t.points,
    added: t.added === undefined ? -1 : t.added - start,
    closed: t.closed === undefined ? undefined : t.closed - start,
    canceled: t.canceled,
  }));

  const added = new Array<number>(days).fill(0);
  const burnt = new Array<number>(days).fill(0);
  const dropped = new Array<number>(days).fill(0);
  for (const span of spans) {
    if (span.added >= 0 && span.added < days) added[span.added] += span.points;
    if (span.closed !== undefined && span.closed >= 0 && span.closed < days) {
      (span.canceled ? dropped : burnt)[span.closed] += span.points;
    }
  }

  // Left at boundary b: in scope (added before it) and not closed before it.
  const leftAt = (b: number): number =>
    spans.reduce(
      (sum, s) => (s.added < b && !(s.closed !== undefined && s.closed < b) ? sum + s.points : sum),
      0,
    );
  const elapsed = Math.min(days, Math.max(0, todayDay - start + 1));
  const actual: number[] = [];
  for (let b = 0; b <= elapsed; b++) actual.push(leftAt(b));

  let ideal: Burndown["ideal"];
  if (end !== undefined && end >= start) {
    const to = end - start + 1;
    for (let b = 0; b < Math.min(to, actual.length); b++) {
      if (actual[b] > 0) {
        ideal = { from: b, value: actual[b], to };
        break;
      }
    }
  }

  const scope = spans.reduce((sum, s) => (s.canceled ? sum : sum + s.points), 0);
  const remaining = spans.reduce((sum, s) => (s.closed === undefined ? sum + s.points : sum), 0);
  return {
    start,
    days,
    end,
    today: todayDay,
    actual,
    added,
    burnt,
    dropped,
    ideal,
    scope,
    remaining,
    unestimated,
    undated,
  };
}
