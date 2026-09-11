import { pad2 } from "@/datetime";
import { noteBasename } from "@/model";
import { STREAM_PRIORITIES, StreamPriority } from "@/settings";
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

/**
 * How the Gantt's rows are grouped: `none` is one flat staircase; `priority` splits
 * the rows into sections by priority, highest first, each with its own heading.
 */
export const GANTT_GROUPINGS = ["none", "priority"] as const;

export type GanttGrouping = (typeof GANTT_GROUPINGS)[number];

/** A freshly opened Gantt page is not grouped. */
export const DEFAULT_GANTT_GROUPING: GanttGrouping = "none";

/** Resolves an untrusted value (a persisted state) to a grouping, defaulting when unknown. */
export function sanitizeGanttGrouping(raw: unknown): GanttGrouping {
  return typeof raw === "string" && (GANTT_GROUPINGS as readonly string[]).includes(raw)
    ? (raw as GanttGrouping)
    : DEFAULT_GANTT_GROUPING;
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

/** A bar in day indices, inclusive on both ends. */
export interface Bar {
  start: number;
  end: number;
}

/** A row's bar in day indices (inclusive), or `null` when the row is not scheduled. */
export function barOfRow(row: StreamRow): Bar | null {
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

/** One section of a grouped Gantt: the priority it stands for and its rows, in display order. */
export interface GanttPriorityGroup {
  priority: StreamPriority;
  rows: StreamRow[];
}

/**
 * Splits `rows` into sections by priority, highest first (the order of
 * {@link STREAM_PRIORITIES}), skipping empty ones; inside a section the rows keep the
 * usual Gantt order (see {@link sortGanttRows}), so each section is its own staircase.
 */
export function groupGanttRowsByPriority(rows: readonly StreamRow[]): GanttPriorityGroup[] {
  const groups: GanttPriorityGroup[] = [];
  for (const priority of STREAM_PRIORITIES) {
    const members = rows.filter((row) => row.priority === priority);
    if (members.length > 0) groups.push({ priority, rows: sortGanttRows(members) });
  }
  return groups;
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

// --- Dependencies ------------------------------------------------------------------

/**
 * A finish-to-start dependency between two rows: `to` may start only after `from`
 * ends (`to.start ≥ from.end + 1`). Both are stream note paths.
 */
export interface GanttDependency {
  /** The predecessor (the stream that must finish first). */
  from: string;
  /** The dependent stream (the one that waits). */
  to: string;
}

/**
 * Resolves the rows' `depends_on` basenames to dependencies between the rows of one
 * project. An entry naming a stream outside `rows` (a typo, a deleted stream) or the
 * stream itself is dropped, so the chart never draws a dangling arrow.
 */
export function collectDependencies(rows: readonly StreamRow[]): GanttDependency[] {
  const byName = new Map<string, string>();
  for (const row of rows) byName.set(noteBasename(row.path), row.path);
  const deps: GanttDependency[] = [];
  for (const row of rows) {
    for (const name of row.dependsOn) {
      const from = byName.get(name);
      if (from === undefined || from === row.path) continue;
      deps.push({ from, to: row.path });
    }
  }
  return deps;
}

/** Paths of the predecessors of `path` (the streams it depends on). */
export function predecessorsOf(path: string, deps: readonly GanttDependency[]): string[] {
  return deps.filter((dep) => dep.to === path).map((dep) => dep.from);
}

/** Paths of the successors of `path` (the streams depending on it). */
export function successorsOf(path: string, deps: readonly GanttDependency[]): string[] {
  return deps.filter((dep) => dep.from === path).map((dep) => dep.to);
}

/** Whether a dependency holds for the given bars: the dependent starts after the predecessor ends. */
export function isDependencySatisfied(from: Bar, to: Bar): boolean {
  return to.start > from.end;
}

/**
 * The earliest day `path` may start on given its **scheduled** predecessors — the
 * day after the latest of their ends — or `null` when none of them has dates (an
 * unscheduled predecessor constrains nothing).
 */
export function earliestStartOf(
  path: string,
  bars: ReadonlyMap<string, Bar>,
  deps: readonly GanttDependency[],
): number | null {
  let floor: number | null = null;
  for (const pred of predecessorsOf(path, deps)) {
    const bar = bars.get(pred);
    if (!bar) continue;
    floor = floor === null ? bar.end + 1 : Math.max(floor, bar.end + 1);
  }
  return floor;
}

/**
 * Keeps a dragged bar from starting before `floor` (see {@link earliestStartOf}): a
 * move is shifted whole so the bar lands right after its predecessor; a start-edge
 * resize stops at the floor. The end edge is never constrained by predecessors, and
 * a bar whose end already sits before the floor (a violation inherited from the
 * notes) is pulled to the floor as a one-day bar rather than left inconsistent.
 */
export function constrainBarStart(bar: Bar, mode: GanttDragMode, floor: number | null): Bar {
  if (floor === null || bar.start >= floor) return bar;
  if (mode === "move") return { start: floor, end: floor + (bar.end - bar.start) };
  return { start: floor, end: Math.max(bar.end, floor) };
}

/**
 * Pushes the scheduled successors of `changed` forward so every dependency holds
 * again, keeping each pushed bar's length, and cascades down the chain. Only
 * forward: a predecessor moved *earlier* leaves its successors where they are (the
 * slack is theirs to keep). Returns the bars that actually moved, `changed` itself
 * excluded; an unscheduled successor is skipped (and stops the cascade there).
 *
 * The reachable part of the graph is walked in topological order so a bar with two
 * predecessors is placed once, after both; successors caught in a cycle (which the
 * frontmatter cannot rule out) are left untouched rather than pushed forever. Only
 * the bars this edit moved push their successors — a violation that already existed
 * between two untouched bars stays (and is drawn as one) instead of being repaired
 * by an unrelated drag.
 */
export function pushSuccessors(
  changed: string,
  bars: ReadonlyMap<string, Bar>,
  deps: readonly GanttDependency[],
): Map<string, Bar> {
  // Reachable successors of `changed` (scheduled ones only — an unscheduled node has
  // no bar to push, so nothing propagates through it).
  const reachable = new Set<string>();
  const queue = [changed];
  while (queue.length > 0) {
    const node = queue.shift() as string;
    for (const next of successorsOf(node, deps)) {
      if (reachable.has(next) || next === changed || !bars.has(next)) continue;
      reachable.add(next);
      queue.push(next);
    }
  }
  // Kahn's algorithm over the reachable subgraph; nodes never reaching indegree 0
  // are on a cycle and are excluded.
  const indegree = new Map<string, number>();
  for (const node of reachable) indegree.set(node, 0);
  for (const dep of deps) {
    if (reachable.has(dep.to) && (reachable.has(dep.from) || dep.from === changed)) {
      indegree.set(dep.to, (indegree.get(dep.to) ?? 0) + 1);
    }
  }
  const order: string[] = [];
  const ready = [...reachable].filter((node) => indegree.get(node) === 0);
  // `changed` starts the wave: its edges are counted above, so release them first.
  const release = (node: string): void => {
    for (const next of successorsOf(node, deps)) {
      if (!indegree.has(next)) continue;
      const left = (indegree.get(next) as number) - 1;
      indegree.set(next, left);
      if (left === 0) ready.push(next);
    }
  };
  release(changed);
  while (ready.length > 0) {
    const node = ready.shift() as string;
    if (order.includes(node)) continue;
    order.push(node);
    release(node);
  }

  // Only the bars this edit touched push: a pre-existing violation elsewhere in the
  // chain (inherited from hand-edited notes) is left as it is — and drawn as such —
  // rather than silently repaired by an unrelated drag.
  const touched = new Map<string, Bar>();
  const changedBar = bars.get(changed);
  if (changedBar) touched.set(changed, changedBar);
  const moved = new Map<string, Bar>();
  for (const node of order) {
    const bar = bars.get(node);
    if (!bar) continue;
    const floor = earliestStartOf(node, touched, deps);
    if (floor === null || bar.start >= floor) continue;
    const pushed = { start: floor, end: floor + (bar.end - bar.start) };
    touched.set(node, pushed);
    moved.set(node, pushed);
  }
  return moved;
}
