import { KindDef, LogEntry, noteBasename, Stream } from "@/model";
import type { Person } from "@/persons";
import {
  resolveKindColor,
  STREAM_PRIORITIES,
  STREAM_STALE_AFTER_DAYS,
  STREAM_STALE_STATUSES,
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
  /** Planned start day (`YYYY-MM-DD`), or `null` when the stream is not scheduled. */
  start: string | null;
  /** Planned end day (`YYYY-MM-DD`, inclusive), or `null` when not scheduled. */
  end: string | null;
  /**
   * Vault path of the stream this one is nested under (`parent`, resolved by the
   * repository to a stream of the same project), or `null` when it is top-level or
   * the link resolves to nothing usable. The Gantt builds the tree from it
   * (`buildGanttTree`).
   */
  parent: string | null;
  /**
   * Vault paths of the streams this one depends on (`depends_on`, resolved by the
   * repository to streams of the same project) — the Gantt draws the arrows from them
   * (`collectDependencies`).
   */
  dependsOn: string[];
  /**
   * Raw `depends_on` entries that resolved to nothing usable, preserved verbatim when
   * the Gantt rewrites the list.
   */
  danglingDependsOn: string[];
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
  /** The stream's type (`stream_type`, a key of the project's stream types), or `null`. */
  typeKey: string | null;
  /** The type's label, or `null` when the stream has none the project declares. */
  typeLabel: string | null;
  /** The type's Lucide icon (a stored id, see `resolveKindIcon`), or `null`. */
  typeIcon: string | null;
  /** Vault path of the stream's owner (a person of the project), or `null`. */
  ownerPath: string | null;
  /**
   * The owner's name shown under the title: the person's title, or the link's
   * basename when `owner` names no person of the project; `null` when nobody owns it.
   */
  owner: string | null;
}

/**
 * The popup filter (Task 10): status set, priority set, and inclusive
 * `created`/`updated` date ranges. Every field is "empty" by default, meaning it
 * constrains nothing; an empty `statuses` set passes all statuses. Date bounds are
 * `YYYY-MM-DD` strings (or empty), compared against the date prefix of the stored
 * `YYYY-MM-DDTHH:mm:ss` values.
 *
 * Change-log entries are not an axis here: they are the report page's subject, and
 * it filters them by its own {@link LogPeriod}.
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
}

/** An all-empty filter — the "no filtering" baseline. */
export const EMPTY_STREAMS_FILTER: StreamsFilter = {
  statuses: [],
  priorities: [],
  createdFrom: "",
  createdTo: "",
  updatedFrom: "",
  updatedTo: "",
};

/** A deep copy of a filter (clones the array fields so drafts stay isolated). */
export function cloneStreamsFilter(filter: StreamsFilter): StreamsFilter {
  return { ...filter, statuses: [...filter.statuses], priorities: [...filter.priorities] };
}

/** Widget state: how the table is narrowed and filtered. */
export interface StreamsViewState {
  /** Live toolbar search on the title (case-insensitive substring). */
  search: string;
  /** Popup filter, committed via "Применить". */
  filter: StreamsFilter;
  /** Whether the fold-out search row below the tab header is unfolded. */
  searchOpen: boolean;
}

/** A fresh default state: nothing narrowed, nothing filtered. */
export function createDefaultStreamsViewState(): StreamsViewState {
  return {
    search: "",
    filter: cloneStreamsFilter(EMPTY_STREAMS_FILTER),
    searchOpen: false,
  };
}

/** A deep copy of a view state (clones the nested filter) — used when persisting/restoring. */
export function cloneStreamsViewState(state: StreamsViewState): StreamsViewState {
  return {
    search: state.search,
    filter: cloneStreamsFilter(state.filter),
    searchOpen: state.searchOpen,
  };
}

/**
 * Coerces an untrusted value (a `data.json` entry, possibly hand-edited or written
 * by an older version) into a valid {@link StreamsFilter}: unknown statuses/priorities
 * are dropped and non-string bounds fall back to empty, so a malformed blob degrades
 * to "no filtering" rather than throwing.
 */
