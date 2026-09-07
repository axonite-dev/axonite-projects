import { pad2 } from "@/datetime";
import { sortStreamRows, StreamRow } from "@/streamsView";

/**
 * Pure layer of the project Gantt page (`ProjectGanttView`): calendar arithmetic on
 * whole days, the zoom scales, the visible range, the header segments and the row
 * order. Nothing here touches the DOM, so the view stays a thin renderer and the
 * geometry can be reasoned about (and later tested) on its own.
 *
 * Dates are `YYYY-MM-DD` strings in the model; here they become **day indices** —
 * days since 1970-01-01, computed through `Date.UTC` so DST never makes a day 23 or
 * 25 hours long. A bar is `[start, end]` inclusive in day indices; a range is
 * `[start, end)` half-open, so `end - start` is the number of days drawn.
 */

/** Days since 1970-01-01 of a `YYYY-MM-DD` day (UTC arithmetic — DST-proof). */
export function dayIndexOf(iso: string): number {
  const [year, month, day] = iso.split("-").map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
}

/** The `YYYY-MM-DD` of a day index (inverse of {@link dayIndexOf}). */
export function isoOfDayIndex(index: number): string {
  const date = new Date(index * 86_400_000);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** Day index of the local calendar day `now` falls on. */
export function todayDayIndex(now: Date = new Date()): number {
  return Math.round(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000);
}

/** `DD.MM` of a day index — the short form the bars carry. */
export function formatShortDay(index: number): string {
  const date = new Date(index * 86_400_000);
  return `${pad2(date.getUTCDate())}.${pad2(date.getUTCMonth() + 1)}`;
}

/** Day of month of a day index, unpadded — the header's unit labels (the month row names the month). */
export function dayOfMonth(index: number): string {
  return String(new Date(index * 86_400_000).getUTCDate());
}

/** Day of week of a day index, Monday-based: `0` = Monday … `6` = Sunday. */
export function weekdayOf(index: number): number {
  // 1970-01-01 was a Thursday (3 in Monday-based numbering).
  return (((index + 3) % 7) + 7) % 7;
}

/** Whether a day index falls on Saturday or Sunday. */
export function isWeekend(index: number): boolean {
  return weekdayOf(index) >= 5;
}

/** The Monday on or before a day index. */
export function mondayOnOrBefore(index: number): number {
  return index - weekdayOf(index);
}

/** The first day of the month a day index falls in. */
export function firstOfMonth(index: number): number {
  const date = new Date(index * 86_400_000);
  return Math.round(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 86_400_000);
}

/** The first day of the month *after* the one a day index falls in. */
export function firstOfNextMonth(index: number): number {
  const date = new Date(index * 86_400_000);
  return Math.round(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / 86_400_000);
}

/** Zoom levels of the Gantt, coarse to fine in `dayWidth` — the order of the switcher. */
export const GANTT_SCALES = ["day", "week", "month"] as const;

export type GanttScale = (typeof GANTT_SCALES)[number];

/** Default zoom of a freshly opened Gantt page. */
export const DEFAULT_GANTT_SCALE: GanttScale = "week";

/** What a zoom level draws: the pixel width of one day and the switcher's label. */
export interface GanttScaleDef {
  /** Width of one calendar day in pixels — every bar and header cell derives from it. */
  dayWidth: number;
  /** Switcher button label. */
  label: string;
  /** Unit of the header's bottom row and of the vertical grid lines. */
  unit: "day" | "week";
}

export const GANTT_SCALE_DEFS: Record<GanttScale, GanttScaleDef> = {
  day: { dayWidth: 36, label: "Дни", unit: "day" },
  week: { dayWidth: 14, label: "Недели", unit: "week" },
  month: { dayWidth: 5, label: "Месяцы", unit: "week" },
};

/** Resolves an untrusted value (a persisted leaf state) to a scale, defaulting when unknown. */
export function sanitizeGanttScale(raw: unknown): GanttScale {
  return typeof raw === "string" && (GANTT_SCALES as readonly string[]).includes(raw)
    ? (raw as GanttScale)
    : DEFAULT_GANTT_SCALE;
}

/** Default width of the sticky column carrying the stream names, in pixels. */
export const DEFAULT_LABEL_WIDTH = 260;
/** Bounds the names column can be dragged to, in pixels. */
export const MIN_LABEL_WIDTH = 120;
export const MAX_LABEL_WIDTH = 720;

/** Clamps a stored column width to its bounds; anything non-numeric → the default. */
export function sanitizeLabelWidth(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_LABEL_WIDTH;
  return Math.round(Math.min(MAX_LABEL_WIDTH, Math.max(MIN_LABEL_WIDTH, raw)));
}

/** The days the Gantt draws: `[start, end)` in day indices. */
export interface GanttRange {
  start: number;
  end: number;
}

/** Days of slack drawn before the earliest bar (and today) — room to drag a bar earlier. */
const RANGE_PAD_BEFORE = 14;
/** Days of slack drawn after the latest bar (and today) — room to extend into the future. */
const RANGE_PAD_AFTER = 60;

/**
 * The range covering every scheduled row plus today, padded on both sides so bars can
 * be dragged past the current extremes, and snapped outward to whole months so the
 * header's month row starts and ends on a month boundary.
 */
export function computeGanttRange(rows: readonly StreamRow[], today: number): GanttRange {
  let lo = today;
  let hi = today;
  for (const row of rows) {
    if (row.start === null || row.end === null) continue;
    lo = Math.min(lo, dayIndexOf(row.start));
    hi = Math.max(hi, dayIndexOf(row.end));
  }
  return {
    start: firstOfMonth(lo - RANGE_PAD_BEFORE),
    end: firstOfNextMonth(hi + RANGE_PAD_AFTER),
  };
}

/** One cell of a header row: where it starts in the range, how many days it spans, its text. */
export interface GanttSegment {
  /** Offset from the range start, in days. */
  offset: number;
  /** Length in days (clipped to the range). */
  days: number;
  label: string;
}

const RU_MONTHS = [
  "Январь",
  "Февраль",
  "Март",
  "Апрель",
  "Май",
  "Июнь",
  "Июль",
  "Август",
  "Сентябрь",
  "Октябрь",
  "Ноябрь",
  "Декабрь",
];

/** The months the range touches, each clipped to the range, labelled «Сентябрь 2026». */
export function monthSegments(range: GanttRange): GanttSegment[] {
  const segments: GanttSegment[] = [];
  let cursor = range.start;
  while (cursor < range.end) {
    const next = Math.min(firstOfNextMonth(cursor), range.end);
    const date = new Date(cursor * 86_400_000);
    segments.push({
      offset: cursor - range.start,
      days: next - cursor,
      label: `${RU_MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`,
    });
    cursor = next;
  }
  return segments;
}

/**
 * The ISO weeks (Monday-based) the range touches, clipped, each labelled with the day of
 * month of its first *drawn* day — the Monday, except for a first week cut by the range
 * start (the range starts on the 1st, whose Monday may lie in the previous month).
 */
export function weekSegments(range: GanttRange): GanttSegment[] {
  const segments: GanttSegment[] = [];
  let cursor = range.start;
  while (cursor < range.end) {
    const next = Math.min(mondayOnOrBefore(cursor) + 7, range.end);
    segments.push({ offset: cursor - range.start, days: next - cursor, label: dayOfMonth(cursor) });
    cursor = next;
  }
  return segments;
}

/** Every day of the range as a one-day segment labelled with its day of month. */
export function daySegments(range: GanttRange): GanttSegment[] {
  const segments: GanttSegment[] = [];
  for (let day = range.start; day < range.end; day++) {
    segments.push({ offset: day - range.start, days: 1, label: dayOfMonth(day) });
  }
  return segments;
}

/** A row's bar in day indices (inclusive), or `null` when the row is not scheduled. */
export function barOfRow(row: StreamRow): { start: number; end: number } | null {
  if (row.start === null || row.end === null) return null;
  const start = dayIndexOf(row.start);
  const end = dayIndexOf(row.end);
  // A hand-edited note may put `end` before `start`; draw it as a one-day bar at `start`
  // rather than a negative width (the first drag normalizes the frontmatter).
  return { start, end: Math.max(start, end) };
}

/**
 * Display order of the Gantt: scheduled rows first, chronologically (start, then end,
 * then title), so the bars form the usual staircase; unscheduled rows trail in the
 * table's fixed priority order, where they wait to be dragged onto the timeline.
 */
export function sortGanttRows(rows: readonly StreamRow[]): StreamRow[] {
  const scheduled: { row: StreamRow; bar: { start: number; end: number } }[] = [];
  const unscheduled: StreamRow[] = [];
  for (const row of rows) {
    const bar = barOfRow(row);
    if (bar) scheduled.push({ row, bar });
    else unscheduled.push(row);
  }
  scheduled.sort((a, b) => {
    if (a.bar.start !== b.bar.start) return a.bar.start - b.bar.start;
    if (a.bar.end !== b.bar.end) return a.bar.end - b.bar.end;
    return a.row.title.localeCompare(b.row.title);
  });
  return [...scheduled.map((entry) => entry.row), ...sortStreamRows(unscheduled)];
}

/** How a pointer drag changes a bar: shifting it whole, or moving one of its edges. */
export type GanttDragMode = "move" | "resize-start" | "resize-end";

/**
 * Applies a drag of `deltaDays` to a bar. A move keeps the length; a resize moves one
 * edge and never lets the bar shrink below one day (the dragged edge stops at the
 * other one instead of crossing it).
 */
export function applyBarDrag(
  bar: { start: number; end: number },
  mode: GanttDragMode,
  deltaDays: number,
): { start: number; end: number } {
  switch (mode) {
    case "move":
      return { start: bar.start + deltaDays, end: bar.end + deltaDays };
    case "resize-start":
      return { start: Math.min(bar.start + deltaDays, bar.end), end: bar.end };
    case "resize-end":
      return { start: bar.start, end: Math.max(bar.end + deltaDays, bar.start) };
  }
}
