import {
  ItemView,
  Menu,
  Notice,
  setIcon,
  setTooltip,
  TFile,
  ViewStateResult,
  Workspace,
  WorkspaceLeaf,
} from "obsidian";
import type AxoniteProjectsPlugin from "@/main";
import type { Project } from "@/model";
import type { Sprint, Team } from "@/teams";
import type { DutyShift } from "@/duty";
import type { StreamsRefreshTarget } from "@/StreamsWidget";
import type { SprintParticipant } from "@/sprintRoster";
import {
  commitmentOf,
  dutyDaysByEmail,
  formatAmount,
  HOURS_PER_DAY,
  POINTS_SOURCE_TEXT,
  sprintCapacity,
  SprintCapacity,
  sprintEnded,
  sprintRunning,
  suggestedNorm,
  teamParticipants,
  velocityHistory,
  velocityOf,
} from "@/capacity";
import { dayIndexOf, isoOfDayIndex, todayDayIndex } from "@/gantt";
import { burndownSprints } from "@/burndown";
import { markForeignTasks, ownSprintNoteFor, streamEpicOf } from "@/foreignTasks";
import {
  resolveKindColor,
  STREAM_PRIORITIES,
  STREAM_PRIORITY_COLORS,
  STREAM_PRIORITY_ICONS,
  STREAM_PRIORITY_LABELS,
  STREAM_STATUS_LABELS,
  type StreamPriority,
} from "@/settings";
import { renderStreamIcons, renderStreamName } from "@/streamLabel";
import {
  formatEstimate,
  isTrackerTask,
  PLAN_SPRINT_NONE,
  StreamTask,
  TASK_STATUS_COLORS,
  TASK_STATUS_ICONS,
  TASK_STATUS_LABELS,
  TASK_STATUSES,
  TaskStatus,
} from "@/tasks";
import {
  buildSprintPlan,
  isOutsidePath,
  outsideTask,
  PlanPerson,
  plannedTask,
  planAssigneeFor,
  planEstimateFor,
  PlanStream,
  planStatusFor,
  PlanTask,
  planValueFor,
  SprintPlan,
  streamNeed,
  TrackerChange,
  trackerChangeText,
} from "@/sprintPlan";
import { INTEGRATIONS, type TrackerSprintTask } from "@/integrations";
import { mapTrackerStatus } from "@/trackerTasks";
import { trackerSprintIdOf } from "@/trackerPush";
import { JiraPushModal } from "@/JiraPushModal";
import {
  changesTooltip,
  isCreation,
  projectTrackerChanges,
  revertTooltip,
  renderRevert,
  renderTrackerChange,
  TrackerChangeRow,
  writeTaskAssignee,
  writeTaskEstimate,
  writeTaskStatus,
} from "@/jiraChanges";
import { renderIntegrationLogo } from "@/AxoniteProjectsSettingTab";
import { formatSpan, workdaysPhrase } from "@/SprintCapacityModal";
import { openStreamTasksTab } from "@/StreamTasksView";
import { renderGroupHeading } from "@/groupHeading";
import { attachFilterPopup } from "@/StreamsFilterPopup";
import { drawTaskGraph, taskGraphMarks } from "@/TaskGraph";
import {
  GROUPED_COLUMN_GAP,
  GROUPED_ROW_GAP,
  type GroupColors,
  groupColors,
  groupRowShifts,
} from "@/taskGroups";
import { renderForeignMark, type TaskCardOptions } from "@/TaskCard";
import { tintMenuIcon } from "@/menuIcons";
import { editNumberInPlace } from "@/inlineNumber";
import { renderSprintDays } from "@/sprintDays";
import { BoardGroup, BoardLane, layoutSprintBoard } from "@/sprintBoard";

/** View type of the sprint plan screen — also the `data-type` its leaf carries. */
export const SPRINT_PLAN_VIEW_TYPE = "axonite-sprint-plan";
export const SPRINT_PLAN_ICON = "clipboard-list";

interface SprintPlanViewState {
  sprint: string;
}

function readSprint(state: unknown): string {
  const value = (state as { sprint?: unknown } | null)?.sprint;
  return typeof value === "string" ? value : "";
}

/** A stream's place on the screen: its priority's section, or «Ещё не время». */
type Section = StreamPriority | "later";

/** Everything one render draws. */
interface Loaded {
  project: Project;
  team: Team;
  sprint: Sprint;
  /** The team's dated sprints, in order. */
  dated: Sprint[];
  /** Every sprint note of the project — what a board group's key names. */
  sprints: Sprint[];
  capacity: SprintCapacity | null;
  /** The roster's participants — the seed of the first roster edit. */
  participants: SprintParticipant[];
  /** The roster is the sprint note's table, not the team's members. */
  explicit: boolean;
  plan: SprintPlan;
  /** The team's SP per person-day a participant without a norm is counted at. */
  rate?: number;
  /** What the team closes in such a sprint (the done velocity × person-days), for reference. */
  closes?: number;
  /** What the team usually takes in such a sprint (the commitment × person-days), for reference. */
  takes?: number;
  /** Each stream's section. */
  sections: Map<string, Section>;
  /** The sprint before this one, whose open tasks are its tail. */
  previous?: Sprint;
  /** The tasks as their notes hold them (not as planned), by path — what a write compares with. */
  raw: Map<string, StreamTask>;
  /** The task groups' colours by the stream's path, over all its tasks. */
  groupColors: Map<string, GroupColors>;
  /** The changes for Jira of the tasks shown (`jiraChanges.ts`). */
  changes: TrackerChangeRow[];
  /** Every task of the project's streams — where the sprint's Jira id may be read. */
  projectTasks: StreamTask[];
  /** The epic of each issue no stream holds, by its card's path; absent — none. */
  outsideEpics: Map<string, { key: string; title: string; url: string }>;
}

/** The sprint's issues in Jira, as last read for the screen. */
interface OutsideRead {
  sprint: string;
  /** The sprint's id in Jira, when found. */
  sprintId?: string;
  issues: TrackerSprintTask[];
  error?: string;
}

const DRAG_TYPE = "text/x-axonite-task";
/** The board's compact cards and the gaps between them, px. */
const CARD_W = 190;
const CARD_H = 76;
const CARD_GAP_X = 28;
const CARD_GAP_Y = 8;
const BOARD_PAD_X = 20;
const BOARD_PAD_Y = 6;
/** The board is never narrower than this, so its heads have room. */
const MIN_BOARD_WIDTH = 480;

/** «3 задачи» agreeing with `count`. */
function tasksWord(count: number): string {
  const tens = count % 100;
  const ones = count % 10;
  if (tens < 11 || tens > 14) {
    if (ones === 1) return `${count} задача`;
    if (ones >= 2 && ones <= 4) return `${count} задачи`;
  }
  return `${count} задач`;
}

/** «5 дней» agreeing with `count`. */
function daysWord(count: number): string {
  const tens = count % 100;
  const ones = count % 10;
  if (tens < 11 || tens > 14) {
    if (ones === 1) return `${count} день`;
    if (ones >= 2 && ones <= 4) return `${count} дня`;
  }
  return `${count} дней`;
}

/** An amount of SP to a tenth, the way estimates are shown. */
function sp(value: number): string {
  return formatEstimate(Math.round(value * 10) / 10);
}

/** `YYYY-MM-DD` as «15.01». */
function shortDate(iso: string): string {
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
}

/**
 * The sprint plan screen (a main-area tab, one per sprint) — one screen for the
 * pre-planning in the middle of the running sprint and the planning itself: the draft
 * is the coming sprint's note, its tasks are those planned into it (`plan_sprint`, else
 * the tracker's sprint; see `sprintPlan.ts`).
 *
 * The header weighs what is taken against the **target** — the participants' SP summed
 * (each one's norm × availability, or the number set for this sprint; see
 * `personPoints`) — with what the team closes and usually takes for reference, and
 * counts the streams that keep their deadline. Left, the project's streams by priority
 * — each with its need against what is taken, a strip of the Gantt around the sprint
 * and its tasks as a graph to take them in from — and, last and folded, the streams
 * whose time has not come, then «Вне стримов» — the sprint's issues in Jira no stream
 * holds, a lane per epic. Right, the team (the days off and on duty, taken against
 * what each can take, a drop assigning), the tail of the running sprint and the
 * sprint's tasks nobody does yet, and the changes the plan makes in Jira. A task changes
 * sprints by being dragged onto a column. Every write is a note's frontmatter (a tracked
 * task's in its `plan_*` drafts) or the sprint's roster; the drafts go to the tracker
 * only from «Отправить в Jira», after a confirmation.
 */
