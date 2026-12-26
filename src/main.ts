import {
  App,
  debounce,
  Editor,
  getFrontMatterInfo,
  MarkdownView,
  Menu,
  Notice,
  parseYaml,
  Platform,
  Plugin,
  TFile,
} from "obsidian";
import { asObject, mapLimit } from "@/apiJson";
import { formatDateTime } from "@/datetime";
import {
  AxoniteProjectsSettings,
  DEFAULT_MCP_PORT,
  DEFAULT_SETTINGS,
  isValidMcpPort,
  McpSettings,
  StreamPriority,
  StreamStatus,
} from "@/settings";
import { McpHttpServer, MCP_PATH } from "@/mcpServer";
import { createMcpTools, MCP_INSTRUCTIONS } from "@/mcpTools";
import { AxoniteProjectsSettingTab } from "@/AxoniteProjectsSettingTab";
import {
  EntityCreateError,
  LogEntryError,
  ProjectsRepository,
  RootFolderMissingError,
  StreamRenameResult,
} from "@/repository";
import { projectFolderOf, toRootRelative } from "@/layout";
import {
  KindDef,
  LogEntry,
  parseStreamFrontmatter,
  Project,
  RawFrontmatter,
  Stream,
  StreamDates,
  StreamRef,
  streamRefOf,
} from "@/model";
import { AxoniteProjectsEvents, LogEntryEvent } from "@/events";
import { CreateProjectModal } from "@/CreateProjectModal";
import { CreateStreamModal } from "@/CreateStreamModal";
import { PromptStreamTitleModal } from "@/PromptStreamTitleModal";
import { ChangeStreamStatusModal } from "@/ChangeStreamStatusModal";
import { StreamStatusWatcher } from "@/StreamStatusWatcher";
import {
  insertEmptyLogEntryViaCommand,
  insertEmptyTodoTaskViaCommand,
  logEntryButtonExtension,
} from "@/LogEntryButton";
import { streamStatusPanelExtension } from "@/StreamStatusPanel";
import { projectToolbarPanelExtension } from "@/ProjectToolbarPanel";
import { CreateAbsenceModal } from "@/CreateAbsenceModal";
import { CreatePeriodModal } from "@/CreatePeriodModal";
import { CreateTrackModal } from "@/CreateTrackModal";
import { NewPeriod, PeriodTrack } from "@/periods";
import { CreatePersonModal } from "@/CreatePersonModal";
import { NewAbsence, NewPerson, Person } from "@/persons";
import { streamLinkIconExtension, streamLinkIconProcessor } from "@/StreamLinkIcon";
import {
  streamLogEventIconExtension,
  streamLogEventIconProcessor,
  withLogMarker,
} from "@/StreamLogEventIcon";
import { linkServiceIconExtension, linkServiceIconProcessor } from "@/LinkServiceIcon";
import { StreamsRefreshTarget } from "@/StreamsWidget";
import {
  openProjectStreamsTab,
  openProjectStreamsTabs,
  PROJECT_STREAMS_ICON,
  PROJECT_STREAMS_VIEW_TYPE,
  ProjectStreamsView,
} from "@/ProjectStreamsView";
import { PROJECT_REPORT_VIEW_TYPE, ProjectReportView } from "@/ProjectReportView";
import { openProjectGanttTab, PROJECT_GANTT_VIEW_TYPE, ProjectGanttView } from "@/ProjectGanttView";
import {
  openStreamTasksTab,
  STREAM_TASKS_VIEW_TYPE,
  StreamTasksView,
  TaskSlotStore,
  TaskFilterStore,
  TaskTrackerPort,
} from "@/StreamTasksView";
import { openSprintPlanTab, SPRINT_PLAN_VIEW_TYPE, SprintPlanView } from "@/SprintPlanView";
import { TEAM_STATS_VIEW_TYPE, TeamStatsView } from "@/TeamStatsView";
import {
  OutsidePlan,
  OutsidePlanField,
  forgetTrackerChanges,
  isOutsidePath,
  TrackerChange,
  outsidePath,
  sanitizeOutsidePlans,
  settledPlanFields,
} from "@/sprintPlan";
import type { ForecastBasisStore } from "@/BurndownChart";
import { DEFAULT_FORECAST_BASIS, FORECAST_SPRINT_WINDOWS } from "@/burndown";
import {
  cloneTaskFilter,
  DEFAULT_TASK_FILTER,
  isTrackerTask,
  keepReviews,
  PullRequest,
  pullRequestLabel,
  PullRequestReview,
  remapTaskSlots,
  sanitizeTaskFilter,
  ROW_PITCH,
  sanitizeTaskSlots,
  StreamTask,
  serializePullRequests,
  TaskFilter,
  TaskPosition,
  PLAN_NONE,
} from "@/tasks";
import {
  baseKey,
  describePersonMatch,
  LocalTaskState,
  PersonMatchReport,
  planTaskPull,
  sameEpic,
  projectKeyOf,
  readDescription,
  sameName,
  sanitizeTrackerBases,
  splitDisplayName,
  TRACKER_JIRA,
  TrackerBase,
} from "@/trackerTasks";
import { EpicPickerModal } from "@/EpicPickerModal";
import { JiraPushModal } from "@/JiraPushModal";
import { isCreation, jiraEpicOf, projectTrackerChanges, TrackerChangeRow } from "@/jiraChanges";
import { IntegrationModal } from "@/IntegrationModal";
import { openProjectsMenuPopup } from "@/ProjectsMenuPopup";
import { cloneStreamsViewState, LogPeriod, StreamsViewState } from "@/streamsView";
import {
  cloneGanttViewState,
  GanttStateStore,
  GanttViewState,
  LEGACY_REPORT_VIEW_ID_PREFIX,
  LogPeriodStore,
  sanitizeStoredGanttViews,
  sanitizeStoredReportPeriods,
  sanitizeStoredStreamViews,
  StreamsViewStore,
} from "@/streamViewStore";
import {
  DUTY_SYNC_FUTURE_DAYS,
  DUTY_SYNC_PAST_DAYS,
  DutyCacheEntry,
  dutyCacheKey,
  DutyShift,
  DutySource,
  dutyTrackShifts,
  mergeDutyHistory,
} from "@/duty";
import type { Sprint, Team } from "@/teams";
import {
  DayOuts,
  defaultIntegrationSettings,
  IntegrationAuth,
  IntegrationId,
  INTEGRATION_IDS,
  INTEGRATIONS,
  TasksProvider,
  TrackerCreatedIssue,
  TrackerIssue,
} from "@/integrations";
import { CreateDutyModal } from "@/CreateDutyModal";
import { planJiraPeriods } from "@/jiraPeriods";
import {
  HIBOB_FUTURE_DAYS,
  HIBOB_HOLIDAYS_HOURS,
  HIBOB_MISS_RETRY_DAYS,
  HIBOB_PAST_DAYS,
  holidayDays,
  outDays,
  planProjectHolidays,
  planOutAbsences,
  PersonAbsencePlan,
  planPersonAbsences,
  PolicyKinds,
} from "@/hibobAbsences";
import {
  dayWindow,
  dutyDaysByEmail,
  backfillSprints,
  CAPACITY_SNAPSHOT_DEPTH,
  matchVelocitySprints,
  snapshotDue,
  snapshotWindow,
  sprintCapacity,
  teamMembers,
  teamParticipants,
} from "@/capacity";
import { closedBySprint } from "@/personStats";
import type { SprintParticipant } from "@/sprintRoster";
import { SprintCapacityModal } from "@/SprintCapacityModal";
import { OAuthTokens, parseTokens, refreshTokens, signInWithBrowser, tokensExpired } from "@/oauth";
import { dayIndexOf, isoOfDayIndex, todayDayIndex } from "@/gantt";

/** A person made from a picker's «Новый сотрудник…», with the teams they were put in. */
export type NewPersonResult = Person & { teamPaths: readonly string[] };

/**
 * Shape of the plugin's `data.json`: settings plus the persisted per-block streams
 * view state, keyed by block id. Older installs stored the settings object flat at
 * the top level; {@link AxoniteProjectsPlugin.loadSettings} migrates that on load.
 */
interface PersistedData {
  settings: AxoniteProjectsSettings;
  streamViews: Record<string, StreamsViewState>;
  /** The window each project's report page covers, keyed by project name. */
  reportPeriods: Record<string, LogPeriod>;
  /** Zoom, filter and column width of each project's Gantt page, keyed by project name. */
  ganttViews: Record<string, GanttViewState>;
  /** Projects whose streams tab was open when the workspace was last touched. */
  openProjectTabs: string[];
  /** The last synced on-call shifts per scheduler schedule (`dutyCacheKey`). */
  dutyCache: Record<string, DutyCacheEntry>;
  /** Slots the tasks were dragged to on the tasks screens: stream path → task path → slot. */
  taskSlots?: Record<string, Record<string, TaskPosition>>;
  /** How many rows a card takes in `taskSlots` (`ROW_PITCH`); absent — one, an earlier grid. */
  taskRowPitch?: number;
  /** The tasks screens' filter, one for every project and stream. */
  taskFilter?: TaskFilter;
  /** The shared fields of each linked task at its last pull (`trackerTasks.ts`), by `tracker:id`. */
  trackerBases?: Record<string, TrackerBase>;
  /** The sprint plan's drafts of the issues no stream holds, by the card's path `jira:<id>`. */
  outsidePlans?: Record<string, OutsidePlan>;
  /**
   * The tracker's summary stamp of each linked task's pull requests as last read, by
   * `tracker:id` — an unchanged stamp spares reading them again.
   */
  trackerPrStamps?: Record<string, string>;
  /**
   * Persons HiBob did not find, by `<path>|<email>` → when (`YYYY-MM-DD`): not looked up
   * again for `HIBOB_MISS_RETRY_DAYS` — the lookup is the slowest part of a sync.
   */
  hibobMisses?: Record<string, string>;
  /**
   * HiBob employees whose time off the account may not see (HTTP 403), by id → when
   * (`YYYY-MM-DD`): not asked again for `HIBOB_MISS_RETRY_DAYS`.
   */
  hibobForbidden?: Record<string, string>;
  /**
   * HiBob's holidays of each project as of the last sync, by the project note's path →
   * `YYYY-MM-DD` days: the base against which only HiBob's changes reach `holidays:`.
   */
  hibobHolidays?: Record<string, string[]>;
  /** When the holidays were last read in full (ISO time): they are read once a day. */
  hibobHolidaysAt?: string;
}

/** Each integration's stored settings over its defaults, so a new integration starts unset. */
function mergeIntegrationSettings(raw: unknown): AxoniteProjectsSettings["integrations"] {
  const merged = defaultIntegrationSettings();
  const stored = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  for (const id of INTEGRATION_IDS) {
    const value = stored[id];
    if (typeof value === "object" && value !== null) merged[id] = { ...merged[id], ...value };
  }
  return merged;
}

/** The stored MCP settings over the defaults: off, on the default port. */
function sanitizeMcpSettings(raw: unknown): McpSettings {
  const stored = asObject(raw) ?? {};
  const port = typeof stored.port === "number" ? stored.port : DEFAULT_MCP_PORT;
  return {
    enabled: stored.enabled === true,
    port: isValidMcpPort(port) ? port : DEFAULT_MCP_PORT,
  };
}

/** Coerces the raw `dutyCache` blob, dropping entries that are not cache entries. */
function sanitizeDutyCache(raw: unknown): Record<string, DutyCacheEntry> {
  if (typeof raw !== "object" || raw === null) return {};
  const cache: Record<string, DutyCacheEntry> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const entry = value as Partial<DutyCacheEntry> | null;
    if (entry && typeof entry.fetchedAt === "string" && Array.isArray(entry.shifts)) {
      cache[key] = {
        fetchedAt: entry.fetchedAt,
        shifts: entry.shifts,
        ...(typeof entry.error === "string" ? { error: entry.error } : {}),
      };
    }
  }
  return cache;
}

/** Coerces the raw `openProjectTabs` blob into a clean, duplicate-free name list. */
function sanitizeOpenProjectTabs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (typeof value === "string" && value.length > 0) seen.add(value);
  }
  return [...seen];
}

/** Where the MCP server stands: a resting phase, or one on the way to it. */
export interface McpState {
  phase: "off" | "starting" | "running" | "stopping" | "restarting" | "error";
  /** The port it listens on, or is being started on. */
  port?: number;
  /** Why it is not running, for `error`. */
  error?: string;
}

/** The least time a start / stop / restart is shown for, ms. */
const MCP_MIN_TRANSITION_MS = 400;

/**
 * The stream reference of a note read from its `content`, or `null` when its frontmatter
 * is not a stream's. Not from the metadata cache: `getFileCache` gives `null` between a
 * write and the end of its indexing, so right after one the cache cannot be asked.
 */
function streamRefOfContent(path: string, content: string): StreamRef | null {
  try {
    const fm: unknown = parseYaml(getFrontMatterInfo(content).frontmatter);
    return streamRefOf(path, (fm ?? undefined) as RawFrontmatter | undefined);
  } catch {
    return null;
  }
}

/** Ribbon tooltip and header of the projects menu. */
const PROJECTS_MENU_TITLE = "Проекты";

/** How often the streams' tasks are pulled from Jira in the background, minutes. */
const TRACKER_TASKS_SYNC_MINUTES = 15;

/** How many epics a pull of the streams' tasks reads from Jira at once. */
const STREAM_PULL_CONCURRENCY = 3;

/** The longest wait for the cache to know the notes of the tasks just created in Jira, ms. */
const TASK_INDEX_TIMEOUT = 5000;

export default class AxoniteProjectsPlugin extends Plugin {
  settings: AxoniteProjectsSettings = { ...DEFAULT_SETTINGS };
  repository!: ProjectsRepository;
  /** Public event bus — other plugins subscribe here (see `docs/log-events-api.md`). */
  readonly events = new AxoniteProjectsEvents();
  private statusWatcher!: StreamStatusWatcher;
  /** Serializes the copying of substream log changes into parent logs, in event order. */
  private substreamLogQueue: Promise<void> = Promise.resolve();
  /** Serializes the cadence runs, so overlapping triggers never create a sprint twice. */
  private cadenceQueue: Promise<void> = Promise.resolve();
  /** Serializes the on-call syncs, so overlapping triggers never fetch twice at once. */
  private dutyQueue: Promise<void> = Promise.resolve();
  /** The refresh of an integration's access token under way, shared by its callers. */
  private oauthRefresh = new Map<IntegrationId, Promise<string>>();
  /** The last synced on-call shifts per schedule; loaded from / saved to `data.json`. */
  private dutyCache: Record<string, DutyCacheEntry> = {};
  /** Serializes the velocity syncs (Jira points and capacity snapshots). */
  private velocityQueue: Promise<void> = Promise.resolve();
  /** Serializes the syncs of the period tracks fed from Jira boards. */
  private jiraPeriodsQueue: Promise<void> = Promise.resolve();
  /** Serializes the HiBob absences' syncs. */
  private hibobQueue: Promise<void> = Promise.resolve();
  /** See {@link PersistedData.hibobMisses}; a changed email asks anew. */
  private hibobMisses: Record<string, string> = {};
  /** See {@link PersistedData.hibobForbidden}. */
  private hibobForbidden: Record<string, string> = {};
  /** See {@link PersistedData.hibobHolidays}. */
  private hibobHolidays: Record<string, string[]> = {};
  /** See {@link PersistedData.hibobHolidaysAt}. */
  private hibobHolidaysAt: string | null = null;
  /** The last HiBob absences' sync: when, and its error (a partial one too); `null` before the first. */
  hibobState: { at: Date; error?: string; note?: string } | null = null;
  /** Each person's last HiBob sync, by person note: when, its error, a note (not found, no rights). */
  readonly hibobPersonState = new Map<string, { at: Date; error?: string; note?: string }>();
  /** Person notes whose HiBob data the sync under way is still waiting for. */
  private readonly hibobLoading = new Set<string>();
  /** Told whenever {@link hibobLoading} changes — the Gantt's absences rows repaint their spinners. */
  private readonly hibobLoadingListeners = new Set<() => void>();

  /** Whether the HiBob sync under way is still waiting for the person's data. */
  hibobPersonLoading(path: string): boolean {
    return this.hibobLoading.has(path);
  }

  /** Subscribes to the HiBob sync's per-person progress; returns the unsubscribe. */
  onHibobLoading(listener: () => void): () => void {
    this.hibobLoadingListeners.add(listener);
    return () => this.hibobLoadingListeners.delete(listener);
  }

  /** Marks persons as loaded (or, with `loading`, waiting) and tells the listeners. */
  private setHibobLoading(paths: Iterable<string>, loading: boolean): void {
    let changed = false;
    for (const path of paths) {
      if (loading === this.hibobLoading.has(path)) continue;
      if (loading) this.hibobLoading.add(path);
      else this.hibobLoading.delete(path);
      changed = true;
    }
    if (changed) this.hibobLoadingListeners.forEach((listener) => listener());
  }
  /**
   * The last sync of each track fed from a Jira board, by track note path: when it ran
   * and why it failed, when it did. Kept in memory only — the period notes carry the data.
   */
  readonly jiraPeriodsState = new Map<string, { at: Date; error?: string }>();
  /**
   * The last velocity sync of each team, by team note path: when it ran and why it
   * failed, when it did. Kept in memory only — the sprint notes carry the data.
   */
  readonly velocityState = new Map<string, { at: Date; error?: string }>();
  /** Redraws the live streams views (set once they are registered). */
  private refreshViews: () => void = () => {};
  /** Closes the open projects menu, or `null` when none is open. */
  private closeProjectsMenu: (() => void) | null = null;
  /** Persisted streams-view state per block id; loaded from / saved to `data.json`. */
  private streamViews: Record<string, StreamsViewState> = {};
  /** Persisted report period per project; loaded from / saved to `data.json`. */
  private reportPeriods: Record<string, LogPeriod> = {};
  /** Persisted Gantt view state per project; loaded from / saved to `data.json`. */
  private ganttViews: Record<string, GanttViewState> = {};
  /** Projects whose streams tab is open — persisted so a restart re-creates them. */
  private openProjectTabs: string[] = [];
  /** Slots of the tasks dragged on the tasks screens (see `TaskSlotStore`). */
  private taskSlots: Record<string, Record<string, TaskPosition>> = {};
  private taskFilter: TaskFilter = cloneTaskFilter(DEFAULT_TASK_FILTER);
  /** The shared fields of the linked tasks at their last pull (see `trackerTasks.ts`). */
  private trackerBases: Record<string, TrackerBase> = {};
  /** The task notes' `## Описание` by path, kept in step with the vault ({@link watchTaskDescriptions}). */
  private readonly taskDescriptions = new Map<string, string>();
  /** The sprint plan's drafts of the issues no stream holds (see `OutsidePlan`). */
  private outsidePlans: Record<string, OutsidePlan> = {};
  /** The pull requests' stamps of the linked tasks at their last read (see `PersistedData`). */
  private trackerPrStamps: Record<string, string> = {};
  /** Serializes the pulls of the streams' tasks from Jira. */
  private trackerTasksQueue: Promise<void> = Promise.resolve();
  /**
   * The last pull of each stream linked to an epic, by stream path: when it ran and why
   * it failed, when it did. Kept in memory only — the task notes carry the data.
   */
  readonly trackerTasksState = new Map<string, { at: Date; error?: string }>();
  /** Streams whose pull is queued or running — their tasks screens show a spinner. */
  readonly trackerTasksRunning = new Set<string>();
  /** Emails searched for in Jira this session without exactly one match — not asked again on each pull. */
  private readonly jiraEmailMisses = new Set<string>();
  /** Streams just linked to an epic: pulled once their note's new frontmatter is indexed. */
  private readonly pendingTrackerPulls = new Set<string>();
  /** Set in `onunload`: the tab teardown it triggers must not erase the saved list. */
  private unloading = false;
  /** The running MCP server (Задача 24), or `null`. */
  private mcpServer: McpHttpServer | null = null;
  /** Serializes the MCP server's restarts. */
  private mcpQueue: Promise<void> = Promise.resolve();
  /** Where the MCP server stands, for the settings tab (see {@link restartMcp}). */
  mcpState: McpState = { phase: "off" };
  /** Who wants to hear of {@link mcpState} changes (the open settings tab). */
  private readonly mcpListeners = new Set<() => void>();
  /** Coalesces the rapid saves of live filtering into one `data.json` write. */
  private readonly persistStreamViews = debounce(() => void this.savePersisted(), 500, true);

