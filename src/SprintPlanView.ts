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
import {
  dutyDaysByEmail,
  forecastOf,
  Forecast,
  formatAmount,
  sprintCapacity,
  SprintCapacity,
  sprintEnded,
  teamParticipants,
  velocityHistory,
  velocityOf,
} from "@/capacity";
import { dayIndexOf, isoOfDayIndex, todayDayIndex } from "@/gantt";
import { burndownSprints } from "@/burndown";
import {
  formatEstimate,
  isTrackerTask,
  TASK_STATUS_COLORS,
  TASK_STATUS_ICONS,
  TASK_STATUS_LABELS,
} from "@/tasks";
import {
  buildSprintPlan,
  PlanStream,
  PlanTask,
  planValueFor,
  SprintPlan,
  streamNeed,
} from "@/sprintPlan";
import { formatSpan, workdaysPhrase } from "@/SprintCapacityModal";
import { openStreamTasksTab } from "@/StreamTasksView";
import { renderTaskGraph, taskGraphMarks } from "@/TaskGraph";

/** View type of the sprint plan screen — also the `data-type` its leaf carries. */
export const SPRINT_PLAN_VIEW_TYPE = "axonite-sprint-plan";
export const SPRINT_PLAN_ICON = "clipboard-list";

/** How the sprint's composition is grouped: lists by stream or person, or each stream's graph. */
type Grouping = "streams" | "persons" | "graph";

interface SprintPlanViewState {
  sprint: string;
  by?: Grouping;
}

function readSprint(state: unknown): string {
  const value = (state as { sprint?: unknown } | null)?.sprint;
  return typeof value === "string" ? value : "";
}

function readGrouping(state: unknown): Grouping {
  const by = (state as { by?: unknown } | null)?.by;
  return by === "persons" || by === "graph" ? by : "streams";
}

/** Everything one render draws. */
interface Loaded {
  project: Project;
  team: Team;
  sprint: Sprint;
  capacity: SprintCapacity | null;
  forecast: Forecast | null;
  plan: SprintPlan;
  /** The roster is the sprint note's table, not the team's members. */
  explicit: boolean;
}

/** A sketch of a new task in a stream's group, kept across redraws. */
interface Draft {
  stream: string;
  value: string;
}

const DRAG_TYPE = "text/x-axonite-task";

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

/** A whole number of SP, «~» kept off: the screen rounds every derived amount. */
function sp(value: number): string {
  return formatEstimate(Math.round(value * 10) / 10);
}

/** `YYYY-MM-DD` as «15.01». */
function shortDate(iso: string): string {
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
}

/**
 * The sprint plan screen (a main-area tab, one per sprint): what the sprint can take
 * (the participants' person-days × the team's velocity), what each stream needs taken
 * to make its deadline (its burndown's required pace), and the sprint's composition —
 * the tasks standing in it (`plan_sprint`, else the tracker's sprint; see
 * `sprintPlan.ts`). Tasks are taken in from a stream's backlog by dragging or the «→»
 * button, sketched in place, assigned, and taken out; the participants' load is
 * weighed against what each can take. Every write is the task note's frontmatter; the
 * plan is never sent to the tracker.
 */