export class SprintPlanView extends ItemView implements StreamsRefreshTarget {
  private sprintPath = "";
  private opened = false;
  private loaded: Loaded | null = null;
  private renderToken = 0;
  /** A redraw waits while a field is typed into; it runs when the field is left. */
  private pending = false;
  /** Streams folded or unfolded by hand (path → folded), over the section's default. */
  private folds = new Map<string, boolean>();
  /** Closes the open warnings popup. */
  private closeWarnings: (() => void) | null = null;
  /** Sections folded down to their heading, as on the Gantt. */
  private sectionFolds = new Set<Section>();
  /** The tasks the screen shows, by path — what a drop finds its task by. */
  private items = new Map<string, PlanTask>();
  /** The pull from Jira started from this screen is running. */
  private jiraSyncing = false;
  /** The sprint's issues in Jira, read once per sprint shown (and on the pull). */
  private outsideRead: OutsideRead | null = null;
  /** The sprint whose issues are being read. */
  private outsideLoading: string | null = null;
  /** «Вне стримов» folded down to its heading. */
  private outsideFolded = false;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: AxoniteProjectsPlugin,
    private readonly registerHost: (host: StreamsRefreshTarget) => () => void,
  ) {
    super(leaf);
    this.navigation = false;
  }

  get sprintNotePath(): string {
    return this.sprintPath;
  }

  getViewType(): string {
    return SPRINT_PLAN_VIEW_TYPE;
  }

  getDisplayText(): string {
    const title =
      this.loaded?.sprint.title ?? this.sprintPath.split("/").pop()?.replace(/\.md$/, "");
    return title ? `План: ${title}` : "План спринта";
  }

  getIcon(): string {
    return SPRINT_PLAN_ICON;
  }

  getState(): Record<string, unknown> {
    return { sprint: this.sprintPath };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const sprint = readSprint(state);
    if (sprint !== this.sprintPath) {
      this.sprintPath = sprint;
      void this.render();
    }
    await super.setState(state, result);
  }

  protected async onOpen(): Promise<void> {
    this.opened = true;
    this.register(this.registerHost(this));
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (oldPath !== this.sprintPath) return;
        this.sprintPath = file.path;
        this.app.workspace.requestSaveLayout();
      }),
    );
    this.contentEl.addEventListener("focusout", () => {
      window.setTimeout(() => {
        if (this.pending && !this.inField()) void this.render();
      }, 0);
    });
    void this.render();
  }

  protected async onClose(): Promise<void> {
    this.opened = false;
  }

  refresh(): void {
    if (this.inField()) {
      this.pending = true;
      return;
    }
    void this.render();
  }

  /** A field has the focus: a redraw would drop what is typed. */
  private inField(): boolean {
    const active = this.contentEl.doc.activeElement;
    return active instanceof HTMLInputElement && this.contentEl.contains(active);
  }

  /** Shows another sprint in the same tab. */
  private showSprint(path: string): void {
    void this.leaf.setViewState({
      type: SPRINT_PLAN_VIEW_TYPE,
      active: true,
      state: { sprint: path } satisfies SprintPlanViewState,
    });
  }

  // --- Reading -----------------------------------------------------------------------

  private async loadPlan(): Promise<Loaded | null> {
    const { projects } = this.plugin.repository.buildTree();
    for (const project of projects) {
      for (const team of project.teams) {
        const sprint = team.sprints.find((item) => item.path === this.sprintPath);
        if (sprint) return this.loadSprint(project, team, sprint);
      }
    }
    return null;
  }

  private async loadSprint(project: Project, team: Team, sprint: Sprint): Promise<Loaded> {
    const { repository } = this.plugin;
    let roster: { participants: SprintParticipant[]; explicit: boolean };
    try {
      roster = await repository.sprintParticipants(project, team, sprint);
    } catch (error) {
      console.error(error);
      roster = { participants: teamParticipants(team, project.persons), explicit: false };
    }
    const today = todayDayIndex();
    let capacity: SprintCapacity | null = null;
    let rate: number | undefined;
    let closes: number | undefined;
    let takes: number | undefined;
    if (sprint.start && sprint.end) {
      const start = dayIndexOf(sprint.start);
      const end = dayIndexOf(sprint.end);
      const schedules: DutyShift[][] = [];
      for (const track of project.periodTracks) {
        if (!track.source || !track.schedule) continue;
        schedules.push(this.plugin.cachedTrackShifts(track));
      }
      capacity = sprintCapacity(
        sprint,
        roster.participants,
        team.dutyLoad,
        dutyDaysByEmail(schedules, start, end),
        project.calendar,
        team.cadence?.days,
      );
      const history = velocityHistory(team.sprints, sprintEnded(sprint, today) ? today : start);
      const velocity = velocityOf(history);
      const commitment = commitmentOf(history);
      // A participant without a norm takes what the team usually takes per person-day.
      rate = commitment ?? velocity?.median;
      if (capacity && velocity) closes = Math.round(capacity.days * velocity.median);
      if (capacity && commitment !== null) takes = Math.round(capacity.days * commitment);
    }
    const capacities = new Map<string, number>();
    for (const team of project.teams) {
      try {
        for (const [path, days] of await this.plugin.sprintCapacityDays(project, team))
          capacities.set(path, days);
      } catch (error) {
        console.error("Axonite Projects: не удалось посчитать ёмкость спринтов", error);
      }
    }
    const persons = new Set(project.persons.map((person) => person.path));
    const projectTasks = project.streams.flatMap((stream) =>
      repository.canHaveTasks(stream.path) ? repository.listStreamTasks(stream.path, persons) : [],
    );
    const { tasks: outside, epics: outsideEpics } = this.outsideTasks(
      project,
      sprint,
      projectTasks,
    );
    const { plan, raw, changes, colors } = this.buildPlan(
      project,
      sprint,
      capacity,
      rate,
      capacities,
      outside,
    );
    const dated = team.sprints.filter((item) => item.start && item.end);
    const index = dated.findIndex((item) => item.path === sprint.path);
    const previous = index > 0 && !sprintEnded(sprint, today) ? dated[index - 1] : undefined;
    const sections = new Map<string, Section>();
    for (const line of plan.streams) {
      const later =
        line.tasks.length === 0 &&
        line.stream.start !== undefined &&
        sprint.end !== undefined &&
        line.stream.start > sprint.end;
      sections.set(line.stream.path, later ? "later" : line.stream.priority);
    }
    return {
      project,
      team,
      sprint,
      dated,
      sprints: project.teams.flatMap((item) => item.sprints),
      capacity,
      participants: roster.participants,
      explicit: roster.explicit,
      plan,
      rate,
      closes,
      takes,
      sections,
      previous,
      raw,
      groupColors: colors,
      changes,
      projectTasks,
      outsideEpics,
    };
  }

  /**
   * The sprint's issues in Jira that no task note of the project stands for (by
   * `tracker_id`) as tasks of the plan (`outsideTask`): the status read through the
   * project's map, the assignee found by `jira_account`, the drafts kept in the
   * plugin's data laid over them. Empty until the issues are read.
   */
  private outsideTasks(
    project: Project,
    sprint: Sprint,
    projectTasks: readonly StreamTask[],
  ): {
    tasks: StreamTask[];
    epics: Map<string, { key: string; title: string; url: string }>;
  } {
    const epics = new Map<string, { key: string; title: string; url: string }>();
    const read = this.outsideRead;
    if (!read || read.sprint !== sprint.path) return { tasks: [], epics };
    const known = new Set(projectTasks.flatMap((task) => task.trackerId ?? []));
    const maps = this.plugin.settings.integrations.jira.statusMaps ?? {};
    const ref = {
      id: read.sprintId ?? sprint.jiraSprint ?? sprint.path,
      name: sprint.title,
      start: sprint.start,
      end: sprint.end,
    };
    const tasks = read.issues
      .filter((issue) => !known.has(issue.id))
      .map((issue) => {
        const account = issue.assignee?.accountId;
        const assignee =
          (account && project.persons.find((person) => person.jiraAccount === account)?.path) ||
          null;
        const task = outsideTask(
          issue,
          mapTrackerStatus(issue.status, maps[issue.projectKey]).status,
          assignee,
          ref,
          this.plugin.outsidePlan(`jira:${issue.id}`),
        );
        if (issue.epic) epics.set(task.path, issue.epic);
        return task;
      });
    return { tasks, epics };
  }

  /**
   * Reads the sprint's issues from Jira (`TasksProvider.fetchSprintTasks`): the sprint's
   * Jira id by `trackerSprintIdOf` — the board's open sprints asked only when neither
   * the note nor a task tells it. Without Jira, or a sprint Jira does not know, the list
   * is empty (an error only when the team has a board to know it by).
   */
  private async loadOutside(loaded: Loaded): Promise<void> {
    const { sprint, team } = loaded;
    if (this.outsideLoading === sprint.path) return;
    const auth = this.plugin.integrationAuth("jira");
    const provider = INTEGRATIONS.jira.tasks;
    if (!auth || !provider) {
      this.outsideRead = { sprint: sprint.path, issues: [] };
      return;
    }
    this.outsideLoading = sprint.path;
    let read: OutsideRead;
    try {
      let id = trackerSprintIdOf(sprint, loaded.projectTasks);
      if (!id && team.jiraBoard) {
        id = trackerSprintIdOf(
          sprint,
          loaded.projectTasks,
          await provider.openSprints(auth, team.jiraBoard),
        );
      }
      if (id) {
        read = {
          sprint: sprint.path,
          sprintId: id,
          issues: await provider.fetchSprintTasks(auth, id),
        };
      } else {
        read = {
          sprint: sprint.path,
          issues: [],
          ...(team.jiraBoard ? { error: `Спринт «${sprint.title}» не найден на доске Jira` } : {}),
        };
      }
    } catch (error) {
      console.error("Axonite Projects: задачи спринта из Jira", error);
      read = {
        sprint: sprint.path,
        issues: [],
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      this.outsideLoading = null;
    }
    this.outsideRead = read;
    if (this.sprintPath === sprint.path) this.refresh();
  }

  private buildPlan(
    project: Project,
    sprint: Sprint,
    capacity: SprintCapacity | null,
    rate: number | undefined,
    /** The teams' person-days by sprint note path — the streams' needs by capacity. */
    capacities: ReadonlyMap<string, number>,
    /** The issues no stream holds, as their drafts leave them unread (see `outsideTask`). */
    outside: readonly StreamTask[],
  ): {
    plan: SprintPlan;
    raw: Map<string, StreamTask>;
    changes: TrackerChangeRow[];
    colors: Map<string, GroupColors>;
  } {
    const { repository } = this.plugin;
    const persons = new Set(project.persons.map((person) => person.path));
    const today = isoOfDayIndex(todayDayIndex());
    const basis = this.plugin.forecastBasisStore.get();
    const sprints = project.teams.flatMap((team) => team.sprints);
    const streams = project.streams
      .filter(
        (stream) =>
          stream.parentPath === null &&
          stream.status !== "canceled" &&
          repository.canHaveTasks(stream.path),
      )
      .map((stream) => {
        // Another team's tasks stay in the lane but count nowhere (see `foreignTasks.ts`).
        const tasks = markForeignTasks(
          repository.listStreamTasks(stream.path, persons),
          project.teams,
          streamEpicOf(stream, project.streams),
        );
        const need =
          sprint.start && sprint.end
            ? streamNeed(
                stream,
                tasks,
                today,
                burndownSprints(tasks, project.teams, capacities),
                basis,
                project.calendar,
                sprint.start,
                sprint.end,
              )
            : { overdue: false, remaining: 0 };
        return { stream, tasks, need };
      })
      .filter(
        ({ stream, tasks }) =>
          tasks.length > 0 && (stream.status !== "done" || tasks.some((t) => t.status !== "done")),
      )
      .sort((a, b) => {
        const ea = a.stream.end ?? "9999";
        const eb = b.stream.end ?? "9999";
        return ea.localeCompare(eb) || a.stream.title.localeCompare(b.stream.title);
      });
    // The plan's drafts of a tracked task's fields (`plan_*`) are what the screen shows
    // and counts; the notes' own values are what a write and the changes compare with.
    const raw = new Map<string, StreamTask>();
    for (const { tasks } of streams) for (const task of tasks) raw.set(task.path, task);
    for (const task of outside) raw.set(task.path, task);
    const changes = projectTrackerChanges(repository, project, new Set(raw.keys()), outside).rows;
    const planned = streams.map((line) => ({ ...line, tasks: line.tasks.map(plannedTask) }));
    return {
      plan: buildSprintPlan(
        sprint,
        planned,
        sprints,
        capacity?.persons ?? [],
        rate,
        today,
        outside.map(plannedTask),
      ),
      raw,
      changes,
      colors: new Map(streams.map(({ stream, tasks }) => [stream.path, groupColors(tasks)])),
    };
  }

  // --- Drawing -----------------------------------------------------------------------

  private async render(): Promise<void> {
    if (!this.opened) return;
    // The popup's triangle is about to be redrawn.
    this.closeWarnings?.();
    const token = ++this.renderToken;
    let loaded: Loaded | null;
    try {
      loaded = this.sprintPath ? await this.loadPlan() : null;
    } catch (error) {
      console.error("Axonite Projects: не удалось собрать план спринта", error);
      loaded = null;
    }
    if (token !== this.renderToken || !this.opened) return;
    this.pending = false;
    this.loaded = loaded;
    const root = this.contentEl;
    const previousBoard = root.querySelector(".axonite-projects-plan-streams");
    const scrollTop = previousBoard?.scrollTop ?? 0;
    const scrollLeft = previousBoard?.scrollLeft ?? 0;
    const scrollRight = root.querySelector(".axonite-projects-plan-side")?.scrollTop ?? 0;
    root.empty();
    root.addClass("axonite-projects-plan");
    this.items.clear();
    (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
    if (!loaded) {
      root.createDiv({ cls: "axonite-projects-plan-empty", text: "Спринт не найден." });
      return;
    }
    for (const line of [...loaded.plan.streams, loaded.plan.outside]) {
      for (const item of [...line.tasks, ...line.backlog]) this.items.set(item.task.path, item);
    }
    this.renderHeader(root, loaded);
    const body = root.createDiv({ cls: "axonite-projects-plan-body" });
    // The frame holds the edge fades, which must not scroll with the board.
    const frame = body.createDiv({ cls: "axonite-projects-plan-frame" });
    const left = frame.createDiv({ cls: "axonite-projects-plan-streams" });
    const side = body.createDiv({ cls: "axonite-projects-plan-side" });
    this.renderBoard(left, loaded);
    this.renderTeam(side, loaded);
    left.scrollTop = scrollTop;
    left.scrollLeft = scrollLeft;
    side.scrollTop = scrollRight;
    left.addEventListener("scroll", () => updateBoardFades(frame, left), { passive: true });
    updateBoardFades(frame, left);
    if (this.outsideRead?.sprint !== loaded.sprint.path) void this.loadOutside(loaded);
  }

  private renderHeader(root: HTMLElement, loaded: Loaded): void {
    const { team, sprint, capacity, plan, dated } = loaded;
    const header = root.createDiv({ cls: "axonite-projects-plan-header" });
    const top = header.createDiv({ cls: "axonite-projects-plan-title" });
    top.createSpan({ cls: "axonite-projects-plan-name", text: `План ${sprint.title}` });
    const nav = top.createDiv({ cls: "axonite-projects-capacity-nav" });
    const index = dated.findIndex((item) => item.path === sprint.path);
    const step = (icon: string, tip: string, target: Sprint | undefined): void => {
      const el = nav.createDiv({ cls: "clickable-icon" });
      setIcon(el, icon);
      if (!target) {
        el.addClass("is-disabled");
        return;
      }
      setTooltip(el, `${tip}: ${target.title}`);
      el.addEventListener("click", () => this.showSprint(target.path));
    };
    step("chevron-left", "Предыдущий спринт", index > 0 ? dated[index - 1] : undefined);
    step("chevron-right", "Следующий спринт", index >= 0 ? dated[index + 1] : undefined);
    top.createSpan({
      cls: "axonite-projects-plan-meta",
      text: capacity
        ? `${team.title} · ${formatSpan(capacity.start, capacity.end)} · ${workdaysPhrase(capacity.workdays)}`
        : `${team.title} · у спринта нет дат`,
    });
    const tools = top.createDiv({ cls: "axonite-projects-plan-tools" });
    this.renderJiraSync(tools, loaded);
    const capacityButton = tools.createDiv({ cls: "clickable-icon" });
    setIcon(capacityButton, "gauge");
    setTooltip(capacityButton, "Капасити, участники и velocity");
    capacityButton.addEventListener("click", () =>
      this.plugin.openSprintCapacity(loaded.project.folder, team.path, sprint.path),
    );
    const noteButton = tools.createDiv({ cls: "clickable-icon" });
    setIcon(noteButton, "file-text");
    setTooltip(noteButton, "Открыть заметку спринта");
    noteButton.addEventListener("click", () => this.openNote(sprint.path));

    // Taken against the target, with what the team closes and takes for reference.
    const summary = header.createDiv({ cls: "axonite-projects-plan-summary" });
    const gauge = summary.createDiv({ cls: "axonite-projects-plan-gauge" });
    this.meter(gauge, plan.taken, plan.target);
    const text = summary.createDiv({ cls: "axonite-projects-plan-summary-text" });
    const taken = text.createSpan({ cls: "axonite-projects-plan-big" });
    taken.setText(`Взято ${sp(plan.taken)}`);
    const of = text.createSpan({ cls: "axonite-projects-plan-target" });
    if (plan.target !== undefined) {
      of.setText(` из ${Math.round(plan.target)} SP`);
      setTooltip(of, "Цель — сумма по людям. Правьте числа людей справа.");
      if (plan.taken > plan.target + 0.5) taken.addClass("is-over");
    } else {
      of.setText(" SP");
      text.createSpan({
        cls: "axonite-projects-plan-muted",
        text: "· задайте нормы людям, чтобы появилась цель",
      });
    }
    if (plan.unestimated > 0) {
      const badge = text.createSpan({
        cls: "axonite-projects-plan-badge",
        text: `+${tasksWord(plan.unestimated)} без оценки`,
      });
      setTooltip(badge, "Задачи без оценки не входят во «взято»");
    }
    const refs: string[] = [];
    if (loaded.closes !== undefined) refs.push(`закрываете ~${loaded.closes}`);
    if (loaded.takes !== undefined) refs.push(`обычно берёте ~${loaded.takes}`);
    if (refs.length > 0) {
      const ref = text.createSpan({ cls: "axonite-projects-plan-muted", text: refs.join(" · ") });
      setTooltip(
        ref,
        "Справочно, по прошлым спринтам с поправкой на доступность: «закрываете» — по done_points, «берёте» — по planned_points из Jira",
      );
    }

    const tracked = plan.streams.filter(
      (line) => loaded.sections.get(line.stream.path) !== "later" && (line.need.need ?? 0) > 0,
    );
    if (tracked.length > 0) {
      const onTime = tracked.filter((line) => this.onTrack(line)).length;
      const pill = summary.createDiv({ cls: "axonite-projects-plan-ontime" });
      pill.createSpan({ text: "Стримы в срок: " });
      pill.createSpan({ cls: "axonite-projects-plan-big", text: `${onTime} из ${tracked.length}` });
      pill.toggleClass("is-short", onTime < tracked.length);
      setTooltip(pill, "Стримы со сроком, которым взято не меньше, чем нужно для темпа к сроку");
    }
  }

  /**
   * The pull from Jira on demand: the tasks of the project's streams linked to epics
   * (sprints, estimates, assignees, statuses) and the team's sprints and velocity. A
   * spinner while it runs, a warning with the last errors, else the last pull's time.
   */
  private renderJiraSync(parent: HTMLElement, loaded: Loaded): void {
    const linked = loaded.project.streams.filter((stream) => stream.trackerParent !== undefined);
    const running =
      this.jiraSyncing || linked.some((stream) => this.plugin.trackerTasksRunning.has(stream.path));
    const states = [
      ...linked.map((stream) => this.plugin.trackerTasksState.get(stream.path)),
      this.plugin.velocityState.get(loaded.team.path),
    ].filter((state) => state !== undefined);
    const errors = states.flatMap((state) => (state.error ? [state.error] : []));
    const times = states.map((state) => state.at.getTime());
    const button = parent.createEl("button", {
      cls: "clickable-icon axonite-projects-tasks-sync axonite-projects-plan-jira",
    });
    button.type = "button";
    button.appendChild(renderIntegrationLogo(INTEGRATIONS.jira.logo));
    const icon = button.createSpan({ cls: "axonite-projects-plan-jira-state" });
    if (running) {
      button.addClass("is-running");
      setIcon(icon, "loader-circle");
      setTooltip(button, "Обновляется из Jira…");
      return;
    }
    const time =
      times.length > 0
        ? new Date(Math.min(...times)).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          })
        : undefined;
    if (errors.length > 0) {
      button.addClass("is-error");
      setIcon(icon, "triangle-alert");
      setTooltip(
        button,
        `Не всё обновилось из Jira:\n${errors.join("\n")}\nНажмите, чтобы повторить`,
      );
    } else {
      setIcon(icon, "refresh-cw");
      setTooltip(
        button,
        `Обновить из Jira: задачи стримов с эпиками, спринты и velocity команды` +
          (time ? `\nОбновлено в ${time}` : ""),
      );
    }
    button.addEventListener("click", () => void this.syncJira(loaded));
  }

  private async syncJira(loaded: Loaded): Promise<void> {
    if (this.jiraSyncing) return;
    this.jiraSyncing = true;
    this.refresh();
    try {
      await Promise.all([
        this.plugin.syncStreamTasks(true, undefined, loaded.project.folder),
        this.plugin.syncVelocity(false, loaded.team.path),
      ]);
      // The sprint's issues are read anew once the pull has made the notes it could.
      this.outsideRead = null;
    } finally {
      this.jiraSyncing = false;
      this.refresh();
    }
  }

  /** The stream gets at least what its deadline needs from this sprint. */
  private onTrack(line: PlanStream): boolean {
    return line.need.need === undefined || line.taken + 0.5 >= line.need.need;
  }

  /** A bar of `value` against `limit` (none — a bar of its own scale); red past the limit. */
  private meter(parent: HTMLElement, value: number, limit: number | undefined): HTMLElement {
    const meter = parent.createDiv({ cls: "axonite-projects-plan-meter" });
    const fill = meter.createDiv({ cls: "axonite-projects-plan-meter-fill" });
    if (limit === undefined || limit <= 0) {
      fill.style.width = value > 0 ? "100%" : "0";
      meter.addClass("is-unknown");
      return meter;
    }
    fill.style.width = `${Math.min(100, (value / limit) * 100)}%`;
    if (value > limit + 0.5) meter.addClass("is-over");
    return meter;
  }

  // --- The board: every stream on the sprints' columns -----------------------------

  /** The streams in their sections' order: by priority, «Ещё не время» last. */
  private orderedLines(loaded: Loaded): { section: Section; lines: PlanStream[] }[] {
    const order: Section[] = [...STREAM_PRIORITIES, "later"];
    return order
      .map((section) => ({
        section,
        lines: loaded.plan.streams.filter(
          (line) => loaded.sections.get(line.stream.path) === section,
        ),
      }))
      .filter(({ lines }) => lines.length > 0);
  }

  /**
   * A lane is folded by hand, else when its stream's time has not come, or when it has
   * nothing in the sprint and needs nothing from it.
   */
  private folded(line: PlanStream, section: Section): boolean {
    const empty = line.tasks.length === 0 && (line.need.need ?? 0) <= 0;
    return this.folds.get(line.stream.path) ?? (section === "later" || empty);
  }

  /**
   * The sprint note a task stands in on the board: its place — except another team's
   * task not planned locally, which stands in the plan team's sprint its own sprint ends
   * in (`ownSprintNoteFor`), the backlog when none.
   */
  private boardPath(item: PlanTask, loaded: Loaded): string | null {
    const { task } = item;
    if (!task.otherTeam || task.planSprint !== undefined) return item.place.path;
    const sprint = task.otherTeam.sprint;
    return sprint ? (ownSprintNoteFor(sprint, loaded.team)?.path ?? null) : null;
  }

  /**
   * The board's groups, left to right: the sprint before the planned one (when a shown
   * task stands in it — its tail), the planned one, the later sprints some shown task is
   * in, and the backlog (no sprint, or an earlier one).
   */
  private boardGroups(loaded: Loaded, items: readonly PlanTask[]): (string | null)[] {
    const { sprint, previous } = loaded;
    const used = new Set(items.map((item) => this.boardPath(item, loaded)));
    const keys: (string | null)[] = [];
    if (previous && used.has(previous.path)) keys.push(previous.path);
    keys.push(sprint.path);
    const later = loaded.sprints
      .filter(
        (item) =>
          used.has(item.path) &&
          item.path !== sprint.path &&
          item.start !== undefined &&
          sprint.start !== undefined &&
          item.start > sprint.start,
      )
      .sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
    keys.push(...later.map((item) => item.path), null);
    return keys;
  }

  private renderBoard(scroll: HTMLElement, loaded: Loaded): void {
    const outsideItems = [...loaded.plan.outside.tasks, ...loaded.plan.outside.backlog];
    if (loaded.plan.streams.length === 0 && outsideItems.length === 0) {
      scroll.createDiv({
        cls: "axonite-projects-plan-empty",
        text: "В проекте нет стримов с задачами.",
      });
      return;
    }
    const sections = this.orderedLines(loaded);
    const open = sections.flatMap(({ section, lines }) =>
      lines.filter((line) => !this.folded(line, section)),
    );
    const itemsOf = (line: PlanStream): PlanTask[] => [...line.tasks, ...line.backlog];
    // «Вне стримов»: a lane per epic, laid out with the streams' (no stored positions).
    const outsideLanes = this.outsideFolded ? [] : this.outsideLanes(loaded, outsideItems);
    const keys = this.boardGroups(loaded, [
      ...open.flatMap(itemsOf),
      ...outsideLanes.flatMap((lane) => lane.items),
    ]);
    const groupOf = (task: StreamTask): string | null => {
      const item = this.items.get(task.path);
      return item ? this.boardPath(item, loaded) : null;
    };
    const layout = layoutSprintBoard(keys, [
      ...open.map((line) => ({
        key: line.stream.path,
        tasks: itemsOf(line).map((item) => item.task),
        positions: new Map(Object.entries(this.plugin.taskPositions(line.stream.path))),
        groupOf,
      })),
      ...outsideLanes.map((lane) => ({
        key: lane.key,
        tasks: lane.items.map((item) => item.task),
        positions: new Map(),
        groupOf,
      })),
    ]);
    const lanes = new Map(layout.lanes.map((lane) => [lane.key, lane]));
    // The columns are the whole board's: one lane with visual groups sets them apart for all.
    const grouped = open.some((line) =>
      itemsOf(line).some((item) => item.task.group !== undefined),
    );
    const gapX = grouped ? GROUPED_COLUMN_GAP : CARD_GAP_X;
    const x = (slot: number): number => BOARD_PAD_X + slot * (CARD_W + gapX);
    const groupLeft = (group: BoardGroup): number => x(group.first) - gapX / 2;
    const groupRight = (group: BoardGroup): number => x(group.first + group.span) - gapX / 2;
    const width = Math.max(
      groupRight(layout.groups[layout.groups.length - 1]) + BOARD_PAD_X / 2,
      MIN_BOARD_WIDTH,
    );
    const sprintOf = new Map(loaded.sprints.map((item) => [item.path, item]));

    const inner = scroll.createDiv({ cls: "axonite-projects-sboard" });
    inner.style.width = `${width}px`;

    // The groups' columns behind everything, the planned sprint's tinted.
    const background = inner.createDiv({ cls: "axonite-projects-sboard-bg" });
    const columns = layout.groups.map((group) => {
      const column = background.createDiv({ cls: "axonite-projects-sboard-column" });
      column.style.left = `${groupLeft(group)}px`;
      column.style.width = `${groupRight(group) - groupLeft(group)}px`;
      column.toggleClass("is-target", group.key === loaded.sprint.path);
      return column;
    });

    // The groups' heads, pinned to the top.
    const points = new Map<string | null, number>();
    for (const item of [...loaded.plan.streams.flatMap(itemsOf), ...outsideItems]) {
      const key = keys.includes(item.place.path) ? item.place.path : null;
      points.set(key, (points.get(key) ?? 0) + (item.task.estimate ?? 0));
    }
    const head = inner.createDiv({ cls: "axonite-projects-sboard-head" });
    for (const group of layout.groups) {
      const cell = head.createDiv({ cls: "axonite-projects-sboard-group" });
      cell.style.left = `${groupLeft(group)}px`;
      cell.style.width = `${groupRight(group) - groupLeft(group)}px`;
      const note = group.key ? sprintOf.get(group.key) : undefined;
      // The label sticks to the board's left edge while its group is scrolled past it.
      const label = cell.createDiv({ cls: "axonite-projects-sboard-group-label" });
      const name = label.createDiv({ cls: "axonite-projects-sboard-group-name" });
      const sub = label.createDiv({ cls: "axonite-projects-sboard-group-sub" });
      if (!note) {
        name.setText("Бэклог");
        sub.setText(`без спринта · ${sp(points.get(null) ?? 0)} SP`);
        continue;
      }
      const span =
        note.start && note.end
          ? formatSpan(dayIndexOf(note.start), dayIndexOf(note.end))
          : "без дат";
      if (note.path === loaded.sprint.path) {
        cell.addClass("is-target");
        name.setText(`${note.title} · планируем`);
        const { taken, target } = loaded.plan;
        sub.setText(
          target !== undefined
            ? `взято ${sp(taken)} / ${Math.round(target)} SP`
            : `взято ${sp(taken)} SP`,
        );
        sub.toggleClass("is-over", target !== undefined && taken > target + 0.5);
        setTooltip(cell, span);
      } else {
        const running = note.start !== undefined && sprintRunning(note, todayDayIndex());
        name.setText(running ? `${note.title} · текущий` : note.title);
        sub.setText(`${span} · ${sp(points.get(note.path) ?? 0)} SP`);
      }
    }

    for (const { section, lines } of sections) {
      // The Gantt's section heading: a grey band with the fold chevron and the title.
      const closed = this.sectionFolds.has(section);
      const { header, caption } = renderGroupHeading(
        inner,
        section === "later" ? "Ещё не время" : STREAM_PRIORITY_LABELS[section],
        closed,
        section === "later"
          ? { id: "clock", color: "var(--text-muted)" }
          : { id: STREAM_PRIORITY_ICONS[section], color: STREAM_PRIORITY_COLORS[section] },
      );
      header.addClass("axonite-projects-sboard-section");
      if (section === "later") {
        caption.createSpan({
          cls: "axonite-projects-plan-muted",
          text: "· стартуют после спринта, брать не обязательно",
        });
      }
      header.addEventListener("click", () => {
        if (closed) this.sectionFolds.delete(section);
        else this.sectionFolds.add(section);
        void this.render();
      });
      if (closed) continue;
      for (const line of lines) {
        this.renderLane(inner, line, loaded, section, lanes.get(line.stream.path), {
          x,
          width,
          keys,
        });
      }
    }
    this.renderOutsideSection(inner, loaded, outsideLanes, lanes, { x, width, keys });

    // A card dropped on a group's column goes into that sprint (or out of every one).
    const groupAt = (clientX: number): number => {
      const offset = clientX - inner.getBoundingClientRect().left;
      return layout.groups.findIndex(
        (group) => offset >= groupLeft(group) && offset < groupRight(group),
      );
    };
    const clear = (): void => columns.forEach((column) => column.removeClass("is-drop-target"));
    inner.addEventListener("dragover", (event) => {
      if (!event.dataTransfer?.types.includes(DRAG_TYPE)) return;
      const index = groupAt(event.clientX);
      clear();
      if (index < 0) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      columns[index].addClass("is-drop-target");
    });
    inner.addEventListener("dragleave", (event) => {
      if (event.relatedTarget instanceof Node && inner.contains(event.relatedTarget)) return;
      clear();
    });
    inner.addEventListener("drop", (event) => {
      clear();
      const path = event.dataTransfer?.getData(DRAG_TYPE);
      const item = path ? this.items.get(path) : undefined;
      const index = groupAt(event.clientX);
      if (!item || index < 0) return;
      event.preventDefault();
      const key = layout.groups[index].key;
      const target = key ? (sprintOf.get(key) ?? null) : null;
      const shown = keys.includes(item.place.path) ? item.place.path : null;
      if (shown === key) return;
      void this.writePlanSprint(item.task.path, planValueFor(item.task, target));
    });
  }

  private renderLane(
    parent: HTMLElement,
    line: PlanStream,
    loaded: Loaded,
    section: Section,
    lane: BoardLane | undefined,
    board: {
      x: (slot: number) => number;
      width: number;
      keys: readonly (string | null)[];
    },
  ): void {
    const { stream, need } = line;
    const later = section === "later";
    const folded = this.folded(line, section);
    const el = parent.createDiv({ cls: "axonite-projects-sboard-lane" });
    el.toggleClass("is-later", later);
    el.toggleClass("is-folded", folded);

    const headRow = el.createDiv({ cls: "axonite-projects-sboard-lane-head" });
    // The Gantt's name cell: the kind stripe, the fold chevron, the priority and status
    // icons, the title with the owner under it; then what the plan adds.
    const head = headRow.createDiv({
      cls: "axonite-projects-gantt-label axonite-projects-sboard-lane-title",
    });
    const kind = stream.kind
      ? loaded.project.kinds.find((item) => item.key === stream.kind)
      : undefined;
    head.style.boxShadow = `inset 5px 0 0 0 ${resolveKindColor(kind?.color)}`;
    head.toggleClass("is-collapsed", folded);
    const chevron = head.createSpan({ cls: "axonite-projects-gantt-row-chevron" });
    setIcon(chevron, "chevron-down");
    setTooltip(chevron, folded ? "Развернуть стрим" : "Свернуть стрим");
    chevron.addEventListener("click", () => {
      this.folds.set(stream.path, !folded);
      void this.render();
    });
    // The priority is the section's, shown on its band — the lane shows the status only.
    const { statusIcon } = renderStreamIcons(head, null, stream.status);
    setTooltip(statusIcon, `Статус: ${STREAM_STATUS_LABELS[stream.status]}`);
    const owner = stream.ownerPath ? this.personName(loaded, stream.ownerPath) : null;
    const { name } = renderStreamName(head, stream.title, owner);
    setTooltip(name, "Открыть задачи стрима");
    name.addEventListener("click", () => void openStreamTasksTab(this.app.workspace, stream.path));
    if (later && stream.start) {
      head.createSpan({
        cls: "axonite-projects-plan-dates",
        text: `старт ${shortDate(stream.start)}`,
      });
    } else if (stream.end) {
      head.createSpan({ cls: "axonite-projects-plan-dates", text: `до ${shortDate(stream.end)}` });
    }
    const people = head.createDiv({ cls: "clickable-icon axonite-projects-plan-performers" });
    setIcon(people, "users");
    const names = stream.performerPaths.map((path) => this.personName(loaded, path));
    setTooltip(
      people,
      names.length > 0 ? `Исполнители: ${names.join(", ")}` : "Исполнители: кто угодно",
    );
    people.toggleClass("is-set", names.length > 0);
    people.addEventListener("click", (event) => this.openPerformersMenu(event, loaded, line));
    const amount = head.createSpan({ cls: "axonite-projects-plan-amount" });
    if (later) {
      amount.setText(`осталось ${sp(need.remaining)} SP`);
    } else {
      if (need.need !== undefined) amount.createSpan({ text: `нужно ${sp(need.need)} · ` });
      amount.createSpan({
        cls: "axonite-projects-plan-amount-taken",
        text: `взято ${sp(line.taken)}`,
      });
      if (line.unestimated > 0) amount.createSpan({ text: ` +${line.unestimated} ?` });
      if (need.need !== undefined && need.need > 0) {
        amount.addClass(this.onTrack(line) ? "is-ok" : "is-short");
      }
      if (need.pace !== undefined) {
        setTooltip(
          amount,
          `Прогнозный темп стрима — ${sp(need.pace)} SP за этот спринт, как в его бёрндауне (с учётом ёмкости спринта)`,
        );
      }
    }
    if (folded) {
      const open = line.backlog.length;
      if (open > 0)
        head.createSpan({ cls: "axonite-projects-plan-muted", text: `· ${tasksWord(open)}` });
    }
    // The stream's warnings behind a triangle: a click shows them in a popup.
    const warnings = later ? [] : this.warningsOf(line, loaded);
    if (warnings.length > 0) {
      const warn = head.createDiv({ cls: "clickable-icon axonite-projects-plan-warn-btn" });
      setIcon(warn, "triangle-alert");
      setTooltip(
        warn,
        warnings.length === 1 ? "Предупреждение" : `Предупреждений: ${warnings.length}`,
      );
      warn.addEventListener("click", (event) => {
        event.stopPropagation();
        this.showWarnings(warn, warnings);
      });
    }

    if (folded) return;

    if (lane && lane.placement.slotOf.size > 0) {
      this.drawLaneGraph(
        el,
        [...line.tasks, ...line.backlog],
        line.tasks,
        lane,
        loaded,
        board,
        loaded.groupColors.get(line.stream.path),
      );
    } else {
      el.createDiv({
        cls: "axonite-projects-sboard-sticky axonite-projects-plan-muted",
        text: "Открытых задач нет.",
      });
    }
  }

  /**
   * A lane's cards and arrows over the board's columns (`drawTaskGraph`): `inSprint` —
   * those standing in the planned sprint; a link from a task outside it is marked.
   */
  private drawLaneGraph(
    el: HTMLElement,
    items: readonly PlanTask[],
    inSprintItems: readonly PlanTask[],
    lane: BoardLane,
    loaded: Loaded,
    board: { x: (slot: number) => number; width: number; keys: readonly (string | null)[] },
    colors?: GroupColors,
  ): void {
    const byPath = new Map(items.map((item) => [item.task.path, item]));
    const inSprint = new Set(inSprintItems.map((item) => item.task.path));
    const waiting = new Set(
      inSprintItems.flatMap((item) =>
        item.waitsFor.map((pred) => `${pred.path}\n${item.task.path}`),
      ),
    );
    // A lane with groups gets wider gaps between its rows — room for the clouds' names —
    // and wider still round the groups.
    const grouped = items.some((item) => item.task.group !== undefined);
    const gapY = grouped ? GROUPED_ROW_GAP : CARD_GAP_Y;
    const top = grouped ? GROUPED_ROW_GAP : BOARD_PAD_Y;
    const tasks = items.map((item) => item.task);
    const shifts = groupRowShifts(tasks, lane.placement);
    const y = (row: number): number => top + row * (CARD_H + gapY) + (shifts[row] ?? 0);
    const graph = el.createDiv({ cls: "axonite-projects-graph-board is-compact" });
    drawTaskGraph(
      graph,
      tasks,
      lane.placement,
      {
        cardWidth: CARD_W,
        cardHeight: CARD_H,
        rowGap: gapY,
        x: board.x,
        y,
        width: board.width,
        height: y(lane.placement.rowCount) - gapY + top,
      },
      {
        groupColors: colors,
        personName: (path) => this.personName(loaded, path),
        markLink: (link) => waiting.has(`${link.from}\n${link.to}`),
        card: (task) => {
          const item = byPath.get(task.path);
          return item ? this.cardHandlers(item, loaded) : {};
        },
        decorate: (card, task) => {
          const item = byPath.get(task.path);
          if (item) this.decorateGraphCard(card, item, inSprint.has(task.path), loaded, board.keys);
        },
      },
    );
  }

  /** What is wrong with a stream's take, in words: deadline, pace, performers. */
  private warningsOf(line: PlanStream, loaded: Loaded): string[] {
    const { stream, need } = line;
    const { sprint } = loaded;
    const out: string[] = [];
    const warn = (text: string): void => {
      out.push(text);
    };
    if (need.overdue) {
      warn(`Срок прошёл — нужен весь остаток, ${sp(need.remaining)} SP`);
    } else if (need.need !== undefined && !this.onTrack(line) && stream.end) {
      if (line.taken <= 0) {
        warn(`Ничего не взято — к ${shortDate(stream.end)} не успеть`);
      } else if (sprint.start && sprint.end) {
        const start = dayIndexOf(sprint.start);
        const length = dayIndexOf(sprint.end) - start + 1;
        const finish = start + Math.ceil(need.remaining / line.taken) * length - 1;
        const late = finish - dayIndexOf(stream.end);
        warn(
          late > 0
            ? `В таком темпе финиш ~${shortDate(isoOfDayIndex(finish))} — позже срока на ${daysWord(late)}`
            : `Взято меньше нужного (${sp(need.need)} SP в этот спринт)`,
        );
      }
    }
    if (line.short && line.performersPoints !== undefined) {
      warn(
        `Исполнители могут взять ~${sp(line.performersPoints)} SP, а нужно ${sp(need.need ?? 0)}`,
      );
    }
    return out;
  }
  /** The stream's warnings in a popup under its triangle; a second click closes it. */
  private showWarnings(anchor: HTMLElement, warnings: readonly string[]): void {
    if (this.closeWarnings) {
      this.closeWarnings();
      return;
    }
    const popup = document.body.createDiv({ cls: "axonite-projects-plan-warn-popup" });
    for (const text of warnings) {
      const row = popup.createDiv({ cls: "axonite-projects-plan-warn" });
      setIcon(row.createSpan(), "triangle-alert");
      row.createSpan({ text });
    }
    this.closeWarnings = attachFilterPopup(popup, anchor, () => {
      this.closeWarnings = null;
    });
  }

  /**
   * What a board card's chips do: the status and assignee menus, the estimate's field,
   * «open». A tracked task's too — written as the plan's drafts (see {@link writeStatus}).
   */
  private cardHandlers(item: PlanTask, loaded: Loaded): Partial<TaskCardOptions> {
    const { task } = item;
    return {
      trackerEditable: true,
      onOpen: () => this.openNote(task.path),
      onStatus: (event) => {
        const menu = new Menu();
        for (const status of TASK_STATUSES) {
          menu.addItem((menuItem) => {
            menuItem
              .setTitle(TASK_STATUS_LABELS[status])
              .setIcon(TASK_STATUS_ICONS[status])
              .setChecked(status === task.status)
              .onClick(() => {
                if (status !== task.status) void this.writeStatus(task.path, status);
              });
            tintMenuIcon(menuItem, TASK_STATUS_COLORS[status]);
          });
        }
        menu.showAtMouseEvent(event);
      },
      onEstimate: (chip) =>
        this.editNumber(chip, task.estimate, "SP", (value) => this.writeEstimate(task.path, value)),
      onAssignee: (event) => {
        const menu = new Menu();
        this.fillAssigneeMenu(menu, item, loaded);
        menu.showAtMouseEvent(event);
      },
    };
  }

  private decorateGraphCard(
    card: HTMLElement,
    item: PlanTask,
    inSprint: boolean,
    loaded: Loaded,
    shown: readonly (string | null)[],
  ): void {
    const { task } = item;
    card.addClass(inSprint ? "is-taken" : "is-outside");
    this.draggable(card, task.path);
    card.addEventListener("dblclick", () => this.openNote(task.path));
    card.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.openTaskMenu(event, item, loaded, inSprint);
    });
    const marks = taskGraphMarks(card);
    if (item.waitsFor.length > 0) {
      const warn = marks.createSpan({ cls: "axonite-projects-plan-task-warn" });
      setIcon(warn, "hourglass");
      setTooltip(warn, this.waitsText(item));
    }
    const changes = loaded.changes.find((row) => row.task.path === task.path)?.changes;
    if (changes) {
      const star = marks.createSpan({ cls: "axonite-projects-plan-star", text: "*" });
      setTooltip(star, changesTooltip(changes));
    }
    renderForeignMark(card, task);
    // A sprint the board has no column for (an earlier one, standing in the backlog).
    if (!inSprint && !task.otherTeam && item.place.name && !shown.includes(item.place.path)) {
      const tag = marks.createSpan({ cls: "axonite-projects-plan-tag", text: item.place.name });
      setTooltip(tag, item.place.local ? "Запланирована в этот спринт" : "Спринт в Jira");
    }
  }

  /** «Ждёт задачи вне спринта: …» for a task's {@link PlanTask.waitsFor}. */
  private waitsText(item: PlanTask): string {
    return [
      "Ждёт задачи вне спринта:",
      ...item.waitsFor.map(
        (pred) => `${pred.trackerKey ? `${pred.trackerKey} ` : ""}${pred.title}`,
      ),
    ].join("\n");
  }

  // --- The team ------------------------------------------------------------------------

  private renderTeam(parent: HTMLElement, loaded: Loaded): void {
    const block = parent.createDiv({ cls: "axonite-projects-plan-block" });
    const head = block.createDiv({ cls: "axonite-projects-plan-block-head" });
    head.createSpan({ cls: "axonite-projects-plan-block-title", text: "Команда" });
    // Who can take nothing this sprint and has nothing in it is left out.
    const persons = loaded.plan.persons.filter(
      (person) =>
        person.points === undefined ||
        Math.round(person.points * 10) > 0 ||
        person.taken > 0 ||
        person.unestimated > 0,
    );
    if (persons.length === 0) {
      block.createDiv({ cls: "axonite-projects-plan-muted", text: "В спринте нет участников." });
    }
    for (const person of persons) this.renderPerson(block, person, loaded);
    this.renderCapacity(parent, persons, loaded);
    this.renderChanges(parent, loaded);
  }

  /**
   * The sprint's capacity summed over the participants the team block shows: the
   * sprint's workdays, the person-hours left after absences, duty and shares
   * (`PersonCapacity.days × HOURS_PER_DAY`), and the SP they can take (`PlanPerson.points`
   * — the sprint's number, else the norm × availability, else the team's rate).
   */
  private renderCapacity(parent: HTMLElement, persons: PlanPerson[], loaded: Loaded): void {
    const block = parent.createDiv({
      cls: "axonite-projects-plan-block axonite-projects-plan-capacity",
    });
    const head = block.createDiv({ cls: "axonite-projects-plan-block-head" });
    head.createSpan({ cls: "axonite-projects-plan-block-title", text: "Ёмкость" });
    const capacity = loaded.capacity;
    if (!capacity) {
      block.createDiv({ cls: "axonite-projects-plan-muted", text: "У спринта нет дат." });
      return;
    }
    const lines = persons.map((person) => person.capacity);
    const days = lines.reduce((sum, line) => sum + line.days, 0);
    const nominal = lines.reduce((sum, line) => sum + line.workdays, 0);
    const absence = lines.reduce((sum, line) => sum + line.absenceDays, 0);
    const duty = lines.reduce((sum, line) => sum + line.dutyLoss, 0);
    const known = persons.filter((person) => person.points !== undefined);
    const points = known.reduce((sum, person) => sum + (person.points ?? 0), 0);
    const unknown = persons.length - known.length;
    head.createSpan({
      cls: "axonite-projects-plan-muted",
      text: persons.length > 0 ? `${persons.length} чел.` : "",
    });
    const stats = block.createDiv({ cls: "axonite-projects-plan-capacity-stats" });
    const stat = (value: string, label: string, tip: string): void => {
      const el = stats.createDiv({ cls: "axonite-projects-plan-capacity-stat" });
      el.createDiv({ cls: "axonite-projects-plan-capacity-value", text: value });
      el.createDiv({ cls: "axonite-projects-plan-capacity-label", text: label });
      setTooltip(el, tip);
    };
    stat(
      String(capacity.workdays),
      "рабочих дней",
      `${formatSpan(capacity.start, capacity.end)} — ${workdaysPhrase(capacity.workdays)} по календарю проекта`,
    );
    const lost: string[] = [];
    if (absence > 0) lost.push(`отсутствия ${formatAmount(absence)} чел-дн`);
    if (duty > 0) lost.push(`дежурства ${formatAmount(duty)} чел-дн`);
    const shares = nominal - absence - duty - days;
    if (shares > 0.05) lost.push(`доли ${formatAmount(shares)} чел-дн`);
    stat(
      formatAmount(days * HOURS_PER_DAY),
      "человеко-часов",
      [
        `${formatAmount(days)} чел-дн × ${HOURS_PER_DAY} ч`,
        `Из ${formatAmount(nominal)} чел-дн (${lines.length} × ${capacity.workdays})`,
        ...(lost.length > 0 ? [`Минус: ${lost.join(", ")}`] : []),
      ].join("\n"),
    );
    stat(
      known.length > 0 ? `${unknown > 0 ? "≥" : ""}${sp(points)}` : "?",
      "сторипоинтов",
      [
        "Сумма «может» участников: число на спринт, иначе норма × доступность, иначе ставка команды",
        ...(unknown > 0 ? [`Неизвестно у ${unknown} чел. — нет нормы и ставки команды`] : []),
      ].join("\n"),
    );
  }

  /**
   * The lanes of «Вне стримов»: one per epic, in the order of their first issue, «Без
   * эпика» last. Their key is `outside:<epic key>` (`outside:` for none).
   */
  private outsideLanes(
    loaded: Loaded,
    items: readonly PlanTask[],
  ): { key: string; epic?: { key: string; title: string; url: string }; items: PlanTask[] }[] {
    const lanes = new Map<
      string,
      { key: string; epic?: { key: string; title: string; url: string }; items: PlanTask[] }
    >();
    for (const item of items) {
      const epic = loaded.outsideEpics.get(item.task.path);
      const key = `outside:${epic?.key ?? ""}`;
      const lane = lanes.get(key) ?? { key, epic, items: [] };
      lane.items.push(item);
      lanes.set(key, lane);
    }
    return [...lanes.values()].sort((a, b) => (a.epic ? 0 : 1) - (b.epic ? 0 : 1));
  }

  /**
   * «Вне стримов», the board's last section: the sprint's issues in Jira that no stream
   * holds, a lane per epic («Без эпика» last), their cards like the streams' — dragged
   * between the sprints, their status, estimate and assignee changed as drafts for Jira
   * (kept in the plugin's data, `outsidePlans`). Those in the sprint are counted in what
   * is taken (the header's and the people's). An epic linked to no stream offers
   * «Привязать к стриму» (a stream without an epic, or a new one named after it): the
   * pull then makes its notes, and they leave the section. Shown while it has
   * something, or the issues could not be read.
   */
  private renderOutsideSection(
    parent: HTMLElement,
    loaded: Loaded,
    outsideLanes: ReturnType<SprintPlanView["outsideLanes"]>,
    lanes: ReadonlyMap<string, BoardLane>,
    board: { x: (slot: number) => number; width: number; keys: readonly (string | null)[] },
  ): void {
    const { outside } = loaded.plan;
    const count = outside.tasks.length + outside.backlog.length;
    const error =
      this.outsideRead?.sprint === loaded.sprint.path ? this.outsideRead.error : undefined;
    if (count === 0 && !error) return;
    const closed = this.outsideFolded;
    const { header, caption } = renderGroupHeading(parent, "Вне стримов", closed, {
      id: "inbox",
      color: "var(--text-muted)",
    });
    header.addClass("axonite-projects-sboard-section");
    caption.createSpan({
      cls: "axonite-projects-plan-muted",
      text:
        count > 0
          ? `· в спринте в Jira, но ни в одном стриме · взято ${sp(outside.taken)} SP`
          : "· задачи спринта из Jira не прочитались",
    });
    setTooltip(
      header,
      "Задачи спринта в Jira, которых нет ни в одном стриме: эпик не привязан к стриму или его нет. Взятые в спринт входят во «взято».",
    );
    header.addEventListener("click", () => {
      this.outsideFolded = !closed;
      void this.render();
    });
    if (closed) return;
    if (error) {
      parent.createDiv({
        cls: "axonite-projects-sboard-sticky axonite-projects-plan-outside-error",
        text: error,
      });
    }
    const inSprint = new Set(outside.tasks.map((item) => item.task.path));
    for (const { key, epic, items } of outsideLanes) {
      const el = parent.createDiv({ cls: "axonite-projects-sboard-lane is-off-streams" });
      const headRow = el.createDiv({ cls: "axonite-projects-sboard-lane-head" });
      const head = headRow.createDiv({
        cls: "axonite-projects-gantt-label axonite-projects-sboard-lane-title",
      });
      const name = head.createDiv({ cls: "axonite-projects-plan-outside-name" });
      if (epic) {
        name.createEl("a", {
          cls: "axonite-projects-plan-outside-key",
          text: epic.key,
          href: epic.url,
        });
        name.createSpan({ cls: "axonite-projects-plan-outside-epic", text: epic.title });
      } else {
        const none = name.createSpan({
          cls: "axonite-projects-plan-outside-epic is-none",
          text: "Без эпика",
        });
        setTooltip(
          none,
          "Чтобы задача попала в стрим, укажите ей в Jira эпик, привязанный к стриму",
        );
      }
      const taken = items.filter((item) => inSprint.has(item.task.path));
      const points = taken.reduce((sum, item) => sum + (item.task.estimate ?? 0), 0);
      const unestimated = taken.filter((item) => item.task.estimate === undefined).length;
      head.createSpan({
        cls: "axonite-projects-plan-amount",
        text: `взято ${sp(points)}${unestimated > 0 ? ` +${unestimated} ?` : ""}`,
      });
      if (epic) {
        const stream = loaded.project.streams.find((each) => each.trackerParent === epic.key);
        if (stream) {
          const where = head.createSpan({
            cls: "axonite-projects-plan-muted",
            text: `→ ${stream.title}`,
          });
          setTooltip(
            where,
            `Эпик уже в стриме «${stream.title}» — задачи появятся там после обновления из Jira`,
          );
        } else {
          const link = head.createDiv({
            cls: "clickable-icon axonite-projects-plan-outside-link",
          });
          setIcon(link, "link");
          setTooltip(link, "Привязать эпик к стриму");
          link.addEventListener("click", (event) => this.openEpicLinkMenu(event, epic, loaded));
        }
      }
      const lane = lanes.get(key);
      if (lane && lane.placement.slotOf.size > 0) {
        this.drawLaneGraph(el, items, taken, lane, loaded, board);
      }
    }
  }

  /** «Привязать к стриму»: the project's streams without an epic, and a new one named after it. */
  private openEpicLinkMenu(
    event: MouseEvent,
    epic: { key: string; title: string },
    loaded: Loaded,
  ): void {
    const { repository } = this.plugin;
    const menu = new Menu();
    const streams = loaded.project.streams
      .filter(
        (stream) =>
          stream.parentPath === null &&
          stream.trackerParent === undefined &&
          stream.status !== "done" &&
          stream.status !== "canceled" &&
          repository.canHaveTasks(stream.path),
      )
      .sort((a, b) => a.title.localeCompare(b.title));
    for (const stream of streams) {
      menu.addItem((item) =>
        item
          .setTitle(stream.title)
          .setIcon("folder-kanban")
          .onClick(() => void this.plugin.linkStreamEpic(stream.path, epic.key)),
      );
    }
    if (streams.length > 0) menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle(`Новый стрим «${epic.title}»`)
        .setIcon("plus")
        .onClick(async () => {
          try {
            const file = await repository.createStream(loaded.project, epic.title);
            await this.plugin.linkStreamEpic(file.path, epic.key);
          } catch (error) {
            console.error(error);
            new Notice(`Axonite Projects: не удалось создать стрим. ${String(error)}`);
          }
        }),
    );
    menu.showAtMouseEvent(event);
  }

  /**
   * The shown streams' changes for Jira (`projectTrackerChanges`), whichever screen
   * made them: a line's «↶» takes back that change, a task's — all of its, the head's
   * button opens the list to send after a confirmation (`JiraPushModal`).
   */
  private renderChanges(parent: HTMLElement, loaded: Loaded): void {
    const block = parent.createDiv({
      cls: "axonite-projects-plan-block axonite-projects-plan-changes",
    });
    const head = block.createDiv({ cls: "axonite-projects-plan-block-head" });
    const title = head.createSpan({ cls: "axonite-projects-plan-block-title" });
    title.createSpan({ cls: "axonite-projects-plan-star", text: "*" });
    title.createSpan({ text: " Изменения в Jira" });
    const { changes } = loaded;
    if (changes.length > 0) {
      head.createSpan({ cls: "axonite-projects-plan-muted", text: tasksWord(changes.length) });
      const send = head.createDiv({ cls: "clickable-icon axonite-projects-plan-changes-send" });
      setIcon(send, "upload");
      setTooltip(send, "Отправить в Jira — с подтверждением");
      send.addEventListener("click", () =>
        new JiraPushModal(
          this.plugin,
          loaded.project,
          loaded.sprint.title,
          changes,
          [...loaded.projectTasks, ...loaded.raw.values()],
          () => {
            // The sprint's issues are read anew: the sent ones may have left it.
            this.outsideRead = null;
            this.refresh();
          },
        ).open(),
      );
    } else {
      block.createDiv({
        cls: "axonite-projects-plan-muted",
        text: "Нет. Новые задачи стримов с эпиком и изменения задач из Jira — отсюда и с экранов задач — соберутся в этот список.",
      });
      return;
    }
    for (const row of changes) {
      const el = block.createDiv({ cls: "axonite-projects-plan-change" });
      const top = el.createDiv({ cls: "axonite-projects-plan-change-top" });
      if (row.task.trackerKey) {
        const key = top.createEl("a", {
          cls: "axonite-projects-plan-change-key",
          text: row.task.trackerKey,
          href: row.task.trackerUrl ?? "#",
        });
        if (!row.task.trackerUrl) key.addEventListener("click", (event) => event.preventDefault());
      }
      const name = top.createSpan({
        cls: "axonite-projects-plan-change-title",
        text: row.task.title,
      });
      setTooltip(
        name,
        row.stream ? `${row.stream.title}\nОткрыть заметку` : "Вне стримов\nОткрыть в Jira",
      );
      name.addEventListener("click", () => this.openNote(row.task.path));
      if (row.changes.length > 1) {
        renderRevert(top, "Отменить все изменения задачи", () => void this.discard(row, null));
      }
      for (const change of row.changes) {
        const line = el.createDiv({ cls: "axonite-projects-plan-change-line" });
        renderTrackerChange(line, change);
        setTooltip(line, trackerChangeText(change), { delay: 600 });
        renderRevert(line, revertTooltip(change), () => void this.discard(row, [change]));
      }
    }
  }

  private renderPerson(parent: HTMLElement, person: PlanPerson, loaded: Loaded): void {
    const line = person.capacity;
    const row = parent.createDiv({ cls: "axonite-projects-plan-person" });
    this.dropZone(row, (item) => this.takeIn(item, loaded.sprint, line.person.path));
    const top = row.createDiv({ cls: "axonite-projects-plan-person-top" });
    const name = top.createSpan({
      cls: "axonite-projects-plan-person-name",
      text: line.person.title,
    });
    if (line.guest) name.createSpan({ cls: "axonite-projects-capacity-guest", text: "гость" });
    const capacity = loaded.capacity;
    if (capacity) {
      renderSprintDays(top, {
        start: capacity.start,
        end: capacity.end,
        absent: line.absent,
        duty: line.duty,
        calendar: loaded.project.calendar,
      });
    } else top.createSpan({ cls: "axonite-projects-plan-days" });
    this.meter(row, person.taken, person.points);
    // Under the days and the meter: the notes (share, unestimated) left, «взято / может» right.
    const bottom = row.createDiv({ cls: "axonite-projects-plan-person-bottom" });
    const notes: string[] = [];
    if (line.share < 1) notes.push(`доля ${Math.round(line.share * 100)}%`);
    if (person.unestimated > 0) notes.push(`+${tasksWord(person.unestimated)} без оценки`);
    bottom.createSpan({ cls: "axonite-projects-plan-person-notes", text: notes.join(" · ") });
    const amount = bottom.createSpan({ cls: "axonite-projects-plan-person-amount" });
    const over = person.points !== undefined && person.taken > person.points + 0.5;
    amount.toggleClass("is-over", over);
    const taken = amount.createSpan({ text: `${sp(person.taken)} / ` });
    setTooltip(taken, "Взято в спринт, SP");
    const can = amount.createSpan({ cls: "axonite-projects-plan-can" });
    can.setText(
      person.points === undefined
        ? "?"
        : `${person.source === "team" ? "~" : ""}${sp(Math.round(person.points * 10) / 10)}`,
    );
    can.toggleClass("is-override", person.source === "sprint");
    setTooltip(can, this.pointsTooltip(person, loaded));
    can.addEventListener("click", (event) => {
      event.stopPropagation();
      this.editNumber(
        can,
        person.source === "sprint" ? person.points : undefined,
        person.normPoints !== undefined
          ? sp(Math.round(person.normPoints * 10) / 10)
          : person.points !== undefined
            ? sp(Math.round(person.points))
            : "SP",
        (value) =>
          this.plugin.repository.setSprintPersonPoints(
            loaded.sprint.path,
            loaded.participants,
            line.person,
            value,
          ),
      );
    });
    name.addEventListener("click", (event) => this.openPersonMenu(event, person, can, loaded));
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.openPersonMenu(event, person, can, loaded);
    });
  }

  /** How a participant's «может» is made up, in words. */
  private pointsTooltip(person: PlanPerson, loaded: Loaded): string {
    const line = person.capacity;
    const parts: string[] = [];
    if (person.source) parts.push(POINTS_SOURCE_TEXT[person.source]);
    const norm = line.person.sprintPoints;
    const available = line.fullWorkdays > 0 ? line.days / line.fullWorkdays : 0;
    if (norm !== undefined) {
      parts.push(`Норма ${sp(norm)} SP за спринт × доступность ${Math.round(available * 100)}%`);
    } else {
      const suggested = suggestedNorm(line.fullWorkdays, loaded.rate);
      parts.push(
        suggested !== undefined
          ? `Нормы нет — по ставке команды это ~${suggested} SP за спринт`
          : "Нормы нет, ставки команды ещё нет",
      );
    }
    const lost: string[] = [];
    const holidays = line.fullWorkdays - line.workdays;
    if (holidays > 0) lost.push(`праздники ${daysWord(holidays)}`);
    if (line.absenceDays > 0) lost.push(`отсутствие ${daysWord(line.absenceDays)}`);
    if (line.dutyDays > 0)
      lost.push(`дежурство ${daysWord(line.dutyDays)} × ${formatAmount(loaded.team.dutyLoad)}`);
    if (line.share < 1) lost.push(`доля ${Math.round(line.share * 100)}%`);
    if (lost.length > 0) parts.push(`Минус: ${lost.join(", ")}`);
    parts.push(`${formatAmount(line.days)} чел-дн из ${line.fullWorkdays}`);
    parts.push("Клик — задать число на этот спринт, меню имени — норма");
    return parts.join("\n");
  }

  private openPersonMenu(
    event: MouseEvent,
    person: PlanPerson,
    can: HTMLElement,
    loaded: Loaded,
  ): void {
    const line = person.capacity;
    const norm = line.person.sprintPoints;
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle(norm !== undefined ? `Норма: ${sp(norm)} SP за спринт…` : "Задать норму…")
        .setIcon("gauge")
        .onClick(() =>
          // After the menu has closed and given the focus back, or the field would lose it at once.
          window.setTimeout(
            () =>
              this.editNumber(
                can,
                norm,
                ((suggested) => (suggested !== undefined ? `норма ~${suggested}` : "норма"))(
                  suggestedNorm(line.fullWorkdays, loaded.rate),
                ),
                (value) => this.plugin.repository.setPersonSprintPoints(line.person.path, value),
              ),
            50,
          ),
        ),
    );
    if (person.source === "sprint") {
      menu.addItem((item) =>
        item
          .setTitle("Вернуть норму на этот спринт")
          .setIcon("rotate-ccw")
          .onClick(
            () =>
              void this.plugin.repository.setSprintPersonPoints(
                loaded.sprint.path,
                loaded.participants,
                line.person,
                null,
              ),
          ),
      );
    }
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Открыть заметку")
        .setIcon("file-text")
        .onClick(() => this.openNote(line.person.path)),
    );
    menu.showAtMouseEvent(event);
  }

  /**
   * A number edited in place (`editNumberInPlace`): Enter or leaving the field writes
   * through `save` (blank — `null`), Esc gives up; the screen redraws once it is closed.
   */
  private editNumber(
    target: HTMLElement,
    value: number | undefined,
    placeholder: string,
    save: (value: number | null) => Promise<void>,
  ): void {
    editNumberInPlace({
      target,
      value,
      placeholder,
      allowEmpty: true,
      onSave: save,
      onClose: () => void this.render(),
    });
  }

  /** A task's context menu: its note, its Jira page, in / out of the sprint, the assignee. */
  private openTaskMenu(event: MouseEvent, item: PlanTask, loaded: Loaded, inSprint: boolean): void {
    const { task } = item;
    const menu = new Menu();
    menu.addItem((menuItem) =>
      inSprint
        ? menuItem
            .setTitle("Убрать из спринта")
            .setIcon("x")
            .onClick(() => void this.takeOut(item, loaded.sprint))
        : menuItem
            .setTitle(`Взять в ${loaded.sprint.title}`)
            .setIcon("plus")
            .onClick(() => void this.takeIn(item, loaded.sprint)),
    );
    menu.addItem((menuItem) => {
      menuItem.setTitle("Исполнитель").setIcon("user");
      const submenu = (menuItem as unknown as { setSubmenu: () => Menu }).setSubmenu();
      this.fillAssigneeMenu(submenu, item, loaded);
    });
    menu.addSeparator();
    if (!isOutsidePath(task.path)) {
      menu.addItem((menuItem) =>
        menuItem
          .setTitle("Открыть заметку")
          .setIcon("file-text")
          .onClick(() => this.openNote(task.path)),
      );
    }
    if (task.trackerUrl) {
      menu.addItem((menuItem) =>
        menuItem
          .setTitle("Открыть в Jira")
          .setIcon("external-link")
          .onClick(() => window.open(task.trackerUrl, "_blank")),
      );
    }
    const row = loaded.changes.find((each) => each.task.path === task.path);
    if (row) {
      const creation = isCreation(row.changes);
      menu.addItem((menuItem) =>
        menuItem
          .setTitle(creation ? "Не отправлять в Jira" : "Отменить изменения для Jira")
          .setIcon(creation ? "cloud-off" : "undo-2")
          .onClick(() => void this.discard(row, null)),
      );
    }
    if (item.place.local && !isTrackerTask(task)) {
      menu.addItem((menuItem) =>
        menuItem
          .setTitle("Сбросить план")
          .setIcon("rotate-ccw")
          .onClick(() => void this.writePlanSprint(task.path, null)),
      );
    }
    menu.showAtMouseEvent(event);
  }

  /** The persons to assign the task to: the stream's performers and the sprint's first. */
  private fillAssigneeMenu(menu: Menu, item: PlanTask, loaded: Loaded): void {
    const { task, stream } = item;
    const participants = new Set(loaded.capacity?.persons.map((line) => line.person.path) ?? []);
    const performers = stream?.performerPaths ?? [];
    const rank = (path: string): number =>
      (performers.length === 0 || performers.includes(path) ? 0 : 2) +
      (participants.has(path) ? 0 : 1);
    const ordered = [...loaded.project.persons].sort(
      (a, b) => rank(a.path) - rank(b.path) || a.title.localeCompare(b.title),
    );
    for (const person of ordered) {
      const performer = performers.length === 0 || performers.includes(person.path);
      menu.addItem((menuItem) => {
        menuItem
          .setTitle(person.title + (participants.has(person.path) ? "" : " (не в спринте)"))
          .setChecked(task.assigneePath === person.path)
          .onClick(() => void this.writeAssignee(task.path, person.path));
        if (!performer) menuItem.setIcon("triangle-alert");
      });
    }
    if (task.assigneePath) {
      menu.addSeparator();
      menu.addItem((menuItem) =>
        menuItem
          .setTitle("Снять исполнителя")
          .setIcon("user-x")
          .onClick(() => void this.writeAssignee(task.path, null)),
      );
    }
  }

  private openPerformersMenu(event: MouseEvent, loaded: Loaded, line: PlanStream): void {
    const { stream } = line;
    const menu = new Menu();
    menu.addItem((menuItem) => menuItem.setTitle("Кто может делать стрим").setIsLabel(true));
    for (const person of loaded.project.persons) {
      const on = stream.performerPaths.includes(person.path);
      menu.addItem((menuItem) =>
        menuItem
          .setTitle(person.title)
          .setChecked(on)
          .onClick(() => {
            const next = on
              ? stream.performerPaths.filter((path) => path !== person.path)
              : [...stream.performerPaths, person.path];
            void this.plugin.repository.setStreamPerformers(stream.path, next);
          }),
      );
    }
    if (stream.performerPaths.length > 0) {
      menu.addSeparator();
      menu.addItem((menuItem) =>
        menuItem
          .setTitle("Кто угодно")
          .setIcon("users")
          .onClick(() => void this.plugin.repository.setStreamPerformers(stream.path, [])),
      );
    }
    menu.showAtMouseEvent(event);
  }

  // --- Writes ----------------------------------------------------------------------------

  /** Makes `el` a drag source of the task at `path`. */
  private draggable(el: HTMLElement, path: string): void {
    el.draggable = true;
    el.addEventListener("dragstart", (event) => {
      event.dataTransfer?.setData(DRAG_TYPE, path);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      el.addClass("is-dragging");
    });
    el.addEventListener("dragend", () => el.removeClass("is-dragging"));
  }

  /** Makes `el` take dropped tasks: `onDrop` gets the task dragged from this screen. */
  private dropZone(el: HTMLElement, onDrop: (item: PlanTask) => void | Promise<void>): void {
    el.addEventListener("dragover", (event) => {
      if (!event.dataTransfer?.types.includes(DRAG_TYPE)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "move";
      el.addClass("is-drop-target");
    });
    el.addEventListener("dragleave", (event) => {
      if (event.relatedTarget instanceof Node && el.contains(event.relatedTarget)) return;
      el.removeClass("is-drop-target");
    });
    el.addEventListener("drop", (event) => {
      el.removeClass("is-drop-target");
      const path = event.dataTransfer?.getData(DRAG_TYPE);
      const item = path ? this.items.get(path) : undefined;
      if (!item) return;
      event.preventDefault();
      event.stopPropagation();
      void onDrop(item);
    });
  }

  /**
   * Puts the task into `sprint`; with `assignee` (a person's path, or `null` for nobody)
   * also assigns it — a tracked task in the plan's draft (see {@link writeAssignee}).
   */
  private async takeIn(item: PlanTask, sprint: Sprint, assignee?: string | null): Promise<void> {
    const { task } = item;
    if (item.place.path !== sprint.path) {
      await this.writePlanSprint(task.path, planValueFor(task, sprint));
    }
    if (assignee === undefined || assignee === task.assigneePath) return;
    await this.writeAssignee(task.path, assignee);
  }

  private async takeOut(item: PlanTask, sprint: Sprint): Promise<void> {
    if (item.place.path !== sprint.path) return;
    await this.writePlanSprint(item.task.path, planValueFor(item.task, null));
  }

  /**
   * Writes the task's planned sprint — a note's `plan_sprint`, an issue's no stream holds
   * into the plugin's data (see `OutsidePlan`).
   */
  private async writePlanSprint(
    path: string,
    value: string | typeof PLAN_SPRINT_NONE | null,
  ): Promise<void> {
    if (isOutsidePath(path)) await this.plugin.setOutsidePlan(path, "sprint", value);
    else await this.plugin.repository.setTaskPlanSprint(path, value);
  }

  /** Takes back `changes` of a task for Jira (`null` — every one). */
  private async discard(
    row: TrackerChangeRow,
    changes: readonly TrackerChange[] | null,
  ): Promise<void> {
    try {
      await this.plugin.discardTrackerChanges(row, changes);
    } catch (error) {
      console.error("Axonite Projects: не удалось отменить изменение", error);
      new Notice("Axonite Projects: не удалось отменить изменение. Подробности в консоли.");
    }
  }

  /** The task as its note holds it — what a plan's draft is weighed against. */
  private rawTask(path: string): StreamTask | undefined {
    return this.loaded?.raw.get(path);
  }

  /**
   * Sets the task's status: a local task's own, a tracked task's in its `plan_status`
   * — a change to make in Jira, dropped when it says what Jira says.
   */
  private async writeStatus(path: string, status: TaskStatus): Promise<void> {
    const raw = this.rawTask(path);
    if (raw && isOutsidePath(path)) {
      await this.plugin.setOutsidePlan(path, "status", planStatusFor(raw, status));
    } else if (raw) await writeTaskStatus(this.plugin.repository, raw, status);
  }

  /** Sets the task's estimate — a tracked task's in its `plan_estimate` (see {@link writeStatus}). */
  private async writeEstimate(path: string, value: number | null): Promise<void> {
    const raw = this.rawTask(path);
    if (raw && isOutsidePath(path)) {
      await this.plugin.setOutsidePlan(path, "estimate", planEstimateFor(raw, value));
    } else if (raw) await writeTaskEstimate(this.plugin.repository, raw, value);
  }

  /** Sets the task's assignee — a tracked task's in its `plan_assignee` (see {@link writeStatus}). */
  private async writeAssignee(path: string, personPath: string | null): Promise<void> {
    const raw = this.rawTask(path);
    if (raw && isOutsidePath(path)) {
      await this.plugin.setOutsidePlan(path, "assignee", planAssigneeFor(raw, personPath));
    } else if (raw) await writeTaskAssignee(this.plugin.repository, raw, personPath);
  }

  private personName(loaded: Loaded, path: string): string {
    return loaded.project.persons.find((person) => person.path === path)?.title ?? path;
  }

  /** Opens the task's note — an issue no stream holds has none: its page in Jira. */
  private openNote(path: string): void {
    if (isOutsidePath(path)) {
      const url = this.loaded?.raw.get(path)?.trackerUrl;
      if (url) window.open(url, "_blank");
      return;
    }
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) void this.app.workspace.getLeaf("tab").openFile(file);
  }
}

