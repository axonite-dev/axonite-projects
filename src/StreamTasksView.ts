import { PLAIN_WEEK } from "@/calendar";
import {
  ItemView,
  Menu,
  Notice,
  Scope,
  setIcon,
  setTooltip,
  TFolder,
  ViewStateResult,
  Workspace,
  WorkspaceLeaf,
} from "obsidian";
import { asNumber, Project, Stream } from "@/model";
import {
  EntityCreateError,
  ProjectsRepository,
  RootFolderMissingError,
  TaskHome,
} from "@/repository";
import { StreamsRefreshTarget } from "@/StreamsWidget";
import { tintMenuIcon } from "@/menuIcons";
import { renderIntegrationLogo } from "@/AxoniteProjectsSettingTab";
import { INTEGRATIONS } from "@/integrations";
import { TaskFilterButton } from "@/TaskFilterPopup";
import { autoLayoutPositions } from "@/taskLayout";
import {
  BurndownPlan,
  BurndownPlanChoice,
  ForecastBasisStore,
  renderBurndown,
} from "@/BurndownChart";
import { burndownSprints, burndownTeam } from "@/burndown";
import type { Team } from "@/teams";
import { plannedTask, withPlannedSprints } from "@/sprintPlan";
import {
  changesTooltip,
  isCreation,
  projectTrackerChanges,
  TrackerChangeRow,
  writeTaskAssignee,
  writeTaskEstimate,
  writeTaskStatus,
} from "@/jiraChanges";
import { renderTaskOverview, sprintDates } from "@/TaskOverview";
import { renderForeignMark, renderTaskCard, taskCardMarks } from "@/TaskCard";
import {
  foreignDay,
  markForeignTasks,
  streamEpicOf,
  withForeignOnOwnSprints,
} from "@/foreignTasks";
import {
  clearGroupClouds,
  cloudPads,
  GROUPED_CLOUD_PAD,
  drawGroupClouds,
  groupClouds,
  groupColors,
  groupNames,
} from "@/taskGroups";
import { GroupNameModal } from "@/GroupNameModal";
import { RedundantLinksModal } from "@/RedundantLinksModal";
import {
  LinkRoutes,
  roundedPath,
  RouteEdge,
  RouteGrid,
  RouteHops,
  routeHops,
  routeLinks,
  RouteSpan,
} from "@/taskRoutes";
import {
  formatEstimate,
  isTrackerTask,
  cellKey,
  cellsAfterMove,
  conflictsAt,
  filterTasks,
  gatherGroups,
  gatherPlacement,
  newConflictsAt,
  placeTasks,
  dropPositions,
  prunePositions,
  redundantLinks,
  sortPositionsByKey,
  StreamTask,
  TASK_FLAG_ICONS,
  TASK_FLAG_LABELS,
  TASK_FLAGS,
  TASK_STATUS_COLORS,
  TASK_STATUS_ICONS,
  TASK_STATUS_LABELS,
  TASK_STATUSES,
  TaskStatus,
  taskDependencyTargets,
  TaskLink,
  taskLinkKey,
  TaskPlacement,
  TaskFilter,
  TaskPosition,
  projectOnSprints,
  SprintGroup,
} from "@/tasks";

/** View type of a stream's tasks screen — also the `data-type` its leaf carries. */
export const STREAM_TASKS_VIEW_TYPE = "axonite-stream-tasks";

/** Icon of the tasks screen (tab, the stream panel's button, the Gantt's menu item). */
export const STREAM_TASKS_ICON = "list-checks";
/** The icon of a task's stage — the substream it is in. */
const STAGE_ICON = "milestone";

/** Persisted leaf state of a tasks screen: the stream note's vault path. */
interface StreamTasksViewState {
  stream: string;
  /** The board's scale (see {@link TASK_ZOOM_MIN} … {@link TASK_ZOOM_MAX}); 1 when absent. */
  zoom?: number;
  /** The board projected on the sprints (see {@link projectOnSprints}); off when absent. */
  sprints?: boolean;
  /** The burndown shown in place of the board; off when absent. */
  burndown?: boolean;
  /** The eagle eye shown in place of the board (see {@link renderTaskOverview}); off when absent. */
  eagle?: boolean;
  /** The burndown's ruler, SP per sprint; none when absent. */
  ruler?: number;
}

/** The board's scale bounds: far enough out to see a large stream whole. */
const TASK_ZOOM_MIN = 0.2;
const TASK_ZOOM_MAX = 1.5;
/** The scales the «−» / «+» buttons step through. */
const TASK_ZOOM_STEPS = [0.2, 0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5];

function clampZoom(zoom: number): number {
  return Math.min(TASK_ZOOM_MAX, Math.max(TASK_ZOOM_MIN, zoom));
}

function readZoom(raw: unknown): number {
  const zoom = raw && typeof raw === "object" ? (raw as StreamTasksViewState).zoom : undefined;
  return typeof zoom === "number" && Number.isFinite(zoom) && zoom > 0 ? clampZoom(zoom) : 1;
}

/** A date as the local day `YYYY-MM-DD`. */
function localDay(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** How many layout changes the undo history keeps. */
const LAYOUT_HISTORY_MAX = 100;

/** Two stored layouts hold the same positions (key order ignored). */
function samePositions(a: Record<string, TaskPosition>, b: Record<string, TaskPosition>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key].slot === b[key]?.slot && a[key].row === b[key]?.row);
}

function readSprints(raw: unknown): boolean {
  return Boolean(raw && typeof raw === "object" && (raw as StreamTasksViewState).sprints === true);
}

function readRuler(raw: unknown): number | undefined {
  const ruler = raw && typeof raw === "object" ? (raw as StreamTasksViewState).ruler : undefined;
  return typeof ruler === "number" && Number.isFinite(ruler) && ruler > 0 ? ruler : undefined;
}

function readBurndown(raw: unknown): boolean {
  return Boolean(raw && typeof raw === "object" && (raw as StreamTasksViewState).burndown === true);
}

function readEagle(raw: unknown): boolean {
  return Boolean(raw && typeof raw === "object" && (raw as StreamTasksViewState).eagle === true);
}

function readStream(raw: unknown): string {
  if (raw && typeof raw === "object" && typeof (raw as StreamTasksViewState).stream === "string") {
    return (raw as StreamTasksViewState).stream;
  }
  return "";
}

/** Gap (px) between a card's edge and its link port. */
const PORT_GAP = 3;
/** Diameter (px) of a link port — keep in step with `.axonite-projects-task-port` in `styles.css`. */
const PORT_SIZE = 14;
/** Distance (px) from the pointer within which a target's port shows up during a link drag. */
const PORT_NEAR = 64;
/** Distance (px) from the pointer within which the dragged arrow snaps to a target's port. */
const PORT_SNAP = 20;
/** Distance (px) from the scroll area's edge at which a link drag scrolls it. */
const AUTOSCROLL_EDGE = 28;
/** How far (px) a press on the board's empty space travels before it draws a selection frame. */
const MARQUEE_SLOP = 4;
/** The radius of a cloud's corners. */
const CLOUD_RADIUS = 12;

/** What the card of a task being created shows: a new local task, `draft`, nothing set. */
const DRAFT_TASK: StreamTask = {
  path: "",
  title: "",
  status: "todo",
  assigneePath: null,
  dependsOn: [],
  dependsOnPaths: [],
  danglingDependsOn: [],
  localDependsOn: [],
  localDependsOnPaths: [],
  flags: ["draft"],
  localOnly: false,
  created: "",
  pullRequests: [],
  planSprintPath: null,
  substreamPath: null,
};

/** An inline field open on the screen; kept across redraws so a vault change does not drop it. */
type TaskEdit =
  | { kind: "draft"; value: string; slot: number; row: number }
  | { kind: "title"; path: string; value: string }
  | { kind: "estimate"; path: string; value: string };

/**
 * Persistence port for the slots the tasks were dragged to by hand, per stream (stream
 * path → task path → slot). The plugin backs it with `data.json`: positions are kept
 * out of the task notes, so a drag does not touch the notes or git.
 */
export interface TaskSlotStore {
  load(stream: string): Record<string, TaskPosition>;
  save(stream: string, slots: Record<string, TaskPosition>): void;
}

/** The tasks filter, one for every tasks screen; `set` stores it and redraws them all. */
export interface TaskFilterStore {
  get(): TaskFilter;
  set(filter: TaskFilter): void;
}

/**
 * What the tasks screen asks of the plugin about the stream's tracker (Задача 19): the
 * state of its last pull, the epic's page, a pull, and the epic menu (link / unlink).
 */
export interface TaskTrackerPort {
  /** The stream's last pull (when, why it failed) and whether one is running. */
  state(stream: string): { at?: Date; error?: string; running: boolean };
  /** The epic's page in the tracker, or `null` while its address is unknown. */
  epicUrl(key: string): string | null;
  /** Pulls the stream's tasks anew (the whole epic). */
  sync(stream: string): void;
  /** The epic's menu — or straight the epic picker for a stream with none. */
  openMenu(stream: string, event: MouseEvent): void;
  /**
   * The changes for the tracker of the tasks at the paths `shown` — to look through, take
   * back, send; `title` names whose they are.
   */
  openChanges(project: Project, title: string, shown: ReadonlySet<string>): void;
  /** Takes back every change of a task in the pool. */
  discard(row: TrackerChangeRow): Promise<void>;
}

/** The radius of an arrow's bends — less where its runs are too short for it. */
const ARROW_RADIUS = 24;
/** How far a backward arrow runs out of the card (and into the next) before it turns. */
const ARROW_STUB = 24;
/** The radius of a routed arrow's bends: its lanes stand a few pixels apart. */
const ROUTE_RADIUS = 10;
/** The half-circle a routed arrow's run hops over a crossing arrow with. */
const HOP_RADIUS = 4;

/**
 * An arrow from a predecessor's right edge to a dependent's left edge, as an SVG path:
 * it leaves and enters horizontally, square to both cards, turning in smooth arcs —
 * across the gap between the columns, or round both cards when the dependent stands
 * left of its predecessor (a conflict), passing `below` under the lower end when both
 * stand in one row.
 */
function curvePath(x1: number, y1: number, x2: number, y2: number, below = 48): string {
  if (Math.abs(y2 - y1) < 0.5 && x2 > x1) return `M${x1},${y1} L${x2},${y2}`;
  if (x2 - x1 >= 2 * ARROW_STUB) {
    const mid = (x1 + x2) / 2;
    return roundedPath(
      [
        [x1, y1],
        [mid, y1],
        [mid, y2],
        [x2, y2],
      ],
      ARROW_RADIUS,
    );
  }
  const midY = Math.abs(y2 - y1) < 2 * ARROW_RADIUS ? Math.max(y1, y2) + below : (y1 + y2) / 2;
  return roundedPath(
    [
      [x1, y1],
      [x1 + ARROW_STUB, y1],
      [x1 + ARROW_STUB, midY],
      [x2 - ARROW_STUB, midY],
      [x2 - ARROW_STUB, y2],
      [x2, y2],
    ],
    ARROW_RADIUS,
  );
}

/**
 * A top-level stream's **tasks screen** (Задача 18): the stream's task notes as cards
 * on a grid — columns are abstract time slots, left to right, rows free lanes, one task
 * per cell (see `placeTasks`): a task stands right after what it waits for unless it
 * was dragged to a column by the grip at its left edge, and a link the columns break is
 * drawn red, the cards at both its ends marked ⚠. The
 * `depends_on` links are arrows between the cards. Tasks are sketched in place — an empty card with a
 * title field, `draft` by default — and their fields are edited on the card: the title
 * and the estimate inline, the status, the assignee and the flags from menus. Links are
 * drawn the way the Gantt draws them: a port at a card's right edge is pulled onto
 * another card, which snaps; a target that would close a cycle turns the arrow red; an
 * arrow's context menu drops it.
 *
 * A main-area leaf, one per stream (see {@link openStreamTasksTab}). It reads the vault
 * on every redraw — the plugin's refresh registry redraws it on any change under the
 * root folder — and keeps nothing of its own but the open inline field.
 */
export class StreamTasksView extends ItemView implements StreamsRefreshTarget {
  private streamPath = "";
  private opened = false;
  private stream: Stream | null = null;
  private project: Project | null = null;
  /**
   * Every task of the stream as the board shows it — a tracked one with its drafts for
   * the tracker (`plannedTask`); renames, deletes and the stored positions need them all.
   */
  private tasks: StreamTask[] = [];
  /** The same tasks as their notes hold them — what a write and the burndown go by. */
  private raw: StreamTask[] = [];
  /** The changes for the tracker of these tasks, the filtered out too (`jiraChanges.ts`). */
  private changes: TrackerChangeRow[] = [];
  /**
   * Every task of the stream's `Tasks/` — for a substream's board, its parent's too: a
   * rename or a delete re-points or drops the links of all of them.
   */
  private siblings: StreamTask[] = [];
  /** Where the tasks live (see `ProjectsRepository.taskHome`); `null` — the stream has none. */
  private home: TaskHome | null = null;
  /** The tasks passing the filter: the ones on the board. */
  private visible: StreamTask[] = [];
  private edit: TaskEdit | null = null;
  /** Set while the DOM is being rebuilt: a field leaving the page then is no blur. */
  private rebuilding = false;
  /** A link drag is running: redraws wait for it ({@link pendingRefresh}). */
  private dragging = false;
  private pendingRefresh = false;
  private scrollEl: HTMLElement | null = null;
  private boardEl: HTMLElement | null = null;
  private linksEl: SVGSVGElement | null = null;
  /** The groups' clouds, under the cards. */
  private groupsEl: SVGSVGElement | null = null;
  /** The groups' names, over the arrows. */
  private groupLabelsEl: SVGSVGElement | null = null;
  /** While tasks are moved: the placeholders standing in the cells they would take. */
  private movePlaceholders: Map<string, HTMLElement> | null = null;
  private cardEls = new Map<string, HTMLElement>();
  /** The grid's cells by `cellKey`. */
  private cellEls = new Map<string, HTMLElement>();
  /** How many columns and rows of cells the grid has (see {@link growGrid}). */
  private gridSize = { columns: 0, rows: 0 };
  private links: TaskLink[] = [];
  /** The arrows as they were last routed, and what for (see {@link routesOf}). */
  private routed: { key: string; routes: LinkRoutes; hops: Map<string, RouteHops> } | null = null;
  /** Where the tasks were put by hand (see {@link TaskSlotStore}). */
  private positions = new Map<string, TaskPosition>();
  private placement: TaskPlacement | null = null;
  /** Keys of the links the slots break (`taskLinkKey`). */
  private conflictKeys = new Set<string>();
  private resizeObserver: ResizeObserver | null = null;
  /**
   * The tasks being moved by a grip and the floating copies that stand for their hidden
   * cards: their arrows are drawn to the copies, so they follow the pointer.
   */
  private floating: Map<string, HTMLElement> | null = null;
  /** The selected tasks (paths): a grip of one of them moves them all. */
  private selection = new Set<string>();
  /**
   * While a task is moved: the conflicts the board would have with it dropped where the
   * placeholder stands (`taskLinkKey`) — the arrows are coloured by these, not by the
   * board's current ones.
   */
  private dragConflictKeys: Set<string> | null = null;
  /** The board's scale — CSS `zoom` on the board, kept in the leaf's state. */
  private zoom = 1;
  private zoomLabel: HTMLElement | null = null;
  /**
   * The board is projected on the sprints: columns grouped under the sprints the tasks
   * are in, plus the future's. A reading only — nothing is moved, created or stored
   * from it, so the board's own positions stay as they were.
   */
  private sprintsMode = false;
  /**
   * The burndown is shown in place of the board (see `renderBurndown`): read-only, like
   * the sprints' projection, with which it does not combine.
   */
  private burndownMode = false;
  /**
   * The eagle eye is shown in place of the board (see `renderTaskOverview`): the sprints'
   * projection as coloured squares fitted to the screen. Read-only; excludes the other two.
   */
  private eagleMode = false;
  /** Stops the burndown's chart (or the eagle eye) from following its size; set while it is drawn. */
  private disposeBurndown: (() => void) | null = null;
  /** The burndown team's sprint capacities, by stream (see {@link loadCapacities}). */
  private capacities: { stream: string; key: string; map: Map<string, number> } | null = null;
  private capacityToken = 0;
  /** The burndown's ruler (SP per sprint), kept in the leaf's state; dropped with another stream. */
  private ruler: number | undefined;
  /** The projection's column groups while {@link sprintsMode} draws them. */
  private sprintGroups: SprintGroup[] | null = null;
  /**
   * The board's layout history: snapshots of the stored positions before each change
   * (a drop, the sort, an unpin, the automatic layout), and the ones undone. In memory,
   * per screen; dropped when the screen shows another stream.
   */
  private undoStack: Array<Record<string, TaskPosition>> = [];
  private redoStack: Array<Record<string, TaskPosition>> = [];