export class SprintPlanView extends ItemView implements StreamsRefreshTarget {
  private sprintPath = "";
  private grouping: Grouping = "streams";
  private opened = false;
  private loaded: Loaded | null = null;
  private renderToken = 0;
  /** A redraw waits while a field is typed into; it runs when the field is left. */
  private pending = false;
  private draft: Draft | null = null;
  /** The streams whose backlog is unfolded (paths). */
  private unfolded = new Set<string>();
  /** The tasks the screen shows, by path — what a drop finds its task by. */
  private items = new Map<string, PlanTask>();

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
    return { sprint: this.sprintPath, by: this.grouping };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const sprint = readSprint(state);
    const grouping = readGrouping(state);
    if (sprint !== this.sprintPath || grouping !== this.grouping) {
      if (sprint !== this.sprintPath) this.draft = null;
      this.sprintPath = sprint;
      this.grouping = grouping;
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

  /** A field other than the draft's has the focus: a redraw would drop what is typed. */
  private inField(): boolean {
    const active = this.contentEl.doc.activeElement;
    return (
      active instanceof HTMLInputElement &&
      this.contentEl.contains(active) &&
      !active.hasClass("axonite-projects-plan-draft")
    );
  }

  private draftFocused(): boolean {
    const active = this.contentEl.doc.activeElement;
    return active instanceof HTMLInputElement && active.hasClass("axonite-projects-plan-draft");
  }

  /** Shows another sprint in the same tab. */
  private showSprint(path: string): void {
    void this.leaf.setViewState({
      type: SPRINT_PLAN_VIEW_TYPE,
      active: true,
      state: { sprint: path, by: this.grouping } satisfies SprintPlanViewState,
    });
  }

  private setGrouping(grouping: Grouping): void {
    if (grouping === this.grouping) return;
    this.grouping = grouping;
    this.app.workspace.requestSaveLayout();
    void this.render();
  }

  // --- Reading -----------------------------------------------------------------------

  private async loadPlan(): Promise<Loaded | null> {
    const { repository } = this.plugin;
    const { projects } = repository.buildTree();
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
    let roster: { participants: ReturnType<typeof teamParticipants>; explicit: boolean };
    try {
      roster = await repository.sprintParticipants(project, team, sprint);
    } catch (error) {
      console.error(error);
      roster = { participants: teamParticipants(team, project.persons), explicit: false };
    }
    const today = todayDayIndex();
    let capacity: SprintCapacity | null = null;
    let forecast: Forecast | null = null;
    if (sprint.start && sprint.end) {
      const start = dayIndexOf(sprint.start);
      const end = dayIndexOf(sprint.end);
      const schedules: DutyShift[][] = [];
      for (const track of project.periodTracks) {
        if (!track.source || !track.schedule) continue;
        schedules.push(this.plugin.cachedDutyShifts(track.source, track.schedule)?.shifts ?? []);
      }
      capacity = sprintCapacity(
        sprint,
        roster.participants,
        team.dutyLoad,
        dutyDaysByEmail(schedules, start, end),
      );
      const ended = sprintEnded(sprint, today);
      const velocity = velocityOf(velocityHistory(team.sprints, ended ? today : start));
      if (velocity && capacity) forecast = forecastOf(capacity.days, velocity);
      const plan = this.buildPlan(project, sprint, capacity, velocity);
      return { project, team, sprint, capacity, forecast, plan, explicit: roster.explicit };
    }
    const plan = this.buildPlan(project, sprint, null, null);
    return { project, team, sprint, capacity, forecast, plan, explicit: roster.explicit };
  }

  private buildPlan(
    project: Project,
    sprint: Sprint,
    capacity: SprintCapacity | null,
    velocity: ReturnType<typeof velocityOf>,
  ): SprintPlan {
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
        const tasks = repository.listStreamTasks(stream.path, persons);
        const need = streamNeed(stream, tasks, today, burndownSprints(tasks, project.teams), basis);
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
    return buildSprintPlan(sprint, streams, sprints, capacity?.persons ?? [], velocity, today);
  }

  // --- Drawing -----------------------------------------------------------------------

  private async render(): Promise<void> {
    if (!this.opened) return;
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
    const scroll = root.querySelector(".axonite-projects-plan-body")?.scrollTop ?? 0;
    root.empty();
    root.addClass("axonite-projects-plan");
    this.items.clear();
    (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
    if (!loaded) {
      root.createDiv({ cls: "axonite-projects-plan-empty", text: "Спринт не найден." });
      return;
    }
    for (const line of loaded.plan.streams) {
      for (const item of [...line.tasks, ...line.backlog]) this.items.set(item.task.path, item);
    }
    this.renderHeader(root, loaded);
    const body = root.createDiv({ cls: "axonite-projects-plan-body" });
    if (loaded.plan.streams.length === 0) {
      body.createDiv({
        cls: "axonite-projects-plan-empty",
        text: "В проекте нет стримов с задачами.",
      });
    } else if (this.grouping === "graph") {
      this.renderGraphs(body, loaded);
    } else {
      const columns = body.createDiv({ cls: "axonite-projects-plan-columns" });
      this.renderStreams(columns.createDiv({ cls: "axonite-projects-plan-needs" }), loaded);
      this.renderComposition(columns.createDiv({ cls: "axonite-projects-plan-sprint" }), loaded);
    }
    if (this.grouping !== "persons") this.renderPeople(root, loaded);
    body.scrollTop = scroll;
    this.focusDraft();
  }

  private renderHeader(root: HTMLElement, loaded: Loaded): void {
    const { team, sprint, capacity, forecast, plan } = loaded;
    const header = root.createDiv({ cls: "axonite-projects-plan-header" });
    const top = header.createDiv({ cls: "axonite-projects-plan-title" });
    top.createSpan({ cls: "axonite-projects-plan-name", text: `План ${sprint.title}` });
    const nav = top.createDiv({ cls: "axonite-projects-capacity-nav" });
    const dated = team.sprints.filter((item) => item.start && item.end);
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
    const meta = top.createSpan({ cls: "axonite-projects-plan-meta" });
    meta.setText(
      capacity
        ? `${team.title} · ${formatSpan(capacity.start, capacity.end)} · ${workdaysPhrase(capacity.workdays)}`
        : `${team.title} · у спринта нет дат`,
    );
    const tools = top.createDiv({ cls: "axonite-projects-plan-tools" });
    const capacityButton = tools.createDiv({ cls: "clickable-icon" });
    setIcon(capacityButton, "gauge");
    setTooltip(capacityButton, "Капасити и участники спринта");
    capacityButton.addEventListener("click", () =>
      this.plugin.openSprintCapacity(loaded.project.folder, team.path, sprint.path),
    );
    const noteButton = tools.createDiv({ cls: "clickable-icon" });
    setIcon(noteButton, "file-text");
    setTooltip(noteButton, "Открыть заметку спринта");
    noteButton.addEventListener("click", () => this.openNote(sprint.path));

    // The totals: taken against what the sprint can take, and what the streams need.
    const summary = header.createDiv({ cls: "axonite-projects-plan-summary" });
    const can = forecast?.points;
    const gauge = summary.createDiv({ cls: "axonite-projects-plan-gauge" });
    this.meter(gauge, plan.taken, can);
    const text = summary.createDiv({ cls: "axonite-projects-plan-summary-text" });
    const taken = text.createSpan({ cls: "axonite-projects-plan-big" });
    taken.setText(`Взято ${sp(plan.taken)} SP`);
    if (can !== undefined) {
      const of = text.createSpan({ text: ` из ~${can}` });
      setTooltip(
        of,
        `Прогноз по velocity: диапазон ${forecast?.low}–${forecast?.high} SP · ${formatAmount(capacity?.days ?? 0)} чел-дн`,
      );
      if (plan.taken > (forecast?.high ?? can)) taken.addClass("is-over");
    } else {
      text.createSpan({
        cls: "axonite-projects-plan-muted",
        text: capacity ? ` · ${formatAmount(capacity.days)} чел-дн, velocity ещё не посчитана` : "",
      });
    }
    if (plan.unestimated > 0) {
      const badge = text.createSpan({
        cls: "axonite-projects-plan-badge",
        text: `+${tasksWord(plan.unestimated)} без оценки`,
      });
      setTooltip(badge, "Задачи без оценки не входят во «взято»");
    }
    if (plan.need > 0) {
      const need = text.createSpan({ cls: "axonite-projects-plan-need" });
      need.setText(`Стримам нужно ${sp(plan.need)} SP`);
      if (can !== undefined && plan.need > can) {
        need.addClass("is-over");
        setTooltip(need, "Чтобы успеть ко всем срокам, нужно больше, чем спринт может взять");
      }
    }
    if (!loaded.explicit) {
      text.createSpan({
        cls: "axonite-projects-plan-muted",
        text: " · участники — состав команды",
      });
    }

    const switcher = summary.createDiv({ cls: "axonite-projects-plan-switch" });
    const option = (value: Grouping, label: string): void => {
      const el = switcher.createDiv({ cls: "axonite-projects-plan-switch-option", text: label });
      el.toggleClass("is-active", this.grouping === value);
      el.addEventListener("click", () => this.setGrouping(value));
    };
    option("streams", "По стримам");
    option("persons", "По людям");
    option("graph", "Связи");
  }

  /** A bar of `value` against `limit` (none — a bar of its own scale); red past the limit. */
  private meter(parent: HTMLElement, value: number, limit: number | undefined): void {
    const meter = parent.createDiv({ cls: "axonite-projects-plan-meter" });
    const fill = meter.createDiv({ cls: "axonite-projects-plan-meter-fill" });
    if (limit === undefined || limit <= 0) {
      fill.style.width = value > 0 ? "100%" : "0";
      meter.addClass("is-unknown");
      return;
    }
    fill.style.width = `${Math.min(100, (value / limit) * 100)}%`;
    if (value > limit + 0.5) meter.addClass("is-over");
  }

  // --- Streams: what each needs, and its backlog -------------------------------------

  private renderStreams(parent: HTMLElement, loaded: Loaded): void {
    parent.createDiv({ cls: "axonite-projects-plan-caption", text: "Нужно по стримам" });
    this.dropZone(parent, (item) => this.takeOut(item, loaded.sprint));
    for (const line of loaded.plan.streams) this.renderStream(parent, line, loaded);
  }

  private renderStream(parent: HTMLElement, line: PlanStream, loaded: Loaded): void {
    const { stream, need } = line;
    const card = parent.createDiv({ cls: "axonite-projects-plan-stream" });
    const head = card.createDiv({ cls: "axonite-projects-plan-stream-head" });
    const title = head.createDiv({ cls: "axonite-projects-plan-stream-title", text: stream.title });
    setTooltip(title, "Открыть задачи стрима");
    title.addEventListener("click", () => void openStreamTasksTab(this.app.workspace, stream.path));
    const people = head.createDiv({ cls: "clickable-icon axonite-projects-plan-performers" });
    setIcon(people, "users");
    const names = stream.performerPaths.map((path) => this.personName(loaded, path));
    setTooltip(
      people,
      names.length > 0 ? `Исполнители: ${names.join(", ")}` : "Исполнители: кто угодно",
    );
    people.toggleClass("is-set", names.length > 0);
    people.addEventListener("click", (event) => this.openPerformersMenu(event, loaded, line));

    this.meter(card, line.taken, need.need);
    const facts = card.createDiv({ cls: "axonite-projects-plan-stream-facts" });
    if (need.need !== undefined) {
      const el = facts.createSpan({ text: `нужно ${sp(need.need)}` });
      if (need.overdue) {
        el.addClass("is-over");
        setTooltip(el, "Срок прошёл — нужен весь остаток");
      }
    }
    facts.createSpan({ text: `взято ${sp(line.taken)}` });
    if (line.unestimated > 0) facts.createSpan({ text: `+${line.unestimated} без оценки` });
    if (need.pace !== undefined) {
      const pace = facts.createSpan({ text: `темп ${sp(need.pace)}` });
      setTooltip(pace, "Прогнозный темп стрима за спринт — как в его бёрндауне");
    }
    if (stream.end) facts.createSpan({ text: `срок ${shortDate(stream.end)}` });
    if (need.need === undefined && !stream.end) facts.createSpan({ text: "без срока" });
    if (names.length > 0) {
      const who = card.createDiv({ cls: "axonite-projects-plan-stream-who" });
      who.setText(names.join(", "));
    }
    if (line.short && line.performersPoints !== undefined) {
      const warn = card.createDiv({ cls: "axonite-projects-plan-warn" });
      setIcon(warn.createSpan(), "triangle-alert");
      warn.createSpan({
        text: `Исполнители могут взять ~${sp(line.performersPoints)} SP, а нужно ${sp(need.need ?? 0)}`,
      });
    }

    const folded = !this.unfolded.has(stream.path);
    const toggle = card.createDiv({ cls: "axonite-projects-plan-backlog-toggle" });
    setIcon(toggle.createSpan(), folded ? "chevron-right" : "chevron-down");
    toggle.createSpan({
      text:
        line.backlog.length > 0
          ? `Бэклог · ${tasksWord(line.backlog.length)} · ${sp(line.backlog.reduce((s, i) => s + (i.task.estimate ?? 0), 0))} SP`
          : "Бэклог пуст",
    });
    toggle.addEventListener("click", () => {
      if (folded) this.unfolded.add(stream.path);
      else this.unfolded.delete(stream.path);
      void this.render();
    });
    if (folded) return;
    const list = card.createDiv({ cls: "axonite-projects-plan-backlog" });
    for (const item of line.backlog) {
      const row = this.taskRow(list, item, loaded, false);
      const add = row.createDiv({ cls: "clickable-icon axonite-projects-plan-row-action" });
      setIcon(add, "arrow-right");
      setTooltip(add, `Взять в ${loaded.sprint.title}`);
      add.addEventListener("click", () => void this.takeIn(item, loaded.sprint));
    }
  }

  // --- The sprint's composition ------------------------------------------------------

  private renderComposition(parent: HTMLElement, loaded: Loaded): void {
    parent.createDiv({
      cls: "axonite-projects-plan-caption",
      text: `Состав ${loaded.sprint.title}`,
    });
    this.dropZone(parent, (item) => this.takeIn(item, loaded.sprint));
    if (this.grouping === "streams") {
      for (const line of loaded.plan.streams) {
        if (line.tasks.length === 0 && this.draft?.stream !== line.stream.path) continue;
        const group = this.group(
          parent,
          line.stream.title,
          `${sp(line.taken)}${line.need.need !== undefined ? ` / нужно ${sp(line.need.need)}` : ""} SP`,
          line.need.need !== undefined && line.taken + 0.5 < line.need.need,
        );
        const add = group.head.createDiv({
          cls: "clickable-icon axonite-projects-plan-row-action",
        });
        setIcon(add, "plus");
        setTooltip(add, "Набросать задачу в спринт");
        add.addEventListener("click", () => {
          this.draft = { stream: line.stream.path, value: "" };
          void this.render();
        });
        for (const item of line.tasks) this.compositionRow(group.list, item, loaded);
        if (this.draft?.stream === line.stream.path) this.renderDraft(group.list, loaded);
      }
      const free = loaded.plan.streams.filter((line) => line.tasks.length === 0);
      if (free.length > 0) {
        const more = parent.createDiv({ cls: "axonite-projects-plan-add-stream" });
        setIcon(more.createSpan(), "plus");
        more.createSpan({ text: "Набросать задачу в другой стрим" });
        more.addEventListener("click", (event) => {
          const menu = new Menu();
          for (const line of free) {
            menu.addItem((menuItem) =>
              menuItem.setTitle(line.stream.title).onClick(() => {
                this.draft = { stream: line.stream.path, value: "" };
                void this.render();
              }),
            );
          }
          menu.showAtMouseEvent(event);
        });
      }
      if (loaded.plan.taken === 0 && loaded.plan.unestimated === 0 && !this.draft) {
        parent.createDiv({
          cls: "axonite-projects-plan-hint",
          text: "Перетащите задачи из бэклога стримов или нажмите → у задачи.",
        });
      }
      return;
    }

    for (const person of loaded.plan.persons) {
      const line = person.capacity;
      const group = this.group(
        parent,
        line.person.title,
        `${sp(person.taken)}${person.points !== undefined ? ` / ~${sp(person.points)}` : ""} SP · ${formatAmount(line.days)} чел-дн`,
        false,
        person.points !== undefined && person.taken > person.points + 0.5,
      );
      this.dropZone(group.el, (item) => this.takeIn(item, loaded.sprint, line.person.path));
      for (const item of person.tasks) this.compositionRow(group.list, item, loaded);
    }
    const { unassigned } = loaded.plan;
    const group = this.group(parent, "Не назначено", `${sp(unassigned.taken)} SP`, false);
    this.dropZone(group.el, (item) => this.takeIn(item, loaded.sprint, null));
    for (const item of unassigned.tasks) this.compositionRow(group.list, item, loaded);
  }

  private group(
    parent: HTMLElement,
    title: string,
    amount: string,
    short: boolean,
    over = false,
  ): { el: HTMLElement; head: HTMLElement; list: HTMLElement } {
    const el = parent.createDiv({ cls: "axonite-projects-plan-group" });
    const head = el.createDiv({ cls: "axonite-projects-plan-group-head" });
    head.createSpan({ cls: "axonite-projects-plan-group-title", text: title });
    const value = head.createSpan({ cls: "axonite-projects-plan-group-amount", text: amount });
    value.toggleClass("is-short", short);
    value.toggleClass("is-over", over);
    const list = el.createDiv({ cls: "axonite-projects-plan-group-list" });
    return { el, head, list };
  }

  private compositionRow(parent: HTMLElement, item: PlanTask, loaded: Loaded): void {
    const row = this.taskRow(parent, item, loaded, true);
    const remove = row.createDiv({ cls: "clickable-icon axonite-projects-plan-row-action" });
    setIcon(remove, "x");
    setTooltip(remove, "Убрать из спринта");
    remove.addEventListener("click", () => void this.takeOut(item, loaded.sprint));
  }

  /** A task's row: status, key, title, estimate, assignee and the marks. */
  private taskRow(
    parent: HTMLElement,
    item: PlanTask,
    loaded: Loaded,
    inSprint: boolean,
  ): HTMLElement {
    const { task } = item;
    const row = parent.createDiv({ cls: "axonite-projects-plan-task" });
    row.draggable = true;
    row.addEventListener("dragstart", (event) => {
      event.dataTransfer?.setData(DRAG_TYPE, task.path);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      row.addClass("is-dragging");
    });
    row.addEventListener("dragend", () => row.removeClass("is-dragging"));
    row.addEventListener("dblclick", () => this.openNote(task.path));
    row.addEventListener("contextmenu", (event) =>
      this.openTaskMenu(event, item, loaded, inSprint),
    );

    const status = row.createSpan({ cls: "axonite-projects-plan-task-status" });
    setIcon(status, TASK_STATUS_ICONS[task.status]);
    status.style.color = TASK_STATUS_COLORS[task.status];
    setTooltip(status, TASK_STATUS_LABELS[task.status]);
    if (task.trackerKey)
      row.createSpan({ cls: "axonite-projects-plan-task-key", text: task.trackerKey });
    const title = row.createSpan({ cls: "axonite-projects-plan-task-title", text: task.title });
    setTooltip(title, task.title);
    if (this.grouping === "persons" && inSprint) {
      row.createSpan({ cls: "axonite-projects-plan-task-stream", text: item.stream.title });
    }
    if (!inSprint && item.place.name) {
      const tag = row.createSpan({ cls: "axonite-projects-plan-tag", text: item.place.name });
      setTooltip(tag, item.place.local ? "Запланирована в этот спринт" : "Спринт в Jira");
    }
    if (item.place.diverges) {
      const mark = row.createSpan({ cls: "axonite-projects-plan-tag is-diverged", text: "≠ Jira" });
      setTooltip(
        mark,
        `В Jira: ${task.trackerSprint?.name ?? "—"}. План в трекер не отправляется.`,
      );
    }
    if (item.waitsFor.length > 0) {
      const warn = row.createSpan({ cls: "axonite-projects-plan-task-warn" });
      setIcon(warn, "hourglass");
      setTooltip(warn, this.waitsText(item));
    }
    if (item.offPerformer) {
      const warn = row.createSpan({ cls: "axonite-projects-plan-task-warn" });
      setIcon(warn, "triangle-alert");
      setTooltip(warn, "Исполнитель не из исполнителей стрима");
    }
    this.estimateCell(row, item);
    this.assigneeCell(row, item, loaded);
    return row;
  }

  /** A task's context menu: its note, its Jira page, in / out of the sprint, the plan's reset. */
  private openTaskMenu(event: MouseEvent, item: PlanTask, loaded: Loaded, inSprint: boolean): void {
    const { task } = item;
    const menu = new Menu();
    menu.addItem((menuItem) =>
      menuItem
        .setTitle("Открыть заметку")
        .setIcon("file-text")
        .onClick(() => this.openNote(task.path)),
    );
    if (task.trackerUrl) {
      menu.addItem((menuItem) =>
        menuItem
          .setTitle("Открыть в Jira")
          .setIcon("external-link")
          .onClick(() => window.open(task.trackerUrl, "_blank")),
      );
    }
    menu.addItem((menuItem) =>
      inSprint
        ? menuItem
            .setTitle("Убрать из спринта")
            .setIcon("x")
            .onClick(() => void this.takeOut(item, loaded.sprint))
        : menuItem
            .setTitle(`Взять в ${loaded.sprint.title}`)
            .setIcon("arrow-right")
            .onClick(() => void this.takeIn(item, loaded.sprint)),
    );
    if (item.place.local) {
      menu.addItem((menuItem) =>
        menuItem
          .setTitle(task.trackerSprint ? "Вернуть спринт из Jira" : "Сбросить план")
          .setIcon("rotate-ccw")
          .onClick(() => void this.plugin.repository.setTaskPlanSprint(task.path, null)),
      );
    }
    menu.showAtMouseEvent(event);
  }

  private estimateCell(row: HTMLElement, item: PlanTask): void {
    const { task } = item;
    const cell = row.createSpan({ cls: "axonite-projects-plan-task-estimate" });
    cell.setText(task.estimate !== undefined ? formatEstimate(task.estimate) : "—");
    cell.toggleClass("is-missing", task.estimate === undefined);
    setTooltip(cell, "Оценка, SP — клик меняет");
    cell.addEventListener("click", (event) => {
      event.stopPropagation();
      cell.empty();
      const input = cell.createEl("input", {
        type: "text",
        value: task.estimate !== undefined ? formatEstimate(task.estimate) : "",
      });
      input.focus();
      input.select();
      let done = false;
      const commit = async (save: boolean): Promise<void> => {
        if (done) return;
        done = true;
        const text = input.value.trim().replace(",", ".");
        const value = text === "" ? null : Number(text);
        if (save && (value === null || (Number.isFinite(value) && value >= 0))) {
          if (value !== (task.estimate ?? null)) {
            await this.plugin.repository.setTaskEstimate(task.path, value);
          }
        }
        input.blur();
        void this.render();
      };
      input.addEventListener("keydown", (key) => {
        if (key.key === "Enter") void commit(true);
        if (key.key === "Escape") void commit(false);
      });
      input.addEventListener("blur", () => void commit(true));
    });
  }

  private assigneeCell(row: HTMLElement, item: PlanTask, loaded: Loaded): void {
    const { task } = item;
    const cell = row.createSpan({ cls: "axonite-projects-plan-task-assignee" });
    const name = task.assigneePath ? this.personName(loaded, task.assigneePath) : null;
    cell.setText(name ?? "—");
    cell.toggleClass("is-missing", name === null);
    if (isTrackerTask(task)) {
      setTooltip(cell, "Исполнителя задачи из Jira меняют в Jira");
      cell.addClass("is-locked");
      return;
    }
    cell.addEventListener("click", (event) => {
      event.stopPropagation();
      this.openAssigneeMenu(event, item, loaded);
    });
  }

  private openAssigneeMenu(event: MouseEvent, item: PlanTask, loaded: Loaded): void {
    const { task, stream } = item;
    const menu = new Menu();
    const participants = new Set(loaded.capacity?.persons.map((line) => line.person.path) ?? []);
    const performers = stream.performerPaths;
    const ordered = [...loaded.project.persons].sort((a, b) => {
      const rank = (path: string): number =>
        (performers.length === 0 || performers.includes(path) ? 0 : 2) +
        (participants.has(path) ? 0 : 1);
      return rank(a.path) - rank(b.path) || a.title.localeCompare(b.title);
    });
    let section = -1;
    for (const person of ordered) {
      const performer = performers.length === 0 || performers.includes(person.path);
      const rank = performer ? 0 : 1;
      if (section !== -1 && rank !== section) menu.addSeparator();
      section = rank;
      menu.addItem((menuItem) => {
        menuItem
          .setTitle(person.title + (participants.has(person.path) ? "" : " (не в спринте)"))
          .setChecked(task.assigneePath === person.path)
          .onClick(() => void this.plugin.repository.setTaskAssignee(task.path, person.path));
        if (!performer) menuItem.setIcon("triangle-alert");
      });
    }
    if (task.assigneePath) {
      menu.addSeparator();
      menu.addItem((menuItem) =>
        menuItem
          .setTitle("Снять исполнителя")
          .setIcon("user-x")
          .onClick(() => void this.plugin.repository.setTaskAssignee(task.path, null)),
      );
    }
    menu.showAtMouseEvent(event);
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

  // --- Graphs: each stream's tasks with their links ------------------------------------

  /**
   * Each stream's open tasks and the sprint's ones as a graph (`renderTaskGraph`), laid
   * out as on the stream's tasks screen: the sprint's tasks stand out, the rest are
   * faded; «+» / «×» on a card takes it in or out, a card drags onto a person.
   */
  private renderGraphs(parent: HTMLElement, loaded: Loaded): void {
    const list = parent.createDiv({ cls: "axonite-projects-plan-graphs" });
    const legend = list.createDiv({ cls: "axonite-projects-plan-hint is-legend" });
    legend.setText(
      `Выделены задачи ${loaded.sprint.title}; бледные — открытые задачи вне спринта. «+» берёт задачу в спринт, ⏳ — ждёт задачу вне спринта.`,
    );
    this.dropZone(list, (item) => this.takeIn(item, loaded.sprint));
    for (const line of loaded.plan.streams) {
      const items = [...line.tasks, ...line.backlog];
      if (items.length === 0) continue;
      this.renderStreamGraph(list, line, items, loaded);
    }
  }

  private renderStreamGraph(
    parent: HTMLElement,
    line: PlanStream,
    items: PlanTask[],
    loaded: Loaded,
  ): void {
    const { stream, need } = line;
    const section = parent.createDiv({ cls: "axonite-projects-plan-graph" });
    const head = section.createDiv({ cls: "axonite-projects-plan-group-head" });
    const title = head.createSpan({
      cls: "axonite-projects-plan-group-title axonite-projects-plan-stream-title",
      text: stream.title,
    });
    setTooltip(title, "Открыть задачи стрима");
    title.addEventListener("click", () => void openStreamTasksTab(this.app.workspace, stream.path));
    const amount = head.createSpan({
      cls: "axonite-projects-plan-group-amount",
      text: `${tasksWord(line.tasks.length)} в спринте · ${sp(line.taken)}${need.need !== undefined ? ` / нужно ${sp(need.need)}` : ""} SP${stream.end ? ` · срок ${shortDate(stream.end)}` : ""}`,
    });
    amount.toggleClass("is-short", need.need !== undefined && line.taken + 0.5 < need.need);

    const inSprint = new Set(line.tasks.map((item) => item.task.path));
    const byPath = new Map(items.map((item) => [item.task.path, item]));
    const waiting = new Set(
      line.tasks.flatMap((item) => item.waitsFor.map((pred) => `${pred.path}\n${item.task.path}`)),
    );
    renderTaskGraph(
      section,
      items.map((item) => item.task),
      {
        positions: new Map(Object.entries(this.plugin.taskPositions(stream.path))),
        personName: (path) => this.personName(loaded, path),
        markLink: (link) => waiting.has(`${link.from}\n${link.to}`),
        decorate: (card, task) => {
          const item = byPath.get(task.path);
          if (!item) return;
          this.decorateGraphCard(card, item, inSprint.has(task.path), loaded);
        },
      },
    );
  }

  private decorateGraphCard(
    card: HTMLElement,
    item: PlanTask,
    inSprint: boolean,
    loaded: Loaded,
  ): void {
    const { task } = item;
    card.addClass(inSprint ? "is-taken" : "is-outside");
    card.draggable = true;
    card.addEventListener("dragstart", (event) => {
      event.dataTransfer?.setData(DRAG_TYPE, task.path);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      card.addClass("is-dragging");
    });
    card.addEventListener("dragend", () => card.removeClass("is-dragging"));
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
    if (item.place.diverges) {
      const mark = marks.createSpan({
        cls: "axonite-projects-plan-tag is-diverged",
        text: "≠ Jira",
      });
      setTooltip(
        mark,
        `В Jira: ${task.trackerSprint?.name ?? "—"}. План в трекер не отправляется.`,
      );
    }
    if (!inSprint && item.place.name) {
      const tag = marks.createSpan({ cls: "axonite-projects-plan-tag", text: item.place.name });
      setTooltip(tag, item.place.local ? "Запланирована в этот спринт" : "Спринт в Jira");
    }
    const action = marks.createSpan({ cls: "clickable-icon axonite-projects-plan-graph-action" });
    setIcon(action, inSprint ? "x" : "plus");
    setTooltip(action, inSprint ? "Убрать из спринта" : `Взять в ${loaded.sprint.title}`);
    action.addEventListener("click", (event) => {
      event.stopPropagation();
      void (inSprint ? this.takeOut(item, loaded.sprint) : this.takeIn(item, loaded.sprint));
    });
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

  // --- Sketching a task ----------------------------------------------------------------

  private renderDraft(parent: HTMLElement, loaded: Loaded): void {
    const draft = this.draft;
    if (!draft) return;
    const row = parent.createDiv({ cls: "axonite-projects-plan-task is-draft" });
    const input = row.createEl("input", {
      type: "text",
      cls: "axonite-projects-plan-draft",
      attr: { placeholder: "Новая задача — Enter создаёт, Esc закрывает" },
    });
    input.value = draft.value;
    input.addEventListener("input", () => {
      draft.value = input.value;
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        this.draft = null;
        input.blur();
        void this.render();
      } else if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        void this.createDraft(draft, loaded.sprint);
      }
    });
    // Leaving an empty draft closes it; a redraw re-creates the field and takes the focus back.
    input.addEventListener("blur", () => {
      window.setTimeout(() => {
        if (this.draft === draft && draft.value.trim() === "" && !this.draftFocused()) {
          this.draft = null;
          void this.render();
        }
      }, 150);
    });
  }

  private focusDraft(): void {
    if (!this.draft) return;
    const input = this.contentEl.querySelector<HTMLInputElement>(".axonite-projects-plan-draft");
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  private async createDraft(draft: Draft, sprint: Sprint): Promise<void> {
    const title = draft.value.trim();
    if (!title) return;
    try {
      const file = await this.plugin.repository.createTask(draft.stream, title);
      await this.plugin.repository.setTaskPlanSprint(file.path, sprint.path);
      draft.value = "";
      if (this.draft === draft) this.draft = { stream: draft.stream, value: "" };
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "Не удалось создать задачу.");
      console.error(error);
    }
  }

  // --- People ----------------------------------------------------------------------------

  private renderPeople(root: HTMLElement, loaded: Loaded): void {
    const strip = root.createDiv({ cls: "axonite-projects-plan-people" });
    strip.createDiv({ cls: "axonite-projects-plan-caption", text: "Люди" });
    const grid = strip.createDiv({ cls: "axonite-projects-plan-people-grid" });
    if (loaded.plan.persons.length === 0) {
      grid.createDiv({ cls: "axonite-projects-plan-muted", text: "В спринте нет участников." });
    }
    for (const person of loaded.plan.persons) {
      const line = person.capacity;
      const cell = grid.createDiv({ cls: "axonite-projects-plan-person" });
      this.dropZone(cell, (item) => this.takeIn(item, loaded.sprint, line.person.path));
      const head = cell.createDiv({ cls: "axonite-projects-plan-person-head" });
      head.createSpan({ cls: "axonite-projects-plan-person-name", text: line.person.title });
      const amount = head.createSpan({
        cls: "axonite-projects-plan-person-amount",
        text: `${sp(person.taken)}${person.points !== undefined ? ` / ~${sp(person.points)}` : ""} SP`,
      });
      const over = person.points !== undefined && person.taken > person.points + 0.5;
      amount.toggleClass("is-over", over);
      this.meter(cell, person.taken, person.points);
      const notes: string[] = [`${formatAmount(line.days)} чел-дн`];
      if (line.absenceDays > 0) notes.push(`отсутствие ${line.absenceDays} дн`);
      if (line.dutyDays > 0) notes.push(`дежурство ${line.dutyDays} дн`);
      if (line.share < 1) notes.push(`доля ${Math.round(line.share * 100)}%`);
      if (person.unestimated > 0) notes.push(`+${person.unestimated} без оценки`);
      if (over) notes.push("перегруз");
      cell.createDiv({ cls: "axonite-projects-plan-person-notes", text: notes.join(" · ") });
    }
    const { unassigned } = loaded.plan;
    if (unassigned.tasks.length > 0) {
      const cell = grid.createDiv({ cls: "axonite-projects-plan-person is-unassigned" });
      const head = cell.createDiv({ cls: "axonite-projects-plan-person-head" });
      head.createSpan({ cls: "axonite-projects-plan-person-name", text: "Не назначено" });
      head.createSpan({
        cls: "axonite-projects-plan-person-amount",
        text: `${sp(unassigned.taken)} SP`,
      });
      cell.createDiv({
        cls: "axonite-projects-plan-person-notes",
        text: tasksWord(unassigned.tasks.length),
      });
    }
  }

  // --- Writes ----------------------------------------------------------------------------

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
   * also assigns it — a tracker's task keeps the tracker's assignee.
   */
  private async takeIn(item: PlanTask, sprint: Sprint, assignee?: string | null): Promise<void> {
    const { task } = item;
    const { repository } = this.plugin;
    if (item.place.path !== sprint.path) {
      await repository.setTaskPlanSprint(task.path, planValueFor(task, sprint));
    }
    if (assignee === undefined || assignee === task.assigneePath) return;
    if (isTrackerTask(task)) {
      new Notice("Исполнителя задачи из Jira меняют в Jira.");
      return;
    }
    await repository.setTaskAssignee(task.path, assignee);
  }

  private async takeOut(item: PlanTask, sprint: Sprint): Promise<void> {
    if (item.place.path !== sprint.path) return;
    await this.plugin.repository.setTaskPlanSprint(item.task.path, planValueFor(item.task, null));
  }

  private personName(loaded: Loaded, path: string): string {
    return loaded.project.persons.find((person) => person.path === path)?.title ?? path;
  }

  private openNote(path: string): void {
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