/** Opens the plan of the sprint note at `sprintPath`, or reveals the tab it already has. */
export async function openSprintPlanTab(workspace: Workspace, sprintPath: string): Promise<void> {
  const existing = workspace.getLeavesOfType(SPRINT_PLAN_VIEW_TYPE).find((leaf) => {
    const view = leaf.view;
    if (view instanceof SprintPlanView && view.sprintNotePath.length > 0) {
      return view.sprintNotePath === sprintPath;
    }
    return readSprint(leaf.getViewState().state) === sprintPath;
  });
  if (existing) {
    await workspace.revealLeaf(existing);
    return;
  }
  const leaf = workspace.getLeaf("tab");
  await leaf.setViewState({
    type: SPRINT_PLAN_VIEW_TYPE,
    active: true,
    state: { sprint: sprintPath } satisfies SprintPlanViewState,
  });
  await workspace.revealLeaf(leaf);
}

/**
 * The Gantt's fades on the plan's board (`ProjectGanttView.updateFades`): one is shown
 * only where something is hidden behind it. At the top it hangs under the lowest pinned
 * band — a stream's head while its tasks scroll under it, else a section's band, else
 * the sprints' head; at the right and bottom while there is more to scroll to.
 */
function updateBoardFades(frame: HTMLElement, scroll: HTMLElement): void {
  const { scrollTop, scrollLeft, scrollWidth, scrollHeight, clientWidth, clientHeight } = scroll;
  // A pinned band is stuck while what follows it runs under it.
  const stuck = (el: HTMLElement): boolean => {
    const next = el.nextElementSibling;
    return (
      next instanceof HTMLElement &&
      next.getBoundingClientRect().top < el.getBoundingClientRect().bottom - 0.5
    );
  };
  let covered = false;
  const mark = (selector: string): void => {
    for (const el of Array.from(scroll.querySelectorAll<HTMLElement>(selector))) {
      const on = !covered && stuck(el);
      el.toggleClass("is-stuck", on);
    }
    covered ||= scroll.querySelector(`${selector}.is-stuck`) !== null;
  };
  mark(".axonite-projects-sboard-lane-head");
  mark(".axonite-projects-sboard-section");
  frame.toggleClass("is-clipped-top", scrollTop > 0 && !covered);
  frame.toggleClass("is-clipped-right", scrollLeft + clientWidth < scrollWidth - 1);
  frame.toggleClass("is-clipped-bottom", scrollTop + clientHeight < scrollHeight - 1);
}
