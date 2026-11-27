import { pad2 } from "@/datetime";
import { noteBasename } from "@/model";
import { STREAM_PRIORITIES, StreamPriority } from "@/settings";
import { applyStreamsFilter, sortStreamRows, StreamRow, StreamsFilter } from "@/streamsView";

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

/** How far into its local calendar day `now` is, from 0 (midnight) to just under 1. */
export function dayFraction(now: Date = new Date()): number {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  // Measured against the day's own length, so a DST day still ends at 1.
  return (now.getTime() - midnight.getTime()) / (next.getTime() - midnight.getTime());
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

const WEEKDAY_SHORT = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"];

/** Short Russian weekday of a day index («пн» … «вс») — the day scale's header hint. */
export function weekdayShort(index: number): string {
  return WEEKDAY_SHORT[weekdayOf(index)];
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

/**
 * The folded sections of a grouped chart: the keys of the sections that are closed
 * (for the priority grouping — the priority ids) together with the grouping they were
 * folded under. The grouping is part of the state because another one cuts the rows
 * into different sections, and keys from the old one mean nothing there — see
 * {@link rebaseCollapsedSections}.
 */
export interface GanttCollapsedSections {
  groupBy: GanttGrouping;
  keys: string[];
}

/** Every section open — what a Gantt page starts with. */
export const EMPTY_COLLAPSED_SECTIONS: GanttCollapsedSections = {
  groupBy: DEFAULT_GANTT_GROUPING,
  keys: [],
};

/** Deep copy — the view mutates its own state in place, the store keeps its own. */
export function cloneCollapsedSections(collapsed: GanttCollapsedSections): GanttCollapsedSections {
  return { groupBy: collapsed.groupBy, keys: [...collapsed.keys] };
}

/** Resolves an untrusted value (a persisted state) to a fold set, dropping junk keys. */
export function sanitizeCollapsedSections(raw: unknown): GanttCollapsedSections {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const keys = Array.isArray(r.keys)
    ? r.keys.filter((key): key is string => typeof key === "string")
    : [];
  return { groupBy: sanitizeGanttGrouping(r.groupBy), keys: [...new Set(keys)] };
}

/**
 * The fold set as it applies under `groupBy`: kept while the chart is grouped the way
 * the sections were folded, and dropped when it is grouped some other way — a
 * different grouping cuts different sections, so all of them start open. Grouping
 * turned off (`none`) has no sections at all and leaves the set alone, so switching it
 * back on brings the folds back. Returns the argument itself when nothing changes.
 */
export function rebaseCollapsedSections(
  collapsed: GanttCollapsedSections,
  groupBy: GanttGrouping,
): GanttCollapsedSections {
  if (groupBy === "none" || groupBy === collapsed.groupBy) return collapsed;
  return { groupBy, keys: [] };
}

/**
 * Rewrites the paths in `paths` that a rename moved (`from` → `to`), keeping order and
 * dropping duplicates a merge may produce; anything not moved passes through. Returns
 * the argument itself when nothing changes, so a caller can skip the save.
 */
export function remapRenamedPaths(
  paths: readonly string[],
  moves: ReadonlyArray<{ from: string; to: string }>,
): readonly string[] {
  const byFrom = new Map(moves.map((move) => [move.from, move.to]));
  let changed = false;
  const out: string[] = [];
  for (const path of paths) {
    const next = byFrom.get(path) ?? path;
    if (next !== path) changed = true;
    if (!out.includes(next)) out.push(next);
  }
  return changed || out.length !== paths.length ? out : paths;
}

/** Folds the section `key`, or unfolds it when it is folded, under the current grouping. */
export function toggleCollapsedSection(
  collapsed: GanttCollapsedSections,
  groupBy: GanttGrouping,
  key: string,
): GanttCollapsedSections {
  const base = rebaseCollapsedSections(collapsed, groupBy);
  const keys = base.keys.includes(key)
    ? base.keys.filter((other) => other !== key)
    : [...base.keys, key];
  return { groupBy, keys };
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
 * Turns the rows' resolved `depends_on` paths into dependencies between the rows of
 * one project. An entry naming a stream outside `rows` (filtered away by the caller,
 * gone since the rows were read) or the stream itself is dropped, so the chart never
 * draws a dangling arrow.
 */
export function collectDependencies(rows: readonly StreamRow[]): GanttDependency[] {
  const known = new Set(rows.map((row) => row.path));
  const deps: GanttDependency[] = [];
  for (const row of rows) {
    for (const from of row.dependsOn) {
      if (from === row.path || !known.has(from)) continue;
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

/** Paths of every stream that depends on `path`, directly or through others. */
export function transitiveSuccessors(path: string, deps: readonly GanttDependency[]): Set<string> {
  return walkDependencies(path, deps, "from", "to");
}

/** Paths of every stream `path` depends on, directly or through others. */
export function transitivePredecessors(
  path: string,
  deps: readonly GanttDependency[],
): Set<string> {
  return walkDependencies(path, deps, "to", "from");
}

/** Breadth-first walk over `deps` from `path`, following each edge from `here` to `there`. */
function walkDependencies(
  path: string,
  deps: readonly GanttDependency[],
  here: keyof GanttDependency,
  there: keyof GanttDependency,
): Set<string> {
  const seen = new Set<string>();
  const queue = [path];
  while (queue.length > 0) {
    const node = queue.shift() as string;
    for (const dep of deps) {
      if (dep[here] !== node || seen.has(dep[there])) continue;
      seen.add(dep[there]);
      queue.push(dep[there]);
    }
  }
  return seen;
}

/**
 * Whether the nesting lets `to` depend on `from` at all. A stream and its own parent
 * or child run together by construction — a finish-to-start link between them could
 * never hold. And a substream's work stays inside its phase: from a child, a link may
 * only go to a sibling (a child of the same parent), never out to a top-level stream
 * or into another group.
 */
export function dependencyAllowed(
  from: string,
  to: string,
  tree: Pick<GanttTree, "parentOf">,
): boolean {
  if (from === to) return false;
  const fromParent = tree.parentOf.get(from);
  const toParent = tree.parentOf.get(to);
  if (fromParent === to || toParent === from) return false;
  if (fromParent !== undefined) return toParent === fromParent;
  return true;
}

/**
 * The streams a new dependency may be drawn **to** from `from` (the predecessor a
 * link is dragged out of): everything but `from` itself, its own parent and children
 * (they run together by construction, a finish-to-start link between them could never
 * hold), the streams `from` already depends on — directly or through others — since
 * linking to one would close a cycle, and the streams already depending on it.
 * Visibility and dates are the view's business: it draws a port only where a bar is.
 */
export function dependencyTargets(
  from: string,
  rows: readonly StreamRow[],
  deps: readonly GanttDependency[],
  tree: GanttTree,
): Set<string> {
  const excluded = transitivePredecessors(from, deps);
  for (const to of successorsOf(from, deps)) excluded.add(to);
  const targets = new Set<string>();
  for (const row of rows) {
    if (!excluded.has(row.path) && dependencyAllowed(from, row.path, tree)) targets.add(row.path);
  }
  return targets;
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
  return pushSuccessorsOfMany(new Set([changed]), bars, deps);
}

/**
 * {@link pushSuccessors} started from several bars at once — what a subtree move needs,
 * since it changes a parent and its children in one gesture. A dependency **between**
 * two seeds pushes nothing: both ends moved together, so the link still holds.
 */
export function pushSuccessorsOfMany(
  seeds: ReadonlySet<string>,
  bars: ReadonlyMap<string, Bar>,
  deps: readonly GanttDependency[],
): Map<string, Bar> {
  // Reachable successors of the seeds (scheduled ones only — an unscheduled node has
  // no bar to push, so nothing propagates through it).
  const reachable = new Set<string>();
  const queue = [...seeds];
  while (queue.length > 0) {
    const node = queue.shift() as string;
    for (const next of successorsOf(node, deps)) {
      if (reachable.has(next) || seeds.has(next) || !bars.has(next)) continue;
      reachable.add(next);
      queue.push(next);
    }
  }
  // Kahn's algorithm over the reachable subgraph; nodes never reaching indegree 0
  // are on a cycle and are excluded.
  const indegree = new Map<string, number>();
  for (const node of reachable) indegree.set(node, 0);
  for (const dep of deps) {
    if (reachable.has(dep.to) && (reachable.has(dep.from) || seeds.has(dep.from))) {
      indegree.set(dep.to, (indegree.get(dep.to) ?? 0) + 1);
    }
  }
  const order: string[] = [];
  const ready = [...reachable].filter((node) => indegree.get(node) === 0);
  // The seeds start the wave: their edges are counted above, so release them first.
  const release = (node: string): void => {
    for (const next of successorsOf(node, deps)) {
      if (!indegree.has(next)) continue;
      const left = (indegree.get(next) as number) - 1;
      indegree.set(next, left);
      if (left === 0) ready.push(next);
    }
  };
  for (const seed of seeds) release(seed);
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
  for (const seed of seeds) {
    const seedBar = bars.get(seed);
    if (seedBar) touched.set(seed, seedBar);
  }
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

// --- Hierarchy ---------------------------------------------------------------------

/**
 * One level of nesting between the streams of a project: which stream sits under
 * which. Built from the rows' resolved `parent` paths the way {@link collectDependencies}
 * builds the dependency edges — a link naming a stream outside `rows` or the stream
 * itself is dropped, so the chart never draws a dangling branch.
 *
 * The hierarchy is kept **exactly one level deep** by a single rule: *a stream that is
 * somebody's parent stays a root, whatever its own `parent` says*. The frontmatter is
 * hand-editable, so the rule has to hold for anything the notes contain — and it does,
 * in one pass and without walking the graph: two streams naming each other promote both
 * sides to roots, a chain of three promotes its middle, and a cycle of any length
 * promotes all of it. A parent therefore never appears as a child, which is also what
 * makes cycles impossible by construction rather than by a guard.
 */
export interface GanttTree {
  /** Path of a child → path of its parent. A parent never appears as a key here. */
  parentOf: Map<string, string>;
  /** Path of a parent → paths of its children, in {@link sortGanttRows} order. */
  childrenOf: Map<string, string[]>;
  /** Paths of the top-level streams, in {@link sortGanttRows} order. */
  roots: string[];
}

/** Turns the rows' resolved `parent` paths into the project's nesting (see {@link GanttTree}). */
export function buildGanttTree(rows: readonly StreamRow[]): GanttTree {
  const known = new Set(rows.map((row) => row.path));

  const declared = new Map<string, string>();
  for (const row of rows) {
    if (row.parent === null || row.parent === row.path || !known.has(row.parent)) continue;
    declared.set(row.path, row.parent);
  }
  // The one-level rule: anything pointed at is a parent, and a parent's own link goes
  // unused. What survives can neither nest deeper nor close a cycle.
  const parents = new Set(declared.values());
  const parentOf = new Map<string, string>();
  for (const [child, parent] of declared) {
    if (!parents.has(child)) parentOf.set(child, parent);
  }

  const childrenOf = new Map<string, string[]>();
  const roots: string[] = [];
  // Walking the rows in display order gives both lists that order for free.
  for (const row of sortGanttRows(rows)) {
    const parent = parentOf.get(row.path);
    if (parent === undefined) {
      roots.push(row.path);
      continue;
    }
    const siblings = childrenOf.get(parent);
    if (siblings) siblings.push(row.path);
    else childrenOf.set(parent, [row.path]);
  }
  return { parentOf, childrenOf, roots };
}

/**
 * The streams filter as the chart applies it: the **status** criterion constrains the
 * top-level streams only — a substream whose parent is drawn is shown whatever its
 * status, so a parent's group stays whole (done substreams included). The other
 * criteria hold for every row. A substream whose parent the filter hides is judged as
 * the root it then becomes (see {@link visibleForest}), status included.
 */
export function applyGanttFilter(
  rows: readonly StreamRow[],
  tree: GanttTree,
  filter: StreamsFilter,
): StreamRow[] {
  const passing = new Set(applyStreamsFilter([...rows], filter).map((row) => row.path));
  const anyStatus = new Set(
    applyStreamsFilter([...rows], { ...filter, statuses: [] }).map((row) => row.path),
  );
  return rows.filter((row) => {
    const parent = tree.parentOf.get(row.path);
    if (parent !== undefined && passing.has(parent)) return anyStatus.has(row.path);
    return passing.has(row.path);
  });
}

/** One row of the chart: the stream, where it sits in the tree and how it is drawn. */
export interface GanttTreeRow {
  row: StreamRow;
  /** `0` for a top-level stream, `1` for a nested one. */
  depth: 0 | 1;
  /** Whether the row has children **among the rows being drawn** — it gets a chevron. */
  hasChildren: boolean;
  /** Whether those children are folded away right now. */
  collapsed: boolean;
  /** Last child of its parent — the rail draws an elbow instead of running on. */
  lastChild: boolean;
}

/** The rows being drawn, arranged as a forest (see {@link visibleForest}). */
interface VisibleForest {
  roots: StreamRow[];
  childrenOf: Map<string, StreamRow[]>;
}

/**
 * The tree cut down to the rows actually being drawn: a child whose parent the streams
 * filter hides is promoted to a root, so filtering can never orphan a row off the
 * chart. Both lists keep {@link sortGanttRows} order, so every sibling group is its own
 * staircase.
 */
function visibleForest(rows: readonly StreamRow[], tree: GanttTree): VisibleForest {
  const visible = new Set(rows.map((row) => row.path));
  const roots: StreamRow[] = [];
  const childrenOf = new Map<string, StreamRow[]>();
  for (const row of sortGanttRows(rows)) {
    const parent = tree.parentOf.get(row.path);
    if (parent === undefined || !visible.has(parent)) {
      roots.push(row);
      continue;
    }
    const siblings = childrenOf.get(parent);
    if (siblings) siblings.push(row);
    else childrenOf.set(parent, [row]);
  }
  return { roots, childrenOf };
}

/** Appends a root and — unless it is folded — its children to `out`. */
function emitSubtree(
  root: StreamRow,
  forest: VisibleForest,
  collapsed: ReadonlySet<string>,
  out: GanttTreeRow[],
): void {
  const children = forest.childrenOf.get(root.path) ?? [];
  // A fold key left from a stream that has since lost its children folds nothing, so
  // the row shows no chevron rather than a control that does nothing.
  const folded = children.length > 0 && collapsed.has(root.path);
  out.push({
    row: root,
    depth: 0,
    hasChildren: children.length > 0,
    collapsed: folded,
    lastChild: false,
  });
  if (folded) return;
  children.forEach((child, index) => {
    out.push({
      row: child,
      depth: 1,
      hasChildren: false,
      collapsed: false,
      lastChild: index === children.length - 1,
    });
  });
}

/**
 * Display order of a nested chart: the roots in {@link sortGanttRows} order, each
 * followed by its children, and the children of a folded parent left out. `collapsed`
 * holds the **vault paths** of the folded parents.
 */
export function flattenGanttTree(
  rows: readonly StreamRow[],
  tree: GanttTree,
  collapsed: ReadonlySet<string>,
): GanttTreeRow[] {
  const forest = visibleForest(rows, tree);
  const out: GanttTreeRow[] = [];
  for (const root of forest.roots) emitSubtree(root, forest, collapsed, out);
  return out;
}

/** One section of a grouped nested chart: the priority it stands for and its rows. */
export interface GanttPriorityTreeGroup {
  priority: StreamPriority;
  /** The section's rows in display order — the children of a folded parent left out. */
  nodes: GanttTreeRow[];
  /**
   * Every stream belonging to the section, folded-away children **included**. The view
   * keeps this to redraw a section that is unfolded later, when the folds may have
   * moved on (see `ProjectGanttView.toggleSection`).
   */
  rows: StreamRow[];
}

/**
 * {@link groupGanttRowsByPriority} for a nested chart: the sections are cut by the
 * priority of the **root**, and a subtree travels to its root's section whole. A
 * child's own priority still shows in its row's icon, but it does not move the child
 * away from its parent — the hierarchy is structure, and a grouping is a view of it.
 */
export function groupGanttTreeByPriority(
  rows: readonly StreamRow[],
  tree: GanttTree,
  collapsed: ReadonlySet<string>,
): GanttPriorityTreeGroup[] {
  const forest = visibleForest(rows, tree);
  const groups: GanttPriorityTreeGroup[] = [];
  for (const priority of STREAM_PRIORITIES) {
    const nodes: GanttTreeRow[] = [];
    const members: StreamRow[] = [];
    for (const root of forest.roots) {
      if (root.priority !== priority) continue;
      emitSubtree(root, forest, collapsed, nodes);
      members.push(root, ...(forest.childrenOf.get(root.path) ?? []));
    }
    if (nodes.length > 0) groups.push({ priority, nodes, rows: members });
  }
  return groups;
}

/**
 * Resolves an untrusted value (a persisted state) to the folded parents, dropping junk
 * entries. The keys are **vault paths** of the parents' notes — the identity every
 * other Gantt structure uses. A key naming no current stream is kept rather than
 * dropped, so a fold outlives a stream being filtered away (and a rename or a move
 * stays recoverable by undoing it). A key from before paths were the identity — a
 * bare note basename, no `/` — is rewritten by {@link migrateCollapsedParents} once
 * the rows are known.
 */
export function sanitizeCollapsedParents(raw: unknown): string[] {
  const keys = Array.isArray(raw)
    ? raw.filter((key): key is string => typeof key === "string")
    : [];
  return [...new Set(keys)];
}

/**
 * Orders the rows of the pinned sprints section (period tracks and teams alike, keyed
 * by their notes' vault paths) by the order the user dragged them into: the rows
 * `order` names come first in its order, the rest follow in their given order — so a
 * new track or team lands at the bottom, and one renamed or moved (a new path) drops
 * there too.
 */
export function orderSprintRows<T>(
  rows: readonly T[],
  pathOf: (row: T) => string,
  order: readonly string[],
): T[] {
  const rank = new Map(order.map((path, i) => [path, i]));
  const at = (row: T): number => rank.get(pathOf(row)) ?? order.length;
  // `sort` is stable, so the unranked rows keep their given order.
  return [...rows].sort((a, b) => at(a) - at(b));
}

/**
 * The stored order after a row of the sprints section is dropped: `paths` is the
 * section as drawn, `moved` lands before index `before` of it (`paths.length` — the
 * end). Keys of rows not drawn now are kept behind, the same policy
 * {@link sanitizeCollapsedParents} applies, so a track briefly gone keeps its place.
 */
export function moveSprintRow(
  stored: readonly string[],
  paths: readonly string[],
  moved: string,
  before: number,
): string[] {
  const next = paths.filter((path) => path !== moved);
  const anchor = paths[before];
  const at = anchor === undefined ? next.length : next.indexOf(anchor);
  next.splice(at < 0 ? next.length : at, 0, moved);
  return [...next, ...stored.filter((path) => !paths.includes(path))];
}

/**
 * Rewrites legacy fold keys — note basenames, from before the vault path became the
 * identity — to the paths of the rows carrying that basename. A path key (anything
 * with a `/`) passes through; a basename matching several rows folds all of them,
 * which is the most a basename could ever have meant; one matching nothing is kept
 * untouched, the same policy {@link sanitizeCollapsedParents} applies to unknown keys.
 */
export function migrateCollapsedParents(
  keys: readonly string[],
  rows: readonly StreamRow[],
): string[] {
  const out: string[] = [];
  const push = (key: string): void => {
    if (!out.includes(key)) out.push(key);
  };
  for (const key of keys) {
    if (key.includes("/")) {
      push(key);
      continue;
    }
    const matches = rows.filter((row) => noteBasename(row.path) === key);
    if (matches.length === 0) push(key);
    else for (const row of matches) push(row.path);
  }
  return out;
}

/** Folds a parent's children away, or brings them back when they are folded. */
export function toggleCollapsedParent(keys: readonly string[], key: string): string[] {
  return keys.includes(key) ? keys.filter((other) => other !== key) : [...keys, key];
}

/**
 * The span the children of a parent actually occupy: the union of their bars, or
 * `null` when none of them is scheduled. Drawn under the parent's own bar, and what
 * «Подогнать сроки под дочерние» writes to the parent's note.
 */
export function rollupBar(children: readonly Bar[]): Bar | null {
  let span: Bar | null = null;
  for (const bar of children) {
    span =
      span === null
        ? { start: bar.start, end: bar.end }
        : { start: Math.min(span.start, bar.start), end: Math.max(span.end, bar.end) };
  }
  return span;
}

/**
 * The parts of the children's span falling outside the parent's own window — at most
 * one before it and one after it, and none when the children fit or either side is
 * unscheduled.
 *
 * Nothing is clamped or grown on the strength of this. A parent's dates are a plan and
 * its children's are the work, so the two are allowed to disagree; the chart draws the
 * disagreement and offers to reconcile it, the way a manually scheduled summary task
 * does. It is the same rule the dependencies already follow — a violation is drawn, not
 * silently repaired (see {@link pushSuccessors}) — and it keeps nesting free of any
 * constraint that a drag would have to satisfy.
 */
export function rollupOverflow(own: Bar | null, rollup: Bar | null): Bar[] {
  if (own === null || rollup === null) return [];
  const parts: Bar[] = [];
  if (rollup.start < own.start) {
    parts.push({ start: rollup.start, end: Math.min(rollup.end, own.start - 1) });
  }
  if (rollup.end > own.end) {
    parts.push({ start: Math.max(rollup.start, own.end + 1), end: rollup.end });
  }
  return parts;
}

/** A subtree move: how far it actually went, and where its members landed. */
export interface SubtreeShift {
  /** The delta actually applied, after the dependencies clamped it. */
  shift: number;
  /** Every scheduled member at its new place — the ones that did not move included. */
  bars: Map<string, Bar>;
}

/**
 * Moves a parent and its children as one block by `delta` days, keeping every offset
 * inside it. Moving the block is how a whole phase is rescheduled, and it is the only
 * thing that writes a child's dates without the child being dragged — which is why it
 * is an explicit gesture (the parent's bar body) rather than a consequence of anything.
 *
 * Dependencies still hold the block back: it may not travel so far left that a member
 * would start before a predecessor **outside** the block ends. Links inside the block
 * constrain nothing, because both their ends move together; and a member that already
 * violates a dependency is not dragged into line here either — violations are drawn,
 * not repaired (see {@link pushSuccessors}).
 */
export function shiftSubtree(
  members: readonly string[],
  delta: number,
  bars: ReadonlyMap<string, Bar>,
  deps: readonly GanttDependency[],
): SubtreeShift {
  const inside = new Set(members);
  const outside = new Map<string, Bar>();
  for (const [path, bar] of bars) {
    if (!inside.has(path)) outside.set(path, bar);
  }

  let shift = delta;
  for (const path of members) {
    const bar = bars.get(path);
    if (!bar) continue;
    const floor = earliestStartOf(path, outside, deps);
    if (floor === null) continue;
    const slack = bar.start - floor;
    if (slack < 0) continue;
    shift = Math.max(shift, -slack);
  }

  const moved = new Map<string, Bar>();
  for (const path of members) {
    const bar = bars.get(path);
    if (bar) moved.set(path, { start: bar.start + shift, end: bar.end + shift });
  }
  return { shift, bars: moved };
}
