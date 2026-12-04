import {
  ItemView,
  setIcon,
  setTooltip,
  ViewStateResult,
  Workspace,
  WorkspaceLeaf,
} from "obsidian";
import { editNumberInPlace } from "@/inlineNumber";
import type AxoniteProjectsPlugin from "@/main";
import type { Project } from "@/model";
import type { Person } from "@/persons";
import type { Sprint, Team } from "@/teams";
import { splitSprintTitle } from "@/teams";
import type { StreamsRefreshTarget } from "@/StreamsWidget";
import { formatShare, resolveRoster } from "@/sprintRoster";
import { formatAmount, median, snapshotWindow, teamMembers, workdaysOf } from "@/capacity";
import { PersonSprintStat, PersonSummary, summarize } from "@/personStats";
import { dayIndexOf, todayDayIndex } from "@/gantt";
import { formatSpan } from "@/SprintCapacityModal";

export const TEAM_STATS_VIEW_TYPE = "axonite-team-stats";
export const TEAM_STATS_ICON = "bar-chart-3";

/** The leaf state: the team note's path. */
interface TeamStatsViewState {
  team: string;
}

function readTeam(state: unknown): string {
  const value = (state as { team?: unknown } | null)?.team;
  return typeof value === "string" ? value : "";
}

/** An ended sprint as a column of the table. */
interface Column {
  sprint: Sprint;
  /** Left out of the velocity by hand (`velocity_exclude`): shown, not counted. */
  excluded: boolean;
  /** The sync has written the people's numbers into its roster. */
  hasData: boolean;
  /** What each participant closed and their free days, by person path. */
  stats: Map<string, PersonSprintStat>;
  workdays: number;
}

interface Loaded {
  project: Project;
  team: Team;
  columns: Column[];
  persons: Person[];
  /** The median workdays of the shown sprints — a whole sprint, for the suggested norm. */
  workdays: number;
}

/**
 * The team statistics tab: what each person closed in the team's recent ended sprints
 * (the roster's «Закрыто» / «Дней», written by the velocity sync — see
 * `personStats.ts`), their median per sprint and per free day, and their norm
 * (`sprint_points`) with the one the history suggests. History only: the sprint being
 * planned is the capacity popup's and the plan's. Opened from the capacity popup, one
 * tab per team.
 */
