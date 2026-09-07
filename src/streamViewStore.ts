import {
  DEFAULT_LABEL_WIDTH,
  DEFAULT_GANTT_SCALE,
  GanttScale,
  sanitizeGanttScale,
  sanitizeLabelWidth,
} from "@/gantt";
import {
  cloneStreamsFilter,
  EMPTY_STREAMS_FILTER,
  LogPeriod,
  sanitizeLogPeriod,
  sanitizeStreamsFilter,
  sanitizeStreamsViewState,
  StreamsFilter,
  StreamsViewState,
} from "@/streamsView";

/**
 * Prefix marking a persisted streams-view id. Kept distinctive so the ids are
 * greppable across the vault and recognizable in `data.json` when pruning entries
 * of blocks that no longer exist.
 */
export const STREAM_VIEW_ID_PREFIX = "axp-";

/**
 * Prefix of the persisted view-state key of a project's streams tab. Unlike a code
 * block, a tab has no source text to stamp an id into, so its key is derived from
 * the project name; the `:` separator can never appear in the 8 base36 characters
 * {@link generateStreamViewId} produces, so tab keys and block ids cannot collide.
 * A future "prune ids of blocks that no longer exist" routine must keep these.
 */
export const PROJECT_VIEW_ID_PREFIX = `${STREAM_VIEW_ID_PREFIX}view:`;

/** The {@link StreamsViewStore} key holding `project`'s streams-tab view state. */
export function projectStreamViewId(project: string): string {
  return PROJECT_VIEW_ID_PREFIX + project;
}

/**
 * Prefix an earlier version used to key a report page's state inside the streams-view
 * map. The report keeps its period in its own map now (see {@link LogPeriodStore}), so
 * these entries are dead weight and the plugin drops them on load.
 */
export const LEGACY_REPORT_VIEW_ID_PREFIX = `${STREAM_VIEW_ID_PREFIX}report:`;

/**
 * Generates a stable id for a streams block — `{@link STREAM_VIEW_ID_PREFIX}` + 8
 * base36 chars drawn from the platform CSPRNG. The ~2.8·10¹² space makes collisions
 * implausible at vault scale, while staying short enough not to clutter the block
 * body. Written once into the block's `id:` key, then used as the `data.json` key.
 */
export function generateStreamViewId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (const byte of bytes) suffix += (byte % 36).toString(36);
  return STREAM_VIEW_ID_PREFIX + suffix;
}

/**
 * Persistence port for a block's {@link StreamsViewState}, keyed by its block id.
 * The plugin backs this with `data.json`; the block stays oblivious to storage and
 * to write batching.
 */
export interface StreamsViewStore {
  /** Returns a fresh copy of the saved state for `id`, or `null` if none is stored. */
  load(id: string): StreamsViewState | null;
  /** Persists `state` under `id`. The implementation may debounce the actual write. */
  save(id: string, state: StreamsViewState): void;
}

/**
 * Coerces the raw `streamViews` blob from `data.json` into a map of validated view
 * states — each entry is run through {@link sanitizeStreamsViewState}, so a partial
 * or hand-edited file loads cleanly instead of throwing.
 */
export function sanitizeStoredStreamViews(raw: unknown): Record<string, StreamsViewState> {
  const out: Record<string, StreamsViewState> = {};
  if (raw && typeof raw === "object") {
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      out[id] = sanitizeStreamsViewState(value);
    }
  }
  return out;
}

/**
 * Persistence port for the report pages' log periods, keyed by project name. Separate
 * from {@link StreamsViewStore} because a report shares nothing with the streams table
 * but the project it is about: its only state is the window it reports on.
 */
export interface LogPeriodStore {
  /** Returns the saved period for `project`, or `null` if none is stored. */
  load(project: string): LogPeriod | null;
  /** Persists `period` for `project`. The implementation may debounce the actual write. */
  save(project: string, period: LogPeriod): void;
}

/**
 * Coerces the raw `reportPeriods` blob from `data.json` into a map of validated
 * periods — each entry runs through {@link sanitizeLogPeriod}, so a partial or
 * hand-edited file loads cleanly instead of throwing.
 */
export function sanitizeStoredReportPeriods(raw: unknown): Record<string, LogPeriod> {
  const out: Record<string, LogPeriod> = {};
  if (raw && typeof raw === "object") {
    for (const [project, value] of Object.entries(raw as Record<string, unknown>)) {
      out[project] = sanitizeLogPeriod(value);
    }
  }
  return out;
}

/**
 * What a project's Gantt page remembers between openings: the zoom, the streams
 * filter and the width of the names column. Kept in `data.json` rather than in the
 * leaf state, so closing the tab (or opening it fresh from the «⋯» menu) does not
 * throw the settings away.
 */
export interface GanttViewState {
  scale: GanttScale;
  filter: StreamsFilter;
  labelWidth: number;
}

/** The state a Gantt page opens with when nothing is stored for its project. */
export function emptyGanttViewState(): GanttViewState {
  return {
    scale: DEFAULT_GANTT_SCALE,
    filter: cloneStreamsFilter(EMPTY_STREAMS_FILTER),
    labelWidth: DEFAULT_LABEL_WIDTH,
  };
}

/** Deep copy — the view mutates its own state in place, the store keeps its own. */
export function cloneGanttViewState(state: GanttViewState): GanttViewState {
  return {
    scale: state.scale,
    filter: cloneStreamsFilter(state.filter),
    labelWidth: state.labelWidth,
  };
}

/** Coerces an untrusted blob (a hand-edited `data.json`) into a {@link GanttViewState}. */
export function sanitizeGanttViewState(raw: unknown): GanttViewState {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    scale: sanitizeGanttScale(r.scale),
    filter: sanitizeStreamsFilter(r.filter),
    labelWidth: sanitizeLabelWidth(r.labelWidth),
  };
}

/**
 * Persistence port for the Gantt pages' view state, keyed by project name — the
 * Gantt counterpart of {@link LogPeriodStore}.
 */
export interface GanttStateStore {
  /** Returns a fresh copy of the saved state for `project`, or `null` if none is stored. */
  load(project: string): GanttViewState | null;
  /** Persists `state` for `project`. The implementation may debounce the actual write. */
  save(project: string, state: GanttViewState): void;
}

/**
 * Coerces the raw `ganttViews` blob from `data.json` into a map of validated states —
 * each entry runs through {@link sanitizeGanttViewState}, so a partial or hand-edited
 * file loads cleanly instead of throwing.
 */
export function sanitizeStoredGanttViews(raw: unknown): Record<string, GanttViewState> {
  const out: Record<string, GanttViewState> = {};
  if (raw && typeof raw === "object") {
    for (const [project, value] of Object.entries(raw as Record<string, unknown>)) {
      out[project] = sanitizeGanttViewState(value);
    }
  }
  return out;
}