  private readonly filterButton = new TaskFilterButton({
    getFilter: () => this.filterStore.get(),
    onApply: (filter) => {
      this.filterButton.close();
      this.filterStore.set(filter);
    },
  });

  constructor(
    leaf: WorkspaceLeaf,
    private readonly repository: ProjectsRepository,
    /** Joins the plugin's refresh registry; returns the un-registration. */
    private readonly registerHost: (host: StreamsRefreshTarget) => () => void,
    /** «Новый сотрудник…»: the person prompt for the project; resolves to the new person's path. */
    private readonly promptNewPerson: (projectFolder: string) => Promise<string | null>,
    private readonly slotStore: TaskSlotStore,
    private readonly tracker: TaskTrackerPort,
    private readonly filterStore: TaskFilterStore,
    private readonly basisStore: ForecastBasisStore,
    /**
     * The team's person-days by sprint note path — `capacity_days`, else computed from
     * the roster, absences and the duty cache — for the burndown's forecast.
     */
    private readonly sprintCapacities: (
      project: Project,
      team: Team,
    ) => Promise<Map<string, number>>,
  ) {
    super(leaf);
    this.navigation = false;
    // Esc drops the selection, Mod+A selects every task on the board — unless a field
    // has the focus, where both keep their usual meaning.
    this.scope = new Scope(this.app.scope);
    this.scope.register([], "Escape", () => {
      if (this.inField() || this.selection.size === 0) return true;
      this.setSelection(new Set());
      return false;
    });
    // Mod+Z / Mod+Shift+Z (Mod+Y) step through the layout's history.
    const step = (back: boolean) => (): boolean => {
      if (this.inField() || this.sprintsMode || this.burndownMode || this.eagleMode) return true;
      if (back) this.undo();
      else this.redo();
      return false;
    };
    this.scope.register(["Mod"], "z", step(true));
    this.scope.register(["Mod", "Shift"], "z", step(false));
    this.scope.register(["Mod"], "y", step(false));
    this.scope.register(["Mod"], "a", () => {
      if (this.inField() || this.burndownMode || this.eagleMode) return true;
      this.setSelection(new Set(this.visible.map((task) => task.path)));
      return false;
    });
  }

  private inField(): boolean {
    const active = this.contentEl.doc.activeElement;
    return (
      active instanceof HTMLElement && active.closest("input, textarea, [contenteditable]") !== null
    );
  }

  /** Replaces the selection and marks the cards. */
  private setSelection(next: Set<string>): void {
    this.selection = next;
    this.paintSelection();
  }

  private paintSelection(): void {
    for (const [path, card] of this.cardEls)
      card.toggleClass("is-selected", this.selection.has(path));
  }

  /** The stream note this screen shows — the identity {@link openStreamTasksTab} matches on. */
  get streamNotePath(): string {
    return this.streamPath;
  }

  getViewType(): string {
    return STREAM_TASKS_VIEW_TYPE;
  }

  getDisplayText(): string {
    const title = this.stream?.title ?? this.streamPath.split("/").pop()?.replace(/\.md$/, "");
    return title ? `Задачи: ${title}` : "Задачи стрима";
  }

  getIcon(): string {
    return STREAM_TASKS_ICON;
  }

  getState(): Record<string, unknown> {
    return {
      stream: this.streamPath,
      zoom: this.zoom,
      sprints: this.sprintsMode,
      burndown: this.burndownMode,
      eagle: this.eagleMode,
      ...(this.ruler !== undefined ? { ruler: this.ruler } : {}),
    };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const stream = readStream(state);
    this.zoom = readZoom(state);
    this.applyZoom();
    const burndown = readBurndown(state);
    this.ruler = readRuler(state);
    const eagle = !burndown && readEagle(state);
    const sprints = !burndown && !eagle && readSprints(state);
    if (
      stream !== this.streamPath ||
      sprints !== this.sprintsMode ||
      burndown !== this.burndownMode ||
      eagle !== this.eagleMode
    ) {
      if (stream !== this.streamPath) {
        this.undoStack = [];
        this.redoStack = [];
      }
      this.streamPath = stream;
      this.sprintsMode = sprints;
      this.burndownMode = burndown;
      this.eagleMode = eagle;
      this.edit = null;
      this.render();
    }
    await super.setState(state, result);
  }