export function sanitizeStreamsFilter(raw: unknown): StreamsFilter {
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
  for (const key of ["createdFrom", "createdTo", "updatedFrom", "updatedTo"] as const) {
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
  // Fields older versions stored — `sortBy`/`sortDir` of the removed date column, the
  // `view` switch of the removed logs view, `projectFilter` of the removed multi-project
  // code block — are ignored here and disappear on the next write.
  if (typeof r.search === "string") state.search = r.search;
  if (typeof r.searchOpen === "boolean") state.searchOpen = r.searchOpen;
  state.filter = sanitizeStreamsFilter(r.filter);
  return state;
}

/**
 * Flattens a model {@link Stream} into a {@link StreamRow}, resolving its `kind`
 * key against `kinds` (the parent project's declared kinds) into a stripe color
 * and label, and its owner against `persons` (the project's persons) into a name.
 * A stream with no kind, or one the project does not declare, gets a grey stripe;
 * an undeclared key is still surfaced as the tooltip label.
 */
export function streamToRow(
  stream: Stream,
  kinds: KindDef[] = [],
  persons: readonly Person[] = [],
  types: readonly KindDef[] = [],
): StreamRow {
  const def = stream.kind ? kinds.find((k) => k.key === stream.kind) : undefined;
  const type = stream.streamType
    ? types.find((candidate) => candidate.key === stream.streamType)
    : undefined;
  const owner = stream.ownerPath
    ? persons.find((person) => person.path === stream.ownerPath)
    : undefined;
  return {
    status: stream.status,
    priority: stream.priority,
    title: stream.title,
    created: stream.created,
    updated: stream.updated,
    project: stream.project,
    path: stream.path,
    start: stream.start ?? null,
    end: stream.end ?? null,
    parent: stream.parentPath,
    dependsOn: [...stream.dependsOnPaths],
    danglingDependsOn: [...stream.danglingDependsOn],
    kindColor: resolveKindColor(def?.color),
    kindLabel: def ? def.label || null : (stream.kind ?? null),
    typeKey: stream.streamType ?? null,
    typeLabel: type ? type.label || null : null,
    typeIcon: type?.icon ?? null,
    ownerPath: owner?.path ?? null,
    owner: owner?.title ?? (stream.owner ? noteBasename(stream.owner) : null),
  };
}

/** Workflow rank of a status (its index in {@link STREAM_STATUSES}) for sorting. */
function statusRank(status: StreamStatus): number {
  return STREAM_STATUSES.indexOf(status);
}

/**
 * Importance rank of a priority (its index in {@link STREAM_PRIORITIES}, which is
 * ordered highest-first) — smaller = more important. Always ordered critical → none.
 */
function priorityRank(priority: StreamPriority): number {
  return STREAM_PRIORITIES.indexOf(priority);
}

/**
 * Returns a new array of `rows` in display order. The order is fixed — the table
 * shows a single column, so there is nothing to sort by interactively:
 *
 * 1. the priority tier (critical → none), so the most important streams lead
 *    whatever their status;
 * 2. then the workflow status (so «На паузе» trails «Новый» within a tier);
 * 3. then the title.
 */
export function sortStreamRows(rows: StreamRow[]): StreamRow[] {
  return [...rows].sort((a, b) => {
    const byPriority = priorityRank(a.priority) - priorityRank(b.priority);
    if (byPriority !== 0) return byPriority;
    const byStatus = statusRank(a.status) - statusRank(b.status);
    if (byStatus !== 0) return byStatus;
    return a.title.localeCompare(b.title);
  });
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

/** Why a stream counts as stale: how long it has been idle and the limit it exceeded. */
export interface StreamStaleness {
  /** Whole calendar days since the stream's `updated` date. */
  idleDays: number;
  /** The priority's allowance in days ({@link STREAM_STALE_AFTER_DAYS}). */
  thresholdDays: number;
}

/**
 * Whether `row` has gone without a change for longer than its priority allows
 * (see {@link STREAM_STALE_AFTER_DAYS}); `null` when it is fine, when its status
 * is not one that is expected to move, when its priority has no threshold, or
 * when `updated` is unparsable. Counts whole calendar days between the `updated`
 * date and `now` (local time), so a stream touched late yesterday is one day old.
 */
export function streamStaleness(row: StreamRow, now: Date = new Date()): StreamStaleness | null {
  if (!STREAM_STALE_STATUSES.includes(row.status)) return null;
  const thresholdDays = STREAM_STALE_AFTER_DAYS[row.priority];
  if (thresholdDays === null) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(row.updated);
  if (!m) return null;
  const updatedDay = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const idleDays = Math.floor((today - updatedDay) / 86_400_000);
  return idleDays > thresholdDays ? { idleDays, thresholdDays } : null;
}

/** Whether `filter` constrains anything — drives the toolbar activity badge. */
export function isStreamsFilterActive(filter: StreamsFilter): boolean {
  return (
    filter.statuses.length > 0 ||
    filter.priorities.length > 0 ||
    filter.createdFrom.length > 0 ||
    filter.createdTo.length > 0 ||
    filter.updatedFrom.length > 0 ||
    filter.updatedTo.length > 0
  );
}

/**
 * The report page's own filtering axis: an inclusive `YYYY-MM-DD` window over the
 * **change-log entries themselves** (by each entry's timestamp), where an empty bound
 * is open-ended and both empty means "everything". Deliberately separate from
 * {@link StreamsFilter}, which constrains streams by their frontmatter.
 */
export interface LogPeriod {
  from: string;
  to: string;
}

/** The open-ended period — the report's "no filtering" baseline. */
export const EMPTY_LOG_PERIOD: LogPeriod = { from: "", to: "" };

/**
 * Coerces an untrusted value (a hand-edited `data.json` entry, say) into a valid
 * {@link LogPeriod}, falling back to open bounds — a malformed blob degrades to
 * "no filtering" rather than throwing.
 */
export function sanitizeLogPeriod(raw: unknown): LogPeriod {
  const period = { ...EMPTY_LOG_PERIOD };
  if (!raw || typeof raw !== "object") return period;
  const r = raw as Record<string, unknown>;
  for (const key of ["from", "to"] as const) {
    if (typeof r[key] === "string") period[key] = r[key] as string;
  }
  return period;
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
