import {
  App,
  debounce,
  EventRef,
  Menu,
  Modal,
  Notice,
  setIcon,
  setTooltip,
  Setting,
  TextComponent,
} from "obsidian";
import type AxoniteProjectsPlugin from "@/main";
import {
  dutyDaysByEmail,
  forecastOf,
  formatAmount,
  snapshotWindow,
  sprintCapacity,
  sprintEnded,
  teamParticipants,
  velocityChart,
  velocityHistory,
  velocityOf,
  MIN_VELOCITY_HISTORY,
  VELOCITY_HISTORY,
} from "@/capacity";
import { dayIndexOf, todayDayIndex } from "@/gantt";
import { asShare } from "@/model";
import {
  addRosterRow,
  findRosterRow,
  formatShare,
  removeRosterRow,
  RosterTable,
  setRosterShare,
  SprintParticipant,
} from "@/sprintRoster";
import { INTEGRATIONS } from "@/integrations";
import { IntegrationModal } from "@/IntegrationModal";
import type { DutyShift } from "@/duty";
import type { Project } from "@/model";
import { splitSprintTitle, type Sprint, type Team } from "@/teams";
import { fillTeamMembersMenu, setTeamMember } from "@/teamMembersMenu";
import type { Person } from "@/persons";

/** What the popup draws: the sprint, its team and project, and who takes part. */
interface Found {
  project: Project;
  team: Team;
  sprint: Sprint;
  participants: SprintParticipant[];
  /** The roster is the note's table (else the team's members, a preview). */
  explicit: boolean;
  problems: string[];
}

const MONTHS_SHORT = [
  "янв",
  "фев",
  "мар",
  "апр",
  "мая",
  "июн",
  "июл",
  "авг",
  "сен",
  "окт",
  "ноя",
  "дек",
];

/** «10–21 ноя», «28 окт – 7 ноя», years shown only when they differ. */
function formatSpan(start: number, end: number): string {
  const a = new Date(start * 86_400_000);
  const b = new Date(end * 86_400_000);
  const day = (d: Date): string => String(d.getUTCDate());
  const month = (d: Date): string => MONTHS_SHORT[d.getUTCMonth()];
  if (a.getUTCFullYear() !== b.getUTCFullYear()) {
    return `${day(a)} ${month(a)} ${a.getUTCFullYear()} – ${day(b)} ${month(b)} ${b.getUTCFullYear()}`;
  }
  if (a.getUTCMonth() !== b.getUTCMonth()) return `${day(a)} ${month(a)} – ${day(b)} ${month(b)}`;
  return `${day(a)}–${day(b)} ${month(b)}`;
}

/** «1 рабочий день», «3 рабочих дня», «10 рабочих дней». */
function workdaysPhrase(count: number): string {
  const tens = count % 100;
  const ones = count % 10;
  if (tens < 11 || tens > 14) {
    if (ones === 1) return `${count} рабочий день`;
    if (ones >= 2 && ones <= 4) return `${count} рабочих дня`;
  }
  return `${count} рабочих дней`;
}

