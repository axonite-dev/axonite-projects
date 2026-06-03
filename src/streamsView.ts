import { KindDef, LogEntry, Stream } from "@/model";
import {
  resolveKindColor,
  STREAM_PRIORITIES,
  STREAM_STATUSES,
  StreamPriority,
  StreamStatus,
} from "@/settings";

/**
 * View-agnostic data layer for the streams widget (Task 9). A {@link StreamRow}
 * is a flat projection of a model {@link Stream} — the shape every representation
 * (table now, gantt later) consumes. Sorting and filtering are pure functions
 * here so the rendering layer stays dumb and the gantt can reuse them.
 */

/** A single stream as shown in the streams widget, flattened from the model. */
export interface StreamRow {
  status: StreamStatus;
  priority: StreamPriority;
  title: string;
  /** `created` frontmatter (`YYYY-MM-DDTHH:mm:ss`). */
  created: string;
  /** `updated` frontmatter (`YYYY-MM-DDTHH:mm:ss`). */
  updated: string;
  /** Parent project name. */
  project: string;
  /** Vault path of the stream note (for opening it on click). */
  path: string;
  /**
   * Resolved kind stripe color (CSS) for the table's left stripe — grey when the
   * stream has no kind or one the parent project does not declare.
   */
  kindColor: string;
  /**
   * Kind label for the tooltip, or `null` when the stream has no kind. A kind key
   * the project does not declare keeps the raw key here (so a typo is visible).
   */
  kindLabel: string | null;
}

/** Columns the table can be sorted by. */
export type StreamSortField = "status" | "title" | "created" | "updated";

export type SortDirection = "asc" | "desc";

/**
 * Available representations of the streams data: the sortable **table** and the
 * **logs** list (stream headings with each stream's change-log entries beneath).
 * Kept as the single switch point so adding a view is a local change (see
 * `docs/tasks.md`, Task 9).
 */
export type StreamsViewKind = "table" | "logs";

/**
 * The popup filter (Task 10): status set, title substring, inclusive
 * `created`/`updated` date ranges, and a **log period** range. Every field is
 * "empty" by default, meaning it constrains nothing; an empty `statuses` set
 * passes all statuses. Date bounds are `YYYY-MM-DD` strings (or empty), compared
 * against the date prefix of the stored `YYYY-MM-DDTHH:mm:ss` values.
 *
 * The log period is special: it does not constrain a stream's frontmatter but
 * the **change-log entries themselves** (by each entry's timestamp). It is the
 * authoritative axis for "logs made in this window" — `updated` is only a
 * stream-level proxy. See {@link filterLogEntriesByPeriod}.
 */
export interface StreamsFilter {
  /** Statuses to include; empty = no status constraint (all pass). */
  statuses: StreamStatus[];
  /** Priorities to include; empty = no priority constraint (all pass). */
  priorities: StreamPriority[];
  /** Inclusive lower/upper bounds on `created` (`YYYY-MM-DD` or empty). */
  createdFrom: string;
  createdTo: string;
  /** Inclusive lower/upper bounds on `updated` (`YYYY-MM-DD` or empty). */
  updatedFrom: string;
  updatedTo: string;
  /** Inclusive lower/upper bounds on a change-log entry's timestamp (`YYYY-MM-DD` or empty). */
  logFrom: string;
  logTo: string;
}

/** An all-empty filter — the "no filtering" baseline. */
export const EMPTY_STREAMS_FILTER: StreamsFilter = {
  statuses: [],
  priorities: [],
  createdFrom: "",
  createdTo: "",
  updatedFrom: "",
  updatedTo: "",
  logFrom: "",
  logTo: "",
};

/** A deep copy of a filter (clones the array fields so drafts stay isolated). */
export function cloneStreamsFilter(filter: StreamsFilter): StreamsFilter {
  return { ...filter, statuses: [...filter.statuses], priorities: [...filter.priorities] };
}

/** View-agnostic widget state: which view, how it is sorted and filtered. */
export interface StreamsViewState {
  view: StreamsViewKind;
  sortBy: StreamSortField;
  sortDir: SortDirection;
  /**
   * When true, rows are grouped by priority (critical → none) first and the chosen
   * `sortBy`/`sortDir` orders rows *within* each priority band; when false, `sortBy`
   * is the primary key and priority is only a tie-break. Toolbar toggle, on by default.
   */
  groupByPriority: boolean;
  /** Selected project, or `null` for all projects in scope. */
  projectFilter: string | null;
  /** Live toolbar search on the title (case-insensitive substring). */
  search: string;
  /** Popup filter, committed via "Применить". */
  filter: StreamsFilter;
}

/** A fresh default state: table, priority-grouped, newest first within a band, nothing filtered. */
export function createDefaultStreamsViewState(): StreamsViewState {
  return {
    view: "table",
    sortBy: "created",
    sortDir: "desc",
    groupByPriority: true,
    projectFilter: null,
    search: "",
    filter: cloneStreamsFilter(EMPTY_STREAMS_FILTER),
  };
}

