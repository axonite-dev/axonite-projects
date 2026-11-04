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
} from "obsidian";
import type AxoniteProjectsPlugin from "@/main";
import {
  dutyDaysByEmail,
  forecastOf,
  formatAmount,
  sprintCapacity,
  sprintEnded,
  teamMembers,
  velocityHistory,
  velocityOf,
  MIN_VELOCITY_HISTORY,
  VELOCITY_HISTORY,
} from "@/capacity";
import { dayIndexOf, todayDayIndex } from "@/gantt";
import { INTEGRATIONS } from "@/integrations";
import { IntegrationModal } from "@/IntegrationModal";
import type { DutyShift } from "@/duty";
import type { Project } from "@/model";
import type { Sprint, Team } from "@/teams";
import { fillTeamMembersMenu, setTeamMember } from "@/teamMembersMenu";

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
 * Gantt, see `capacity.ts`): the team's person-days by member — absences, duties and
 * the `capacity` share taken off — and their sum; for a coming sprint the forecast in
 * points, for an ended one Jira's plan and fact and the switch leaving it out of the
 * velocity; under it the velocity history; at the bottom the Jira state. Re-reads the
 * vault whenever a note of the project changes while it is open.
 */
export class SprintCapacityModal extends Modal {
  private changedRef: EventRef | null = null;
  /** A redraw waits while the reason field is being typed into. */
  private redrawPending = false;
  private syncing = false;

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
    this.render();
    const redraw = debounce(() => this.requestRender(), 300, true);
    this.changedRef = this.app.metadataCache.on("changed", (file) => {
      const project = this.find()?.project;
      const dir = project ? project.path.slice(0, project.path.lastIndexOf("/") + 1) : "";
      if (dir && file.path.startsWith(dir)) redraw();
    });
  }

  onClose(): void {
    if (this.changedRef) this.app.metadataCache.offref(this.changedRef);
    this.contentEl.empty();
  }

  private requestRender(): void {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && this.contentEl.contains(active)) {
      this.redrawPending = true;
      return;
    }
    this.render();
  }

  private find(): { project: Project; team: Team; sprint: Sprint } | null {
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

  private render(): void {
    this.redrawPending = false;
    const { contentEl } = this;
    contentEl.empty();
    const found = this.find();
    const startIso = found?.sprint.start;
    const endIso = found?.sprint.end;
    if (!found || !startIso || !endIso) {
      this.setTitle("Капасити спринта");
      contentEl.createEl("p", { text: "Спринт не найден или у него нет дат." });
      return;
    }
    const { project, team, sprint } = found;
    const today = todayDayIndex();
    const ended = sprintEnded(sprint, today);
    const members = teamMembers(team, project.persons);

    this.setTitle(`Капасити ${sprint.title}`);
    const start = dayIndexOf(startIso);
    const end = dayIndexOf(endIso);

    const schedules: DutyShift[][] = [];
    for (const track of project.periodTracks) {
      if (!track.source || !track.schedule) continue;
      schedules.push(this.plugin.cachedDutyShifts(track.source, track.schedule)?.shifts ?? []);
    }
    const capacity = sprintCapacity(
      sprint,
      members,
      team.dutyLoad,
      dutyDaysByEmail(schedules, start, end),
    );
    const history = velocityHistory(team.sprints, ended ? today : start);
    const velocity = velocityOf(history);

    const meta = contentEl.createDiv({ cls: "axonite-projects-capacity-meta" });
    meta.setText(
      `${team.title} · ${formatSpan(start, end)} · ${workdaysPhrase(capacity?.workdays ?? 0)}`,
    );

    if (!capacity || members.length === 0) {
      contentEl.createEl("p", {
        cls: "axonite-projects-capacity-hint",
        text: "В команде пока нет участников.",
      });
    } else {
      this.renderTable(contentEl, capacity, velocity?.median, team);
    }
    this.renderMembersButton(contentEl, project, team);

    const cards = contentEl.createDiv({ cls: "axonite-projects-capacity-cards" });
    if (ended) this.renderFact(cards, sprint);
    else this.renderForecast(cards, capacity?.days ?? 0, velocity, history.length);
    this.renderHistory(cards, history, sprint, velocity?.median);

    if (ended) this.renderExclusion(contentEl, sprint);
    this.renderJira(contentEl, team);
  }

  private renderTable(
    parent: HTMLElement,
    capacity: NonNullable<ReturnType<typeof sprintCapacity>>,
    rate: number | undefined,
    team: Team,
  ): void {
    const { dutyLoad } = team;
    const table = parent.createEl("table", { cls: "axonite-projects-capacity-table" });
    const head = table.createTHead().insertRow();
    const headers = ["Сотрудник", "Отсутствия", "Дежурство", "Доля", "Чел-дни"];
    if (rate !== undefined) headers.push("SP");
    for (const text of headers) head.createEl("th", { text });
    setTooltip(head.cells[2], `Дни дежурства × ${formatAmount(dutyLoad)} (duty_load команды)`);
    setTooltip(head.cells[3], "capacity в заметке сотрудника");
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
      row.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        const menu = new Menu();
        menu.addItem((item) =>
          item
            .setTitle("Убрать из команды")
            .setIcon("user-minus")
            .onClick(
              () => void setTeamMember(this.plugin.repository, team, line.person.path, false),
            ),
        );
        menu.showAtMouseEvent(event);
      });
      this.cell(row, line.absenceDays > 0 ? `−${line.absenceDays}` : "—", line.absenceDays === 0);
      this.cell(
        row,
        line.dutyDays > 0 ? `−${formatAmount(line.dutyLoss)}` : "—",
        line.dutyDays === 0,
        line.dutyDays > 0 ? `Дней дежурства: ${line.dutyDays}` : undefined,
      );
      this.cell(row, formatAmount(line.share), line.share === 1);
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
   * «Участники» under the table: the project's persons with the members ticked, a click
   * adding or taking one out; «Новый сотрудник…» creates a person already in the team.
   * The popup redraws from the note change.
   */
  private renderMembersButton(parent: HTMLElement, project: Project, team: Team): void {
    const button = parent.createEl("button", { cls: "axonite-projects-capacity-members" });
    setIcon(button.createSpan(), "users");
    button.createSpan({ text: "Участники" });
    button.addEventListener("click", () => {
      const menu = new Menu();
      menu.setUseNativeMenu(false);
      fillTeamMembersMenu(menu, team, project.persons, this.plugin.repository, () =>
        this.plugin.promptNewPersonIn(project.folder, [team.path]),
      );
      const rect = button.getBoundingClientRect();
      menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
    });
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
    history: ReturnType<typeof velocityHistory>,
    current: Sprint,
    median: number | undefined,
  ): void {
    const card = parent.createDiv({ cls: "axonite-projects-capacity-card is-history" });
    card.createDiv({
      cls: "axonite-projects-capacity-card-label",
      text:
        median === undefined
          ? "SP на чел-день"
          : `SP на чел-день · медиана ${formatAmount(median)}`,
    });
    if (history.length === 0) {
      card.createDiv({ cls: "axonite-projects-capacity-card-note", text: "Истории пока нет." });
      return;
    }
    const bars = card.createDiv({ cls: "axonite-projects-capacity-bars" });
    const max = Math.max(...history.map((point) => point.rate), median ?? 0) || 1;
    const counted = new Set(
      history
        .filter((point) => !point.excluded)
        .slice(-VELOCITY_HISTORY)
        .map((point) => point.sprint.path),
    );
    for (const point of history) {
      const item = bars.createDiv({ cls: "axonite-projects-capacity-bar" });
      item.toggleClass("is-excluded", point.excluded);
      item.toggleClass("is-uncounted", !point.excluded && !counted.has(point.sprint.path));
      item.toggleClass("is-current", point.sprint.path === current.path);
      const column = item.createDiv({ cls: "axonite-projects-capacity-bar-column" });
      column.style.height = `${Math.max(4, Math.round((point.rate / max) * 100))}%`;
      item.createDiv({ cls: "axonite-projects-capacity-bar-label", text: point.sprint.title });
      const tip = [
        `${point.sprint.title}: ${formatAmount(point.rate)} SP/чел-день`,
        `${formatAmount(point.sprint.donePoints ?? 0)} SP за ${formatAmount(point.sprint.capacityDays ?? 0)} чел-дн`,
      ];
      if (point.excluded) {
        tip.push(
          `Не учитывается${point.sprint.velocityExcludeReason ? `: ${point.sprint.velocityExcludeReason}` : ""}`,
        );
      }
      setTooltip(item, tip.join("\n"));
      item.addEventListener("click", () => {
        this.sprintPath = point.sprint.path;
        this.render();
      });
    }
  }

  private renderExclusion(parent: HTMLElement, sprint: Sprint): void {
    let reason = sprint.velocityExcludeReason ?? "";
    const save = async (excluded: boolean): Promise<void> => {
      try {
        await this.plugin.repository.setSprintExclusion(sprint.path, excluded, reason);
      } catch (error) {
        console.error(error);
        new Notice("Axonite Projects: не удалось сохранить спринт. Подробности в консоли.");
      }
    };
    new Setting(parent)
      .setName("Не учитывать в скорости")
      .setDesc("Провальный спринт: виден в истории, но не влияет на прогноз.")
      .addToggle((toggle) =>
        toggle.setValue(sprint.velocityExclude).onChange((value) => void save(value)),
      );
    if (!sprint.velocityExclude) return;
    new Setting(parent).setName("Причина").addText((text) => {
      text.setPlaceholder("Инцидент, смена скоупа…").setValue(reason);
      text.onChange((value) => (reason = value));
      const commit = (): void => {
        if (reason.trim() !== (sprint.velocityExcludeReason ?? "")) void save(true);
        else if (this.redrawPending) this.render();
      };
      text.inputEl.addEventListener("blur", commit);
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter") text.inputEl.blur();
      });
    });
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
              new IntegrationModal(this.app, this.plugin, "jira", () => this.render()).open(),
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
    this.render();
    try {
      await this.plugin.syncVelocity(false, this.teamPath);
    } finally {
      this.syncing = false;
      // The written frontmatter reaches the metadata cache a moment later.
      window.setTimeout(() => this.render(), 400);
    }
  }
}
