import { openSprintPlanTab, SPRINT_PLAN_ICON } from "@/SprintPlanView";
import {
  ItemView,
  Menu,
  MenuItem,
  Notice,
  setIcon,
  setTooltip,
  TFile,
  ViewStateResult,
  Workspace,
  WorkspaceLeaf,
} from "obsidian";
import {
  applyBarDrag,
  applyGanttFilter,
  Bar,
  barOfRow,
  buildGanttTree,
  collectDependencies,
  dayFraction,
  computeGanttRange,
  constrainBarStart,
  dayIndexOf,
  dayOfMonth,
  daySegments,
  dependencyAllowed,
  dependencyTargets,
  DEFAULT_LABEL_WIDTH,
  earliestStartOf,
  flattenGanttTree,
  formatShortDay,
  GANTT_SCALE_DEFS,
  GANTT_SCALES,
  GanttDependency,
  GanttDragMode,
  GanttRange,
  GanttScale,
  GanttSegment,
  GanttTree,
  GanttTreeRow,
  groupGanttTreeByPriority,
  isDependencySatisfied,
  rollupBar,
  rollupOverflow,
  shiftSubtree,
  isoOfDayIndex,
  migrateCollapsedParents,
  monthSegments,
  moveSprintRow,
  orderSprintRows,
  predecessorsOf,
  pushSuccessorsOfMany,
  rebaseCollapsedSections,
  remapRenamedPaths,
  sanitizeLabelWidth,
  SubtreeShift,
  todayDayIndex,
  toggleCollapsedParent,
  transitiveSuccessors,
  toggleCollapsedSection,
  weekdayShort,
  weekSegments,
} from "@/gantt";
import { isDayOff, PLAIN_WEEK, toggleDayOff, WorkCalendar } from "@/calendar";
import {
  DutyCacheEntry,
  dutyCacheKey,
  dutyRuns,
  DutyShift,
  DutySource,
  dutyTrackShifts,
} from "@/duty";
import { IntegrationId, INTEGRATIONS } from "@/integrations";
import { projectGanttIcon } from "@/ganttIcon";
import { projectIconId } from "@/projectIcon";
import { openProjectReportTab, PROJECT_REPORT_ICON } from "@/ProjectReportView";
import { openStreamTasksTab, STREAM_TASKS_ICON } from "@/StreamTasksView";
import { openStreamGoalModal } from "@/StreamGoalModal";
import { tintMenuIcon } from "@/menuIcons";
import {
  EntityCreateError,
  ProjectsRepository,
  RootFolderMissingError,
  StreamRenameResult,
} from "@/repository";
import { askScheduleReason } from "@/ScheduleReasonModal";
import {
  getStreamStatusTransitions,
  resolveKindColor,
  STREAM_PRIORITIES,
  STREAM_PRIORITY_COLORS,
  STREAM_PRIORITY_ICONS,
  STREAM_PRIORITY_LABELS,
  StreamPriority,
  StreamStatus,
  STREAM_STATUS_COLORS,
  STREAM_STATUS_ICONS,
  STREAM_STATUS_LABELS,
} from "@/settings";
import { StreamsFilterButton } from "@/StreamsFilterButton";
import {
  cloneStreamsFilter,
  EMPTY_STREAMS_FILTER,
  isStreamsFilterActive,
  StreamRow,
  streamStaleness,
  streamToRow,
} from "@/streamsView";
import { StreamsRefreshTarget } from "@/StreamsWidget";
import { Sprint, sprintSegments, splitSprintTitle, Team } from "@/teams";
import {
  Absence,
  absenceLabel,
  AbsenceSegment,
  absenceLanes,
  absenceSegments,
  firstFreeWorkday,
  Person,
  personNameAbbreviations,
} from "@/persons";
import { KindDef, Project } from "@/model";
import { Period, PeriodTrack } from "@/periods";
import {
  ABSENCE_KIND_ICONS,
  absenceKindsDeleteMessage,
  resolveKindIcon,
  STREAM_TYPE_ICONS,
  streamTypesDeleteMessage,
} from "@/kindIcons";
import { BarLabel, createBarLabel, fitBarLabel } from "@/barLabel";
import { openKindsManagerPopup } from "@/KindsManagerPopup";
import { fillTeamMembersMenu } from "@/teamMembersMenu";
import { renderGroupHeading } from "@/groupHeading";
import { renderStreamIcons, renderStreamName } from "@/streamLabel";
import {
  cloneGanttViewState,
  emptyGanttViewState,
  GanttStateStore,
  GanttViewState,
} from "@/streamViewStore";
import { burndownSprints, computeBurndown, type ForecastBasis } from "@/burndown";
import { markForeignTasks, streamEpicOf } from "@/foreignTasks";
import { streamHealth, type StreamHealth } from "@/streamHealth";
import { attachFilterPopup } from "@/StreamsFilterPopup";

/** A forecast's tail past a deadline widens the chart at most this many days past today. */
const FORECAST_TAIL_MAX = 365;

/** View type of a project's Gantt page — also the `data-type` its leaf carries. */
export const PROJECT_GANTT_VIEW_TYPE = "axonite-project-gantt";

export { projectGanttIcon };

/**
 * Persisted leaf state of a project's Gantt page. Only the project lives here; the
 * zoom, the filter and the names-column width are kept per project in `data.json`
 * (see {@link GanttStateStore}), so they survive closing the tab.
 */
interface ProjectGanttViewState {
  project: string;
}

/** Reads the project name out of a leaf state blob. */
function readProject(raw: unknown): string {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return typeof r.project === "string" ? r.project : "";
}

/** Height of one stream row, in pixels (the bar is centered inside it). */
const ROW_HEIGHT = 40;
/**
 * Height of a compact row, in pixels — a substream's or a person's in the absences
 * section: lower than a stream's, with a thinner bar, so a group reads as one.
 */
const SUBROW_HEIGHT = 28;
/** Height of a section heading («Отсутствия», a priority group), in pixels. */
const GROUP_HEIGHT = 24;
/** Days a bar gets when it is created with a plain click (no drag) — one week. */
const DEFAULT_BAR_DAYS = 7;
/** How often the «now» line moves along today's column, ms. */
const NOW_TICK_MS = 60_000;
/** Visible slice of a month (px) below which its header label is hidden rather than squeezed. */
const MIN_MONTH_LABEL_WIDTH = 24;

/** Width (px) of a bar's left border — the status stripe (`styles.css`). */
const BAR_BORDER_LEFT = 3;
/** Room (px) a bar's title keeps from either visible edge, clear of the resize handles. */
const BAR_LABEL_INSET = 4;

/** A label kept centered in the visible part of its cell (see `layoutMonthLabels`). */
interface ScrollLabel {
  el: HTMLElement;
  /** The cell's offset and width over the timeline, in pixels. */
  left: number;
  width: number;
  natural?: number;
  /**
   * Shorter texts, longest first, shown instead of the label's own content once that is
   * narrower than `readableText` (persons' initials, a sprint's number).
   */
  short?: string[];
  /** The shortest form of the label's own content still worth reading, e.g. «Мара…»; else its full width. */
  readableText?: string;
  /** Measured once: the widths of `readableText` and of each short text. */
  readable?: number;
  shortWidths?: number[];
  /** The label's own content, kept while a short text replaces it, and which of `short` is shown (-1 — none). */
  ownNodes?: Node[];
  shown?: number;
}
/** Letters an ellipsized name must keep to stay readable; with fewer, its initials are shown. */
const MIN_ELLIPSIS_CHARS = 4;
/** `text` cut to `chars` letters and an ellipsis, or nothing when it is no longer than that. */
function endEllipsis(text: string, chars: number): string | undefined {
  return text.length > chars ? `${text.slice(0, chars)}…` : undefined;
}

/**
 * A sprint's label: the title's head and its number in spans of their own, so a narrow
 * cell ellipsizes the head and keeps the number («OTA Pay… 52»), and below
 * `MIN_SPRINT_HEAD_CHARS` letters of head shows the number alone (`splitSprintTitle`).
 */
function sprintLabel(
  cell: HTMLElement,
  title: string,
): Pick<ScrollLabel, "el" | "short" | "readableText"> {
  const parts = splitSprintTitle(title);
  if (!parts) return { el: cell.createSpan({ text: title }) };
  const el = cell.createSpan({ cls: "is-split" });
  el.createSpan({ cls: "axonite-projects-gantt-sprint-head", text: parts.head });
  el.createSpan({ cls: "axonite-projects-gantt-sprint-number", text: parts.gap + parts.number });
  return {
    el,
    short: [parts.number],
    readableText: parts.readable === title ? undefined : parts.readable,
  };
}

/** The short forms of a cell naming `names`, each name shortened alike: «АЧ, МГ», then «А, М». */
function namesShortForms(names: readonly string[]): string[] {
  const forms = names.map(personNameAbbreviations);
  const levels = Math.max(0, ...forms.map((form) => form.length));
  const out: string[] = [];
  for (let level = 0; level < levels; level++) {
    const text = forms.map((form) => form[Math.min(level, form.length - 1)] ?? "").join(", ");
    if (out[out.length - 1] !== text) out.push(text);
  }
  return out;
}
/** Narrowest sprint cell (px) that gets the capacity gauge on hover. */
const MIN_CAPACITY_CELL = 40;
/** Pointer travel (px) below which a press-and-release counts as a click, not a drag. */
const CLICK_SLOP = 3;
/**
 * Width (px) of the strip at the left edge of the names column that detaches a stream
 * back to the top level when a nest drag is dropped into it.
 */
const UNNEST_ZONE = 24;
/** Shortest horizontal run-in (px) a dependency arrow makes before its head — a shorter one reads as a bare triangle. */
const ARROW_RUN_IN = 12;
/** Horizontal stub (px) an arrow leaves the predecessor with before turning — keeps it off the bar's border. */
const ARROW_STUB = 8;
/** Radius (px) of the rounded corners of an arrow (shrunk when a segment is too short for it). */
const ARROW_RADIUS = 5;
/** Radius (px) around a bar's right end within which the pointer wakes its link port (see `ProjectGanttView.renderBar`). */
const LINK_RADIUS = 40;
/** Gap (px) between a bar's edge and its link port. */
const PORT_GAP = 3;
/** Diameter (px) of a link port — keep in step with `.axonite-projects-gantt-port` in `styles.css`. */
const PORT_SIZE = 14;
/** Distance (px) from the pointer within which a target's port shows up during a link drag. */
const PORT_NEAR = 56;
/** Distance (px) from the pointer within which the dragged arrow snaps to a target's port. */
const PORT_SNAP = 18;

/**
 * An orthogonal polyline as an SVG path with rounded corners: every bend becomes a
 * quarter arc of {@link ARROW_RADIUS}, shrunk to half of the shorter adjacent segment
 * so two bends close together never overlap. Consecutive equal points are dropped.
 */
function roundedPath(points: readonly { x: number; y: number }[]): string {
  const pts = points.filter(
    (p, i) => i === 0 || p.x !== points[i - 1].x || p.y !== points[i - 1].y,
  );
  if (pts.length === 0) return "";
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const corner = pts[i];
    const next = pts[i + 1];
    const inLen = Math.hypot(corner.x - prev.x, corner.y - prev.y);
    const outLen = Math.hypot(next.x - corner.x, next.y - corner.y);
    const r = Math.min(ARROW_RADIUS, inLen / 2, outLen / 2);
    const inDir = { x: Math.sign(corner.x - prev.x), y: Math.sign(corner.y - prev.y) };
    const outDir = { x: Math.sign(next.x - corner.x), y: Math.sign(next.y - corner.y) };
    if (r <= 0 || (inDir.x === outDir.x && inDir.y === outDir.y)) {
      d += ` L${corner.x},${corner.y}`;
      continue;
    }
    // Screen coordinates (y down): a positive cross product is a clockwise turn, which
    // is the arc's positive sweep.
    const sweep = inDir.x * outDir.y - inDir.y * outDir.x > 0 ? 1 : 0;
    d += ` L${corner.x - inDir.x * r},${corner.y - inDir.y * r}`;
    d += ` A${r},${r} 0 0 ${sweep} ${corner.x + outDir.x * r},${corner.y + outDir.y * r}`;
  }
  const last = pts[pts.length - 1];
  if (pts.length > 1) d += ` L${last.x},${last.y}`;
  return d;
}

/** How long (ms) the focus flash may run — a hair over the CSS animation, so the class is dropped by a timer if `animationend` never fires. */
const FLASH_FALLBACK_MS = 1200;

/**
 * How long (ms) the draft row of a created substream waits for the redraw that draws
 * the real row before giving up and redrawing anyway (see `ProjectGanttView.commitDraft`).
 */
const DRAFT_AWAIT_MS = 3000;

/** How long (ms) a section takes to fold or unfold — keep in step with `--axonite-gantt-fold` in `styles.css`. */
const FOLD_MS = 140;
/** How long (ms) a fold may run before the timer finishes it, in case `transitionend` never fires. */
const FOLD_FALLBACK_MS = FOLD_MS + 120;

/** The DOM of one drawn row: its name cell, its track, and its bar element and label when scheduled. */
/**
 * The menu icon of an absence kind: its own icon, else a dot (tinted with the kind's
 * colour by the caller) — «no kind» is an empty circle.
 */
function absenceKindIcon(kind: KindDef | undefined): string {
  if (!kind) return "circle-dashed";
  return resolveKindIcon(kind.icon) ?? "circle";
}

/**
 * Tints a menu item's icon. `iconEl` is set by `setIcon` but missing from the public
 * typings, so it is reached defensively — the icon just stays uncoloured without it.
 */