  protected async onOpen(): Promise<void> {
    this.opened = true;
    this.register(this.registerHost(this));
    // A renamed stream (its note, or the folder holding it) keeps its screen.
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        let next: string | null = null;
        if (oldPath === this.streamPath) next = file.path;
        else if (file instanceof TFolder && this.streamPath.startsWith(`${oldPath}/`)) {
          next = file.path + this.streamPath.slice(oldPath.length);
        }
        if (next === null) return;
        this.streamPath = next;
        this.app.workspace.requestSaveLayout();
      }),
    );
    this.render();
  }

  protected async onClose(): Promise<void> {
    this.opened = false;
    this.filterButton.close();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.disposeBurndown?.();
    this.disposeBurndown = null;
  }

  refresh(): void {
    if (this.dragging) {
      this.pendingRefresh = true;
      return;
    }
    this.render();
  }

  // --- Reading -----------------------------------------------------------------------

  /** Reads the stream, its project and its tasks; `false` when the stream is gone. */
  private loadStream(): boolean {
    this.stream = null;
    this.project = null;
    this.tasks = [];
    this.raw = [];
    this.changes = [];
    this.siblings = [];
    this.visible = [];
    this.home = null;
    const { projects } = this.repository.buildTree();
    for (const project of projects) {
      const stream = project.streams.find((candidate) => candidate.path === this.streamPath);
      if (stream) {
        this.stream = stream;
        this.project = project;
        break;
      }
    }
    if (!this.stream || !this.project) return false;
    const persons = new Set(this.project.persons.map((person) => person.path));
    // A task planned into a sprint locally (`plan_sprint`) stands in it on the sprints'
    // projection, the burndown's strip and the automatic layout — the plan wins over Jira.
    this.home = this.repository.taskHome(this.streamPath);
    // Another team's tasks (in its own sprints) stay on the board but count nowhere, and
    // the sprints' projection stands them in the stream team's sprint theirs ends in.
    const teams = this.project.teams;
    this.raw = markForeignTasks(
      this.repository.listStreamTasks(this.streamPath, persons),
      teams,
      streamEpicOf(this.stream, this.project.streams),
    );
    this.tasks = withForeignOnOwnSprints(
      withPlannedSprints(
        this.raw,
        teams.flatMap((team) => team.sprints),
      ),
      burndownTeam(this.raw, teams),
    ).map((task) => (isTrackerTask(task) ? plannedTask(task) : task));
    this.changes = projectTrackerChanges(
      this.repository,
      this.project,
      new Set(this.raw.map((task) => task.path)),
    ).rows;
    this.siblings =
      this.home?.stagePath === null
        ? this.tasks
        : this.repository.listStreamTasks(this.streamPath, persons, true);
    this.visible = filterTasks(this.tasks, this.filterStore.get());
    return true;
  }

  /**
   * Whose dates the burndown's plan line spans: the stream's own, or the substream its
   * `burndown_plan` names; picking one writes that field.
   */
  private burndownPlan(stream: Stream): BurndownPlan {
    const choice = (s: Stream): BurndownPlanChoice => ({
      path: s.path,
      title: s.title,
      start: s.start,
      end: s.end,
    });
    const choices = [
      choice(stream),
      ...(this.project?.streams ?? [])
        .filter((s) => s.parentPath === stream.path)
        .sort(
          (a, b) =>
            (a.start ?? "9999").localeCompare(b.start ?? "9999") || a.title.localeCompare(b.title),
        )
        .map(choice),
    ];
    const current = choices.find((c) => c.path === stream.burndownPlanPath) ?? choices[0];
    return {
      choices,
      current,
      pick: (path) => {
        void this.repository
          .setStreamBurndownPlan(stream.path, path === stream.path ? null : path)
          .catch((error) => {
            console.error("Axonite Projects: не удалось выбрать план burndown", error);
            new Notice("Axonite Projects: не удалось выбрать план. Подробности в консоли.");
          });
      },
    };
  }

  /**
   * Reads the team's sprint capacities anew (the roster, absences or duty may have
   * changed with the vault) and redraws when they differ from those drawn; a later
   * call drops an earlier one's answer.
   */
  private loadCapacities(project: Project, team: Team): void {
    const token = ++this.capacityToken;
    const stream = this.streamPath;
    void this.sprintCapacities(project, team)
      .then((map) => {
        if (token !== this.capacityToken || stream !== this.streamPath) return;
        const key = JSON.stringify([...map].sort(([a], [b]) => a.localeCompare(b)));
        if (this.capacities?.stream === stream && this.capacities.key === key) return;
        this.capacities = { stream, key, map };
        if (this.burndownMode) this.refresh();
      })
      .catch((error) => {
        console.error("Axonite Projects: не удалось посчитать ёмкость спринтов", error);
        if (token !== this.capacityToken || stream !== this.streamPath) return;
        // Without capacities the forecast goes by workdays.
        if (this.capacities?.stream !== stream) {
          this.capacities = { stream, key: "", map: new Map() };
          if (this.burndownMode) this.refresh();
        }
      });
  }

  /** `true` when the task was dragged into its slot (it no longer follows its dependencies). */
  private isPinned(path: string): boolean {
    return this.positions.get(path)?.slot !== undefined;
  }

  private taskTitle(path: string): string {
    return this.tasks.find((task) => task.path === path)?.title ?? path;
  }

  private personTitle(path: string | null): string | null {
    if (path === null) return null;
    return this.project?.persons.find((person) => person.path === path)?.title ?? null;
  }

  // --- Drawing -----------------------------------------------------------------------

  private render(): void {
    if (!this.opened) return;
    const scrollLeft = this.scrollEl?.scrollLeft ?? 0;
    const scrollTop = this.scrollEl?.scrollTop ?? 0;
    this.rebuilding = true;
    try {
      this.build();
    } finally {
      this.rebuilding = false;
    }
    if (this.scrollEl) {
      this.scrollEl.scrollLeft = scrollLeft;
      this.scrollEl.scrollTop = scrollTop;
    }
    this.layoutLinks();
    this.focusEdit();
    (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
  }

  private build(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("axonite-projects-tasks");
    this.cardEls.clear();
    this.zoomLabel = null;
    this.scrollEl = null;
    this.boardEl = null;
    this.linksEl = null;
    this.groupsEl = null;
    this.groupLabelsEl = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.disposeBurndown?.();
    this.disposeBurndown = null;

    let found: boolean;
    try {
      found = this.streamPath.length > 0 && this.loadStream();
    } catch (error) {
      const message =
        error instanceof RootFolderMissingError
          ? `${error.message} Укажите её в настройках.`
          : "Не удалось прочитать стрим. Подробности в консоли.";
      if (!(error instanceof RootFolderMissingError)) {
        console.error("Axonite Projects: не удалось прочитать задачи", error);
      }
      root.createDiv({ cls: "axonite-projects-tasks-empty", text: message });
      return;
    }
    if (!found || !this.stream) {
      root.createDiv({ cls: "axonite-projects-tasks-empty", text: "Стрим не найден." });
      return;
    }
    this.renderHeader(root, this.stream);
    if (this.home === null) {
      root.createDiv({
        cls: "axonite-projects-tasks-empty",
        text: "Задачи есть только у стримов верхнего уровня и их подстримов.",
      });
      return;
    }
    if (this.burndownMode) {
      const team = burndownTeam(this.tasks, this.project?.teams ?? []);
      const capacities = this.capacities?.stream === this.streamPath ? this.capacities.map : null;
      if (team && this.project) this.loadCapacities(this.project, team);
      if (team && !capacities) {
        root.createDiv({ cls: "axonite-projects-tasks-empty", text: "Считаю ёмкость спринтов…" });
        return;
      }
      // The fact is the tracker's: a status planned but not sent burns nothing yet.
      this.disposeBurndown = renderBurndown(
        root,
        withPlannedSprints(this.raw, this.project?.teams.flatMap((each) => each.sprints) ?? []),
        this.burndownPlan(this.stream),
        localDay(new Date()),
        burndownSprints(this.tasks, this.project?.teams ?? [], capacities ?? undefined),
        this.basisStore,
        {
          value: this.ruler,
          onChange: (value) => {
            this.ruler = value;
            this.app.workspace.requestSaveLayout();
          },
        },
        this.project?.calendar ?? PLAIN_WEEK,
      );
      return;
    }
    if (this.eagleMode) {
      const positions = new Map(Object.entries(this.slotStore.load(this.streamPath)));
      this.disposeBurndown = renderTaskOverview(
        root,
        this.visible,
        projectOnSprints(this.visible, placeTasks(this.visible, positions)),
        {
          today: localDay(new Date()),
          groupColors: groupColors(this.siblings),
          open: (task) => this.openNote(task.path),
        },
      );
      return;
    }

    const scroll = root.createDiv({ cls: "axonite-projects-tasks-scroll" });
    this.scrollEl = scroll;
    const board = scroll.createDiv({ cls: "axonite-projects-tasks-board" });
    this.boardEl = board;
    this.applyZoom();
    // The groups' clouds first, so the cells paint over them.
    const groups = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    groups.classList.add("axonite-projects-tasks-groups");
    board.appendChild(groups);
    this.groupsEl = groups;
    const names = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    names.classList.add("axonite-projects-tasks-group-labels");
    board.appendChild(names);
    this.groupLabelsEl = names;
    // A stream with groups gets wider gaps between its rows: room for the clouds' names.
    board.toggleClass(
      "has-groups",
      this.visible.some((task) => task.group !== undefined),
    );
    // Ctrl / Cmd + wheel — and a trackpad's pinch, which arrives as one — zooms about
    // the pointer.
    scroll.addEventListener(
      "wheel",
      (event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
        this.setZoom(this.zoom * Math.exp((-event.deltaY * unit) / 300), event);
      },
      { passive: false },
    );

    scroll.addEventListener("pointerdown", (event) => this.beginMarquee(event));
    scroll.addEventListener("pointerdown", (event) => this.beginPan(event));
    // The middle button's own click (opening a link in a new tab) is the pan's.
    scroll.addEventListener("auxclick", (event) => {
      if (event.button === 1) event.preventDefault();
    });

    this.positions = new Map(Object.entries(this.slotStore.load(this.streamPath)));
    const shown = new Set(this.visible.map((task) => task.path));
    for (const path of this.selection) if (!shown.has(path)) this.selection.delete(path);
    let placement = placeTasks(this.visible, this.positions);
    this.sprintGroups = null;
    board.toggleClass("is-sprints", this.sprintsMode);
    if (this.sprintsMode) {
      const projection = projectOnSprints(this.visible, placement);
      placement = projection.placement;
      this.sprintGroups = projection.groups;
      if (this.edit?.kind === "draft") this.edit = null;
    } else {
      // Every visual group in a rectangle of its own, whatever rows are stored: a task
      // moved, linked or added since may stand in its way.
      placement = gatherPlacement(placement, this.visible);
    }
    this.placement = placement;
    this.conflictKeys = new Set(placement.conflicts.map(taskLinkKey));
    // An open draft takes the first free cell from its own down (a task created from it
    // took the cell it stood in, so the draft moves on to the next one).
    const draft = this.edit?.kind === "draft" ? this.edit : null;
    if (draft) {
      while (placement.cells.has(cellKey(draft.slot, draft.row))) draft.row++;
    }
    // The occupied columns and rows (at least one, and the draft's), plus one empty of
    // each right of and below them: a task goes at most one column or row further out.
    // The projection adds nothing: no empty column or row to put a task in.
    const extra = this.sprintsMode ? 0 : 1;
    const columns = Math.max(placement.columnCount, (draft?.slot ?? 0) + 1, 1) + extra;
    const rows = Math.max(placement.rowCount, (draft?.row ?? 0) + 1, 1) + extra;
    this.cellEls.clear();
    this.gridSize = { columns: 0, rows: 0 };
    this.growGrid(columns, rows);
    if (this.sprintGroups) this.renderSprintGroups(board, this.sprintGroups, rows);

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("axonite-projects-tasks-links");
    const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
    const marker = document.createElementNS("http://www.w3.org/2000/svg", "marker");
    marker.id = this.markerId();
    marker.setAttribute("viewBox", "0 0 8 8");
    marker.setAttribute("refX", "7");
    marker.setAttribute("refY", "4");
    marker.setAttribute("markerWidth", "7");
    marker.setAttribute("markerHeight", "7");
    marker.setAttribute("markerUnits", "userSpaceOnUse");
    marker.setAttribute("orient", "auto");
    const head = document.createElementNS("http://www.w3.org/2000/svg", "path");
    head.setAttribute("d", "M0,0.5 L7.5,4 L0,7.5 Z");
    marker.appendChild(head);
    defs.appendChild(marker);
    svg.appendChild(defs);
    board.appendChild(svg);
    this.linksEl = svg;

    this.links = placement.links;
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.dragging) this.layoutLinks();
    });
    this.resizeObserver.observe(board);
  }

  /**
   * Grows the grid to `columns` × `rows` cells (it never shrinks here — a redraw lays it
   * out anew): the cells it lacks are made, with the task the placement puts in each,
   * or an empty cell's add button. A drag grows it as the pointer goes past its edge.
   */
  private growGrid(columns: number, rows: number): void {
    const board = this.boardEl;
    const placement = this.placement;
    if (!board || !placement) return;
    const size = this.gridSize;
    if (columns <= size.columns && rows <= size.rows) return;
    const next = { columns: Math.max(columns, size.columns), rows: Math.max(rows, size.rows) };
    board.style.setProperty("--axonite-task-columns", String(next.columns));
    board.style.setProperty("--axonite-task-rows", String(next.rows));
    const byPath = new Map(this.tasks.map((task) => [task.path, task]));
    for (let row = 0; row < next.rows; row++) {
      for (let slot = 0; slot < next.columns; slot++) {
        if (slot < size.columns && row < size.rows) continue;
        const cell = board.createDiv({ cls: "axonite-projects-tasks-cell" });
        cell.style.gridColumn = String(slot + 1);
        // The projection's first grid row is the sprints' heads.
        cell.style.gridRow = String(row + (this.sprintsMode ? 2 : 1));
        this.cellEls.set(cellKey(slot, row), cell);
        const path = placement.cells.get(cellKey(slot, row));
        const task = path === undefined ? undefined : byPath.get(path);
        if (task) this.renderCard(cell, task);
        else if (!this.sprintsMode) this.renderEmptyCell(cell, slot, row);
      }
    }
    this.gridSize = next;
  }

  /**
   * The projection's sprints: a head over each group's columns (the sprint's name and
   * dates, the current one accented; «Будущее» for the tasks in no sprint) and a band
   * behind its cells, alternating, so the groups read apart.
   */
  private renderSprintGroups(board: HTMLElement, groups: SprintGroup[], rows: number): void {
    const today = localDay(new Date());
    groups.forEach((group, index) => {
      const columns = `${group.first + 1} / span ${group.span}`;
      const band = board.createDiv({ cls: "axonite-projects-tasks-sprint-band" });
      band.style.gridColumn = columns;
      band.style.gridRow = `1 / span ${rows + 1}`;
      if (index % 2 === 1) band.addClass("is-odd");
      const head = board.createDiv({ cls: "axonite-projects-tasks-sprint-head" });
      head.style.gridColumn = columns;
      head.style.gridRow = "1";
      const sprint = group.sprint;
      const current =
        sprint?.start !== undefined &&
        sprint.start <= today &&
        (sprint.end === undefined || today <= sprint.end);
      const past = sprint?.end !== undefined && sprint.end < today;
      if (current) {
        head.addClass("is-current");
        band.addClass("is-current");
      }
      if (past) head.addClass("is-past");
      if (!sprint) head.addClass("is-future");
      head.createSpan({
        cls: "axonite-projects-tasks-sprint-name",
        text: sprint ? sprint.name : "Будущее",
      });
      const dates = sprint ? sprintDates(sprint.start, sprint.end) : "вне спринтов";
      if (dates) head.createSpan({ cls: "axonite-projects-tasks-sprint-dates", text: dates });
      head.createSpan({ cls: "axonite-projects-tasks-sprint-count", text: String(group.count) });
      setTooltip(
        head,
        sprint
          ? `${sprint.name}${dates ? ` · ${dates}` : ""}${current ? " · текущий" : ""} · задач: ${group.count}`
          : `Задачи вне спринтов: ${group.count}`,
      );
    });
  }

  private renderHeader(root: HTMLElement, stream: Stream): void {
    const header = root.createDiv({ cls: "axonite-projects-tasks-header" });
    const title = header.createEl("button", {
      cls: "axonite-projects-tasks-title clickable-icon",
    });
    title.type = "button";
    const icon = title.createSpan({ cls: "axonite-projects-tasks-title-icon" });
    setIcon(icon, STREAM_TASKS_ICON);
    title.createSpan({ text: stream.title });
    setTooltip(title, "Открыть заметку стрима");
    title.addEventListener("click", () => this.openNote(this.streamPath));

    const live = this.tasks.filter((task) => task.status !== "canceled");
    const points = live.reduce((sum, task) => sum + (task.estimate ?? 0), 0);
    const done = live
      .filter((task) => task.status === "done")
      .reduce((sum, task) => sum + (task.estimate ?? 0), 0);
    const summary = [`Задач: ${live.length}`];
    if (points > 0) summary.push(`${formatEstimate(done)} из ${formatEstimate(points)} SP готово`);
    const hidden = this.tasks.length - this.visible.length;
    if (hidden > 0) summary.push(`скрыто фильтром: ${hidden}`);
    header.createSpan({ cls: "axonite-projects-tasks-summary", text: summary.join(" · ") });
    this.renderTrackerState(header, stream);
    this.renderChangesButton(header);
    const sprints = header.createEl("button", {
      cls: "axonite-projects-tasks-sprints clickable-icon",
    });
    sprints.type = "button";
    setIcon(sprints, "calendar-range");
    if (this.sprintsMode) sprints.addClass("is-filtered");
    setTooltip(
      sprints,
      this.sprintsMode
        ? "По спринтам · вернуться к доске"
        : "Разложить по спринтам (только просмотр)",
    );
    sprints.addEventListener("click", () => this.toggleSprints());
    const burndown = header.createEl("button", {
      cls: "axonite-projects-tasks-burndown clickable-icon",
    });
    burndown.type = "button";
    setIcon(burndown, "chart-line");
    if (this.burndownMode) burndown.addClass("is-filtered");
    setTooltip(
      burndown,
      this.burndownMode
        ? "Burndown · вернуться к доске"
        : "Burndown: остаток SP по дням против плановой прямой до срока стрима",
    );
    burndown.addEventListener("click", () => this.toggleBurndown());
    const eagle = header.createEl("button", {
      cls: "axonite-projects-tasks-eagle clickable-icon",
    });
    eagle.type = "button";
    setIcon(eagle, "telescope");
    if (this.eagleMode) eagle.addClass("is-filtered");
    setTooltip(
      eagle,
      this.eagleMode
        ? "Обзор · вернуться к доске"
        : "Обзор: все задачи по спринтам цветными квадратами на одном экране",
    );
    eagle.addEventListener("click", () => this.toggleEagle());
    if (this.burndownMode) return;
    if (this.eagleMode) {
      this.filterButton.render(header);
      return;
    }
    if (!this.sprintsMode && this.visible.some((task) => task.trackerKey)) {
      const sort = header.createEl("button", {
        cls: "axonite-projects-tasks-sort clickable-icon",
      });
      sort.type = "button";
      setIcon(sort, "arrow-down-az");
      setTooltip(sort, "Упорядочить по ключу трекера");
      sort.addEventListener("click", () => this.sortByKey());
    }
    if (!this.sprintsMode) this.renderLayoutTools(header);
    this.renderZoom(header);
    this.filterButton.render(header);

    if (this.sprintsMode) return;
    const add = header.createEl("button", { cls: "axonite-projects-tasks-add clickable-icon" });
    add.type = "button";
    setIcon(add, "plus");
    setTooltip(add, "Добавить задачу");
    add.addEventListener("click", () => this.openDraft(0, 0));
  }

  /** The header's removal of the transitive links, automatic layout, undo and redo. */
  private renderLayoutTools(header: HTMLElement): void {
    const group = header.createDiv({ cls: "axonite-projects-tasks-layout" });
    const button = (icon: string, tip: string, enabled: boolean, run: () => void): void => {
      const el = group.createEl("button", { cls: "clickable-icon" });
      el.type = "button";
      setIcon(el, icon);
      setTooltip(el, tip);
      el.disabled = !enabled;
      el.addEventListener("click", run);
    };
    const redundant = redundantLinks(this.visible).length;
    button("unlink", `Удалить транзитивные связи: ${redundant}`, redundant > 0, () =>
      this.dropRedundantLinks(),
    );
    button(
      "wand-sparkles",
      "Разложить автоматически: по зависимостям, с короткими стрелками и меньшим числом пересечений",
      this.visible.length > 0,
      () => this.autoLayout(),
    );
    button("undo-2", "Отменить (⌘/Ctrl + Z)", this.undoStack.length > 0, () => this.undo());
    button("redo-2", "Повторить (⌘/Ctrl + Shift + Z)", this.redoStack.length > 0, () =>
      this.redo(),
    );
  }

  /** Turns the sprints' projection on or off; kept in the leaf's state. */
  private toggleSprints(): void {
    this.sprintsMode = !this.sprintsMode;
    this.burndownMode = false;
    this.eagleMode = false;
    this.edit = null;
    this.setSelection(new Set());
    this.render();
    this.app.workspace.requestSaveLayout();
  }

  /** Turns the burndown on or off (the sprints' projection with it); kept in the leaf's state. */
  private toggleBurndown(): void {
    this.burndownMode = !this.burndownMode;
    this.sprintsMode = false;
    this.eagleMode = false;
    this.edit = null;
    this.setSelection(new Set());
    this.render();
    this.app.workspace.requestSaveLayout();
  }

  /** Turns the eagle eye on or off (the other views with it); kept in the leaf's state. */
  private toggleEagle(): void {
    this.eagleMode = !this.eagleMode;
    this.sprintsMode = false;
    this.burndownMode = false;
    this.edit = null;
    this.setSelection(new Set());
    this.render();
    this.app.workspace.requestSaveLayout();
  }

  /** The header's zoom: «−», the scale (a click returns to 100%), «+» and «fit». */
  private renderZoom(header: HTMLElement): void {
    const group = header.createDiv({ cls: "axonite-projects-tasks-zoom" });
    const out = group.createEl("button", { cls: "clickable-icon" });
    out.type = "button";
    setIcon(out, "zoom-out");
    setTooltip(out, "Отдалить (Ctrl/⌘ + колесо)");
    out.addEventListener("click", () => {
      const next = [...TASK_ZOOM_STEPS].reverse().find((step) => step < this.zoom - 0.005);
      this.setZoom(next ?? TASK_ZOOM_MIN);
    });
    const label = group.createEl("button", {
      cls: "axonite-projects-tasks-zoom-level clickable-icon",
    });
    label.type = "button";
    setTooltip(label, "Масштаб 100%");
    label.addEventListener("click", () => this.setZoom(1));
    this.zoomLabel = label;
    const into = group.createEl("button", { cls: "clickable-icon" });
    into.type = "button";
    setIcon(into, "zoom-in");
    setTooltip(into, "Приблизить (Ctrl/⌘ + колесо)");
    into.addEventListener("click", () => {
      const next = TASK_ZOOM_STEPS.find((step) => step > this.zoom + 0.005);
      this.setZoom(next ?? TASK_ZOOM_MAX);
    });
    const fit = group.createEl("button", { cls: "clickable-icon" });
    fit.type = "button";
    setIcon(fit, "scan");
    setTooltip(fit, "Показать все задачи");
    fit.addEventListener("click", () => this.zoomToFit());
    this.paintZoomLabel();
  }

  private paintZoomLabel(): void {
    this.zoomLabel?.setText(`${Math.round(this.zoom * 100)}%`);
  }

  /** Puts the current scale on the board (and its label). */
  private applyZoom(): void {
    this.boardEl?.style.setProperty("zoom", String(this.zoom));
    this.paintZoomLabel();
  }

  /**
   * What client coordinates are divided by to land in the board's own (the arrows')
   * units: the board's CSS `zoom`, which scales its client boxes.
   */
  private boardScale(): number {
    return this.boardEl ? this.zoom : 1;
  }

  /**
   * Sets the board's scale, keeping the point under `anchor` (else the view's centre)
   * where it was on screen; remembered in the leaf's state.
   */
  private setZoom(value: number, anchor?: { clientX: number; clientY: number }): void {
    const next = clampZoom(value);
    if (Math.abs(next - this.zoom) < 0.001) return;
    const scroll = this.scrollEl;
    const before = this.zoom;
    let at: { x: number; y: number } | null = null;
    if (scroll) {
      const box = scroll.getBoundingClientRect();
      at = anchor
        ? { x: anchor.clientX - box.left, y: anchor.clientY - box.top }
        : { x: box.width / 2, y: box.height / 2 };
    }
    const contentX = scroll && at ? (scroll.scrollLeft + at.x) / before : 0;
    const contentY = scroll && at ? (scroll.scrollTop + at.y) / before : 0;
    this.zoom = next;
    this.applyZoom();
    if (scroll && at) {
      scroll.scrollLeft = contentX * next - at.x;
      scroll.scrollTop = contentY * next - at.y;
    }
    this.layoutLinks();
    this.app.workspace.requestSaveLayout();
  }

  /** Scales the board so every occupied cell fits the view (never above 100%). */
  private zoomToFit(): void {
    const scroll = this.scrollEl;
    const board = this.boardEl;
    const placement = this.placement;
    if (!scroll || !board || !placement) return;
    const lastCell = this.cellEls.get(
      cellKey(Math.max(placement.columnCount, 1) - 1, Math.max(placement.rowCount, 1) - 1),
    );
    if (!lastCell) return;
    const style = getComputedStyle(board);
    const origin = board.getBoundingClientRect();
    const cell = lastCell.getBoundingClientRect();
    const width = (cell.right - origin.left) / this.zoom + parseFloat(style.paddingRight);
    const height = (cell.bottom - origin.top) / this.zoom + parseFloat(style.paddingBottom);
    const zoom = Math.min(1, scroll.clientWidth / width, scroll.clientHeight / height);
    this.setZoom(zoom);
    scroll.scrollLeft = 0;
    scroll.scrollTop = 0;
  }

  /**
   * The stream's epic in the header: the Jira mark and the epic's key (its menu: open,
   * pull, change, unlink) and the pull's state — a spinner while it runs, a warning with
   * the error, else the refresh with the last pull's time; for a stream with no epic,
   * «Эпик Jira», which opens the picker.
   */
  private renderTrackerState(header: HTMLElement, stream: Stream): void {
    const ownerPath = this.home?.ownerPath;
    if (this.home?.stagePath && ownerPath) {
      const owner = this.project?.streams.find((candidate) => candidate.path === ownerPath);
      const parent = header.createEl("button", {
        cls: "axonite-projects-tasks-epic clickable-icon",
      });
      parent.type = "button";
      setIcon(parent.createSpan({ cls: "axonite-projects-tasks-title-icon" }), "corner-left-up");
      parent.createSpan({ text: owner?.title ?? "Стрим" });
      setTooltip(parent, "Задачи стрима целиком");
      parent.addEventListener(
        "click",
        () => void openStreamTasksTab(this.app.workspace, ownerPath),
      );
      return;
    }
    const epic = header.createEl("button", { cls: "axonite-projects-tasks-epic clickable-icon" });
    epic.type = "button";
    epic.appendChild(renderIntegrationLogo(INTEGRATIONS.jira.logo));
    const key = stream.trackerParent;
    epic.createSpan({ text: key ?? "Эпик Jira" });
    if (!key) epic.addClass("is-empty");
    setTooltip(epic, key ? `Эпик ${key}` : "Привязать стрим к эпику Jira");
    epic.addEventListener("click", (event) => this.tracker.openMenu(this.streamPath, event));
    if (!key) return;

    const state = this.tracker.state(this.streamPath);
    const sync = header.createEl("button", { cls: "axonite-projects-tasks-sync clickable-icon" });
    sync.type = "button";
    if (state.running) {
      sync.addClass("is-running");
      setIcon(sync, "loader-circle");
      setTooltip(sync, "Задачи загружаются из Jira…");
      return;
    }
    const time = state.at?.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    if (state.error) {
      sync.addClass("is-error");
      setIcon(sync, "triangle-alert");
      setTooltip(sync, `Не удалось обновить (${time}): ${state.error}\nНажмите, чтобы повторить`);
    } else {
      setIcon(sync, "refresh-cw");
      setTooltip(sync, time ? `Обновлено из Jira в ${time} · обновить` : "Обновить из Jira");
    }
    sync.addEventListener("click", () => this.tracker.sync(this.streamPath));
  }

  /**
   * «Отправить в Jira», right of the pull's button: this screen's changes for Jira,
   * counted (the filter hides none); a click opens them. Always there for a stream with an epic (a substream — its
   * stream's), else only while there are changes.
   */
  private renderChangesButton(header: HTMLElement): void {
    const project = this.project;
    const count = this.changes.reduce((sum, row) => sum + row.changes.length, 0);
    const owner = project?.streams.find((stream) => stream.path === this.home?.ownerPath);
    if (!project || (count === 0 && !owner?.trackerParent)) return;
    const button = header.createEl("button", {
      cls: "axonite-projects-tasks-changes clickable-icon",
    });
    button.type = "button";
    setIcon(button.createSpan({ cls: "axonite-projects-tasks-title-icon" }), "upload");
    if (count > 0) {
      button.addClass("has-changes");
      button.createSpan({ text: String(count) });
    }
    setTooltip(
      button,
      count > 0
        ? `Отправить в Jira — изменений: ${count}`
        : "Отправить в Jira — изменений пока нет",
    );
    button.addEventListener("click", () => {
      const shown = new Set(this.raw.map((task) => task.path));
      this.tracker.openChanges(project, this.stream?.title ?? project.name, shown);
    });
  }

  /** The red «*» after the key (first in the row without one) of a task with changes for Jira, listing them. */
  private renderChangesMark(card: HTMLElement, task: StreamTask): void {
    const row = this.changes.find((each) => each.task.path === task.path);
    const key = card.querySelector(".axonite-projects-task-key");
    if (!row) return;
    const star = createSpan({ cls: "axonite-projects-plan-star", text: "*" });
    if (key) key.after(star);
    else taskCardMarks(card).prepend(star);
    setTooltip(star, changesTooltip(row.changes));
  }

  /**
   * An empty cell: the draft card while one is open in it, else the «Добавить задачу»
   * button, shown only while the pointer is over the cell.
   */
  private renderEmptyCell(cell: HTMLElement, slot: number, row: number): void {
    if (this.edit?.kind === "draft" && this.edit.slot === slot && this.edit.row === row) {
      this.renderCard(cell, DRAFT_TASK, true);
      return;
    }
    // A plain element, not a `<button>`: Obsidian's own button hover (background,
    // shadow) would flash over it.
    const ghost = cell.createDiv({
      cls: "axonite-projects-task-ghost",
      attr: { role: "button", tabindex: "0" },
    });
    ghost.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      this.openDraft(slot, row);
    });
    setIcon(ghost.createSpan({ cls: "axonite-projects-task-ghost-icon" }), "plus");
    // A press keeps the focus where it is, so an open draft elsewhere does not blur and
    // redraw the board from under the click.
    ghost.addEventListener("mousedown", (event) => event.preventDefault());
    ghost.addEventListener("click", () => this.openDraft(slot, row));
  }

  /**
   * A task's title field with the «Enter» / «Esc» keys drawn inside it at the right; the
   * keys do on a click what they do when pressed (a press on them keeps the focus, so
   * the field does not blur first).
   */
  private titleField(
    parent: HTMLElement,
    kind: "draft" | "title",
    placeholder: string,
    on: { enter: () => void; escape: () => void },
  ): HTMLInputElement {
    const field = parent.createDiv({ cls: "axonite-projects-task-field" });
    const input = field.createEl("input", {
      cls: "axonite-projects-task-input",
      attr: { type: "text", placeholder, "data-edit": kind },
    });
    const keys = field.createDiv({ cls: "axonite-projects-task-keys" });
    const key = (label: string, tooltip: string, action: () => void): void => {
      const el = keys.createEl("kbd", { cls: "axonite-projects-task-key-hint", text: label });
      setTooltip(el, tooltip);
      el.addEventListener("mousedown", (event) => event.preventDefault());
      el.addEventListener("click", (event) => {
        event.preventDefault();
        action();
      });
    };
    key("↵", kind === "draft" ? "Enter — добавить и продолжить" : "Enter — сохранить", on.enter);
    key("Esc", "Esc — отменить", on.escape);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        on.enter();
      } else if (event.key === "Escape") {
        event.preventDefault();
        on.escape();
      }
    });
    return input;
  }

  /**
   * A task's card. `draft` draws the card a new task is named in — {@link DRAFT_TASK}
   * with its title field open, exactly as a card being renamed looks — its grip and
   * chips inert, as there is no note yet to move or change.
   */
  private renderCard(cell: HTMLElement, task: StreamTask, draft = false): void {
    // Only the broken link's arrow is red; both ends carry a ⚠ explaining it.
    const conflicts = this.placement?.conflicts ?? [];
    const waits = conflicts.filter((link) => link.to === task.path);
    const awaited = conflicts.filter((link) => link.from === task.path);
    // Another team's task is ready at its sprint's end (see `projectOnSprints`).
    const foreignEnd = (path: string): string | undefined => {
      const other = this.tasks.find((each) => each.path === path)?.otherTeam;
      if (!other) return undefined;
      const sprint = other.sprint;
      if (!sprint) return "у этой задачи другой команды нет спринта";
      return `спринт другой команды «${sprint.name}» кончается ${sprint.end ? foreignDay(sprint.end) : "позже"}`;
    };
    const conflict =
      waits.length > 0 || awaited.length > 0
        ? [
            "Зависимость нарушена:",
            ...waits.map((link) => {
              const end = foreignEnd(link.from);
              return end
                ? `ждёт «${this.taskTitle(link.from)}», а ${end}`
                : `ждёт «${this.taskTitle(link.from)}», а стоит не правее`;
            }),
            ...awaited.map((link) => {
              const end = foreignEnd(task.path);
              return end
                ? `«${this.taskTitle(link.to)}» ждёт её, а ${end}`
                : `«${this.taskTitle(link.to)}» ждёт её, а стоит не правее`;
            }),
          ].join("\n")
        : undefined;
    const card = renderTaskCard(cell, task, {
      personName: (path) => this.personTitle(path),
      draft,
      conflict,
      trackerEditable: true,
      renderTitle: (head) => this.renderCardTitle(head, task, draft),
      renderEstimate: (meta) => this.renderEstimateField(meta, task),
      onTitle: () => this.beginEdit({ kind: "title", path: task.path, value: task.title }),
      onOpen: () => this.openNote(task.path),
      onStatus: (event) => {
        const menu = new Menu();
        menu.setUseNativeMenu(false);
        this.fillStatusMenu(menu, task);
        menu.showAtMouseEvent(event);
      },
      onEstimate: () =>
        this.beginEdit({
          kind: "estimate",
          path: task.path,
          value: task.estimate === undefined ? "" : formatEstimate(task.estimate),
        }),
      onAssignee: (event) => {
        const menu = new Menu();
        menu.setUseNativeMenu(false);
        this.fillAssigneeMenu(menu, task);
        menu.showAtMouseEvent(event);
      },
      onFlags: (event) => {
        const menu = new Menu();
        menu.setUseNativeMenu(false);
        this.fillFlagsMenu(menu, task);
        menu.showAtMouseEvent(event);
      },
    });
    if (!draft) {
      this.renderStageMark(card, task);
      renderForeignMark(card, task);
      this.renderChangesMark(card, task);
    }
    if (!draft) {
      this.cardEls.set(task.path, card);
      if (this.selection.has(task.path)) card.addClass("is-selected");
      // ⌘ / Ctrl / Shift + click adds the task to the selection or takes it out — caught
      // before the card's own clicks (the title's edit, the chips' menus).
      card.addEventListener(
        "click",
        (event) => {
          if (!(event.metaKey || event.ctrlKey || event.shiftKey)) return;
          if ((event.target as HTMLElement).closest("input")) return;
          event.preventDefault();
          event.stopPropagation();
          const next = new Set(this.selection);
          if (next.has(task.path)) next.delete(task.path);
          else next.add(task.path);
          this.setSelection(next);
        },
        true,
      );
    }

    const grip = createDiv({ cls: "axonite-projects-task-grip" });
    card.prepend(grip);
    setIcon(grip, "grip-vertical");
    setTooltip(
      grip,
      this.isPinned(task.path)
        ? "Перетащите в другую колонку · стоит здесь вручную"
        : "Перетащите в другую колонку",
      { delay: 600 },
    );
    if (this.isPinned(task.path)) grip.addClass("is-pinned");
    if (draft || this.sprintsMode) grip.setAttribute("inert", "");
    else grip.addEventListener("pointerdown", (event) => this.beginMoveDrag(event, task));

    if (draft) return;

    const port = card.createDiv({ cls: "axonite-projects-task-port is-out" });
    setIcon(port, "plus");
    setTooltip(port, "Потяните на задачу, которая ждёт эту", { delay: 600 });
    port.addEventListener("pointerdown", (event) => this.beginLinkDrag(event, port, task));

    card.addEventListener("dblclick", (event) => {
      if ((event.target as HTMLElement).closest("button, input, a, .axonite-projects-task-grip"))
        return;
      this.openNote(task.path);
    });
    card.addEventListener("contextmenu", (event) => {
      if ((event.target as HTMLElement).closest("input")) return;
      event.preventDefault();
      this.openCardMenu(event, task);
    });
    card.addEventListener("pointerenter", () => this.highlightLinks(task.path, true));
    card.addEventListener("pointerleave", () => this.highlightLinks(task.path, false));
  }

  /** The title as an edit field — a draft's or a rename's; `false` — the plain title. */
  private renderCardTitle(head: HTMLElement, task: StreamTask, draft: boolean): boolean {
    if (draft) {
      const input = this.titleField(head, "draft", "Название задачи", {
        enter: () => void this.commitDraft(input),
        escape: () => this.closeEdit(),
      });
      input.value = this.edit?.kind === "draft" ? this.edit.value : "";
      input.addEventListener("input", () => {
        if (this.edit?.kind === "draft") this.edit.value = input.value;
      });
      input.addEventListener("blur", () => {
        if (this.rebuilding || this.edit?.kind !== "draft") return;
        if (input.value.trim().length > 0) void this.commitDraft(input, true);
        else this.closeEdit();
      });
      return true;
    }
    if (this.edit?.kind === "title" && this.edit.path === task.path) {
      const edit = this.edit;
      const input = this.titleField(head, "title", "", {
        enter: () => void this.commitTitle(task, input.value),
        escape: () => this.closeEdit(),
      });
      input.value = edit.value;
      input.addEventListener("input", () => (edit.value = input.value));
      input.addEventListener("blur", () => {
        if (!this.rebuilding && this.edit === edit) void this.commitTitle(task, input.value);
      });
      return true;
    }
    return false;
  }

  /** The estimate as an edit field while it is edited; `false` — the chip. */
  private renderEstimateField(meta: HTMLElement, task: StreamTask): boolean {
    if (this.edit?.kind !== "estimate" || this.edit.path !== task.path) return false;
    const edit = this.edit;
    const input = meta.createEl("input", {
      cls: "axonite-projects-task-input is-estimate",
      attr: { type: "text", inputmode: "decimal", placeholder: "SP", "data-edit": "estimate" },
    });
    input.value = edit.value;
    input.addEventListener("input", () => (edit.value = input.value));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        void this.commitEstimate(task, input.value);
      } else if (event.key === "Escape") {
        event.preventDefault();
        this.closeEdit();
      }
    });
    input.addEventListener("blur", () => {
      if (!this.rebuilding && this.edit === edit) void this.commitEstimate(task, input.value);
    });
    return true;
  }

  // --- Menus -------------------------------------------------------------------------

  private openCardMenu(event: MouseEvent, task: StreamTask): void {
    const menu = new Menu();
    menu.setUseNativeMenu(false);
    menu.addItem((item) =>
      item
        .setTitle("Открыть заметку")
        .setIcon("file-text")
        .onClick(() => this.openNote(task.path)),
    );
    menu.addItem((item) =>
      item
        .setTitle("Переименовать")
        .setIcon("pencil")
        .onClick(() => this.beginEdit({ kind: "title", path: task.path, value: task.title })),
    );
    menu.addSeparator();
    menu.addItem((item) => {
      item.setTitle("Статус").setIcon(TASK_STATUS_ICONS[task.status]);
      tintMenuIcon(item, TASK_STATUS_COLORS[task.status]);
      const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
      submenu.setUseNativeMenu(false);
      this.fillStatusMenu(submenu, task);
    });
    menu.addItem((item) =>
      item
        .setTitle("Оценка")
        .setIcon("hash")
        .onClick(() =>
          this.beginEdit({
            kind: "estimate",
            path: task.path,
            value: task.estimate === undefined ? "" : formatEstimate(task.estimate),
          }),
        ),
    );
    menu.addItem((item) => {
      item.setTitle("Исполнитель").setIcon("user");
      const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
      submenu.setUseNativeMenu(false);
      this.fillAssigneeMenu(submenu, task);
    });
    this.fillGroupMenu(menu, task);
    this.fillStageItem(menu, task);
    if (this.isPinned(task.path)) {
      menu.addItem((item) =>
        item
          .setTitle("Вернуть на место по зависимостям")
          .setIcon("undo-2")
          .onClick(() => this.unpin(task.path)),
      );
    }
    menu.addSeparator();
    this.fillFlagsMenu(menu, task);
    menu.addSeparator();
    const changed = this.changes.find((row) => row.task.path === task.path);
    // A new task is kept from Jira by «Не отправлять в трекер» above.
    if (changed && !isCreation(changed.changes)) {
      menu.addItem((item) =>
        item
          .setTitle("Отменить изменения для Jira")
          .setIcon("undo-2")
          .onClick(() => void this.run(() => this.tracker.discard(changed))),
      );
    }
    menu.addItem((item) =>
      item
        .setTitle("Удалить задачу")
        .setIcon("trash-2")
        .setWarning(true)
        .onClick(() => void this.run(() => this.repository.deleteTask(task, this.siblings))),
    );
    menu.showAtMouseEvent(event);
  }

  /**
   * The card menu's group items, for the selection when the card is in it, else for the
   * card alone: «Сгруппировать» — the stream's groups and «Новая группа…» (straight the
   * name's prompt while there is none) — and «Убрать из группы».
   */
  private fillGroupMenu(menu: Menu, task: StreamTask): void {
    const paths = this.selection.has(task.path) ? [...this.selection] : [task.path];
    const targets = this.tasks.filter((candidate) => paths.includes(candidate.path));
    if (targets.length === 0) return;
    const names = groupNames(this.tasks);
    const ask = (): void =>
      new GroupNameModal(
        this.app,
        targets.length,
        (name) => void this.setGroup(targets, name),
      ).open();
    const title = targets.length > 1 ? `Сгруппировать (${targets.length})` : "Сгруппировать";
    menu.addItem((item) => {
      item.setTitle(names.length > 0 ? title : `${title}…`).setIcon("group");
      if (names.length === 0) {
        item.onClick(ask);
        return;
      }
      const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
      submenu.setUseNativeMenu(false);
      for (const name of names) {
        submenu.addItem((sub) =>
          sub
            .setTitle(name)
            .setChecked(targets.every((target) => target.group === name))
            .onClick(() => void this.setGroup(targets, name)),
        );
      }
      submenu.addSeparator();
      submenu.addItem((sub) => sub.setTitle("Новая группа…").setIcon("plus").onClick(ask));
    });
    if (targets.some((target) => target.group !== undefined)) {
      menu.addItem((item) =>
        item
          .setTitle("Убрать из группы")
          .setIcon("ungroup")
          .onClick(() => void this.setGroup(targets, null)),
      );
    }
  }

  /** The substreams of the stream whose tasks these are — the stages a task may be in. */
  private stages(): Stream[] {
    const owner = this.home?.ownerPath;
    if (!owner) return [];
    return (this.project?.streams ?? [])
      .filter((stream) => stream.parentPath === owner && this.repository.hasTaskBoard(stream.path))
      .sort(
        (a, b) =>
          (a.start ?? "9999").localeCompare(b.start ?? "9999") || a.title.localeCompare(b.title),
      );
  }

  /** The card menu's «Этап» item, while the stream has substreams. */
  private fillStageItem(menu: Menu, task: StreamTask): void {
    if (this.stages().length === 0) return;
    menu.addItem((item) => {
      item.setTitle(this.stageCount(task, "Этап")).setIcon(STAGE_ICON);
      const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
      submenu.setUseNativeMenu(false);
      this.fillStageMenu(submenu, task);
    });
  }

  private stageCount(task: StreamTask, title: string): string {
    const count = this.stageTargets(task).length;
    return count > 1 ? `${title} (${count})` : title;
  }

  /** The selection when the card is in it, else the card alone. */
  private stageTargets(task: StreamTask): StreamTask[] {
    const paths = this.selection.has(task.path) ? [...this.selection] : [task.path];
    const found = this.tasks.filter((candidate) => paths.includes(candidate.path));
    return found.length > 0 ? found : [task];
  }

  /**
   * The stream's substreams with the task's ticked, then «Без этапа»; a pick moves the
   * selection when the card is in it. On a substream's board a task moved elsewhere
   * leaves it.
   */
  private fillStageMenu(menu: Menu, task: StreamTask): void {
    const targets = this.stageTargets(task);
    for (const stage of this.stages()) {
      menu.addItem((item) =>
        item
          .setTitle(stage.title)
          .setChecked(targets.every((target) => target.substreamPath === stage.path))
          .onClick(() => void this.setStage(targets, stage.path)),
      );
    }
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Без этапа")
        .setChecked(targets.every((target) => target.substreamPath === null))
        .onClick(() => void this.setStage(targets, null)),
    );
  }

  private async setStage(targets: readonly StreamTask[], stagePath: string | null): Promise<void> {
    for (const task of targets) {
      if (task.substreamPath === stagePath) continue;
      if (!(await this.run(() => this.repository.setTaskSubstream(task.path, stagePath)))) break;
    }
  }

  /**
   * The card's stage mark on the stream's own board: the substream's name, a click
   * opening the stage menu.
   */
  private renderStageMark(card: HTMLElement, task: StreamTask): void {
    if (this.home?.stagePath !== null || task.substreamPath === null) return;
    const stage = this.project?.streams.find((stream) => stream.path === task.substreamPath);
    if (!stage) return;
    // Right after the tracker key, so the pull requests and «open» keep their places.
    const top = taskCardMarks(card);
    const mark = createEl("button", { cls: "axonite-projects-task-stage clickable-icon" });
    const key = top.querySelector(".axonite-projects-task-key");
    top.insertBefore(mark, key ? key.nextSibling : top.firstChild);
    mark.type = "button";
    setIcon(mark.createSpan({ cls: "axonite-projects-task-stage-icon" }), STAGE_ICON);
    mark.createSpan({ cls: "axonite-projects-task-stage-name", text: stage.title });
    setTooltip(mark, `Этап: ${stage.title}`);
    mark.addEventListener("click", (event) => {
      const menu = new Menu();
      menu.setUseNativeMenu(false);
      this.fillStageMenu(menu, task);
      menu.showAtMouseEvent(event);
    });
  }

  /**
   * Puts the tasks into the group `name` (`null` — out of their groups). Every board
   * gathers a group into a rectangle as it draws; here the rows that gives are stored
   * too, as a step of the layout's history.
   */
  private async setGroup(targets: readonly StreamTask[], name: string | null): Promise<void> {
    const changed = targets.filter((task) => (task.group ?? null) !== name);
    if (changed.length === 0) return;
    if (name !== null && !this.sprintsMode) {
      const paths = new Set(changed.map((task) => task.path));
      const visible = this.visible.map((task) =>
        paths.has(task.path) ? { ...task, group: name } : task,
      );
      this.savePositions(
        prunePositions(this.tasks, this.gatheredPositions(visible, this.positions)),
      );
    }
    for (const task of changed) {
      if (!(await this.run(() => this.repository.setTaskGroup(task.path, name)))) break;
    }
  }

  /**
   * The positions with the rows of `visible` gathered by their groups (see
   * `gatherPlacement`): the columns and pins stay.
   */
  private gatheredPositions(
    visible: readonly StreamTask[],
    positions: ReadonlyMap<string, TaskPosition>,
  ): Map<string, TaskPosition> {
    const placement = gatherPlacement(placeTasks(visible, positions), visible);
    const next = new Map(positions);
    for (const task of visible) {
      const row = placement.rowOf.get(task.path);
      if (row !== undefined) next.set(task.path, { ...next.get(task.path), row });
    }
    return next;
  }

  private fillStatusMenu(menu: Menu, task: StreamTask): void {
    for (const status of TASK_STATUSES) {
      menu.addItem((item) => {
        item
          .setTitle(TASK_STATUS_LABELS[status])
          .setIcon(TASK_STATUS_ICONS[status])
          .setChecked(status === task.status)
          .onClick(() => {
            if (status !== task.status) void this.setStatus(task, status);
          });
        tintMenuIcon(item, TASK_STATUS_COLORS[status]);
      });
    }
  }

  private fillAssigneeMenu(menu: Menu, task: StreamTask): void {
    const persons = this.project?.persons ?? [];
    for (const person of persons) {
      menu.addItem((item) =>
        item
          .setTitle(person.title)
          .setIcon("user")
          .setChecked(person.path === task.assigneePath)
          .onClick(() => {
            if (person.path !== task.assigneePath) {
              void this.setAssignee(task, person.path);
            }
          }),
      );
    }
    if (task.assignee !== undefined) {
      menu.addItem((item) =>
        item
          .setTitle("Без исполнителя")
          .setIcon("user-x")
          .onClick(() => void this.setAssignee(task, null)),
      );
    }
    if (persons.length > 0) menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Новый сотрудник…")
        .setIcon("user-plus")
        .onClick(() => {
          const project = this.project;
          if (!project) return;
          void this.promptNewPerson(project.folder).then((path) => {
            if (path !== null) {
              void this.setAssignee(task, path);
            }
          });
        }),
    );
  }

  /**
   * The flags' items, for the selection when the card is in it, else for the card
   * alone: a flag is ticked while every target has it, and a click sets it on all of
   * them — or takes it off all, when every one has it.
   */
  private fillFlagsMenu(menu: Menu, task: StreamTask): void {
    const paths = this.selection.has(task.path) ? [...this.selection] : [task.path];
    const found = this.tasks.filter((candidate) => paths.includes(candidate.path));
    const targets = found.length > 0 ? found : [task];
    const count = targets.length > 1 ? ` (${targets.length})` : "";
    for (const flag of TASK_FLAGS) {
      const on = targets.every((target) => target.flags.includes(flag));
      menu.addItem((item) =>
        item
          .setTitle(`${TASK_FLAG_LABELS[flag]}${count}`)
          .setIcon(TASK_FLAG_ICONS[flag])
          .setChecked(on)
          .onClick(
            () =>
              void this.run(async () => {
                for (const target of targets) {
                  if (target.flags.includes(flag) !== on) continue;
                  const next = TASK_FLAGS.filter((f) =>
                    f === flag ? !on : target.flags.includes(f),
                  );
                  await this.repository.setTaskFlags(target.path, next);
                }
              }),
          ),
      );
    }
    const localOnly = targets.every((target) => target.localOnly);
    menu.addItem((item) =>
      item
        .setTitle(`Не отправлять в трекер${count}`)
        .setIcon("cloud-off")
        .setChecked(localOnly)
        .onClick(
          () =>
            void this.run(async () => {
              for (const target of targets) {
                if (target.localOnly !== localOnly) continue;
                await this.repository.setTaskLocalOnly(target.path, !localOnly);
              }
            }),
        ),
    );
  }

  // --- Writes ------------------------------------------------------------------------

  /** Runs a write, reporting a failure as a notice; the vault change redraws the screen. */
  private async run(write: () => Promise<unknown>): Promise<boolean> {
    try {
      await write();
      return true;
    } catch (error) {
      if (error instanceof EntityCreateError) {
        new Notice(`Axonite Projects: ${error.message}`);
      } else {
        console.error("Axonite Projects: не удалось изменить задачу", error);
        new Notice("Axonite Projects: не удалось изменить задачу. Подробности в консоли.");
      }
      return false;
    }
  }

  private async setStatus(task: StreamTask, status: TaskStatus): Promise<void> {
    await this.run(() => writeTaskStatus(this.repository, this.rawTask(task), status));
  }

  private async setAssignee(task: StreamTask, personPath: string | null): Promise<void> {
    await this.run(() => writeTaskAssignee(this.repository, this.rawTask(task), personPath));
  }

  /** The task as its note holds it — what a draft for the tracker is weighed against. */
  private rawTask(task: StreamTask): StreamTask {
    return this.raw.find((candidate) => candidate.path === task.path) ?? task;
  }

  /** Opens the draft card in `slot`; a title typed into a draft open elsewhere is created first. */
  /**
   * Opens the draft card in the cell (`slot`, `row`) — or the first free one below it;
   * a title typed into a draft open elsewhere is created first.
   */
  private openDraft(slot: number, row: number): void {
    if (this.sprintsMode) return;
    const current = this.edit;
    if (current?.kind === "draft") {
      if (current.slot === slot && current.row === row) {
        this.focusEdit();
        return;
      }
      const title = current.value.trim();
      if (title.length > 0) void this.createInCell(title, current.slot, current.row);
    }
    this.beginEdit({ kind: "draft", value: "", slot, row });
  }

  /**
   * Creates a task titled `title` in the cell (`slot`, `row`): a draft note, kept in that
   * row, and pinned to the slot unless it is the first one (a new task waits for
   * nothing, so it stands there anyway).
   */
  private async createInCell(title: string, slot: number, row: number): Promise<boolean> {
    return this.run(async () => {
      const file = await this.repository.createTask(this.streamPath, title);
      const next = new Map(this.positions);
      next.set(file.path, { ...(slot === 0 ? {} : { slot }), row });
      this.positions = next;
      this.slotStore.save(this.streamPath, Object.fromEntries(next));
    });
  }

  private beginEdit(edit: TaskEdit): void {
    this.edit = edit;
    this.render();
  }

  private closeEdit(): void {
    this.edit = null;
    this.render();
  }

  /** Focuses the open inline field after a redraw, the caret at its end. */
  private focusEdit(): void {
    if (!this.edit) return;
    const input = this.contentEl.querySelector<HTMLInputElement>(
      `input[data-edit="${this.edit.kind}"]`,
    );
    if (!input) return;
    input.focus();
    const end = input.value.length;
    input.setSelectionRange(end, end);
    if (this.edit.kind === "draft") input.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  /**
   * Creates a task from the draft field. The field is emptied at once so the next
   * title can be typed while the note is written; `close` (a blur) ends the sketching.
   */
  private async commitDraft(input: HTMLInputElement, close = false): Promise<void> {
    const title = input.value.trim();
    if (title.length === 0) {
      if (close) this.closeEdit();
      return;
    }
    const slot = this.edit?.kind === "draft" ? this.edit.slot : 0;
    const row = this.edit?.kind === "draft" ? this.edit.row : 0;
    input.value = "";
    if (this.edit?.kind === "draft") this.edit.value = "";
    if (close) this.edit = null;
    const ok = await this.createInCell(title, slot, row);
    if (!ok && this.edit?.kind === "draft" && this.edit.value === "") {
      this.edit.value = title;
      this.render();
    }
  }

  private async commitTitle(task: StreamTask, value: string): Promise<void> {
    const title = value.trim();
    this.edit = null;
    if (title.length === 0 || title === task.title) {
      this.render();
      return;
    }
    this.render();
    await this.run(() => this.repository.renameTask(task, title, this.siblings));
  }

  private async commitEstimate(task: StreamTask, value: string): Promise<void> {
    const text = value.trim();
    const estimate = text.length === 0 ? null : asNumber(text);
    if (estimate === undefined || (estimate !== null && estimate < 0)) {
      new Notice("Axonite Projects: оценка — неотрицательное число story points.");
      return;
    }
    this.edit = null;
    this.render();
    if (estimate === (task.estimate ?? null)) return;
    await this.run(() => writeTaskEstimate(this.repository, this.rawTask(task), estimate));
  }

  private openNote(path: string): void {
    void this.app.workspace.openLinkText(path, this.streamPath, "tab");
  }

  // --- Links -------------------------------------------------------------------------

  private markerId(): string {
    return `axonite-tasks-arrow-${(this.leaf as unknown as { id?: string }).id ?? "leaf"}`;
  }

  /** A card's box relative to the board (which scrolls with its cards). */
  private cardBox(card: HTMLElement): {
    left: number;
    right: number;
    mid: number;
    half: number;
  } {
    const board = this.boardEl as HTMLElement;
    const origin = board.getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    // Client boxes are on-screen; the arrows are drawn in the (zoomed) board's units.
    const scale = this.boardScale();
    return {
      left: (rect.left - origin.left) / scale,
      right: (rect.right - origin.left) / scale,
      mid: (rect.top - origin.top + rect.height / 2) / scale,
      half: rect.height / 2 / scale,
    };
  }

  /**
   * The grid as the router sees it: the columns' and rows' spans measured on the first
   * row's and column's cells, and the cells a card or a placeholder stands in.
   */
  private routeGrid(): RouteGrid {
    const { columns, rows } = this.gridSpans();
    const occupied = new Set<string>();
    for (const [key, el] of this.cellEls) {
      for (const child of Array.from(el.children)) {
        const cls = child.classList;
        if (
          (cls.contains("axonite-projects-task-card") && !cls.contains("is-moving")) ||
          cls.contains("axonite-projects-task-placeholder")
        ) {
          occupied.add(key);
          break;
        }
      }
    }
    return { columns, rows, occupied };
  }

  /** The columns' and rows' spans in the board's units, measured on the first row's and column's cells. */
  private gridSpans(): { columns: RouteSpan[]; rows: RouteSpan[] } {
    return this.styledSpans() ?? this.measuredSpans();
  }

  /**
   * The grid's spans from its CSS — the tracks, the gaps, the padding — in the board's own
   * units. Unlike the cells' client boxes these do not change with the zoom, so neither
   * does a route chosen on them (two corridors near a tie no longer swap as the scale
   * moves). `null` when the tracks cannot be read.
   */
  private styledSpans(): { columns: RouteSpan[]; rows: RouteSpan[] } | null {
    const board = this.boardEl as HTMLElement;
    const style = getComputedStyle(board);
    const tracks = (value: string): number[] =>
      value
        .split(/\s+/)
        .map((part) => parseFloat(part))
        .filter((size) => Number.isFinite(size));
    const widths = tracks(style.gridTemplateColumns);
    const heights = tracks(style.gridTemplateRows);
    // The projection's first track is the sprints' heads.
    const heads = this.sprintsMode ? 1 : 0;
    if (widths.length < this.gridSize.columns || heights.length < this.gridSize.rows + heads) {
      return null;
    }
    const columnGap = parseFloat(style.columnGap) || 0;
    const rowGap = parseFloat(style.rowGap) || 0;
    const columns: RouteSpan[] = [];
    let x = parseFloat(style.paddingLeft) || 0;
    for (let slot = 0; slot < this.gridSize.columns; slot++) {
      columns.push({ start: x, end: x + widths[slot] });
      x += widths[slot] + columnGap;
    }
    const rows: RouteSpan[] = [];
    let y = parseFloat(style.paddingTop) || 0;
    for (let track = 0; track < heads; track++) y += heights[track] + rowGap;
    for (let row = 0; row < this.gridSize.rows; row++) {
      const height = heights[row + heads];
      rows.push({ start: y, end: y + height });
      y += height + rowGap;
    }
    return { columns, rows };
  }

  /** The grid's spans measured on the first row's and column's cells. */
  private measuredSpans(): { columns: RouteSpan[]; rows: RouteSpan[] } {
    const board = this.boardEl as HTMLElement;
    const origin = board.getBoundingClientRect();
    const scale = this.boardScale();
    const columns: RouteSpan[] = [];
    const rows: RouteSpan[] = [];
    for (let slot = 0; slot < this.gridSize.columns; slot++) {
      const rect = this.cellEls.get(cellKey(slot, 0))?.getBoundingClientRect();
      if (!rect) break;
      columns.push({
        start: (rect.left - origin.left) / scale,
        end: (rect.right - origin.left) / scale,
      });
    }
    for (let row = 0; row < this.gridSize.rows; row++) {
      const rect = this.cellEls.get(cellKey(0, row))?.getBoundingClientRect();
      if (!rect) break;
      rows.push({
        start: (rect.top - origin.top) / scale,
        end: (rect.bottom - origin.top) / scale,
      });
    }
    return { columns, rows };
  }

  /**
   * (Re)draws the groups' clouds from where the cards stand now — a moved task where its
   * placeholder stands — so during a move they follow the cards.
   */
  private layoutGroups(): void {
    const svg = this.groupsEl;
    const labels = this.groupLabelsEl ?? undefined;
    const board = this.boardEl;
    if (!svg || !board) return;
    for (const layer of [svg, labels]) {
      layer?.setAttribute("width", String(board.scrollWidth));
      layer?.setAttribute("height", String(board.scrollHeight));
    }
    const grouped = this.visible.filter((task) => task.group !== undefined);
    if (grouped.length === 0) {
      clearGroupClouds(svg, labels);
      return;
    }
    const keyOfCell = new Map([...this.cellEls].map(([key, el]) => [el, key]));
    const slotOf = new Map<string, number>();
    const rowOf = new Map<string, number>();
    for (const [path, card] of this.cardEls) {
      const stand = this.movePlaceholders?.get(path) ?? card;
      const key = stand.parentElement ? keyOfCell.get(stand.parentElement) : undefined;
      if (key === undefined) continue;
      const [slot, row] = key.split(":").map(Number);
      slotOf.set(path, slot);
      rowOf.set(path, row);
    }
    const { columns, rows } = this.gridSpans();
    const gap = parseFloat(getComputedStyle(board).rowGap) || 12;
    drawGroupClouds(
      svg,
      groupClouds(grouped, { slotOf, rowOf }),
      {
        box: (cell) => {
          const column = columns[cell.slot];
          const line = rows[cell.row];
          return column && line
            ? { left: column.start, top: line.start, right: column.end, bottom: line.end }
            : { left: 0, top: 0, right: 0, bottom: 0 };
        },
        padX: GROUPED_CLOUD_PAD,
        // The computed gap is in the board's own units already (before its zoom).
        ...cloudPads(gap),
        radius: CLOUD_RADIUS,
      },
      groupColors(this.siblings),
      labels,
    );
  }

  private createArrow(): SVGPathElement {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("marker-end", `url(#${this.markerId()})`);
    return path;
  }

  /**
   * The arrows' routes and hops, taken anew only when a card or a link has changed its
   * place: a moved card's ghost redraws the arrows with every step of the pointer.
   */
  private routesOf(
    grid: RouteGrid,
    edges: readonly RouteEdge[],
  ): { routes: LinkRoutes; hops: Map<string, RouteHops> } {
    const key = JSON.stringify([grid.columns, grid.rows, [...grid.occupied], edges]);
    if (this.routed?.key !== key) {
      const routes = routeLinks(grid, edges);
      // Clear of the corners, so a hop never runs into a bend.
      const hops = routeHops(routes, HOP_RADIUS, ROUTE_RADIUS + HOP_RADIUS + 1);
      this.routed = { key, routes, hops };
    }
    return this.routed;
  }

  /** (Re)draws the arrows from the cards' current boxes, each with a wider hit twin for its menu. */
  private layoutLinks(): void {
    const svg = this.linksEl;
    const board = this.boardEl;
    if (!svg || !board) return;
    this.layoutGroups();
    svg.setAttribute("width", String(board.scrollWidth));
    svg.setAttribute("height", String(board.scrollHeight));
    for (const old of Array.from(
      svg.querySelectorAll("path.axonite-projects-task-link, path.axonite-projects-task-link-hit"),
    )) {
      old.remove();
    }
    const byPath = new Map(this.tasks.map((task) => [task.path, task]));
    const floating = this.floating;
    const elOf = (path: string): HTMLElement | undefined =>
      floating?.get(path) ?? this.cardEls.get(path);
    // The arrows between cards standing in cells go through the corridors between
    // them (`routeLinks`); one to a floating copy follows the pointer the plain way.
    const keyOfCell = new Map([...this.cellEls].map(([key, el]) => [el, key]));
    const cellOf = (el: HTMLElement): { slot: number; row: number } | null => {
      const key = el.parentElement ? keyOfCell.get(el.parentElement) : undefined;
      if (key === undefined) return null;
      const [slot, row] = key.split(":").map(Number);
      return { slot, row };
    };
    const drawn: { link: TaskLink; from: HTMLElement; to: HTMLElement; d?: string }[] = [];
    const routed: RouteEdge[] = [];
    // The routed arrows' ends from the grid's spans, not the cards' client boxes: those
    // shift by fractions of a pixel with the zoom, which could swap a route.
    const grid = this.routeGrid();
    for (const link of this.links) {
      const fromEl = elOf(link.from);
      const toEl = elOf(link.to);
      if (!fromEl || !toEl) continue;
      const entry: (typeof drawn)[number] = { link, from: fromEl, to: toEl };
      drawn.push(entry);
      const fromCell = floating?.has(link.from) ? null : cellOf(fromEl);
      const toCell = floating?.has(link.to) ? null : cellOf(toEl);
      const from = this.cardBox(fromEl);
      const to = this.cardBox(toEl);
      if (!fromCell || !toCell) {
        entry.d = curvePath(from.right, from.mid, to.left - 1, to.mid, from.half + 6);
        continue;
      }
      const fromColumn = grid.columns[fromCell.slot];
      const fromRow = grid.rows[fromCell.row];
      const toColumn = grid.columns[toCell.slot];
      const toRow = grid.rows[toCell.row];
      routed.push({
        id: taskLinkKey(link),
        from: link.from,
        to: link.to,
        fromCell,
        toCell,
        x1: fromColumn ? fromColumn.end : from.right,
        y1: fromRow ? (fromRow.start + fromRow.end) / 2 : from.mid,
        x2: (toColumn ? toColumn.start : to.left) - 1,
        y2: toRow ? (toRow.start + toRow.end) / 2 : to.mid,
      });
    }
    const { routes, hops } = this.routesOf(grid, routed);
    for (const { link, from: fromEl, to: toEl, d: plain } of drawn) {
      const points = routes.points.get(taskLinkKey(link));
      let d = plain;
      if (d === undefined && points) {
        d = roundedPath(points, ROUTE_RADIUS, hops.get(taskLinkKey(link)));
      }
      if (d === undefined) {
        const from = this.cardBox(fromEl);
        const to = this.cardBox(toEl);
        d = curvePath(from.right, from.mid, to.left - 1, to.mid, from.half + 6);
      }
      const path = this.createArrow();
      path.classList.add("axonite-projects-task-link");
      const pred = byPath.get(link.from);
      if (pred && (pred.status === "done" || pred.status === "canceled")) {
        path.classList.add("is-done");
      }
      // A link kept here, never sent to the tracker (`local_depends_on`): dotted.
      if (byPath.get(link.to)?.localDependsOnPaths.includes(link.from)) {
        path.classList.add("is-local");
      }
      const conflicts = this.dragConflictKeys ?? this.conflictKeys;
      if (conflicts.has(taskLinkKey(link))) path.classList.add("is-violated");
      if (floating && (floating.has(link.from) || floating.has(link.to))) {
        path.classList.add("is-highlighted");
      }
      path.dataset.from = link.from;
      path.dataset.to = link.to;
      path.setAttribute("d", d);
      svg.appendChild(path);
      const hit = document.createElementNS("http://www.w3.org/2000/svg", "path");
      hit.classList.add("axonite-projects-task-link-hit");
      hit.setAttribute("d", d);
      hit.addEventListener("pointerenter", () => {
        path.classList.add("is-highlighted");
        svg.appendChild(path);
      });
      hit.addEventListener("pointerleave", () => path.classList.remove("is-highlighted"));
      hit.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        this.openLinkMenu(event, link);
      });
      svg.appendChild(hit);
    }
    // The dragged task's arrows go over the rest.
    for (const lit of Array.from(
      svg.querySelectorAll("path.axonite-projects-task-link.is-highlighted"),
    )) {
      svg.appendChild(lit);
    }
  }

  /**
   * Lights the hovered task's arrows — raised over the others, SVG painting in DOM
   * order — and frames the tasks at their other ends in the accent colour.
   */
  private highlightLinks(path: string, on: boolean): void {
    const svg = this.linksEl;
    if (!svg || (on && this.dragging)) return;
    for (const line of Array.from(svg.querySelectorAll("path.axonite-projects-task-link"))) {
      const el = line as SVGPathElement;
      if (el.dataset.from === path || el.dataset.to === path) {
        el.classList.toggle("is-highlighted", on);
        if (on) svg.appendChild(el);
      }
    }
    for (const link of this.links) {
      const other = link.from === path ? link.to : link.to === path ? link.from : null;
      if (other !== null) this.cardEls.get(other)?.classList.toggle("is-related", on);
    }
  }

  /**
   * Whether the link of `to` to its predecessor `from` may be kept here only — it is
   * already, or it is not the tracker's and could go there: neither end `local_only`, in
   * a stream with an epic, and between two tracked tasks only while it is a change to
   * send (not in Jira yet). `fresh` — a link about to be made.
   */
  private linkMayBeLocal(from: StreamTask, to: StreamTask, fresh = false): boolean {
    if (to.localDependsOnPaths.includes(from.path)) return true;
    if (from.localOnly || to.localOnly) return false;
    if (!this.stream || !this.project) return false;
    if (!streamEpicOf(this.stream, this.project.streams)) return false;
    if (!isTrackerTask(from) || !isTrackerTask(to)) return true;
    return fresh || (to.trackerLinkChanges ?? []).some((c) => c.added && c.path === from.path);
  }

  private openLinkMenu(event: MouseEvent, link: TaskLink): void {
    const menu = new Menu();
    menu.setUseNativeMenu(false);
    const to = this.tasks.find((task) => task.path === link.to);
    const from = this.tasks.find((task) => task.path === link.from);
    if (to && from && this.linkMayBeLocal(from, to)) {
      const local = to.localDependsOnPaths.includes(from.path);
      menu.addItem((item) =>
        item
          .setTitle("Только локально — не отправлять в Jira")
          .setIcon("link-2-off")
          .setChecked(local)
          .onClick(() => {
            void this.run(() => this.repository.setTaskLinkLocal(to, from.path, !local));
          }),
      );
    }
    menu.addItem((item) =>
      item
        .setTitle("Удалить связь")
        .setIcon("unlink")
        .onClick(() => {
          const target = this.tasks.find((task) => task.path === link.to);
          if (!target) return;
          void this.run(() =>
            this.repository.setTaskDependencies(
              target,
              target.dependsOnPaths.filter((path) => path !== link.from),
            ),
          );
        }),
    );
    menu.showAtMouseEvent(event);
  }

  /**
   * Drops the visible tasks' transitive links (see `redundantLinks`) once confirmed. Those
   * in Jira become changes to send, like any link dropped here.
   */
  private dropRedundantLinks(): void {
    const found = redundantLinks(this.visible);
    if (found.length === 0) return;
    const stream = this.streamPath;
    const byPath = new Map(this.tasks.map((task) => [task.path, task]));
    const inTracker = found.some(({ from, to }) => {
      const [pred, task] = [byPath.get(from), byPath.get(to)];
      if (!pred || !task || !isTrackerTask(pred) || !isTrackerTask(task)) return false;
      return (
        !task.localDependsOnPaths.includes(from) &&
        !(task.trackerLinkChanges ?? []).some((change) => change.added && change.path === from)
      );
    });
    const rows = found.map(({ from, to, via }) => ({
      task: this.taskTitle(to),
      predecessor: this.taskTitle(from),
      via: via.map((path) => this.taskTitle(path)),
    }));
    new RedundantLinksModal(this.app, rows, inTracker, () => {
      if (this.streamPath !== stream) return;
      // The notes may have changed meanwhile: only what was confirmed and still holds goes.
      const confirmed = new Set(found.map(taskLinkKey));
      const drop = new Map<string, Set<string>>();
      for (const link of redundantLinks(this.visible)) {
        if (!confirmed.has(taskLinkKey(link))) continue;
        drop.set(link.to, (drop.get(link.to) ?? new Set()).add(link.from));
      }
      const waiting = this.tasks.filter((task) => drop.has(task.path));
      void this.run(async () => {
        for (const task of waiting) {
          await this.repository.setTaskDependencies(
            task,
            task.dependsOnPaths.filter((path) => !drop.get(task.path)?.has(path)),
          );
        }
      });
    }).open();
  }

  /**
   * Sorts every column by tracker key, once (see `sortPositionsByKey`): the rows are
   * stored like a drop's, so the order stays manual afterwards.
   */
  private sortByKey(): void {
    const placement = this.placement;
    if (!placement) return;
    // Sorted, then the groups gathered again.
    const next = this.gatheredPositions(
      this.visible,
      sortPositionsByKey(this.visible, this.positions, placement),
    );
    this.savePositions(prunePositions(this.tasks, next));
    this.render();
  }

  /**
   * Lays the visible tasks out anew (see `autoLayoutPositions`): columns by the
   * dependencies, the order and rows chosen for short, straight arrows with few
   * crossings. One step of the history, so Mod+Z brings the old layout back.
   */
  private autoLayout(): void {
    if (this.visible.length === 0) return;
    const next = autoLayoutPositions(this.visible, this.positions, this.placement);
    if (!this.savePositions(prunePositions(this.tasks, next))) {
      new Notice("Задачи уже разложены");
      return;
    }
    this.render();
  }

  /**
   * Stores the positions as one step of the layout's history: the stored ones before it
   * go on the undo stack, the redo stack is dropped. `false` when nothing changes.
   */
  private savePositions(next: Record<string, TaskPosition>): boolean {
    const before = this.slotStore.load(this.streamPath);
    if (samePositions(before, next)) return false;
    this.undoStack.push(before);
    if (this.undoStack.length > LAYOUT_HISTORY_MAX) this.undoStack.shift();
    this.redoStack = [];
    this.slotStore.save(this.streamPath, next);
    return true;
  }

  /** Brings back the layout before the last change. */
  private undo(): void {
    const previous = this.undoStack.pop();
    if (!previous) return;
    this.redoStack.push(this.slotStore.load(this.streamPath));
    this.slotStore.save(
      this.streamPath,
      prunePositions(this.tasks, new Map(Object.entries(previous))),
    );
    this.render();
  }

  /** Re-applies the change last undone. */
  private redo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.slotStore.load(this.streamPath));
    this.slotStore.save(this.streamPath, prunePositions(this.tasks, new Map(Object.entries(next))));
    this.render();
  }

  /** Lets the task at `path` follow its dependencies again (its row is kept). */
  private unpin(path: string): void {
    const next = new Map(this.positions);
    const { row } = next.get(path) ?? {};
    next.set(path, row === undefined ? {} : { row });
    this.savePositions(prunePositions(this.tasks, next));
    this.render();
  }

  /**
   * Selects tasks with a frame: a press on the board's empty space (an empty cell
   * included) drawn out past {@link MARQUEE_SLOP} spans a rectangle, and the cards it
   * touches are selected — added to the selection with ⌘ / Ctrl / Shift held, else in
   * its place. A press without travel drops the selection (an empty cell's add button
   * still works); the click after a frame is swallowed. The board scrolls at its edges.
   */
  /**
   * The middle button held down drags the board under the pointer, anywhere on it —
   * cards included; the browser's own autoscroll is kept off.
   */
  private beginPan(event: PointerEvent): void {
    if (event.button !== 1 || this.dragging) return;
    const scroll = this.scrollEl;
    if (!scroll) return;
    event.preventDefault();
    const start = { x: event.clientX, y: event.clientY };
    const origin = { left: scroll.scrollLeft, top: scroll.scrollTop };
    const id = event.pointerId;
    scroll.setPointerCapture(id);
    scroll.addClass("is-panning");
    const move = (e: PointerEvent): void => {
      if (e.pointerId !== id) return;
      scroll.scrollLeft = origin.left - (e.clientX - start.x);
      scroll.scrollTop = origin.top - (e.clientY - start.y);
    };
    const end = (e: PointerEvent): void => {
      if (e.pointerId !== id) return;
      scroll.removeEventListener("pointermove", move);
      scroll.removeEventListener("pointerup", end);
      scroll.removeEventListener("pointercancel", end);
      scroll.removeClass("is-panning");
      if (scroll.hasPointerCapture(id)) scroll.releasePointerCapture(id);
    };
    scroll.addEventListener("pointermove", move);
    scroll.addEventListener("pointerup", end);
    scroll.addEventListener("pointercancel", end);
  }

  private beginMarquee(event: PointerEvent): void {
    if (event.button !== 0 || this.dragging) return;
    if (!this.boardEl || !this.scrollEl) return;
    // The board and its scroller are read anew each time: the press may blur an open
    // field, whose commit redraws the board under the frame.
    const board = (): HTMLElement => this.boardEl as HTMLElement;
    const scroll = (): HTMLElement => this.scrollEl as HTMLElement;
    const target = event.target as HTMLElement;
    if (target.closest(".axonite-projects-task-card, input, button, a")) return;
    const win = board().win;
    const additive = event.metaKey || event.ctrlKey || event.shiftKey;
    const base = additive ? new Set(this.selection) : new Set<string>();
    // The frame is kept in the board's units, so it stays put on the board as it scrolls.
    const toBoard = (x: number, y: number): { x: number; y: number } => {
      const origin = board().getBoundingClientRect();
      const scale = this.boardScale();
      return { x: (x - origin.left) / scale, y: (y - origin.top) / scale };
    };
    const start = toBoard(event.clientX, event.clientY);
    const press = { x: event.clientX, y: event.clientY };
    let last = press;
    let frame: HTMLElement | null = null;
    let autoDx = 0;
    let autoDy = 0;
    let raf = 0;

    const update = (): void => {
      if (!frame) return;
      const end = toBoard(last.x, last.y);
      const box = {
        left: Math.min(start.x, end.x),
        top: Math.min(start.y, end.y),
        right: Math.max(start.x, end.x),
        bottom: Math.max(start.y, end.y),
      };
      frame.style.left = `${box.left}px`;
      frame.style.top = `${box.top}px`;
      frame.style.width = `${box.right - box.left}px`;
      frame.style.height = `${box.bottom - box.top}px`;
      const next = new Set(base);
      for (const [path, card] of this.cardEls) {
        const rect = card.getBoundingClientRect();
        const a = toBoard(rect.left, rect.top);
        const b = toBoard(rect.right, rect.bottom);
        if (a.x < box.right && b.x > box.left && a.y < box.bottom && b.y > box.top) next.add(path);
      }
      this.setSelection(next);
    };
    const pump = (): void => {
      if (autoDx === 0 && autoDy === 0) {
        raf = 0;
        return;
      }
      scroll().scrollTop += autoDy;
      scroll().scrollLeft += autoDx;
      update();
      raf = requestAnimationFrame(pump);
    };
    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== event.pointerId) return;
      last = { x: move.clientX, y: move.clientY };
      if (!frame) {
        if (Math.hypot(last.x - press.x, last.y - press.y) < MARQUEE_SLOP) return;
        frame = board().createDiv({ cls: "axonite-projects-tasks-marquee" });
        board().addClass("is-selecting");
      }
      update();
      if (!frame.isConnected) board().appendChild(frame);
      const box = scroll().getBoundingClientRect();
      autoDy =
        last.y < box.top + AUTOSCROLL_EDGE ? -8 : last.y > box.bottom - AUTOSCROLL_EDGE ? 8 : 0;
      autoDx =
        last.x < box.left + AUTOSCROLL_EDGE ? -8 : last.x > box.right - AUTOSCROLL_EDGE ? 8 : 0;
      if ((autoDx !== 0 || autoDy !== 0) && raf === 0) raf = requestAnimationFrame(pump);
    };
    const onUp = (up: PointerEvent): void => {
      if (up.pointerId !== event.pointerId) return;
      win.removeEventListener("pointermove", onMove, true);
      win.removeEventListener("pointerup", onUp, true);
      win.removeEventListener("pointercancel", onUp, true);
      if (raf) cancelAnimationFrame(raf);
      if (frame) {
        frame.remove();
        board().removeClass("is-selecting");
        // The release ends a frame, not a click on what lies under it.
        const swallow = (click: MouseEvent): void => {
          click.stopPropagation();
          click.preventDefault();
        };
        win.addEventListener("click", swallow, { capture: true, once: true });
        win.setTimeout(() => win.removeEventListener("click", swallow, true), 0);
      } else if (!additive && this.selection.size > 0) {
        this.setSelection(new Set());
      }
    };
    win.addEventListener("pointermove", onMove, true);
    win.addEventListener("pointerup", onUp, true);
    win.addEventListener("pointercancel", onUp, true);
  }

  /**
   * Moves a task by its grip to another cell of the grid — or, when the task is
   * selected with others, the whole selection, each keeping its offset from it (none
   * going left of the first column or above the first row): the cards follow the pointer
   * as ghosts, and placeholders stand in the cells they would take. A task holding such
   * a cell moves down, with every task right below it, to the first free cell
   * (`cellsAfterMove`), the visual groups keep their rectangles (`gatherGroups`), and the
   * board shows that as it would be. When the dependencies
   * do not allow the tasks in those columns (`newConflictsAt`) the placeholders turn red,
   * as do the arrows and the cards at both ends of every link the drop would break. The
   * drop keeps every task's row and, when the tasks changed columns, pins them there
   * whatever the dependencies say: the conflict is then drawn on the board, not refused.
   * Escape cancels; the board scrolls at its edges.
   */
  private beginMoveDrag(event: PointerEvent, task: StreamTask): void {
    if (event.button !== 0) return;
    const board = this.boardEl;
    const card = this.cardEls.get(task.path);
    const placement = this.placement;
    if (!board || !card || !placement) return;
    event.preventDefault();
    event.stopPropagation();
    this.dragging = true;
    // The pointer is followed on the window, not captured by the grip: the grip's card
    // is hidden for the drag (the placeholder stands in for it), and a hidden capture
    // target loses the pointer, so the release would never arrive.
    const win = board.win;

    // The moved tasks: the selection when the grabbed task is in it, else the task alone.
    const group = (
      this.selection.has(task.path) ? [...this.selection].filter((path) => path !== task.path) : []
    ).filter((path) => this.cardEls.has(path) && placement.slotOf.has(path));
    group.push(task.path);
    const origin = new Map(
      group.map((path) => [
        path,
        { slot: placement.slotOf.get(path) ?? 0, row: placement.rowOf.get(path) ?? 0 },
      ]),
    );
    const groups = new Map(this.visible.map((each) => [each.path, each.group]));
    const groupOf = (path: string): string | undefined => groups.get(path);
    const fromSlot = placement.slotOf.get(task.path) ?? 0;
    const fromRow = placement.rowOf.get(task.path) ?? 0;
    // The grabbed task goes no further left or up than the group allows.
    const minSlot = fromSlot - Math.min(...[...origin.values()].map((cell) => cell.slot));
    const minRow = fromRow - Math.min(...[...origin.values()].map((cell) => cell.row));
    // The cell under the pointer, from the grid's pitch measured on its first cells, so
    // a point past the edge of the grid names a cell there too: the grid grows to it.
    const cellAt = (x: number, y: number): { slot: number; row: number } => {
      const first = this.cellEls.get(cellKey(0, 0))?.getBoundingClientRect();
      const right = this.cellEls.get(cellKey(1, 0))?.getBoundingClientRect();
      const below = this.cellEls.get(cellKey(0, 1))?.getBoundingClientRect();
      if (!first || !right || !below) return { slot: 0, row: 0 };
      const pitchX = Math.max(1, right.left - first.left);
      const pitchY = Math.max(1, below.top - first.top);
      return {
        slot: Math.max(minSlot, Math.round((x - first.left - first.width / 2) / pitchX)),
        row: Math.max(minRow, Math.round((y - first.top - first.height / 2) / pitchY)),
      };
    };

    const rect = card.getBoundingClientRect();
    const offset = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    // The copies live outside the board, so they take the board's scale themselves.
    const scale = this.boardScale();
    const ghosts = new Map<string, { el: HTMLElement; dx: number; dy: number }>();
    const placeholders = new Map<string, HTMLElement>();
    for (const path of group) {
      const el = this.cardEls.get(path) as HTMLElement;
      const box = el.getBoundingClientRect();
      const ghost = el.cloneNode(true) as HTMLElement;
      ghost.addClass("is-ghost");
      ghost.removeClass("is-selected");
      ghost.style.width = `${box.width / scale}px`;
      ghost.style.scale = String(scale);
      ghost.style.transformOrigin = "top left";
      // The grabbed card's copy goes last, over the others.
      board.doc.body.appendChild(ghost);
      ghosts.set(path, { el: ghost, dx: box.left - rect.left, dy: box.top - rect.top });
      // The placeholder takes the card's place at once, so nothing shifts on the press.
      const placeholder = createDiv({ cls: "axonite-projects-task-placeholder" });
      el.before(placeholder);
      el.addClass("is-moving");
      placeholders.set(path, placeholder);
    }
    this.floating = new Map([...ghosts].map(([path, ghost]) => [path, ghost.el]));
    this.movePlaceholders = placeholders;
    board.addClass("is-moving");

    let last = { x: event.clientX, y: event.clientY };
    let delta = { slot: 0, row: 0 };
    let moves = new Map<string, { slot: number; row: number }>();
    let shown = "";
    let autoDx = 0;
    let autoDy = 0;
    let raf = 0;

    const update = (): void => {
      for (const { el, dx, dy } of ghosts.values()) {
        el.style.left = `${last.x - offset.x + dx}px`;
        el.style.top = `${last.y - offset.y + dy}px`;
      }
      const target = cellAt(last.x, last.y);
      delta = { slot: target.slot - fromSlot, row: target.row - fromRow };
      const key = cellKey(delta.slot, delta.row);
      if (key !== shown) {
        shown = key;
        moves = new Map(
          [...origin].map(([path, cell]) => [
            path,
            { slot: cell.slot + delta.slot, row: cell.row + delta.row },
          ]),
        );
        // Lay the board out as the drop would leave it: the shifted cards in their new
        // cells, the placeholders in the target ones.
        const next = gatherGroups(cellsAfterMove(placement, moves), groupOf);
        // Room for the targets and one more cell beyond them, so the pointer can go on;
        // a shift down may push a card past the grid's last row too.
        const cells = [...next.values()];
        this.growGrid(
          Math.max(...cells.map((cell) => cell.slot)) + 2,
          Math.max(...cells.map((cell) => cell.row)) + 2,
        );
        const targets = new Set<string>();
        for (const [path, cell] of next) {
          const home = this.cellEls.get(cellKey(cell.slot, cell.row));
          if (!home) continue;
          const placeholder = placeholders.get(path);
          if (placeholder) {
            targets.add(cellKey(cell.slot, cell.row));
            if (placeholder.parentElement !== home) home.appendChild(placeholder);
            continue;
          }
          const el = this.cardEls.get(path);
          if (el && el.parentElement !== home) home.appendChild(el);
        }
        for (const [cellId, cell] of this.cellEls)
          cell.toggleClass("is-drop-target", targets.has(cellId));
      }
      const slots =
        delta.slot === 0
          ? null
          : new Map([...moves].map(([path, cell]) => [path, cell.slot] as [string, number]));
      const added = slots ? newConflictsAt(this.visible, this.positions, slots) : [];
      for (const placeholder of placeholders.values())
        placeholder.toggleClass("is-conflict", added.length > 0);
      this.dragConflictKeys = slots
        ? new Set(conflictsAt(this.visible, this.positions, slots).map(taskLinkKey))
        : null;
      // The arrows follow: the moved tasks' to their floating copies, the rest to the
      // cards in their cells; a link the drop would break turns red, as after it.
      this.layoutLinks();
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
    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== event.pointerId) return;
      last = { x: move.clientX, y: move.clientY };
      update();
      const scroll = this.scrollEl;
      if (!scroll) return;
      const box = scroll.getBoundingClientRect();
      autoDy =
        last.y < box.top + AUTOSCROLL_EDGE ? -8 : last.y > box.bottom - AUTOSCROLL_EDGE ? 8 : 0;
      autoDx =
        last.x < box.left + AUTOSCROLL_EDGE ? -8 : last.x > box.right - AUTOSCROLL_EDGE ? 8 : 0;
      if ((autoDx !== 0 || autoDy !== 0) && raf === 0) raf = requestAnimationFrame(pump);
    };
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      win.removeEventListener("pointermove", onMove, true);
      win.removeEventListener("pointerup", onUp, true);
      win.removeEventListener("pointercancel", onCancel, true);
      win.removeEventListener("keydown", onKey, true);
      if (raf) cancelAnimationFrame(raf);
      for (const { el } of ghosts.values()) el.remove();
      this.floating = null;
      this.movePlaceholders = null;
      this.dragConflictKeys = null;
      board.removeClass("is-moving");
      this.dragging = false;
      this.pendingRefresh = false;
    };
    const onUp = (up: PointerEvent): void => {
      if (up.pointerId !== event.pointerId) return;
      finish();
      try {
        if (delta.slot !== 0 || delta.row !== 0) {
          this.savePositions(
            dropPositions(this.tasks, this.positions, placement, moves, delta.slot !== 0),
          );
        }
      } finally {
        this.render();
      }
    };
    const onCancel = (): void => {
      finish();
      this.render();
    };
    const onKey = (key: KeyboardEvent): void => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      onCancel();
    };

    update();
    win.addEventListener("pointermove", onMove, true);
    win.addEventListener("pointerup", onUp, true);
    win.addEventListener("pointercancel", onCancel, true);
    win.addEventListener("keydown", onKey, true);
  }

  /**
   * Draws a link by hand, as on the Gantt: the port at a card's right edge is pulled
   * out and the arrow follows the pointer; every card this task may become a
   * predecessor of (see `taskDependencyTargets`) grows a port at its left edge as the
   * pointer nears, and within {@link PORT_SNAP} — or anywhere over the card — the arrow
   * snaps to it. Releasing while snapped writes the link into the **target's**
   * `depends_on` (it is the one that waits); over a card the rules refuse (a cycle, an
   * existing link) the arrow turns red. Escape cancels; the board scrolls at its edges.
   */
  private beginLinkDrag(event: PointerEvent, port: HTMLElement, task: StreamTask): void {
    if (event.button !== 0) return;
    const svg = this.linksEl;
    const board = this.boardEl;
    const fromEl = this.cardEls.get(task.path);
    if (!svg || !board || !fromEl) return;
    event.preventDefault();
    event.stopPropagation();
    this.dragging = true;
    board.addClass("is-linking");
    fromEl.addClass("is-link-source");
    port.addClass("is-dragging");
    port.setPointerCapture(event.pointerId);

    const from = this.cardBox(fromEl);
    const allowed = taskDependencyTargets(task.path, this.tasks);
    const targets: { path: string; port: HTMLElement; card: HTMLElement; x: number; y: number }[] =
      [];
    for (const path of allowed) {
      const card = this.cardEls.get(path);
      if (!card) continue;
      const inPort = card.createDiv({ cls: "axonite-projects-task-port is-in" });
      const box = this.cardBox(card);
      targets.push({
        path,
        port: inPort,
        card,
        x: box.left - PORT_GAP - PORT_SIZE / 2,
        y: box.mid,
      });
    }
    const arrow = this.createArrow();
    arrow.classList.add("axonite-projects-task-link", "is-drafting");
    svg.appendChild(arrow);

    let snapped: (typeof targets)[number] | null = null;
    let last = { x: event.clientX, y: event.clientY };
    let autoDx = 0;
    let autoDy = 0;
    let raf = 0;

    const update = (): void => {
      const origin = board.getBoundingClientRect();
      const scale = this.boardScale();
      const px = (last.x - origin.left) / scale;
      const py = (last.y - origin.top) / scale;
      let best: (typeof targets)[number] | null = null;
      let bestDist = Infinity;
      for (const target of targets) {
        const dist = Math.hypot(target.x - px, target.y - py);
        target.port.toggleClass("is-near", dist < PORT_NEAR);
        const box = target.card.getBoundingClientRect();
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
        snapped?.card.removeClass("is-link-target");
        best?.port.addClass("is-snapped");
        best?.card.addClass("is-link-target");
        snapped = best;
      }
      arrow.classList.toggle("is-snapped", snapped !== null);
      const hovered = document
        .elementFromPoint(last.x, last.y)
        ?.closest<HTMLElement>(".axonite-projects-task-card")?.dataset.path;
      arrow.classList.toggle(
        "is-refused",
        snapped === null && hovered !== undefined && hovered !== task.path && !allowed.has(hovered),
      );
      const d = snapped
        ? curvePath(from.right, from.mid, snapped.x - PORT_SIZE / 2 - 1, snapped.y)
        : curvePath(from.right, from.mid, px, py);
      arrow.setAttribute("d", d);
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
      autoDy = y < rect.top + AUTOSCROLL_EDGE ? -8 : y > rect.bottom - AUTOSCROLL_EDGE ? 8 : 0;
      autoDx = x < rect.left + AUTOSCROLL_EDGE ? -8 : x > rect.right - AUTOSCROLL_EDGE ? 8 : 0;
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
      board.removeClass("is-linking");
      fromEl.removeClass("is-link-source");
      snapped?.card.removeClass("is-link-target");
      arrow.classList.remove("is-refused");
      for (const target of targets) target.port.remove();
      this.dragging = false;
    };
    const flush = (): void => {
      if (!this.pendingRefresh) return;
      this.pendingRefresh = false;
      this.render();
    };
    const onUp = (): void => {
      const picked = snapped;
      finish();
      const target = picked
        ? this.tasks.find((candidate) => candidate.path === picked.path)
        : undefined;
      if (!target) {
        arrow.remove();
        flush();
        return;
      }
      // A link with another team's task stays here by default: their project is theirs.
      const local =
        (task.otherTeam !== undefined || target.otherTeam !== undefined) &&
        this.linkMayBeLocal(task, target, true);
      // The snapped arrow stays as a stand-in until the vault change redraws the board.
      void this.run(() =>
        this.repository.setTaskDependencies(
          target,
          [...target.dependsOnPaths, task.path],
          local ? [...target.localDependsOnPaths, task.path] : target.localDependsOnPaths,
        ),
      ).then((ok) => {
        if (!ok) arrow.remove();
        flush();
      });
    };
    const onCancel = (): void => {
      snapped = null;
      finish();
      arrow.remove();
      flush();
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
}

/**
 * Opens the tasks screen of the stream note at `streamPath` in the main area, or reveals
 * the tab it already has (one per stream); `burndown` switches it to the burndown.
 */
export async function openStreamTasksTab(
  workspace: Workspace,
  streamPath: string,
  options: { burndown?: boolean } = {},
): Promise<void> {
  const existing = workspace.getLeavesOfType(STREAM_TASKS_VIEW_TYPE).find((leaf) => {
    const view = leaf.view;
    if (view instanceof StreamTasksView && view.streamNotePath.length > 0) {
      return view.streamNotePath === streamPath;
    }
    return readStream(leaf.getViewState().state) === streamPath;
  });
  if (existing) {
    if (options.burndown) {
      const state = existing.getViewState();
      await existing.setViewState({
        ...state,
        state: { ...(state.state ?? {}), burndown: true, sprints: false, eagle: false },
      });
    }
    await workspace.revealLeaf(existing);
    return;
  }
  const leaf = workspace.getLeaf("tab");
  await leaf.setViewState({
    type: STREAM_TASKS_VIEW_TYPE,
    active: true,
    state: {
      stream: streamPath,
      ...(options.burndown ? { burndown: true } : {}),
    } satisfies StreamTasksViewState,
  });
  await workspace.revealLeaf(leaf);
}