  async onload(): Promise<void> {
    await this.loadSettings();

    this.repository = new ProjectsRepository(this.app, this.settings);
    this.repository.trackerBase = (tracker, id) => this.trackerBases[baseKey(tracker, id)];
    this.repository.taskDescription = (path) => this.taskDescriptions.get(path);
    this.watchTaskDescriptions();
    this.statusWatcher = new StreamStatusWatcher(
      this.app,
      this.settings,
      this.repository,
      (event) => this.events.emitLogEntry(event),
    );
    // Every change of a substream's log is repeated in its parent's log.
    this.registerEvent(
      this.events.onLogEntry((event) => {
        this.substreamLogQueue = this.substreamLogQueue.then(() => this.mirrorToParent(event));
      }),
    );

    this.addSettingTab(new AxoniteProjectsSettingTab(this.app, this));
    void this.restartMcp();

    this.addCommand({
      id: "scan-projects",
      name: "Просканировать проекты и стримы",
      callback: () => this.reportTree(),
    });

    this.addCommand({
      id: "create-project",
      name: "Создать проект",
      callback: () => this.openCreateProjectModal(),
    });

    this.addCommand({
      id: "create-stream",
      name: "Создать стрим",
      callback: () => this.openCreateStreamModal(),
    });

    this.addCommand({
      id: "create-team",
      name: "Создать команду",
      callback: () => this.openCreateTeamModal(),
    });

    this.addCommand({
      id: "create-person",
      name: "Создать сотрудника",
      callback: () => this.openCreatePersonModal(),
    });

    this.addCommand({
      id: "add-absence",
      name: "Добавить отсутствие",
      callback: () => this.openCreateAbsenceModal(),
    });

    this.addCommand({
      id: "add-period",
      name: "Добавить период",
      callback: () => this.openCreatePeriodModal(),
    });

    this.addCommand({
      id: "add-period-track",
      name: "Добавить шкалу периодов",
      callback: () => this.openCreateTrackModal(),
    });

    this.addCommand({
      id: "create-cadence-sprints",
      name: "Создать спринты по каденсу",
      callback: () => void this.syncCadenceSprints(true),
    });

    // Sprint notes due by the teams' cadences: at start-up, hourly (a sprint boundary
    // passes while Obsidian stays open), and shortly after a team note changes (its
    // cadence may just have been filled in).
    this.app.workspace.onLayoutReady(() => void this.syncCadenceSprints());
    this.registerInterval(window.setInterval(() => void this.syncCadenceSprints(), 60 * 60 * 1000));
    const syncCadenceSoon = debounce(() => void this.syncCadenceSprints(), 1500, true);
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        if (this.repository.isTeamPath(file)) syncCadenceSoon();
      }),
    );

    this.addCommand({
      id: "add-duty",
      name: "Добавить дежурство",
      callback: () => this.openCreateDutyModal(),
    });

    this.addCommand({
      id: "sync-duties",
      name: "Обновить дежурства",
      callback: () => void this.syncDuties(true),
    });

    // On-call shifts of the tracks fed from a scheduler: at start-up, hourly, and
    // shortly after a track note changes (its `source` / `schedule` may just be set).
    this.app.workspace.onLayoutReady(() => void this.syncDuties());
    this.registerInterval(window.setInterval(() => void this.syncDuties(), 60 * 60 * 1000));
    const syncDutiesSoon = debounce(() => void this.syncDuties(), 1500, true);
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        if (this.repository.isPeriodTrackPath(file)) syncDutiesSoon();
      }),
    );

    this.addCommand({
      id: "sync-jira-periods",
      name: "Обновить периоды из Jira",
      callback: () => void this.syncJiraPeriods(true),
    });

    // Period notes of the tracks fed from a Jira board (суперспринты): at start-up,
    // hourly, and shortly after a track note changes (its `board` may just be set).
    this.app.workspace.onLayoutReady(() => void this.syncJiraPeriods());
    this.registerInterval(window.setInterval(() => void this.syncJiraPeriods(), 60 * 60 * 1000));
    const syncJiraPeriodsSoon = debounce(() => void this.syncJiraPeriods(), 1500, true);
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        if (this.repository.isPeriodTrackPath(file)) syncJiraPeriodsSoon();
      }),
    );

    this.addCommand({
      id: "sync-hibob-absences",
      name: "Обновить отсутствия из HiBob",
      callback: () => void this.syncHibobAbsences(true),
    });

    // The persons' time off from HiBob, as their absences: at start-up and hourly.
    this.app.workspace.onLayoutReady(() => void this.syncHibobAbsences());
    this.registerInterval(window.setInterval(() => void this.syncHibobAbsences(), 60 * 60 * 1000));

    // Sprint velocity — the points of the closed sprints from Jira, and the capacity
    // snapshot of the sprints just over: at start-up and hourly.
    this.app.workspace.onLayoutReady(() => void this.syncVelocity());
    this.registerInterval(window.setInterval(() => void this.syncVelocity(), 60 * 60 * 1000));

    // Tasks of the streams linked to a Jira epic: a full pull at start-up, every
    // `TRACKER_TASKS_SYNC_MINUTES`, and a stream's own right after it is linked.
    this.addCommand({
      id: "sync-stream-tasks",
      name: "Обновить задачи стримов из Jira",
      callback: () => void this.syncStreamTasks(true),
    });
    this.addCommand({
      id: "match-persons-jira",
      name: "Сопоставить сотрудников с Jira",
      callback: () => void this.matchPersonsWithJira(true),
    });
    this.app.workspace.onLayoutReady(() => void this.syncStreamTasks());
    this.registerInterval(
      window.setInterval(() => void this.syncStreamTasks(), TRACKER_TASKS_SYNC_MINUTES * 60 * 1000),
    );
    this.registerEvent(
      this.app.metadataCache.on("changed", (file, _data, cache) => {
        if (!this.pendingTrackerPulls.has(file.path)) return;
        if (!cache.frontmatter?.tracker_parent) return;
        this.pendingTrackerPulls.delete(file.path);
        void this.syncStreamTasks(false, file.path);
      }),
    );

    this.addCommand({
      id: "change-stream-status",
      name: "Изменить статус стрима",
      callback: () => this.openChangeStatusModal(),
    });

    this.addCommand({
      id: "add-log-entry",
      name: "Добавить запись в журнал стрима",
      editorCallback: (editor) => this.addEmptyLogEntry(editor),
    });

    this.addCommand({
      id: "add-todo-task",
      name: "Добавить задачу в ToDo стрима",
      editorCallback: (editor) => this.addEmptyTodoTask(editor),
    });

    // Reconcile `updated`/the change log on status changes, and emit log events
    // for manual edits to the `## Логи` section (Task 8). `data` is the new note
    // content, which the watcher diffs against its last seen snapshot.
    this.registerEvent(
      this.app.metadataCache.on(
        "changed",
        (file, data, cache) => void this.statusWatcher.handleChange(file, data, cache),
      ),
    );
    this.app.workspace.onLayoutReady(() => void this.statusWatcher.seed());

    // In-note widget: a "+" button at the `## Логи` / `## ToDo` headings of stream
    // notes that drops a fresh, empty change-log entry / task for inline typing
    // (see docs/tasks.md).
    this.registerEditorExtension(logEntryButtonExtension(this.repository));

    // In-note widget: a status panel above a stream note's body — a button with
    // the current status that opens a dropdown of allowed transitions (Task 6).
    this.registerEditorExtension(
      streamStatusPanelExtension(
        this.repository,
        (file, status) => void this.changeStreamStatus(file, status),
        (file, priority) => void this.changeStreamPriority(file, priority),
        (file, kind) => void this.changeStreamKind(file, kind),
        (file) => void this.openGanttForStream(file),
        (file) => void openStreamTasksTab(this.app.workspace, file.path),
        (file, event) => this.openStreamTrackerMenu(file.path, event),
      ),
    );

    // In-note widget: a top toolbar on project notes with a "Типы стримов" button
    // that opens the per-project kinds manager (mirrors the stream status panel).
    this.registerEditorExtension(
      projectToolbarPanelExtension(this.app, this.repository, {
        loadKinds: (file) => this.repository.readProjectKinds(file),
        persistKinds: (file, kinds) => void this.saveProjectKinds(file, kinds),
        resetStreamsOfKinds: (file, keys) => void this.resetStreamsOfKinds(file, keys),
        loadAbsenceKinds: (file) => this.repository.readProjectAbsenceKinds(file),
        persistAbsenceKinds: (file, kinds) => void this.saveProjectAbsenceKinds(file, kinds),
        resetAbsencesOfKinds: (file, keys) => void this.resetAbsencesOfKinds(file, keys),
        loadStreamTypes: (file) => this.repository.readProjectStreamTypes(file),
        persistStreamTypes: (file, types) => void this.saveProjectStreamTypes(file, types),
        resetStreamsOfTypes: (file, keys) => void this.resetStreamsOfTypes(file, keys),
        createStream: (file) => this.openCreateStreamForProject(file),
      }),
    );

    // Inline link decoration: internal links to stream notes get a status icon
    // prefixed (tinted per status, like the streams table). The post-processor
    // covers Reading view; the editor extension covers Live Preview (where
    // CodeMirror renders inline links and post-processors don't reach them).
    // Either way, editing a line reveals the plain `[[…]]` source.
    this.registerMarkdownPostProcessor(streamLinkIconProcessor(this.app, this.repository));
    this.registerEditorExtension(streamLinkIconExtension(this.app, this.repository));

    // Same two-mode pairing for the event emoji opening a `## Логи` entry: it is
    // shown as the event's icon (status icon / ToDo checkbox) in both views.
    this.registerMarkdownPostProcessor(streamLogEventIconProcessor(this.app, this.repository));
    this.registerEditorExtension(streamLogEventIconExtension(this.repository));

    // And again for the `## Ссылки` table: an external link is prefixed with the
    // glyph of the service it points at (Miro, Jira, Confluence, Slack, …), or a
    // neutral globe when the URL matches nothing known.
    this.registerMarkdownPostProcessor(linkServiceIconProcessor(this.app, this.repository));
    this.registerEditorExtension(linkServiceIconExtension(this.repository));

    this.registerStreamsViews();
  }

  /**
   * Registers the streams views: the left-sidebar project streams tab (a sortable,
   * filterable table of a project's streams), the report page and the Gantt page.
   * Live hosts are tracked so a vault change under the root folder (a status edit, a
   * new stream, a rename) redraws them without a re-open.
   */
  private registerStreamsViews(): void {
    const hosts = new Set<StreamsRefreshTarget>();
    const refresh = debounce(() => hosts.forEach((host) => host.refresh()), 200, true);
    this.refreshViews = refresh;
    /** Adds `host` to the refresh registry; the returned function drops it again. */
    const registerHost = (host: StreamsRefreshTarget): (() => void) => {
      hosts.add(host);
      return () => hosts.delete(host);
    };

    const underRoot = (path: string): boolean => {
      const root = this.settings.rootFolder.trim();
      return root.length > 0 && (path === root || path.startsWith(`${root}/`));
    };
    const refreshIfUnderRoot = (path: string): void => {
      if (underRoot(path)) refresh();
    };

    this.registerView(
      PROJECT_STREAMS_VIEW_TYPE,
      (leaf) =>
        new ProjectStreamsView(
          leaf,
          this.repository,
          this.streamViewStore,
          registerHost,
          (project) => this.openCreateStreamForProjectNamed(project),
        ),
    );
    // Страница отчётов проекта — центральная вкладка, её открывает меню «⋯» в
    // заголовке панели стримов. Список открытых отчётов не храним: центральные листы
    // Obsidian восстанавливает сам (спецобработка ниже нужна листам сайдбара).
    this.registerView(
      PROJECT_REPORT_VIEW_TYPE,
      (leaf) => new ProjectReportView(leaf, this.repository, this.reportPeriodStore, registerHost),
    );
    // Страница Гантта проекта — тоже центральная вкладка из меню «⋯»; перетаскивание
    // «колбасок» пишет `start`/`end` во frontmatter стрима через плагин.
    this.registerView(
      PROJECT_GANTT_VIEW_TYPE,
      (leaf) =>
        new ProjectGanttView(
          leaf,
          this.repository,
          this.ganttStateStore,
          registerHost,
          (path, dates, reason) => this.changeStreamDates(path, dates, reason),
          (path, predecessors, keepRaw) =>
            this.changeStreamDependencies(path, predecessors, keepRaw),
          (path, parentPath) => this.changeStreamParent(path, parentPath),
          (parentPath, title) => this.createSubstream(parentPath, title),
          (path, title) => this.renameStream(path, title),
          (project, title) => this.createProjectStream(project, title),
          (path, status) =>
            this.withStreamFile(path, (file) => this.changeStreamStatus(file, status)),
          (path, priority) =>
            this.withStreamFile(path, (file) => this.changeStreamPriority(file, priority)),
          (projectFolder, personPath) => this.openCreateAbsenceModal(projectFolder, personPath),
          (projectFolder, teamPaths) => this.promptNewPersonIn(projectFolder, teamPaths),
          (projectFolder) => this.openCreatePeriodModal(projectFolder),
          (projectFolder) => this.openCreateTrackModal(projectFolder),
          (projectFolder) => this.openCreateDutyModal(projectFolder),
          (source, schedule) => this.dutyCache[dutyCacheKey(source, schedule)] ?? null,
          (source, schedule) => this.syncDuties(false, dutyCacheKey(source, schedule)),
          (trackPath) => this.jiraPeriodsState.get(trackPath) ?? null,
          (trackPath) => this.syncJiraPeriods(false, trackPath),
          (projectFolder, teamPath, sprintPath) =>
            this.openSprintCapacity(projectFolder, teamPath, sprintPath),
          (id) => this.integrationDisabled(id),
          (track) => this.openChangeDutySource(track),
          {
            available: () => this.integrationSignedIn("hibob"),
            state: () => this.hibobState,
            sync: () => this.syncHibobAbsences(),
            loading: (path) => this.hibobPersonLoading(path),
            busy: () => this.hibobLoading.size > 0,
            personState: (path) => this.hibobPersonState.get(path) ?? null,
            syncPerson: (path) => this.syncHibobAbsences(false, path),
            onLoading: (listener) => this.onHibobLoading(listener),
          },
          (project, team) => this.sprintCapacityDays(project, team),
          () => this.forecastBasisStore.get(),
        ),
    );
    // Экран задач стрима — центральная вкладка, по одной на стрим; вход из панели
    // стрима, из меню строки на Гантте и командой.
    this.registerView(
      STREAM_TASKS_VIEW_TYPE,
      (leaf) =>
        new StreamTasksView(
          leaf,
          this.repository,
          registerHost,
          (projectFolder) =>
            this.promptNewPersonIn(projectFolder).then((person) => person?.path ?? null),
          this.taskSlotStore,
          this.taskTrackerPort,
          this.taskFilterStore,
          this.forecastBasisStore,
          (project, team) => this.sprintCapacityDays(project, team),
        ),
    );
    // A task's slot is kept by its path: a renamed task, stream or folder takes it along.
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (remapTaskSlots(this.taskSlots, oldPath, file.path)) this.persistStreamViews();
      }),
    );
    this.addCommand({
      id: "open-stream-tasks",
      name: "Открыть задачи стрима",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !this.repository.hasTaskBoard(file.path)) return false;
        if (!checking) void openStreamTasksTab(this.app.workspace, file.path);
        return true;
      },
    });
    // Экран планирования спринта — центральная вкладка, по одной на спринт; вход из
    // попапа капасити, из меню ячейки спринта на Гантте и командой.
    this.registerView(
      SPRINT_PLAN_VIEW_TYPE,
      (leaf) => new SprintPlanView(leaf, this, registerHost),
    );
    // Статистика команды по людям — центральная вкладка, по одной на команду; вход из
    // попапа капасити.
    this.registerView(TEAM_STATS_VIEW_TYPE, (leaf) => new TeamStatsView(leaf, this, registerHost));
    this.addCommand({
      id: "open-sprint-plan",
      name: "Спланировать спринт",
      callback: () => {
        const sprint = this.sprintToPlan();
        if (sprint) void openSprintPlanTab(this.app.workspace, sprint);
        else new Notice("Axonite Projects: откройте заметку спринта или проекта с командой.");
      },
    });
    // Вкладки проектов, открытые в прошлой сессии, восстанавливаются сами: Obsidian
    // хранит листы боковой панели в своём `workspace.json`, но вкладки плагина
    // переживают перезапуск не всегда (лист исчезает, если при восстановлении тип
    // вью ещё не зарегистрирован), поэтому список проектов держим у себя.
    this.app.workspace.onLayoutReady(() => void this.restoreProjectTabs());
    // The ribbon button is the only entry point of the projects menu; the command
    // opens the very same popup, anchored to that button.
    const ribbon = this.addRibbonIcon(PROJECT_STREAMS_ICON, PROJECTS_MENU_TITLE, () =>
      this.toggleProjectsMenu(ribbon),
    );
    this.addCommand({
      id: "open-projects-menu",
      name: "Открыть меню проектов",
      callback: () => this.toggleProjectsMenu(ribbon),
    });

    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => refreshIfUnderRoot(file.path)),
    );
    this.registerEvent(this.app.vault.on("create", (file) => refreshIfUnderRoot(file.path)));
    this.registerEvent(this.app.vault.on("delete", (file) => refreshIfUnderRoot(file.path)));
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (underRoot(file.path) || underRoot(oldPath)) refresh();
      }),
    );
  }

  /**
   * Opens the projects menu next to the ribbon button, or closes the one already
   * open (a second click on the button dismisses it). Picking a project opens its
   * streams tab — or reveals the tab it already has.
   */
  private toggleProjectsMenu(anchor: HTMLElement): void {
    if (this.closeProjectsMenu) {
      this.closeProjectsMenu();
      return;
    }
    this.closeProjectsMenu = openProjectsMenuPopup(anchor, this.repository, {
      onPick: (project) => void openProjectStreamsTab(this.app.workspace, project),
      onCreate: () => this.openCreateProjectModal(),
      onClose: () => (this.closeProjectsMenu = null),
    });
  }

  /**
   * Re-opens the streams tabs of the projects saved in `data.json` (skipping any
   * Obsidian already restored), then starts mirroring the open tabs back into it.
   *
   * Tracking starts only here, after the restore: a `layout-change` fired earlier —
   * while the workspace still had no tabs — would otherwise persist an empty list
   * and lose exactly what we are restoring.
   */
  private async restoreProjectTabs(): Promise<void> {
    for (const project of this.openProjectTabs) {
      await openProjectStreamsTab(this.app.workspace, project, { reveal: false });
    }
    this.registerEvent(this.app.workspace.on("layout-change", () => this.rememberProjectTabs()));
    this.rememberProjectTabs();
  }

  /** Persists the currently open project tabs when that set actually changed. */
  private rememberProjectTabs(): void {
    if (this.unloading) return;
    const open = openProjectStreamsTabs(this.app.workspace);
    if (open.join("\n") === this.openProjectTabs.join("\n")) return;
    this.openProjectTabs = open;
    this.persistStreamViews();
  }

  async onunload(): Promise<void> {
    this.unloading = true;
    void this.stopMcp();
    this.closeProjectsMenu?.();
    this.statusWatcher?.dispose();
  }

  async loadSettings(): Promise<void> {
    const raw = (await this.loadData()) as Record<string, unknown> | null;
    if (raw && "settings" in raw) {
      const data = raw as unknown as PersistedData;
      this.settings = { ...DEFAULT_SETTINGS, ...data.settings };
      this.settings.integrations = mergeIntegrationSettings(data.settings?.integrations);
      this.settings.mcp = sanitizeMcpSettings(data.settings?.mcp);
      this.streamViews = sanitizeStoredStreamViews(data.streamViews);
      // Периоды отчётов какое-то время жили в `streamViews` под ключами `axp-report:` —
      // теперь у них своя карта, а осевшие записи выбрасываем (перезапись ниже).
      for (const id of Object.keys(this.streamViews)) {
        if (id.startsWith(LEGACY_REPORT_VIEW_ID_PREFIX)) delete this.streamViews[id];
      }
      this.reportPeriods = sanitizeStoredReportPeriods(data.reportPeriods);
      this.ganttViews = sanitizeStoredGanttViews(data.ganttViews);
      this.openProjectTabs = sanitizeOpenProjectTabs(data.openProjectTabs);
      this.dutyCache = sanitizeDutyCache(data.dutyCache);
      this.taskSlots = sanitizeTaskSlots(data.taskSlots, data.taskRowPitch);
      this.taskFilter = sanitizeTaskFilter(data.taskFilter);
      this.trackerBases = sanitizeTrackerBases(data.trackerBases);
      this.outsidePlans = sanitizeOutsidePlans(data.outsidePlans);
      this.trackerPrStamps = Object.fromEntries(
        Object.entries(asObject(data.trackerPrStamps) ?? {}).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
      this.hibobMisses = Object.fromEntries(
        Object.entries(asObject(data.hibobMisses) ?? {}).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
      this.hibobForbidden = Object.fromEntries(
        Object.entries(asObject(data.hibobForbidden) ?? {}).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
      this.hibobHolidays = Object.fromEntries(
        Object.entries(asObject(data.hibobHolidays) ?? {}).flatMap(([path, days]) =>
          Array.isArray(days)
            ? [[path, days.filter((day): day is string => typeof day === "string")]]
            : [],
        ),
      );
      this.hibobHolidaysAt = typeof data.hibobHolidaysAt === "string" ? data.hibobHolidaysAt : null;
      // Sanitizing drops fields the current schema no longer has (`sortBy`/`sortDir`
      // of the removed date column, say). Rewrite the file when that actually changed
      // something, so stale keys go away instead of lingering until the next toolbar
      // click — a normal load of an up-to-date file writes nothing.
      if (JSON.stringify(data.streamViews ?? {}) !== JSON.stringify(this.streamViews)) {
        await this.savePersisted();
      }
    } else {
      // Legacy layout: the whole blob was the flat settings object. Adopt it as-is;
      // it migrates to the nested shape on the next save.
      this.settings = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
      this.settings.integrations = defaultIntegrationSettings();
      this.settings.mcp = sanitizeMcpSettings(undefined);
      this.streamViews = {};
      this.reportPeriods = {};
      this.ganttViews = {};
      this.openProjectTabs = [];
    }
  }

  async saveSettings(): Promise<void> {
    await this.savePersisted();
  }

  /** Writes the whole `data.json` blob (settings + persisted view state). */
  private async savePersisted(): Promise<void> {
    const data: PersistedData = {
      settings: this.settings,
      streamViews: this.streamViews,
      reportPeriods: this.reportPeriods,
      ganttViews: this.ganttViews,
      openProjectTabs: this.openProjectTabs,
      dutyCache: this.dutyCache,
      taskSlots: this.taskSlots,
      taskRowPitch: ROW_PITCH,
      taskFilter: this.taskFilter,
      trackerBases: this.trackerBases,
      outsidePlans: this.outsidePlans,
      trackerPrStamps: this.trackerPrStamps,
      hibobMisses: this.hibobMisses,
      hibobForbidden: this.hibobForbidden,
      hibobHolidays: this.hibobHolidays,
      ...(this.hibobHolidaysAt ? { hibobHolidaysAt: this.hibobHolidaysAt } : {}),
    };
    await this.saveData(data);
  }

  /** Backs the streams tabs' {@link StreamsViewStore} with the `data.json` map. */
  private get streamViewStore(): StreamsViewStore {
    return {
      load: (id) => {
        const saved = this.streamViews[id];
        return saved ? cloneStreamsViewState(saved) : null;
      },
      save: (id, state) => {
        this.streamViews[id] = cloneStreamsViewState(state);
        this.persistStreamViews();
      },
    };
  }

  /** Backs the report pages' {@link LogPeriodStore} with the `data.json` map. */
  private get reportPeriodStore(): LogPeriodStore {
    return {
      load: (project) => {
        const saved = this.reportPeriods[project];
        return saved ? { ...saved } : null;
      },
      save: (project, period) => {
        this.reportPeriods[project] = { ...period };
        this.persistStreamViews();
      },
    };
  }

  /** The positions stored for a stream's tasks on its tasks screen (task path → position). */
  taskPositions(stream: string): Record<string, TaskPosition> {
    return this.taskSlotStore.load(stream);
  }

  /** Backs the tasks screens' {@link TaskSlotStore} with the `data.json` map. */
  private get taskSlotStore(): TaskSlotStore {
    return {
      load: (stream) => ({ ...(this.taskSlots[stream] ?? {}) }),
      save: (stream, slots) => {
        if (Object.keys(slots).length === 0) delete this.taskSlots[stream];
        else this.taskSlots[stream] = { ...slots };
        this.persistStreamViews();
      },
    };
  }

  // --- MCP server (Задача 24) ----------------------------------------------------------

  /**
   * (Re)starts the MCP server after a settings change: stops the running one, then
   * listens again when it is on and the app is the desktop one.
   * Runs one at a time. The state goes through `starting` / `stopping` / `restarting`
   * to `running`, `off` or `error` ({@link mcpState}, {@link onMcpStateChange}); a
   * transition is held for at least {@link MCP_MIN_TRANSITION_MS}, so the settings
   * tab's indicator does not just flicker.
   */
  restartMcp(): Promise<void> {
    const run = this.mcpQueue.then(async () => {
      const began = Date.now();
      const hold = async (): Promise<void> => {
        const left = MCP_MIN_TRANSITION_MS - (Date.now() - began);
        if (left > 0 && !this.unloading) await sleep(left);
      };
      const { enabled, port } = this.settings.mcp;
      const want = enabled && !this.unloading;
      const was = this.mcpServer;
      if (was === null && !want) {
        this.setMcpState({ phase: "off" });
        return;
      }
      this.setMcpState({
        phase: was === null ? "starting" : want ? "restarting" : "stopping",
        port,
      });
      this.mcpServer = null;
      await was?.stop();
      if (!want) {
        await hold();
        this.setMcpState({ phase: "off" });
        return;
      }
      const fail = async (error: string): Promise<void> => {
        await hold();
        this.setMcpState({ phase: "error", port, error });
      };
      if (!Platform.isDesktopApp) {
        return fail("MCP-сервер работает только в десктопном Obsidian.");
      }
      const server = new McpHttpServer({
        port,
        name: "axonite-projects",
        title: "Axonite Projects",
        version: this.manifest.version,
        instructions: MCP_INSTRUCTIONS,
        tools: createMcpTools({
          app: this.app,
          repository: this.repository,
          taskPositions: (stream) => this.taskSlotStore.load(stream),
          saveTaskPositions: (stream, positions) => {
            this.taskSlotStore.save(stream, positions);
            for (const leaf of this.app.workspace.getLeavesOfType(STREAM_TASKS_VIEW_TYPE)) {
              if (leaf.view instanceof StreamTasksView) leaf.view.refresh();
            }
          },
          taskFilter: () => this.taskFilter,
          setStreamDates: async (path, dates, reason) => {
            const changed = await this.writeStreamDates(path, dates, reason);
            await this.substreamLogQueue;
            return changed;
          },
          addStreamLog: async (path, text) => {
            const file = this.app.vault.getAbstractFileByPath(path);
            if (!(file instanceof TFile)) throw new LogEntryError("Заметка стрима не найдена.");
            await this.addLogEntry(file, withLogMarker(text));
            // The parent's copy too, so the tool answers with both notes written.
            await this.substreamLogQueue;
          },
        }),
      });
      try {
        await server.start();
      } catch (error) {
        const code = (error as { code?: string }).code;
        return fail(
          code === "EADDRINUSE"
            ? `Порт ${port} занят — выберите другой.`
            : `Сервер не запустился: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      this.mcpServer = server;
      await hold();
      this.setMcpState({ phase: "running", port });
    });
    this.mcpQueue = run.catch(() => undefined);
    return run;
  }

  private async stopMcp(): Promise<void> {
    const server = this.mcpServer;
    this.mcpServer = null;
    this.setMcpState({ phase: "off" });
    await server?.stop();
  }

  /** `true` while the MCP server is starting, stopping or restarting. */
  get mcpBusy(): boolean {
    const { phase } = this.mcpState;
    return phase === "starting" || phase === "stopping" || phase === "restarting";
  }

  /** Calls `listener` on every change of {@link mcpState}; returns the unsubscribe. */
  onMcpStateChange(listener: () => void): () => void {
    this.mcpListeners.add(listener);
    return () => this.mcpListeners.delete(listener);
  }

  private setMcpState(state: McpState): void {
    this.mcpState = state;
    for (const listener of [...this.mcpListeners]) listener();
  }

  /** The address the MCP server listens on (on `port`, else the set one). */
  mcpUrl(port: number = this.settings.mcp.port): string {
    return `http://127.0.0.1:${port}${MCP_PATH}`;
  }

  /** Backs the Gantt pages' {@link GanttStateStore} with the `data.json` map. */
  private get ganttStateStore(): GanttStateStore {
    return {
      load: (project) => {
        const saved = this.ganttViews[project];
        return saved ? cloneGanttViewState(saved) : null;
      },
      save: (project, state) => {
        this.ganttViews[project] = cloneGanttViewState(state);
        this.persistStreamViews();
      },
    };
  }

  private openCreateProjectModal(): void {
    new CreateProjectModal(this.app, (name) => this.createProject(name)).open();
  }

  /** Creates a project and opens its note. Returns `false` on a reported error. */
  private async createProject(name: string): Promise<boolean> {
    try {
      const file = await this.repository.createProject(name);
      await this.openNote(file);
      new Notice(`Проект создан: ${file.path}`);
      return true;
    } catch (error) {
      this.reportCreateError(error, "проект");
      return false;
    }
  }

  private openCreateStreamModal(): void {
    const projects = this.projectsForPicker();
    if (!projects) return;
    new CreateStreamModal(this.app, projects, this.activeProjectFolder(), (project, title) =>
      this.createStream(project, title),
    ).open();
  }

  /** Opens the name + project prompt that creates a team note (`Teams/` of the project). */
  private openCreateTeamModal(): void {
    const projects = this.projectsForPicker();
    if (!projects) return;
    new CreateStreamModal(
      this.app,
      projects,
      this.activeProjectFolder(),
      (project, title) => this.createTeam(project, title),
      { title: "Новая команда", placeholder: "Например: Платёжная команда" },
    ).open();
  }

  /** Opens the name + project prompt that creates a person note (`Persons/` of the project). */
  private openCreatePersonModal(): void {
    const projects = this.projectsForPicker();
    if (!projects) return;
    new CreatePersonModal(this.app, projects, this.activeProjectFolder(), (project, person) =>
      this.createPerson(project, person),
    ).open();
  }

  /**
   * «Новый сотрудник…» of a person picker: the person prompt for `project` alone,
   * resolving to the created person (the note is not opened — the picker goes on with
   * them), or `null` when the prompt is dismissed. `teamPaths` come ticked in the
   * prompt (a team's «Новый сотрудник…»); the result carries the teams finally picked.
   */
  private promptNewPerson(
    project: Project,
    teamPaths: readonly string[] = [],
  ): Promise<NewPersonResult | null> {
    return new Promise((resolve) => {
      let created: NewPersonResult | null = null;
      new CreatePersonModal(
        this.app,
        [project],
        project.folder,
        async (target, person) => {
          try {
            const { person: made } = await this.repository.createPerson(target, person);
            created = { ...made, teamPaths: person.teamPaths };
            return true;
          } catch (error) {
            this.reportCreateError(error, "сотрудника");
            return false;
          }
        },
        { fixedProject: true, teamPaths, onClosed: () => resolve(created) },
      ).open();
    });
  }

  /**
   * {@link promptNewPerson} for the project in `projectFolder` (the Gantt's pickers and
   * the capacity popup's members menu).
   */
  promptNewPersonIn(
    projectFolder: string,
    teamPaths: readonly string[] = [],
  ): Promise<NewPersonResult | null> {
    const project = this.projectsForPicker()?.find((p) => p.folder === projectFolder);
    return project ? this.promptNewPerson(project, teamPaths) : Promise.resolve(null);
  }

  /**
   * Opens the absence prompt: preselects `projectFolder` / `personPath` when given (the
   * Gantt's person row), else the project of the active note — and its person, when the
   * note is a person's or one of their absences.
   */
  private openCreateAbsenceModal(projectFolder?: string, personPath?: string | null): void {
    const projects = this.projectsForPicker();
    if (!projects) return;
    let person = personPath ?? null;
    if (projectFolder === undefined) {
      const active = this.app.workspace.getActiveFile()?.path ?? "";
      person =
        projects
          .flatMap((project) => project.persons)
          .find(
            (candidate) =>
              candidate.path === active ||
              candidate.absences.some((absence) => absence.path === active),
          )?.path ?? null;
    }
    new CreateAbsenceModal(
      this.app,
      projects,
      { projectFolder: projectFolder ?? this.activeProjectFolder(), personPath: person },
      (project, target, absence) => this.createAbsence(project, target, absence),
      (project) => this.promptNewPerson(project),
    ).open();
  }

  /**
   * Opens the period prompt (a track's period, суперспринт and the like): preselects
   * `projectFolder` when given (the Gantt's add menu), else the active note's project.
   */
  private openCreatePeriodModal(projectFolder?: string): void {
    const projects = this.projectsForPicker();
    if (!projects) return;
    new CreatePeriodModal(
      this.app,
      projects,
      projectFolder ?? this.activeProjectFolder(),
      (project, trackTitle, period) => this.createPeriod(project, trackTitle, period),
      (project) => this.promptNewPerson(project),
    ).open();
  }

  /**
   * Opens «Добавить шкалу периодов» for the project in `projectFolder` (the Gantt's add
   * menu) — the prompt has no project field. From the command it is the active note's
   * project, or the only one there is; otherwise a notice sends the user to the chart.
   */
  private openCreateTrackModal(projectFolder?: string): void {
    const projects = this.projectsForPicker();
    if (!projects) return;
    const folder = projectFolder ?? this.activeProjectFolder();
    const project =
      projects.find((p) => p.folder === folder) ?? (projects.length === 1 ? projects[0] : null);
    if (!project) {
      new Notice("Axonite Projects: откройте Гант проекта и добавьте шкалу из меню «+».");
      return;
    }
    new CreateTrackModal(this.app, this, project, (title, board) =>
      this.createPeriodTrack(project, title, board),
    ).open();
  }

  /**
   * The projects a creation prompt picks from, or `null` (with a notice) when there
   * are none or the tree cannot be read.
   */
  private projectsForPicker(): Project[] | null {
    let projects: Project[];
    try {
      projects = this.repository.buildTree().projects;
    } catch (error) {
      if (error instanceof RootFolderMissingError) {
        new Notice(`Axonite Projects: ${error.message} Укажите её в настройках.`);
        return null;
      }
      console.error("Axonite Projects: не удалось прочитать проекты", error);
      new Notice("Axonite Projects: не удалось прочитать проекты. Подробности в консоли.");
      return null;
    }

    if (projects.length === 0) {
      new Notice("Axonite Projects: сначала создайте проект.");
      return null;
    }
    return projects;
  }

  /**
   * The «Показать на Ганте» jump from a stream note's panel: opens (or reveals) the
   * parent project's Gantt page with the stream scrolled to and flashed, closing the
   * note on the way — the note's own leaf becomes the Gantt tab when the project has
   * none yet, and is detached when a Gantt tab already exists (see
   * `openProjectGanttTab`). The leaf is found through the active Markdown view: the
   * click came from its panel, so it is the active one; if it is not (the note is
   * somewhere else), the page just opens in a new tab and the note stays.
   */
  private async openGanttForStream(file: TFile): Promise<void> {
    const project = this.repository.projectNoteForStream(file);
    if (!project) return;
    const active = this.app.workspace.getActiveViewOfType(MarkdownView);
    const streamLeaf = active?.file?.path === file.path ? active.leaf : undefined;
    await openProjectGanttTab(this.app.workspace, project.name, {
      replaceLeaf: streamLeaf,
      focusStream: file.path,
    });
  }

  /**
   * Opens a title-only prompt to create a stream under the project `file` sits on
   * (the "Добавить стрим" button on a project note). The project is fixed, so —
   * unlike {@link openCreateStreamModal} — there is no project picker.
   */
  private openCreateStreamForProject(file: TFile): void {
    this.promptNewStream((project) => project.path === file.path);
  }

  /**
   * The same prompt addressed by project name — what the streams tab has to go on
   * (its «Добавить стрим» menu item and the empty list's "Добавить" link).
   */
  private openCreateStreamForProjectNamed(name: string): void {
    this.promptNewStream((project) => project.name === name);
  }

  /**
   * Resolves the one project `match` picks and opens the title prompt for it. Every
   * failure on the way (root folder unset, unreadable tree, project gone) is reported
   * as a notice — the callers have nothing to add to it.
   */
  private promptNewStream(match: (project: Project) => boolean): void {
    let project: Project | undefined;
    try {
      project = this.repository.buildTree().projects.find(match);
    } catch (error) {
      if (error instanceof RootFolderMissingError) {
        new Notice(`Axonite Projects: ${error.message} Укажите её в настройках.`);
        return;
      }
      console.error("Axonite Projects: не удалось прочитать проекты", error);
      new Notice("Axonite Projects: не удалось прочитать проекты. Подробности в консоли.");
      return;
    }

    if (!project) {
      new Notice("Axonite Projects: не удалось определить проект для стрима.");
      return;
    }

    const parent = project;
    new PromptStreamTitleModal(this.app, parent.name, (title) =>
      this.createStream(parent, title),
    ).open();
  }

  /** Creates a stream and opens its note. Returns `false` on a reported error. */
  /**
   * Creates a substream of the stream at `parentPath` (the Gantt's inline draft row).
   * Unlike {@link createStream} it neither opens the note nor announces it: the chart
   * draws the new row in the draft's place and flashes it. Resolves to the note's path,
   * or `null` after reporting the failure.
   */
  private async createSubstream(parentPath: string, title: string): Promise<string | null> {
    try {
      const { projects } = this.repository.buildTree();
      const project = projects.find((candidate) =>
        candidate.streams.some((stream) => stream.path === parentPath),
      );
      const parent = project?.streams.find((stream) => stream.path === parentPath);
      if (!project || !parent) {
        new Notice("Axonite Projects: родительский стрим не найден.");
        return null;
      }
      const file = await this.repository.createStream(project, title, parent);
      return file.path;
    } catch (error) {
      this.reportCreateError(error, "подстрим");
      return null;
    }
  }

  /**
   * Creates a top-level stream titled `title` in the project named `projectName` (the
   * Gantt corner's «+»). Like {@link createSubstream} it neither opens the note nor
   * announces it — the chart flashes the new row. Resolves to the note's path, or
   * `null` after reporting the failure.
   */
  private async createProjectStream(projectName: string, title: string): Promise<string | null> {
    try {
      const project = this.repository.buildTree().projects.find((p) => p.name === projectName);
      if (!project) {
        new Notice("Axonite Projects: проект не найден.");
        return null;
      }
      const file = await this.repository.createStream(project, title);
      return file.path;
    } catch (error) {
      this.reportCreateError(error, "стрим");
      return null;
    }
  }

  private async renameStream(path: string, title: string): Promise<StreamRenameResult | null> {
    try {
      const { projects } = this.repository.buildTree();
      const project = projects.find((candidate) =>
        candidate.streams.some((stream) => stream.path === path),
      );
      const stream = project?.streams.find((candidate) => candidate.path === path);
      if (!project || !stream) {
        new Notice("Axonite Projects: заметка стрима не найдена.");
        return null;
      }
      return await this.repository.renameStream(project, stream, title);
    } catch (error) {
      if (error instanceof EntityCreateError || error instanceof RootFolderMissingError) {
        new Notice(`Axonite Projects: ${error.message}`);
        return null;
      }
      console.error("Axonite Projects: не удалось переименовать стрим", error);
      new Notice("Axonite Projects: не удалось переименовать стрим. Подробности в консоли.");
      return null;
    }
  }

  private async createStream(project: Project, title: string): Promise<boolean> {
    try {
      const file = await this.repository.createStream(project, title);
      await this.openNote(file);
      new Notice(`Стрим создан: ${file.path}`);
      return true;
    } catch (error) {
      this.reportCreateError(error, "стрим");
      return false;
    }
  }

  private async createTeam(project: Project, title: string): Promise<boolean> {
    try {
      const file = await this.repository.createTeam(project, title);
      await this.openNote(file);
      new Notice(`Команда создана: ${file.path}`);
      return true;
    } catch (error) {
      this.reportCreateError(error, "команду");
      return false;
    }
  }

  private async createPerson(project: Project, person: NewPerson): Promise<boolean> {
    try {
      const { file } = await this.repository.createPerson(project, person);
      await this.openNote(file);
      new Notice(`Сотрудник создан: ${file.path}`);
      return true;
    } catch (error) {
      this.reportCreateError(error, "сотрудника");
      return false;
    }
  }

  private async createAbsence(
    project: Project,
    person: Person,
    absence: NewAbsence,
  ): Promise<boolean> {
    try {
      const file = await this.repository.createAbsence(project, person, absence);
      new Notice(`Отсутствие создано: ${file.path}`);
      return true;
    } catch (error) {
      this.reportCreateError(error, "отсутствие");
      return false;
    }
  }

  private async createPeriod(
    project: Project,
    trackTitle: string,
    period: NewPeriod,
  ): Promise<boolean> {
    try {
      const file = await this.repository.createPeriod(project, trackTitle, period);
      new Notice(`Период создан: ${file.path}`);
      return true;
    } catch (error) {
      this.reportCreateError(error, "период");
      return false;
    }
  }

  /**
   * Creates a period track, kept by hand or fed from the Jira board `board`. The
   * periods of a Jira-fed one are made by the sync that the new track note sets off
   * once the metadata cache has read it (see `onload`).
   */
  private async createPeriodTrack(
    project: Project,
    title: string,
    board?: string,
  ): Promise<boolean> {
    try {
      await this.repository.createPeriodTrack(project, title, board);
      new Notice(
        board === undefined
          ? `Шкала «${title}» создана.`
          : `Шкала «${title}» создана, загружаю спринты из Jira…`,
      );
      return true;
    } catch (error) {
      this.reportCreateError(error, "шкалу");
      return false;
    }
  }

  /**
   * Creates the sprint notes the teams' cadences are due (see
   * `ProjectsRepository.ensureCadenceSprints`). Runs are chained, so two triggers
   * close together never race to create the same note. The running sprints then get
   * their roster fixed (`ProjectsRepository.ensureSprintRosters`). `notify` reports the
   * outcome (the command); the background runs stay silent and only log failures.
   */
  private syncCadenceSprints(notify = false): Promise<void> {
    this.cadenceQueue = this.cadenceQueue.then(async () => {
      try {
        const created = await this.repository.ensureCadenceSprints();
        try {
          await this.repository.ensureSprintRosters();
        } catch (error) {
          console.error("Axonite Projects: не удалось записать состав спринта", error);
        }
        if (notify) {
          new Notice(
            created > 0
              ? `Axonite Projects: создано спринтов — ${created}.`
              : "Axonite Projects: все спринты по каденсу уже созданы.",
          );
        }
      } catch (error) {
        console.error("Axonite Projects: не удалось создать спринты по каденсу", error);
        if (notify)
          new Notice("Axonite Projects: не удалось создать спринты. Подробности в консоли.");
      }
    });
    return this.cadenceQueue;
  }

  /**
   * Fetches the on-call shifts of every schedule a period track is fed from (see
   * `duty.ts`) into the `data.json` cache and redraws the views. A failed schedule keeps
   * its previous shifts and records the error, which its track's row shows. Runs are
   * chained like the cadence runs. `notify` reports the outcome (the command and the
   * settings button); the background runs stay silent. `only` limits the run to one
   * schedule (by `dutyCacheKey`) — a refresh asked from its track's icon.
   */
  syncDuties(notify = false, only?: string): Promise<void> {
    this.dutyQueue = this.dutyQueue.then(async () => {
      const schedules = new Map<string, { source: DutySource; schedule: string }>();
      try {
        for (const project of this.repository.buildTree().projects) {
          for (const track of project.periodTracks) {
            if (!track.source || !track.schedule) continue;
            const key = dutyCacheKey(track.source, track.schedule);
            if (only !== undefined && key !== only) continue;
            schedules.set(key, { source: track.source, schedule: track.schedule });
          }
        }
      } catch (error) {
        if (!(error instanceof RootFolderMissingError)) console.error(error);
        return;
      }
      if (schedules.size === 0) {
        if (notify) {
          new Notice(
            "Axonite Projects: дежурств пока нет. Подключите расписание: Гант → «+» → «Добавить дежурство».",
          );
        }
        return;
      }
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const from = new Date(today.getTime() - DUTY_SYNC_PAST_DAYS * 86_400_000);
      const to = new Date(today.getTime() + DUTY_SYNC_FUTURE_DAYS * 86_400_000);
      const failed: string[] = [];
      let skipped = 0;
      for (const [key, { source, schedule }] of schedules) {
        const previous = this.dutyCache[key];
        // Switched off in the settings: not asked, and not an error — the shifts stay.
        if (this.integrationDisabled(source)) {
          skipped++;
          if (previous?.error !== undefined) {
            this.dutyCache[key] = { fetchedAt: previous.fetchedAt, shifts: previous.shifts };
          }
          continue;
        }
        try {
          const def = INTEGRATIONS[source];
          const auth = this.integrationAuth(source);
          if (!auth) throw new Error(this.integrationMissing(source));
          if (!def.duties) throw new Error(`${def.title} не предоставляет дежурства`);
          const fetched = await def.duties.fetchShifts(schedule, from, to, auth);
          // The past before the window is kept: the cache is the history, never pruned.
          const shifts = mergeDutyHistory(previous?.shifts ?? [], fetched, from.getTime());
          this.dutyCache[key] = { fetchedAt: new Date().toISOString(), shifts };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`Axonite Projects: не удалось получить дежурства ${key}`, error);
          this.dutyCache[key] = {
            fetchedAt: previous?.fetchedAt ?? "",
            shifts: previous?.shifts ?? [],
            error: message,
          };
          failed.push(`${INTEGRATIONS[source].title} ${schedule}: ${message}`);
        }
      }
      await this.savePersisted();
      this.refreshViews();
      if (notify) {
        new Notice(
          failed.length === 0
            ? `Axonite Projects: дежурства обновлены (расписаний — ${schedules.size - skipped}` +
                (skipped > 0 ? `, отключённых интеграций — ${skipped}).` : ").")
            : `Axonite Projects: не удалось обновить дежурства.\n${failed.join("\n")}`,
        );
      }
    });
    return this.dutyQueue;
  }

  /**
   * Brings the period notes of every track fed from a Jira board (`source: jira` +
   * `board`, see `jiraPeriods.ts`) in step with the board's sprints: missing notes are
   * created, changed titles and dates rewritten, nothing deleted. A track's failure
   * leaves its notes as they were and is kept in {@link jiraPeriodsState}, which the
   * track's row shows. Runs are chained; `notify` reports the outcome (the command), the
   * background runs stay silent. `onlyTrack` limits the run to the track at that path —
   * a refresh asked from its row's icon.
   */
  syncJiraPeriods(notify = false, onlyTrack?: string): Promise<void> {
    this.jiraPeriodsQueue = this.jiraPeriodsQueue.then(async () => {
      let projects;
      try {
        projects = this.repository.buildTree().projects;
      } catch (error) {
        if (!(error instanceof RootFolderMissingError)) console.error(error);
        return;
      }
      const failed: string[] = [];
      let tracks = 0;
      let written = 0;
      for (const project of projects) {
        for (const track of project.periodTracks) {
          if (!track.jiraBoard) continue;
          if (onlyTrack !== undefined && track.path !== onlyTrack) continue;
          // Jira switched off in the settings: not asked, and not an error.
          if (this.integrationDisabled("jira")) {
            const last = this.jiraPeriodsState.get(track.path);
            if (last?.error !== undefined) this.jiraPeriodsState.set(track.path, { at: last.at });
            continue;
          }
          tracks++;
          try {
            const auth = this.integrationAuth("jira");
            if (!auth) throw new Error(this.integrationMissing("jira"));
            const provider = INTEGRATIONS.jira.sprints;
            if (!provider) throw new Error("Jira не предоставляет спринты");
            const sprints = await provider.fetchSprints(track.jiraBoard, auth);
            const plan = planJiraPeriods(track.periods, sprints);
            written += await this.repository.applyJiraPeriods(project, track, plan);
            this.jiraPeriodsState.set(track.path, { at: new Date() });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.error(`Axonite Projects: периоды шкалы ${track.title} из Jira`, error);
            failed.push(`${track.title}: ${message}`);
            this.jiraPeriodsState.set(track.path, { at: new Date(), error: message });
          }
        }
      }
      if (tracks > 0) this.refreshViews();
      if (!notify) return;
      if (tracks === 0) {
        new Notice(
          "Axonite Projects: шкал из Jira пока нет. Укажите в заметке шкалы «source: jira» и «board: <id доски>».",
        );
      } else if (failed.length > 0) {
        new Notice(`Axonite Projects: не удалось обновить периоды из Jira.\n${failed.join("\n")}`);
      } else {
        new Notice(
          written > 0
            ? `Axonite Projects: периоды из Jira обновлены (заметок — ${written}).`
            : "Axonite Projects: периоды из Jira уже актуальны.",
        );
      }
    });
    return this.jiraPeriodsQueue;
  }

  /**
   * The persons' time off from HiBob (see `hibobAbsences.ts`): the persons not yet
   * matched are looked up among HiBob's employees (by email, else by the same name) and
   * get `hibob_id`; then every matched person's requests over the window become their
   * absence notes — the project's absence kinds grown by HiBob's policies as needed. A
   * person whose requests could not be read keeps their notes as they are.
   */
  syncHibobAbsences(notify = false, onlyPerson?: string): Promise<void> {
    this.hibobQueue = this.hibobQueue.then(async () => {
      const provider = INTEGRATIONS.hibob.absences;
      const auth = this.integrationAuth("hibob");
      if (!provider || !auth) {
        if (notify) new Notice(`Axonite Projects: ${this.integrationMissing("hibob")}.`);
        return;
      }
      let projects;
      try {
        projects = this.repository.buildTree().projects;
      } catch (error) {
        if (!(error instanceof RootFolderMissingError)) console.error(error);
        return;
      }
      // One person's forced sync asks again what a round would skip: the lookup of a miss,
      // the requests of a refused one.
      const forced = onlyPerson !== undefined;
      const persons = projects
        .flatMap((project) => project.persons)
        .filter((person) => !forced || person.path === onlyPerson);
      if (persons.length === 0) {
        if (notify) new Notice("Axonite Projects: в проектах нет сотрудников.");
        return;
      }
      const targets = new Set(persons.map((person) => person.path));
      const today = todayDayIndex();
      const from = isoOfDayIndex(today - HIBOB_PAST_DAYS);
      const to = isoOfDayIndex(today + HIBOB_FUTURE_DAYS);
      // Every person waits for their data; each is let go as it comes (or is not to come).
      this.setHibobLoading(
        persons.map((person) => person.path),
        true,
      );
      const pathsOf = (id: string): string[] =>
        persons.filter((person) => person.hibobId === id).map((person) => person.path);
      try {
        const missKey = (person: Person): string => `${person.path}|${person.email ?? ""}`;
        const unknown = persons.filter((person) => {
          if (person.hibobId) return false;
          const missed = this.hibobMisses[missKey(person)];
          return (
            forced || missed === undefined || dayIndexOf(missed) + HIBOB_MISS_RETRY_DAYS <= today
          );
        });
        if (unknown.length > 0) {
          const found = await provider.findEmployees(
            auth,
            unknown.map((person) => ({
              key: person.path,
              name: person.title,
              email: person.email,
            })),
          );
          for (const person of unknown) {
            const match = found.get(person.path);
            if (!match) {
              this.hibobMisses[missKey(person)] = isoOfDayIndex(today);
              continue;
            }
            delete this.hibobMisses[missKey(person)];
            await this.repository.setPersonHibobId(person.path, match.id);
            person.hibobId = match.id;
          }
        }
        this.setHibobLoading(
          persons.filter((person) => !person.hibobId).map((person) => person.path),
          false,
        );
        const recent = (day: string | undefined): boolean =>
          day !== undefined && dayIndexOf(day) + HIBOB_MISS_RETRY_DAYS > today;
        const matched = [
          ...new Set(persons.flatMap((person) => (person.hibobId ? [person.hibobId] : []))),
        ];
        // Those whose time off the account may not see are not asked every time.
        const ids = matched.filter((id) => forced || !recent(this.hibobForbidden[id]));
        const { requests, forbidden, errors } = await provider.fetchTimeOff(
          auth,
          ids,
          from,
          to,
          // A refused one waits on: who is out is asked for next.
          (id, refused) => {
            if (!refused) this.setHibobLoading(pathsOf(id), false);
          },
        );
        for (const id of ids) {
          if (forbidden.has(id)) this.hibobForbidden[id] = isoOfDayIndex(today);
          else delete this.hibobForbidden[id];
        }
        // Their requests are refused: who is out over the coming week instead.
        const fallback = new Set(matched.filter((id) => this.hibobForbidden[id] !== undefined));
        // The projects' holidays come from the same who-is-out calls, once a day.
        const holidaysDue =
          !forced &&
          (notify ||
            this.hibobHolidaysAt === null ||
            Date.now() - Date.parse(this.hibobHolidaysAt) >= HIBOB_HOLIDAYS_HOURS * 3_600_000);
        const absenceDays = fallback.size > 0 ? outDays(today) : [];
        const calendarDays = holidaysDue && matched.length > 0 ? holidayDays(today) : [];
        const asked = [...new Set([...absenceDays, ...calendarDays])];
        const read = asked.length > 0 ? await provider.fetchOuts(auth, asked) : new Map();
        const pick = <T>(days: string[], of: (day: DayOuts) => T): Map<string, T> =>
          new Map(
            days.flatMap((day): [string, T][] => {
              const outsOfDay = read.get(day);
              return outsOfDay ? [[day, of(outsOfDay)]] : [];
            }),
          );
        const outs = pick(absenceDays, (day) => day.requests);
        const holidays = pick(calendarDays, (day) => day.holidays);
        this.setHibobLoading([...this.hibobLoading], false);
        void this.savePersisted();
        let written = 0;
        let holidaysAdded = 0;
        let holidaysRemoved = 0;
        for (const project of projects) {
          if (holidays.size > 0) {
            const plan = planProjectHolidays(
              project.calendar.holidays,
              this.hibobHolidays[project.path] ?? [],
              holidays,
              [...new Set(project.persons.flatMap((person) => person.hibobId ?? []))],
            );
            this.hibobHolidays[project.path] = plan.base;
            if (plan.added + plan.removed > 0) {
              await this.repository.setProjectCalendar(project.path, {
                holidays: plan.holidays,
                workingDays: project.calendar.workingDays,
              });
              holidaysAdded += plan.added;
              holidaysRemoved += plan.removed;
              written++;
            }
          }
          const kinds = new PolicyKinds(project.absenceKinds.map((kind) => ({ ...kind })));
          const plans: { person: Person; plan: PersonAbsencePlan }[] = [];
          for (const person of project.persons) {
            if (!targets.has(person.path)) continue;
            const id = person.hibobId;
            const list = id ? requests.get(id) : undefined;
            if (list) {
              plans.push({
                person,
                plan: planPersonAbsences(person.absences, list, kinds, from, to),
              });
            } else if (id && fallback.has(id)) {
              plans.push({ person, plan: planOutAbsences(person.absences, outs, id, kinds) });
            }
          }
          if (kinds.added) {
            const file = this.app.vault.getAbstractFileByPath(project.path);
            if (file instanceof TFile)
              await this.repository.setProjectAbsenceKinds(file, kinds.kinds);
            // The new notes are named by their kind's label.
            project.absenceKinds = kinds.kinds;
          }
          for (const { person, plan } of plans) {
            written += await this.repository.applyPersonAbsences(project, person, plan);
          }
        }
        if (holidays.size > 0) {
          const kept = new Set(projects.map((project) => project.path));
          for (const path of Object.keys(this.hibobHolidays)) {
            if (!kept.has(path)) delete this.hibobHolidays[path];
          }
          // A day unread is asked again next round.
          if (holidays.size === calendarDays.length)
            this.hibobHolidaysAt = new Date().toISOString();
          void this.savePersisted();
        }
        if (written > 0) this.refreshViews();
        if (errors.size > 0) {
          console.error("Axonite Projects: отсутствия из HiBob", errors);
        }
        const unmatched = persons.filter((person) => !person.hibobId).length;
        const notes = [
          ...(fallback.size > 0
            ? [
                `нет прав на заявки ${fallback.size} сотрудников — их отсутствия только за две недели назад и неделю вперёд` +
                  (outs.size === 0 ? ", и их не удалось прочитать" : ""),
              ]
            : []),
          ...(holidays.size < calendarDays.length
            ? [`праздники не прочитаны за ${calendarDays.length - holidays.size} дн.`]
            : []),
          ...(unmatched > 0 ? [`не найдено в HiBob сотрудников — ${unmatched}`] : []),
        ];
        const at = new Date();
        for (const person of persons) {
          const id = person.hibobId;
          const error = id ? errors.get(id) : undefined;
          const note = !id
            ? "не найден в HiBob — проверьте email"
            : fallback.has(id)
              ? "нет прав на заявки — отсутствия за две недели назад и неделю вперёд"
              : undefined;
          this.hibobPersonState.set(person.path, {
            at,
            ...(error ? { error } : {}),
            ...(note ? { note } : {}),
          });
        }
        if (!forced) {
          this.hibobState = {
            at,
            ...(errors.size > 0
              ? {
                  error: `не прочитаны отсутствия ${errors.size} сотрудников: ${[...errors.values()][0]}`,
                }
              : {}),
            ...(notes.length > 0 ? { note: notes.join("; ") } : {}),
          };
        }
        if (!notify) return;
        const parts = [
          written > 0 ? `заметок изменено — ${written}` : "всё уже актуально",
          ...(holidaysAdded + holidaysRemoved > 0
            ? [
                `праздников в календарях проектов: добавлено ${holidaysAdded}, убрано ${holidaysRemoved}`,
              ]
            : []),
          ...notes,
          ...(errors.size > 0
            ? [`не прочитаны отсутствия ${errors.size} сотрудников: ${[...errors.values()][0]}`]
            : []),
        ];
        new Notice(`Axonite Projects: отсутствия из HiBob — ${parts.join("; ")}.`);
      } catch (error) {
        console.error("Axonite Projects: отсутствия из HiBob", error);
        const failure = {
          at: new Date(),
          error: error instanceof Error ? error.message : String(error),
        };
        for (const path of targets) this.hibobPersonState.set(path, failure);
        if (!forced) this.hibobState = failure;
        if (notify) {
          const message = error instanceof Error ? error.message : String(error);
          new Notice(`Axonite Projects: не удалось обновить отсутствия из HiBob.\n${message}`);
        }
      } finally {
        this.setHibobLoading([...this.hibobLoading], false);
      }
    });
    return this.hibobQueue;
  }

  /**
   * Keeps {@link taskDescriptions}: every task note read at start-up, then each as it
   * changes. Registered before the screens' own listeners, so their redraw sees the new text.
   */
  private watchTaskDescriptions(): void {
    this.registerEvent(
      this.app.metadataCache.on("changed", (file, data) => {
        if (this.repository.isTaskPath(file)) {
          this.taskDescriptions.set(file.path, readDescription(data));
        }
      }),
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        this.taskDescriptions.delete(file.path);
      }),
    );
    // A moved folder's notes each get their own event.
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        const text = this.taskDescriptions.get(oldPath);
        if (text === undefined) return;
        this.taskDescriptions.delete(oldPath);
        this.taskDescriptions.set(file.path, text);
      }),
    );
    this.app.workspace.onLayoutReady(async () => {
      const files = this.app.vault
        .getMarkdownFiles()
        .filter((file) => this.repository.isTaskPath(file));
      await Promise.all(
        files.map(async (file) => {
          try {
            const content = await this.app.vault.cachedRead(file);
            // A change that came meanwhile has the later text.
            if (!this.taskDescriptions.has(file.path)) {
              this.taskDescriptions.set(file.path, readDescription(content));
            }
          } catch (error) {
            console.warn(`Axonite Projects: описание ${file.path} не прочитано`, error);
          }
        }),
      );
      this.refreshViews();
    });
  }

  // --- Tasks from Jira (Задача 19) -----------------------------------------------------

  /** Backs the tasks screens' shared {@link TaskFilterStore}: a change redraws every one. */
  private get taskFilterStore(): TaskFilterStore {
    return {
      get: () => this.taskFilter,
      set: (filter) => {
        this.taskFilter = cloneTaskFilter(filter);
        void this.savePersisted();
        for (const leaf of this.app.workspace.getLeavesOfType(STREAM_TASKS_VIEW_TYPE)) {
          if (leaf.view instanceof StreamTasksView) leaf.view.refresh();
        }
      },
    };
  }

  /** Backs the burndown's {@link ForecastBasisStore}: kept in the settings, a change redraws every tasks screen. */
  get forecastBasisStore(): ForecastBasisStore {
    return {
      get: () => ({
        stat: this.settings.burndownStat === "mean" ? "mean" : "median",
        window: (FORECAST_SPRINT_WINDOWS as readonly number[]).includes(
          this.settings.burndownWindow,
        )
          ? this.settings.burndownWindow
          : DEFAULT_FORECAST_BASIS.window,
      }),
      set: (basis) => {
        this.settings.burndownStat = basis.stat;
        this.settings.burndownWindow = basis.window;
        void this.saveSettings();
        for (const leaf of this.app.workspace.getLeavesOfType(STREAM_TASKS_VIEW_TYPE)) {
          if (leaf.view instanceof StreamTasksView) leaf.view.refresh();
        }
      },
    };
  }

  /** Backs the tasks screens' {@link TaskTrackerPort}. */
  private get taskTrackerPort(): TaskTrackerPort {
    return {
      state: (stream) => ({
        ...(this.trackerTasksState.get(stream) ?? {}),
        running: this.trackerTasksRunning.has(stream),
      }),
      epicUrl: (key) => this.jiraEpicUrl(key),
      sync: (stream) => void this.syncStreamTasks(false, stream),
      openMenu: (stream, event) => this.openStreamTrackerMenu(stream, event),
      openChanges: (project, title, shown) => {
        const { rows, tasks } = projectTrackerChanges(this.repository, project, shown);
        new JiraPushModal(this, project, title, rows, tasks).open();
      },
      discard: (row) => this.discardTrackerChanges(row, null),
    };
  }

  /**
   * Takes back `changes` (`null` — every one) of a task in a screen's pool of changes
   * for Jira (`jiraChanges.ts`) — a new task's creation by marking it `local_only` —, in its note or in {@link outsidePlans}, and in `row`
   * itself, so a list going on with it needs no new reading.
   */
  async discardTrackerChanges(
    row: TrackerChangeRow,
    changes: readonly TrackerChange[] | null,
  ): Promise<void> {
    const { task, siblings } = row;
    if (isCreation(row.changes)) {
      // Nothing of it is in the tracker: the task itself stays, only kept local.
      if (changes?.length === 0) return;
      await this.repository.setTaskLocalOnly(task.path, true);
      task.localOnly = true;
      row.changes = [];
      return;
    }
    if (isOutsidePath(task.path)) {
      await this.clearOutsidePlan(
        task.path,
        changes?.map((change) => change.field as OutsidePlanField),
      );
    } else {
      const before = task.path;
      const after = await this.repository.discardTrackerChanges(task, siblings, changes);
      if (after !== before) {
        task.path = after;
        const moved = (path: string): string => (path === before ? after : path);
        for (const other of siblings) {
          other.dependsOnPaths = other.dependsOnPaths.map(moved);
          for (const link of other.trackerLinkChanges ?? []) link.path = moved(link.path);
        }
      }
    }
    forgetTrackerChanges(task, changes);
    row.changes = row.changes.filter((change) => changes !== null && !changes.includes(change));
  }

  /**
   * Creates the local tasks of `rows` (those to be created, see `trackerCreation`) in their
   * streams' epics, one after another in the order given, so the keys follow it. Each note
   * becomes the issue's at once (`linkTaskToTracker`), so nothing later can make it twice;
   * its other fields are left as drafts to send. Runs in the pulls' queue — a pull
   * between the two would make a second note — and ends once the notes are indexed.
   * `onResult` is told each task's issue, or why it was not created.
   */
  createTrackerTasks(
    rows: readonly TrackerChangeRow[],
    onResult: (path: string, result: TrackerCreatedIssue | Error) => void,
  ): Promise<void> {
    const run = this.trackerTasksQueue.then(async () => {
      const auth = this.integrationAuth("jira");
      const provider = INTEGRATIONS.jira.tasks;
      const created = new Map<string, string>();
      for (const { task, stream } of rows) {
        try {
          if (!auth || !provider) throw new Error(this.integrationMissing("jira"));
          const epic = stream ? jiraEpicOf(stream) : null;
          if (epic === null) throw new Error("у стрима нет эпика Jira");
          const file = this.app.vault.getAbstractFileByPath(task.path);
          if (!(file instanceof TFile)) throw new Error("заметка задачи не найдена");
          const known: unknown =
            this.app.metadataCache.getFileCache(file)?.frontmatter?.tracker_key;
          if (known) throw new Error(`задача уже создана: ${String(known)}`);
          const description = await this.repository.readTaskDescription(task.path);
          const title = task.title.trim();
          const issue = await provider.createIssue(auth, { container: epic, title, description });
          this.trackerBases[baseKey(TRACKER_JIRA, issue.id)] = {
            title,
            description,
            estimate: null,
            dependsOn: [],
          };
          try {
            await this.repository.linkTaskToTracker(task.path, TRACKER_JIRA, issue);
          } catch (error) {
            console.error(`Axonite Projects: заметка ${task.path} не привязана`, error);
            throw new Error(`создана ${issue.key}, но записать её в заметку не удалось`);
          }
          created.set(task.path, issue.id);
          onResult(task.path, issue);
        } catch (error) {
          onResult(task.path, error instanceof Error ? error : new Error(String(error)));
        }
      }
      if (created.size === 0) return;
      await this.savePersisted();
      await this.taskIdsIndexed(created);
    });
    this.trackerTasksQueue = run.catch(() => undefined);
    return run;
  }

  /** Waits (at most `TASK_INDEX_TIMEOUT`) until the cache knows the notes `ids` by their `tracker_id`. */
  private async taskIdsIndexed(ids: ReadonlyMap<string, string>): Promise<void> {
    await this.untilIndexed(() =>
      [...ids].some(([path, id]) => {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) return false;
        const known: unknown = this.app.metadataCache.getFileCache(file)?.frontmatter?.tracker_id;
        return String(known) !== id;
      }),
    );
  }

  /** Waits (at most `TASK_INDEX_TIMEOUT`) while the cache is `behind` the notes just written. */
  private async untilIndexed(behind: () => boolean): Promise<void> {
    const deadline = Date.now() + TASK_INDEX_TIMEOUT;
    while (behind() && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    }
  }

  /** The epic's page in Jira, or `null` while Jira's address is not set. */
  jiraEpicUrl(key: string): string | null {
    const auth = this.integrationAuth("jira");
    const provider = INTEGRATIONS.jira.tasks;
    if (auth && provider) return provider.containerUrl(auth, key);
    const site = this.settings.integrations.jira.site?.trim().replace(/\/+$/, "");
    if (!site) return null;
    return `${/^https?:\/\//i.test(site) ? site : `https://${site}`}/browse/${encodeURIComponent(key)}`;
  }

  /**
   * The stream's Jira menu (the stream panel's and the tasks screen's epic button): an
   * unlinked stream goes straight to the epic picker; a linked one offers to open the
   * epic, pull its tasks, pick another one or unlink.
   */
  openStreamTrackerMenu(streamPath: string, event: MouseEvent): void {
    const file = this.app.vault.getAbstractFileByPath(streamPath);
    if (!(file instanceof TFile)) return;
    const key = this.app.metadataCache.getFileCache(file)?.frontmatter?.tracker_parent;
    const epic = typeof key === "string" && key.trim().length > 0 ? key.trim() : null;
    if (epic === null) {
      this.pickStreamEpic(streamPath);
      return;
    }
    const menu = new Menu();
    const url = this.jiraEpicUrl(epic);
    if (url) {
      menu.addItem((item) =>
        item
          .setTitle(`Открыть ${epic} в Jira`)
          .setIcon("external-link")
          .onClick(() => window.open(url)),
      );
    }
    menu.addItem((item) =>
      item
        .setTitle("Обновить задачи из Jira")
        .setIcon("refresh-cw")
        .onClick(() => void this.syncStreamTasks(false, streamPath)),
    );
    menu.addItem((item) =>
      item
        .setTitle("Сменить эпик…")
        .setIcon("replace")
        .onClick(() => this.pickStreamEpic(streamPath)),
    );
    menu.addItem((item) =>
      item
        .setTitle("Отвязать эпик")
        .setIcon("unlink")
        .onClick(async () => {
          await this.repository.setStreamTrackerParent(streamPath, TRACKER_JIRA, null);
          this.trackerTasksState.delete(streamPath);
        }),
    );
    menu.showAtMouseEvent(event);
  }

  /** The sprint plan's drafts of the issue no stream holds at the card's `path`, if any. */
  outsidePlan(path: string): OutsidePlan | undefined {
    return this.outsidePlans[path];
  }

  /**
   * Writes a draft of the issue no stream holds at the card's `path` — `null` drops it
   * (the tracker's value holds again) — and redraws the views.
   */
  async setOutsidePlan<F extends OutsidePlanField>(
    path: string,
    field: F,
    value: OutsidePlan[F] | null,
  ): Promise<void> {
    const plan: OutsidePlan = { ...this.outsidePlans[path] };
    if (value === null || value === undefined) delete plan[field];
    else plan[field] = value;
    if (Object.keys(plan).length > 0) this.outsidePlans[path] = plan;
    else delete this.outsidePlans[path];
    await this.savePersisted();
    this.refreshViews();
  }

  /** Drops the drafts `fields` (every one when absent) of the issue at the card's `path`. */
  async clearOutsidePlan(path: string, fields?: readonly OutsidePlanField[]): Promise<void> {
    const plan = this.outsidePlans[path];
    if (!plan) return;
    if (fields) {
      const left: OutsidePlan = { ...plan };
      for (const field of fields) delete left[field];
      if (Object.keys(left).length > 0) this.outsidePlans[path] = left;
      else delete this.outsidePlans[path];
    } else delete this.outsidePlans[path];
    await this.savePersisted();
    this.refreshViews();
  }

  /** «Привязать эпик Jira»: the epic picker; the pick links the stream and pulls its tasks. */
  pickStreamEpic(streamPath: string): void {
    const auth = this.integrationAuth("jira");
    const provider = INTEGRATIONS.jira.tasks;
    if (!auth || !provider) {
      new Notice("Axonite Projects: настройте интеграцию Jira — ключ, адрес и email.");
      new IntegrationModal(this.app, this, "jira").open();
      return;
    }
    new EpicPickerModal(this.app, provider, auth, (epic) => {
      void this.linkStreamEpic(streamPath, epic.key);
    }).open();
  }

  /**
   * Links the stream at `streamPath` to the Jira epic `epicKey` (`tracker_parent`); its
   * tasks are pulled once the note's new frontmatter is indexed.
   */
  async linkStreamEpic(streamPath: string, epicKey: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(streamPath);
    const fm = file instanceof TFile ? this.app.metadataCache.getFileCache(file) : null;
    this.trackerTasksState.delete(streamPath);
    if (fm?.frontmatter?.tracker_parent === epicKey) {
      await this.syncStreamTasks(false, streamPath);
      return;
    }
    // The pull waits for the note's new frontmatter to be indexed (see onload).
    this.trackerTasksRunning.add(streamPath);
    this.pendingTrackerPulls.add(streamPath);
    this.refreshViews();
    try {
      await this.repository.setStreamTrackerParent(streamPath, TRACKER_JIRA, epicKey);
    } catch (error) {
      this.trackerTasksRunning.delete(streamPath);
      this.pendingTrackerPulls.delete(streamPath);
      this.refreshViews();
      new Notice(`Axonite Projects: не удалось привязать эпик. ${String(error)}`);
    }
  }

  /**
   * Pulls the tasks of every stream linked to a Jira epic (`tracker_parent`), or of
   * the one at `onlyStream`: new issues become task notes, the known ones (by
   * `tracker_id`) get the tracker's fields — see `planTaskPull` for which. The
   * assignees are found among the project's persons by `jira_account` (after a lazy
   * search by email, a name match, or a person made from Jira — `resolveJiraAssignees`).
   * Every run reads the whole epic — cheap, since unchanged pull requests are not read
   * again — so pull requests added in Jira, which leave an issue's `updated` as it was,
   * are not missed. A stream's failure is kept in {@link trackerTasksState}. A task whose
   * issue left the epic leaves the stream too — see {@link releaseMovedTasks}.
   * `onlyProject` (a project's folder) narrows the run to that project's streams.
   */
  syncStreamTasks(notify = false, onlyStream?: string, onlyProject?: string): Promise<void> {
    if (onlyStream !== undefined) {
      this.trackerTasksRunning.add(onlyStream);
      this.refreshViews();
    }
    this.trackerTasksQueue = this.trackerTasksQueue.then(async () => {
      let projects: Project[];
      try {
        projects = this.repository.buildTree().projects;
      } catch (error) {
        if (!(error instanceof RootFolderMissingError)) console.error(error);
        if (onlyStream !== undefined) this.trackerTasksRunning.delete(onlyStream);
        return;
      }
      const failed: string[] = [];
      let streams = 0;
      let written = 0;
      const fail = (stream: Stream, error: unknown): void => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`Axonite Projects: задачи стрима ${stream.title} из Jira`, error);
        failed.push(`${stream.title}: ${message}`);
        this.trackerTasksState.set(stream.path, { at: new Date(), error: message });
      };
      for (const project of projects) {
        if (onlyProject !== undefined && project.folder !== onlyProject) continue;
        const linked = project.streams.filter(
          (stream) =>
            stream.trackerParent !== undefined &&
            (stream.tracker ?? TRACKER_JIRA) === TRACKER_JIRA &&
            (onlyStream === undefined || stream.path === onlyStream) &&
            this.repository.canHaveTasks(stream.path),
        );
        if (linked.length === 0) continue;
        streams += linked.length;
        for (const stream of linked) this.trackerTasksRunning.add(stream.path);
        this.refreshViews();
        try {
          const auth = this.integrationAuth("jira");
          const provider = INTEGRATIONS.jira.tasks;
          if (!auth || !provider) {
            linked.forEach((stream) => fail(stream, new Error(this.integrationMissing("jira"))));
            continue;
          }
          // A few epics at once: each one's requests are mostly waiting for Jira.
          const fetched = await mapLimit(linked, STREAM_PULL_CONCURRENCY, async (stream) => {
            try {
              const issues = await provider.fetchTasks(
                auth,
                stream.trackerParent ?? "",
                undefined,
                this.knownPullRequests(project, stream),
              );
              return { stream, issues };
            } catch (error) {
              fail(stream, error);
              return null;
            }
          });
          const pulled = fetched.filter((item) => item !== null);
          if (pulled.length === 0) continue;
          let assignees: Map<string, string>;
          try {
            assignees = await this.resolveJiraAssignees(
              project,
              auth,
              provider,
              pulled.flatMap((item) => item.issues),
            );
          } catch (error) {
            pulled.forEach((item) => fail(item.stream, error));
            continue;
          }
          for (const { stream, issues } of pulled) {
            try {
              await this.claimMovedTasks(project, stream, issues);
              // What left could not be read — the epic's own issues are pulled all the same.
              let unreleased: unknown = null;
              try {
                await this.releaseMovedTasks(project, stream, issues, auth, provider);
              } catch (error) {
                unreleased = error ?? new Error("не удалось проверить ушедшие из эпика задачи");
              }
              written += await this.applyStreamPull(project, stream, issues, assignees);
              if (unreleased !== null) fail(stream, unreleased);
              else this.trackerTasksState.set(stream.path, { at: new Date() });
            } catch (error) {
              fail(stream, error);
            }
          }
        } finally {
          for (const stream of linked) this.trackerTasksRunning.delete(stream.path);
        }
      }
      if (onlyStream !== undefined) this.trackerTasksRunning.delete(onlyStream);
      const reviewErrors = await this.syncPullRequestReviews(
        projects.filter((project) => onlyProject === undefined || project.folder === onlyProject),
        onlyStream,
      );
      for (const [streamPath, message] of reviewErrors) {
        // Shown by the tasks screen's sync button, like the tracker's own failure.
        const previous = this.trackerTasksState.get(streamPath);
        this.trackerTasksState.set(streamPath, {
          at: new Date(),
          error: previous?.error ? `${previous.error}\n${message}` : message,
        });
        failed.push(message);
      }
      if (streams > 0) await this.savePersisted();
      this.refreshViews();
      if (!notify) return;
      if (streams === 0) {
        new Notice(
          "Axonite Projects: стримов с эпиком Jira пока нет. Привяжите эпик в панели стрима.",
        );
      } else if (failed.length > 0) {
        new Notice(`Axonite Projects: не удалось обновить задачи из Jira.\n${failed.join("\n")}`);
      } else {
        new Notice(
          written > 0
            ? `Axonite Projects: задачи из Jira обновлены (заметок — ${written}).`
            : "Axonite Projects: задачи из Jira уже актуальны.",
        );
      }
    });
    return this.trackerTasksQueue;
  }

  /**
   * The reviews of the open pull requests of every task (of `onlyStream`'s alone, when
   * given), read from the code hosts' integrations offering `reviews` that are set up,
   * and written into the task notes' `pull_requests`; a closed PR's review is dropped
   * without asking. Runs at the end of each tasks' pull. The first error of each stream
   * whose pull requests could not be read, by the stream's path.
   */
  private async syncPullRequestReviews(
    projects: readonly Project[],
    onlyStream?: string,
  ): Promise<Map<string, string>> {
    const hosts = INTEGRATION_IDS.flatMap((id) => {
      const provider = INTEGRATIONS[id].reviews;
      const auth = provider ? this.integrationAuth(id) : null;
      return provider && auth ? [{ provider, auth }] : [];
    });
    const streamErrors = new Map<string, string>();
    if (hosts.length === 0) return streamErrors;
    // Task path → its pull requests, open ones to ask about.
    const tasks: { path: string; stream: string; prs: PullRequest[] }[] = [];
    for (const project of projects) {
      const personPaths = new Set(project.persons.map((person) => person.path));
      for (const stream of project.streams) {
        if (onlyStream !== undefined && stream.path !== onlyStream) continue;
        if (!this.repository.canHaveTasks(stream.path)) continue;
        for (const task of this.repository.listStreamTasks(stream.path, personPaths)) {
          if (task.pullRequests.length > 0) {
            tasks.push({ path: task.path, stream: stream.path, prs: task.pullRequests });
          }
        }
      }
    }
    const closed = (pr: PullRequest): boolean => pr.status === "merged" || pr.status === "declined";
    const reviews = new Map<string, PullRequestReview | null>();
    // Link → why it could not be read (the host's failure as a whole, or this PR's).
    const errors = new Map<string, string>();
    for (const { provider, auth } of hosts) {
      const urls = [
        ...new Set(
          tasks.flatMap(({ prs }) =>
            prs.filter((pr) => !closed(pr) && provider.owns(pr.url)).map((pr) => pr.url),
          ),
        ),
      ];
      if (urls.length === 0) continue;
      try {
        const fetched = await provider.fetchReviews(auth, urls);
        for (const [url, review] of fetched.reviews) reviews.set(url, review);
        for (const [url, message] of fetched.errors) errors.set(url, message);
      } catch (caught) {
        console.error("Axonite Projects: ревью PR", caught);
        const message = caught instanceof Error ? caught.message : String(caught);
        for (const url of urls) errors.set(url, message);
      }
    }
    for (const { stream, prs } of tasks) {
      const failed = prs.find((pr) => errors.has(pr.url));
      if (failed && !streamErrors.has(stream)) {
        const message = `Ревью ${pullRequestLabel(failed.url)}: ${errors.get(failed.url)}`;
        console.warn(`Axonite Projects: ${message}`);
        streamErrors.set(stream, message);
      }
    }
    let written = 0;
    for (const { path, prs } of tasks) {
      const update = new Map<string, PullRequestReview | null>();
      for (const pr of prs) {
        if (closed(pr) && pr.review) update.set(pr.url, null);
        else if (reviews.has(pr.url)) update.set(pr.url, reviews.get(pr.url) ?? null);
      }
      if (update.size === 0) continue;
      try {
        if (await this.repository.setPullRequestReviews(path, update)) written++;
      } catch (caught) {
        console.error(`Axonite Projects: ревью PR задачи ${path}`, caught);
      }
    }
    if (written > 0) this.refreshViews();
    return streamErrors;
  }

  /**
   * Tracker id → the stamp of the pull requests the stream's task notes hold, for the
   * tasks that still exist — so a pull asks Jira only for the ones that changed.
   */
  private knownPullRequests(project: Project, stream: Stream): Map<string, string> {
    const known = new Map<string, string>();
    const personPaths = new Set(project.persons.map((person) => person.path));
    for (const task of this.repository.listStreamTasks(stream.path, personPaths)) {
      if (!isTrackerTask(task)) continue;
      const stamp = this.trackerPrStamps[baseKey(TRACKER_JIRA, task.trackerId as string)];
      if (stamp !== undefined) known.set(task.trackerId as string, stamp);
    }
    return known;
  }

  /**
   * The persons of `project` the assignees of `issues` are, by Jira `accountId` → person
   * note path. First, persons with an `email` and no `jira_account` are looked up in
   * Jira (one match writes their `jira_account`; a miss is not asked again this
   * session). An assignee still unknown takes the person of the same name without a
   * `jira_account`, else becomes a new person of the project (in no team).
   */
  private async resolveJiraAssignees(
    project: Project,
    auth: IntegrationAuth,
    provider: TasksProvider,
    issues: readonly TrackerIssue[],
  ): Promise<Map<string, string>> {
    const persons: Person[] = project.persons.map((person) => ({ ...person }));
    const byAccount = new Map<string, string>();
    for (const person of persons) {
      if (person.jiraAccount && !byAccount.has(person.jiraAccount)) {
        byAccount.set(person.jiraAccount, person.path);
      }
    }
    const link = async (person: Person, account: string): Promise<void> => {
      await this.repository.setPersonJiraAccount(person.path, account);
      person.jiraAccount = account;
      byAccount.set(account, person.path);
    };
    for (const person of persons) {
      if (person.jiraAccount || !person.email || this.jiraEmailMisses.has(person.email)) continue;
      let users;
      try {
        users = await provider.findUsers(auth, person.email);
      } catch (error) {
        // No right to browse users, say: the pull goes on without the lookup.
        console.warn(`Axonite Projects: поиск ${person.email} в Jira не удался`, error);
        this.jiraEmailMisses.add(person.email);
        continue;
      }
      if (users.length === 1 && !byAccount.has(users[0].accountId)) {
        await link(person, users[0].accountId);
      } else {
        this.jiraEmailMisses.add(person.email);
      }
    }
    const seen = new Set<string>();
    for (const issue of issues) {
      const user = issue.assignee;
      if (!user || byAccount.has(user.accountId) || seen.has(user.accountId)) continue;
      seen.add(user.accountId);
      const twin = persons.find(
        (person) => !person.jiraAccount && sameName(person.title, user.displayName),
      );
      if (twin) {
        await link(twin, user.accountId);
        continue;
      }
      try {
        const { person } = await this.repository.createPerson(project, {
          ...splitDisplayName(user.displayName),
          email: user.email,
          jiraAccount: user.accountId,
          teamPaths: [],
        });
        persons.push(person);
        byAccount.set(user.accountId, person.path);
      } catch (error) {
        console.warn(`Axonite Projects: исполнитель Jira «${user.displayName}» не создан`, error);
      }
    }
    return byAccount;
  }

  /**
   * Moves into `stream` the notes of the pulled `issues` that another stream of the
   * project still holds — the issue was moved to this epic — so no second note is made.
   * A stream linked to the same epic keeps its own.
   */
  private async claimMovedTasks(
    project: Project,
    stream: Stream,
    issues: readonly TrackerIssue[],
  ): Promise<void> {
    const personPaths = new Set(project.persons.map((person) => person.path));
    const own = new Set(
      this.repository.listStreamTasks(stream.path, personPaths).map((task) => task.trackerId),
    );
    const wanted = new Set(issues.map((issue) => issue.id).filter((id) => !own.has(id)));
    if (wanted.size === 0) return;
    const moved = new Map<string, string>();
    for (const other of project.streams) {
      if (other.path === stream.path || !this.repository.canHaveTasks(other.path)) continue;
      if (sameEpic(other.trackerParent, stream.trackerParent)) continue;
      for (const task of this.repository.listStreamTasks(other.path, personPaths)) {
        const id = task.trackerId;
        if (!isTrackerTask(task) || id === undefined || !wanted.delete(id)) continue;
        moved.set(await this.moveTrackerTask(task.path, other, stream), id);
      }
    }
    if (moved.size > 0) await this.taskIdsIndexed(moved);
  }

  /**
   * Takes out of `stream` the tasks whose issues are no longer among its epic's
   * `issues`: Jira is asked where each is now, and one in another epic (or in none) goes
   * to the project's stream linked to that epic, else to the trash, its unsent drafts
   * kept for the sprint plan's «Вне стримов». An issue Jira does not show (deleted, or no
   * access) keeps its note, as does one pulled from another epic — the stream's epic was
   * changed, the issue did not move.
   */
  private async releaseMovedTasks(
    project: Project,
    stream: Stream,
    issues: readonly TrackerIssue[],
    auth: IntegrationAuth,
    provider: TasksProvider,
  ): Promise<void> {
    const epic = stream.trackerParent;
    if (epic === undefined) return;
    const inEpic = new Set(issues.map((issue) => issue.id));
    const personPaths = new Set(project.persons.map((person) => person.path));
    const tasks = this.repository.listStreamTasks(stream.path, personPaths);
    const missing = tasks.filter((task) => {
      if (!isTrackerTask(task) || inEpic.has(task.trackerId as string)) return false;
      const from = this.trackerBases[baseKey(TRACKER_JIRA, task.trackerId as string)]?.epic;
      return (
        from === undefined ||
        sameEpic(from, epic) ||
        // Pulled by the stream of its new epic already: this note is the second one.
        project.streams.some(
          (other) => other.path !== stream.path && sameEpic(other.trackerParent, from),
        )
      );
    });
    if (missing.length === 0) return;
    const containers = await provider.fetchContainers(
      auth,
      missing.map((task) => task.trackerId as string),
    );
    const moved = new Map<string, string>();
    const gone: { task: StreamTask; held: boolean }[] = [];
    for (const task of missing) {
      const id = task.trackerId as string;
      const now = containers.get(id);
      if (now === undefined) continue;
      // Still in the epic: the search has not caught up with a fresh issue.
      if (now !== null && (sameEpic(now.key, epic) || now.id === epic.trim())) continue;
      const target =
        now === null
          ? undefined
          : project.streams.find(
              (other) =>
                other.path !== stream.path &&
                (other.tracker ?? TRACKER_JIRA) === TRACKER_JIRA &&
                (sameEpic(other.trackerParent, now.key) || other.trackerParent === now.id) &&
                this.repository.canHaveTasks(other.path),
            );
      // The stream of the new epic may have pulled the issue into a note of its own already.
      const held =
        target !== undefined &&
        this.repository
          .listStreamTasks(target.path, personPaths)
          .some((other) => other.trackerId === id);
      if (target && !held) moved.set(await this.moveTrackerTask(task.path, stream, target), id);
      else gone.push({ task, held });
    }
    if (moved.size > 0) await this.taskIdsIndexed(moved);
    if (gone.length > 0) {
      const movedIds = new Set(moved.values());
      const left = await this.repository.deleteTasks(
        gone.map((item) => item.task),
        tasks.filter((task) => !movedIds.has(task.trackerId ?? "")),
      );
      for (const { task, held } of gone) {
        // The other note goes by the same base.
        if (held) continue;
        const id = task.trackerId as string;
        const drafts: OutsidePlan = {};
        const sprint = task.planSprint === PLAN_NONE ? PLAN_NONE : task.planSprintPath;
        if (sprint) drafts.sprint = sprint;
        if (task.planEstimate !== undefined) drafts.estimate = task.planEstimate ?? PLAN_NONE;
        const assignee = task.planAssignee === PLAN_NONE ? PLAN_NONE : task.planAssigneePath;
        if (assignee) drafts.assignee = assignee;
        if (task.planStatus !== undefined) drafts.status = task.planStatus;
        if (Object.keys(drafts).length > 0) this.outsidePlans[outsidePath(id)] = drafts;
        delete this.trackerBases[baseKey(TRACKER_JIRA, id)];
        delete this.trackerPrStamps[baseKey(TRACKER_JIRA, id)];
      }
      // The pull reads the links next: wait for the rewritten ones.
      await this.untilIndexed(() =>
        this.repository
          .listStreamTasks(stream.path, personPaths)
          .some((task) => left.has(task.path) && task.dependsOn.length !== left.get(task.path)),
      );
    }
    if (moved.size + gone.length === 0) return;
    const parts = [
      ...(moved.size > 0 ? [`перенесено в стримы их новых эпиков — ${moved.size}`] : []),
      ...(gone.length > 0 ? [`убрано в корзину — ${gone.length}`] : []),
    ];
    new Notice(
      `Axonite Projects: задачи ушли из эпика ${epic} («${stream.title}»): ${parts.join(", ")}.`,
    );
  }

  /** Moves a tracked task's note from one stream to another, its place on the board with it. */
  private async moveTrackerTask(path: string, from: Stream, to: Stream): Promise<string> {
    const position = this.taskSlots[from.path]?.[path];
    const after = await this.repository.moveTaskToStream(path, to.path);
    if (position !== undefined) {
      delete this.taskSlots[from.path]?.[path];
      delete this.taskSlots[from.path]?.[after];
      (this.taskSlots[to.path] ??= {})[after] = position;
    }
    return after;
  }

  /**
   * Writes the pulled `issues` into the task notes of `stream`: makes the notes of the
   * new ones, rewrites the tracker's fields of the known ones and the shared fields
   * `planTaskPull` takes, then their links. Returns how many notes were written.
   */
  private async applyStreamPull(
    project: Project,
    stream: Stream,
    issues: readonly TrackerIssue[],
    assignees: ReadonlyMap<string, string>,
  ): Promise<number> {
    const personPaths = new Set([
      ...project.persons.map((person) => person.path),
      ...assignees.values(),
    ]);
    const tasks = this.repository.listStreamTasks(stream.path, personPaths);
    const linked = tasks.filter(isTrackerTask);
    const byId = new Map(linked.map((task) => [task.trackerId as string, task]));
    const idOfPath = new Map(linked.map((task) => [task.path, task.trackerId as string]));
    const pathOfId = new Map(linked.map((task) => [task.trackerId as string, task.path]));
    const noted = new Set(byId.keys());
    const inEpic = new Set([...noted, ...issues.map((issue) => issue.id)]);
    const maps = this.settings.integrations.jira.statusMaps ?? {};

    const plans = [];
    for (const issue of issues) {
      const existing = byId.get(issue.id) ?? null;
      const local: LocalTaskState | null = existing
        ? {
            task: existing,
            description: await this.repository.readTaskDescription(existing.path),
            dependsOn: existing.dependsOnPaths.flatMap((path) => idOfPath.get(path) ?? []),
          }
        : null;
      const base = this.trackerBases[baseKey(TRACKER_JIRA, issue.id)];
      plans.push(planTaskPull(issue, local, base, maps[issue.projectKey], inEpic, noted));
    }

    let written = 0;
    const pathOf = new Map<TrackerIssue, string>();
    // New notes first, so the links below find every task of the epic.
    for (const plan of plans) {
      if (plan.existing) {
        pathOf.set(plan.issue, plan.existing.path);
        continue;
      }
      const file = await this.repository.createTrackerTask(
        stream.path,
        plan.issue.title,
        plan.issue.key,
      );
      pathOf.set(plan.issue, file.path);
      pathOfId.set(plan.issue.id, file.path);
    }
    // A new title renames the note, as the card's rename does; paths are followed.
    for (const plan of plans) {
      const task = plan.existing;
      if (!task || plan.title === undefined) continue;
      const before = task.path;
      const after = await this.repository.renameTask(task, plan.title, tasks);
      if (after === before) continue;
      for (const other of tasks) {
        if (other.path === before) other.path = after;
        other.dependsOnPaths = other.dependsOnPaths.map((path) => (path === before ? after : path));
      }
      pathOf.set(plan.issue, after);
      pathOfId.set(plan.issue.id, after);
      idOfPath.delete(before);
      idOfPath.set(after, plan.issue.id);
    }

    for (const plan of plans) {
      const { issue, existing } = plan;
      const path = pathOf.get(issue) as string;
      const set: Record<string, unknown> = {};
      const remove: string[] = [];
      if (existing?.tracker !== TRACKER_JIRA) set.tracker = TRACKER_JIRA;
      if (existing?.trackerId !== issue.id) set.tracker_id = issue.id;
      if (existing?.trackerKey !== issue.key) set.tracker_key = issue.key;
      if (existing?.trackerUrl !== issue.url) set.tracker_url = issue.url;
      if (!existing || existing.status !== plan.status) set.status = plan.status;
      if (existing?.trackerStatus !== issue.status.name) set.tracker_status = issue.status.name;
      // The work window is the tracker's, as the status: none there is none here.
      for (const [field, at, now] of [
        ["tracker_created", issue.created, existing?.trackerCreated],
        ["started", issue.started, existing?.started],
        ["finished", issue.finished, existing?.finished],
      ] as const) {
        const value = at === undefined ? undefined : formatDateTime(new Date(at));
        if (value !== undefined && value !== now) set[field] = value;
        else if (value === undefined && now !== undefined) remove.push(field);
      }
      // The pull requests are the tracker's, as the status — kept when they could not be read.
      const prs = issue.pullRequests;
      const prsWritten =
        prs === undefined
          ? undefined
          : serializePullRequests(keepReviews(prs, existing?.pullRequests ?? []));
      if (
        prsWritten !== undefined &&
        JSON.stringify(prsWritten) !==
          JSON.stringify(serializePullRequests(existing?.pullRequests ?? []))
      ) {
        if (prsWritten.length > 0) set.pull_requests = prsWritten;
        else remove.push("pull_requests");
      }
      // The sprint is the tracker's, as the status — kept when the site has no sprints field.
      if (issue.sprint !== undefined) {
        const sprint = issue.sprint;
        const now = existing?.trackerSprint;
        for (const [field, value, was] of [
          ["tracker_sprint", sprint?.name, now?.name],
          ["tracker_sprint_id", sprint?.id, now?.id],
          ["tracker_sprint_start", sprint?.start, now?.start],
          ["tracker_sprint_end", sprint?.end, now?.end],
          ["tracker_sprint_board", sprint?.board, now?.board],
        ] as const) {
          if (value !== undefined && value !== was) set[field] = value;
          else if (value === undefined && was !== undefined) remove.push(field);
        }
      }
      if (!plan.mapped && !existing?.trackerUnmapped) set.tracker_unmapped = true;
      if (plan.mapped && existing?.trackerUnmapped) remove.push("tracker_unmapped");
      if (!existing && plan.title !== undefined) set.title = plan.title;
      if (plan.estimate !== undefined) {
        if (plan.estimate === null) {
          if (existing?.estimate !== undefined) remove.push("estimate");
        } else {
          set.estimate = plan.estimate;
        }
      }
      // An estimate edited in the note itself becomes a draft for Jira, like the screens'.
      if (plan.planEstimate !== undefined) set.plan_estimate = plan.planEstimate ?? PLAN_NONE;
      // The assignee is the tracker's: none there is none here; one no person stands
      // for (not made) leaves the note's as it was.
      const account = issue.assignee?.accountId;
      const assignee = account === undefined ? null : (assignees.get(account) ?? undefined);
      // The sprint plan's drafts the tracker has caught up with are spent.
      if (existing) {
        const estimate =
          set.estimate !== undefined
            ? (set.estimate as number)
            : remove.includes("estimate")
              ? null
              : (existing.estimate ?? null);
        remove.push(
          ...settledPlanFields(
            existing,
            {
              status: plan.status,
              estimate,
              assigneePath: assignee,
              sprint: issue.sprint === undefined ? undefined : (issue.sprint ?? null),
            },
            project.teams.flatMap((team) => team.sprints),
          ),
        );
      }
      let touched = false;
      if (Object.keys(set).length > 0 || remove.length > 0) {
        await this.repository.patchTask(path, set, remove);
        touched = true;
      }
      if (assignee !== undefined && assignee !== (existing?.assigneePath ?? null)) {
        if (assignee !== null || existing?.assignee !== undefined) {
          await this.repository.setTaskAssignee(path, assignee);
          touched = true;
        }
      }
      if (plan.description !== undefined && (existing || plan.description.length > 0)) {
        await this.repository.setTaskDescription(path, plan.description);
        touched = true;
      }
      if (plan.dependsOn !== undefined) {
        const tracked = plan.dependsOn.flatMap((id) => pathOfId.get(id) ?? []);
        const own = (existing?.dependsOnPaths ?? []).filter((dep) => !idOfPath.has(dep));
        if (existing || tracked.length > 0) {
          await this.repository.setTaskDependencies(
            {
              path,
              danglingDependsOn: existing?.danglingDependsOn ?? [],
              localDependsOnPaths: existing?.localDependsOnPaths ?? [],
            },
            [...tracked, ...own],
          );
          touched = true;
        }
      }
      // Drafts the sprint plan made while no stream held the issue move into its new note.
      const drafts = existing ? undefined : this.outsidePlans[outsidePath(issue.id)];
      if (drafts) {
        if (drafts.sprint !== undefined)
          await this.repository.setTaskPlanSprint(path, drafts.sprint);
        if (drafts.estimate !== undefined) {
          await this.repository.setTaskPlanEstimate(path, drafts.estimate);
        }
        if (drafts.assignee !== undefined) {
          await this.repository.setTaskPlanAssignee(path, drafts.assignee);
        }
        if (drafts.status !== undefined)
          await this.repository.setTaskPlanStatus(path, drafts.status);
        delete this.outsidePlans[outsidePath(issue.id)];
        touched = true;
      }
      this.trackerBases[baseKey(TRACKER_JIRA, issue.id)] = {
        ...plan.base,
        ...(stream.trackerParent !== undefined ? { epic: stream.trackerParent } : {}),
      };
      if (issue.pullRequestsStamp !== undefined) {
        this.trackerPrStamps[baseKey(TRACKER_JIRA, issue.id)] = issue.pullRequestsStamp;
      }
      if (touched) written++;
    }
    return written;
  }

  /**
   * «Сопоставить сотрудников с Jira»: every person of every project with an `email` and
   * no `jira_account` is looked up in Jira by the email; exactly one match writes the
   * `jira_account`. A filled one is never rewritten. `notify` reports the counts.
   */
  async matchPersonsWithJira(notify = false): Promise<PersonMatchReport | null> {
    const auth = this.integrationAuth("jira");
    const provider = INTEGRATIONS.jira.tasks;
    if (!auth || !provider) {
      if (notify) new Notice(`Axonite Projects: ${this.integrationMissing("jira")}.`);
      return null;
    }
    let projects: Project[];
    try {
      projects = this.repository.buildTree().projects;
    } catch (error) {
      if (!(error instanceof RootFolderMissingError)) console.error(error);
      return null;
    }
    const report: PersonMatchReport = { matched: 0, notFound: 0, ambiguous: 0, noEmail: 0 };
    try {
      for (const project of projects) {
        const taken = new Set(project.persons.flatMap((person) => person.jiraAccount ?? []));
        for (const person of project.persons) {
          if (person.jiraAccount) continue;
          if (!person.email) {
            report.noEmail++;
            continue;
          }
          const users = await provider.findUsers(auth, person.email);
          if (users.length === 0) report.notFound++;
          else if (users.length > 1 || taken.has(users[0].accountId)) report.ambiguous++;
          else {
            await this.repository.setPersonJiraAccount(person.path, users[0].accountId);
            taken.add(users[0].accountId);
            this.jiraEmailMisses.delete(person.email);
            report.matched++;
          }
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (notify) new Notice(`Axonite Projects: сопоставление с Jira прервано.\n${message}`);
      throw error;
    }
    if (notify) new Notice(`Axonite Projects: ${describePersonMatch(report)}`);
    return report;
  }

  /** The Jira projects the streams' epics are in, with those whose statuses are mapped. */
  jiraProjectKeys(): string[] {
    const keys = new Set(Object.keys(this.settings.integrations.jira.statusMaps ?? {}));
    try {
      for (const project of this.repository.buildTree().projects) {
        for (const stream of project.streams) {
          const key = stream.trackerParent ? projectKeyOf(stream.trackerParent) : null;
          if (key) keys.add(key);
        }
      }
    } catch {
      // No root folder: only the mapped projects.
    }
    return [...keys].sort();
  }

  /** The cached shifts of a duty schedule, or `null` before its first sync. */
  cachedDutyShifts(source: DutySource, schedule: string): DutyCacheEntry | null {
    return this.dutyCache[dutyCacheKey(source, schedule)] ?? null;
  }

  /** The cached shifts a duty track draws, its previous sources' included (`dutyTrackShifts`). */
  cachedTrackShifts(track: PeriodTrack): DutyShift[] {
    return dutyTrackShifts(
      track,
      (source, schedule) => this.cachedDutyShifts(source, schedule)?.shifts,
    );
  }

  /**
   * The velocity sync of every team (or only the one at `onlyTeam`): the closed
   * sprints of the team's `jira_board` are matched with its sprint notes and their
   * points written (`ProjectsRepository.setSprintVelocity`), and the ended sprints
   * without `capacity_days` get it (see `snapshotDue`) — computed with shifts fetched
   * anew for their window, since the duty cache keeps only the recent past. A team's
   * failure is kept in {@link velocityState} and leaves its notes as they were.
   * `notify` reports the outcome.
   */
  syncVelocity(notify = false, onlyTeam?: string): Promise<void> {
    this.velocityQueue = this.velocityQueue.then(async () => {
      let projects;
      try {
        projects = this.repository.buildTree().projects;
      } catch (error) {
        if (!(error instanceof RootFolderMissingError)) console.error(error);
        return;
      }
      const today = todayDayIndex();
      const failed: string[] = [];
      let synced = 0;
      for (const project of projects) {
        for (const team of project.teams) {
          if (onlyTeam !== undefined && team.path !== onlyTeam) continue;
          const errors: string[] = [];
          let sprints = team.sprints;
          if (team.jiraBoard) {
            try {
              sprints = await this.syncTeamPoints(project, team, team.jiraBoard, today);
            } catch (error) {
              errors.push(error instanceof Error ? error.message : String(error));
            }
          }
          try {
            await this.snapshotTeamCapacity(project, { ...team, sprints }, today);
          } catch (error) {
            errors.push(error instanceof Error ? error.message : String(error));
          }
          if (team.jiraBoard) {
            try {
              await this.snapshotPersonStats(project, { ...team, sprints }, today);
            } catch (error) {
              errors.push(error instanceof Error ? error.message : String(error));
            }
          }
          if (!team.jiraBoard && onlyTeam === undefined && errors.length === 0) continue;
          synced++;
          const error = errors.length > 0 ? errors.join("; ") : undefined;
          this.velocityState.set(team.path, { at: new Date(), error });
          if (error) {
            console.error(`Axonite Projects: скорость команды ${team.title}: ${error}`);
            failed.push(`${team.title}: ${error}`);
          }
        }
      }
      this.refreshViews();
      if (notify) {
        new Notice(
          failed.length === 0
            ? `Axonite Projects: скорость обновлена (команд — ${synced}).`
            : `Axonite Projects: не удалось обновить скорость.\n${failed.join("\n")}`,
        );
      }
    });
    return this.velocityQueue;
  }

  /**
   * Writes the points of the board's closed sprints into the matching sprint notes, and
   * makes the notes of the recent closed sprints that have none (`backfillSprints`), so
   * a team that has just picked its board gets its velocity history at once. Returns
   * the team's sprints with the new ones, sorted by start.
   */
  private async syncTeamPoints(
    project: Project,
    team: Team,
    board: string,
    today: number,
  ): Promise<Sprint[]> {
    const def = INTEGRATIONS.jira;
    const auth = this.integrationAuth("jira");
    if (!auth || !def.velocity) throw new Error(this.integrationMissing("jira"));
    const jiraSprints = await def.velocity.fetchVelocity(board, auth, CAPACITY_SNAPSHOT_DEPTH);
    const matched = new Set<string>();
    for (const { sprint, jira } of matchVelocitySprints(team.sprints, jiraSprints)) {
      matched.add(jira.id);
      await this.repository.setSprintVelocity(sprint, jira.id, jira.planned, jira.done);
    }
    const backfill = backfillSprints(team.sprints, jiraSprints, matched, team.cadence, today);
    if (backfill.length === 0) return team.sprints;
    const created = await this.repository.createBackfillSprints(project, team, backfill);
    return [...team.sprints, ...created].sort((a, b) =>
      (a.start ?? "").localeCompare(b.start ?? ""),
    );
  }

  /**
   * The team's person-days in each of its dated sprints, by note path, for the
   * burndown's forecast: the note's `capacity_days` when written, else the capacity of
   * its roster (the team's members while it has none) over the duty cache — the shifts
   * the cache does not hold count as no duty.
   */
  async sprintCapacityDays(project: Project, team: Team): Promise<Map<string, number>> {
    const schedules = project.periodTracks
      .filter((track) => track.source && track.schedule)
      .map((track) => this.cachedTrackShifts(track));
    const result = new Map<string, number>();
    for (const sprint of team.sprints) {
      if (!sprint.start || !sprint.end) continue;
      if (sprint.capacityDays !== undefined) {
        result.set(sprint.path, sprint.capacityDays);
        continue;
      }
      let participants: SprintParticipant[];
      try {
        participants = (await this.repository.sprintParticipants(project, team, sprint))
          .participants;
      } catch {
        participants = teamParticipants(team, project.persons);
      }
      const capacity = sprintCapacity(
        sprint,
        participants,
        team.dutyLoad,
        dutyDaysByEmail(schedules, dayIndexOf(sprint.start), dayIndexOf(sprint.end)),
        project.calendar,
        team.cadence?.days,
      );
      if (capacity) result.set(sprint.path, capacity.days);
    }
    return result;
  }

  /** Writes `capacity_days` into the team's ended sprints that lack it. */
  private async snapshotTeamCapacity(project: Project, team: Team, today: number): Promise<void> {
    const due: Sprint[] = [];
    const participants = new Map<string, SprintParticipant[]>();
    for (const sprint of snapshotDue(team.sprints, today)) {
      const roster = await this.repository.sprintParticipants(project, team, sprint);
      if (roster.participants.length === 0) continue;
      due.push(sprint);
      participants.set(sprint.path, roster.participants);
    }
    if (due.length === 0) return;
    const duty = await this.dutyDaysOver(project, due);
    for (const sprint of due) {
      const capacity = sprintCapacity(
        sprint,
        participants.get(sprint.path) ?? [],
        team.dutyLoad,
        duty,
        project.calendar,
        team.cadence?.days,
      );
      if (capacity) await this.repository.setSprintCapacityDays(sprint.path, capacity.days);
    }
  }

  /**
   * The on-call days of every person over the days of `sprints`, by email — from the
   * project's duty schedules, fetched anew for that window, since the duty cache holds
   * only what was synced since the schedule was picked. The days before a source change
   * are the old schedule's (`dutyTrackShifts`): fetched while its integration is on,
   * else from its cache.
   */
  async dutyDaysOver(
    project: Project,
    sprints: readonly Sprint[],
  ): Promise<Map<string, Set<number>>> {
    const days = sprints.flatMap((sprint) =>
      sprint.start && sprint.end ? [dayIndexOf(sprint.start), dayIndexOf(sprint.end)] : [],
    );
    if (days.length === 0) return new Map();
    const first = Math.min(...days);
    const last = Math.max(...days);
    const { from, to } = dayWindow(first, last);
    const schedules: DutyShift[][] = [];
    for (const track of project.periodTracks) {
      if (!track.source || !track.schedule) continue;
      // Every schedule of the track whose days meet the window: the current one, and
      // those it was fed from before (`previous_sources`), each over its own days.
      const fetched = new Map<string, DutyShift[]>();
      let since: number | undefined;
      const eras = [
        ...(track.previousSources ?? []).map((era) => ({
          ...era,
          until: dayWindow(dayIndexOf(era.until), dayIndexOf(era.until)).from.getTime(),
        })),
        { source: track.source, schedule: track.schedule, until: undefined },
      ];
      for (const era of eras) {
        const start = since;
        since = era.until;
        if (
          (start !== undefined && start >= to.getTime()) ||
          (era.until !== undefined && era.until <= from.getTime())
        ) {
          continue;
        }
        const def = INTEGRATIONS[era.source];
        const auth = this.integrationAuth(era.source);
        const current = era.until === undefined;
        // A previous source switched off or gone is read from its cache, frozen.
        if (!current && (!auth || !def.duties)) continue;
        if (!auth || !def.duties) {
          throw new Error(
            `для снимка капасити нужны дежурства ${def.title}: ${this.integrationMissing(era.source)}`,
          );
        }
        fetched.set(
          dutyCacheKey(era.source, era.schedule),
          await def.duties.fetchShifts(era.schedule, from, to, auth),
        );
      }
      schedules.push(
        dutyTrackShifts(
          track,
          (source, schedule) =>
            fetched.get(dutyCacheKey(source, schedule)) ??
            this.cachedDutyShifts(source, schedule)?.shifts,
        ),
      );
    }
    return dutyDaysByEmail(schedules, first, last);
  }

  /**
   * Writes into the roster of the team's recent ended sprints (`snapshotWindow`) that do
   * not have it yet what each person closed there and their free days — the history of
   * the team statistics tab. The sprints' issues come from Jira in one search and are
   * credited by `closedBySprint`; an assignee is found by `jira_account` (or becomes a
   * person, as in the tasks' pull); one who closed points without being in the roster
   * gets a row of their own (a guest unless in the team). The free days are the
   * capacity's (`sprintCapacity`) with the duty fetched anew for the window.
   */
  private async snapshotPersonStats(project: Project, team: Team, today: number): Promise<void> {
    const due: Sprint[] = [];
    for (const sprint of snapshotWindow(team.sprints, today)) {
      if (!sprint.jiraSprint) continue;
      const table = await this.repository.readSprintRoster(sprint.path);
      if (table?.columns.closed === undefined) due.push(sprint);
    }
    if (due.length === 0) return;
    const def = INTEGRATIONS.jira;
    const auth = this.integrationAuth("jira");
    if (!auth || !def.velocity) throw new Error(this.integrationMissing("jira"));
    const ids = due.map((sprint) => sprint.jiraSprint as string);
    const issues = await def.velocity.fetchSprintIssues(auth, ids);
    const closed = closedBySprint(issues, new Set(ids));
    // Only the team's members are counted — by `jira_account`, else by name; nobody is made.
    const memberList = teamMembers(team, project.persons);
    const accounts = new Map<string, string>();
    for (const byUser of closed.values()) {
      for (const [account, { user }] of byUser) {
        const member =
          memberList.find((person) => person.jiraAccount === account) ??
          memberList.find(
            (person) => !person.jiraAccount && sameName(person.title, user.displayName),
          );
        if (member) accounts.set(account, member.path);
      }
    }
    const duty = await this.dutyDaysOver(project, due);
    const seed = teamParticipants(team, project.persons);
    for (const sprint of due) {
      const points = new Map<string, number>();
      for (const [account, { points: sum }] of closed.get(sprint.jiraSprint as string) ?? []) {
        const path = accounts.get(account);
        if (path) points.set(path, (points.get(path) ?? 0) + sum);
      }
      const roster = await this.repository.sprintParticipants(project, team, sprint);
      const participants = [...roster.participants];
      // A member who closed points outside the roster gets a row; a non-member does not.
      for (const path of points.keys()) {
        const person = memberList.find((member) => member.path === path);
        if (!person) continue;
        if (participants.some((line) => line.person.path === path)) continue;
        participants.push({ person, share: person.capacity, guest: false });
      }
      const capacity = sprintCapacity(
        sprint,
        participants,
        team.dutyLoad,
        duty,
        project.calendar,
        team.cadence?.days,
      );
      const lines = participants.map((participant, index) => ({
        participant,
        closed: points.get(participant.person.path) ?? 0,
        days: capacity?.persons[index]?.days ?? 0,
      }));
      await this.repository.setSprintPersonStats(sprint.path, seed, lines);
    }
  }

  /**
   * The sprint the command «Спланировать спринт» opens: the active note when it is a
   * sprint, else the next sprint (the first starting after today, else the running one)
   * of the first team with dated sprints in the active note's project — or the only
   * project's; `null` when there is none.
   */
  private sprintToPlan(): string | null {
    let projects: Project[];
    try {
      projects = this.repository.buildTree().projects;
    } catch {
      return null;
    }
    const active = this.app.workspace.getActiveFile();
    const sprints = projects.flatMap((p) => p.teams.flatMap((team) => team.sprints));
    if (active && sprints.some((sprint) => sprint.path === active.path)) return active.path;
    const folder = active ? this.repository.projectFolderForPath(active.path) : null;
    const project =
      projects.find((p) => p.folder === folder) ?? (projects.length === 1 ? projects[0] : null);
    if (!project) return null;
    const today = isoOfDayIndex(todayDayIndex());
    for (const team of project.teams) {
      const dated = team.sprints.filter((sprint) => sprint.start && sprint.end);
      const next =
        dated.find((sprint) => (sprint.start as string) > today) ??
        dated.find((sprint) => (sprint.end as string) >= today);
      if (next) return next.path;
    }
    return null;
  }

  /** Opens the capacity popup of a team's sprint (from its cell on the Gantt). */
  openSprintCapacity(projectFolder: string, teamPath: string, sprintPath: string): void {
    new SprintCapacityModal(this.app, this, projectFolder, teamPath, sprintPath).open();
  }

  /**
   * What a request to the integration `id` needs: its API key from Obsidian's secret
   * storage, its region, and — for a service at the account's own site — the site and
   * email; `null` while it is not set up (no secret, an empty one, or no site).
   */
  integrationAuth(id: IntegrationId): IntegrationAuth | null {
    return this.settings.integrations[id].disabled ? null : this.integrationCredentials(id);
  }

  /** Whether the integration `id` is switched off in the settings. */
  integrationDisabled(id: IntegrationId): boolean {
    return this.settings.integrations[id].disabled === true;
  }

  /** Why the integration `id` gives no `integrationAuth`: switched off, or not set up. */
  integrationMissing(id: IntegrationId): string {
    const { title } = INTEGRATIONS[id];
    return this.integrationDisabled(id)
      ? `интеграция ${title} отключена (Настройки → Интеграции)`
      : `интеграция ${title} не настроена (Настройки → Интеграции)`;
  }

  /**
   * Switches the integration `id` on or off; switched on, what it feeds is synced at
   * once instead of at the next round.
   */
  async setIntegrationEnabled(id: IntegrationId, enabled: boolean): Promise<void> {
    const settings = this.settings.integrations[id];
    if (enabled) delete settings.disabled;
    else settings.disabled = true;
    await this.saveSettings();
    this.refreshViews();
    if (!enabled) return;
    const def = INTEGRATIONS[id];
    if (def.duties) void this.syncDuties();
    if (def.sprints) void this.syncJiraPeriods();
    if (def.velocity) void this.syncVelocity();
    if (def.tasks || def.reviews) void this.syncStreamTasks();
    if (def.absences) void this.syncHibobAbsences();
  }

  /**
   * The integration's credentials whether or not it is switched on — what its screen
   * and the settings' list show; `null` while it is not set up.
   */
  integrationCredentials(id: IntegrationId): IntegrationAuth | null {
    const settings = this.settings.integrations[id];
    const storage = (this.app as Partial<App>).secretStorage;
    if (!storage) return null;
    if (INTEGRATIONS[id].oauth && settings.oauth && this.oauthTokens(id)) {
      return {
        apiKey: "",
        region: settings.region ?? "us",
        bearer: () => this.oauthAccessToken(id),
      };
    }
    if (!settings.secret) return null;
    if (INTEGRATIONS[id].account && !settings.site?.trim()) return null;
    const apiKey = storage.getSecret(settings.secret)?.trim();
    if (!apiKey) return null;
    return {
      apiKey,
      region: settings.region ?? "us",
      site: settings.site?.trim(),
      email: settings.email?.trim(),
    };
  }

  /** Whether the integration `id` is signed in through the browser (its tokens are kept). */
  integrationSignedIn(id: IntegrationId): boolean {
    return Boolean(this.settings.integrations[id].oauth && this.oauthTokens(id));
  }

  /** The tokens of the integration's browser sign-in, from the secret storage. */
  private oauthTokens(id: IntegrationId): OAuthTokens | null {
    const oauth = this.settings.integrations[id].oauth;
    const storage = (this.app as Partial<App>).secretStorage;
    return oauth && storage ? parseTokens(storage.getSecret(oauth.secret)) : null;
  }

  private storeOauthTokens(id: IntegrationId, tokens: OAuthTokens): void {
    const oauth = this.settings.integrations[id].oauth;
    if (oauth) this.app.secretStorage.setSecret(oauth.secret, JSON.stringify(tokens));
  }

  /** The signed-in account's access token, refreshed (once for all callers) when expired. */
  private oauthAccessToken(id: IntegrationId): Promise<string> {
    const tokens = this.oauthTokens(id);
    const oauth = this.settings.integrations[id].oauth;
    const server = INTEGRATIONS[id].oauth;
    if (!tokens || !oauth || !server) {
      return Promise.reject(new Error(`${INTEGRATIONS[id].title}: вход не выполнен`));
    }
    if (!tokensExpired(tokens)) return Promise.resolve(tokens.accessToken);
    let pending = this.oauthRefresh.get(id);
    if (!pending) {
      pending = refreshTokens(server, oauth.clientId, tokens)
        .then((fresh) => {
          this.storeOauthTokens(id, fresh);
          return fresh.accessToken;
        })
        .finally(() => this.oauthRefresh.delete(id));
      this.oauthRefresh.set(id, pending);
    }
    return pending;
  }

  /**
   * Signs the integration `id` in through the browser (desktop only) and keeps the
   * tokens in the secret storage; from then on its requests go with the account's token
   * instead of the API key.
   */
  async signInIntegration(id: IntegrationId, signal?: AbortSignal): Promise<void> {
    const server = INTEGRATIONS[id].oauth;
    if (!server) throw new Error(`${INTEGRATIONS[id].title} не поддерживает вход через браузер`);
    if (!(this.app as Partial<App>).secretStorage) {
      throw new Error("Нужен Obsidian 1.11.4 или новее: токены хранятся в его хранилище секретов.");
    }
    const grant = await signInWithBrowser(server, signal);
    const settings = this.settings.integrations[id];
    settings.oauth = { clientId: grant.clientId, secret: `axonite-projects-${id}-oauth` };
    this.storeOauthTokens(id, grant.tokens);
    await this.saveSettings();
  }

  /** Forgets the integration's browser sign-in; the API key, if any, applies again. */
  async signOutIntegration(id: IntegrationId): Promise<void> {
    const settings = this.settings.integrations[id];
    if (settings.oauth) this.app.secretStorage?.setSecret(settings.oauth.secret, "");
    delete settings.oauth;
    await this.saveSettings();
  }

  /** Opens «Добавить дежурство» for the project in `projectFolder` (or the active note's). */
  private openCreateDutyModal(projectFolder?: string): void {
    const projects = this.projectsForPicker();
    if (!projects) return;
    new CreateDutyModal(
      this.app,
      this,
      projects,
      projectFolder ?? this.activeProjectFolder(),
      (project, title, source, schedule) => this.createDuty(project, title, source, schedule),
    ).open();
  }

  /**
   * «Сменить источник…» of a duty track: the duty prompt with its source and schedule
   * picked; the pick is written into the track note, whose change sets off its sync.
   */
  private openChangeDutySource(track: PeriodTrack): void {
    if (!track.source || !track.schedule) return;
    new CreateDutyModal(this.app, this, [], null, async () => false, {
      title: track.title,
      source: track.source,
      schedule: track.schedule,
      onSubmit: async (source, schedule) => {
        try {
          await this.repository.setDutySource(track.path, source, schedule);
        } catch (error) {
          new Notice(`Axonite Projects: ${error instanceof Error ? error.message : String(error)}`);
          return false;
        }
        return true;
      },
    }).open();
  }

  /** Creates the duty track and fetches its shifts right away, so the row lands filled. */
  private async createDuty(
    project: Project,
    title: string,
    source: DutySource,
    schedule: string,
  ): Promise<boolean> {
    try {
      await this.repository.createDutyTrack(project, title, source, schedule);
    } catch (error) {
      this.reportCreateError(error, "дежурство");
      return false;
    }
    void this.syncDuties(true);
    return true;
  }

  private openChangeStatusModal(): void {
    const stream = this.activeStream();
    if (!stream) {
      new Notice("Axonite Projects: откройте заметку стрима, чтобы изменить статус.");
      return;
    }
    new ChangeStreamStatusModal(this.app, stream.status, (status) =>
      this.changeStreamStatus(stream.file, status),
    ).open();
  }

  /** Runs `write` on the stream note at `path` (the Gantt addresses streams by path). */
  private async withStreamFile(
    path: string,
    write: (file: TFile) => Promise<boolean>,
  ): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice("Axonite Projects: заметка стрима не найдена.");
      return false;
    }
    return write(file);
  }

  /** Writes the new status; the watcher reconciles `updated` and the log. */
  private async changeStreamStatus(file: TFile, status: StreamStatus): Promise<boolean> {
    try {
      await this.repository.setStreamStatus(file, status);
      return true;
    } catch (error) {
      console.error("Axonite Projects: не удалось изменить статус", error);
      new Notice("Axonite Projects: не удалось изменить статус. Подробности в консоли.");
      return false;
    }
  }

  /** Writes the new priority to the stream's frontmatter (no log/`updated` side effects). */
  private async changeStreamPriority(file: TFile, priority: StreamPriority): Promise<boolean> {
    try {
      await this.repository.setStreamPriority(file, priority);
      return true;
    } catch (error) {
      console.error("Axonite Projects: не удалось изменить приоритет", error);
      new Notice("Axonite Projects: не удалось изменить приоритет. Подробности в консоли.");
      return false;
    }
  }

  /** Writes the new kind to the stream's frontmatter (or clears it); no log/`updated`. */
  private async changeStreamKind(file: TFile, kind: string | null): Promise<boolean> {
    try {
      await this.repository.setStreamKind(file, kind);
      return true;
    } catch (error) {
      console.error("Axonite Projects: не удалось изменить тип", error);
      new Notice("Axonite Projects: не удалось изменить тип. Подробности в консоли.");
      return false;
    }
  }

  /**
   * Writes a stream's planned `start`/`end` (day indices → `YYYY-MM-DD`) to its
   * frontmatter, or clears both when `dates` is `null`. A real change is recorded in
   * the change log (calendar-marked entry, `updated` bump) and emitted as a
   * `log-entry` event — usually `add`, but `update`/`delete` when the change is
   * folded into a 📅 entry younger than an hour (see `setStreamDates`). Addressed
   * by path — what the Gantt page has. `reason`, when given, ends the log entry.
   */
  private async changeStreamDates(
    path: string,
    dates: { start: number; end: number } | null,
    reason?: string | null,
  ): Promise<boolean> {
    try {
      await this.writeStreamDates(
        path,
        dates ? { start: isoOfDayIndex(dates.start), end: isoOfDayIndex(dates.end) } : null,
        reason,
      );
      return true;
    } catch (error) {
      if (error instanceof EntityCreateError) {
        new Notice(`Axonite Projects: ${error.message}`);
        return false;
      }
      console.error("Axonite Projects: не удалось изменить сроки", error);
      new Notice("Axonite Projects: не удалось изменить сроки. Подробности в консоли.");
      return false;
    }
  }

  /**
   * {@link changeStreamDates} for ISO dates, throwing instead of notifying — shared with
   * the MCP tools. Returns whether the dates changed (a change-log entry was written).
   */
  private async writeStreamDates(
    path: string,
    dates: StreamDates | null,
    reason?: string | null,
  ): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new EntityCreateError("Заметка стрима не найдена.");
    const logged = await this.repository.setStreamDates(file, dates, reason);
    if (!logged) return false;
    // Keep the watcher's baseline ahead of the write so it does not re-emit
    // this change as a manual edit — the event is emitted here.
    this.statusWatcher.syncLogSnapshot(file.path, logged.content);
    const stream = streamRefOfContent(file.path, logged.content);
    if (stream) this.events.emitLogEntry({ ...logged.change, stream });
    return true;
  }

  /**
   * Writes a stream's `depends_on`: links to the streams at `predecessors` plus the
   * `keepRaw` entries preserved verbatim (both empty clears the field). A plain
   * frontmatter write, like priority and kind — no change-log entry. Addressed by path;
   * a predecessor whose note is gone is skipped.
   */
  private async changeStreamDependencies(
    path: string,
    predecessors: string[],
    keepRaw: string[],
  ): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice("Axonite Projects: заметка стрима не найдена.");
      return false;
    }
    const targets = predecessors
      .map((other) => this.app.vault.getAbstractFileByPath(other))
      .filter((other): other is TFile => other instanceof TFile);
    try {
      await this.repository.setStreamDependencies(file, targets, keepRaw);
      return true;
    } catch (error) {
      console.error("Axonite Projects: не удалось изменить зависимости", error);
      new Notice("Axonite Projects: не удалось изменить зависимости. Подробности в консоли.");
      return false;
    }
  }

  /**
   * Writes a stream's `parent` as a link to the stream at `parentPath`, or clears the
   * field when it is `null`. A plain frontmatter write, like the dependencies — no
   * change-log entry. Addressed by path.
   */
  private async changeStreamParent(path: string, parentPath: string | null): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    const target = parentPath === null ? null : this.app.vault.getAbstractFileByPath(parentPath);
    if (!(file instanceof TFile) || (parentPath !== null && !(target instanceof TFile))) {
      new Notice("Axonite Projects: заметка стрима не найдена.");
      return false;
    }
    try {
      await this.repository.setStreamParent(file, target instanceof TFile ? target : null);
      return true;
    } catch (error) {
      console.error("Axonite Projects: не удалось изменить вложенность", error);
      new Notice("Axonite Projects: не удалось изменить вложенность. Подробности в консоли.");
      return false;
    }
  }

  /** Writes the project's `kinds:` frontmatter (replacing whatever was there). */
  private async saveProjectKinds(file: TFile, kinds: KindDef[]): Promise<void> {
    try {
      await this.repository.setProjectKinds(file, kinds);
    } catch (error) {
      console.error("Axonite Projects: не удалось сохранить типы стримов", error);
      new Notice("Axonite Projects: не удалось сохранить типы стримов. Подробности в консоли.");
    }
  }

  private async saveProjectAbsenceKinds(file: TFile, kinds: KindDef[]): Promise<void> {
    try {
      await this.repository.setProjectAbsenceKinds(file, kinds);
    } catch (error) {
      console.error("Axonite Projects: не удалось сохранить типы отсутствий", error);
      new Notice("Axonite Projects: не удалось сохранить типы отсутствий. Подробности в консоли.");
    }
  }

  private async saveProjectStreamTypes(file: TFile, types: KindDef[]): Promise<void> {
    try {
      await this.repository.setProjectStreamTypes(file, types);
    } catch (error) {
      console.error("Axonite Projects: не удалось сохранить типы подстримов", error);
      new Notice("Axonite Projects: не удалось сохранить типы подстримов. Подробности в консоли.");
    }
  }

  /** Resets the `stream_type` of every stream of `file`'s project typed one of `keys`. */
  private async resetStreamsOfTypes(file: TFile, keys: string[]): Promise<void> {
    try {
      const folder = this.repository.projectFolderForPath(file.path);
      if (folder) await this.repository.clearStreamsTypes(folder, keys);
    } catch (error) {
      console.error("Axonite Projects: не удалось сбросить тип у стримов", error);
      new Notice("Axonite Projects: не удалось сбросить тип у стримов. Подробности в консоли.");
    }
  }

  /** Resets the `kind` of every absence of `file`'s project that uses one of `keys`. */
  private async resetAbsencesOfKinds(file: TFile, keys: string[]): Promise<void> {
    try {
      const folder = this.repository.projectFolderForPath(file.path);
      if (folder) await this.repository.clearAbsencesKinds(folder, keys);
    } catch (error) {
      console.error("Axonite Projects: не удалось сбросить тип у отсутствий", error);
      new Notice("Axonite Projects: не удалось сбросить тип у отсутствий. Подробности в консоли.");
    }
  }

  /** Resets the `kind` of every stream of `file`'s project that uses one of `keys`. */
  private async resetStreamsOfKinds(file: TFile, keys: string[]): Promise<void> {
    try {
      const folder = this.repository.projectFolderForPath(file.path);
      if (folder) await this.repository.clearStreamsKinds(folder, keys);
    } catch (error) {
      console.error("Axonite Projects: не удалось сбросить тип у стримов", error);
      new Notice("Axonite Projects: не удалось сбросить тип у стримов. Подробности в консоли.");
    }
  }

  /**
   * Inserts an empty, dated log entry into the active stream note and parks the
   * cursor on it for inline typing — the same flow as the "+" button next to the
   * `## Логи` heading (no modal). The watcher emits the `add` event once text is
   * typed, exactly as for the button.
   */
  private addEmptyLogEntry(editor: Editor): void {
    if (!this.activeStream()) {
      new Notice("Axonite Projects: откройте заметку стрима, чтобы добавить запись.");
      return;
    }
    if (!insertEmptyLogEntryViaCommand(editor)) {
      new Notice("Axonite Projects: добавление записи доступно только в редакторе.");
    }
  }

  /**
   * Command handler for "Добавить задачу в ToDo стрима": drops an empty `- [ ] `
   * item into the active stream note's `## ToDo` section and parks the cursor
   * after the checkbox — the same flow as the "+" button next to the `## ToDo`
   * heading and the «Добавить ToDo» button of the status panel.
   */
  private addEmptyTodoTask(editor: Editor): void {
    if (!this.activeStream()) {
      new Notice("Axonite Projects: откройте заметку стрима, чтобы добавить задачу.");
      return;
    }
    if (!insertEmptyTodoTaskViaCommand(editor)) {
      new Notice("Axonite Projects: добавление задачи доступно только в редакторе.");
    }
  }

  // --- Public API: change-log entries of a stream note (Task 8) ----------------
  // Each mutation writes through the repository, refreshes the watcher's snapshot
  // (so it does not re-emit the same change), and fires a `log-entry` event. The
  // stream reference is read before the write, so an unreadable note is refused
  // untouched and a written entry never ends in an error.
  // Documented in `docs/log-events-api.md`.

  /** Reads the change-log entries of a stream note, in file order. */
  getLogEntries(file: TFile): Promise<LogEntry[]> {
    this.requireStream(file);
    return this.repository.readLogEntries(file);
  }

  /** Appends a dated entry to a stream note's `## Логи`; emits an `add` event. */
  async addLogEntry(file: TFile, text: string): Promise<LogEntry> {
    this.requireStream(file);
    if (!text.trim()) throw new LogEntryError("Текст записи пуст.");
    const stream = await this.readStreamRef(file);
    const { entry, content } = await this.repository.appendLog(file, text);
    this.statusWatcher.syncLogSnapshot(file.path, content);
    this.events.emitLogEntry({ op: "add", stream, entry });
    return entry;
  }

  /** Replaces the text of the entry at `index`; emits an `update` event. */
  async updateLogEntry(file: TFile, index: number, text: string): Promise<LogEntry> {
    this.requireStream(file);
    const stream = await this.readStreamRef(file);
    const { entry, previous, content } = await this.repository.replaceLog(file, index, text);
    this.statusWatcher.syncLogSnapshot(file.path, content);
    this.events.emitLogEntry({ op: "update", stream, entry, previous });
    return entry;
  }

  /** Removes the entry at `index`; emits a `delete` event. */
  async deleteLogEntry(file: TFile, index: number): Promise<LogEntry> {
    this.requireStream(file);
    const stream = await this.readStreamRef(file);
    const { entry, content } = await this.repository.removeLog(file, index);
    this.statusWatcher.syncLogSnapshot(file.path, content);
    this.events.emitLogEntry({ op: "delete", stream, entry });
    return entry;
  }

  /**
   * Repeats a log change of a substream in its parent's log (see
   * `ProjectsRepository.mirrorSubstreamLog`), then emits it as the parent's own change.
   * "Substream" by the one-level rule the Gantt applies: a stream somebody points at
   * stays a root, so the parent's emitted change never travels further up.
   */
  private async mirrorToParent(event: LogEntryEvent): Promise<void> {
    try {
      // The event follows a write, and the tree leaves out a note being indexed.
      await this.streamsIndexed(event.stream.path);
      const project = this.repository
        .buildTree()
        .projects.find((candidate) => candidate.streams.some((s) => s.path === event.stream.path));
      const child = project?.streams.find((s) => s.path === event.stream.path);
      if (!project || !child?.parentPath) return;
      if (project.streams.some((s) => s.parentPath === child.path)) return;
      const childFile = this.app.vault.getAbstractFileByPath(child.path);
      const parentFile = this.app.vault.getAbstractFileByPath(child.parentPath);
      if (!(childFile instanceof TFile) || !(parentFile instanceof TFile)) return;

      const mirrored = await this.repository.mirrorSubstreamLog(parentFile, childFile, event);
      if (!mirrored) return;
      this.statusWatcher.syncLogSnapshot(parentFile.path, mirrored.content);
      const stream = streamRefOfContent(parentFile.path, mirrored.content);
      if (stream) this.events.emitLogEntry({ ...mirrored.change, stream });
    } catch (error) {
      if (error instanceof RootFolderMissingError) return;
      console.error(
        "Axonite Projects: не удалось записать событие подстрима в лог родителя",
        error,
      );
    }
  }

  /** Asserts `file` is a stream note, throwing a {@link LogEntryError} otherwise. */
  private requireStream(file: TFile): void {
    if (!this.repository.isStreamPath(file)) {
      throw new LogEntryError("Заметка не является стримом Axonite Projects.");
    }
  }

  /**
   * Waits ({@link untilIndexed}) until the metadata cache holds every stream note of the
   * project the note at `path` belongs to.
   */
  private async streamsIndexed(path: string): Promise<void> {
    const folder = this.repository.projectFolderForPath(path);
    const files = this.app.vault
      .getMarkdownFiles()
      .filter(
        (file) =>
          this.repository.isStreamPath(file) &&
          this.repository.projectFolderForPath(file.path) === folder,
      );
    await this.untilIndexed(() =>
      files.some((file) => this.app.metadataCache.getFileCache(file) === null),
    );
  }

  /** Reads the stream reference for a log event from the note; throws if it is unreadable. */
  private async readStreamRef(file: TFile): Promise<StreamRef> {
    const ref = streamRefOfContent(file.path, await this.app.vault.read(file));
    if (!ref) throw new LogEntryError("Не удалось прочитать данные стрима из frontmatter.");
    return ref;
  }

  /** The active note as a stream (file + current status), or `null` if it is not one. */
  private activeStream(): { file: TFile; status: StreamStatus } | null {
    const active = this.app.workspace.getActiveFile();
    if (!active || !this.repository.isStreamNote(active)) return null;
    const parsed = parseStreamFrontmatter(this.app.metadataCache.getFileCache(active)?.frontmatter);
    return parsed ? { file: active, status: parsed.status } : null;
  }

  /** The project folder the active note belongs to, or `null` if outside one. */
  private activeProjectFolder(): string | null {
    const active = this.app.workspace.getActiveFile();
    if (!active) return null;
    const relative = toRootRelative(this.settings.rootFolder.trim(), active.path);
    return relative === null ? null : projectFolderOf(relative);
  }

  private async openNote(file: TFile): Promise<void> {
    await this.app.workspace.getLeaf(false).openFile(file);
  }

  private reportCreateError(error: unknown, entity: string): void {
    if (error instanceof EntityCreateError || error instanceof RootFolderMissingError) {
      new Notice(`Axonite Projects: ${error.message}`);
      return;
    }
    console.error(`Axonite Projects: не удалось создать ${entity}`, error);
    new Notice(`Axonite Projects: не удалось создать ${entity}. Подробности в консоли.`);
  }

  /** Builds the tree and reports a summary — manual verification for Task 2. */
  private reportTree(): void {
    try {
      const tree = this.repository.buildTree();
      const streamCount = tree.projects.reduce((sum, p) => sum + p.streams.length, 0);
      new Notice(
        `Axonite Projects: проектов — ${tree.projects.length}, стримов — ${streamCount}` +
          (tree.orphanStreams.length > 0
            ? `, стримов без проекта — ${tree.orphanStreams.length}`
            : ""),
      );
    } catch (error) {
      if (error instanceof RootFolderMissingError) {
        new Notice(`Axonite Projects: ${error.message} Укажите её в настройках.`);
        return;
      }
      console.error("Axonite Projects: не удалось просканировать волт", error);
      new Notice("Axonite Projects: не удалось просканировать волт. Подробности в консоли.");
    }
  }
}