export class TeamStatsView extends ItemView implements StreamsRefreshTarget {
  private teamPath = "";
  private renderToken = 0;
  private syncing = false;
  /** A norm's field is open. */
  private editing = false;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: AxoniteProjectsPlugin,
    private readonly registerHost: (host: StreamsRefreshTarget) => () => void,
  ) {
    super(leaf);
    this.navigation = false;
  }

  get teamNotePath(): string {
    return this.teamPath;
  }

  getViewType(): string {
    return TEAM_STATS_VIEW_TYPE;
  }

  getDisplayText(): string {
    const title = this.teamPath.split("/").pop()?.replace(/\.md$/, "");
    return title ? `Статистика: ${title}` : "Статистика команды";
  }

  getIcon(): string {
    return TEAM_STATS_ICON;
  }

  getState(): Record<string, unknown> {
    return { team: this.teamPath };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const team = readTeam(state);
    if (team !== this.teamPath) {
      this.teamPath = team;
      void this.render();
    }
    await super.setState(state, result);
  }

  protected async onOpen(): Promise<void> {
    this.register(this.registerHost(this));
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (oldPath !== this.teamPath) return;
        this.teamPath = file.path;
        this.app.workspace.requestSaveLayout();
      }),
    );
    void this.render();
  }

  refresh(): void {
    // A redraw would drop what is typed into the norm's field; leaving the field redraws.
    if (this.editing) return;
    void this.render();
  }

  // --- Reading -----------------------------------------------------------------------

  private async loadStats(): Promise<Loaded | null> {
    let projects: Project[];
    try {
      projects = this.plugin.repository.buildTree().projects;
    } catch {
      return null;
    }
    for (const project of projects) {
      const team = project.teams.find((item) => item.path === this.teamPath);
      if (team) return this.loadTeam(project, team);
    }
    return null;
  }

  private async loadTeam(project: Project, team: Team): Promise<Loaded> {
    const { repository } = this.plugin;
    const today = todayDayIndex();
    const columns: Column[] = [];
    for (const sprint of snapshotWindow(team.sprints, today)) {
      const stats = new Map<string, PersonSprintStat>();
      let hasData = false;
      try {
        const table = await repository.readSprintRoster(sprint.path);
        if (table && table.columns.closed !== undefined) {
          hasData = true;
          const roster = resolveRoster(
            table,
            project.persons,
            repository.linkResolver(sprint.path),
          );
          for (const line of roster.participants) {
            if (line.closed === undefined) continue;
            stats.set(line.person.path, { closed: line.closed, days: line.days });
          }
        }
      } catch (error) {
        console.error(error);
      }
      const workdays =
        sprint.start && sprint.end
          ? workdaysOf(dayIndexOf(sprint.start), dayIndexOf(sprint.end), project.calendar).length
          : 0;
      columns.push({ sprint, excluded: sprint.velocityExclude, hasData, stats, workdays });
    }
    // The team's members only: a guest's numbers stay in the roster, not here. A member
    // at a 0% share (a PM, say) who closed nothing in the shown sprints is left out too.
    const persons = teamMembers(team, project.persons).filter(
      (person) =>
        person.capacity > 0 ||
        columns.some((column) => (column.stats.get(person.path)?.closed ?? 0) > 0),
    );
    const workdays = columns.map((column) => column.workdays).filter((days) => days > 0);
    return {
      project,
      team,
      columns,
      persons,
      workdays: workdays.length > 0 ? median([...workdays].sort((a, b) => a - b)) : 10,
    };
  }

  // --- Drawing -----------------------------------------------------------------------

  private async render(): Promise<void> {
    const token = ++this.renderToken;
    const loaded = await this.loadStats();
    if (token !== this.renderToken) return;
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("axonite-projects-team-stats");
    if (!loaded) {
      contentEl.createEl("p", { text: "Команда не найдена." });
      return;
    }
    (this.leaf as WorkspaceLeaf & { updateHeader?: () => void }).updateHeader?.();
    this.renderHeader(contentEl, loaded);
    if (!loaded.team.jiraBoard) {
      contentEl.createEl("p", {
        cls: "axonite-projects-capacity-hint",
        text: "У команды не выбрана доска Jira — выберите её в окне капасити спринта.",
      });
      return;
    }
    if (!loaded.columns.some((column) => column.hasData)) {
      contentEl.createEl("p", {
        cls: "axonite-projects-capacity-hint",
        text: "Данных по людям ещё нет — обновите из Jira.",
      });
    }
    this.renderTable(contentEl, loaded);
  }

  private renderHeader(parent: HTMLElement, { team }: Loaded): void {
    const header = parent.createDiv({ cls: "axonite-projects-team-stats-header" });
    header.createEl("h2", { text: `Статистика команды ${team.title}` });
    const refresh = header.createDiv({ cls: "clickable-icon" });
    setIcon(refresh, this.syncing ? "loader" : "refresh-cw");
    refresh.toggleClass("is-loading", this.syncing);
    const state = this.plugin.velocityState.get(team.path);
    const when = state ? `, обновлено ${state.at.toLocaleTimeString().slice(0, 5)}` : "";
    setTooltip(refresh, state?.error ? `Ошибка: ${state.error}` : `Обновить из Jira${when}`);
    if (state?.error) refresh.addClass("mod-warning");
    refresh.addEventListener("click", () => {
      if (this.syncing) return;
      this.syncing = true;
      void this.render();
      void this.plugin.syncVelocity(false, team.path).finally(() => {
        this.syncing = false;
        void this.render();
      });
    });
  }

  private renderTable(parent: HTMLElement, loaded: Loaded): void {
    const { columns, persons, project, team } = loaded;
    const table = parent.createEl("table", { cls: "axonite-projects-team-stats-table" });
    // Two floors: the groups on top, the sprints' numbers and the units under them.
    const thead = table.createTHead();
    const top = thead.insertRow();
    const under = thead.insertRow();
    under.addClass("axonite-projects-team-stats-under");
    top.createEl("th", { text: "Сотрудник", cls: "axonite-projects-team-stats-name" }).rowSpan = 2;
    if (columns.length > 0) {
      const group = top.createEl("th", {
        text: "Спринты",
        cls: "axonite-projects-team-stats-group",
      });
      group.colSpan = columns.length;
      setTooltip(group, "Закрыто за спринт, SP");
    }
    for (const column of columns) {
      const { sprint } = column;
      const th = under.createEl("th", {
        text: splitSprintTitle(sprint.title)?.number ?? sprint.title,
        cls: "axonite-projects-team-stats-sprint",
      });
      th.toggleClass("is-excluded", column.excluded);
      const dates =
        sprint.start && sprint.end
          ? ` · ${formatSpan(dayIndexOf(sprint.start), dayIndexOf(sprint.end))}`
          : "";
      const why = column.excluded
        ? `\nИсключён${sprint.velocityExcludeReason ? `: ${sprint.velocityExcludeReason}` : ""}`
        : "";
      setTooltip(th, `${sprint.title}${dates}${why}\nОткрыть капасити спринта`);
      th.addEventListener("click", () =>
        this.plugin.openSprintCapacity(project.folder, team.path, sprint.path),
      );
    }
    const median = top.createEl("th", {
      text: "Медиана",
      cls: "axonite-projects-team-stats-group axonite-projects-team-stats-split",
    });
    median.colSpan = 2;
    const unit = (text: string, tip: string, cls?: string): void => {
      const th = under.createEl("th", { text, cls: "axonite-projects-team-stats-unit" });
      if (cls) th.addClass(cls);
      setTooltip(th, tip);
    };
    unit("sp/спринт", "Сколько обычно закрывает за спринт", "axonite-projects-team-stats-split");
    unit("sp/д", "Закрытых SP на свободный день");
    const norm = top.createEl("th", {
      text: "Норма",
      cls: "axonite-projects-team-stats-group axonite-projects-team-stats-norm",
    });
    setTooltip(norm, "sprint_points — SP за целый спринт при доле 100% без отсутствий и дежурств");
    unit(
      "для 100%",
      "SP за спринт при доле 100%: текущая норма → предложенная по истории",
      "axonite-projects-team-stats-norm",
    );
    const share = top.createEl("th", { text: "Норма", cls: "axonite-projects-team-stats-group" });
    share.colSpan = 2;
    setTooltip(
      share,
      "Норма × доля сотрудника — сколько он берёт за спринт без отсутствий и дежурств",
    );
    const atShare = under.createEl("th", {
      text: "с учетом доли",
      cls: "axonite-projects-team-stats-unit",
    });
    atShare.colSpan = 2;
    setTooltip(atShare, "Доля сотрудника и норма × доля, SP за спринт");

    const body = table.createTBody();
    const counted = columns.filter((column) => column.hasData && !column.excluded);
    for (const person of persons) {
      const row = body.insertRow();
      const name = row.insertCell();
      name.setText(person.title);
      for (const column of columns) this.statCell(row, column, column.stats.get(person.path));
      const summary = summarize(
        counted.flatMap((column) => {
          const stat = column.stats.get(person.path);
          return stat ? [stat] : [];
        }),
      );
      this.summaryCells(row, summary);
      this.normCell(row, person, summary, loaded.workdays);
      const shareCell = row.insertCell();
      shareCell.addClass("axonite-projects-team-stats-share");
      shareCell.setText(formatShare(person.capacity));
      setTooltip(shareCell, "Доля сотрудника в команде");
      const atShare = this.amountCell(row, sharedNorm(person));
      if (person.sprintPoints !== undefined) {
        setTooltip(
          atShare,
          `${formatAmount(person.sprintPoints)} SP × доля ${formatShare(person.capacity)}`,
        );
      }
    }

    // The team: the sums per sprint, and the same statistics over them.
    const foot = table.createTFoot().insertRow();
    foot.insertCell().setText("Команда");
    const teamStats: PersonSprintStat[] = [];
    for (const column of columns) {
      if (!column.hasData) {
        this.statCell(foot, column, undefined);
        continue;
      }
      let closed = 0;
      let days = 0;
      for (const person of persons) {
        const stat = column.stats.get(person.path);
        closed += stat?.closed ?? 0;
        days += stat?.days ?? 0;
      }
      const stat = { closed, days };
      if (!column.excluded) teamStats.push(stat);
      const cell = this.statCell(foot, column, stat);
      const done = column.sprint.donePoints;
      if (done !== undefined && done !== closed) {
        setTooltip(
          cell,
          `Команда ${formatAmount(closed)} SP, всего в отчёте Jira ${formatAmount(done)} SP`,
        );
      }
    }
    const teamSummary = summarize(teamStats);
    this.summaryCells(foot, teamSummary);
    foot.insertCell();
    foot.insertCell();
    // The team's sum of the norms at share, over the members who have a norm.
    const norms = persons.flatMap((person) => {
      const value = sharedNorm(person);
      return value === undefined ? [] : [value];
    });
    const sum = this.amountCell(
      foot,
      norms.length > 0 ? norms.reduce((total, value) => total + value, 0) : undefined,
    );
    if (norms.length > 0 && norms.length < persons.length) {
      setTooltip(sum, `Сумма по ${norms.length} из ${persons.length}: у остальных нет нормы`);
    }
  }

  /** A sprint's cell: the SP closed, the free days in the tooltip; «—» when not in it. */
  private statCell(
    row: HTMLTableRowElement,
    column: Column,
    stat: PersonSprintStat | undefined,
  ): HTMLTableCellElement {
    const cell = row.insertCell();
    cell.toggleClass("is-muted", column.excluded || !stat);
    if (!column.hasData) {
      cell.setText("·");
      setTooltip(cell, "Нет данных — спринт ещё не синхронизирован");
      return cell;
    }
    if (!stat) {
      cell.setText("—");
      return cell;
    }
    cell.setText(formatAmount(stat.closed));
    const days = stat.days !== undefined ? ` за ${formatAmount(stat.days)} своб. дн` : "";
    setTooltip(cell, `Закрыто ${formatAmount(stat.closed)} SP${days}`);
    return cell;
  }

  private summaryCells(row: HTMLTableRowElement, summary: PersonSummary): void {
    const median = this.amountCell(row, summary.median);
    median.addClass("axonite-projects-team-stats-split");
    if (summary.median !== undefined) setTooltip(median, `По ${summary.count} спринтам`);
    const rate = row.insertCell();
    if (summary.rate === undefined) {
      rate.setText("—");
      rate.addClass("is-muted");
    } else rate.setText(summary.rate.toFixed(2).replace(".", ","));
  }

  /**
   * The person's norm, with the one their pace suggests (SP per free day × a whole
   * sprint's workdays) when it differs: a click writes it into `sprint_points`.
   */
  private normCell(
    row: HTMLTableRowElement,
    person: Person,
    summary: PersonSummary,
    workdays: number,
  ): void {
    const cell = row.insertCell();
    cell.addClass("axonite-projects-team-stats-norm");
    const norm = person.sprintPoints;
    // Three tracks — the norm right-aligned, the arrow, the suggestion left-aligned — the
    // outer two of equal width, so the arrows of every row stand in one line.
    const box = cell.createDiv({ cls: "axonite-projects-team-stats-norm-box" });
    const normEl = box.createSpan({
      cls: "axonite-projects-team-stats-norm-value",
      text: norm === undefined ? "—" : formatAmount(norm),
    });
    if (norm === undefined) normEl.addClass("is-muted");
    setTooltip(
      normEl,
      "Норма: SP за целый спринт при доле 100% без отсутствий и дежурств. " +
        "Нажмите, чтобы изменить; пусто — убрать",
    );
    normEl.addEventListener("click", () => this.editNorm(normEl, person));
    // Always «norm → suggested»: the suggestion is a click that writes it, unless it is
    // the norm already or there is no pace to suggest one from.
    const suggested = summary.rate === undefined ? undefined : Math.round(summary.rate * workdays);
    box.createSpan({ cls: "axonite-projects-team-stats-arrow", text: "→" });
    const offer = box.createSpan({
      cls: "axonite-projects-team-stats-offer",
      text: suggested === undefined ? "—" : String(suggested),
    });
    if (suggested === undefined) {
      offer.addClass("is-muted");
      setTooltip(offer, "Нет данных, чтобы предложить норму");
      return;
    }
    const rate = (summary.rate as number).toFixed(2).replace(".", ",");
    const basis = `${rate} SP/день × ${workdays} рабочих дней (доля 100%)`;
    if (norm !== undefined && Math.abs(norm - suggested) < 1) {
      offer.addClass("is-current");
      setTooltip(offer, `Предложенная норма совпадает с текущей: ${basis}`);
      return;
    }
    setTooltip(offer, `Записать норму ${suggested} SP: ${basis}`);
    offer.addEventListener("click", () => {
      void this.plugin.repository.setPersonSprintPoints(person.path, suggested);
    });
  }

  /**
   * The norm edited in place (`editNumberInPlace`): Enter or leaving the field writes the
   * number into `sprint_points`, an empty field removes it, Esc keeps it as it was. The
   * arrow and the suggestion stay; the redraw waits until the field is closed.
   */
  private editNorm(target: HTMLElement, person: Person): void {
    if (this.editing) return;
    this.editing = true;
    editNumberInPlace({
      target,
      value: person.sprintPoints,
      placeholder: "нет",
      allowEmpty: true,
      onSave: (value) => this.plugin.repository.setPersonSprintPoints(person.path, value),
      onClose: () => {
        this.editing = false;
        void this.render();
      },
    });
  }

  private amountCell(
    row: HTMLTableRowElement,
    value: number | undefined,
    round = false,
  ): HTMLTableCellElement {
    const cell = row.insertCell();
    if (value === undefined) {
      cell.setText("—");
      cell.addClass("is-muted");
    } else cell.setText(round ? String(Math.round(value)) : formatAmount(value));
    return cell;
  }
}

/** A person's norm at their share (`sprint_points × capacity`); absent without a norm. */
function sharedNorm(person: Person): number | undefined {
  return person.sprintPoints === undefined ? undefined : person.sprintPoints * person.capacity;
}

/** Opens the statistics of the team note at `teamPath`, or reveals the tab it already has. */
export async function openTeamStatsTab(workspace: Workspace, teamPath: string): Promise<void> {
  const existing = workspace.getLeavesOfType(TEAM_STATS_VIEW_TYPE).find((leaf) => {
    const view = leaf.view;
    if (view instanceof TeamStatsView && view.teamNotePath.length > 0) {
      return view.teamNotePath === teamPath;
    }
    return readTeam(leaf.getViewState().state) === teamPath;
  });
  if (existing) {
    await workspace.revealLeaf(existing);
    return;
  }
  const leaf = workspace.getLeaf("tab");
  await leaf.setViewState({
    type: TEAM_STATS_VIEW_TYPE,
    active: true,
    state: { team: teamPath } satisfies TeamStatsViewState,
  });
  await workspace.revealLeaf(leaf);
}
