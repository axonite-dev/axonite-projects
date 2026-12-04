import { openSprintPlanTab, SPRINT_PLAN_ICON } from "@/SprintPlanView";
import { openTeamStatsTab, TEAM_STATS_ICON } from "@/TeamStatsView";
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
  commitmentOf,
  dutyDaysByEmail,
  forecastOf,
  personPoints,
  POINTS_SOURCE_TEXT,
  CHART_STAT_WINDOWS,
  formatAmount,
  median,
  pointsHistory,
  snapshotWindow,
  sprintCapacity,
  sprintEnded,
  teamParticipants,
  velocityChart,
  velocityHistory,
  velocityOf,
  MIN_VELOCITY_HISTORY,
} from "@/capacity";
import { dayIndexOf, todayDayIndex } from "@/gantt";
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
export function formatSpan(start: number, end: number): string {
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
export function workdaysPhrase(count: number): string {
  const tens = count % 100;
  const ones = count % 10;
  if (tens < 11 || tens > 14) {
    if (ones === 1) return `${count} рабочий день`;
    if (ones >= 2 && ones <= 4) return `${count} рабочих дня`;
  }
  return `${count} рабочих дней`;
}

/** `HH:MM` of a moment. */
/** «спринт» agreeing with `count`: 1 спринт, 3 спринта, 5 спринтов. */
function sprintsWord(count: number): string {
  const tens = count % 100;
  const ones = count % 10;
  if (tens < 11 || tens > 14) {
    if (ones === 1) return "спринт";
    if (ones >= 2 && ones <= 4) return "спринта";
  }
  return "спринтов";
}

/**
 * A share typed as whole percent, as the table shows it: «50» is half. Only digits,
 * 0…100, returned as 0…1; `undefined` for anything else (an empty field included).
 */
/** The stops of the slider under a share's field, in percent. */
const SHARE_PRESETS = [0, 10, 25, 30, 50, 60, 75, 90, 100] as const;

function parsePercentShare(text: string): number | undefined {
  const value = text.trim();
  if (!/^\d{1,3}$/.test(value)) return undefined;
  const percent = Number(value);
  return percent <= 100 ? percent / 100 : undefined;
}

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
  private syncing = false;
  /** Bumped by every render, so a slower read of the roster never draws over a newer one. */
  private renderToken = 0;
  /** Closes the share's field and dropdown, if one is open, giving the edit up. */
  private closeShareEditor: (() => void) | null = null;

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
    this.closeShareEditor?.();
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
    const plan = titleEl.createDiv({ cls: "clickable-icon axonite-projects-capacity-plan" });
    setIcon(plan, SPRINT_PLAN_ICON);
    setTooltip(plan, "Спланировать спринт");
    plan.addEventListener("click", () => {
      this.close();
      void openSprintPlanTab(this.app.workspace, sprint.path);
    });
    const stats = titleEl.createDiv({ cls: "clickable-icon" });
    setIcon(stats, TEAM_STATS_ICON);
    setTooltip(stats, "Статистика команды по людям");
    stats.addEventListener("click", () => {
      this.close();
      void openTeamStatsTab(this.app.workspace, team.path);
    });
  }

  /** The chart's heading shows the mean of the counted sprints instead of their median (a plugin setting). */
  private get chartMean(): boolean {
    return this.plugin.settings.velocityStat === "mean";
  }

  /** Over how many sprints the heading's median / mean is taken (a plugin setting, one of `CHART_STAT_WINDOWS`). */
  private get chartWindow(): (typeof CHART_STAT_WINDOWS)[number] {
    const saved = this.plugin.settings.velocityWindow;
    return CHART_STAT_WINDOWS.find((count) => count === saved) ?? 5;
  }

  /** Remembers the chart's statistic and window in the plugin's settings and redraws. */
  private setChartStat(mean: boolean, window: number): void {
    this.plugin.settings.velocityStat = mean ? "mean" : "median";
    this.plugin.settings.velocityWindow = window;
    void this.plugin.saveSettings();
    void this.render();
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
      project.calendar,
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
      this.renderTable(contentEl, capacity, commitmentOf(history) ?? velocity?.median, found);
    }
    this.renderRosterNote(contentEl, found);
    this.renderMembersButton(contentEl, found);

    const cards = contentEl.createDiv({ cls: "axonite-projects-capacity-cards" });
    if (ended) this.renderFact(cards, sprint);
    else this.renderForecast(cards, capacity?.days ?? 0, velocity, history.length);
    const expected =
      !ended && velocity ? forecastOf(capacity?.days ?? 0, velocity).points : undefined;
    this.renderHistory(cards, team, sprint, expected);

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
    const points = capacity.persons.map((line) => personPoints(line, rate));
    const showPoints = points.some((own) => own !== null);
    const table = parent.createEl("table", { cls: "axonite-projects-capacity-table" });
    const head = table.createTHead().insertRow();
    const headers = ["Сотрудник", "Отсутствия", "Дежурство", "Доля", "Чел-дни"];
    if (showPoints) headers.push("SP");
    for (const text of headers) head.createEl("th", { text });
    setTooltip(head.cells[2], `Дни дежурства × ${formatAmount(dutyLoad)} (duty_load команды)`);
    setTooltip(head.cells[3], "Доля времени в этом спринте");
    if (showPoints) {
      setTooltip(
        head.cells[5],
        "Сколько человек берёт в этом спринте: правка спринта, иначе его норма × доступность, иначе чел-дни × ставка команды",
      );
    }
    const body = table.createTBody();
    capacity.persons.forEach((line, index) => {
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
      const own = points[index];
      if (showPoints) {
        this.cell(
          row,
          own ? String(Math.round(own.points)) : "—",
          !own,
          own ? POINTS_SOURCE_TEXT[own.source] : undefined,
        );
      }
    });
    const foot = table.createTFoot().insertRow();
    foot.insertCell().setText("Команда");
    const absences = capacity.persons.reduce((sum, line) => sum + line.absenceDays, 0);
    const duty = capacity.persons.reduce((sum, line) => sum + line.dutyLoss, 0);
    this.cell(foot, absences > 0 ? `−${absences}` : "—");
    this.cell(foot, duty > 0 ? `−${formatAmount(duty)}` : "—");
    foot.insertCell();
    this.cell(foot, formatAmount(capacity.days));
    if (showPoints) {
      this.cell(foot, String(Math.round(points.reduce((sum, own) => sum + (own?.points ?? 0), 0))));
    }
  }

  /**
   * A share's cell: the share as a percentage, a click turning it into a field with a
   * dropdown under it (a slider stopping only at `SHARE_PRESETS`) — Enter,
   * the tick or leaving them writes the roster, Escape gives up.
   */
  private shareCell(row: HTMLTableRowElement, share: number, found: Found, person: Person): void {
    const cell = row.insertCell();
    cell.addClass("axonite-projects-capacity-share");
    // The person's own `capacity` (100% when the profile names none) is the default and
    // shown grey; a share set for this sprint apart from it, in the usual colour.
    const percent = (value: number): number => Math.round(value * 100);
    const paint = (value: number): void => {
      cell.setText(formatShare(value));
      cell.toggleClass("is-muted", percent(value) === percent(person.capacity));
    };
    paint(share);
    setTooltip(
      cell,
      `Доля в спринте (по умолчанию ${formatShare(person.capacity)} — из профиля) — щёлкните, чтобы изменить`,
    );
    // When the field was just closed by a press inside the cell (the tick), the click that
    // ends that press lands on the cell and must not open the field again.
    let closedAt = 0;
    cell.addEventListener("click", () => {
      if (cell.querySelector("input") || performance.now() - closedAt < 500) return;
      // The column keeps its width while the field is open: the cell is pinned to the
      // width it has now, and the field fills it, so nothing in the table moves.
      // Pinned as a border box, whatever the theme's `box-sizing`: the content-box width
      // put on a border-box cell shrank it by its padding.
      const width = cell.getBoundingClientRect().width;
      cell.style.boxSizing = "border-box";
      cell.style.width = cell.style.minWidth = cell.style.maxWidth = `${width}px`;
      cell.empty();
      // Typed as it is shown — whole percent: «50» is half. The «%» sits inside the
      // field's frame but only the number is edited; the frame hugs the digits. The tick
      // after it accepts, as Enter and leaving the field do.
      const field = cell.createSpan({ cls: "axonite-projects-capacity-share-field" });
      const box = field.createSpan({ cls: "axonite-projects-capacity-share-box" });
      const input = box.createEl("input", {
        type: "text",
        value: String(Math.round(share * 100)),
      });
      input.inputMode = "numeric";
      const fit = (): void => {
        input.style.width = `${Math.max(1, input.value.length)}ch`;
      };
      input.addEventListener("input", () => {
        const digits = input.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
        const capped = digits === "" ? "" : String(Math.min(Number(digits), 100));
        if (capped !== input.value) input.value = capped;
        fit();
      });
      fit();
      const sign = box.createSpan({ text: "%" });
      // A press on the «%» keeps the caret in the number.
      sign.addEventListener("mousedown", (event) => {
        event.preventDefault();
        input.focus();
      });
      const accept = field.createSpan({ cls: "axonite-projects-capacity-share-accept" });
      setIcon(accept, "check");
      setTooltip(accept, "Принять (Enter)");
      // Under the cell a dropdown with a slider that stops only at the usual shares
      // (`SHARE_PRESETS`, evenly spaced whatever their values) and their scale beneath;
      // it lives in the document's body, above the popup, so no cell clips it.
      const dropdown = document.body.createDiv({ cls: "axonite-projects-capacity-share-dropdown" });
      const slider = dropdown.createEl("input", { type: "range" });
      slider.min = "0";
      slider.max = String(SHARE_PRESETS.length - 1);
      slider.step = "1";
      const scale = dropdown.createDiv({ cls: "axonite-projects-capacity-share-scale" });
      const marks = SHARE_PRESETS.map((value, index) => {
        const mark = scale.createSpan({ text: String(value) });
        mark.style.left = `${(index / (SHARE_PRESETS.length - 1)) * 100}%`;
        if (value === percent(person.capacity)) {
          mark.addClass("is-default");
          setTooltip(mark, "По умолчанию — из профиля");
        }
        // A press on a mark moves the slider there; the field keeps the focus.
        mark.addEventListener("mousedown", (event) => {
          event.preventDefault();
          input.value = String(value);
          fit();
          sync();
        });
        return mark;
      });
      // The field and the slider show one value: a typed share between the stops puts
      // the slider at the nearest one, the field keeping what was typed.
      const sync = (): void => {
        const value = parsePercentShare(input.value);
        if (value === undefined) return;
        const target = percent(value);
        let nearest = 0;
        SHARE_PRESETS.forEach((preset, index) => {
          if (Math.abs(preset - target) < Math.abs(SHARE_PRESETS[nearest] - target))
            nearest = index;
        });
        slider.value = String(nearest);
        marks.forEach((mark, index) =>
          mark.toggleClass("is-active", SHARE_PRESETS[index] === target),
        );
      };
      input.addEventListener("input", sync);
      slider.addEventListener("input", () => {
        input.value = String(SHARE_PRESETS[Number(slider.value)]);
        fit();
        sync();
      });
      sync();
      const place = (): void => {
        const rect = cell.getBoundingClientRect();
        const width = dropdown.offsetWidth;
        const left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8);
        dropdown.style.left = `${left}px`;
        // Clear of the corner on its top edge, which points at the middle of the field's frame.
        const frame = box.getBoundingClientRect();
        dropdown.style.top = `${Math.max(rect.bottom, frame.bottom) + 8}px`;
        dropdown.style.setProperty(
          "--axonite-share-arrow-x",
          `${frame.left + frame.width / 2 - left}px`,
        );
      };
      place();
      // It follows the cell while the popup scrolls.
      window.addEventListener("scroll", place, true);
      // A press on the dropdown's empty parts keeps the focus where it is; the slider takes it.
      dropdown.addEventListener("mousedown", (event) => {
        if (event.target !== slider) event.preventDefault();
      });
      input.focus();
      input.select();
      let done = false;
      const finish = (save: boolean): void => {
        if (done) return;
        done = true;
        closedAt = performance.now();
        this.closeShareEditor = null;
        const value = parsePercentShare(input.value);
        const changed =
          save && value !== undefined && Math.round(value * 100) !== Math.round(share * 100);
        // Out of the field first: the popup holds its redraw while a text field has the
        // focus, so the change written below would otherwise never be drawn.
        const active = document.activeElement;
        if (active === input || active === slider) (active as HTMLElement).blur();
        window.removeEventListener("scroll", place, true);
        dropdown.remove();
        cell.empty();
        cell.style.width = cell.style.minWidth = cell.style.maxWidth = "";
        paint(changed && value !== undefined ? value : share);
        if (changed && value !== undefined) {
          void this.editRoster(found, (table, resolve) => {
            const target = findRosterRow(table, person, resolve);
            if (target) setRosterShare(table, target, value);
          });
        } else {
          if (save && value === undefined) new Notice(`Не понял долю «${input.value}».`);
          void this.render();
        }
      };
      this.closeShareEditor?.();
      this.closeShareEditor = () => finish(false);
      // Pressed before the field loses the focus, so the tick is not a mere blur.
      accept.addEventListener("mousedown", (event) => {
        event.preventDefault();
        finish(true);
      });
      const onKey = (event: KeyboardEvent): void => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.stopPropagation();
          finish(false);
        }
      };
      input.addEventListener("keydown", onKey);
      slider.addEventListener("keydown", onKey);
      // Leaving both the field and the dropdown accepts; moving between them does not.
      const onFocusOut = (event: FocusEvent): void => {
        const next = event.relatedTarget;
        if (next instanceof Node && (field.contains(next) || dropdown.contains(next))) return;
        finish(true);
      };
      input.addEventListener("blur", onFocusOut);
      slider.addEventListener("blur", onFocusOut);
    });
  }

  /** The roster's unreadable rows, if any (where the roster comes from is the «Участники» tooltip). */
  private renderRosterNote(parent: HTMLElement, found: Found): void {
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
    setTooltip(
      button,
      found.explicit
        ? "Состав — таблица «Участники» в заметке спринта"
        : "Состав по команде. Он запишется в заметку спринта, когда спринт начнётся или его поправят здесь",
    );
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

  /**
   * The velocity chart: the team's SP per sprint, the commitment left of the fact like
   * Jira's. An unfinished sprint stands at what it is expected to make — the forecast for
   * the shown one, the heading's median (or mean) of the counted sprints for the rest.
   */
  private renderHistory(
    parent: HTMLElement,
    team: Team,
    current: Sprint,
    expected: number | undefined,
  ): void {
    const today = todayDayIndex();
    const chart = velocityChart(team.sprints, current, today);
    const before =
      sprintEnded(current, today) || !current.start ? today : dayIndexOf(current.start);
    const span = this.chartWindow;
    const countedSprints = pointsHistory(team.sprints, before, span);
    const counted = new Set(countedSprints.map((sprint) => sprint.path));
    const countedDone = countedSprints
      .map((sprint) => sprint.donePoints ?? 0)
      .sort((a, b) => a - b);
    const mean = this.chartMean;
    const typical =
      countedDone.length === 0
        ? undefined
        : mean
          ? countedDone.reduce((sum, value) => sum + value, 0) / countedDone.length
          : median(countedDone);
    const card = parent.createDiv({ cls: "axonite-projects-capacity-card is-history" });
    const heading = card.createDiv({
      cls: "axonite-projects-capacity-card-label axonite-projects-capacity-chart-heading",
    });
    const title = heading.createSpan({ text: "Velocity" });
    if (typical !== undefined) {
      title.appendText(", ");
      // The underlined words switch what the heading shows: median ⇄ mean (Jira shows
      // the mean), and over how many sprints (3 → 5 → 7 → 10).
      const stat = title.createSpan({
        cls: "axonite-projects-capacity-stat",
        text: mean ? "среднее" : "медиана",
      });
      setTooltip(stat, mean ? "Показать медиану" : "Показать среднее, как в Jira");
      stat.addEventListener("click", () => {
        this.setChartStat(!mean, span);
      });
      title.appendText(` ${formatAmount(typical)} за `);
      const windows = CHART_STAT_WINDOWS;
      const nextWindow = windows[(windows.indexOf(span) + 1) % windows.length];
      const count = title.createSpan({
        cls: "axonite-projects-capacity-stat",
        text: String(span),
      });
      setTooltip(
        count,
        countedSprints.length < span
          ? `Закрытых спринтов с очками пока ${countedSprints.length}. Показать за ${nextWindow}`
          : `Показать за ${nextWindow}`,
      );
      count.addEventListener("click", () => {
        this.setChartStat(mean, nextWindow);
      });
      title.appendText(` ${sprintsWord(span)}`);
    }
    const legend = heading.createSpan({ cls: "axonite-projects-capacity-legend" });
    legend.createSpan({ cls: "axonite-projects-capacity-legend-mark is-plan" });
    legend.createSpan({ text: "план" });
    legend.createSpan({ cls: "axonite-projects-capacity-legend-mark is-fact" });
    legend.createSpan({ text: "факт" });
    if (!chart.some((item) => item.done !== undefined)) {
      card.createDiv({ cls: "axonite-projects-capacity-card-note", text: "Истории пока нет." });
    }
    if (chart.length === 0) return;
    const bars = card.createDiv({ cls: "axonite-projects-capacity-bars" });
    const expectOf = (sprint: Sprint): number | undefined =>
      sprint.path === current.path && expected !== undefined ? expected : typical;
    const max =
      Math.max(
        ...chart.map((item) =>
          Math.max(
            item.done ?? 0,
            item.planned ?? 0,
            item.state === "running" || item.state === "future" ? (expectOf(item.sprint) ?? 0) : 0,
          ),
        ),
      ) || 1;
    const percent = (value: number): string => `${Math.max(4, Math.round((value / max) * 100))}%`;
    for (const { sprint, state, done, planned } of chart) {
      const item = bars.createDiv({ cls: `axonite-projects-capacity-bar is-${state}` });
      item.toggleClass("is-excluded", state === "done" && sprint.velocityExclude);
      item.toggleClass("is-current", sprint.path === current.path);
      const pair = item.createDiv({ cls: "axonite-projects-capacity-bar-pair" });
      const plan = pair.createDiv({ cls: "axonite-projects-capacity-bar-plan" });
      if (planned === undefined) plan.addClass("is-empty");
      else plan.style.height = percent(planned);
      const column = pair.createDiv({ cls: "axonite-projects-capacity-bar-column" });
      const expect = expectOf(sprint);
      column.style.height =
        done !== undefined
          ? percent(done)
          : state === "nodata"
            ? percent(0)
            : expect !== undefined
              ? percent(expect)
              : "50%";
      // A sprint left out of the velocity: a red cross laid over its bars, at half the
      // taller one's height, and a red number.
      if (state === "done" && sprint.velocityExclude) {
        const cross = pair.createSpan({ cls: "axonite-projects-capacity-excluded-icon" });
        setIcon(cross, "x");
        const top = (Math.max(planned ?? 0, done ?? 0) / max) * 100;
        cross.style.bottom = `${Math.max(4, top) / 2}%`;
      }
      // Only the sprint's number under its bars; the full title is in the tooltip.
      item.createDiv({
        cls: "axonite-projects-capacity-bar-label",
        text: splitSprintTitle(sprint.title)?.number ?? sprint.title,
      });
      const tip = [sprint.title];
      const planText = planned === undefined ? "" : `план ${formatAmount(planned)} · `;
      if (state === "done") {
        tip.push(`${planText}факт ${formatAmount(done ?? 0)} SP`);
        if (sprint.capacityDays) {
          tip.push(
            `${formatAmount(sprint.capacityDays)} чел-дн · ` +
              `${formatAmount((done ?? 0) / sprint.capacityDays)} SP/чел-день`,
          );
        }
        if (sprint.velocityExclude) {
          tip.push(
            `Не учитывается${sprint.velocityExcludeReason ? `: ${sprint.velocityExcludeReason}` : ""}`,
          );
        } else if (!counted.has(sprint.path)) {
          tip.push(`Не входит в ${this.chartMean ? "среднее" : "медиану"}`);
        }
      } else if (state === "nodata") {
        tip.push(`${planText}нет очков из Jira`);
      } else {
        if (planned !== undefined) tip.push(`план ${formatAmount(planned)} SP`);
        tip.push(state === "running" ? "Идёт, итогов пока нет" : "Ещё не начался");
        if (expect !== undefined) tip.push(`ожидается ~${Math.round(expect)} SP`);
      }
      setTooltip(item, tip.join("\n"));
      item.addEventListener("click", () => this.showSprint(sprint.path));
    }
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
    if (!auth && this.plugin.integrationDisabled("jira")) {
      footer
        .setName("Jira отключена")
        .setDesc("Без неё считаются только человеко-дни. Включается в настройках плагина.");
      return;
    }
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