/** A deep copy of a view state (clones the nested filter) — used when persisting/restoring. */
export function cloneStreamsViewState(state: StreamsViewState): StreamsViewState {
  return {
    view: state.view,
    sortBy: state.sortBy,
    sortDir: state.sortDir,
    groupByPriority: state.groupByPriority,
    projectFilter: state.projectFilter,
    search: state.search,
    filter: cloneStreamsFilter(state.filter),
  };
}

/** Every column the table can be sorted by — the runtime guard for {@link StreamSortField}. */
const STREAM_SORT_FIELDS: readonly StreamSortField[] = ["status", "title", "created", "updated"];

function isSortField(value: unknown): value is StreamSortField {
  return typeof value === "string" && (STREAM_SORT_FIELDS as readonly string[]).includes(value);
}

/**
 * Coerces an untrusted value (a `data.json` entry, possibly hand-edited or written
 * by an older version) into a valid {@link StreamsFilter}: unknown statuses/priorities
 * are dropped and non-string bounds fall back to empty, so a malformed blob degrades
 * to "no filtering" rather than throwing.
 */
function sanitizeStreamsFilter(raw: unknown): StreamsFilter {
  const filter = cloneStreamsFilter(EMPTY_STREAMS_FILTER);
  if (!raw || typeof raw !== "object") return filter;
  const r = raw as Record<string, unknown>;
  if (Array.isArray(r.statuses)) {
    filter.statuses = r.statuses.filter((s): s is StreamStatus =>
      (STREAM_STATUSES as readonly string[]).includes(s as string),
    );
  }
  if (Array.isArray(r.priorities)) {
    filter.priorities = r.priorities.filter((p): p is StreamPriority =>
      (STREAM_PRIORITIES as readonly string[]).includes(p as string),
    );
  }
  for (const key of [
    "createdFrom",
    "createdTo",
    "updatedFrom",
    "updatedTo",
    "logFrom",
    "logTo",
  ] as const) {
    if (typeof r[key] === "string") filter[key] = r[key] as string;
  }
  return filter;
}

/**
 * Coerces an untrusted value into a valid {@link StreamsViewState}, starting from
 * the defaults and only adopting recognized fields. Keeps persistence forgiving of
 * schema drift and manual edits to `data.json` (see {@link sanitizeStreamsFilter}).
 */
export function sanitizeStreamsViewState(raw: unknown): StreamsViewState {
  const state = createDefaultStreamsViewState();
  if (!raw || typeof raw !== "object") return state;
  const r = raw as Record<string, unknown>;
  if (r.view === "table" || r.view === "logs") state.view = r.view;
  if (isSortField(r.sortBy)) state.sortBy = r.sortBy;
  if (r.sortDir === "asc" || r.sortDir === "desc") state.sortDir = r.sortDir;
  if (typeof r.groupByPriority === "boolean") state.groupByPriority = r.groupByPriority;
  if (typeof r.projectFilter === "string") state.projectFilter = r.projectFilter;
  else if (r.projectFilter === null) state.projectFilter = null;
  if (typeof r.search === "string") state.search = r.search;
  state.filter = sanitizeStreamsFilter(r.filter);
  return state;
}

/**
 * Flattens a model {@link Stream} into a {@link StreamRow}, resolving its `kind`
 * key against `kinds` (the parent project's declared kinds) into a stripe color
 * and label. A stream with no kind, or one the project does not declare, gets a
 * grey stripe; an undeclared key is still surfaced as the tooltip label.
 */
export function streamToRow(stream: Stream, kinds: KindDef[] = []): StreamRow {
  const def = stream.kind ? kinds.find((k) => k.key === stream.kind) : undefined;
  return {
    status: stream.status,
    priority: stream.priority,
    title: stream.title,
    created: stream.created,
    updated: stream.updated,
    project: stream.project,
    path: stream.path,
    kindColor: resolveKindColor(def?.color),
    kindLabel: def ? def.label || null : (stream.kind ?? null),
  };
}

/** Workflow rank of a status (its index in {@link STREAM_STATUSES}) for sorting. */
function statusRank(status: StreamStatus): number {
  return STREAM_STATUSES.indexOf(status);
}

/**
 * Importance rank of a priority (its index in {@link STREAM_PRIORITIES}, which is
 * ordered highest-first) — smaller = more important. Used as the secondary sort
 * key, always critical → none regardless of the primary direction.
 */
function priorityRank(priority: StreamPriority): number {
  return STREAM_PRIORITIES.indexOf(priority);
}

/** Compares two rows by `field`, ascending — callers apply the direction. */
function compareByField(a: StreamRow, b: StreamRow, field: StreamSortField): number {
  switch (field) {
    case "status":
      return statusRank(a.status) - statusRank(b.status);
    case "title":
      return a.title.localeCompare(b.title);
    case "created":
      return a.created.localeCompare(b.created);
    case "updated":
      return a.updated.localeCompare(b.updated);
  }
}