/** `DD.MM HH:mm` of an ISO date-time, in local time — how a shift's handover is shown. */
function formatDutyMoment(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** How long a duty's icon shows the outcome of a refresh before it rests again. */
const DUTY_FEEDBACK_MS = 1500;

/** The {@link ProjectGanttView.dutyFeedback} key of the absences' sync from HiBob. */
const ABSENCES_SYNC_KEY = "hibob-absences";

/** The {@link ProjectGanttView.dutyFeedback} key of one person's sync from HiBob. */
function personSyncKey(path: string): string {
  return `hibob-person:${path}`;
}

/** The absences' sync from an HR service (HiBob), as the absences heading shows and starts it. */
export interface AbsenceSyncPort {
  /** Whether the service is signed in — the heading offers the sync only then. */
  available(): boolean;
  /** The last sync, or `null` before the first one this session. */
  state(): { at: Date; error?: string; note?: string } | null;
  /** Syncs every project's absences; the plugin redraws the views when notes change. */
  sync(): Promise<void>;
  /** Whether a sync under way (from anywhere) still waits for the person's data. */
  loading(personPath: string): boolean;
  /** Whether a sync is under way. */
  busy(): boolean;
  /** Subscribes to the sync's per-person progress; returns the unsubscribe. */
  onLoading(listener: () => void): () => void;
  /** A person's last sync, or `null` before their first this session. */
  personState(personPath: string): { at: Date; error?: string; note?: string } | null;
  /** Syncs one person's absences, asking again what a round would skip. */
  syncPerson(personPath: string): Promise<void>;
}

/** The {@link ProjectGanttView.dutyFeedback} key of a track fed from a Jira board. */
function jiraTrackKey(trackPath: string): string {
  return `jira-board:${trackPath}`;
}

/** The inline draft row a new stream or substream is named in (see `ProjectGanttView.beginDraft`). */
interface GanttDraft {
  /**
   * `editing` while the name is typed; `committing` while the note is being created;
   * `awaiting` once it exists, until the redraw that draws the real row in its place.
   */
  phase: "editing" | "committing" | "awaiting";
  /** Path of the stream the substream goes under; `null` for a top-level stream. */
  parentPath: string | null;
  label: HTMLElement;
  track: HTMLElement;
  input: HTMLInputElement;
  /** Cells whose row separator the draft faded (they are inside the group now); restored on cancel. */
  fadedCells: HTMLElement[];
  /** Path of the created note while `awaiting`. */
  awaitingPath: string | null;
  /** The give-up timer while `awaiting`. */
  timer: number | null;
}

/** The name cell turned into a text field for a rename (see `ProjectGanttView.beginRename`). */
interface GanttRename {
  /**
   * `editing` while the name is typed; `committing` while the notes are being written;
   * `awaiting` once they are, until the redraw that has the row under its new path.
   */
  phase: "editing" | "committing" | "awaiting";
  /** Path of the stream being renamed (as of the row drawn). */
  path: string;
  label: HTMLElement;
  /** The title span the field stands in for; shown again on cancel. */
  titleSpan: HTMLElement;
  input: HTMLInputElement;
  /** The note's path after the move while `awaiting`. */
  awaitingPath: string | null;
  /** The give-up timer while `awaiting`. */
  timer: number | null;
}

interface RowEls {
  label: HTMLElement;
  track: HTMLElement;
  bar: HTMLElement | null;
  /** The bar's label (type icon and title), kept centred in its visible part. */
  barLabel: BarLabel | null;
  /**
   * The translucent block hanging from an unfolded parent's bar over its children's
   * rows (see {@link ProjectGanttView.layoutEnvelope}) — `null` otherwise.
   */
  envelope: HTMLElement | null;
  /** Marker shown in a parent's name cell while its children stick out of its window. */
  warn: HTMLElement | null;
  /** The link port at the bar's right end a dependency is dragged out of (see {@link ProjectGanttView.beginLinkDrag}); `null` without a bar. */
  port: HTMLElement | null;
}

/** The DOM of one section of the grouped chart, with the rows that belong to it — what a fold animates. */
/** The hover marks of one drawn chart (see `ProjectGanttView.showHoverDay`). */
interface DayHover {
  /** The grid overlays a hovered day's column is drawn in. */
  hosts: HTMLElement[];
  /** The header's units row, where a week-scale pill goes. */
  units: HTMLElement | null;
  /** The header's day cells by day index (the day scale only). */
  cells: Map<number, HTMLElement>;
  /** The hovered day, or `null`. */
  day: number | null;
  /** The elements drawn for it, removed when the day changes. */
  marks: HTMLElement[];
}

function emptyDayHover(): DayHover {
  return { hosts: [], units: null, cells: new Map(), day: null, marks: [] };
}

interface SectionEls {
  section: HTMLElement;
  header: HTMLElement;
  caption: HTMLElement;
  /**
   * Every stream of the section, the children of a folded parent included — the
   * section is re-flattened from these when it is unfolded, so a subtree folded in the
   * meantime stays folded (see {@link ProjectGanttView.toggleSection}).
   */
  rows: StreamRow[];
  /** Drops the listeners of the fold running on this section, if one is (see {@link ProjectGanttView.animateFold}). */
  cancelFold: (() => void) | null;
}

/**
 * A project's **Gantt page**: every stream of the project as a row, its planned
 * `start`–`end` drawn as a bar on a day-based timeline. Bars are dragged to move and
 * pulled by their edges to resize, snapping to whole days; a row without dates is
 * scheduled by clicking (one week) or press-dragging (a range) on its empty track.
 * Every edit writes the two frontmatter fields through the plugin (see
 * `ProjectsRepository.setStreamDates`), and the vault change then redraws the page.
 *
 * Like {@link ProjectReportView} this is a **main-area** leaf, one per project (see
 * {@link openProjectGanttTab}). The zoom, the streams filter and the names-column
 * width are persisted per project (see {@link GanttStateStore}), so they come back
 * both after a restart and after the tab was closed and opened again.
 */
export class ProjectGanttView extends ItemView implements StreamsRefreshTarget {
  /** Project this page charts; `""` until the first {@link setState}. */
  private projectName = "";
  /** Project note's path, refreshed on every render (link resolution root). */
  private notePath = "";
  /** The project's teams, refreshed with the rows — their sprints are the header's lanes. */
  private teams: Team[] = [];
  /** The project's period tracks (суперспринты, …), drawn above the teams in the pinned section. */
  private periodTracks: PeriodTrack[] = [];
  /** A refresh asked from a duty's icon, by schedule key: running, or just finished. */
  private readonly dutyFeedback = new Map<string, "loading" | "done">();
  /** The charted project as last read, refreshed with the rows. */
  private currentProject: Project | null = null;
  /** Path-safe folder of the project, refreshed with the rows. */
  private projectFolder = "";
  /** The project's persons and absence kinds, refreshed with the rows (the «Отсутствия» section). */
  private persons: Person[] = [];
  private absenceKinds: KindDef[] = [];
  /** The labels of the drawn absence bars, re-centred on scroll with the streams' (`layoutBarLabels`). */
  private absenceBarLabels: { bar: HTMLElement; label: BarLabel }[] = [];
  /** The project's stream types (Разработка, Тестирование, …) — the row menu's «Тип». */
  private streamTypes: KindDef[] = [];
  /** The project's work calendar — its holidays and moved workdays (see `calendar.ts`). */
  private calendar: WorkCalendar = PLAIN_WEEK;
  /**
   * The top-level streams' health by path (see `streamHealth.ts`), recomputed with the
   * rows — empty until the teams' sprint capacities of the project are first loaded, so
   * a mark does not flip once they come.
   */
  private health = new Map<string, StreamHealth>();
  /** The project's teams' person-days by sprint note path, as last loaded (see {@link loadCapacities}). */
  private capacities: { project: string; key: string; map: Map<string, number> } | null = null;
  /** Drops the answer of an earlier {@link loadCapacities} when a later one is running. */
  private capacityToken = 0;
  /** Closes the open health popup (see {@link showHealth}), when there is one. */
  private closeHealth: (() => void) | null = null;
  /** The hovered day's column and header mark (see {@link showHoverDay}). */
  private dayHover: DayHover = emptyDayHover();
  /**
   * The «now» lines of the current chart, one per grid overlay copy, with the day they
   * were drawn for — moved along the day by {@link tickNow}.
   */
  private nowMark: { day: number; start: number; dayWidth: number; lines: HTMLElement[] } | null =
    null;
  /** Closes the open absence kinds manager (see {@link toggleAbsenceKinds}), or `null`. */
  private closeKindsPopup: (() => void) | null = null;
  /** The drawn «Отсутствия» section, or `null` when the chart has none. */
  private absencesEls: SectionEls | null = null;
  /** The grid overlay of the current chart, where a hovered sprint lays its band. */
  private gridEl: HTMLElement | null = null;
  /** The band of the hovered sprint in {@link gridEl}, or `null`. */
  private sprintBandEl: HTMLElement | null = null;
  /** Mirrors the pinned sprints section's height into `--axonite-gantt-sprints`. */
  private sprintsObserver: ResizeObserver | null = null;
  /** Re-checks the fades when the viewport or the chart changes size (see {@link updateFades}). */
  private fadesObserver: ResizeObserver | null = null;
  /** Zoom, filter, grouping and names-column width — restored from (and written to) the store. */
  private state: GanttViewState = emptyGanttViewState();
  /** The drag handle on the names column's right edge (repositioned on horizontal scroll). */
  private resizerEl: HTMLElement | null = null;
  /** The filter button with its popup, shared with the streams widget. */
  private readonly filterButton = new StreamsFilterButton({
    getFilter: () => this.state.filter,
    onApply: (filter) => {
      this.state.filter = filter;
      this.saveViewState();
      this.rebuild();
    },
  });
  /** Set once {@link onOpen} ran — before that, `setState` must not build the DOM. */
  private opened = false;
  /** The scrolling viewport of the chart (both axes). */
  private scrollEl: HTMLElement | null = null;
  /** The chart of the last render, in day terms — lets a redraw keep the same day at the left edge. */
  private lastView: { range: GanttRange; dayWidth: number } | null = null;
  /**
   * Month labels of the current header with their cell geometry (px along the
   * timeline) — re-centered inside the *visible* part of each month on every scroll.
   */
  private monthLabels: ScrollLabel[] = [];
  /** The sprint cells' labels, kept centered in their visible part like {@link monthLabels}. */
  private sprintLabels: ScrollLabel[] = [];
  /** `true` while a bar (or a new-bar ghost) is being dragged — redraws wait for the drop. */
  private dragging = false;
  /** A refresh arrived mid-drag; run it when the drag ends. */
  private refreshPending = false;
  /**
   * Set while a nest drag is running, so the `click` the pointer capture still delivers
   * to the name cell does not open the note on top of it. Cleared by that click, and by
   * the next press either way, so a cancelled drag cannot leave it armed.
   */
  private suppressClick = false;
  /**
   * Set while {@link commitDates} is writing. A drop can write a note per member of a
   * subtree, which takes far longer than the plugin's refresh debounce, so without this
   * the redraw would land in the middle of the loop and swap `bars`/`rowEls` out from
   * under it. {@link dragging} does not cover it: the commit starts after the drop.
   */
  private committing = false;
  /**
   * The draft row a substream is being named in, or `null`. While it exists a redraw
   * is held back the way a drag holds it (see {@link refreshHeld}); `renderChart`
   * forgets it, since emptying the scroller takes its row away.
   */
  private draft: GanttDraft | null = null;
  /**
   * The row whose name is being edited in place, or `null`. Holds a redraw the way the
   * draft does; `renderChart` forgets it too, since the redraw rebuilds the cell.
   */
  private rename: GanttRename | null = null;
  /** Every row of the project (before the filter), as of the last render. */
  private allRows: StreamRow[] = [];
  /** {@link allRows} by path — the envelope and the overflow marker resolve children through it. */
  private rowByPath = new Map<string, StreamRow>();
  /** The rows passing the current filter — the ones drawn, as of the last render. */
  private visibleRows: StreamRow[] = [];
  /** The scheduled rows' bars by path (filtered-out rows included — the constraints need them). */
  private bars = new Map<string, Bar>();
  /** The project's resolved dependencies, as of the last render. */
  private deps: GanttDependency[] = [];
  /** The project's resolved nesting (one level deep), as of the last render. */
  private tree: GanttTree = { parentOf: new Map(), childrenOf: new Map(), roots: [] };
  /** The drawn rows by path (visible ones only). */
  private rowEls = new Map<string, RowEls>();
  /** The drawn sections of the grouped chart by section key — folded ones included. */
  private sectionEls = new Map<string, SectionEls>();
  /** The SVG layer the dependency arrows are drawn on, and the chart it sits in. */
  private depsLayer: SVGSVGElement | null = null;
  private chartEl: HTMLElement | null = null;
  /**
   * Path of a stream to scroll to and flash once the chart is drawn (see
   * {@link focusStream}) — set by a jump from the stream's note, consumed by the next
   * {@link renderChart} (or right away when the chart is already up).
   */
  private pendingFocus: string | null = null;
  /**
   * A change of the grouping field (the priority, while grouped) made from this chart,
   * waiting for the redraw that shows it (`ready`): if the row then stands elsewhere
   * than at `index` (its place among the drawn rows before the change), it is focused —
   * scrolled to and flashed — so a stream that jumped to another section is not lost.
   */
  private followChange: {
    path: string;
    index: number;
    ready: (row: StreamRow) => boolean;
    timer: number;
  } | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly repository: ProjectsRepository,
    /** Remembers the zoom / filter / column width per project across openings. */
    private readonly store: GanttStateStore,
    /** Joins the plugin's refresh registry; returns the un-registration. */
    private readonly registerHost: (host: StreamsRefreshTarget) => () => void,
    /**
     * Writes a stream's planned dates (or clears them), `reason` ending the change-log
     * entry when given; the plugin owns the vault write.
     */
    private readonly setDates: (
      path: string,
      dates: Bar | null,
      reason?: string | null,
    ) => Promise<boolean>,
    /**
     * Writes a stream's `depends_on`: links to the streams at `predecessors` (paths, in
     * the order given) followed by `keepRaw`, the entries that resolved to nothing and
     * are preserved verbatim; both empty clears the field. The plugin owns the write.
     */
    private readonly setDependencies: (
      path: string,
      predecessors: string[],
      keepRaw: string[],
    ) => Promise<boolean>,
    /** Writes a stream's `parent` as a link to the stream at `parentPath` (`null` detaches it). */
    private readonly setParent: (path: string, parentPath: string | null) => Promise<boolean>,
    /**
     * Creates a substream titled `title` under the stream at `parentPath`; resolves to
     * the new note's path, or `null` once the plugin has reported the failure to the user.
     */
    private readonly createSubstream: (parentPath: string, title: string) => Promise<string | null>,
    /**
     * Renames the stream at `path` to `title` — note, folder and frontmatter, links
     * included; resolves to where things moved, or `null` once the plugin has reported
     * the failure to the user.
     */
    private readonly renameStream: (
      path: string,
      title: string,
    ) => Promise<StreamRenameResult | null>,
    /**
     * Creates a top-level stream titled `title` in the project `project`; resolves to the
     * new note's path, or `null` once the plugin has reported the failure to the user.
     */
    private readonly createStream: (project: string, title: string) => Promise<string | null>,
    /** Moves the stream at `path` to `status`; the plugin's watcher logs the change. */
    private readonly setStatus: (path: string, status: StreamStatus) => Promise<boolean>,
    /** Writes the stream's `priority` (no log entry). */
    private readonly setPriority: (path: string, priority: StreamPriority) => Promise<boolean>,
    /** Opens the absence prompt for the project, with the person at `personPath` preselected. */
    private readonly addAbsence: (projectFolder: string, personPath: string | null) => void,
    /**
     * Prompts for a new person of the project, `teamPaths` ticked; resolves to them,
     * `null` when dismissed.
     */
    private readonly addPerson: (
      projectFolder: string,
      teamPaths?: readonly string[],
    ) => Promise<Person | null>,
    /** Opens the period prompt for the project. */
    private readonly addPeriod: (projectFolder: string) => void,
    /** Opens «Добавить шкалу периодов» for the project. */
    private readonly addTrack: (projectFolder: string) => void,
    /** Opens «Добавить дежурство» for the project. */
    private readonly addDuty: (projectFolder: string) => void,
    /** The cached on-call shifts of a scheduler's schedule, or `null` before its first sync. */
    private readonly dutyShifts: (source: DutySource, schedule: string) => DutyCacheEntry | null,
    /**
     * Fetches the shifts of one schedule anew, resolving once they are cached; the
     * plugin redraws the views when they land.
     */
    private readonly syncDuty: (source: DutySource, schedule: string) => Promise<void>,
    /** The last sync of a track fed from a Jira board, or `null` before its first one. */
    private readonly jiraTrackState: (trackPath: string) => { at: Date; error?: string } | null,
    /** Brings the period notes of one Jira-fed track in step with its board. */
    private readonly syncJiraTrack: (trackPath: string) => Promise<void>,
    /** Opens the capacity popup of a team's sprint. */
    private readonly openCapacity: (
      projectFolder: string,
      teamPath: string,
      sprintPath: string,
    ) => void,
    /** Whether an integration is switched off in the settings — its tracks are then frozen. */
    private readonly integrationDisabled: (id: IntegrationId) => boolean,
    /** Opens «Сменить источник…» of a duty track: another schedule, of any integration. */
    private readonly changeDutySource: (track: PeriodTrack) => void,
    /** The absences' sync from HiBob, shown on the absences heading. */
    private readonly absenceSync: AbsenceSyncPort,
    /**
     * A team's person-days by sprint note path — `capacity_days`, else computed from the
     * roster, absences and the duty cache — for the streams' forecasts.
     */
    private readonly sprintCapacities: (
      project: Project,
      team: Team,
    ) => Promise<Map<string, number>>,
    /** The burndown forecast's basis (statistic and window) set for every stream. */
    private readonly forecastBasis: () => ForecastBasis,
  ) {
    super(leaf);
    // A static view, not a navigable file view: no back/forward history entries.
    this.navigation = false;
  }

  /** Project this page charts — the identity {@link openProjectGanttTab} matches on. */
  get project(): string {
    return this.projectName;
  }

  getViewType(): string {
    return PROJECT_GANTT_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.projectName.length > 0 ? `Гантт: ${this.projectName}` : "Гантт";
  }

  getIcon(): string {
    return projectGanttIcon();
  }

  getState(): Record<string, unknown> {
    return { project: this.projectName } satisfies ProjectGanttViewState;
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const project = readProject(state);
    if (project !== this.projectName) {
      this.projectName = project;
      this.lastView = null;
      this.restoreState();
      this.rebuild();
      // Заголовок вкладки уже отрисован с прежним названием — просим Obsidian
      // перечитать его (метода нет в публичных типах, но он есть).
      (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
    }
    await super.setState(state, result);
  }

  protected async onOpen(): Promise<void> {
    this.opened = true;
    // Dropped automatically when the view unloads (Component.register).
    this.register(this.registerHost(this));
    // The absences' sync tells its progress person by person: spinners repaint in place.
    this.register(this.absenceSync.onLoading(() => this.paintAbsenceLoading()));
    this.registerInterval(window.setInterval(() => this.tickNow(), NOW_TICK_MS));
    this.rebuild();
  }

  protected async onClose(): Promise<void> {
    this.opened = false;
    this.filterButton.close();
    this.closeKindsPopup?.();
    this.closeHealth?.();
    this.sprintsObserver?.disconnect();
    this.sprintsObserver = null;
    this.fadesObserver?.disconnect();
    this.fadesObserver = null;
  }

  onResize(): void {
    // The visible window changed width — the month labels follow its center.
    this.layoutMonthLabels();
    // A leaf laid out for the first time (opened in the background) now has row
    // geometry to measure — the arrows depend on it.
    this.layoutDependencies(this.bars);
  }

  /** Redraws the chart from the vault, keeping the scroll position (deferred mid-drag). */
  refresh(): void {
    if (this.refreshHeld()) {
      this.refreshPending = true;
      return;
    }
    this.renderChart();
  }

  /**
   * Whether a redraw has to wait: for a drag or a commit ({@link dragging},
   * {@link committing}), or for the draft row — while a name is typed in it, a redraw
   * would empty the scroller and take the field with it; once its note is created, the
   * redraw is let through only when the rows already contain the new stream, so the
   * draft is replaced by the real row rather than vanishing a moment before it appears
   * (`vault.create` fires before the metadata cache has parsed the note's frontmatter).
   */
  private refreshHeld(): boolean {
    if (this.dragging || this.committing) return true;
    for (const pending of [this.draft, this.rename]) {
      if (!pending) continue;
      if (pending.phase !== "awaiting") return true;
      if (!this.hasRow(pending.awaitingPath)) return true;
    }
    return false;
  }

  /** Whether the vault already yields a row at `path` (the note is created/moved *and* parsed). */
  private hasRow(path: string | null): boolean {
    try {
      return (this.collectRows() ?? []).some((row) => row.path === path);
    } catch {
      return true;
    }
  }

  /** Adopts the saved state (zoom, filter, column width) of this project, if any. */
  private restoreState(): void {
    this.state = this.store.load(this.projectName) ?? emptyGanttViewState();
  }

  /** Persists the header's settings (zoom, filter, column width) for this project. */
  private saveViewState(): void {
    if (this.projectName.length === 0) return;
    this.store.save(this.projectName, cloneGanttViewState(this.state));
  }

  /**
   * (Re)builds the page: the header bar, then the scrolling chart. Called from both
   * `onOpen` and `setState` — Obsidian may run them in either order — and does nothing
   * until the container exists, so the later of the two does the work.
   */
  private rebuild(): void {
    if (!this.opened) return;
    // Read the scroll position off the old container before it is thrown away, so a
    // zoom change or a toggle keeps the same day at the left edge.
    const leftEdgeDay = this.leftEdgeDay();
    this.filterButton.close();
    this.contentEl.empty();
    this.renderHeader(this.contentEl);
    // The frame is what draws the chart's outer edges: the bottom rule and the fades at
    // the right and bottom edges of the viewport, which must not scroll with the chart.
    const frame = this.contentEl.createDiv({ cls: "axonite-projects-gantt-frame" });
    this.scrollEl = frame.createDiv({ cls: "axonite-projects-gantt-scroll" });
    this.registerDomEvent(this.scrollEl, "scroll", () => {
      this.layoutMonthLabels();
      this.layoutResizer();
      this.updateFades();
    });
    this.renderChart(leftEdgeDay);
  }

  // --- Header bar --------------------------------------------------------------

  /**
   * The header bar (the project switcher and «+» live in the chart's corner cell, see
   * {@link renderCorner}): the zoom switcher («Дни» / «Недели» / «Месяцы»), the «Сегодня»
   * button that scrolls the timeline to today, and — at the far right — the streams
   * filter button shared with the streams widget. Stays above the chart; only the
   * chart scrolls.
   */
  private renderHeader(parent: HTMLElement): void {
    const bar = parent.createDiv({
      cls: "axonite-projects-report-filters axonite-projects-gantt-toolbar",
    });
    bar.createSpan({ cls: "axonite-projects-report-filters-label", text: "Масштаб" });

    const scales = bar.createDiv({ cls: "axonite-projects-gantt-scale" });
    for (const scale of GANTT_SCALES) {
      const button = scales.createEl("button", {
        cls: "axonite-projects-report-quick-btn axonite-projects-gantt-scale-btn",
        text: GANTT_SCALE_DEFS[scale].label,
      });
      button.type = "button";
      button.toggleClass("is-selected", scale === this.state.scale);
      button.setAttribute("aria-pressed", String(scale === this.state.scale));
      button.addEventListener("click", () => this.setScale(scale));
    }

    const today = bar.createEl("button", {
      cls: "axonite-projects-report-quick-btn",
      text: "Сегодня",
    });
    today.type = "button";
    setTooltip(today, "Прокрутить к сегодняшнему дню");
    today.addEventListener("click", () => this.scrollToToday(true));

    const grouped = this.state.groupBy === "priority";
    const group = bar.createEl("button", {
      cls: "axonite-projects-report-quick-btn axonite-projects-gantt-scale-btn axonite-projects-gantt-group-btn",
      text: "По критичности",
    });
    group.type = "button";
    group.toggleClass("is-selected", grouped);
    group.setAttribute("aria-pressed", String(grouped));
    setTooltip(
      group,
      grouped ? "Показать стримы одним списком" : "Сгруппировать стримы по критичности",
    );
    group.addEventListener("click", () => this.toggleGrouping());

    const filterWrap = bar.createDiv({ cls: "axonite-projects-gantt-filter" });
    this.filterButton.render(filterWrap);
  }

  /**
   * The corner cell over the names column: the project switcher on the left, and at the
   * right edge a «+» that adds a top-level stream to the project, then a button opening
   * the project's report page (see {@link openProjectReportTab}).
   */
  private renderCorner(corner: HTMLElement): void {
    this.renderProjectSwitcher(corner);
    const actions = corner.createDiv({ cls: "axonite-projects-gantt-corner-actions" });
    const add = actions.createEl("button", { cls: "clickable-icon" });
    add.type = "button";
    setIcon(add, "plus");
    setTooltip(add, "Добавить");
    add.addEventListener("click", () => this.openAddMenu(add, null));

    const report = actions.createEl("button", { cls: "clickable-icon" });
    report.type = "button";
    setIcon(report, PROJECT_REPORT_ICON);
    setTooltip(report, "Отчёты");
    report.addEventListener(
      "click",
      () => void openProjectReportTab(this.app.workspace, this.projectName),
    );
  }

  /**
   * The «+» menu: what can be added to the project from the chart — the corner's
   * (`parentPath` `null`) and a top-level stream's name cell (its path) share it. The
   * stream item opens the inline draft row, at the top of the list or under the parent
   * as a substream; a person, an absence, a period, a period track and a duty (the corner's menu only)
   * open the plugin's prompts for this project.
   */
  private openAddMenu(anchor: HTMLElement, parentPath: string | null): void {
    const menu = new Menu();
    // Force the DOM menu: the native macOS menu can't render custom Lucide icons.
    menu.setUseNativeMenu(false);
    menu.addItem((item) =>
      item
        .setTitle(parentPath === null ? "Добавить стрим" : "Добавить подстрим")
        .setIcon("square-plus")
        .onClick(() => this.beginDraft(parentPath)),
    );
    // Persons and absences belong to the project, not to a stream: offered from the corner only.
    if (parentPath === null) {
      // A person without absences has no row on the chart: a notice says it was created.
      menu.addItem((item) =>
        item
          .setTitle("Добавить сотрудника")
          .setIcon("user-plus")
          .onClick(async () => {
            const person = await this.addPerson(this.projectFolder);
            if (person) new Notice(`Сотрудник создан: ${person.title}`);
          }),
      );
      menu.addItem((item) =>
        item
          .setTitle("Добавить отсутствие")
          .setIcon("calendar-plus")
          .onClick(() => this.addAbsence(this.projectFolder, null)),
      );
      menu.addItem((item) =>
        item
          .setTitle("Добавить период")
          .setIcon("calendar-range")
          .onClick(() => this.addPeriod(this.projectFolder)),
      );
      menu.addItem((item) =>
        item
          .setTitle("Добавить шкалу периодов")
          .setIcon("rows-3")
          .onClick(() => this.addTrack(this.projectFolder)),
      );
      menu.addItem((item) =>
        item
          .setTitle("Добавить дежурство")
          .setIcon("siren")
          .onClick(() => this.addDuty(this.projectFolder)),
      );
    }
    const rect = anchor.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
  }

  /**
   * The project switcher in the chart's corner: the current project's icon and name
   * with a chevron; clicking opens a menu of every project in the vault, and picking
   * one re-targets *this* tab (see {@link switchProject}) — the page is not left.
   */
  private renderProjectSwitcher(parent: HTMLElement): void {
    const button = parent.createEl("button", {
      cls: "axonite-projects-report-quick-btn axonite-projects-gantt-project-btn",
    });
    button.type = "button";
    setIcon(
      button.createSpan({ cls: "axonite-projects-gantt-project-icon" }),
      projectIconId(this.projectName),
    );
    button.createSpan({
      cls: "axonite-projects-gantt-project-name",
      text: this.projectName.length > 0 ? this.projectName : "Проект",
    });
    setIcon(button.createSpan({ cls: "axonite-projects-gantt-project-chevron" }), "chevron-down");
    setTooltip(button, "Переключить проект");
    button.setAttribute("aria-haspopup", "menu");
    button.addEventListener("click", () => this.openProjectMenu(button));
  }

  /** The projects menu under the switcher button; the current project is checked. */
  private openProjectMenu(anchor: HTMLElement): void {
    let projects: string[];
    try {
      projects = this.repository.buildTree().projects.map((project) => project.name);
    } catch (error) {
      if (!(error instanceof RootFolderMissingError)) throw error;
      projects = [];
    }
    const menu = new Menu();
    // Force the DOM menu: the native macOS menu can't render custom Lucide icons.
    menu.setUseNativeMenu(false);
    if (projects.length === 0) {
      menu.addItem((item) => item.setTitle("Проектов пока нет").setDisabled(true));
    }
    for (const project of projects) {
      menu.addItem((item) =>
        item
          .setTitle(project)
          .setIcon(projectIconId(project))
          .setChecked(project === this.projectName)
          .onClick(() => void this.switchProject(project)),
      );
    }
    const rect = anchor.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
  }

  /**
   * Re-targets this tab to `project` through the leaf's view state — the same path a
   * workspace restore takes — so {@link setState} swaps the chart, restores that
   * project's zoom / filter / column width and refreshes the tab title.
   */
  private async switchProject(project: string): Promise<void> {
    if (project === this.projectName) return;
    await this.leaf.setViewState({
      type: PROJECT_GANTT_VIEW_TYPE,
      active: true,
      state: { project } satisfies ProjectGanttViewState,
    });
  }

  /**
   * Brings the row of the stream at `path` into view and flashes it — the landing of
   * the «Показать на Ганте» jump from a stream note. Works whenever it is called: if
   * the chart is not drawn yet the request waits for the next {@link renderChart};
   * if the stream is hidden by the streams filter or folded away with its section,
   * the filter is cleared and the section unfolded first, so the row exists to land
   * on. Nothing happens for a path that is not a stream of this project.
   */
  focusStream(path: string): void {
    this.pendingFocus = path;
    if (this.rowEls.size > 0 || this.allRows.length > 0) this.applyPendingFocus();
  }

  /**
   * Consumes {@link pendingFocus}: scrolls the row into the viewport vertically (past
   * the sticky timeline header), scrolls its bar into the timeline horizontally when
   * it is scheduled but off-screen, and runs the flash animation on the name cell.
   * Deferred a frame so a leaf that was just revealed has its real size — during
   * `setViewState` the chart may still measure zero.
   */
  private applyPendingFocus(): void {
    const path = this.pendingFocus;
    if (path === null) return;
    if (!this.rowEls.has(path)) {
      // Not drawn: hidden by the streams filter, folded away with its section, or
      // simply not a stream of this project. Whatever hides it is lifted and the
      // redraw comes back here; the last case gives up.
      const row = this.allRows.find((candidate) => candidate.path === path);
      let revealed = false;
      if (row && isStreamsFilterActive(this.state.filter) && !this.passesFilter(row)) {
        this.state.filter = cloneStreamsFilter(EMPTY_STREAMS_FILTER);
        revealed = true;
      }
      if (row && this.state.groupBy === "priority" && this.foldedSections().has(row.priority)) {
        this.state.collapsed = toggleCollapsedSection(
          this.state.collapsed,
          this.state.groupBy,
          row.priority,
        );
        revealed = true;
      }
      const parent = row ? this.tree.parentOf.get(row.path) : undefined;
      if (parent !== undefined && this.state.collapsedParents.includes(parent)) {
        this.state.collapsedParents = toggleCollapsedParent(this.state.collapsedParents, parent);
        revealed = true;
      }
      if (revealed) {
        this.saveViewState();
        this.rebuild();
        return;
      }
      this.pendingFocus = null;
      return;
    }
    this.pendingFocus = null;
    requestAnimationFrame(() => {
      const els = this.rowEls.get(path);
      if (!els || !els.label.isConnected) return;
      this.scrollRowIntoView(els, this.bars.get(path) ?? null);
      flashElement(els.label);
    });
  }

  /**
   * Scrolls the chart so `els`' row is fully visible below the sticky header (a
   * quarter of the viewport down when it was off-screen), and, when the row has a
   * bar that is entirely outside the visible timeline, so the bar's start sits a
   * quarter of the way into the timeline. Rows and bars already in view stay put.
   */
  private scrollRowIntoView(els: RowEls, bar: Bar | null): void {
    const scroll = this.scrollEl;
    const chart = this.chartEl;
    if (!scroll || !chart || !this.lastView) return;
    const header = chart.querySelector<HTMLElement>(".axonite-projects-gantt-head");
    // The band the row must clear: the timeline header, the pinned sprints section and
    // the group heading that hangs under them while grouping is on.
    const sprints = chart.querySelector<HTMLElement>(".axonite-projects-gantt-section.is-sprints");
    const headerHeight =
      (header?.offsetHeight ?? 0) +
      (sprints?.offsetHeight ?? 0) +
      (this.state.groupBy === "priority" ? GROUP_HEIGHT : 0);
    const rowTop = els.label.offsetTop;
    const rowBottom = rowTop + els.label.offsetHeight;
    const viewTop = scroll.scrollTop + headerHeight;
    const viewBottom = scroll.scrollTop + scroll.clientHeight;
    let top = scroll.scrollTop;
    if (rowTop < viewTop || rowBottom > viewBottom) {
      const viewport = Math.max(scroll.clientHeight - headerHeight, ROW_HEIGHT);
      top = Math.max(0, rowTop - headerHeight - viewport / 4);
    }

    let left = scroll.scrollLeft;
    if (bar) {
      const { range, dayWidth } = this.lastView;
      const labelWidth = this.state.labelWidth;
      // Timeline px are measured from the timeline's origin, which sits `labelWidth`
      // into the scroll content (the sticky names column covers that much of the viewport).
      const barLeft = (bar.start - range.start) * dayWidth;
      const barRight = (bar.end + 1 - range.start) * dayWidth;
      const visibleLeft = scroll.scrollLeft;
      const visibleRight = scroll.scrollLeft + Math.max(scroll.clientWidth - labelWidth, 0);
      if (barRight <= visibleLeft || barLeft >= visibleRight) {
        const viewport = Math.max(scroll.clientWidth - labelWidth, 240);
        left = Math.max(0, barLeft - viewport / 4);
      }
    }
    if (top !== scroll.scrollTop || left !== scroll.scrollLeft) {
      scroll.scrollTo({ top, left, behavior: "smooth" });
    }
  }

  /** Switches the zoom, keeping the day at the left edge where it was. */
  private setScale(scale: GanttScale): void {
    if (scale === this.state.scale) return;
    this.state.scale = scale;
    this.saveViewState();
    this.rebuild();
  }

  /**
   * The sections folded under the current grouping, as section keys. A set left from
   * another grouping is dropped here (see {@link rebaseCollapsedSections}) — and the
   * drop is written back, so a stale set does not linger in `data.json`.
   */
  private foldedSections(): Set<string> {
    const collapsed = rebaseCollapsedSections(this.state.collapsed, this.state.groupBy);
    if (collapsed !== this.state.collapsed) {
      this.state.collapsed = collapsed;
      this.saveViewState();
    }
    return new Set(collapsed.keys);
  }

  /** Whether `row` passes the streams filter as the chart applies it ({@link applyGanttFilter}). */
  private passesFilter(row: StreamRow): boolean {
    return applyGanttFilter(this.allRows, this.tree, this.state.filter).some(
      (candidate) => candidate.path === row.path,
    );
  }

  /** The parents whose children are folded away, as vault paths. */
  private foldedParents(): Set<string> {
    return new Set(this.state.collapsedParents);
  }

  /** The children of `path` that pass the current filter, in display order. */
  private visibleChildrenOf(path: string): StreamRow[] {
    const children = this.tree.childrenOf.get(path);
    if (!children) return [];
    const byPath = new Map(this.visibleRows.map((row) => [row.path, row]));
    return children
      .map((child) => byPath.get(child))
      .filter((row): row is StreamRow => row !== undefined);
  }

  /**
   * Folds a parent's children away, or brings them back. The state is written first,
   * as for a section, but the rows are then added and removed **in place** rather than
   * through a redraw: `renderChart` empties the scroller, and a fold that throws the
   * vertical scroll position away is worse than one that does not animate.
   *
   * It cannot animate either way: a row can never be shorter than the section grid's
   * `grid-auto-rows` minimum, and giving a subtree a grid of its own would break the
   * sticky group heading that sections exist for. Only the chevron turns.
   */
  private toggleParent(path: string): void {
    const collapsing = !this.state.collapsedParents.includes(path);
    this.state.collapsedParents = toggleCollapsedParent(this.state.collapsedParents, path);
    this.saveViewState();
    const els = this.rowEls.get(path);
    const section = els?.label.parentElement;
    const view = this.lastView;
    if (!els || !section || !view) {
      this.renderChart();
      return;
    }
    els.label.toggleClass("is-collapsed", collapsing);
    const chevron = els.label.querySelector<HTMLElement>(".axonite-projects-gantt-row-chevron");
    if (chevron) setTooltip(chevron, collapsing ? "Развернуть подстримы" : "Свернуть подстримы");

    // The separator under the parent follows the fold: faded inside the open group,
    // full when the group is shut.
    els.label.toggleClass("is-group-inner", !collapsing);
    els.track.toggleClass("is-group-inner", !collapsing);
    const children = this.visibleChildrenOf(path);
    if (collapsing) {
      for (const child of children) {
        const childEls = this.rowEls.get(child.path);
        childEls?.label.remove();
        childEls?.track.remove();
        this.rowEls.delete(child.path);
      }
    } else {
      // Rendered detached, then moved in under the parent: `renderRow` appends, and the
      // rows have to land in their own section's grid right after their parent's track.
      const holder = document.createElement("div");
      const now = new Date();
      children.forEach((child, index) => {
        this.renderRow(
          holder,
          {
            row: child,
            depth: 1,
            hasChildren: false,
            collapsed: false,
            lastChild: index === children.length - 1,
          },
          view.range,
          view.dayWidth,
          now,
        );
      });
      const anchor = els.track.nextSibling;
      while (holder.firstChild) section.insertBefore(holder.firstChild, anchor);
      // Drawn detached, the children's titles could not be centered yet.
      this.layoutBarLabels();
    }
    this.layoutEnvelope(path);
    // The arrows are one layer over the whole chart; the rows below just moved.
    this.layoutDependencies(this.bars);
  }

  /**
   * (Re)draws the envelope of the parent at `path`: a translucent block in its status
   * colour hanging from its bar over the rows of its visible children (and the draft
   * row, while one is open under it), with the bar's dense left edge running the whole
   * height. Together with the bar on top — an ordinary, opaque stream bar — the group
   * reads as one figure, and a child sticking out of it is the overflow, drawn at full
   * size. Passive: the children's tracks underneath keep their own gestures. Wanted only
   * for an unfolded parent with a bar and something under it; removed otherwise.
   */
  private layoutEnvelope(path: string): void {
    const els = this.rowEls.get(path);
    const row = this.rowByPath.get(path);
    if (!els || !row) return;
    const draftRows = this.draft?.parentPath === path && this.draft.label.isConnected ? 1 : 0;
    const rows = this.visibleChildrenOf(path).length + draftRows;
    const folded = this.state.collapsedParents.includes(path);
    if (!els.bar || folded || rows === 0) {
      els.envelope?.remove();
      els.envelope = null;
      return;
    }
    if (!els.envelope) {
      const envelope = document.createElement("div");
      envelope.addClass("axonite-projects-gantt-envelope");
      envelope.style.setProperty("--axonite-gantt-bar-color", STREAM_STATUS_COLORS[row.status]);
      envelope.style.left = els.bar.style.left;
      envelope.style.width = els.bar.style.width;
      // Before the bar: the two are siblings at the same stacking level, so DOM order
      // is what keeps the bar on top.
      els.track.insertBefore(envelope, els.bar);
      els.envelope = envelope;
    }
    els.envelope.style.setProperty("--axonite-gantt-envelope-rows", String(rows));
  }

  /**
   * Opens the inline draft row a new stream is named in: a row whose name cell is a
   * text field. With `parentPath` it is a substream, under the parent's last visible
   * child (or right under the parent); with `null` a top-level stream of the project,
   * at the top of the list (the corner's «+»). Enter creates the note, Escape drops the
   * row; leaving the field with a name commits it, leaving it empty drops it. No
   * modal, no dates, no links: the stream appears where the eye already is, and the
   * rest is the row's own menu. One draft at a time — asking again refocuses it. A
   * folded parent is unfolded first.
   */
  private beginDraft(parentPath: string | null): void {
    if (this.draft || this.rename) {
      this.focusPendingInput();
      return;
    }
    const label = document.createElement("div");
    label.addClass("axonite-projects-gantt-label", "is-draft");
    const track = document.createElement("div");
    track.addClass("axonite-projects-gantt-track", "is-draft");
    let input: HTMLInputElement;
    let fadedCells: HTMLElement[] = [];

    if (parentPath === null) {
      // The top of the first unfolded section — under its heading when grouped: the new
      // stream's own place is known only once its note exists; the redraw moves it there.
      const sections = Array.from(
        this.chartEl?.querySelectorAll<HTMLElement>(".axonite-projects-gantt-section") ?? [],
      );
      const headingOf = (el: HTMLElement): HTMLElement | null =>
        el.querySelector<HTMLElement>(":scope > .axonite-projects-gantt-group");
      const section =
        sections.find((el) => !headingOf(el)?.hasClass("is-collapsed")) ?? sections[0];
      if (!section) return;
      const heading = headingOf(section);
      label.createSpan({ cls: "axonite-projects-gantt-row-chevron is-empty" });
      input = label.createEl("input", { cls: "axonite-projects-gantt-draft-input" });
      input.placeholder = "Название стрима";
      section.insertBefore(label, heading ? heading.nextSibling : section.firstChild);
      section.insertBefore(track, label.nextSibling);
    } else {
      if (this.rowEls.has(parentPath) && this.state.collapsedParents.includes(parentPath)) {
        this.toggleParent(parentPath);
      }
      const parentEls = this.rowEls.get(parentPath);
      const children = parentEls ? this.visibleChildrenOf(parentPath) : [];
      const last =
        children.length > 0 ? this.rowEls.get(children[children.length - 1].path) : undefined;
      const anchor = last ?? parentEls;
      const section = anchor?.track.parentElement;
      if (!anchor || !section) return;
      const parentRow = this.rowByPath.get(parentPath);

      // Another stream's name dropped on the draft nests it under the same parent, as a
      // drop on a sibling would; without a path the cell would read as the unnest zone.
      label.dataset.path = parentPath;
      if (parentRow) label.style.boxShadow = `inset 5px 0 0 0 ${parentRow.kindColor}`;
      label.addClass("is-child");
      track.addClass("is-child");
      label.createSpan({ cls: "axonite-projects-gantt-lane" });
      input = label.createEl("input", { cls: "axonite-projects-gantt-draft-input" });
      input.placeholder = "Название подстрима";

      // The draft is the last child now: the row above it — the previous last child, or
      // a parent that had no children yet — is inside the group, so its separator fades.
      fadedCells = [anchor.label, anchor.track].filter((cell) => !cell.hasClass("is-group-inner"));
      for (const cell of fadedCells) cell.addClass("is-group-inner");
      section.insertBefore(label, anchor.track.nextSibling);
      section.insertBefore(track, label.nextSibling);
    }
    input.type = "text";

    // The name cell's own gestures — nest drag, open on click, the menu — stay out.
    for (const type of ["pointerdown", "click", "contextmenu"] as const) {
      label.addEventListener(type, (event) => {
        event.stopPropagation();
        if (type === "contextmenu") event.preventDefault();
      });
    }
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        void this.commitDraft();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.cancelDraft();
      }
    });
    input.addEventListener("blur", () => {
      // Disabling the field for the commit blurs it too; only a blur mid-typing counts.
      if (this.draft?.input !== input || this.draft.phase !== "editing") return;
      if (input.value.trim()) void this.commitDraft();
      else this.cancelDraft();
    });

    this.draft = {
      phase: "editing",
      parentPath,
      label,
      track,
      input,
      fadedCells,
      awaitingPath: null,
      timer: null,
    };
    if (parentPath !== null) this.layoutEnvelope(parentPath);
    // The arrows are one layer over the whole chart; the rows below just moved.
    this.layoutDependencies(this.bars);
    window.setTimeout(() => input.focus(), 0);
  }

  /**
   * Creates the note the draft names. On failure (reported by the plugin) the field is
   * handed back with its text. On success the draft stays in place, disabled, until the
   * redraw that has the new stream among its rows (see {@link refreshHeld}) replaces it
   * with the real row and lands the focus flash on it — {@link pendingFocus} is set
   * directly, since `focusStream` would try at once and give up on a row not yet drawn.
   * Should that redraw never come, {@link DRAFT_AWAIT_MS} later the draft goes anyway.
   */
  private async commitDraft(): Promise<void> {
    const draft = this.draft;
    if (!draft || draft.phase !== "editing") return;
    const title = draft.input.value.trim();
    if (!title) {
      this.cancelDraft();
      return;
    }
    draft.phase = "committing";
    draft.input.disabled = true;
    draft.label.addClass("is-busy");
    const path =
      draft.parentPath === null
        ? await this.createStream(this.projectName, title)
        : await this.createSubstream(draft.parentPath, title);
    if (this.draft !== draft) return;
    if (path === null) {
      draft.phase = "editing";
      draft.input.disabled = false;
      draft.label.removeClass("is-busy");
      draft.input.focus();
      return;
    }
    draft.phase = "awaiting";
    draft.awaitingPath = path;
    this.pendingFocus = path;
    draft.timer = window.setTimeout(() => {
      if (this.draft !== draft) return;
      this.removeDraftDom(draft);
      this.draft = null;
      this.refreshPending = true;
      this.flushRefresh();
    }, DRAFT_AWAIT_MS);
    this.flushRefresh();
  }

  /** Drops the draft row without creating anything (see {@link beginDraft}). */
  private cancelDraft(): void {
    const draft = this.draft;
    if (!draft) return;
    this.draft = null;
    this.removeDraftDom(draft);
    this.layoutDependencies(this.bars);
    this.flushRefresh();
  }

  /** Takes the draft's row out of the grid, giving the rows above it their separators back. */
  private removeDraftDom(draft: GanttDraft): void {
    if (draft.timer !== null) window.clearTimeout(draft.timer);
    draft.label.remove();
    draft.track.remove();
    for (const cell of draft.fadedCells) cell.removeClass("is-group-inner");
    if (draft.parentPath !== null) this.layoutEnvelope(draft.parentPath);
  }

  /** Forgets the draft once a redraw has taken its row away with the scroller's contents. */
  private dropDraftState(): void {
    for (const pending of [this.draft, this.rename]) {
      if (pending?.timer != null) window.clearTimeout(pending.timer);
    }
    this.draft = null;
    this.rename = null;
  }

  /** One name field at a time: puts the caret back into the draft's or the rename's. */
  private focusPendingInput(): void {
    const pending = this.draft ?? this.rename;
    if (pending?.phase === "editing") pending.input.focus();
  }

  // --- Rename -------------------------------------------------------------------------

  /**
   * Turns the row's name into a text field holding the current title (from the row's
   * context menu). Enter renames — note, folder and frontmatter, see
   * `ProjectsRepository.renameStream` — Escape or an unchanged value puts the name back.
   * The cell keeps its bar and its gestures; only the field swallows them.
   */
  private beginRename(row: StreamRow): void {
    if (this.draft || this.rename) {
      this.focusPendingInput();
      return;
    }
    const els = this.rowEls.get(row.path);
    const titleSpan = els?.label.querySelector<HTMLElement>(".axonite-projects-streams-name");
    if (!els || !titleSpan) return;
    const label = els.label;
    label.addClass("is-renaming");
    const input = document.createElement("input");
    input.addClass("axonite-projects-gantt-draft-input");
    input.type = "text";
    input.value = row.title;
    titleSpan.style.display = "none";
    titleSpan.insertAdjacentElement("afterend", input);

    for (const type of ["pointerdown", "click", "contextmenu"] as const) {
      input.addEventListener(type, (event) => event.stopPropagation());
    }
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        void this.commitRename();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.cancelRename();
      }
    });
    input.addEventListener("blur", () => {
      if (this.rename?.input !== input || this.rename.phase !== "editing") return;
      const value = input.value.trim();
      if (value && value !== row.title) void this.commitRename();
      else this.cancelRename();
    });

    this.rename = {
      phase: "editing",
      path: row.path,
      label,
      titleSpan,
      input,
      awaitingPath: null,
      timer: null,
    };
    window.setTimeout(() => {
      input.focus();
      input.select();
    }, 0);
  }

  /**
   * Writes the new name. The plugin's refresh is held for the whole batch of writes
   * (`committing`, as for dates), then — when the note moved — until the rows carry the
   * new path, so the edited cell is replaced by the row it became and flashed there;
   * `DRAFT_AWAIT_MS` is the way out should that redraw never come. Paths the view keeps
   * (folded parents, a pending focus) are rebased through the moves.
   */
  private async commitRename(): Promise<void> {
    const rename = this.rename;
    if (!rename || rename.phase !== "editing") return;
    const title = rename.input.value.trim();
    const current = this.rowByPath.get(rename.path)?.title;
    if (!title || title === current) {
      this.cancelRename();
      return;
    }
    rename.phase = "committing";
    rename.input.disabled = true;
    rename.label.addClass("is-busy");
    this.committing = true;
    let result: StreamRenameResult | null;
    try {
      result = await this.renameStream(rename.path, title);
    } finally {
      this.committing = false;
    }
    if (this.rename !== rename) return;
    if (result === null) {
      rename.phase = "editing";
      rename.input.disabled = false;
      rename.label.removeClass("is-busy");
      rename.input.focus();
      return;
    }
    const remapped = remapRenamedPaths(this.state.collapsedParents, result.moved);
    if (remapped !== this.state.collapsedParents) {
      this.state.collapsedParents = [...remapped];
      this.saveViewState();
    }
    if (this.pendingFocus !== null) {
      this.pendingFocus =
        result.moved.find((move) => move.from === this.pendingFocus)?.to ?? this.pendingFocus;
    }
    if (result.path === rename.path) {
      // Only the title changed: the row stays where it is, the redraw relabels it.
      this.rename = null;
      this.removeRenameDom(rename);
      this.refreshPending = true;
      this.flushRefresh();
      return;
    }
    rename.phase = "awaiting";
    rename.awaitingPath = result.path;
    this.pendingFocus = result.path;
    rename.timer = window.setTimeout(() => {
      if (this.rename !== rename) return;
      this.rename = null;
      this.removeRenameDom(rename);
      this.refreshPending = true;
      this.flushRefresh();
    }, DRAFT_AWAIT_MS);
    this.refreshPending = true;
    this.flushRefresh();
  }

  /** Puts the name back without writing anything (see {@link beginRename}). */
  private cancelRename(): void {
    const rename = this.rename;
    if (!rename) return;
    this.rename = null;
    this.removeRenameDom(rename);
    this.flushRefresh();
  }

  /** Takes the field out of the cell and shows the title span again. */
  private removeRenameDom(rename: GanttRename): void {
    if (rename.timer !== null) window.clearTimeout(rename.timer);
    rename.input.remove();
    rename.titleSpan.style.display = "";
    rename.label.removeClass("is-renaming", "is-busy");
  }

  /**
   * Folds a section, or unfolds a folded one: the state is written first (so a redraw
   * arriving mid-way lands on the new state), then the section slides shut — or its
   * rows are drawn and it slides open. The fold is remembered per project like the
   * zoom and the filter are. Without the drawn section to animate — the chart has not
   * been built yet — the toggle simply redraws.
   */
  private toggleSection(key: string): void {
    const closing = !this.foldedSections().has(key);
    this.state.collapsed = toggleCollapsedSection(this.state.collapsed, this.state.groupBy, key);
    this.saveViewState();
    const els = this.sectionEls.get(key);
    const view = this.lastView;
    if (!els || !view) {
      this.renderChart();
      return;
    }
    els.header.toggleClass("is-collapsed", closing);
    els.header.setAttribute("aria-expanded", String(!closing));
    setTooltip(els.caption, closing ? "Развернуть группу" : "Свернуть группу");
    const from = closing ? els.section.offsetHeight : els.header.offsetHeight;
    // The rows are still there when this unfold interrupts a fold that has not landed
    // yet — drawing them again would double the section.
    const drawn = els.section.querySelector(".axonite-projects-gantt-label") !== null;
    if (!closing && !drawn) {
      const now = new Date();
      // Re-flattened rather than replayed: a subtree inside this section may have been
      // folded since it was last drawn, and it must come back folded.
      const nodes = flattenGanttTree(els.rows, this.tree, this.foldedParents());
      for (const node of nodes) this.renderRow(els.section, node, view.range, view.dayWidth, now);
      this.layoutBarLabels();
    }
    const to = closing ? els.header.offsetHeight : els.section.offsetHeight;
    this.animateFold(els, from, to, closing);
  }

  /**
   * Slides a section between `from` and `to` pixels: the height is animated in CSS and
   * the rows that no longer fit are clipped for the duration (see `styles.css`). A
   * fold drops its rows once the section is shut — leaving them in would keep them in
   * {@link rowEls}, where the dependency arrows would find them. The arrows are one
   * layer over the whole chart and cannot follow rows being clipped away, so they are
   * hidden while the section moves and redrawn when it lands. A click landing mid-fold
   * supersedes the fold running: it takes over from the height reached so far, and the
   * superseded one is dropped so that only the last click decides how the section ends.
   */
  private animateFold(els: SectionEls, from: number, to: number, closing: boolean): void {
    const { section } = els;
    els.cancelFold?.();
    this.depsLayer?.classList.add("is-folding");
    section.addClass("is-folding");
    section.style.height = `${from}px`;
    // Force a style flush, so the transition starts from `from` instead of jumping.
    void section.offsetHeight;
    section.style.height = `${to}px`;
    const cancel = (): void => {
      section.removeEventListener("transitionend", done);
      window.clearTimeout(timer);
      els.cancelFold = null;
    };
    const done = (event?: TransitionEvent): void => {
      // The chevron's rotation bubbles up here too; only the section's own height ends the fold.
      if (event && (event.target !== section || event.propertyName !== "height")) return;
      cancel();
      if (!section.isConnected) return;
      section.removeClass("is-folding");
      section.style.height = "";
      if (closing) this.dropSectionRows(els);
      this.depsLayer?.classList.remove("is-folding");
      this.layoutDependencies(this.bars);
    };
    const timer = window.setTimeout(done, FOLD_FALLBACK_MS);
    section.addEventListener("transitionend", done);
    els.cancelFold = cancel;
  }

  /** Takes a shut section's rows out of the chart and out of the row index. */
  private dropSectionRows(els: SectionEls): void {
    for (const row of els.rows) this.rowEls.delete(row.path);
    while (els.section.lastElementChild && els.section.lastElementChild !== els.header) {
      els.section.lastElementChild.remove();
    }
  }

  /** Toggles the priority grouping, keeping the day at the left edge where it was. */
  private toggleGrouping(): void {
    this.state.groupBy = this.state.groupBy === "priority" ? "none" : "priority";
    this.saveViewState();
    this.rebuild();
  }

  // --- Chart ------------------------------------------------------------------------

  /**
   * Redraws the chart: collects the project's rows, lays the timeline out for the
   * current scale and draws the header rows, the grid overlay, and one row per stream.
   * The scroll position is carried over in day terms — `leftEdgeDay`, read off the
   * current container by default (see {@link lastView}) — so a redraw after a drop, a
   * zoom change or a toggle keeps the same day at the left edge.
   */
  private renderChart(leftEdgeDay: number | null = this.leftEdgeDay()): void {
    const scroll = this.scrollEl;
    if (!scroll) return;
    this.refreshPending = false;
    // The vertical position is carried over explicitly: emptying the scroller lets the
    // browser clamp `scrollTop` to the momentarily shorter content as soon as anything
    // mid-build forces a layout, which reads as a jump on a mere refresh.
    const top = scroll.scrollTop;
    scroll.empty();
    // The draft row (if any) just went with the scroller's contents: either its stream
    // is among the rows now, or the chart changed under it (zoom, filter, grouping).
    this.dropDraftState();

    let rows: StreamRow[] | null;
    try {
      rows = this.collectRows();
    } catch (error) {
      if (error instanceof RootFolderMissingError) {
        this.renderHint(scroll, `Axonite Projects: ${error.message}`);
      } else {
        console.error("Axonite Projects: не удалось собрать стримы", error);
        this.renderHint(
          scroll,
          "Axonite Projects: не удалось собрать стримы. Подробности в консоли.",
        );
      }
      return;
    }
    if (rows === null) {
      this.renderHint(scroll, `Проект «${this.projectName}» не найден.`);
      return;
    }
    if (rows.length === 0) {
      this.renderHint(scroll, "Стримов пока нет.");
      return;
    }
    this.allRows = rows;
    this.closeHealth?.();
    this.computeHealth();
    this.loadCapacities();
    // Fold keys persisted before the vault path became the identity are basenames;
    // rewrite them once the rows they meant are known.
    const migrated = migrateCollapsedParents(this.state.collapsedParents, rows);
    if (migrated.join("\n") !== this.state.collapsedParents.join("\n")) {
      this.state.collapsedParents = migrated;
      this.saveViewState();
    }
    this.rowByPath = new Map(rows.map((row) => [row.path, row]));
    this.deps = collectDependencies(rows);
    this.tree = buildGanttTree(rows);
    this.bars = new Map();
    for (const row of rows) {
      const bar = barOfRow(row);
      if (bar) this.bars.set(row.path, bar);
    }
    this.rowEls = new Map();
    this.sectionEls = new Map();
    this.depsLayer = null;
    this.chartEl = null;

    const visible = applyGanttFilter(rows, this.tree, this.state.filter);
    this.visibleRows = visible;
    if (visible.length === 0) {
      this.renderHint(scroll, "Нет стримов, удовлетворяющих условиям.");
      return;
    }

    const today = todayDayIndex();
    const now = new Date();
    // A forecast's tail past a deadline widens the chart to its finish (a year at most).
    const finishes = visible.flatMap((row) => {
      const finish = this.health.get(row.path)?.lateFinish;
      return finish === undefined ? [] : [Math.min(finish, today + FORECAST_TAIL_MAX)];
    });
    const range = computeGanttRange(visible, today, finishes);
    const { dayWidth, unit } = GANTT_SCALE_DEFS[this.state.scale];
    const timelineWidth = (range.end - range.start) * dayWidth;

    const chart = scroll.createDiv({ cls: "axonite-projects-gantt" });
    chart.style.setProperty("--axonite-gantt-day", `${dayWidth}px`);
    chart.style.setProperty("--axonite-gantt-row", `${ROW_HEIGHT}px`);
    chart.style.setProperty("--axonite-gantt-subrow", `${SUBROW_HEIGHT}px`);
    chart.style.setProperty("--axonite-gantt-group-h", `${GROUP_HEIGHT}px`);
    chart.style.setProperty("--axonite-gantt-timeline", `${timelineWidth}px`);
    this.applyLabelWidth(chart);

    this.dayHover = emptyDayHover();
    this.nowMark = { day: today, start: range.start, dayWidth, lines: [] };
    this.gridEl = this.renderGridOverlay(chart, range, unit, today, timelineWidth);
    this.sprintBandEl = null;
    this.renderTimelineHeader(chart, range, unit);
    // One grid per section (see `styles.css`): the rows of a group are laid out inside
    // their own grid, which is what lets the section's heading stick within it. The
    // class hands the fade below the sticky band over to the headings (CSS hook only).
    const grouped = this.state.groupBy === "priority";
    chart.toggleClass("is-grouped", grouped);
    chart.toggleClass("has-sprints", this.teams.length + this.periodTracks.length > 0);
    this.renderSprintsSection(chart, range, unit, today, timelineWidth);
    this.renderAbsencesSection(chart, range);
    const foldedParents = this.foldedParents();
    if (grouped) {
      const folded = this.foldedSections();
      for (const group of groupGanttTreeByPriority(visible, this.tree, foldedParents)) {
        const section = chart.createDiv({ cls: "axonite-projects-gantt-section is-streams" });
        const closed = folded.has(group.priority);
        const { header, caption } = this.renderGroupHeader(section, group.priority, closed);
        this.sectionEls.set(group.priority, {
          section,
          header,
          caption,
          rows: group.rows,
          cancelFold: null,
        });
        // A folded section is just its heading: leaving the rows out keeps them out of
        // `rowEls`, so the dependency arrows touching them are skipped as well.
        if (closed) continue;
        for (const node of group.nodes) this.renderRow(section, node, range, dayWidth, now);
      }
    } else {
      const section = chart.createDiv({ cls: "axonite-projects-gantt-section is-streams" });
      for (const node of flattenGanttTree(visible, this.tree, foldedParents)) {
        this.renderRow(section, node, range, dayWidth, now);
      }
    }
    this.renderDependencyLayer(chart, timelineWidth);
    // A link port shows while the pointer is within `LINK_RADIUS` of its bar's right
    // end — a full circle, over neighbouring rows too, which is why the chart listens
    // rather than each track (see `wakeLinkPorts`).
    chart.addEventListener("pointermove", (event) => {
      this.wakeLinkPorts(event);
      this.showHoverDay(event);
    });
    chart.addEventListener("pointerleave", () => {
      this.wakeLinkPorts(null);
      this.showHoverDay(null);
    });
    this.renderLabelResizer(chart);

    this.lastView = { range, dayWidth };
    this.layoutDependencies(this.bars);
    if (leftEdgeDay === null) this.scrollToToday(false);
    else scroll.scrollLeft = (leftEdgeDay - range.start) * dayWidth;
    scroll.scrollTop = top;
    this.layoutResizer();
    this.layoutBarLabels();
    // A fold, a new row or a resized leaf changes what is out of sight without a scroll.
    this.fadesObserver?.disconnect();
    this.fadesObserver = new ResizeObserver(() => this.updateFades());
    this.fadesObserver.observe(scroll);
    this.fadesObserver.observe(chart);
    this.updateFades();
    this.applyFollowChange();
    this.applyPendingFocus();
  }

  /**
   * Shows a fade only where something is hidden behind it (`is-clipped-*` on the frame,
   * see `styles.css`): at the top once rows have scrolled under the header band, at the
   * names column once the timeline has scrolled sideways, at the right and bottom
   * edges while there is more to scroll to. A group heading draws its own top fade
   * while it is stuck — moved off the top of its section — and then the header's is
   * left out, so it does not lie over the heading.
   */
  private updateFades(): void {
    const scroll = this.scrollEl;
    const frame = scroll?.parentElement;
    if (!scroll || !frame) return;
    const { scrollTop, scrollLeft, scrollWidth, scrollHeight, clientWidth, clientHeight } = scroll;
    let stuck = false;
    for (const heading of Array.from(
      scroll.querySelectorAll<HTMLElement>(".axonite-projects-gantt-group"),
    )) {
      const section = heading.parentElement;
      const isStuck =
        section !== null &&
        heading.getBoundingClientRect().top - section.getBoundingClientRect().top > 0.5;
      heading.toggleClass("is-stuck", isStuck);
      stuck ||= isStuck;
    }
    frame.toggleClass("is-clipped-top", scrollTop > 0 && !stuck);
    frame.toggleClass("is-clipped-left", scrollLeft > 0);
    frame.toggleClass("is-clipped-right", scrollLeft + clientWidth < scrollWidth - 1);
    frame.toggleClass("is-clipped-bottom", scrollTop + clientHeight < scrollHeight - 1);
  }

  /**
   * Starts following the row at `path` through a change of the field it is
   * grouped by (see {@link followChange}); `ready` tells the redraw that carries the
   * new value. Given up after {@link DRAFT_AWAIT_MS} — the write may have failed.
   */
  private followAfterChange(path: string, ready: (row: StreamRow) => boolean): void {
    if (this.followChange) window.clearTimeout(this.followChange.timer);
    const follow = {
      path,
      index: [...this.rowEls.keys()].indexOf(path),
      ready,
      timer: window.setTimeout(() => {
        if (this.followChange === follow) this.followChange = null;
      }, DRAFT_AWAIT_MS),
    };
    this.followChange = follow;
  }

  /**
   * Consumes {@link followChange} once the drawn rows carry the change: a row that moved
   * becomes the {@link pendingFocus}. One the streams filter now hides is let go — the
   * focus would clear the filter to show it, undoing a choice the user made.
   */
  private applyFollowChange(): void {
    const follow = this.followChange;
    if (!follow) return;
    const row = this.rowByPath.get(follow.path);
    if (!row) return;
    if (!follow.ready(row)) return;
    window.clearTimeout(follow.timer);
    this.followChange = null;
    if (!this.passesFilter(row)) return;
    if ([...this.rowEls.keys()].indexOf(follow.path) !== follow.index) {
      this.pendingFocus = follow.path;
    }
  }

  /** The (fractional) day index at the timeline's left edge, or `null` before the first draw. */
  private leftEdgeDay(): number | null {
    const scroll = this.scrollEl;
    if (!scroll || !this.lastView) return null;
    return this.lastView.range.start + scroll.scrollLeft / this.lastView.dayWidth;
  }

  /** Scrolls so today sits a quarter of the way into the visible timeline. */
  private scrollToToday(smooth: boolean): void {
    const scroll = this.scrollEl;
    if (!scroll || !this.lastView) return;
    const { range, dayWidth } = this.lastView;
    // The label column is sticky, so the timeline's visible width is what is left of
    // the viewport; a not-yet-laid-out leaf (opened in the background) reports 0.
    const viewport = Math.max(scroll.clientWidth - this.state.labelWidth, 240);
    const left = (todayDayIndex() - range.start) * dayWidth - viewport / 4;
    scroll.scrollTo({ left: Math.max(0, left), behavior: smooth ? "smooth" : "auto" });
  }

  /**
   * The decoration behind the rows, in one absolutely positioned layer spanning the
   * timeline: days-off shading (weekends and the project's holidays), a bold line per sprint boundary, a thin one per week and
   * month, a faint one per day (on the day scale) and — unless `withNow` is off — the
   * «now» line. One layer instead of per-row backgrounds keeps the rows plain.
   */
  private renderGridOverlay(
    chart: HTMLElement,
    range: GanttRange,
    unit: "day" | "week",
    today: number,
    timelineWidth: number,
    withNow = true,
  ): HTMLElement {
    const overlay = chart.createDiv({ cls: "axonite-projects-gantt-grid" });
    overlay.style.width = `${timelineWidth}px`;
    // Every copy of the overlay (the chart's and the pinned sprints section's) shows
    // the hovered day's column (see `showHoverDay`).
    this.dayHover.hosts.push(overlay);
    const dayWidth = GANTT_SCALE_DEFS[this.state.scale].dayWidth;
    const x = (day: number): string => `${(day - range.start) * dayWidth}px`;

    // Days off first, so the lines draw over them.
    for (let day = range.start; day < range.end; day++) {
      if (!isDayOff(day, this.calendar)) continue;
      const shade = overlay.createDiv({ cls: "axonite-projects-gantt-weekend" });
      shade.style.left = x(day);
      shade.style.width = `${dayWidth}px`;
    }
    // The teams' sprint boundaries are the boldest lines, through every row; week and
    // month boundaries are the thin ones; on the day scale the other days get a barely
    // visible one, so the grid does not stripe the chart.
    const sprintEdges = new Set<number>();
    for (const team of this.teams) {
      for (const segment of sprintSegments(team.sprints, range)) {
        sprintEdges.add(segment.offset);
        sprintEdges.add(segment.offset + segment.days);
      }
    }
    sprintEdges.delete(0);
    sprintEdges.delete(range.end - range.start);
    for (const offset of sprintEdges) {
      const line = overlay.createDiv({ cls: "axonite-projects-gantt-line is-sprint" });
      line.style.left = x(range.start + offset);
    }
    const major = new Set<number>();
    for (const segment of [...weekSegments(range), ...monthSegments(range)]) {
      if (segment.offset !== 0 && !sprintEdges.has(segment.offset)) major.add(segment.offset);
    }
    for (const offset of major) {
      const line = overlay.createDiv({ cls: "axonite-projects-gantt-line" });
      line.style.left = x(range.start + offset);
    }
    if (unit === "day") {
      for (const segment of daySegments(range)) {
        const { offset } = segment;
        if (offset === 0 || major.has(offset) || sprintEdges.has(offset)) continue;
        const line = overlay.createDiv({ cls: "axonite-projects-gantt-line is-day" });
        line.style.left = x(range.start + offset);
      }
    }
    if (withNow && today >= range.start && today < range.end) {
      this.addNowLine(overlay.createDiv({ cls: "axonite-projects-gantt-today" }));
    }
    return overlay;
  }

  /** Registers a «now» line of the current chart and puts it at the current time. */
  private addNowLine(line: HTMLElement): void {
    if (this.nowMark === null) return;
    this.nowMark.lines.push(line);
    this.placeNowLine(line, this.nowMark);
  }

  /** Puts a «now» line at the current time within today's column. */
  private placeNowLine(
    line: HTMLElement,
    mark: { day: number; start: number; dayWidth: number },
  ): void {
    const offset = mark.day - mark.start + dayFraction();
    line.style.left = `calc(${offset * mark.dayWidth}px - var(--axonite-gantt-now-w) / 2)`;
  }

  /**
   * Moves the «now» lines along today's column; past midnight the chart is redrawn
   * instead, since the range and the line's column change.
   */
  private tickNow(): void {
    const mark = this.nowMark;
    if (mark === null) return;
    if (todayDayIndex() !== mark.day) {
      this.refresh();
      return;
    }
    for (const line of mark.lines) this.placeNowLine(line, mark);
  }

  /**
   * Marks the day under the pointer across the whole chart: a column over every row
   * (in each grid overlay) and its day in the header — the day's own cell on the day
   * scale, a pill with its date on the week-based ones (where a cell is a week). Only over the timeline: the names column and outside the range clear it.
   */
  private showHoverDay(event: PointerEvent | null): void {
    const hover = this.dayHover;
    const scroll = this.scrollEl;
    let day: number | null = null;
    if (event && scroll && this.gridEl && this.lastView) {
      const { range, dayWidth } = this.lastView;
      const namesRight = scroll.getBoundingClientRect().left + this.state.labelWidth;
      if (event.clientX >= namesRight) {
        const left = this.gridEl.getBoundingClientRect().left;
        const candidate = range.start + Math.floor((event.clientX - left) / dayWidth);
        if (candidate >= range.start && candidate < range.end) day = candidate;
      }
    }
    if (day === hover.day) return;
    for (const el of hover.marks) el.remove();
    hover.marks = [];
    if (hover.day !== null) hover.cells.get(hover.day)?.removeClass("is-hover-day");
    hover.day = day;
    if (day === null || !this.lastView) return;
    const offset = day - this.lastView.range.start;
    for (const host of hover.hosts) {
      const column = host.createDiv({ cls: "axonite-projects-gantt-day-hover" });
      column.style.left = `calc(${offset} * var(--axonite-gantt-day))`;
      column.style.width = "var(--axonite-gantt-day)";
      hover.marks.push(column);
    }
    const cell = hover.cells.get(day);
    if (cell) {
      cell.addClass("is-hover-day");
    } else if (hover.units) {
      const pill = hover.units.createDiv({
        cls: "axonite-projects-gantt-header-hover",
        text: dayOfMonth(day),
      });
      pill.style.left = `calc(${offset + 0.5} * var(--axonite-gantt-day))`;
      hover.marks.push(pill);
    }
  }

  /**
   * The sticky header, in its own one-row grid above the sections: a corner cell over
   * the label column (project switcher and «+», see {@link renderCorner}), then two rows over the timeline — months on top, days or weeks
   * (per the scale) below. Today is not marked here: the «now» line runs up to the
   * bottom row (see {@link renderSprintsSection}).
   */
  private renderTimelineHeader(chart: HTMLElement, range: GanttRange, unit: "day" | "week"): void {
    const head = chart.createDiv({ cls: "axonite-projects-gantt-head" });
    this.renderCorner(head.createDiv({ cls: "axonite-projects-gantt-corner" }));
    const header = head.createDiv({ cls: "axonite-projects-gantt-header" });
    const months = header.createDiv({ cls: "axonite-projects-gantt-header-row is-months" });
    const dayWidth = GANTT_SCALE_DEFS[this.state.scale].dayWidth;
    this.monthLabels = monthSegments(range).map((segment) => ({
      el: this.renderHeaderCell(months, segment).querySelector("span") as HTMLElement,
      left: segment.offset * dayWidth,
      width: segment.days * dayWidth,
    }));
    this.layoutMonthLabels();
    const units = header.createDiv({ cls: "axonite-projects-gantt-header-row is-units" });
    for (const segment of unit === "day" ? daySegments(range) : weekSegments(range)) {
      const cell = this.renderHeaderCell(units, segment);
      const day = range.start + segment.offset;
      if (unit !== "day") continue;
      // A faint weekday before the number, in the same line — the cell keeps its size.
      cell.prepend(createSpan({ cls: "axonite-projects-gantt-weekday", text: weekdayShort(day) }));
      this.dayHover.cells.set(day, cell);
      if (isDayOff(day, this.calendar)) cell.addClass("is-weekend");
    }
    this.dayHover.units = units;
    // A day of the ruler — on any scale, the day under the pointer — is made a day off
    // or a workday for the whole project from its context menu.
    header.addEventListener("contextmenu", (event) => {
      const day = this.dayHover.day;
      if (day === null || !this.notePath) return;
      event.preventDefault();
      this.openDayMenu(day, event);
    });
  }

  /**
   * The context menu of a day in the header: flips it between a workday and a day off
   * in the project's calendar (`holidays:` / `working_days:` of the project note) — for
   * everyone, the Gantt's shading and the sprints' capacity alike.
   */
  private openDayMenu(day: number, event: MouseEvent): void {
    const off = isDayOff(day, this.calendar);
    const date = new Date(day * 86_400_000).toLocaleDateString("ru-RU", {
      weekday: "short",
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    });
    const menu = new Menu();
    menu.addItem((item) => item.setTitle(date).setIcon("calendar").setDisabled(true));
    menu.addItem((item) =>
      item
        .setTitle(off ? "Сделать рабочим днём" : "Сделать нерабочим днём")
        .setIcon(off ? "briefcase" : "party-popper")
        .onClick(async () => {
          try {
            await this.repository.setProjectCalendar(
              this.notePath,
              toggleDayOff(this.calendar, day),
            );
          } catch (error) {
            console.error("Axonite Projects: не удалось изменить календарь проекта", error);
            new Notice("Не удалось изменить календарь проекта.");
          }
        }),
    );
    menu.showAtMouseEvent(event);
  }

  /**
   * The sprints section, first in the chart whatever the grouping and pinned under the
   * timeline header: one row per team of the project («Спринты <team>»), no heading
   * and no fold — it is always there. Not part of the streams filter, the dependencies
   * or any drag.
   */
  private renderSprintsSection(
    chart: HTMLElement,
    range: GanttRange,
    unit: "day" | "week",
    today: number,
    timelineWidth: number,
  ): void {
    this.sprintsObserver?.disconnect();
    this.sprintsObserver = null;
    chart.style.removeProperty("--axonite-gantt-sprints");
    this.sprintLabels = [];
    if (this.teams.length + this.periodTracks.length === 0) return;
    const section = chart.createDiv({ cls: "axonite-projects-gantt-section is-sprints" });
    // The section is pinned under the header and opaque, so it hides the chart's grid
    // overlay — it carries its own copy. Its «now» line runs over the cells instead (they
    // are opaque and edge to edge), from the day ruler down, see `styles.css`.
    this.renderGridOverlay(section, range, unit, today, timelineWidth, false);
    this.renderSprintRows(section, range);
    if (today >= range.start && today < range.end) {
      const layer = section.createDiv({ cls: "axonite-projects-gantt-now-layer" });
      this.addNowLine(layer.createDiv({ cls: "axonite-projects-gantt-today is-pinned" }));
    }
    // The priority headings hang under the pinned section — they follow its height
    // through `--axonite-gantt-sprints`.
    this.sprintsObserver = new ResizeObserver(() => {
      chart.style.setProperty("--axonite-gantt-sprints", `${section.offsetHeight}px`);
    });
    this.sprintsObserver.observe(section);
  }

  /**
   * The rows of the sprints section, one per period track and per team, in the order
   * they were dragged into (`sprintRowOrder`, see {@link beginSprintRowDrag}); rows never
   * dragged follow it — the tracks before the teams (the coarser scale first), each by
   * title.
   */
  private renderSprintRows(section: HTMLElement, range: GanttRange): void {
    type SprintRow = { path: string; render: () => HTMLElement };
    const rows = orderSprintRows<SprintRow>(
      [
        ...this.periodTracks.map((track) => ({
          path: track.path,
          render: () => this.renderPeriodTrackRow(section, track, range),
        })),
        ...this.teams.map((team) => ({
          path: team.path,
          render: () => this.renderTeamRow(section, team, range),
        })),
      ],
      (row) => row.path,
      this.state.sprintRowOrder,
    );
    const labels = rows.map((row) => row.render());
    const paths = rows.map((row) => row.path);
    labels.forEach((label, i) => {
      label.addEventListener("pointerdown", (event) =>
        this.beginSprintRowDrag(event, labels, paths, i),
      );
    });
    this.layoutMonthLabels();
  }

  /**
   * A period track's row: the track's title in the names column (a click opens the
   * track note) and its periods as cells like the sprints' — but movable, see
   * {@link renderPeriodCell}.
   */
  private renderPeriodTrackRow(
    section: HTMLElement,
    track: PeriodTrack,
    range: GanttRange,
  ): HTMLElement {
    const label = section.createDiv({ cls: "axonite-projects-gantt-label is-team" });
    label.createSpan({ cls: "axonite-projects-streams-title-text", text: track.title });
    this.onSprintLabelClick(label, () => this.openStream(track.path));
    const row = section.createDiv({ cls: "axonite-projects-gantt-track is-team" });
    if (track.source && track.schedule) {
      this.renderDutyTrack(label, row, track, track.source, track.schedule, range);
    } else {
      const locked = track.jiraBoard !== undefined;
      if (locked) this.renderJiraTrackState(label, track);
      for (const period of track.periods) this.renderPeriodCell(row, period, range, locked);
    }
    return label;
  }

  /** A click on a sprints-section title, unless it ends a drag of the row. */
  private onSprintLabelClick(label: HTMLElement, open: () => void): void {
    label.addEventListener("click", () => {
      if (this.suppressClick) {
        this.suppressClick = false;
        return;
      }
      open();
    });
  }

  /**
   * Drags a row of the sprints section up or down by its title. Like
   * {@link beginNestDrag} it arms after {@link CLICK_SLOP} pixels of travel and then
   * suppresses the click; a line between titles marks where the row lands, and the
   * release stores the new order in `sprintRowOrder` and redraws. Escape cancels.
   */
  private beginSprintRowDrag(
    event: PointerEvent,
    labels: readonly HTMLElement[],
    paths: readonly string[],
    index: number,
  ): void {
    this.suppressClick = false;
    if (event.button !== 0 || labels.length < 2) return;
    // A duty's sync icon is a button of its own: capturing the pointer here would send
    // its click to the title, which opens the track note instead of refreshing.
    if ((event.target as HTMLElement).closest(".axonite-projects-gantt-duty-state")) return;
    const label = labels[index];
    const originY = event.clientY;
    let armed = false;
    let before: number | null = null;
    let marked: HTMLElement | null = null;
    label.setPointerCapture(event.pointerId);

    // The gap nearest the pointer: before the first title whose middle lies below it.
    const gapAt = (y: number): number => {
      const i = labels.findIndex((el) => {
        const rect = el.getBoundingClientRect();
        return y < rect.top + rect.height / 2;
      });
      return i < 0 ? labels.length : i;
    };
    const mark = (gap: number | null): void => {
      marked?.removeClass("is-drop-before", "is-drop-after");
      marked = null;
      if (gap === null) return;
      marked = gap < labels.length ? labels[gap] : labels[labels.length - 1];
      marked.addClass(gap < labels.length ? "is-drop-before" : "is-drop-after");
    };

    const onMove = (move: PointerEvent): void => {
      if (!armed) {
        if (Math.abs(move.clientY - originY) <= CLICK_SLOP) return;
        armed = true;
        this.suppressClick = true;
        this.startDrag();
        label.addClass("is-nesting");
      }
      const gap = gapAt(move.clientY);
      // Dropping right above or below itself leaves the row where it is.
      before = gap === index || gap === index + 1 ? null : gap;
      mark(before);
    };
    const finish = (): void => {
      label.removeEventListener("pointermove", onMove);
      label.removeEventListener("pointerup", onUp);
      label.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      if (label.hasPointerCapture(event.pointerId)) label.releasePointerCapture(event.pointerId);
      if (!armed) return;
      label.removeClass("is-nesting");
      mark(null);
      this.endDrag();
    };
    const onUp = (): void => {
      const gap = before;
      finish();
      if (gap === null) return;
      this.state.sprintRowOrder = moveSprintRow(
        this.state.sprintRowOrder,
        paths,
        paths[index],
        gap,
      );
      this.saveViewState();
      this.renderChart();
    };
    const onCancel = (): void => {
      before = null;
      finish();
    };
    const onKey = (key: KeyboardEvent): void => {
      if (key.key !== "Escape" || !armed) return;
      key.preventDefault();
      onCancel();
    };

    label.addEventListener("pointermove", onMove);
    label.addEventListener("pointerup", onUp);
    label.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
  }

  /**
   * A track fed from a scheduler: a sync-state icon after its title (a warning when the
   * last sync failed; the menu of the title refreshes) and the schedule's shifts cut into
   * days (`dutyRuns`) as read-only sprint-like cells, each labelled with who is on duty —
   * the person of the project whose `email` matches, else the scheduler's name. A click
   * opens that person's note, or the track note when nobody of the project matches.
   */
  private renderDutyTrack(
    label: HTMLElement,
    row: HTMLElement,
    track: PeriodTrack,
    source: DutySource,
    schedule: string,
    range: GanttRange,
  ): void {
    const key = dutyCacheKey(source, schedule);
    const state = label.createSpan({ cls: "axonite-projects-gantt-duty-state" });
    state.dataset.dutyKey = key;
    this.paintDutyState(state, source, schedule);
    state.addEventListener("click", (event) => {
      // The title's own click opens the track note.
      event.stopPropagation();
      if (!this.integrationDisabled(source)) void this.refreshDuty(source, schedule);
    });
    label.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      const menu = new Menu();
      menu.setUseNativeMenu(false);
      if (!this.integrationDisabled(source)) {
        menu.addItem((item) =>
          item
            .setTitle("Обновить дежурства")
            .setIcon("refresh-cw")
            .onClick(() => void this.refreshDuty(source, schedule)),
        );
      }
      menu.addItem((item) =>
        item
          .setTitle("Сменить источник…")
          .setIcon("arrow-left-right")
          .onClick(() => this.changeDutySource(track)),
      );
      menu.addItem((item) =>
        item
          .setTitle("Открыть шкалу")
          .setIcon("file-text")
          .onClick(() => this.openStream(track.path)),
      );
      menu.showAtMouseEvent(event);
    });
    const shifts = dutyTrackShifts(track, (from, id) => this.dutyShifts(from, id)?.shifts);
    if (shifts.length === 0) return;

    const dayWidth = GANTT_SCALE_DEFS[this.state.scale].dayWidth;
    const byEmail = new Map<string, Person>();
    for (const person of this.persons) if (person.email) byEmail.set(person.email, person);
    const personOf = (shift: DutyShift): Person | undefined =>
      shift.email ? byEmail.get(shift.email.toLowerCase()) : undefined;

    for (const run of dutyRuns(shifts, range.start, range.end - 1)) {
      const people = run.shifts.map(personOf);
      const names = run.shifts.map((shift, i) => people[i]?.title ?? shift.name);
      const cell = row.createDiv({ cls: "axonite-projects-gantt-sprint is-duty" });
      const left = (run.start - range.start) * dayWidth;
      const width = (run.end - run.start + 1) * dayWidth;
      cell.style.left = `${left}px`;
      cell.style.width = `${width}px`;
      this.sprintLabels.push({
        el: cell.createSpan({ text: names.join(", ") }),
        left,
        width,
        short: namesShortForms(names),
        readableText: endEllipsis(names.join(", "), MIN_ELLIPSIS_CHARS),
      });
      const segment = { offset: run.start - range.start, days: run.end - run.start + 1 };
      cell.addEventListener("pointerenter", () => this.showSprintBand(segment));
      cell.addEventListener("pointerleave", () => this.showSprintBand(null));
      const target = people.length === 1 ? people[0] : undefined;
      cell.addEventListener("click", () => this.openStream(target?.path ?? track.path));
    }
  }

  /**
   * The sync-state icon of a track fed from a Jira board, after its title — the duty
   * icon's twin (same element, same {@link dutyFeedback}, keyed by the track's path):
   * a click, or «Обновить из Jira» in the title's menu, syncs that track's periods.
   */
  private renderJiraTrackState(label: HTMLElement, track: PeriodTrack): void {
    const state = label.createSpan({ cls: "axonite-projects-gantt-duty-state" });
    state.dataset.dutyKey = jiraTrackKey(track.path);
    this.paintJiraTrackState(state, track.path);
    state.addEventListener("click", (event) => {
      // The title's own click opens the track note.
      event.stopPropagation();
      if (!this.integrationDisabled("jira")) void this.refreshJiraTrack(track.path);
    });
    label.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      const menu = new Menu();
      menu.setUseNativeMenu(false);
      if (!this.integrationDisabled("jira")) {
        menu.addItem((item) =>
          item
            .setTitle("Обновить из Jira")
            .setIcon("refresh-cw")
            .onClick(() => void this.refreshJiraTrack(track.path)),
        );
      }
      menu.addItem((item) =>
        item
          .setTitle("Открыть шкалу")
          .setIcon("file-text")
          .onClick(() => this.openStream(track.path)),
      );
      menu.showAtMouseEvent(event);
    });
  }

  /** Paints a Jira-fed track's icon: spinner, tick, warning with the error, or the resting cloud. */
  private paintJiraTrackState(el: HTMLElement, trackPath: string): void {
    const last = this.jiraTrackState(trackPath);
    const feedback = this.dutyFeedback.get(jiraTrackKey(trackPath));
    const failed = last?.error !== undefined;
    el.removeClass("is-syncing", "is-done", "is-error", "is-off");
    if (this.integrationDisabled("jira")) {
      el.addClass("is-off");
      setIcon(el, "cloud-off");
      setTooltip(el, "Jira отключена в настройках плагина — периоды не обновляются.");
    } else if (feedback === "loading") {
      el.addClass("is-syncing");
      setIcon(el, "loader-2");
      setTooltip(el, "Jira · обновляю…");
    } else if (feedback === "done" && !failed) {
      el.addClass("is-done");
      setIcon(el, "check");
      setTooltip(el, "Jira · обновлено");
    } else if (failed) {
      el.addClass("is-error");
      setIcon(el, "alert-triangle");
      setTooltip(el, `${errorText("Jira", last.error ?? "")}\nНажмите, чтобы повторить.`);
    } else {
      setIcon(el, "cloud");
      setTooltip(
        el,
        last
          ? `Jira · обновлено ${formatDutyMoment(last.at.toISOString())}\nНажмите, чтобы обновить.`
          : "Jira · ещё не загружено\nНажмите, чтобы загрузить.",
      );
    }
  }

  /** Syncs one Jira-fed track on demand, showing the progress on its icon (see {@link refreshDuty}). */
  private async refreshJiraTrack(trackPath: string): Promise<void> {
    const key = jiraTrackKey(trackPath);
    if (this.dutyFeedback.get(key) === "loading") return;
    const repaint = (): void => {
      this.contentEl
        .querySelectorAll<HTMLElement>(".axonite-projects-gantt-duty-state")
        .forEach((el) => {
          if (el.dataset.dutyKey === key) this.paintJiraTrackState(el, trackPath);
        });
    };
    this.dutyFeedback.set(key, "loading");
    repaint();
    try {
      await this.syncJiraTrack(trackPath);
    } finally {
      this.dutyFeedback.set(key, "done");
      repaint();
      window.setTimeout(() => {
        if (this.dutyFeedback.get(key) !== "done") return;
        this.dutyFeedback.delete(key);
        repaint();
      }, DUTY_FEEDBACK_MS);
    }
  }

  /**
   * The sync-state icon of a duty track: a spinner while a refresh asked from here runs,
   * then a tick (or a warning) for a moment, then the resting state — a cloud with the
   * last sync's time, or a warning with its error when it failed.
   */
  private paintDutyState(el: HTMLElement, source: DutySource, schedule: string): void {
    const entry = this.dutyShifts(source, schedule);
    const sourceLabel = INTEGRATIONS[source].title;
    const feedback = this.dutyFeedback.get(dutyCacheKey(source, schedule));
    const failed = entry?.error !== undefined;
    el.removeClass("is-syncing", "is-done", "is-error", "is-off");
    if (this.integrationDisabled(source)) {
      el.addClass("is-off");
      setIcon(el, "cloud-off");
      setTooltip(
        el,
        `${sourceLabel} отключена в настройках плагина — смены не обновляются` +
          (entry?.fetchedAt ? `, показаны на ${formatDutyMoment(entry.fetchedAt)}.` : "."),
      );
    } else if (feedback === "loading") {
      el.addClass("is-syncing");
      setIcon(el, "loader-2");
      setTooltip(el, `${sourceLabel} · обновляю…`);
    } else if (feedback === "done" && !failed) {
      el.addClass("is-done");
      setIcon(el, "check");
      setTooltip(el, `${sourceLabel} · обновлено`);
    } else if (failed) {
      el.addClass("is-error");
      setIcon(el, "alert-triangle");
      setTooltip(el, `${errorText(sourceLabel, entry.error ?? "")}\nНажмите, чтобы повторить.`);
    } else {
      setIcon(el, "cloud");
      setTooltip(
        el,
        entry?.fetchedAt
          ? `${sourceLabel} · обновлено ${formatDutyMoment(entry.fetchedAt)}\nНажмите, чтобы обновить.`
          : `${sourceLabel} · ещё не загружено\nНажмите, чтобы загрузить.`,
      );
    }
  }

  /**
   * Refreshes one duty's schedule on demand, showing the progress on its icon. The
   * state lives on the view, not on the icon: the sync's own redraw replaces the row
   * midway, so every icon of the schedule is repainted by its key.
   */
  private async refreshDuty(source: DutySource, schedule: string): Promise<void> {
    const key = dutyCacheKey(source, schedule);
    if (this.dutyFeedback.get(key) === "loading") return;
    const repaint = (): void => {
      this.contentEl
        .querySelectorAll<HTMLElement>(".axonite-projects-gantt-duty-state")
        .forEach((el) => {
          if (el.dataset.dutyKey === key) this.paintDutyState(el, source, schedule);
        });
    };
    this.dutyFeedback.set(key, "loading");
    repaint();
    try {
      await this.syncDuty(source, schedule);
    } finally {
      this.dutyFeedback.set(key, "done");
      repaint();
      window.setTimeout(() => {
        if (this.dutyFeedback.get(key) !== "done") return;
        this.dutyFeedback.delete(key);
        repaint();
      }, DUTY_FEEDBACK_MS);
    }
  }

  /**
   * A period drawn as a sprint-like cell with a stream bar's gestures: the body moves
   * it, the edges move one end, in whole days; the dates are written to the period note
   * on release. A press without travel opens the note. Hovering lays its window over
   * the rows like a sprint's. A `locked` one — of a track fed from a Jira board, which
   * owns its dates — neither moves nor is deleted from here: a click opens the note.
   */
  private renderPeriodCell(
    trackEl: HTMLElement,
    period: Period,
    range: GanttRange,
    locked = false,
  ): void {
    if (period.start === undefined || period.end === undefined) return;
    const dayWidth = GANTT_SCALE_DEFS[this.state.scale].dayWidth;
    const bar: Bar = { start: dayIndexOf(period.start), end: dayIndexOf(period.end) };
    const el = trackEl.createDiv({ cls: "axonite-projects-gantt-sprint is-period" });
    // Somebody's turn shows the person instead of the period's own title.
    const person = this.persons.find((candidate) => candidate.path === period.personPath);
    const text = person?.title ?? period.title;
    const label: ScrollLabel = {
      el: el.createSpan({ text }),
      left: 0,
      width: 0,
      short: person ? namesShortForms([person.title]) : undefined,
      readableText: person ? endEllipsis(text, MIN_ELLIPSIS_CHARS) : undefined,
    };
    el.toggleClass("is-locked", locked);
    const startHandle = locked
      ? null
      : el.createDiv({ cls: "axonite-projects-gantt-handle is-start" });
    const endHandle = locked ? null : el.createDiv({ cls: "axonite-projects-gantt-handle is-end" });
    const band = (shown: Bar): { offset: number; days: number } => ({
      offset: shown.start - range.start,
      days: shown.end - shown.start + 1,
    });
    // Clipped to the range like a sprint's segment, so the label centres in what is drawn.
    const place = (shown: Bar): boolean => {
      const from = Math.max(shown.start, range.start);
      const to = Math.min(shown.end + 1, range.end);
      el.toggle(to > from);
      label.left = (from - range.start) * dayWidth;
      label.width = Math.max(to - from, 0) * dayWidth;
      el.style.left = `${label.left}px`;
      el.style.width = `${label.width}px`;
      return to > from;
    };
    if (!place(bar)) {
      el.remove();
      return;
    }
    this.sprintLabels.push(label);

    el.addEventListener("pointerenter", () => this.showSprintBand(band(bar)));
    el.addEventListener("pointerleave", () => {
      if (!el.hasClass("is-dragging")) this.showSprintBand(null);
    });
    el.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      const menu = new Menu();
      menu.setUseNativeMenu(false);
      menu.addItem((item) =>
        item
          .setTitle("Открыть период")
          .setIcon("file-text")
          .onClick(() => this.openStream(period.path)),
      );
      // A period kept by Jira would come back with the next sync.
      if (!locked) {
        menu.addSeparator();
        menu.addItem((item) => {
          item
            .setTitle("Удалить период")
            .setIcon("trash-2")
            .onClick(() => void this.trashNote(period.path, "период"));
          tintMenuIcon(item, "var(--text-error)");
        });
      }
      menu.showAtMouseEvent(event);
    });
    if (locked) {
      el.addEventListener("click", () => {
        this.showSprintBand(null);
        this.openStream(period.path);
      });
      return;
    }
    el.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const mode: GanttDragMode =
        event.target === startHandle
          ? "resize-start"
          : event.target === endHandle
            ? "resize-end"
            : "move";
      const originX = event.clientX;
      let current = bar;
      let travelled = false;
      this.startDrag();
      el.addClass("is-dragging");
      el.setPointerCapture(event.pointerId);
      const onMove = (move: PointerEvent): void => {
        if (Math.abs(move.clientX - originX) > CLICK_SLOP) travelled = true;
        const next = applyBarDrag(bar, mode, Math.round((move.clientX - originX) / dayWidth));
        if (next.start === current.start && next.end === current.end) return;
        current = next;
        place(next);
        this.layoutMonthLabels();
        this.showSprintBand(band(next));
      };
      const finish = (): void => {
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerup", onUp);
        el.removeEventListener("pointercancel", onCancel);
        el.removeClass("is-dragging");
        if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
        this.endDrag();
      };
      const onUp = (): void => {
        finish();
        if (current.start !== bar.start || current.end !== bar.end) {
          void this.commitPeriodDates(period.path, current);
        } else if (!travelled) {
          this.showSprintBand(null);
          this.openStream(period.path);
        }
      };
      const onCancel = (): void => {
        finish();
        place(bar);
        this.layoutMonthLabels();
        this.showSprintBand(null);
      };
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerup", onUp);
      el.addEventListener("pointercancel", onCancel);
    });
  }

  /** Writes a period's new window, holding the redraw until the write lands. */
  private async commitPeriodDates(path: string, bar: Bar): Promise<void> {
    this.committing = true;
    try {
      await this.repository.setPeriodDates(path, isoOfDayIndex(bar.start), isoOfDayIndex(bar.end));
    } catch (error) {
      console.error("Axonite Projects: не удалось сохранить даты периода", error);
      new Notice("Axonite Projects: не удалось сохранить даты периода. Подробности в консоли.");
      this.refreshPending = true;
    } finally {
      this.committing = false;
    }
    this.flushRefresh();
  }

  /**
   * A team's row, drawn like a stream's: its name in the names column (a click
   * opens the team note) and its sprints as calendar-like cells over the timeline. Hovering a
   * sprint lays its window over the rows (see {@link showSprintBand}); a click opens
   * the sprint note.
   */
  private renderTeamRow(section: HTMLElement, team: Team, range: GanttRange): HTMLElement {
    const dayWidth = GANTT_SCALE_DEFS[this.state.scale].dayWidth;
    const label = section.createDiv({ cls: "axonite-projects-gantt-label is-team" });
    // No heading above the rows: each one says what it is.
    label.createSpan({
      cls: "axonite-projects-streams-title-text",
      text: `Спринты ${team.title}`,
    });
    this.onSprintLabelClick(label, () => this.openStream(team.path));
    setTooltip(label, this.teamMembersTooltip(team));
    label.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      const menu = new Menu();
      menu.setUseNativeMenu(false);
      menu.addItem((item) => {
        item.setTitle("Участники").setIcon("users");
        const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
        submenu.setUseNativeMenu(false);
        fillTeamMembersMenu(submenu, team, this.persons, this.repository, () =>
          this.addPerson(this.projectFolder, [team.path]),
        );
      });
      menu.addItem((item) =>
        item
          .setTitle("Открыть заметку команды")
          .setIcon("file-text")
          .onClick(() => this.openStream(team.path)),
      );
      menu.showAtMouseEvent(event);
    });
    const track = section.createDiv({ cls: "axonite-projects-gantt-track is-team" });

    for (const segment of sprintSegments(team.sprints, range)) {
      const { sprint } = segment;
      // A cell the full height of the row, edge to edge with its neighbours, like the
      // timeline header's — not a stream's bar: sprints tile the time, they are not work.
      const bar = track.createDiv({ cls: "axonite-projects-gantt-sprint" });
      bar.style.left = `${segment.offset * dayWidth}px`;
      bar.style.width = `${segment.days * dayWidth}px`;
      this.sprintLabels.push({
        ...sprintLabel(bar, sprint.title),
        left: segment.offset * dayWidth,
        width: segment.days * dayWidth,
      });
      bar.addEventListener("pointerenter", () => this.showSprintBand(segment));
      bar.addEventListener("pointerleave", () => this.showSprintBand(null));
      bar.addEventListener("click", () => this.openStream(sprint.path));
      bar.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        const menu = new Menu();
        menu.addItem((item) =>
          item
            .setTitle("Спланировать спринт")
            .setIcon(SPRINT_PLAN_ICON)
            .onClick(() => void openSprintPlanTab(this.app.workspace, sprint.path)),
        );
        menu.addItem((item) =>
          item
            .setTitle("Капасити спринта")
            .setIcon("gauge")
            .onClick(() => this.openCapacity(this.projectFolder, team.path, sprint.path)),
        );
        menu.addItem((item) =>
          item
            .setTitle("Открыть заметку спринта")
            .setIcon("file-text")
            .onClick(() => this.openStream(sprint.path)),
        );
        menu.showAtMouseEvent(event);
      });
      if (segment.days * dayWidth >= MIN_CAPACITY_CELL) this.addCapacityButton(bar, team, sprint);
    }
    return label;
  }

  /** The team row title's tooltip: who is in the team, and where to change it. */
  private teamMembersTooltip(team: Team): string {
    const names = this.persons
      .filter((person) => team.memberPaths.includes(person.path))
      .map((person) => person.title);
    const who = names.length > 0 ? `Участники: ${names.join(", ")}` : "Участников нет";
    return `${who}\nПравый клик — изменить состав`;
  }

  /**
   * The gauge shown at the right edge of a hovered sprint cell — the right edge of its
   * visible part, when the cell runs past the scroller — opening the sprint's capacity
   * popup; its click stays off the cell, which would open the sprint note.
   */
  private addCapacityButton(bar: HTMLElement, team: Team, sprint: Sprint): void {
    const button = bar.createDiv({ cls: "axonite-projects-gantt-sprint-capacity clickable-icon" });
    setIcon(button, "gauge");
    setTooltip(button, "Капасити спринта");
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      this.openCapacity(this.projectFolder, team.path, sprint.path);
    });
    bar.addEventListener("pointerenter", () => {
      const scroller = this.scrollEl;
      const visibleRight = scroller
        ? scroller.getBoundingClientRect().left + scroller.clientWidth
        : Infinity;
      button.style.right = `${Math.max(0, bar.getBoundingClientRect().right - visibleRight)}px`;
    });
  }

  /**
   * The «Отсутствия» section, under the sprints and above the streams: a foldable
   * heading and one row per person of the project with an absence within the chart's
   * range — the range, not the scrolled window, so rows do not come and go while
   * scrolling. Not pinned, and not part of the filter, the dependencies or any drag.
   */
  private renderAbsencesSection(chart: HTMLElement, range: GanttRange): void {
    this.absencesEls = null;
    this.absenceBarLabels = [];
    const people = this.absentPersons(range);
    if (people.length === 0) return;
    const section = chart.createDiv({ cls: "axonite-projects-gantt-section is-absences" });
    const closed = this.state.absencesCollapsed;
    const header = section.createDiv({ cls: "axonite-projects-gantt-group" });
    header.toggleClass("is-collapsed", closed);
    header.setAttribute("aria-expanded", String(!closed));
    const caption = header.createDiv({ cls: "axonite-projects-gantt-group-caption" });
    const chevron = caption.createSpan({ cls: "axonite-projects-gantt-group-chevron" });
    setIcon(chevron, "chevron-down");
    caption.createSpan({ cls: "axonite-projects-gantt-group-title", text: "Отсутствия" });
    setTooltip(caption, closed ? "Развернуть группу" : "Свернуть группу");
    // The heading's actions, at the right edge of the names column — where a stream's
    // «+» sits: a quick absence, the sync from HiBob (while signed in), then the kinds
    // manager. Their clicks stay off the heading, which would fold the section.
    const actions = caption.createSpan({ cls: "axonite-projects-gantt-group-actions" });
    const add = actions.createSpan({ cls: "clickable-icon" });
    setIcon(add, "plus");
    setTooltip(add, "Добавить отсутствие");
    add.addEventListener("click", (event) => {
      event.stopPropagation();
      this.openQuickAbsenceMenu(add);
    });
    if (this.absenceSync.available()) this.renderAbsenceSyncState(actions);
    const settings = actions.createSpan({ cls: "clickable-icon" });
    setIcon(settings, "settings");
    setTooltip(settings, "Типы отсутствий");
    settings.addEventListener("click", (event) => {
      event.stopPropagation();
      this.toggleAbsenceKinds(settings);
    });
    header.addEventListener("click", () => this.toggleAbsences());
    this.absencesEls = { section, header, caption, rows: [], cancelFold: null };
    if (!closed) this.renderPersonRows(section, people, range);
  }

  /**
   * The sync icon among the absences heading's actions, left of the gear — a duty icon's
   * twin (same element and {@link dutyFeedback}): a click syncs the absences from HiBob,
   * the icon showing a spinner, then a tick or the error, which stay in sight without the
   * hover. Its click stays off the heading, which would fold.
   */
  private renderAbsenceSyncState(actions: HTMLElement): void {
    const state = actions.createSpan({ cls: "axonite-projects-gantt-duty-state" });
    state.dataset.dutyKey = ABSENCES_SYNC_KEY;
    this.paintAbsenceSyncState(state);
    state.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!this.integrationDisabled("hibob")) void this.refreshAbsences();
    });
  }

  /**
   * A person row's sync icon, the duty icon's twin: the cloud at rest (shown on the row's
   * hover) with the person's last sync, a spinner while a sync waits for their data, a
   * tick for a moment after one asked from here, a warning with the error; `cloud-off`
   * while HiBob is switched off. A click syncs this person alone.
   */
  private paintPersonSync(el: HTMLElement): void {
    const path = el.dataset.syncPerson ?? "";
    const last = this.absenceSync.personState(path);
    const feedback = this.dutyFeedback.get(personSyncKey(path));
    const failed = last?.error !== undefined;
    const note = last?.note ? `\n${last.note.charAt(0).toUpperCase()}${last.note.slice(1)}.` : "";
    el.removeClass("is-syncing", "is-done", "is-error", "is-off");
    if (this.integrationDisabled("hibob")) {
      el.addClass("is-off");
      setIcon(el, "cloud-off");
      setTooltip(el, "HiBob отключён в настройках плагина — отсутствия не обновляются.");
    } else if (feedback === "loading" || this.absenceSync.loading(path)) {
      el.addClass("is-syncing");
      setIcon(el, "loader-2");
      setTooltip(el, "HiBob · загружаю отсутствия…");
    } else if (feedback === "done" && !failed) {
      el.addClass("is-done");
      setIcon(el, "check");
      setTooltip(el, "HiBob · обновлено" + note);
    } else if (failed) {
      el.addClass("is-error");
      setIcon(el, "alert-triangle");
      setTooltip(el, `${errorText("HiBob", last.error ?? "")}\nНажмите, чтобы повторить.`);
    } else {
      setIcon(el, "cloud");
      setTooltip(
        el,
        (last
          ? `HiBob · обновлено ${formatDutyMoment(last.at.toISOString())}`
          : "HiBob · ещё не загружено") +
          note +
          "\nНажмите, чтобы обновить.",
      );
    }
  }

  /** Syncs one person's absences on demand, showing the progress on their row's icon. */
  private async refreshPerson(path: string): Promise<void> {
    const key = personSyncKey(path);
    if (this.dutyFeedback.get(key) === "loading") return;
    const repaint = (): void => {
      this.contentEl
        .querySelectorAll<HTMLElement>(".axonite-projects-gantt-person-sync")
        .forEach((el) => {
          if (el.dataset.syncPerson === path) this.paintPersonSync(el);
        });
    };
    this.dutyFeedback.set(key, "loading");
    repaint();
    try {
      await this.absenceSync.syncPerson(path);
    } finally {
      this.dutyFeedback.set(key, "done");
      repaint();
      window.setTimeout(() => {
        if (this.dutyFeedback.get(key) !== "done") return;
        this.dutyFeedback.delete(key);
        repaint();
      }, DUTY_FEEDBACK_MS);
    }
  }

  /** Repaints the person rows' spinners and the heading's sync icon as the sync goes. */
  private paintAbsenceLoading(): void {
    this.contentEl
      .querySelectorAll<HTMLElement>(".axonite-projects-gantt-person-sync")
      .forEach((el) => this.paintPersonSync(el));
    this.contentEl
      .querySelectorAll<HTMLElement>(".axonite-projects-gantt-duty-state")
      .forEach((el) => {
        if (el.dataset.dutyKey === ABSENCES_SYNC_KEY) this.paintAbsenceSyncState(el);
      });
  }

  /** Paints the absences' sync icon: spinner, tick, warning with the error, or the resting cloud. */
  private paintAbsenceSyncState(el: HTMLElement): void {
    const last = this.absenceSync.state();
    const feedback = this.dutyFeedback.get(ABSENCES_SYNC_KEY);
    const failed = last?.error !== undefined;
    el.removeClass("is-syncing", "is-done", "is-error", "is-off");
    if (this.integrationDisabled("hibob")) {
      el.addClass("is-off");
      setIcon(el, "cloud-off");
      setTooltip(el, "HiBob отключён в настройках плагина — отсутствия не обновляются.");
    } else if (feedback === "loading" || this.absenceSync.busy()) {
      el.addClass("is-syncing");
      setIcon(el, "loader-2");
      setTooltip(el, "HiBob · обновляю отсутствия…");
    } else if (feedback === "done" && !failed) {
      el.addClass("is-done");
      setIcon(el, "check");
      setTooltip(el, "HiBob · отсутствия обновлены");
    } else if (failed) {
      el.addClass("is-error");
      setIcon(el, "alert-triangle");
      setTooltip(el, `${errorText("HiBob", last.error ?? "")}\nНажмите, чтобы повторить.`);
    } else {
      setIcon(el, "cloud");
      setTooltip(
        el,
        last
          ? `Отсутствия из HiBob · обновлено ${formatDutyMoment(last.at.toISOString())}` +
              (last.note ? `\n${last.note.charAt(0).toUpperCase()}${last.note.slice(1)}.` : "") +
              "\nНажмите, чтобы обновить."
          : "Отсутствия из HiBob\nНажмите, чтобы обновить.",
      );
    }
  }

  /** Syncs the absences from HiBob on demand, showing the progress on the heading's icon. */
  private async refreshAbsences(): Promise<void> {
    if (this.dutyFeedback.get(ABSENCES_SYNC_KEY) === "loading") return;
    const repaint = (): void => {
      this.contentEl
        .querySelectorAll<HTMLElement>(".axonite-projects-gantt-duty-state")
        .forEach((el) => {
          if (el.dataset.dutyKey === ABSENCES_SYNC_KEY) this.paintAbsenceSyncState(el);
        });
    };
    this.dutyFeedback.set(ABSENCES_SYNC_KEY, "loading");
    repaint();
    try {
      await this.absenceSync.sync();
    } finally {
      this.dutyFeedback.set(ABSENCES_SYNC_KEY, "done");
      repaint();
      window.setTimeout(() => {
        if (this.dutyFeedback.get(ABSENCES_SYNC_KEY) !== "done") return;
        this.dutyFeedback.delete(ABSENCES_SYNC_KEY);
        repaint();
      }, DUTY_FEEDBACK_MS);
    }
  }

  /**
   * The heading's «+»: a menu of the project's persons; picking one adds a one-day
   * absence of the project's first kind on their first free workday (see
   * {@link firstFreeWorkday}) — the note is not opened, the bar shows up on the chart.
   * «Новый сотрудник…» at the end creates the person first.
   */
  private openQuickAbsenceMenu(anchor: HTMLElement): void {
    const menu = new Menu();
    menu.setUseNativeMenu(false);
    for (const person of this.persons) {
      menu.addItem((item) =>
        item
          .setTitle(person.title)
          .setIcon("user")
          .onClick(() => void this.addQuickAbsence(person)),
      );
    }
    if (this.persons.length > 0) menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Новый сотрудник…")
        .setIcon("user-plus")
        .onClick(async () => {
          const person = await this.addPerson(this.projectFolder);
          if (person) await this.addQuickAbsence(person);
        }),
    );
    const rect = anchor.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
  }

  /** Creates the one-day absence of {@link openQuickAbsenceMenu}. */
  private async addQuickAbsence(person: Person): Promise<void> {
    const project = this.currentProject;
    if (!project) return;
    const day = isoOfDayIndex(firstFreeWorkday(person.absences, todayDayIndex(), project.calendar));
    try {
      await this.repository.createAbsence(project, person, {
        kind: project.absenceKinds[0]?.key ?? null,
        start: day,
        end: day,
      });
      if (this.state.absencesCollapsed) this.toggleAbsences();
    } catch (error) {
      if (error instanceof EntityCreateError) {
        new Notice(`Axonite Projects: ${error.message}`);
        return;
      }
      console.error("Axonite Projects: не удалось создать отсутствие", error);
      new Notice("Axonite Projects: не удалось создать отсутствие. Подробности в консоли.");
    }
  }

  /**
   * Opens the project's absence kinds manager under `anchor` — the same popup as the
   * project note toolbar's «Типы отсутствий» — or closes it when it is open.
   */
  private toggleAbsenceKinds(anchor: HTMLElement): void {
    if (this.closeKindsPopup) {
      this.closeKindsPopup();
      return;
    }
    const file = this.app.vault.getAbstractFileByPath(this.notePath);
    if (!(file instanceof TFile)) return;
    const folder = this.projectFolder;
    const report = (what: string) => (error: unknown) => {
      console.error(`Axonite Projects: не удалось ${what}`, error);
      new Notice(`Axonite Projects: не удалось ${what}. Подробности в консоли.`);
    };
    this.closeKindsPopup = openKindsManagerPopup(
      anchor,
      this.app,
      this.repository.readProjectAbsenceKinds(file),
      {
        onPersist: (kinds) =>
          void this.repository
            .setProjectAbsenceKinds(file, kinds)
            .catch(report("сохранить типы отсутствий")),
        onResetStreams: (keys) =>
          void this.repository
            .clearAbsencesKinds(folder, keys)
            .catch(report("сбросить тип у отсутствий")),
        onClose: () => {
          this.closeKindsPopup = null;
        },
        icons: ABSENCE_KIND_ICONS,
        deleteMessage: absenceKindsDeleteMessage,
      },
    );
  }

  /** The persons with an absence touching `range`, each with its segments, by title. */
  private absentPersons(range: GanttRange): { person: Person; segments: AbsenceSegment[] }[] {
    return this.persons
      .map((person) => ({ person, segments: absenceSegments(person.absences, range) }))
      .filter((entry) => entry.segments.length > 0);
  }

  /**
   * One row per person: the name (a click opens the person note, the context menu adds
   * an absence) and the absences as bars tinted by their kind. Hovering an absence lays
   * its window over the rows like a sprint's; a click opens the absence note.
   */
  private renderPersonRows(
    section: HTMLElement,
    people: { person: Person; segments: AbsenceSegment[] }[],
    range: GanttRange,
  ): void {
    for (const { person, segments } of people) {
      const label = section.createDiv({ cls: "axonite-projects-gantt-label is-person" });
      // Where a stream shows its status, a person shows who they are.
      const icon = label.createSpan({ cls: "axonite-projects-streams-status-icon" });
      setIcon(icon, "user");
      icon.style.color = "var(--text-muted)";
      label.createSpan({ cls: "axonite-projects-streams-title-text", text: person.title });
      if (this.absenceSync.available()) {
        // At the right edge, under the heading's actions: the person's HiBob sync icon —
        // the duty icon's look (see paintPersonSync).
        const sync = label.createSpan({
          cls: "axonite-projects-gantt-duty-state axonite-projects-gantt-person-sync",
        });
        sync.dataset.syncPerson = person.path;
        this.paintPersonSync(sync);
        sync.addEventListener("click", (event) => {
          // The name's own click opens the person note.
          event.stopPropagation();
          if (!this.integrationDisabled("hibob")) void this.refreshPerson(person.path);
        });
      }
      const teams = this.teams
        .filter((team) => team.memberPaths.includes(person.path))
        .map((team) => team.title);
      if (teams.length > 0) setTooltip(label, `Команды: ${teams.join(", ")}`);
      label.addEventListener("click", () => this.openStream(person.path));
      label.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        const menu = new Menu();
        menu.addItem((item) =>
          item
            .setTitle("Добавить отсутствие")
            .setIcon("calendar-plus")
            .onClick(() => this.addAbsence(this.projectFolder, person.path)),
        );
        menu.addItem((item) =>
          item
            .setTitle("Открыть заметку сотрудника")
            .setIcon("file-text")
            .onClick(() => this.openStream(person.path)),
        );
        menu.showAtMouseEvent(event);
      });
      const track = section.createDiv({ cls: "axonite-projects-gantt-track is-person" });
      // Highlighted as one row, like a stream's: name and track light together.
      for (const cell of [label, track]) {
        cell.addEventListener("pointerenter", () => {
          label.addClass("is-hovered");
          track.addClass("is-hovered");
        });
        cell.addEventListener("pointerleave", () => {
          label.removeClass("is-hovered");
          track.removeClass("is-hovered");
        });
      }
      // Overlapping absences stand one under another, the row as tall as its lanes.
      const { laned, lanes } = absenceLanes(segments);
      label.style.setProperty("--axonite-gantt-lanes", String(lanes));
      track.style.setProperty("--axonite-gantt-lanes", String(lanes));
      for (const { absence, lane } of laned) {
        this.renderAbsenceBar(track, person, absence, range, lane);
      }
      // The empty part of the track adds an absence, like an unscheduled stream's track
      // schedules it; a press on a bar is the bar's own gesture.
      track.addEventListener("pointerdown", (event) => {
        if (event.target === track) this.beginAbsenceCreateDrag(event, track, person, range);
      });
    }
  }

  /**
   * An absence drawn like a stream's bar, in its kind's colour, with the same gestures:
   * the body moves it, the handles move one edge, in whole days; the dates are written
   * to the absence note on release (no log — an absence has none). A press without
   * travel opens the note. Hovering lays its window over the rows like a sprint's.
   */
  private renderAbsenceBar(
    track: HTMLElement,
    person: Person,
    absence: Absence,
    range: GanttRange,
    lane = 0,
  ): void {
    if (absence.start === undefined || absence.end === undefined) return;
    const dayWidth = GANTT_SCALE_DEFS[this.state.scale].dayWidth;
    const bar: Bar = { start: dayIndexOf(absence.start), end: dayIndexOf(absence.end) };
    const kindLabel = absenceLabel(absence, this.absenceKinds);
    const kind = this.absenceKinds.find((candidate) => candidate.key === absence.kind);
    // An absence from HiBob is HiBob's: its dates and kind come back with the next sync.
    const locked = absence.hibobRequest !== undefined;
    const el = track.createDiv({ cls: "axonite-projects-gantt-bar is-absence" });
    el.toggleClass("is-locked", locked);
    el.style.setProperty("--axonite-gantt-lane", String(lane));
    el.style.setProperty(
      "--axonite-gantt-bar-color",
      kind?.color ? resolveKindColor(kind.color) : "var(--text-faint)",
    );
    const startHandle = locked
      ? null
      : el.createDiv({ cls: "axonite-projects-gantt-handle is-start" });
    const label = createBarLabel(el, kindLabel, resolveKindIcon(kind?.icon));
    this.absenceBarLabels.push({ bar: el, label });
    const endHandle = locked ? null : el.createDiv({ cls: "axonite-projects-gantt-handle is-end" });
    const band = (shown: Bar): { offset: number; days: number } => ({
      offset: shown.start - range.start,
      days: shown.end - shown.start + 1,
    });
    const place = (shown: Bar): void => {
      el.style.left = `${this.barLeft(shown, range, dayWidth)}px`;
      el.style.width = `${this.barRight(shown, range, dayWidth) - this.barLeft(shown, range, dayWidth)}px`;
      // The bar says what the absence is; the dates are in its tooltip only.
      setTooltip(
        el,
        `${person.title} · ${kindLabel}\n${isoOfDayIndex(shown.start)} — ${isoOfDayIndex(shown.end)} (${shown.end - shown.start + 1} дн.)` +
          (locked ? "\nИз HiBob" : ""),
      );
      this.centerBarLabel(el, label);
    };
    place(bar);

    el.addEventListener("pointerenter", () => this.showSprintBand(band(bar)));
    el.addEventListener("pointerleave", () => {
      if (!el.hasClass("is-dragging")) this.showSprintBand(null);
    });
    el.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      const menu = new Menu();
      // Force the DOM menu: the native macOS menu can't render custom Lucide icons.
      menu.setUseNativeMenu(false);
      menu.addItem((item) =>
        item
          .setTitle("Открыть отсутствие")
          .setIcon("file-text")
          .onClick(() => this.openStream(absence.path)),
      );
      if (locked) {
        menu.showAtMouseEvent(event);
        return;
      }
      menu.addItem((item) => {
        item.setTitle("Тип").setIcon(absenceKindIcon(kind));
        if (kind) tintMenuIcon(item, resolveKindColor(kind.color));
        const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
        submenu.setUseNativeMenu(false);
        this.fillAbsenceKindMenu(submenu, absence);
      });
      menu.addSeparator();
      menu.addItem((item) => {
        item
          .setTitle("Удалить отсутствие")
          .setIcon("trash-2")
          .onClick(() => void this.trashNote(absence.path, "отсутствие"));
        tintMenuIcon(item, "var(--text-error)");
      });
      menu.showAtMouseEvent(event);
    });
    if (locked) {
      el.addEventListener("click", () => {
        this.showSprintBand(null);
        this.openStream(absence.path);
      });
      return;
    }
    el.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const mode: GanttDragMode =
        event.target === startHandle
          ? "resize-start"
          : event.target === endHandle
            ? "resize-end"
            : "move";
      const originX = event.clientX;
      let current = bar;
      let travelled = false;
      this.startDrag();
      el.addClass("is-dragging");
      el.setPointerCapture(event.pointerId);
      const onMove = (move: PointerEvent): void => {
        if (Math.abs(move.clientX - originX) > CLICK_SLOP) travelled = true;
        const next = applyBarDrag(bar, mode, Math.round((move.clientX - originX) / dayWidth));
        if (next.start === current.start && next.end === current.end) return;
        current = next;
        place(next);
        this.showSprintBand(band(next));
      };
      const finish = (): void => {
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerup", onUp);
        el.removeEventListener("pointercancel", onCancel);
        el.removeClass("is-dragging");
        if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
        this.endDrag();
      };
      const onUp = (): void => {
        finish();
        if (current.start !== bar.start || current.end !== bar.end) {
          void this.commitAbsenceDates(absence.path, current);
        } else if (!travelled) {
          this.showSprintBand(null);
          this.openStream(absence.path);
        }
      };
      const onCancel = (): void => {
        finish();
        place(bar);
        this.showSprintBand(null);
      };
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerup", onUp);
      el.addEventListener("pointercancel", onCancel);
    });
  }

  /**
   * Adds an absence from the empty part of a person's track: a plain click makes a
   * one-day absence on the clicked day, a press-drag one spanning the pressed and
   * released days; either of the project's first absence kind. A ghost bar follows the
   * pointer and stays as a stand-in until the new note redraws the row.
   */
  private beginAbsenceCreateDrag(
    event: PointerEvent,
    track: HTMLElement,
    person: Person,
    range: GanttRange,
  ): void {
    const project = this.currentProject;
    if (event.button !== 0 || !project) return;
    event.preventDefault();
    const dayWidth = GANTT_SCALE_DEFS[this.state.scale].dayWidth;
    const rect = track.getBoundingClientRect();
    const dayAt = (clientX: number): number =>
      Math.min(
        range.end - 1,
        Math.max(range.start, range.start + Math.floor((clientX - rect.left) / dayWidth)),
      );
    const anchor = dayAt(event.clientX);
    let current: Bar = { start: anchor, end: anchor };
    const kind = project.absenceKinds[0];
    this.startDrag();
    track.setPointerCapture(event.pointerId);
    const ghost = track.createDiv({ cls: "axonite-projects-gantt-bar is-ghost" });
    const ghostLabel = createBarLabel(
      ghost,
      kind?.label || "Отсутствие",
      resolveKindIcon(kind?.icon),
    );
    this.positionBar(ghost, current, range, dayWidth);
    this.centerBarLabel(ghost, ghostLabel);

    const onMove = (move: PointerEvent): void => {
      const day = dayAt(move.clientX);
      const next = { start: Math.min(anchor, day), end: Math.max(anchor, day) };
      if (next.start === current.start && next.end === current.end) return;
      current = next;
      this.positionBar(ghost, next, range, dayWidth);
      this.centerBarLabel(ghost, ghostLabel);
    };
    const finish = (): void => {
      track.removeEventListener("pointermove", onMove);
      track.removeEventListener("pointerup", onUp);
      track.removeEventListener("pointercancel", onCancel);
      if (track.hasPointerCapture(event.pointerId)) track.releasePointerCapture(event.pointerId);
      this.endDrag();
    };
    const onUp = (): void => {
      finish();
      void this.createAbsenceAt(project, person, current, ghost);
    };
    const onCancel = (): void => {
      finish();
      ghost.remove();
    };
    track.addEventListener("pointermove", onMove);
    track.addEventListener("pointerup", onUp);
    track.addEventListener("pointercancel", onCancel);
  }

  /** Creates the absence {@link beginAbsenceCreateDrag} drew, holding the redraw until it lands. */
  private async createAbsenceAt(
    project: Project,
    person: Person,
    bar: Bar,
    ghost: HTMLElement,
  ): Promise<void> {
    this.committing = true;
    try {
      await this.repository.createAbsence(project, person, {
        kind: project.absenceKinds[0]?.key ?? null,
        start: isoOfDayIndex(bar.start),
        end: isoOfDayIndex(bar.end),
      });
    } catch (error) {
      ghost.remove();
      if (error instanceof EntityCreateError) {
        new Notice(`Axonite Projects: ${error.message}`);
      } else {
        console.error("Axonite Projects: не удалось создать отсутствие", error);
        new Notice("Axonite Projects: не удалось создать отсутствие. Подробности в консоли.");
      }
    } finally {
      this.committing = false;
    }
    this.flushRefresh();
  }

  /**
   * Moves the note at `path` to the trash (Obsidian's or the system's, per the vault
   * settings); `what` names it in the failure notice («отсутствие», «период»).
   */
  private async trashNote(path: string, what: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    try {
      await this.app.fileManager.trashFile(file);
    } catch (error) {
      console.error(`Axonite Projects: не удалось удалить ${what}`, error);
      new Notice(`Axonite Projects: не удалось удалить ${what}. Подробности в консоли.`);
    }
  }

  /** The absence kinds as a pick list — like {@link fillPriorityMenu}, «Без типа» first. */
  private fillAbsenceKindMenu(menu: Menu, absence: Absence): void {
    const current = this.absenceKinds.find((kind) => kind.key === absence.kind);
    const options: (KindDef | null)[] = [null, ...this.absenceKinds];
    for (const kind of options) {
      menu.addItem((item) => {
        item
          .setTitle(kind ? kind.label || "Без названия" : "Без типа")
          .setIcon(absenceKindIcon(kind ?? undefined))
          .setChecked(kind === null ? current === undefined : kind.key === current?.key)
          .onClick(() => {
            const key = kind?.key ?? null;
            if (key === (current?.key ?? null)) return;
            void this.repository.setAbsenceKind(absence.path, key).catch((error: unknown) => {
              console.error("Axonite Projects: не удалось сменить тип отсутствия", error);
              new Notice(
                "Axonite Projects: не удалось сменить тип отсутствия. Подробности в консоли.",
              );
            });
          });
        if (kind) tintMenuIcon(item, resolveKindColor(kind.color));
      });
    }
  }

  /** Writes an absence's new window, holding the redraw until the write lands. */
  private async commitAbsenceDates(path: string, bar: Bar): Promise<void> {
    this.committing = true;
    try {
      await this.repository.setAbsenceDates(path, isoOfDayIndex(bar.start), isoOfDayIndex(bar.end));
    } catch (error) {
      console.error("Axonite Projects: не удалось сохранить даты отсутствия", error);
      new Notice("Axonite Projects: не удалось сохранить даты отсутствия. Подробности в консоли.");
      this.refreshPending = true;
    } finally {
      this.committing = false;
    }
    this.flushRefresh();
  }

  /**
   * Folds the «Отсутствия» section down to its heading, or unfolds it — remembered per
   * project, and animated like a priority section (see {@link animateFold}).
   */
  private toggleAbsences(): void {
    const closing = !this.state.absencesCollapsed;
    this.state.absencesCollapsed = closing;
    this.saveViewState();
    const els = this.absencesEls;
    const view = this.lastView;
    if (!els || !view) {
      this.renderChart();
      return;
    }
    els.header.toggleClass("is-collapsed", closing);
    els.header.setAttribute("aria-expanded", String(!closing));
    setTooltip(els.caption, closing ? "Развернуть группу" : "Свернуть группу");
    const from = closing ? els.section.offsetHeight : els.header.offsetHeight;
    const drawn = els.section.querySelector(".axonite-projects-gantt-label") !== null;
    if (!closing && !drawn) {
      this.renderPersonRows(els.section, this.absentPersons(view.range), view.range);
    }
    const to = closing ? els.header.offsetHeight : els.section.offsetHeight;
    this.animateFold(els, from, to, closing);
  }

  /**
   * Shows the window of the hovered sprint as a translucent band over the rows, in the
   * grid overlay behind them, or removes it (`null`). Only one band at a time: the
   * lanes of several teams drawn at once would bury the chart under their stripes.
   */
  private showSprintBand(segment: { offset: number; days: number } | null): void {
    this.sprintBandEl?.remove();
    this.sprintBandEl = null;
    if (!segment || !this.gridEl) return;
    const band = this.gridEl.createDiv({ cls: "axonite-projects-gantt-sprint-band" });
    band.style.left = `calc(${segment.offset} * var(--axonite-gantt-day))`;
    band.style.width = `calc(${segment.days} * var(--axonite-gantt-day))`;
    this.sprintBandEl = band;
  }

  /**
   * Centers each month (and sprint) label inside the part of its cell that is currently visible —
   * CSS `sticky` can only pin an edge, so the center is computed on every scroll. The
   * visible window of the timeline is the viewport minus the sticky label column. A
   * label wider than the visible slice is squeezed to that slice and ellipsized, so a
   * month leaving the window fades out through «Сентя…» instead of vanishing at once;
   * only a sliver too narrow for any text hides the label. A label with short forms (a
   * person's initials, a sprint's number) switches to them once its slice is narrower
   * than its `readableText`, and hides only when the shortest does not fit.
   */
  private layoutMonthLabels(): void {
    this.layoutBarLabels();
    const scroll = this.scrollEl;
    const labels = [...this.monthLabels, ...this.sprintLabels];
    if (!scroll || labels.length === 0) return;
    const windowLeft = scroll.scrollLeft;
    const windowRight = windowLeft + Math.max(scroll.clientWidth - this.state.labelWidth, 0);
    for (const label of labels) {
      const { el, left, width } = label;
      const visibleLeft = Math.max(left, windowLeft);
      const visibleRight = Math.min(left + width, windowRight);
      const visible = visibleRight - visibleLeft;
      const short = label.short ?? [];
      if (short.length === 0 && visible < MIN_MONTH_LABEL_WIDTH) {
        el.hidden = true;
        continue;
      }
      el.hidden = false;
      // Natural (unsqueezed) widths, measured once with the cap lifted.
      if (label.natural === undefined) {
        el.style.maxWidth = "";
        label.natural = el.offsetWidth;
        if (short.length > 0) {
          const own = Array.from(el.childNodes);
          const measure = (text: string): number => {
            el.replaceChildren(text);
            return el.offsetWidth;
          };
          label.readable =
            label.readableText !== undefined ? measure(label.readableText) : label.natural;
          label.shortWidths = short.map(measure);
          el.replaceChildren(...own);
          label.ownNodes = own;
          label.shown = -1;
        }
      }
      let shown = -1;
      if (short.length > 0 && visible < (label.readable ?? 0)) {
        shown = short.findIndex((_, i) => (label.shortWidths?.[i] ?? 0) <= visible);
        if (shown < 0) {
          el.hidden = true;
          continue;
        }
      }
      if (short.length > 0 && shown !== label.shown) {
        el.replaceChildren(...(shown < 0 ? (label.ownNodes ?? []) : [short[shown]]));
        label.shown = shown;
      }
      el.style.maxWidth = shown < 0 && visible < label.natural ? `${visible}px` : "";
      el.style.left = `${(visibleLeft + visibleRight) / 2 - left}px`;
    }
  }

  /** One header cell: positioned by its segment's offset, sized by its length in days. */
  private renderHeaderCell(row: HTMLElement, segment: GanttSegment): HTMLElement {
    const cell = row.createDiv({ cls: "axonite-projects-gantt-header-cell" });
    cell.style.left = `calc(${segment.offset} * var(--axonite-gantt-day))`;
    cell.style.width = `calc(${segment.days} * var(--axonite-gantt-day))`;
    cell.createSpan({ text: segment.label });
    return cell;
  }

  /**
   * A section heading of the grouped chart: one cell spanning both columns of the
   * section's grid, with the fold chevron and the label sticky in the names column so
   * they stay readable while the timeline scrolls sideways. The heading itself is
   * sticky vertically inside its section, so it hangs under the timeline header while
   * its streams scroll past and is pushed out by the next section (see `styles.css`).
   * A click anywhere on the band folds the section away, leaving only this heading.
   */
  private renderGroupHeader(
    section: HTMLElement,
    key: StreamPriority,
    closed: boolean,
  ): { header: HTMLElement; caption: HTMLElement } {
    const { header, caption } = renderGroupHeading(section, STREAM_PRIORITY_LABELS[key], closed);
    header.addEventListener("click", () => this.toggleSection(key));
    return { header, caption };
  }

  /**
   * One stream: the sticky label cell (kind stripe, priority and status icons, title)
   * and its track. A click on the label opens the stream note — the same gesture as a
   * row of the streams table; the track itself does not (there a click sets dates), so
   * the bar's context menu keeps «Открыть стрим». A scheduled row draws its bar; an
   * unscheduled one draws a faint prompt and lets a click or a press-drag on the track
   * create the bar.
   */
  private renderRow(
    section: HTMLElement,
    node: GanttTreeRow,
    range: GanttRange,
    dayWidth: number,
    now: Date,
  ): void {
    const row = node.row;
    const label = section.createDiv({ cls: "axonite-projects-gantt-label" });
    label.dataset.path = row.path;
    // Inside a group — an unfolded parent and every child but the last — the row
    // separator fades, so the group reads as one block cut off by the full rule below it.
    const inGroup = (node.hasChildren && !node.collapsed) || (node.depth > 0 && !node.lastChild);
    label.toggleClass("is-group-inner", inGroup);
    label.style.boxShadow = `inset 5px 0 0 0 ${row.kindColor}`;
    // Stale marker, the same accent dot the streams tab draws at a row's right edge:
    // the stream has not changed for longer than its priority allows (CSS hook only).
    if (streamStaleness(row, now)) label.addClass("is-stale");
    // A nested stream is offset by one rail lane. The lane is an element rather than
    // padding because the kind stripe is an inline `box-shadow` at the cell's own edge,
    // which no padding can move out of the way — the lane simply sits to its right. It
    // takes the place of a top-level row's chevron and priority icon: a substream has
    // no substreams to fold and no priority on the chart (its group sits in its parent's
    // section anyway, so the icon and the menu's «Приоритет» are the root's only), and
    // the status icons of a subtree line up.
    const isSubstream = this.tree.parentOf.has(row.path);
    if (node.depth > 0) {
      label.createSpan({ cls: "axonite-projects-gantt-lane" });
    }
    const isParent = this.tree.childrenOf.has(row.path);
    if (!isSubstream) {
      // Every top-level row reserves the chevron's width, so the titles line up.
      const chevron = label.createSpan({ cls: "axonite-projects-gantt-row-chevron" });
      if (node.hasChildren) {
        setIcon(chevron, "chevron-down");
        label.toggleClass("is-collapsed", node.collapsed);
        setTooltip(chevron, node.collapsed ? "Развернуть подстримы" : "Свернуть подстримы");
        chevron.addEventListener("click", (event) => {
          // The name cell opens the note on click; the chevron must not.
          event.stopPropagation();
          this.toggleParent(row.path);
        });
      } else {
        chevron.addClass("is-empty");
      }
    }
    const { priorityIcon, statusIcon } = renderStreamIcons(
      label,
      isSubstream ? null : row.priority,
      row.status,
    );
    // Both icons are pickers: a click opens the same list as the row menu's submenu.
    if (priorityIcon) {
      this.makeIconPicker(
        priorityIcon,
        `Приоритет: ${STREAM_PRIORITY_LABELS[row.priority]}`,
        (menu) => this.fillPriorityMenu(menu, row),
      );
    }
    this.makeIconPicker(statusIcon, `Статус: ${STREAM_STATUS_LABELS[row.status]}`, (menu) =>
      this.fillStatusMenu(menu, row),
    );
    const health = this.health.get(row.path);
    if (health) this.renderHealthMark(label, row, health);
    // Created for every parent and shown only while its children stick out of its
    // window: the chart scrolls sideways, so the child's bar poking out of the envelope
    // can be off-screen while the name cell — sticky — is not.
    const warn = isParent ? label.createSpan({ cls: "axonite-projects-gantt-warn" }) : null;
    if (warn) setIcon(warn, "triangle-alert");
    // The owner, when there is one, goes under the title in small grey type — on a
    // substream, whose row is too low for two lines, in parentheses after the title.
    const { title } = renderStreamName(label, row.title, row.owner, isSubstream);
    // «+ подстрим» right of the title, shown on hover (see `styles.css`) — on a
    // top-level stream only: nesting is one level deep, a substream has no substreams.
    if (!isSubstream) {
      const addChild = label.createSpan({
        cls: "clickable-icon axonite-projects-gantt-add-child-btn",
      });
      setIcon(addChild, "plus");
      setTooltip(addChild, "Добавить");
      // The name cell's own gestures — nest drag, open on click — stay out.
      addChild.addEventListener("pointerdown", (event) => event.stopPropagation());
      addChild.addEventListener("click", (event) => {
        event.stopPropagation();
        this.openAddMenu(addChild, row.path);
      });
    }
    // Full title on hover, but only while the column is too narrow to show it whole.
    label.addEventListener("pointerenter", () => {
      setTooltip(title, title.scrollWidth > title.clientWidth ? row.title : "");
    });
    label.addEventListener("pointerdown", (event) => this.beginNestDrag(event, label, row));
    label.addEventListener("click", () => {
      if (this.suppressClick) {
        this.suppressClick = false;
        return;
      }
      this.openStream(row.path);
    });
    // The same menu as the bar's, so an unscheduled stream's dependencies are
    // reachable too (it has no bar to right-click).
    label.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.openBarMenu(event, row);
    });

    const track = section.createDiv({ cls: "axonite-projects-gantt-track" });
    // A substream's row — name cell and track alike — is lower than a stream's (CSS).
    track.toggleClass("is-child", node.depth > 0);
    label.toggleClass("is-child", node.depth > 0);
    track.dataset.path = row.path;
    track.toggleClass("is-group-inner", inGroup);
    this.rowEls.set(row.path, {
      label,
      track,
      bar: null,
      barLabel: null,
      warn,
      envelope: null,
      port: null,
    });
    // The row is highlighted as one: hovering either its name or its track lights both,
    // so a bar is easy to follow back to its name across the chart and vice versa.
    for (const cell of [label, track]) {
      cell.addEventListener("pointerenter", () => {
        label.addClass("is-hovered");
        track.addClass("is-hovered");
      });
      cell.addEventListener("pointerleave", () => {
        label.removeClass("is-hovered");
        track.removeClass("is-hovered");
      });
    }
    const bar = barOfRow(row);
    if (bar) {
      this.renderBar(track, row, bar, range, dayWidth);
      if (isParent) this.layoutEnvelope(row.path);
    } else {
      track.addClass("is-unscheduled");
      label.addClass("is-unscheduled");
      // Shown on hover only (see `styles.css`): a page of unscheduled streams would
      // otherwise repeat the sentence on every row.
      const prompt = track.createDiv({
        cls: "axonite-projects-gantt-prompt",
        text: "Нажмите или протяните, чтобы задать сроки",
      });
      prompt.style.left = "var(--axonite-gantt-label)";
      track.addEventListener("pointerdown", (event) =>
        this.beginCreateDrag(event, track, row, range, dayWidth),
      );
    }
    if (warn) this.layoutOverflowWarn(row.path, this.bars);
  }

  /**
   * Turns a name cell's icon into a picker: a click opens a menu under it filled by
   * `fill`. The cell's own gestures — nest drag, open the note — stay out.
   */
  private makeIconPicker(icon: HTMLElement, tooltip: string, fill: (menu: Menu) => void): void {
    icon.addClass("is-picker");
    setTooltip(icon, tooltip);
    icon.addEventListener("pointerdown", (event) => event.stopPropagation());
    icon.addEventListener("click", (event) => {
      event.stopPropagation();
      const menu = new Menu();
      // Force the DOM menu: the native macOS menu can't render custom Lucide icons.
      menu.setUseNativeMenu(false);
      fill(menu);
      const rect = icon.getBoundingClientRect();
      menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
    });
  }

  /** The allowed status transitions of `row`, each tinted with its target status's colour. */
  private fillStatusMenu(menu: Menu, row: StreamRow): void {
    for (const { to, label } of getStreamStatusTransitions(row.status)) {
      menu.addItem((item) => {
        item
          .setTitle(label)
          .setIcon(STREAM_STATUS_ICONS[to])
          .onClick(() => void this.setStatus(row.path, to));
        tintMenuIcon(item, STREAM_STATUS_COLORS[to]);
      });
    }
  }

  /** Every priority, the current one ticked, each icon in its colour. */
  private fillPriorityMenu(menu: Menu, row: StreamRow): void {
    for (const priority of STREAM_PRIORITIES) {
      menu.addItem((item) => {
        item
          .setTitle(STREAM_PRIORITY_LABELS[priority])
          .setIcon(STREAM_PRIORITY_ICONS[priority])
          .setChecked(priority === row.priority)
          .onClick(() => {
            if (priority === row.priority) return;
            // Followed only while it is the grouping field: then the row changes section.
            if (this.state.groupBy === "priority") {
              this.followAfterChange(row.path, (next) => next.priority === priority);
            }
            void this.setPriority(row.path, priority);
          });
        tintMenuIcon(item, STREAM_PRIORITY_COLORS[priority]);
      });
    }
  }

  /**
   * The project's persons as a pick list for the stream's owner, the current one
   * ticked, «Без ответственного» first; «Новый сотрудник…» at the end creates the
   * person first.
   */
  private fillOwnerMenu(menu: Menu, row: StreamRow): void {
    menu.addItem((item) =>
      item
        .setTitle("Без ответственного")
        .setIcon("user-x")
        .setChecked(row.owner === null)
        .onClick(() => this.setOwner(row, null)),
    );
    for (const person of this.persons) {
      menu.addItem((item) =>
        item
          .setTitle(person.title)
          .setIcon("user")
          .setChecked(person.path === row.ownerPath)
          .onClick(() => this.setOwner(row, person.path)),
      );
    }
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Новый сотрудник…")
        .setIcon("user-plus")
        .onClick(async () => {
          const person = await this.addPerson(this.projectFolder);
          if (person) this.setOwner(row, person.path);
        }),
    );
  }

  /**
   * The project's stream types as a pick list, the current one ticked, «Без типа»
   * first; «Настроить типы…» at the end opens the types manager (as the absence kinds'
   * gear does) under the row's name.
   */
  private fillStreamTypeMenu(menu: Menu, row: StreamRow): void {
    const current = this.streamTypes.find((type) => type.key === row.typeKey);
    const options: (KindDef | null)[] = [null, ...this.streamTypes];
    for (const type of options) {
      menu.addItem((item) =>
        item
          .setTitle(type ? type.label || "Без названия" : "Без типа")
          .setIcon(type ? (resolveKindIcon(type.icon) ?? "circle") : "circle-dashed")
          .setChecked(type === null ? current === undefined : type.key === current?.key)
          .onClick(() => {
            const key = type?.key ?? null;
            if (key === (current?.key ?? null)) return;
            void this.repository.setStreamType(row.path, key).catch((error: unknown) => {
              console.error("Axonite Projects: не удалось изменить тип стрима", error);
              new Notice(
                "Axonite Projects: не удалось изменить тип стрима. Подробности в консоли.",
              );
            });
          }),
      );
    }
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Настроить типы…")
        .setIcon("settings")
        .onClick(() => {
          const anchor = this.rowEls.get(row.path)?.label;
          if (anchor) this.toggleStreamTypes(anchor);
        }),
    );
  }

  /**
   * Opens the project's stream types manager under `anchor` — the same popup as the
   * project note toolbar's «Типы подстримов» — or closes it when it is open.
   */
  private toggleStreamTypes(anchor: HTMLElement): void {
    if (this.closeKindsPopup) {
      this.closeKindsPopup();
      return;
    }
    const file = this.app.vault.getAbstractFileByPath(this.notePath);
    if (!(file instanceof TFile)) return;
    const folder = this.projectFolder;
    const report = (what: string) => (error: unknown) => {
      console.error(`Axonite Projects: не удалось ${what}`, error);
      new Notice(`Axonite Projects: не удалось ${what}. Подробности в консоли.`);
    };
    this.closeKindsPopup = openKindsManagerPopup(
      anchor,
      this.app,
      this.repository.readProjectStreamTypes(file),
      {
        onPersist: (types) =>
          void this.repository
            .setProjectStreamTypes(file, types)
            .catch(report("сохранить типы подстримов")),
        onResetStreams: (keys) =>
          void this.repository
            .clearStreamsTypes(folder, keys)
            .catch(report("сбросить тип у стримов")),
        onClose: () => {
          this.closeKindsPopup = null;
        },
        icons: STREAM_TYPE_ICONS,
        colors: false,
        deleteMessage: streamTypesDeleteMessage,
      },
    );
  }

  /** Writes the stream's `owner` (or clears it); the redraw shows it under the title. */
  private setOwner(row: StreamRow, personPath: string | null): void {
    // An owner naming nobody of the project (`ownerPath` null) is still cleared.
    if (personPath === row.ownerPath && (personPath !== null || row.owner === null)) return;
    void this.repository.setStreamOwner(row.path, personPath).catch((error: unknown) => {
      console.error("Axonite Projects: не удалось назначить ответственного", error);
      new Notice("Axonite Projects: не удалось назначить ответственного. Подробности в консоли.");
    });
  }

  /**
   * Shows or hides a parent's ⚠ from `bars`: on while the children's span sticks out
   * of the parent's own window (`rollupOverflow`), with the number of days in the
   * tooltip. Called again on every drag frame with the live bars, so the marker follows
   * a child being dragged out — or a parent being resized over its children.
   */
  private layoutOverflowWarn(path: string, bars: ReadonlyMap<string, Bar>): void {
    const els = this.rowEls.get(path);
    if (!els?.warn) return;
    const kids: Bar[] = [];
    for (const child of this.tree.childrenOf.get(path) ?? []) {
      const bar = bars.get(child);
      if (bar) kids.push(bar);
    }
    const overflow = rollupOverflow(bars.get(path) ?? null, rollupBar(kids));
    const days = overflow.reduce((sum, part) => sum + (part.end - part.start + 1), 0);
    els.warn.toggleClass("is-shown", days > 0);
    setTooltip(els.warn, days > 0 ? `Дочерние стримы выходят за сроки на ${days} дн.` : "");
  }

  /** Re-checks every drawn parent's ⚠ against `bars` (a drag's live positions). */
  private updateOverflowWarns(bars: ReadonlyMap<string, Bar>): void {
    for (const [path, els] of this.rowEls) {
      if (els.warn) this.layoutOverflowWarn(path, bars);
    }
  }

  // --- Names column width ---------------------------------------------------------

  /** Keeps the drag handle on the sticky column's edge as the chart scrolls sideways. */
  private layoutResizer(): void {
    const scroll = this.scrollEl;
    const handle = this.resizerEl;
    if (!scroll || !handle || !handle.isConnected) return;
    handle.style.left = `${scroll.scrollLeft + this.state.labelWidth - 4}px`;
  }

  /**
   * Writes the names column width into the chart (also live, mid-drag). The header row
   * and every section read it — and the timeline width — out of the variables for
   * their own `grid-template-columns`, so one property drives all of them.
   */
  private applyLabelWidth(chart: HTMLElement): void {
    chart.style.setProperty("--axonite-gantt-label", `${this.state.labelWidth}px`);
    this.layoutResizer();
  }

  /**
   * The drag handle on the right edge of the names column: a thin strip over the whole
   * chart height. It is absolutely positioned (an absolute grid child takes no cell, so
   * the rows keep their layout) and follows the horizontal scroll via
   * {@link layoutResizer}, which keeps it on the sticky column's edge. Dragging resizes
   * the column in place; a double click restores the default width. The width is
   * persisted in the leaf state on release.
   */
  private renderLabelResizer(chart: HTMLElement): void {
    const handle = chart.createDiv({ cls: "axonite-projects-gantt-resizer" });
    this.resizerEl = handle;
    setTooltip(handle, "Потяните, чтобы изменить ширину колонки; двойной клик — сбросить");

    handle.addEventListener("dblclick", () => {
      this.state.labelWidth = DEFAULT_LABEL_WIDTH;
      this.applyLabelWidth(chart);
      this.layoutMonthLabels();
      this.saveViewState();
    });

    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = this.state.labelWidth;
      handle.addClass("is-dragging");
      handle.setPointerCapture(event.pointerId);

      const onMove = (move: PointerEvent) => {
        this.state.labelWidth = sanitizeLabelWidth(startWidth + move.clientX - startX);
        this.applyLabelWidth(chart);
        this.layoutMonthLabels();
      };
      const onUp = () => {
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        handle.removeClass("is-dragging");
        if (this.state.labelWidth !== startWidth) this.saveViewState();
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
    });
  }

  /** The bar of a scheduled row, with its resize handles, date label and context menu. */
  private renderBar(
    track: HTMLElement,
    row: StreamRow,
    bar: Bar,
    range: GanttRange,
    dayWidth: number,
  ): void {
    const el = track.createDiv({ cls: `axonite-projects-gantt-bar is-status-${row.status}` });
    el.style.setProperty("--axonite-gantt-bar-color", STREAM_STATUS_COLORS[row.status]);
    const startHandle = el.createDiv({ cls: "axonite-projects-gantt-handle is-start" });
    const dates = createBarLabel(el, row.title, resolveKindIcon(row.typeIcon ?? undefined));
    const endHandle = el.createDiv({ cls: "axonite-projects-gantt-handle is-end" });
    // The link port sits outside the bar (the bar clips its overflow), as a sibling on
    // the track; `positionBar` keeps it at the bar's right end.
    const port = track.createDiv({ cls: "axonite-projects-gantt-port is-out" });
    setIcon(port, "plus");
    // The forecast's tail past the deadline, when the stream will not make it — under
    // the bar, from its right end to the forecast's finish; `positionBar` keeps it there.
    const health = this.health.get(row.path);
    if (health?.lateFinish !== undefined) {
      const tail = track.createDiv({ cls: "axonite-projects-gantt-forecast" });
      track.insertBefore(tail, el);
      setTooltip(tail, health.summary);
    }
    this.positionBar(el, bar, range, dayWidth);
    this.labelBar(el, dates, bar);
    const els = this.rowEls.get(row.path);
    if (els) {
      els.bar = el;
      els.barLabel = dates;
      els.port = port;
    }

    port.addEventListener("pointerdown", (event) =>
      this.beginLinkDrag(event, port, row, range, dayWidth),
    );
    port.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.openBarMenu(event, row);
    });

    el.addEventListener("pointerdown", (event) => {
      const mode: GanttDragMode =
        event.target === startHandle
          ? "resize-start"
          : event.target === endHandle
            ? "resize-end"
            : "move";
      // Moving a phase moves the work in it; resizing one changes only the window it
      // claims, and the ⚠ then shows where the two disagree.
      if (mode === "move" && this.tree.childrenOf.has(row.path)) {
        this.beginSubtreeDrag(event, el, row, range, dayWidth);
        return;
      }
      this.beginBarDrag(event, el, dates, row, bar, mode, range, dayWidth);
    });
    el.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.openBarMenu(event, row);
    });
    el.addEventListener("pointerenter", () => this.highlightDependencies(row.path, true));
    el.addEventListener("pointerleave", () => this.highlightDependencies(row.path, false));
  }

  /** Places a bar element on its track from its day indices. */
  private positionBar(el: HTMLElement, bar: Bar, range: GanttRange, dayWidth: number): void {
    el.style.left = `${this.barLeft(bar, range, dayWidth)}px`;
    el.style.width = `${this.barRight(bar, range, dayWidth) - this.barLeft(bar, range, dayWidth)}px`;
    // A parent's envelope hangs from its bar and follows it, live, through a drag.
    const envelope = el.parentElement?.querySelector<HTMLElement>(
      ":scope > .axonite-projects-gantt-envelope",
    );
    if (envelope) {
      envelope.style.left = el.style.left;
      envelope.style.width = el.style.width;
    }
    const port = el.parentElement?.querySelector<HTMLElement>(
      ":scope > .axonite-projects-gantt-port.is-out",
    );
    if (port) port.style.left = `${this.barRight(bar, range, dayWidth) + PORT_GAP}px`;
    const tail = el.parentElement?.querySelector<HTMLElement>(
      ":scope > .axonite-projects-gantt-forecast",
    );
    const finish = this.health.get(el.parentElement?.dataset.path ?? "")?.lateFinish;
    if (tail && finish !== undefined) {
      // From the bar's right end (the end being dragged too) to the finish day's right edge.
      const left = this.barRight(bar, range, dayWidth);
      const right = (Math.min(finish, range.end - 1) - range.start + 1) * dayWidth - 1;
      tail.style.left = `${left}px`;
      tail.style.width = `${Math.max(0, right - left)}px`;
      tail.toggleClass("is-hidden", right <= left);
    }
  }

  /**
   * Wakes the link port of every bar whose right end lies within {@link LINK_RADIUS}
   * of the pointer (`null` puts them all to sleep). Rows farther than the radius are
   * skipped by their track's offset before any rectangle is measured, so a move over
   * a long chart touches a handful of rows.
   */
  private wakeLinkPorts(event: PointerEvent | null): void {
    const chart = this.chartEl;
    if (!chart) return;
    const chartRect = event ? chart.getBoundingClientRect() : null;
    for (const els of this.rowEls.values()) {
      if (!els.port || !els.bar) continue;
      let hot = false;
      if (event && chartRect && !this.dragging) {
        const rowY = els.track.offsetTop + els.track.offsetHeight / 2 + chartRect.top;
        if (Math.abs(event.clientY - rowY) <= LINK_RADIUS) {
          const rect = els.bar.getBoundingClientRect();
          hot =
            Math.hypot(event.clientX - rect.right, event.clientY - rect.top - rect.height / 2) <=
            LINK_RADIUS;
        }
      }
      els.port.toggleClass("is-link-hot", hot);
    }
  }

  /** Left edge (px on the track) of a bar drawn from `bar` — what {@link positionBar} writes. */
  private barLeft(bar: Bar, range: GanttRange, dayWidth: number): number {
    return (bar.start - range.start) * dayWidth + 1;
  }

  /** Right edge (px on the track) of a bar drawn from `bar`. */
  private barRight(bar: Bar, range: GanttRange, dayWidth: number): number {
    return (
      this.barLeft(bar, range, dayWidth) + Math.max((bar.end - bar.start + 1) * dayWidth - 2, 4)
    );
  }

  /** Writes a bar's `DD.MM – DD.MM` label (a single day shows once) and its tooltip. */
  private labelBar(el: HTMLElement, label: BarLabel, bar: Bar): void {
    const days = bar.end - bar.start + 1;
    const dates =
      bar.start === bar.end
        ? formatShortDay(bar.start)
        : `${formatShortDay(bar.start)} – ${formatShortDay(bar.end)}`;
    const title = label.title;
    setTooltip(
      el,
      `${title ? `${title}\n` : ""}${dates} (${isoOfDayIndex(bar.start)} — ${isoOfDayIndex(bar.end)}, ${days} дн.)`,
    );
    this.centerBarLabel(el, label);
  }

  /**
   * Keeps a bar's label (a stream's, an absence's) centered in the visible part of the
   * bar, like a month's or a duty's label (`layoutMonthLabels`): as the bar narrows or
   * scrolls out of the window the title ellipsizes, then goes, the icon staying to the
   * last (`fitBarLabel`). The bar's offset and width are read from its own inline style.
   */
  private centerBarLabel(el: HTMLElement, label: BarLabel): void {
    const scroll = this.scrollEl;
    if (!scroll || !label.el.isConnected) return;
    const left = parseFloat(el.style.left);
    const width = parseFloat(el.style.width);
    if (!Number.isFinite(left) || !Number.isFinite(width)) return;
    const windowLeft = scroll.scrollLeft;
    const windowRight = windowLeft + Math.max(scroll.clientWidth - this.state.labelWidth, 0);
    const visibleLeft = Math.max(left, windowLeft);
    const visibleRight = Math.min(left + width, windowRight);
    // Inside the bar: past its thick left border and the handles' strips.
    const visible = visibleRight - visibleLeft - BAR_BORDER_LEFT - BAR_LABEL_INSET * 2;
    if (!fitBarLabel(label, visible)) return;
    // `left` counts from the bar's padding box, i.e. after its left border.
    label.el.style.left = `${(visibleLeft + visibleRight) / 2 - left - BAR_BORDER_LEFT}px`;
  }

  /** Re-centers every bar's label in the window (after a scroll or a resize). */
  private layoutBarLabels(): void {
    for (const els of this.rowEls.values()) {
      if (els.bar && els.barLabel) this.centerBarLabel(els.bar, els.barLabel);
    }
    for (const { bar, label } of this.absenceBarLabels) this.centerBarLabel(bar, label);
  }

  /**
   * Drags an existing bar: the body moves it, a handle moves one edge (see
   * {@link applyBarDrag}), snapping to whole days as the pointer travels. The bar is
   * repositioned live; the frontmatter is written once, on release, and only when the
   * dates actually changed (a press-and-release without travel does nothing).
   */
  private beginBarDrag(
    event: PointerEvent,
    el: HTMLElement,
    dates: BarLabel,
    row: StreamRow,
    bar: Bar,
    mode: GanttDragMode,
    range: GanttRange,
    dayWidth: number,
  ): void {
    if (event.button !== 0) return;
    event.preventDefault();
    const originX = event.clientX;
    let current = bar;
    // The dependency rules of this drag: the bar may not start before its scheduled
    // predecessors end, and its successors are pushed ahead of it (see `gantt.ts`).
    const floor = earliestStartOf(row.path, this.bars, this.deps);
    let pushed = new Map<string, Bar>();
    this.startDrag();
    el.addClass("is-dragging");
    el.setPointerCapture(event.pointerId);

    const onMove = (move: PointerEvent): void => {
      const dx = move.clientX - originX;
      const next = constrainBarStart(
        applyBarDrag(bar, mode, Math.round(dx / dayWidth)),
        mode,
        floor,
      );
      if (next.start === current.start && next.end === current.end) return;
      current = next;
      this.positionBar(el, next, range, dayWidth);
      this.labelBar(el, dates, next);
      pushed = this.previewPush(new Map([[row.path, next]]), pushed, range, dayWidth);
    };
    const finish = (): void => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onCancel);
      el.removeClass("is-dragging");
      if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
      this.endDrag();
    };
    const onUp = (): void => {
      finish();
      const changes = new Map(pushed);
      if (current.start !== bar.start || current.end !== bar.end) changes.set(row.path, current);
      if (changes.size > 0) void this.commitDates(changes, row.path);
    };
    const onCancel = (): void => {
      finish();
      this.positionBar(el, bar, range, dayWidth);
      this.labelBar(el, dates, bar);
      this.restorePushed(pushed, range, dayWidth);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onCancel);
  }

  /**
   * Drags a parent's bar by its body: the parent and its children travel together,
   * keeping every offset between them, and the dependencies clamp the block as a whole
   * (see {@link shiftSubtree}). Every member that ends up somewhere new is written on
   * release — which is why this is a gesture of its own rather than something a child's
   * drag could trigger: it bumps `updated` on each of them.
   */
  private beginSubtreeDrag(
    event: PointerEvent,
    el: HTMLElement,
    row: StreamRow,
    range: GanttRange,
    dayWidth: number,
  ): void {
    if (event.button !== 0) return;
    event.preventDefault();
    const originX = event.clientX;
    const members = [row.path, ...(this.tree.childrenOf.get(row.path) ?? [])];
    let current: SubtreeShift = { shift: 0, bars: new Map() };
    let pushed = new Map<string, Bar>();
    this.startDrag();
    el.addClass("is-dragging");
    el.setPointerCapture(event.pointerId);

    const place = (bars: ReadonlyMap<string, Bar>): void => {
      for (const [path, moved] of bars) {
        const els = this.rowEls.get(path);
        if (!els?.bar || !els.barLabel) continue;
        this.positionBar(els.bar, moved, range, dayWidth);
        this.labelBar(els.bar, els.barLabel, moved);
      }
    };

    const onMove = (move: PointerEvent): void => {
      const delta = Math.round((move.clientX - originX) / dayWidth);
      const next = shiftSubtree(members, delta, this.bars, this.deps);
      if (next.shift === current.shift) return;
      current = next;
      place(next.bars);
      pushed = this.previewPush(next.bars, pushed, range, dayWidth);
    };
    const finish = (): void => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onCancel);
      el.removeClass("is-dragging");
      if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
      this.endDrag();
    };
    const onUp = (): void => {
      finish();
      if (current.shift === 0) return;
      const changes = new Map(pushed);
      for (const [path, moved] of current.bars) changes.set(path, moved);
      if (changes.size > 0) void this.commitDates(changes, row.path);
    };
    const onCancel = (): void => {
      finish();
      const home = new Map<string, Bar>();
      for (const path of members) {
        const homeBar = this.bars.get(path);
        if (homeBar) home.set(path, homeBar);
      }
      place(home);
      this.restorePushed(pushed, range, dayWidth);
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onCancel);
  }

  /**
   * Schedules an unscheduled row from its empty track: a plain click makes a
   * one-week bar starting on the clicked day, a press-drag makes a bar spanning the
   * pressed and released days. A ghost bar follows the pointer while dragging.
   */
  private beginCreateDrag(
    event: PointerEvent,
    track: HTMLElement,
    row: StreamRow,
    range: GanttRange,
    dayWidth: number,
  ): void {
    if (event.button !== 0) return;
    event.preventDefault();
    const rect = track.getBoundingClientRect();
    const dayAt = (clientX: number): number =>
      Math.min(
        range.end - 1,
        Math.max(range.start, range.start + Math.floor((clientX - rect.left) / dayWidth)),
      );
    const anchor = dayAt(event.clientX);
    const originX = event.clientX;
    let moved = false;
    let current: Bar = { start: anchor, end: anchor };
    this.startDrag();
    track.setPointerCapture(event.pointerId);
    const ghost = track.createDiv({ cls: "axonite-projects-gantt-bar is-ghost" });
    const dates = createBarLabel(ghost, row.title, resolveKindIcon(row.typeIcon ?? undefined));
    this.positionBar(ghost, current, range, dayWidth);
    this.labelBar(ghost, dates, current);

    const onMove = (move: PointerEvent): void => {
      if (Math.abs(move.clientX - originX) > CLICK_SLOP) moved = true;
      const day = dayAt(move.clientX);
      const next = { start: Math.min(anchor, day), end: Math.max(anchor, day) };
      if (next.start === current.start && next.end === current.end) return;
      current = next;
      this.positionBar(ghost, next, range, dayWidth);
      this.labelBar(ghost, dates, next);
    };
    const finish = (): void => {
      track.removeEventListener("pointermove", onMove);
      track.removeEventListener("pointerup", onUp);
      track.removeEventListener("pointercancel", onCancel);
      if (track.hasPointerCapture(event.pointerId)) track.releasePointerCapture(event.pointerId);
      this.endDrag();
    };
    const onUp = (): void => {
      finish();
      const drawn = moved ? current : { start: anchor, end: anchor + DEFAULT_BAR_DAYS - 1 };
      // A new bar obeys the dependencies like a dragged one: it lands no earlier than
      // its predecessors end, and its successors make room for it.
      const floor = earliestStartOf(row.path, this.bars, this.deps);
      const result = constrainBarStart(drawn, "move", floor);
      // The ghost stays as a stand-in until the vault change redraws the row.
      this.positionBar(ghost, result, range, dayWidth);
      this.labelBar(ghost, dates, result);
      const changes = this.previewPush(new Map([[row.path, result]]), new Map(), range, dayWidth);
      changes.set(row.path, result);
      void this.commitDates(changes);
    };
    const onCancel = (): void => {
      finish();
      ghost.remove();
    };
    track.addEventListener("pointermove", onMove);
    track.addEventListener("pointerup", onUp);
    track.addEventListener("pointercancel", onCancel);
  }

  /** Marks a drag in progress: refreshes are held back (see {@link refresh}). */
  private startDrag(): void {
    this.dragging = true;
  }

  /** Ends a drag; a refresh that arrived meanwhile runs now. */
  private endDrag(): void {
    this.dragging = false;
    this.flushRefresh();
  }

  /** Runs the refresh a drag, a commit or the draft row held back, once nothing is holding it any more. */
  private flushRefresh(): void {
    if (this.refreshHeld() || !this.refreshPending) return;
    this.renderChart();
  }

  /**
   * Shows, mid-drag, where the successors of the bars in `changes` would land (see
   * {@link pushSuccessorsOfMany}): the pushed bars are moved live and the arrows follow;
   * successors pushed by the previous pointer position but not this one snap back.
   * `changes` is a map because a subtree move changes a parent and its children at once.
   * Returns the currently pushed bars (the next call's `previous`).
   */
  private previewPush(
    changes: ReadonlyMap<string, Bar>,
    previous: ReadonlyMap<string, Bar>,
    range: GanttRange,
    dayWidth: number,
  ): Map<string, Bar> {
    const live = new Map(this.bars);
    for (const [path, bar] of changes) live.set(path, bar);
    const pushed = pushSuccessorsOfMany(new Set(changes.keys()), live, this.deps);
    for (const [other, moved] of pushed) live.set(other, moved);
    for (const other of new Set([...previous.keys(), ...pushed.keys()])) {
      const els = this.rowEls.get(other);
      const current = live.get(other);
      if (!els?.bar || !els.barLabel || !current) continue;
      els.bar.toggleClass("is-pushed", pushed.has(other));
      this.positionBar(els.bar, current, range, dayWidth);
      this.labelBar(els.bar, els.barLabel, current);
    }
    // A dragged child may leave its parent's window, and a parent's own resize may
    // uncover its children: the ⚠ follows either, live.
    this.updateOverflowWarns(live);
    this.layoutDependencies(live);
    return pushed;
  }

  /** Puts the bars a cancelled drag had pushed back where the vault has them. */
  private restorePushed(
    pushed: ReadonlyMap<string, Bar>,
    range: GanttRange,
    dayWidth: number,
  ): void {
    for (const path of pushed.keys()) {
      const els = this.rowEls.get(path);
      const bar = this.bars.get(path);
      if (!els?.bar || !els.barLabel || !bar) continue;
      els.bar.removeClass("is-pushed");
      this.positionBar(els.bar, bar, range, dayWidth);
      this.labelBar(els.bar, els.barLabel, bar);
    }
    this.updateOverflowWarns(this.bars);
    this.layoutDependencies(this.bars);
  }

  /**
   * Writes the new dates of every changed bar, one note after another; a failed write
   * redraws from the vault so the live moves that did not land are undone. When the
   * change reschedules `subject` (a drag, a resize, a fit to the children — not the
   * first scheduling of a bar), the reason is asked first ({@link askScheduleReason})
   * and goes into the log entry of every note written, the streams pushed along
   * included; skipping it writes the change without one. The bars stay where they
   * were dropped while the prompt is open: `committing` holds the redraw back.
   */
  private async commitDates(changes: ReadonlyMap<string, Bar>, subject?: string): Promise<void> {
    let ok = true;
    this.committing = true;
    try {
      const reason =
        subject === undefined
          ? null
          : await askScheduleReason(this.app, this.reasonSubject(subject, changes.size));
      for (const [path, bar] of changes) {
        if (!(await this.setDates(path, bar, reason))) ok = false;
      }
    } finally {
      this.committing = false;
    }
    if (!ok) {
      this.refreshPending = false;
      this.renderChart();
      return;
    }
    // The writes woke the plugin's refresh once per note; it ran into `committing` and
    // parked, so the chart is redrawn once here instead of mid-loop.
    this.flushRefresh();
  }

  /** The line under the reason prompt's title: which stream moved, and how many went along. */
  private reasonSubject(path: string, changed: number): string {
    const title = this.rowByPath.get(path)?.title ?? path;
    const others = changed - 1;
    return others > 0
      ? `Стрим «${title}» · вместе с ним сдвинуто стримов: ${others}`
      : `Стрим «${title}»`;
  }

  // --- Dependencies -----------------------------------------------------------------

  /**
   * The SVG layer the dependency arrows live on: one absolutely positioned element
   * over the timeline (like the grid overlay, but above the tracks), transparent to
   * the pointer so the bars beneath stay draggable. The arrowhead marker is defined
   * once here and takes its color from the line it ends (`fill: context-stroke`).
   */
  private renderDependencyLayer(chart: HTMLElement, timelineWidth: number): void {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("axonite-projects-gantt-deps");
    svg.style.width = `${timelineWidth}px`;
    const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
    const marker = document.createElementNS("http://www.w3.org/2000/svg", "marker");
    marker.id = this.markerId();
    marker.setAttribute("viewBox", "0 0 8 8");
    marker.setAttribute("refX", "7");
    marker.setAttribute("refY", "4");
    marker.setAttribute("markerWidth", "6");
    marker.setAttribute("markerHeight", "6");
    marker.setAttribute("markerUnits", "userSpaceOnUse");
    marker.setAttribute("orient", "auto");
    const head = document.createElementNS("http://www.w3.org/2000/svg", "path");
    head.setAttribute("d", "M0,0.5 L7.5,4 L0,7.5 Z");
    marker.appendChild(head);
    defs.appendChild(marker);
    svg.appendChild(defs);
    chart.appendChild(svg);
    this.depsLayer = svg;
    this.chartEl = chart;
  }

  /** Document-unique id of the arrowhead marker of this view (several Gantt tabs may be open). */
  private markerId(): string {
    return `axonite-gantt-arrow-${(this.leaf as unknown as { id?: string }).id ?? "leaf"}`;
  }

  /**
   * Highlights (or un-highlights) the arrows touching `path` — called as the pointer
   * enters and leaves a bar, so a stream's own links stand out of the quiet default.
   */
  private highlightDependencies(path: string, on: boolean): void {
    const svg = this.depsLayer;
    if (!svg) return;
    for (const line of Array.from(svg.querySelectorAll("path.axonite-projects-gantt-dep"))) {
      const el = line as SVGPathElement;
      if (el.dataset.from === path || el.dataset.to === path)
        el.classList.toggle("is-highlighted", on);
    }
  }

  /**
   * (Re)draws the dependency arrows for the given bars — the rendered ones, or a
   * live map mid-drag. An arrow leaves the predecessor's right edge with a short stub,
   * turns down (or up) to the dependent's center line and enters its left edge with a
   * horizontal run-in; the corners are rounded. When the dependent starts too close to
   * (or before) the stub for the run-in, the arrow doubles back through the gap
   * between the rows — along the boundary just before the dependent's row — down to
   * the run-in point, never crossing a bar. A dependent starting before the
   * predecessor ends is drawn in the warning color. Only dependencies between two
   * visible, scheduled rows are drawn.
   */
  private layoutDependencies(bars: ReadonlyMap<string, Bar>): void {
    const svg = this.depsLayer;
    const chart = this.chartEl;
    if (!svg || !chart || !this.lastView) return;
    for (const path of Array.from(
      svg.querySelectorAll("path.axonite-projects-gantt-dep, path.axonite-projects-gantt-dep-hit"),
    )) {
      path.remove();
    }
    if (chart.offsetHeight === 0) return;
    const { range, dayWidth } = this.lastView;
    const x = (day: number): number => (day - range.start) * dayWidth;
    for (const dep of this.deps) {
      const fromEls = this.rowEls.get(dep.from);
      const toEls = this.rowEls.get(dep.to);
      const from = bars.get(dep.from);
      const to = bars.get(dep.to);
      if (!fromEls || !toEls || !from || !to) continue;
      const x1 = x(from.end + 1) - 1;
      const y1 = fromEls.track.offsetTop + fromEls.track.offsetHeight / 2;
      const x2 = x(to.start) + 1;
      const y2 = toEls.track.offsetTop + toEls.track.offsetHeight / 2;
      const path = this.createArrow();
      path.classList.add("axonite-projects-gantt-dep");
      if (!isDependencySatisfied(from, to)) path.classList.add("is-violated");
      path.dataset.from = dep.from;
      path.dataset.to = dep.to;
      const d = roundedPath(this.arrowPoints(x1, y1, x2, y2, toEls.track));
      path.setAttribute("d", d);
      svg.appendChild(path);
      // The layer is transparent to the pointer so the bars stay draggable; the arrow
      // itself is reached through an invisible, wider twin of its line (see
      // `styles.css`): hovering it lights the arrow, a right click offers to drop it.
      const hit = document.createElementNS("http://www.w3.org/2000/svg", "path");
      hit.classList.add("axonite-projects-gantt-dep-hit");
      hit.setAttribute("d", d);
      hit.addEventListener("pointerenter", () => path.classList.add("is-highlighted"));
      hit.addEventListener("pointerleave", () => path.classList.remove("is-highlighted"));
      hit.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        this.openDependencyMenu(event, dep);
      });
      svg.appendChild(hit);
    }
  }

  /** The arrow's context menu: one item, dropping the dependency it draws. */
  private openDependencyMenu(event: MouseEvent, dep: GanttDependency): void {
    const menu = new Menu();
    menu.setUseNativeMenu(false);
    menu.addItem((item) =>
      item
        .setTitle("Удалить связь")
        .setIcon("unlink")
        .onClick(() => {
          const target = this.rowByPath.get(dep.to);
          if (!target) return;
          const next = new Set(predecessorsOf(dep.to, this.deps));
          next.delete(dep.from);
          void this.commitDependencies(target, next);
        }),
    );
    menu.showAtMouseEvent(event);
  }

  /** A fresh arrow path with the view's arrowhead, not yet on the layer. */
  private createArrow(): SVGPathElement {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("marker-end", `url(#${this.markerId()})`);
    return path;
  }

  /**
   * The corners of an arrow from `(x1, y1)` (the predecessor's right edge, mid-row) to
   * `(x2, y2)` (the dependent's left edge, mid-row) — see {@link layoutDependencies}
   * for the shape. `toTrack` is the dependent's track: the double-back runs along its
   * boundary.
   */
  private arrowPoints(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    toTrack: HTMLElement,
  ): { x: number; y: number }[] {
    const xStub = x1 + ARROW_STUB;
    if (x2 >= xStub + ARROW_RUN_IN) {
      return [
        { x: x1, y: y1 },
        { x: xStub, y: y1 },
        { x: xStub, y: y2 },
        { x: x2, y: y2 },
      ];
    }
    if (y1 === y2) {
      // The same row cannot happen (a stream does not depend on itself), but a
      // degenerate geometry should still draw something sane.
      return [
        { x: x1, y: y1 },
        { x: x2, y: y2 },
      ];
    }
    // Double back through the gap between the rows: the boundary right before
    // the dependent's row (its top when it lies below, its bottom when above).
    const gap = y2 > y1 ? toTrack.offsetTop : toTrack.offsetTop + toTrack.offsetHeight;
    return [
      { x: x1, y: y1 },
      { x: xStub, y: y1 },
      { x: xStub, y: gap },
      { x: x2 - ARROW_RUN_IN, y: gap },
      { x: x2 - ARROW_RUN_IN, y: y2 },
      { x: x2, y: y2 },
    ];
  }

  /**
   * Draws a dependency by hand: the port at a bar's right end is dragged out and the
   * arrow follows the pointer; every bar this stream may become a predecessor of (see
   * `dependencyTargets`) grows a port at its left end as the pointer comes within
   * {@link PORT_NEAR}, and inside {@link PORT_SNAP} — or anywhere over the target's
   * bar — the arrow snaps to that port and takes its final shape. Releasing while
   * snapped writes the link into the **target's** `depends_on` (it is the one that
   * waits); releasing anywhere else, or Escape, draws nothing. The arrow looks like the
   * one it will become; over a row the rules refuse (a stream outside a substream's
   * group, kin, a cycle) it turns red instead of snapping. The chart scrolls when the
   * pointer nears an edge, like a nest drag.
   */
  private beginLinkDrag(
    event: PointerEvent,
    port: HTMLElement,
    row: StreamRow,
    range: GanttRange,
    dayWidth: number,
  ): void {
    if (event.button !== 0) return;
    const svg = this.depsLayer;
    const chart = this.chartEl;
    const from = this.bars.get(row.path);
    const fromEls = this.rowEls.get(row.path);
    if (!svg || !chart || !from || !fromEls) return;
    event.preventDefault();
    event.stopPropagation();
    this.startDrag();
    chart.addClass("is-linking");
    port.addClass("is-dragging");
    port.setPointerCapture(event.pointerId);

    const x1 = this.barRight(from, range, dayWidth);
    const y1 = fromEls.track.offsetTop + fromEls.track.offsetHeight / 2;
    // Everything the rules let this stream become a predecessor of; the drawn ones
    // (visible, scheduled) get an in-port. Pointing at a row outside `allowed` is
    // refused visibly: the arrow turns red and snaps to nothing.
    const allowed = dependencyTargets(row.path, this.allRows, this.deps, this.tree);
    // The candidate targets with their in-ports, drawn now and dropped on release.
    const targets: {
      path: string;
      port: HTMLElement;
      bar: HTMLElement;
      track: HTMLElement;
      x: number;
      y: number;
    }[] = [];
    for (const path of allowed) {
      const els = this.rowEls.get(path);
      const bar = this.bars.get(path);
      if (!els?.bar || !bar) continue;
      const left = this.barLeft(bar, range, dayWidth) - PORT_GAP - PORT_SIZE;
      const inPort = els.track.createDiv({ cls: "axonite-projects-gantt-port is-in" });
      inPort.style.left = `${left}px`;
      targets.push({
        path,
        port: inPort,
        bar: els.bar,
        track: els.track,
        x: left + PORT_SIZE / 2,
        y: els.track.offsetTop + els.track.offsetHeight / 2,
      });
    }
    const arrow = this.createArrow();
    arrow.classList.add("axonite-projects-gantt-dep", "is-drafting");
    svg.appendChild(arrow);

    let snapped: (typeof targets)[number] | null = null;
    let last = { x: event.clientX, y: event.clientY };
    let autoDx = 0;
    let autoDy = 0;
    let raf = 0;

    const update = (): void => {
      const rect = svg.getBoundingClientRect();
      const px = last.x - rect.left;
      const py = last.y - rect.top;
      let best: (typeof targets)[number] | null = null;
      let bestDist = Infinity;
      for (const target of targets) {
        const dist = Math.hypot(target.x - px, target.y - py);
        target.port.toggleClass("is-near", dist < PORT_NEAR);
        // Over the target's bar counts as on its port — pointer capture keeps
        // `:hover` from moving, so the rectangle is tested by hand.
        const box = target.bar.getBoundingClientRect();
        const over =
          last.x >= box.left && last.x <= box.right && last.y >= box.top && last.y <= box.bottom;
        if (over && bestDist > 0) {
          best = target;
          bestDist = 0;
        } else if (dist < PORT_SNAP && dist < bestDist) {
          best = target;
          bestDist = dist;
        }
      }
      if (snapped !== best) {
        snapped?.port.removeClass("is-snapped");
        best?.port.addClass("is-snapped");
        snapped = best;
      }
      arrow.classList.toggle("is-snapped", snapped !== null);
      // The row under the pointer (the ports and the arrow take no events, the
      // in-ports do — their track is the row too).
      const hovered = document
        .elementFromPoint(last.x, last.y)
        ?.closest<HTMLElement>(".axonite-projects-gantt-track")?.dataset.path;
      arrow.classList.toggle(
        "is-refused",
        snapped === null && hovered !== undefined && hovered !== row.path && !allowed.has(hovered),
      );
      const points = snapped
        ? this.arrowPoints(x1, y1, snapped.x + PORT_SIZE / 2 + PORT_GAP, snapped.y, snapped.track)
        : [
            { x: x1, y: y1 },
            { x: x1 + ARROW_STUB, y: y1 },
            { x: x1 + ARROW_STUB, y: py },
            { x: px, y: py },
          ];
      arrow.setAttribute("d", roundedPath(points));
    };

    const pump = (): void => {
      const scroll = this.scrollEl;
      if (!scroll || (autoDx === 0 && autoDy === 0)) {
        raf = 0;
        return;
      }
      scroll.scrollTop += autoDy;
      scroll.scrollLeft += autoDx;
      update();
      raf = requestAnimationFrame(pump);
    };
    const trackEdges = (x: number, y: number): void => {
      const scroll = this.scrollEl;
      if (!scroll) return;
      const rect = scroll.getBoundingClientRect();
      autoDy = y < rect.top + 28 ? -8 : y > rect.bottom - 28 ? 8 : 0;
      autoDx = x < rect.left + this.state.labelWidth + 28 ? -8 : x > rect.right - 28 ? 8 : 0;
      if ((autoDx !== 0 || autoDy !== 0) && raf === 0) raf = requestAnimationFrame(pump);
    };

    const onMove = (move: PointerEvent): void => {
      last = { x: move.clientX, y: move.clientY };
      update();
      trackEdges(move.clientX, move.clientY);
    };
    const finish = (): void => {
      port.removeEventListener("pointermove", onMove);
      port.removeEventListener("pointerup", onUp);
      port.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      if (raf) cancelAnimationFrame(raf);
      if (port.hasPointerCapture(event.pointerId)) port.releasePointerCapture(event.pointerId);
      port.removeClass("is-dragging");
      chart.removeClass("is-linking");
      arrow.classList.remove("is-refused");
      for (const target of targets) target.port.remove();
      this.endDrag();
    };
    const onUp = (): void => {
      const picked = snapped;
      finish();
      const target = picked ? this.rowByPath.get(picked.path) : undefined;
      if (!target) {
        arrow.remove();
        return;
      }
      // The snapped arrow already has its final shape, so it stays as a stand-in
      // until the vault change redraws the layer (which drops it with the rest);
      // taking it away here would blink the link out for the round trip.
      const next = new Set(predecessorsOf(target.path, this.deps));
      next.add(row.path);
      void this.commitDependencies(target, next).then((ok) => {
        if (!ok) arrow.remove();
      });
    };
    const onCancel = (): void => {
      snapped = null;
      finish();
      arrow.remove();
    };
    const onKey = (key: KeyboardEvent): void => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      onCancel();
    };

    update();
    port.addEventListener("pointermove", onMove);
    port.addEventListener("pointerup", onUp);
    port.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
  }

  /**
   * Drags a stream's **name** onto another one to nest it there. The names column has
   * no other drag, which is what makes the gesture unambiguous — but it does share the
   * cell with the click that opens the note, so the drag arms only after
   * {@link CLICK_SLOP} pixels of travel and then suppresses that click.
   *
   * Dropping on a stream that is itself nested nests under **its** parent: "put this
   * next to that one" is what the gesture looks like, and the hierarchy is one level
   * deep anyway. Dropping clear of the rows, or into the left edge of the names column
   * ({@link UNNEST_ZONE}), detaches the stream back to the top level. Escape cancels.
   * A stream that already has children is not draggable at all — one level means it has
   * nowhere to go.
   */
  private beginNestDrag(event: PointerEvent, label: HTMLElement, row: StreamRow): void {
    this.suppressClick = false;
    if (event.button !== 0) return;
    // Only a real chevron is a control of its own; the placeholder that keeps the
    // titles aligned is part of the name cell and must not block the drag.
    const el = event.target as HTMLElement;
    if (el.closest(".axonite-projects-gantt-row-chevron:not(.is-empty)")) return;
    if (this.tree.childrenOf.has(row.path)) return;

    const originX = event.clientX;
    const originY = event.clientY;
    const current = this.tree.parentOf.get(row.path) ?? null;
    let armed = false;
    let ghost: HTMLElement | null = null;
    let highlighted: HTMLElement | null = null;
    let choice: { parent: string | null } | null = null;
    let autoDy = 0;
    let raf = 0;
    label.setPointerCapture(event.pointerId);

    const pump = (): void => {
      const scroll = this.scrollEl;
      if (!scroll || autoDy === 0) {
        raf = 0;
        return;
      }
      scroll.scrollTop += autoDy;
      raf = requestAnimationFrame(pump);
    };
    // Dragging towards a row that is off-screen scrolls the chart to it.
    const trackEdges = (y: number): void => {
      const scroll = this.scrollEl;
      if (!scroll) return;
      const rect = scroll.getBoundingClientRect();
      autoDy = y < rect.top + 28 ? -8 : y > rect.bottom - 28 ? 8 : 0;
      if (autoDy !== 0 && raf === 0) raf = requestAnimationFrame(pump);
    };

    const resolve = (x: number, y: number): { parent: string | null; ok: boolean } => {
      const scroll = this.scrollEl;
      if (scroll && x < scroll.getBoundingClientRect().left + UNNEST_ZONE) {
        return { parent: null, ok: current !== null };
      }
      // One hit test rather than a scan of every row's rect: it respects the sticky
      // names column's stacking for free, and the ghost takes no events.
      const cell = document
        .elementFromPoint(x, y)
        ?.closest<HTMLElement>(".axonite-projects-gantt-label");
      const path = cell?.dataset.path;
      if (!path) return { parent: null, ok: current !== null };
      if (path === row.path) return { parent: null, ok: false };
      const parent = this.tree.parentOf.get(path) ?? path;
      if (parent === row.path || parent === current) return { parent: null, ok: false };
      return { parent, ok: true };
    };

    const onMove = (move: PointerEvent): void => {
      if (!armed) {
        if (
          Math.abs(move.clientX - originX) <= CLICK_SLOP &&
          Math.abs(move.clientY - originY) <= CLICK_SLOP
        ) {
          return;
        }
        armed = true;
        this.suppressClick = true;
        this.startDrag();
        label.addClass("is-nesting");
        ghost = this.contentEl.createDiv({
          cls: "axonite-projects-gantt-nest-ghost",
          text: row.title,
        });
      }
      if (ghost) {
        ghost.style.left = `${move.clientX + 12}px`;
        ghost.style.top = `${move.clientY + 12}px`;
      }
      const next = resolve(move.clientX, move.clientY);
      choice = next.ok ? { parent: next.parent } : null;
      highlighted?.removeClass("is-drop-target");
      highlighted = (next.ok && next.parent ? this.rowEls.get(next.parent)?.label : null) ?? null;
      highlighted?.addClass("is-drop-target");
      ghost?.toggleClass("is-invalid", !next.ok);
      trackEdges(move.clientY);
    };

    const finish = (): void => {
      label.removeEventListener("pointermove", onMove);
      label.removeEventListener("pointerup", onUp);
      label.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      if (raf) cancelAnimationFrame(raf);
      autoDy = 0;
      if (label.hasPointerCapture(event.pointerId)) label.releasePointerCapture(event.pointerId);
      if (!armed) return;
      label.removeClass("is-nesting");
      highlighted?.removeClass("is-drop-target");
      ghost?.remove();
      this.endDrag();
    };
    const onUp = (): void => {
      const picked = choice;
      finish();
      if (picked) void this.commitParent(row, picked.parent);
    };
    const onCancel = (): void => {
      choice = null;
      finish();
    };
    const onKey = (key: KeyboardEvent): void => {
      if (key.key !== "Escape" || !armed) return;
      key.preventDefault();
      onCancel();
    };

    label.addEventListener("pointermove", onMove);
    label.addEventListener("pointerup", onUp);
    label.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
  }

  /**
   * The row's context menu (on its bar and on its name): open the note, pick the
   * streams it depends on, and — for a scheduled row — clear its dates.
   */
  private openBarMenu(event: MouseEvent, row: StreamRow): void {
    const menu = new Menu();
    menu.setUseNativeMenu(false);
    menu.addItem((item) =>
      item
        .setTitle("Открыть стрим")
        .setIcon("file-text")
        .onClick(() => this.openStream(row.path)),
    );
    if (this.repository.hasTaskBoard(row.path)) {
      menu.addItem((item) =>
        item
          .setTitle("Задачи")
          .setIcon(STREAM_TASKS_ICON)
          .onClick(() => void openStreamTasksTab(this.app.workspace, row.path)),
      );
    }
    menu.addItem((item) =>
      item
        .setTitle("Переименовать")
        .setIcon("pencil")
        .onClick(() => this.beginRename(row)),
    );
    menu.addItem((item) =>
      item
        .setTitle("Цель и DoD")
        .setIcon("target")
        .onClick(() => void openStreamGoalModal(this.app, this.repository, row.path, row.title)),
    );
    menu.addSeparator();
    menu.addItem((item) => {
      item.setTitle("Статус").setIcon(STREAM_STATUS_ICONS[row.status]);
      tintMenuIcon(item, STREAM_STATUS_COLORS[row.status]);
      // `setSubmenu` exists at runtime (Obsidian ≥ 1.4) but is missing from the public
      // typings (see `StreamStatusPanel`).
      const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
      submenu.setUseNativeMenu(false);
      this.fillStatusMenu(submenu, row);
    });
    // A substream's priority is not shown on the chart, so it is not edited here either.
    if (!this.tree.parentOf.has(row.path)) {
      menu.addItem((item) => {
        item.setTitle("Приоритет").setIcon(STREAM_PRIORITY_ICONS[row.priority]);
        tintMenuIcon(item, STREAM_PRIORITY_COLORS[row.priority]);
        const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
        submenu.setUseNativeMenu(false);
        this.fillPriorityMenu(submenu, row);
      });
    }
    menu.addItem((item) => {
      item.setTitle("Тип").setIcon(resolveKindIcon(row.typeIcon ?? undefined) ?? "shapes");
      const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
      submenu.setUseNativeMenu(false);
      this.fillStreamTypeMenu(submenu, row);
    });
    menu.addItem((item) => {
      item.setTitle("Ответственный").setIcon("user");
      const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
      submenu.setUseNativeMenu(false);
      this.fillOwnerMenu(submenu, row);
    });
    menu.addSeparator();
    menu.addItem((item) => this.buildDependsOnItem(item, menu, row));
    menu.addItem((item) => this.buildParentItem(item, menu, row));
    // A new stage goes under a top-level stream; a substream has none of its own.
    if (!this.tree.parentOf.has(row.path)) {
      menu.addItem((item) =>
        item
          .setTitle("Добавить подстрим")
          .setIcon("plus")
          .onClick(() => this.beginDraft(row.path)),
      );
    }
    // Reconciling the plan with the work is a deliberate act, so it is offered rather
    // than applied: the window and its children are allowed to disagree until then.
    const span = rollupBar(
      (this.tree.childrenOf.get(row.path) ?? [])
        .map((child) => this.bars.get(child))
        .filter((bar): bar is Bar => bar !== undefined),
    );
    const own = barOfRow(row);
    if (span && (own === null || own.start !== span.start || own.end !== span.end)) {
      menu.addItem((item) =>
        item
          .setTitle("Подогнать сроки под дочерние")
          .setIcon("calendar-check")
          .onClick(() => void this.commitDates(new Map([[row.path, span]]), row.path)),
      );
    }
    if (own) {
      menu.addItem((item) =>
        item
          .setTitle("Убрать сроки")
          .setIcon("calendar-x")
          .onClick(() => void this.setDates(row.path, null)),
      );
    }
    menu.showAtMouseEvent(event);
  }

  /**
   * «Зависит от…»: a submenu listing the other streams **passing the current filter**
   * (the same set the chart shows — a filter hiding the closed streams keeps them out
   * of here too), the current predecessors ticked; picking one toggles it. A ticked
   * predecessor the filter hides stays listed, so it can still be un-ticked. Streams
   * that (transitively) depend on this row are left out — choosing one would close a
   * cycle.
   */
  private buildDependsOnItem(item: MenuItem, menu: Menu, row: StreamRow): void {
    item.setTitle("Зависит от").setIcon("git-branch");
    const downstream = transitiveSuccessors(row.path, this.deps);
    const predecessors = new Set(
      this.deps.filter((dep) => dep.to === row.path).map((dep) => dep.from),
    );
    const visible = new Set(this.visibleRows.map((other) => other.path));
    // The nesting rules out kin and, for a substream, anything outside its group (see
    // `dependencyAllowed`); a predecessor already set is listed anyway so it can be
    // un-ticked.
    const candidates = this.allRows
      .filter(
        (other) =>
          other.path !== row.path &&
          !downstream.has(other.path) &&
          (predecessors.has(other.path) ||
            (dependencyAllowed(other.path, row.path, this.tree) && visible.has(other.path))),
      )
      .sort((a, b) => a.title.localeCompare(b.title));
    if (candidates.length === 0) {
      item.setDisabled(true);
      return;
    }
    // `setSubmenu` exists at runtime (Obsidian ≥ 1.4) but is missing from the public
    // typings (see `StreamStatusPanel`).
    const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
    submenu.setUseNativeMenu(false);
    for (const other of candidates) {
      submenu.addItem((sub) => {
        sub.setTitle(other.title).setIcon(predecessors.has(other.path) ? "check" : null);
        sub.onClick(() => {
          menu.hide();
          const next = new Set(predecessors);
          if (next.has(other.path)) next.delete(other.path);
          else next.add(other.path);
          void this.commitDependencies(row, next);
        });
      });
    }
  }

  /**
   * «Вложить в…»: a submenu of the **top-level** streams passing the current filter,
   * this row's current parent ticked; picking one nests the stream under it, picking
   * the ticked one detaches it, and «Вынести в корень» does the same explicitly. Only
   * roots are offered because the hierarchy is one level deep — and for the same
   * reason a stream that already has children is offered nothing: nesting it would
   * orphan them (see `buildGanttTree`).
   */
  private buildParentItem(item: MenuItem, menu: Menu, row: StreamRow): void {
    item.setTitle("Вложить в").setIcon("indent");
    const current = this.tree.parentOf.get(row.path) ?? null;
    const visible = new Set(this.visibleRows.map((other) => other.path));
    const candidates =
      (this.tree.childrenOf.get(row.path)?.length ?? 0) > 0
        ? []
        : this.allRows
            .filter(
              (other) =>
                other.path !== row.path &&
                !this.tree.parentOf.has(other.path) &&
                (visible.has(other.path) || other.path === current),
            )
            .sort((a, b) => a.title.localeCompare(b.title));
    if (candidates.length === 0 && current === null) {
      item.setDisabled(true);
      return;
    }
    // `setSubmenu` exists at runtime (Obsidian ≥ 1.4) but is missing from the public
    // typings (see `StreamStatusPanel`).
    const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
    submenu.setUseNativeMenu(false);
    if (current !== null) {
      submenu.addItem((sub) =>
        sub
          .setTitle("Вынести в корень")
          .setIcon("outdent")
          .onClick(() => {
            menu.hide();
            void this.commitParent(row, null);
          }),
      );
      if (candidates.length > 0) submenu.addSeparator();
    }
    for (const other of candidates) {
      submenu.addItem((sub) => {
        sub.setTitle(other.title).setIcon(other.path === current ? "check" : null);
        sub.onClick(() => {
          menu.hide();
          void this.commitParent(row, other.path === current ? null : other.path);
        });
      });
    }
  }

  /** Writes `row`'s `parent` as a link to the stream at `parent`, or clears it for `null`. */
  private async commitParent(row: StreamRow, parent: string | null): Promise<void> {
    if (parent !== null && !this.allRows.some((other) => other.path === parent)) return;
    await this.setParent(row.path, parent);
  }

  /**
   * Writes `row`'s predecessors as `depends_on` links — in the project's row order so
   * the list is stable — keeping the entries that resolved to no stream (a typo the
   * user may still want to fix by hand) at the end.
   */
  private async commitDependencies(
    row: StreamRow,
    predecessors: ReadonlySet<string>,
  ): Promise<boolean> {
    const ordered = this.allRows
      .filter((other) => predecessors.has(other.path))
      .map((other) => other.path);
    return this.setDependencies(row.path, ordered, row.danglingDependsOn);
  }

  private openStream(path: string): void {
    void this.app.workspace.openLinkText(path, this.notePath, false);
  }

  /**
   * The project's stream rows, refreshing {@link notePath} on the way, or `null` when the
   * project is gone from the vault (renamed or deleted while the tab stayed open).
   *
   * @throws {RootFolderMissingError} when the root folder is unset/missing.
   */
  private collectRows(): StreamRow[] | null {
    const { projects } = this.repository.buildTree();
    const project = projects.find((candidate) => candidate.name === this.projectName);
    if (!project) {
      this.notePath = "";
      this.currentProject = null;
      this.teams = [];
      this.periodTracks = [];
      this.persons = [];
      this.absenceKinds = [];
      this.streamTypes = [];
      this.calendar = PLAIN_WEEK;
      return null;
    }
    this.notePath = project.path;
    this.currentProject = project;
    this.teams = project.teams;
    this.periodTracks = project.periodTracks;
    this.projectFolder = project.folder;
    this.persons = project.persons;
    this.absenceKinds = project.absenceKinds;
    this.streamTypes = project.streamTypes;
    this.calendar = project.calendar;
    return project.streams.map((stream) =>
      streamToRow(stream, project.kinds, project.persons, project.streamTypes),
    );
  }

  /**
   * Recomputes {@link health} for the streams of {@link currentProject} that have tasks
   * — top-level ones and substreams (over the tasks of their stage): each one's burndown
   * over every task, its forecast by the teams' sprint capacities. Nothing until those
   * are loaded for the project.
   */
  private computeHealth(): void {
    this.health = new Map();
    const project = this.currentProject;
    if (!project || this.capacities?.project !== project.path) return;
    const capacities = this.capacities.map;
    const persons = new Set(project.persons.map((person) => person.path));
    const today = isoOfDayIndex(todayDayIndex());
    const basis = this.forecastBasis();
    for (const stream of project.streams) {
      if (!stream.end) continue;
      if (stream.status === "done" || stream.status === "canceled") continue;
      try {
        if (!this.repository.hasTaskBoard(stream.path)) continue;
        // Another team's tasks count nowhere (see `foreignTasks.ts`).
        const tasks = markForeignTasks(
          this.repository.listStreamTasks(stream.path, persons),
          project.teams,
          streamEpicOf(stream, project.streams),
        );
        if (tasks.length === 0) continue;
        const burndown = computeBurndown(
          tasks,
          stream.start,
          stream.end,
          today,
          burndownSprints(tasks, project.teams, capacities),
          basis,
          undefined,
          project.calendar,
        );
        const health = streamHealth(stream.status, burndown, tasks);
        if (health) this.health.set(stream.path, health);
      } catch (error) {
        console.error(`Axonite Projects: не удалось оценить стрим ${stream.path}`, error);
      }
    }
  }

  /**
   * Reads the project's teams' sprint capacities anew (the rosters, absences or duty
   * may have changed with the vault) and redraws when they differ from those the
   * health was computed with; a later call drops an earlier one's answer.
   */
  private loadCapacities(): void {
    const project = this.currentProject;
    if (!project) return;
    const token = ++this.capacityToken;
    const load = async (): Promise<Map<string, number>> => {
      const map = new Map<string, number>();
      for (const team of project.teams) {
        try {
          for (const [path, days] of await this.sprintCapacities(project, team))
            map.set(path, days);
        } catch (error) {
          // Without a team's capacities its sprints go by workdays.
          console.error("Axonite Projects: не удалось посчитать ёмкость спринтов", error);
        }
      }
      return map;
    };
    void load().then((map) => {
      if (token !== this.capacityToken || this.currentProject?.path !== project.path) return;
      const key = JSON.stringify([...map].sort(([a], [b]) => a.localeCompare(b)));
      if (this.capacities?.project === project.path && this.capacities.key === key) return;
      this.capacities = { project: project.path, key, map };
      this.refresh();
    });
  }

  /**
   * The health mark in a top-level stream's name cell: red — the deadline will be
   * missed, orange — at risk, green — on track; the tooltip says why, a click opens
   * {@link showHealth}.
   */
  private renderHealthMark(label: HTMLElement, row: StreamRow, health: StreamHealth): void {
    const mark = label.createSpan({ cls: `axonite-projects-gantt-health is-${health.level}` });
    setIcon(mark, health.level === "ok" ? "circle-check" : "circle-alert");
    const head =
      health.level === "late" ? "Не успеваем" : health.level === "risk" ? "Есть риски" : "Успеваем";
    setTooltip(mark, [head, health.summary, ...health.reasons.map((r) => `• ${r}`)].join("\n"));
    // The name cell's own gestures — nest drag, open on click — stay out.
    mark.addEventListener("pointerdown", (event) => event.stopPropagation());
    mark.addEventListener("click", (event) => {
      event.stopPropagation();
      this.showHealth(mark, row, health, head);
    });
  }

  /** The stream's health in a popup under its mark: the summary, the reasons, the burndown's link. */
  private showHealth(
    anchor: HTMLElement,
    row: StreamRow,
    health: StreamHealth,
    head: string,
  ): void {
    if (this.closeHealth) {
      this.closeHealth();
      return;
    }
    const popup = document.body.createDiv({
      cls: `axonite-projects-gantt-health-popup is-${health.level}`,
    });
    popup.createDiv({ cls: "axonite-projects-gantt-health-head", text: head });
    popup.createDiv({ cls: "axonite-projects-gantt-health-summary", text: health.summary });
    for (const reason of health.reasons) {
      const line = popup.createDiv({ cls: "axonite-projects-gantt-health-reason" });
      setIcon(line.createSpan(), "triangle-alert");
      line.createSpan({ text: reason });
    }
    const link = popup.createEl("button", {
      cls: "axonite-projects-gantt-health-open",
      text: "Открыть burndown",
    });
    link.addEventListener("click", () => {
      this.closeHealth?.();
      void openStreamTasksTab(this.app.workspace, row.path, { burndown: true });
    });
    this.closeHealth = attachFilterPopup(popup, anchor, () => {
      this.closeHealth = null;
    });
  }

  private renderHint(parent: HTMLElement, text: string): void {
    parent.createDiv({ cls: "axonite-projects-streams-hint axonite-projects-gantt-hint", text });
  }
}

