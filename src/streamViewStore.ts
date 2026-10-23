import {
  cloneCollapsedSections,
  DEFAULT_GANTT_GROUPING,
  DEFAULT_LABEL_WIDTH,
  DEFAULT_GANTT_SCALE,
  EMPTY_COLLAPSED_SECTIONS,
  GanttCollapsedSections,
  GanttGrouping,
  GanttScale,
  sanitizeCollapsedParents,
  sanitizeCollapsedSections,
  sanitizeGanttGrouping,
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

/** Prefix marking a persisted streams-view id — recognizable in `data.json`. */
export const STREAM_VIEW_ID_PREFIX = "axp-";

/**
 * Prefix of the persisted view-state key of a project's streams tab; the key is
 * derived from the project name. (Entries `axp-<8 base36 chars>` without the `view:`
 * separator belong to the removed in-note code block and are dead weight.)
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
 * Persistence port for a streams tab's {@link StreamsViewState}, keyed by its view id.
 * The plugin backs this with `data.json`; the widget stays oblivious to storage and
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
 * filter, the row grouping, the sections folded under it, the nested streams folded
 * away and the width of the names column. Kept in `data.json` rather than in the leaf
 * state, so closing the tab (or opening it fresh from the «⋯» menu) does not throw the
 * settings away.
 */
export interface GanttViewState {
  scale: GanttScale;
  filter: StreamsFilter;
  groupBy: GanttGrouping;
  collapsed: GanttCollapsedSections;
  /**
   * Vault paths of the parents whose children are folded away (a fold therefore does
   * not survive the note moving to another folder). A field of its own
   * rather than a second {@link GanttCollapsedSections}: that one is dropped whenever
   * the grouping changes, because another grouping cuts different sections — but
   * nesting is the same tree under every grouping, so these folds have to survive it.
   */
  collapsedParents: string[];
  /** Whether the «Отсутствия» section is folded down to its heading. */
  absencesCollapsed: boolean;
  /**
   * Vault paths of the period tracks' and teams' notes in the order their rows are
   * dragged into in the pinned sprints section (see {@link orderSprintRows}).
   */
  sprintRowOrder: string[];
  labelWidth: number;
}

/** The state a Gantt page opens with when nothing is stored for its project. */
export function emptyGanttViewState(): GanttViewState {
  return {
    scale: DEFAULT_GANTT_SCALE,
    filter: cloneStreamsFilter(EMPTY_STREAMS_FILTER),
    groupBy: DEFAULT_GANTT_GROUPING,
    collapsed: cloneCollapsedSections(EMPTY_COLLAPSED_SECTIONS),
    collapsedParents: [],
    absencesCollapsed: false,
    sprintRowOrder: [],
    labelWidth: DEFAULT_LABEL_WIDTH,
  };
}

/** Deep copy — the view mutates its own state in place, the store keeps its own. */
export function cloneGanttViewState(state: GanttViewState): GanttViewState {
  return {
    scale: state.scale,
    filter: cloneStreamsFilter(state.filter),
    groupBy: state.groupBy,
    collapsed: cloneCollapsedSections(state.collapsed),
    collapsedParents: [...state.collapsedParents],
    absencesCollapsed: state.absencesCollapsed,
    sprintRowOrder: [...state.sprintRowOrder],
    labelWidth: state.labelWidth,
  };
}

/** Coerces an untrusted blob (a hand-edited `data.json`) into a {@link GanttViewState}. */
export function sanitizeGanttViewState(raw: unknown): GanttViewState {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    scale: sanitizeGanttScale(r.scale),
    filter: sanitizeStreamsFilter(r.filter),
    groupBy: sanitizeGanttGrouping(r.groupBy),
    collapsed: sanitizeCollapsedSections(r.collapsed),
    collapsedParents: sanitizeCollapsedParents(r.collapsedParents),
    absencesCollapsed: r.absencesCollapsed === true,
    sprintRowOrder: sanitizeCollapsedParents(r.sprintRowOrder),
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