/**
 * Returns a new array of `rows` sorted for display. The priority tier (critical →
 * none, never flipped by `dir`) is either the primary key or a tie-break depending
 * on `groupByPriority`:
 *
 * - `true` (default): priority first, then `field`/`dir` *within* each band — so the
 *   most important streams stay on top and the chosen column orders them inside.
 * - `false`: `field`/`dir` first, with priority as the tie-break — the classic
 *   "sort by this column" behavior.
 *
 * Creation date descending (newest first) is always the final stable fallback.
 */
export function sortStreamRows(
  rows: StreamRow[],
  field: StreamSortField,
  dir: SortDirection,
  groupByPriority: boolean,
): StreamRow[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (groupByPriority) {
      const byPriority = priorityRank(a.priority) - priorityRank(b.priority);
      if (byPriority !== 0) return byPriority;
    }
    const primary = compareByField(a, b, field) * sign;
    if (primary !== 0) return primary;
    if (!groupByPriority) {
      const byPriority = priorityRank(a.priority) - priorityRank(b.priority);
      if (byPriority !== 0) return byPriority;
    }
    return b.created.localeCompare(a.created);
  });
}

/** The sort direction a column defaults to when first selected. */
export function defaultSortDirection(field: StreamSortField): SortDirection {
  // Dates read most naturally newest-first; status/title alphabetically.
  return field === "created" || field === "updated" ? "desc" : "asc";
}

/** Distinct project names present in `rows`, alphabetically. */
export function distinctProjects(rows: StreamRow[]): string[] {
  return [...new Set(rows.map((row) => row.project))].sort((a, b) => a.localeCompare(b));
}

/** Rows of `project`, or all rows when `project` is `null`. */
export function filterByProject(rows: StreamRow[], project: string | null): StreamRow[] {
  return project === null ? rows : rows.filter((row) => row.project === project);
}

/**
 * Case-insensitive substring match of `query` in `title`. An empty/blank query
 * matches everything. Shared by the toolbar search and the popup's title field
 * so both behave identically.
 */
export function matchesTitleSearch(title: string, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return needle.length === 0 || title.toLowerCase().includes(needle);
}

/** Rows whose title contains `query` (case-insensitive substring). */
export function filterBySearch(rows: StreamRow[], query: string): StreamRow[] {
  return rows.filter((row) => matchesTitleSearch(row.title, query));
}

/** Whether `value`'s date prefix falls within the inclusive `[from, to]` bounds (empty bound = open). */
function withinDateRange(value: string, from: string, to: string): boolean {
  const date = value.slice(0, 10);
  if (from.length > 0 && date < from) return false;
  if (to.length > 0 && date > to) return false;
  return true;
}

/** Whether `filter` constrains anything — drives the toolbar activity badge. */
export function isStreamsFilterActive(filter: StreamsFilter): boolean {
  return (
    filter.statuses.length > 0 ||
    filter.priorities.length > 0 ||
    filter.createdFrom.length > 0 ||
    filter.createdTo.length > 0 ||
    filter.updatedFrom.length > 0 ||
    filter.updatedTo.length > 0 ||
    isLogPeriodActive(filter)
  );
}

/**
 * Whether the log-period range is set. When true, every view needs the streams'
 * change-log entries (read from disk) to apply the filter — a stream qualifies
 * only if it has at least one entry inside the window. The block uses this to
 * decide whether the table can render straight from the metadata cache.
 */
export function isLogPeriodActive(filter: StreamsFilter): boolean {
  return filter.logFrom.length > 0 || filter.logTo.length > 0;
}

/**
 * Keeps the change-log `entries` whose timestamp falls within the inclusive
 * `[from, to]` log period (empty bound = open, both empty = no filtering). The
 * entry's `YYYY-MM-DD HH:mm` timestamp is compared on its date prefix, matching
 * the frontmatter date ranges.
 */
export function filterLogEntriesByPeriod(
  entries: LogEntry[],
  from: string,
  to: string,
): LogEntry[] {
  if (from.length === 0 && to.length === 0) return entries;
  return entries.filter((entry) => withinDateRange(entry.timestamp, from, to));
}

/** Rows passing `filter`: status set, priority set, and created/updated ranges (all ANDed). */
export function applyStreamsFilter(rows: StreamRow[], filter: StreamsFilter): StreamRow[] {
  const statuses = new Set(filter.statuses);
  const priorities = new Set(filter.priorities);
  return rows.filter((row) => {
    if (statuses.size > 0 && !statuses.has(row.status)) return false;
    if (priorities.size > 0 && !priorities.has(row.priority)) return false;
    if (!withinDateRange(row.created, filter.createdFrom, filter.createdTo)) return false;
    if (!withinDateRange(row.updated, filter.updatedFrom, filter.updatedTo)) return false;
    return true;
  });
}