/** Extras of {@link openProjectGanttTab} for the jump from a stream note. */
export interface OpenGanttOptions {
  /**
   * A leaf to turn into the Gantt page instead of opening a new tab — the stream
   * note's own leaf, so the jump reads as «the note closes, the chart opens». When a
   * Gantt tab of the project already exists, that tab is revealed and this leaf is
   * closed instead.
   */
  replaceLeaf?: WorkspaceLeaf;
  /** Path of a stream to scroll to and flash once the chart is up (see {@link ProjectGanttView.focusStream}). */
  focusStream?: string;
}

/**
 * Opens `project`'s Gantt page in the main tab area, or reveals the one already open
 * for it — the panel's menu never spawns a second tab for the same project. Only the
 * project is passed: the view restores the zoom, the filter and the column width for
 * it from the store. With `options.replaceLeaf` the page takes over that leaf (see
 * {@link OpenGanttOptions}); with `options.focusStream` the landed page scrolls to
 * that stream and flashes its row.
 */
export async function openProjectGanttTab(
  workspace: Workspace,
  project: string,
  options: OpenGanttOptions = {},
): Promise<void> {
  const existing = workspace
    .getLeavesOfType(PROJECT_GANTT_VIEW_TYPE)
    .find((leaf) => ganttProjectOfLeaf(leaf) === project);
  let leaf: WorkspaceLeaf;
  if (existing) {
    leaf = existing;
    await workspace.revealLeaf(leaf);
    await leaf.loadIfDeferred();
    if (options.replaceLeaf && options.replaceLeaf !== leaf) options.replaceLeaf.detach();
  } else {
    leaf = options.replaceLeaf ?? workspace.getLeaf("tab");
    await leaf.setViewState({
      type: PROJECT_GANTT_VIEW_TYPE,
      active: true,
      state: { project } satisfies ProjectGanttViewState,
    });
    await workspace.revealLeaf(leaf);
  }
  if (options.focusStream !== undefined) {
    const view = leaf.view;
    if (view instanceof ProjectGanttView) view.focusStream(options.focusStream);
  }
}