/** `HH:MM` of a moment. */
function clock(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/**
 * The capacity popup of a team's sprint (from the sprint cell's gauge icon on the
 * Gantt, see `capacity.ts`): the person-days of the sprint's participants (its roster,
 * see `sprintRoster.ts`, else the team's members) — absences, duties and the share
 * taken off — and their sum, the roster edited in place (a share's cell, the row's
 * menu, «Участники»); for a coming sprint the forecast in
 * points, for an ended one Jira's plan and fact and the switch leaving it out of the
 * velocity; under it the velocity history; at the bottom the Jira state. Re-reads the
 * vault whenever a note of the project changes while it is open.
 */
export class SprintCapacityModal extends Modal {
  private changedRef: EventRef | null = null;
  /** A redraw waits while the reason field is being typed into. */
  private redrawPending = false;
  /** Watches the history bars' width to shorten their labels (see `fitBarLabels`). */
  private barsObserver: ResizeObserver | null = null;
  private syncing = false;
  /** Bumped by every render, so a slower read of the roster never draws over a newer one. */
  private renderToken = 0;

  constructor(
    app: App,
    private readonly plugin: AxoniteProjectsPlugin,
    private readonly projectFolder: string,
    private readonly teamPath: string,
    private sprintPath: string,
  ) {
    super(app);
    this.modalEl.addClass("axonite-projects-capacity-modal");
  }

  onOpen(): void {
    this.scope.register([], "ArrowLeft", () => this.step(-1));
    this.scope.register([], "ArrowRight", () => this.step(1));
    void this.render();
    const redraw = debounce(() => this.requestRender(), 300, true);
    this.changedRef = this.app.metadataCache.on("changed", (file) => {
      const project = this.findNotes()?.project;
      const dir = project ? project.path.slice(0, project.path.lastIndexOf("/") + 1) : "";
      if (dir && file.path.startsWith(dir)) redraw();
    });
  }

  onClose(): void {
    this.barsObserver?.disconnect();
    this.barsObserver = null;
    if (this.changedRef) this.app.metadataCache.offref(this.changedRef);
    this.contentEl.empty();
  }

  private requestRender(): void {
    // Only a text field being typed into holds the redraw — a toggle keeps the focus after a click.
    const active = document.activeElement;
    if (
      active instanceof HTMLInputElement &&
      active.type !== "checkbox" &&
      this.contentEl.contains(active)
    ) {
      this.redrawPending = true;
      return;
    }
    void this.render();
  }

  /** Shows another sprint of the team in the same popup. */
  private showSprint(path: string): void {
    if (path === this.sprintPath) return;
    this.sprintPath = path;
    void this.render();
  }

  /** The team's dated sprints (sorted by start) and where the shown one stands among them. */
  private neighbours(team: Team, sprint: Sprint): { previous?: Sprint; next?: Sprint } {
    const dated = team.sprints.filter((item) => item.start && item.end);
    const index = dated.findIndex((item) => item.path === sprint.path);
    return index < 0 ? {} : { previous: dated[index - 1], next: dated[index + 1] };
  }

  /**
   * ← / → step to the team's previous / next sprint, unless a text field has the focus
   * (then the arrow moves its caret). Returns `false` to stop the key once handled.
   */
  private step(direction: -1 | 1): boolean {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return true;
    const notes = this.findNotes();
    if (!notes) return true;
    const { previous, next } = this.neighbours(notes.team, notes.sprint);
    const target = direction < 0 ? previous : next;
    if (target) this.showSprint(target.path);
    return false;
  }

  /** The title with the previous / next sprint buttons beside it. */
  private renderTitle(team: Team, sprint: Sprint): void {
    const { titleEl } = this;
    titleEl.empty();
    titleEl.addClass("axonite-projects-capacity-title");
    titleEl.createSpan({ text: `Капасити ${sprint.title}` });
    const nav = titleEl.createDiv({ cls: "axonite-projects-capacity-nav" });
    const { previous, next } = this.neighbours(team, sprint);
    const button = (icon: string, tip: string, target: Sprint | undefined): void => {
      const el = nav.createDiv({ cls: "clickable-icon" });
      setIcon(el, icon);
      if (!target) {
        el.addClass("is-disabled");
        return;
      }
      setTooltip(el, `${tip}: ${target.title}`);
      el.addEventListener("click", () => this.showSprint(target.path));
    };
    button("chevron-left", "Предыдущий спринт (←)", previous);
    button("chevron-right", "Следующий спринт (→)", next);
  }

  private findNotes(): { project: Project; team: Team; sprint: Sprint } | null {
    let projects: Project[];
    try {
      projects = this.plugin.repository.buildTree().projects;
    } catch {
      return null;
    }
    const project = projects.find((p) => p.folder === this.projectFolder);
    const team = project?.teams.find((t) => t.path === this.teamPath);
    const sprint = team?.sprints.find((s) => s.path === this.sprintPath);
    return project && team && sprint ? { project, team, sprint } : null;
  }

  /** The notes and the sprint's participants, read from the vault. */
  private async find(): Promise<Found | null> {
    const notes = this.findNotes();
    if (!notes) return null;
    try {
      const roster = await this.plugin.repository.sprintParticipants(
        notes.project,
        notes.team,
        notes.sprint,
      );
      return { ...notes, ...roster };
    } catch (error) {
      console.error(error);
      return {
        ...notes,
        participants: teamParticipants(notes.team, notes.project.persons),
        explicit: false,
        problems: ["не удалось прочитать заметку спринта"],
      };
    }
  }

  private async render(): Promise<void> {
    const token = ++this.renderToken;
    const found = await this.find();
    if (token !== this.renderToken) return;
    this.redrawPending = false;
    const { contentEl } = this;
    contentEl.empty();
    const startIso = found?.sprint.start;
    const endIso = found?.sprint.end;
    if (!found || !startIso || !endIso) {
      this.setTitle("Капасити спринта");
      contentEl.createEl("p", { text: "Спринт не найден или у него нет дат." });
      return;
    }
    const { project, team, sprint, participants } = found;
    const today = todayDayIndex();
    const ended = sprintEnded(sprint, today);

    this.renderTitle(team, sprint);
    const start = dayIndexOf(startIso);
    const end = dayIndexOf(endIso);

    const schedules: DutyShift[][] = [];
    for (const track of project.periodTracks) {
      if (!track.source || !track.schedule) continue;
      schedules.push(this.plugin.cachedDutyShifts(track.source, track.schedule)?.shifts ?? []);
    }
    const capacity = sprintCapacity(
      sprint,
      participants,
      team.dutyLoad,
      dutyDaysByEmail(schedules, start, end),
    );
    const history = velocityHistory(team.sprints, ended ? today : start);
    const velocity = velocityOf(history);

    const meta = contentEl.createDiv({ cls: "axonite-projects-capacity-meta" });
    meta.setText(
      `${team.title} · ${formatSpan(start, end)} · ${workdaysPhrase(capacity?.workdays ?? 0)}`,
    );

    if (!capacity || participants.length === 0) {
      contentEl.createEl("p", {
        cls: "axonite-projects-capacity-hint",
        text: found.explicit ? "В спринте нет участников." : "В команде пока нет участников.",
      });
    } else {
      this.renderTable(contentEl, capacity, velocity?.median, found);
    }
    this.renderRosterNote(contentEl, found);
    this.renderMembersButton(contentEl, found);

    const cards = contentEl.createDiv({ cls: "axonite-projects-capacity-cards" });
    if (ended) this.renderFact(cards, sprint);
    else this.renderForecast(cards, capacity?.days ?? 0, velocity, history.length);
    this.renderHistory(cards, team, sprint, history, velocity?.median);

    this.renderExclusion(contentEl, sprint, ended);
    this.renderJira(contentEl, team);
  }

  private renderTable(
    parent: HTMLElement,
    capacity: NonNullable<ReturnType<typeof sprintCapacity>>,
    rate: number | undefined,
    found: Found,
  ): void {
    const { team } = found;
    const { dutyLoad } = team;
    const table = parent.createEl("table", { cls: "axonite-projects-capacity-table" });
    const head = table.createTHead().insertRow();
    const headers = ["Сотрудник", "Отсутствия", "Дежурство", "Доля", "Чел-дни"];
    if (rate !== undefined) headers.push("SP");
    for (const text of headers) head.createEl("th", { text });
    setTooltip(head.cells[2], `Дни дежурства × ${formatAmount(dutyLoad)} (duty_load команды)`);
    setTooltip(head.cells[3], "Доля времени в этом спринте");
    const body = table.createTBody();
    for (const line of capacity.persons) {
      const row = body.insertRow();
      const name = row.insertCell();
      const link = name.createEl("a", { text: line.person.title, cls: "internal-link" });
      link.addEventListener("click", (event) => {
        event.preventDefault();
        void this.app.workspace.openLinkText(line.person.path, "", false);
        this.close();
      });
      if (line.guest) {
        name.createSpan({ cls: "axonite-projects-capacity-guest", text: "гость" });
      }
      if (line.comment) setTooltip(name, line.comment);
      row.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        const menu = new Menu();
        menu.addItem((item) =>
          item
            .setTitle("Убрать из спринта")
            .setIcon("user-x")
            .onClick(() => void this.setParticipant(found, line.person, false)),
        );
        if (team.memberPaths.includes(line.person.path)) {
          menu.addItem((item) =>
            item
              .setTitle("Убрать из команды")
              .setIcon("user-minus")
              .onClick(
                () => void setTeamMember(this.plugin.repository, team, line.person.path, false),
              ),
          );
        }
        menu.showAtMouseEvent(event);
      });
      this.cell(row, line.absenceDays > 0 ? `−${line.absenceDays}` : "—", line.absenceDays === 0);
      this.cell(
        row,
        line.dutyDays > 0 ? `−${formatAmount(line.dutyLoss)}` : "—",
        line.dutyDays === 0,
        line.dutyDays > 0 ? `Дней дежурства: ${line.dutyDays}` : undefined,
      );
      this.shareCell(row, line.share, found, line.person);
      this.cell(row, formatAmount(line.days));
      if (rate !== undefined) this.cell(row, String(Math.round(line.days * rate)));
    }
    const foot = table.createTFoot().insertRow();
    foot.insertCell().setText("Команда");
    const absences = capacity.persons.reduce((sum, line) => sum + line.absenceDays, 0);
    const duty = capacity.persons.reduce((sum, line) => sum + line.dutyLoss, 0);
    this.cell(foot, absences > 0 ? `−${absences}` : "—");
    this.cell(foot, duty > 0 ? `−${formatAmount(duty)}` : "—");
    foot.insertCell();
    this.cell(foot, formatAmount(capacity.days));
    if (rate !== undefined) this.cell(foot, String(Math.round(capacity.days * rate)));
    if (rate !== undefined) {
      parent.createDiv({
        cls: "axonite-projects-capacity-hint",
        text: "SP по людям — справочно: скорость команды между людьми не делится.",
      });
    }
  }

  /**
   * A share's cell: the share as a percentage, a click turning it into a field — Enter
   * or leaving it writes the roster, Escape gives up.
   */
  private shareCell(row: HTMLTableRowElement, share: number, found: Found, person: Person): void {
    const cell = row.insertCell();
    cell.addClass("axonite-projects-capacity-share");
    cell.setText(formatShare(share));
    if (share === 1) cell.addClass("is-muted");
    setTooltip(cell, "Доля в спринте — щёлкните, чтобы изменить");
    cell.addEventListener("click", () => {
      if (cell.querySelector("input")) return;
      cell.empty();
      const input = cell.createEl("input", { type: "text", value: formatShare(share) });
      input.select();
      let done = false;
      const finish = (save: boolean): void => {
        if (done) return;
        done = true;
        const value = asShare(input.value.trim().replace(",", "."));
        if (save && value !== undefined && value !== share) {
          void this.editRoster(found, (table, resolve) => {
            const target = findRosterRow(table, person, resolve);
            if (target) setRosterShare(table, target, value);
          });
        } else {
          if (save && value === undefined) new Notice(`Не понял долю «${input.value}».`);
          void this.render();
        }
      };
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") finish(true);
        else if (event.key === "Escape") {
          event.stopPropagation();
          finish(false);
        }
      });
      input.addEventListener("blur", () => finish(true));
    });
  }

  /** Where the roster comes from, and the rows of the note's table that could not be read. */
  private renderRosterNote(parent: HTMLElement, found: Found): void {
    const note = parent.createDiv({ cls: "axonite-projects-capacity-hint" });
    if (found.explicit) {
      note.appendText("Состав — таблица «Участники» в ");
      const link = note.createEl("a", { text: "заметке спринта", cls: "internal-link" });
      link.addEventListener("click", (event) => {
        event.preventDefault();
        void this.app.workspace.openLinkText(found.sprint.path, "", false);
        this.close();
      });
      note.appendText(".");
    } else {
      note.setText(
        "Состав по команде. Он запишется в заметку спринта, когда спринт начнётся или его поправят здесь.",
      );
    }
    for (const problem of found.problems) {
      parent.createDiv({ cls: "axonite-projects-capacity-hint mod-warning", text: problem });
    }
  }

  /**
   * «Участники» under the table: the project's persons with the sprint's participants
   * ticked, a click adding one (a guest, when not in the team) or taking them out;
   * «Новый сотрудник…» creates a person (ticked into the team by default) and adds them;
   * «Команда» is the team's own members list. The popup redraws from the note change.
   */
  private renderMembersButton(parent: HTMLElement, found: Found): void {
    const { project, team, participants } = found;
    const button = parent.createEl("button", { cls: "axonite-projects-capacity-members" });
    setIcon(button.createSpan(), "users");
    button.createSpan({ text: "Участники" });
    button.addEventListener("click", () => {
      const menu = new Menu();
      menu.setUseNativeMenu(false);
      const taking = new Set(participants.map((line) => line.person.path));
      for (const person of project.persons) {
        const inSprint = taking.has(person.path);
        const guest = !team.memberPaths.includes(person.path);
        menu.addItem((item) =>
          item
            .setTitle(guest ? `${person.title} · гость` : person.title)
            .setIcon("user")
            .setChecked(inSprint)
            .onClick(() => void this.setParticipant(found, person, !inSprint)),
        );
      }
      if (project.persons.length > 0) menu.addSeparator();
      menu.addItem((item) =>
        item
          .setTitle("Новый сотрудник…")
          .setIcon("user-plus")
          .onClick(async () => {
            const person = await this.plugin.promptNewPersonIn(project.folder, [team.path]);
            if (person) {
              await this.setParticipant(found, person, true, !person.teamPaths.includes(team.path));
            }
          }),
      );
      menu.addItem((item) => {
        item.setTitle("Команда").setIcon("users");
        // `setSubmenu` exists at runtime (Obsidian ≥ 1.4) but not in the public typings.
        const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
        fillTeamMembersMenu(submenu, team, project.persons, this.plugin.repository, () =>
          this.plugin.promptNewPersonIn(project.folder, [team.path]),
        );
      });
      const rect = button.getBoundingClientRect();
      menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
    });
  }

  /**
   * Adds `person` to the sprint's roster with their `capacity` (a guest unless in the
   * team, or as `guest` says), or takes them out.
   */
  private setParticipant(
    found: Found,
    person: Person,
    take: boolean,
    guest = !found.team.memberPaths.includes(person.path),
  ): Promise<void> {
    return this.editRoster(found, (table, resolve, linkTo) => {
      if (!take) {
        // Every row naming the person: a repeated one would keep them in.
        for (let row; (row = findRosterRow(table, person, resolve)); ) removeRosterRow(table, row);
        return;
      }
      if (findRosterRow(table, person, resolve)) return;
      const link = linkTo(person.path);
      if (link) addRosterRow(table, { link, share: person.capacity, guest });
    });
  }

  /**
   * Writes a change of the sprint's roster (the first one fixes the team's members into
   * the note). An ended sprint whose person-days the velocity sync still keeps loses its
   * `capacity_days`, and the sync takes it anew from the changed roster.
   */
  private async editRoster(
    found: Found,
    edit: (
      table: RosterTable,
      resolve: (linkpath: string) => string | null,
      linkTo: (path: string) => string | null,
    ) => void,
  ): Promise<void> {
    const { project, team, sprint } = found;
    const repository = this.plugin.repository;
    const resolve = repository.linkResolver(sprint.path);
    try {
      await repository.updateSprintRoster(
        sprint.path,
        teamParticipants(team, project.persons),
        (table, linkTo) => edit(table, resolve, linkTo),
      );
      const today = todayDayIndex();
      const kept = snapshotWindow(team.sprints, today).some((s) => s.path === sprint.path);
      if (kept && sprint.capacityDays !== undefined) {
        await repository.clearSprintCapacityDays(sprint.path);
        // The cleared frontmatter reaches the metadata cache a moment later.
        await new Promise((done) => window.setTimeout(done, 300));
        await this.sync();
      }
    } catch (error) {
      console.error(error);
      new Notice(
        `Axonite Projects: не удалось изменить состав спринта. ${error instanceof Error ? error.message : ""}`,
      );
      void this.render();
    }
  }

  private cell(row: HTMLTableRowElement, text: string, muted = false, tooltip?: string): void {
    const cell = row.insertCell();
    cell.setText(text);
    if (muted) cell.addClass("is-muted");
    if (tooltip) setTooltip(cell, tooltip);
  }

  private renderForecast(
    parent: HTMLElement,
    days: number,
    velocity: ReturnType<typeof velocityOf>,
    historyCount: number,
  ): void {
    const card = parent.createDiv({ cls: "axonite-projects-capacity-card" });
    card.createDiv({ cls: "axonite-projects-capacity-card-label", text: "Прогноз" });
    if (!velocity) {
      card.createDiv({
        cls: "axonite-projects-capacity-card-value",
        text: `${formatAmount(days)} чел-дн`,
      });
      card.createDiv({
        cls: "axonite-projects-capacity-card-note",
        text:
          `Прогноз в SP появится, когда наберётся ${MIN_VELOCITY_HISTORY} закрытых спринта ` +
          `с очками из Jira (сейчас ${historyCount}).`,
      });
      return;
    }
    const forecast = forecastOf(days, velocity);
    card.createDiv({ cls: "axonite-projects-capacity-card-value", text: `~${forecast.points} SP` });
    card.createDiv({
      cls: "axonite-projects-capacity-card-note",
      text: `диапазон ${forecast.low}–${forecast.high} · ${formatAmount(days)} чел-дн`,
    });
  }

  private renderFact(parent: HTMLElement, sprint: Sprint): void {
    const card = parent.createDiv({ cls: "axonite-projects-capacity-card" });
    card.createDiv({ cls: "axonite-projects-capacity-card-label", text: "Факт" });
    const done = sprint.donePoints;
    card.createDiv({
      cls: "axonite-projects-capacity-card-value",
      text: done === undefined ? "— SP" : `${formatAmount(done)} SP`,
    });
    const notes: string[] = [];
    if (sprint.plannedPoints !== undefined)
      notes.push(`план ${formatAmount(sprint.plannedPoints)}`);
    if (sprint.capacityDays !== undefined)
      notes.push(`${formatAmount(sprint.capacityDays)} чел-дн`);
    if (done === undefined) notes.push("нет данных из Jira");
    card.createDiv({ cls: "axonite-projects-capacity-card-note", text: notes.join(" · ") });
  }

  private renderHistory(
    parent: HTMLElement,
    team: Team,
    current: Sprint,
    history: ReturnType<typeof velocityHistory>,
    median: number | undefined,
  ): void {
    const today = todayDayIndex();
    const chart = velocityChart(team.sprints, current, today);
    const card = parent.createDiv({ cls: "axonite-projects-capacity-card is-history" });
    card.createDiv({
      cls: "axonite-projects-capacity-card-label",
      text:
        median === undefined
          ? "SP на чел-день"
          : `SP на чел-день · медиана ${formatAmount(median)}`,
    });
    if (!chart.some((item) => item.rate !== undefined)) {
      card.createDiv({ cls: "axonite-projects-capacity-card-note", text: "Истории пока нет." });
    }
    if (chart.length === 0) return;
    const bars = card.createDiv({ cls: "axonite-projects-capacity-bars" });
    const fitted: { el: HTMLElement; readable: string; width?: number }[] = [];
    const max = Math.max(...chart.map((item) => item.rate ?? 0), median ?? 0) || 1;
    const counted = new Set(
      history
        .filter((point) => !point.excluded)
        .slice(-VELOCITY_HISTORY)
        .map((point) => point.sprint.path),
    );
    for (const { sprint, state, rate } of chart) {
      const item = bars.createDiv({ cls: `axonite-projects-capacity-bar is-${state}` });
      item.toggleClass("is-excluded", state === "done" && sprint.velocityExclude);
      item.toggleClass("is-current", sprint.path === current.path);
      const column = item.createDiv({ cls: "axonite-projects-capacity-bar-column" });
      // An unfinished sprint stands at the median — what it is expected to make.
      const height =
        rate !== undefined
          ? (rate / max) * 100
          : state === "nodata"
            ? 0
            : median !== undefined
              ? (median / max) * 100
              : 50;
      column.style.height = `${Math.max(4, Math.round(height))}%`;
      const label = item.createDiv({ cls: "axonite-projects-capacity-bar-label" });
      const parts = splitSprintTitle(sprint.title);
      if (parts) {
        label.addClass("is-split");
        label.createSpan({ cls: "axonite-projects-sprint-head", text: parts.head });
        label.createSpan({ cls: "axonite-projects-sprint-gap", text: parts.gap });
        label.createSpan({ cls: "axonite-projects-sprint-number", text: parts.number });
        if (parts.readable !== sprint.title) {
          fitted.push({ el: label, readable: parts.readable });
        }
      } else {
        label.setText(sprint.title);
      }
      const tip = [sprint.title];
      if (state === "done") {
        tip[0] += `: ${formatAmount(rate ?? 0)} SP/чел-день`;
        tip.push(
          `${formatAmount(sprint.donePoints ?? 0)} SP за ${formatAmount(sprint.capacityDays ?? 0)} чел-дн`,
        );
        if (sprint.velocityExclude) {
          tip.push(
            `Не учитывается${sprint.velocityExcludeReason ? `: ${sprint.velocityExcludeReason}` : ""}`,
          );
        } else if (!counted.has(sprint.path)) {
          tip.push("Не входит в медиану");
        }
      } else {
        tip.push(
          state === "running"
            ? "Идёт, итогов пока нет"
            : state === "future"
              ? "Ещё не начался"
              : "Нет данных: очков из Jira или чел-дней",
        );
      }
      setTooltip(item, tip.join("\n"));
      item.addEventListener("click", () => this.showSprint(sprint.path));
    }
    this.fitBarLabels(bars, fitted);
  }

  /**
   * Keeps the history's sprint labels readable as on the Gantt: the head is ellipsized
   * before the number, and a bar narrower than the shortest readable form («OTA… 52»)
   * shows the number alone. Rechecked whenever the bars change width.
   */
  private fitBarLabels(
    bars: HTMLElement,
    labels: { el: HTMLElement; readable: string; width?: number }[],
  ): void {
    this.barsObserver?.disconnect();
    this.barsObserver = null;
    if (labels.length === 0) return;
    const probe = bars.createSpan({ cls: "axonite-projects-capacity-bar-label is-probe" });
    const fit = (): void => {
      for (const label of labels) {
        if (label.width === undefined || label.width === 0) {
          probe.setText(label.readable);
          label.width = probe.offsetWidth;
        }
        const room = label.el.parentElement?.clientWidth ?? 0;
        label.el.toggleClass("is-number-only", room > 0 && room < label.width);
      }
    };
    this.barsObserver = new ResizeObserver(fit);
    this.barsObserver.observe(bars);
  }

  /**
   * «Не учитывать в скорости» and its reason. Always drawn, so stepping between sprints
   * does not make the popup jump: greyed out while the sprint is not over, and the
   * reason greyed out while the sprint counts.
   */
  private renderExclusion(parent: HTMLElement, sprint: Sprint, ended: boolean): void {
    let reason = sprint.velocityExcludeReason ?? "";
    const save = async (excluded: boolean): Promise<void> => {
      try {
        await this.plugin.repository.setSprintExclusion(sprint.path, excluded, reason);
      } catch (error) {
        console.error(error);
        new Notice("Axonite Projects: не удалось сохранить спринт. Подробности в консоли.");
      }
    };
    let reasonRow: Setting | null = null;
    let reasonField: TextComponent | null = null;
    // The reason opens as soon as the toggle is on, not after the note is written and read back.
    const setEditable = (editable: boolean): void => {
      reasonRow?.settingEl.toggleClass("axonite-projects-capacity-inactive", !editable);
      reasonRow?.setDisabled(!editable);
      reasonField?.setDisabled(!editable);
    };
    const toggleRow = new Setting(parent)
      .setName("Не учитывать в скорости")
      .setDesc("Провальный спринт: виден в истории, но не влияет на прогноз.")
      .addToggle((toggle) =>
        toggle
          .setValue(ended && sprint.velocityExclude)
          .setDisabled(!ended)
          .onChange((value) => {
            setEditable(value);
            void save(value);
          }),
      );
    if (!ended) {
      toggleRow.setDisabled(true);
      toggleRow.settingEl.addClass("axonite-projects-capacity-inactive");
      setTooltip(toggleRow.settingEl, "Спринт ещё не закончился");
    }
    reasonRow = new Setting(parent).setName("Причина").addText((text) => {
      reasonField = text;
      text.setPlaceholder("Инцидент, смена скоупа…").setValue(ended ? reason : "");
      text.onChange((value) => (reason = value));
      const commit = (): void => {
        if (reason.trim() !== (sprint.velocityExcludeReason ?? "")) void save(true);
        else if (this.redrawPending) void this.render();
      };
      text.inputEl.addEventListener("blur", commit);
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter") text.inputEl.blur();
      });
    });
    setEditable(ended && sprint.velocityExclude);
  }

  private renderJira(parent: HTMLElement, team: Team): void {
    const footer = new Setting(parent).setClass("axonite-projects-capacity-jira");
    const auth = this.plugin.integrationAuth("jira");
    if (!auth) {
      footer
        .setName("Jira не настроена")
        .setDesc("Без неё считаются только человеко-дни.")
        .addButton((button) =>
          button
            .setButtonText("Настроить")
            .onClick(() =>
              new IntegrationModal(this.app, this.plugin, "jira", () => void this.render()).open(),
            ),
        );
      return;
    }
    if (!team.jiraBoard) {
      footer.setName("Доска Jira").setDesc("Откуда брать сторипоинты команды.");
      footer.addDropdown((dropdown) => {
        dropdown.addOption("", "Загружаю…").setDisabled(true);
        const velocity = INTEGRATIONS.jira.velocity;
        if (!velocity) return;
        velocity
          .listBoards(auth)
          .then((boards) => {
            dropdown.selectEl.empty();
            dropdown.addOption("", "Выберите доску");
            const sorted = [...boards].sort(
              (a, b) =>
                Number(b.type === "scrum") - Number(a.type === "scrum") ||
                a.name.localeCompare(b.name),
            );
            for (const board of sorted) {
              dropdown.addOption(
                board.id,
                board.type ? `${board.name} (${board.type})` : board.name,
              );
            }
            dropdown.setDisabled(false);
          })
          .catch((error: unknown) => {
            dropdown.selectEl.empty();
            dropdown.addOption("", "Не удалось загрузить");
            footer.setDesc(error instanceof Error ? error.message : String(error));
            footer.descEl.addClass("mod-warning");
          });
        dropdown.onChange(async (value) => {
          if (!value) return;
          try {
            await this.plugin.repository.setTeamJiraBoard(team.path, value);
            await new Promise((resolve) => window.setTimeout(resolve, 300));
            await this.sync();
          } catch (error) {
            console.error(error);
            new Notice("Axonite Projects: не удалось сохранить доску. Подробности в консоли.");
          }
        });
      });
      return;
    }
    const state = this.plugin.velocityState.get(team.path);
    footer.setName(`Jira · доска ${team.jiraBoard}`);
    if (this.syncing) footer.setDesc("Обновляю…");
    else if (state?.error) {
      footer.setDesc(state.error);
      footer.descEl.addClass("mod-warning");
    } else if (state) footer.setDesc(`Обновлено в ${clock(state.at)}.`);
    else footer.setDesc("Обновляется при запуске и раз в час.");
    footer.addExtraButton((button) => {
      button.setIcon("refresh-cw").setTooltip("Обновить из Jira").setDisabled(this.syncing);
      button.onClick(() => void this.sync());
    });
  }

  /** Runs the team's velocity sync and redraws once its writes have been parsed. */
  private async sync(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    void this.render();
    try {
      await this.plugin.syncVelocity(false, this.teamPath);
    } finally {
      this.syncing = false;
      // The written frontmatter reaches the metadata cache a moment later.
      window.setTimeout(() => void this.render(), 400);
    }
  }
}