/**
 * Runs the one-shot focus flash on `el`: adds the `is-focus-flash` class (not
 * Obsidian's own `is-flashing`, whose global `!important` rule would paint the
 * element with the yellow search highlight instead) and drops it
 * when the CSS animation ends (or by a timer, should the animation never run — e.g.
 * with reduced motion), so a later jump can flash the same row again.
 */
function flashElement(el: HTMLElement): void {
  el.removeClass("is-focus-flash");
  // Force a style flush so re-adding the class restarts the animation.
  void el.offsetWidth;
  el.addClass("is-focus-flash");
  const done = (): void => {
    el.removeClass("is-focus-flash");
    el.removeEventListener("animationend", done);
    window.clearTimeout(timer);
  };
  const timer = window.setTimeout(done, FLASH_FALLBACK_MS);
  el.addEventListener("animationend", done);
}

/**
 * The project a Gantt leaf shows. Reads the live view when it is built, and falls back
 * to the leaf's persisted state — during a workspace restore the view may still be
 * deferred, and then only the state blob knows the project.
 */
function ganttProjectOfLeaf(leaf: WorkspaceLeaf): string {
  const view = leaf.view;
  if (view instanceof ProjectGanttView && view.project.length > 0) return view.project;
  return readProject(leaf.getViewState().state);
}

/**
 * A sync error as a track's tooltip says it: prefixed with the service, unless the
 * message names it already («интеграция OpsGenie не настроена …»), then capitalised.
 */
function errorText(service: string, error: string): string {
  if (!error.includes(service)) return `${service}: ${error}`;
  return error.charAt(0).toUpperCase() + error.slice(1);
}
