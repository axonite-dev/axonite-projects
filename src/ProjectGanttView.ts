import {
  getIconIds,
  ItemView,
  Menu,
  setIcon,
  setTooltip,
  ViewStateResult,
  Workspace,
  WorkspaceLeaf,
} from "obsidian";
import {
  applyBarDrag,
  barOfRow,
  computeGanttRange,
  dayOfMonth,
  daySegments,
  formatShortDay,
  GANTT_SCALE_DEFS,
  GANTT_SCALES,
  GanttDragMode,
  GanttRange,
  GanttScale,
  GanttSegment,
  isoOfDayIndex,
  isWeekend,
  monthSegments,
  sanitizeGanttScale,
  sortGanttRows,
  todayDayIndex,
  weekSegments,
} from "@/gantt";
import { ProjectsRepository, RootFolderMissingError } from "@/repository";
import {
  STREAM_PRIORITY_COLORS,
  STREAM_PRIORITY_ICONS,
  STREAM_PRIORITY_LABELS,
  STREAM_STATUS_COLORS,
  STREAM_STATUS_ICONS,
  STREAM_STATUS_LABELS,
} from "@/settings";
import { StreamsFilterButton } from "@/StreamsFilterButton";
import {
  applyStreamsFilter,
  cloneStreamsFilter,
  EMPTY_STREAMS_FILTER,
  sanitizeStreamsFilter,
  StreamRow,
  StreamsFilter,
  streamToRow,
} from "@/streamsView";
import { StreamsRefreshTarget } from "@/StreamsWidget";

/** View type of a project's Gantt page — also the `data-type` its leaf carries. */
export const PROJECT_GANTT_VIEW_TYPE = "axonite-project-gantt";

/**
 * Icon of the Gantt page. Lucide renamed `gantt-chart` to `chart-gantt` in 2024 and
 * Obsidian ships whichever its bundled Lucide has, so the first name the runtime knows
 * wins; the calendar is the fallback for a build with neither.
 */
export function projectGanttIcon(): string {
  const ids = new Set(getIconIds());
  const candidates = ["chart-gantt", "gantt-chart", "calendar-range"];
  return candidates.find((id) => ids.has(id) || ids.has(`lucide-${id}`)) ?? "calendar-range";
}

/** Persisted leaf state of a project's Gantt page. */
interface ProjectGanttViewState {
  project: string;
  /** Zoom level; absent in the state {@link openProjectGanttTab} passes → the default. */
  scale?: GanttScale;
  /** The streams filter (the same popup as the streams widget); absent = nothing filtered. */
  filter?: StreamsFilter;
  /** Width of the stream-names column, px; absent → {@link DEFAULT_LABEL_WIDTH}. */
  labelWidth?: number;
}

/** Reads a leaf state blob back into a {@link ProjectGanttViewState} (defaults filled in). */
function readState(raw: unknown): Required<ProjectGanttViewState> {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    project: typeof r.project === "string" ? r.project : "",
    scale: sanitizeGanttScale(r.scale),
    filter: sanitizeStreamsFilter(r.filter),
    labelWidth: sanitizeLabelWidth(r.labelWidth),
  };
}

/** Default width of the sticky column carrying the stream names, in pixels. */
const DEFAULT_LABEL_WIDTH = 260;
/** Bounds the names column can be dragged to, in pixels. */
const MIN_LABEL_WIDTH = 120;
const MAX_LABEL_WIDTH = 720;

/** Clamps a stored column width to its bounds; anything non-numeric → the default. */
function sanitizeLabelWidth(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_LABEL_WIDTH;
  return Math.round(Math.min(MAX_LABEL_WIDTH, Math.max(MIN_LABEL_WIDTH, raw)));
}
/** Height of one stream row, in pixels (the bar is centered inside it). */
const ROW_HEIGHT = 36;
/** Days a bar gets when it is created with a plain click (no drag) — one week. */
const DEFAULT_BAR_DAYS = 7;
/** Visible slice of a month (px) below which its header label is hidden rather than squeezed. */
const MIN_MONTH_LABEL_WIDTH = 24;
/** Pointer travel (px) below which a press-and-release counts as a click, not a drag. */
const CLICK_SLOP = 3;

/** A bar in day indices, inclusive on both ends. */
type Bar = { start: number; end: number };

/**
 * A project's **Gantt page**: every stream of the project as a row, its planned
 * `start`–`end` drawn as a bar on a day-based timeline. Bars are dragged to move and
 * pulled by their edges to resize, snapping to whole days; a row without dates is
 * scheduled by clicking (one week) or press-dragging (a range) on its empty track.
 * Every edit writes the two frontmatter fields through the plugin (see
 * `ProjectsRepository.setStreamDates`), and the vault change then redraws the page.
 *
 * Like {@link ProjectReportView} this is a **main-area** leaf, one per project (see
 * {@link openProjectGanttTab}). The zoom level and the "show closed" toggle live in the
 * leaf state, so Obsidian persists them with the workspace.
 */
export class ProjectGanttView extends ItemView implements StreamsRefreshTarget {
  /** Project this page charts; `""` until the first {@link setState}. */
  private projectName = "";
  /** Project note's path, refreshed on every render (link resolution root). */
  private notePath = "";
  private scale: GanttScale = sanitizeGanttScale(undefined);
  /** The streams filter in force — the widget's popup, kept in the leaf state. */
  private filter: StreamsFilter = cloneStreamsFilter(EMPTY_STREAMS_FILTER);
  /** Width of the names column, px — dragged by its right edge, kept in the leaf state. */
  private labelWidth = DEFAULT_LABEL_WIDTH;
  /** The drag handle on the names column's right edge (repositioned on horizontal scroll). */
  private resizerEl: HTMLElement | null = null;
  /** The filter button with its popup, shared with the streams widget. */
  private readonly filterButton = new StreamsFilterButton({
    getFilter: () => this.filter,
    onApply: (filter) => {
      this.filter = filter;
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
  private monthLabels: { el: HTMLElement; left: number; width: number; natural?: number }[] = [];
  /** `true` while a bar (or a new-bar ghost) is being dragged — redraws wait for the drop. */
  private dragging = false;
  /** A refresh arrived mid-drag; run it when the drag ends. */
  private refreshPending = false;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly repository: ProjectsRepository,
    /** Joins the plugin's refresh registry; returns the un-registration. */
    private readonly registerHost: (host: StreamsRefreshTarget) => () => void,
    /** Writes a stream's planned dates (or clears them); the plugin owns the vault write. */
    private readonly setDates: (path: string, dates: Bar | null) => Promise<boolean>,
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
    return {
      project: this.projectName,
      scale: this.scale,
      filter: cloneStreamsFilter(this.filter),
      labelWidth: this.labelWidth,
    } satisfies ProjectGanttViewState;
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const next = readState(state);
    const changed =
      next.project !== this.projectName ||
      next.scale !== this.scale ||
      next.labelWidth !== this.labelWidth ||
      JSON.stringify(next.filter) !== JSON.stringify(this.filter);
    if (changed) {
      const projectChanged = next.project !== this.projectName;
      this.projectName = next.project;
      this.scale = next.scale;
      this.filter = next.filter;
      this.labelWidth = next.labelWidth;
      if (projectChanged) this.lastView = null;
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
    this.rebuild();
  }

  protected async onClose(): Promise<void> {
    this.opened = false;
    this.filterButton.close();
  }

  onResize(): void {
    // The visible window changed width — the month labels follow its center.
    this.layoutMonthLabels();
  }

  /** Redraws the chart from the vault, keeping the scroll position (deferred mid-drag). */
  refresh(): void {
    if (this.dragging) {
      this.refreshPending = true;
      return;
    }
    this.renderChart();
  }

  /** Persists the header's settings (scale, filter) into the workspace layout. */
  private saveViewState(): void {
    this.app.workspace.requestSaveLayout();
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
    this.scrollEl = this.contentEl.createDiv({ cls: "axonite-projects-gantt-scroll" });
    this.registerDomEvent(this.scrollEl, "scroll", () => {
      this.layoutMonthLabels();
      this.layoutResizer();
    });
    this.renderChart(leftEdgeDay);
  }

  // --- Header bar --------------------------------------------------------------

  /**
   * The header bar: the zoom switcher («Дни» / «Недели» / «Месяцы»), the «Сегодня»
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
      button.toggleClass("is-selected", scale === this.scale);
      button.setAttribute("aria-pressed", String(scale === this.scale));
      button.addEventListener("click", () => this.setScale(scale));
    }

    const today = bar.createEl("button", {
      cls: "axonite-projects-report-quick-btn",
      text: "Сегодня",
    });
    today.type = "button";
    setTooltip(today, "Прокрутить к сегодняшнему дню");
    today.addEventListener("click", () => this.scrollToToday(true));

    const filterWrap = bar.createDiv({ cls: "axonite-projects-gantt-filter" });
    this.filterButton.render(filterWrap);
  }

  /** Switches the zoom, keeping the day at the left edge where it was. */
  private setScale(scale: GanttScale): void {
    if (scale === this.scale) return;
    this.scale = scale;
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
    scroll.empty();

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
    const visible = applyStreamsFilter(rows, this.filter);
    if (visible.length === 0) {
      this.renderHint(scroll, "Нет стримов, удовлетворяющих условиям.");
      return;
    }

    const today = todayDayIndex();
    const range = computeGanttRange(visible, today);
    const { dayWidth, unit } = GANTT_SCALE_DEFS[this.scale];
    const timelineWidth = (range.end - range.start) * dayWidth;
    const sorted = sortGanttRows(visible);

    const chart = scroll.createDiv({ cls: "axonite-projects-gantt" });
    chart.style.setProperty("--axonite-gantt-day", `${dayWidth}px`);
    chart.style.setProperty("--axonite-gantt-row", `${ROW_HEIGHT}px`);
    chart.style.setProperty("--axonite-gantt-timeline", `${timelineWidth}px`);
    this.applyLabelWidth(chart);

    this.renderGridOverlay(chart, range, unit, today, timelineWidth);
    this.renderTimelineHeader(chart, range, unit, today);
    for (const row of sorted) this.renderRow(chart, row, range, dayWidth);
    this.renderLabelResizer(chart);

    this.lastView = { range, dayWidth };
    if (leftEdgeDay === null) this.scrollToToday(false);
    else scroll.scrollLeft = (leftEdgeDay - range.start) * dayWidth;
    this.layoutResizer();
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
    const viewport = Math.max(scroll.clientWidth - this.labelWidth, 240);
    const left = (todayDayIndex() - range.start) * dayWidth - viewport / 4;
    scroll.scrollTo({ left: Math.max(0, left), behavior: smooth ? "smooth" : "auto" });
  }

  /**
   * The decoration behind the rows, in one absolutely positioned layer spanning the
   * timeline: weekend shading, a vertical line per unit (day or week) and per month,
   * and the today line. One layer instead of per-row backgrounds keeps the rows plain.
   */
  private renderGridOverlay(
    chart: HTMLElement,
    range: GanttRange,
    unit: "day" | "week",
    today: number,
    timelineWidth: number,
  ): void {
    const overlay = chart.createDiv({ cls: "axonite-projects-gantt-grid" });
    overlay.style.width = `${timelineWidth}px`;
    const dayWidth = GANTT_SCALE_DEFS[this.scale].dayWidth;
    const x = (day: number): string => `${(day - range.start) * dayWidth}px`;

    // Weekends first, so the lines draw over them.
    for (let day = range.start; day < range.end; day++) {
      if (!isWeekend(day)) continue;
      const shade = overlay.createDiv({ cls: "axonite-projects-gantt-weekend" });
      shade.style.left = x(day);
      shade.style.width = `${dayWidth}px`;
    }
    const units = unit === "day" ? daySegments(range) : weekSegments(range);
    for (const segment of units) {
      if (segment.offset === 0) continue;
      const line = overlay.createDiv({ cls: "axonite-projects-gantt-line" });
      line.style.left = x(range.start + segment.offset);
    }
    for (const segment of monthSegments(range)) {
      if (segment.offset === 0) continue;
      const line = overlay.createDiv({ cls: "axonite-projects-gantt-line is-month" });
      line.style.left = x(range.start + segment.offset);
    }
    if (today >= range.start && today < range.end) {
      const line = overlay.createDiv({ cls: "axonite-projects-gantt-today" });
      line.style.left = x(today);
      line.style.width = `${dayWidth}px`;
    }
  }

  /**
   * The sticky header: a corner cell over the label column, then two rows over the
   * timeline — months on top, days or weeks (per the scale) below. Today's cell in the
   * bottom row is marked.
   */
  private renderTimelineHeader(
    chart: HTMLElement,
    range: GanttRange,
    unit: "day" | "week",
    today: number,
  ): void {
    chart.createDiv({ cls: "axonite-projects-gantt-corner" });
    const header = chart.createDiv({ cls: "axonite-projects-gantt-header" });
    const months = header.createDiv({ cls: "axonite-projects-gantt-header-row is-months" });
    const dayWidth = GANTT_SCALE_DEFS[this.scale].dayWidth;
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
      if (isWeekend(day)) cell.addClass("is-weekend");
      if (day === today) cell.addClass("is-today");
    }
    // On the week-based scales a cell spans seven days, so marking it would read as
    // "today is Monday the 31st"; a pill with today's date over its own column instead.
    if (unit !== "day" && today >= range.start && today < range.end) {
      const pill = units.createDiv({
        cls: "axonite-projects-gantt-header-today",
        text: dayOfMonth(today),
      });
      pill.style.left = `calc(${today - range.start + 0.5} * var(--axonite-gantt-day))`;
    }
  }

  /**
   * Centers each month label inside the part of its cell that is currently visible —
   * CSS `sticky` can only pin an edge, so the center is computed on every scroll. The
   * visible window of the timeline is the viewport minus the sticky label column. A
   * label wider than the visible slice is squeezed to that slice and ellipsized, so a
   * month leaving the window fades out through «Сентя…» instead of vanishing at once;
   * only a sliver too narrow for any text hides the label.
   */
  private layoutMonthLabels(): void {
    const scroll = this.scrollEl;
    if (!scroll || this.monthLabels.length === 0) return;
    const windowLeft = scroll.scrollLeft;
    const windowRight = windowLeft + Math.max(scroll.clientWidth - this.labelWidth, 0);
    for (const label of this.monthLabels) {
      const { el, left, width } = label;
      const visibleLeft = Math.max(left, windowLeft);
      const visibleRight = Math.min(left + width, windowRight);
      const visible = visibleRight - visibleLeft;
      if (visible < MIN_MONTH_LABEL_WIDTH) {
        el.hidden = true;
        continue;
      }
      el.hidden = false;
      // Natural (unsqueezed) width, measured once with the cap lifted.
      if (label.natural === undefined) {
        el.style.maxWidth = "";
        label.natural = el.offsetWidth;
      }
      el.style.maxWidth = visible < label.natural ? `${visible}px` : "";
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
   * One stream: the sticky label cell (kind stripe, priority and status icons, title)
   * and its track. Neither opens the note on click — the streams tab beside the chart
   * is for that; the bar's context menu keeps «Открыть стрим» for the odd case.
   * A scheduled row draws its bar; an
   * unscheduled one draws a faint prompt and lets a click or a press-drag on the track
   * create the bar.
   */
  private renderRow(chart: HTMLElement, row: StreamRow, range: GanttRange, dayWidth: number): void {
    const label = chart.createDiv({ cls: "axonite-projects-gantt-label" });
    label.dataset.path = row.path;
    label.style.boxShadow = `inset 5px 0 0 0 ${row.kindColor}`;
    const priorityIcon = label.createSpan({ cls: "axonite-projects-streams-priority-icon" });
    setIcon(priorityIcon, STREAM_PRIORITY_ICONS[row.priority]);
    priorityIcon.style.color = STREAM_PRIORITY_COLORS[row.priority];
    priorityIcon.setAttribute("aria-label", `Приоритет: ${STREAM_PRIORITY_LABELS[row.priority]}`);
    const statusIcon = label.createSpan({ cls: "axonite-projects-streams-status-icon" });
    setIcon(statusIcon, STREAM_STATUS_ICONS[row.status]);
    statusIcon.style.color = STREAM_STATUS_COLORS[row.status];
    statusIcon.setAttribute("aria-label", STREAM_STATUS_LABELS[row.status]);
    const title = label.createSpan({ cls: "axonite-projects-streams-title-text", text: row.title });
    // Full title on hover, but only while the column is too narrow to show it whole.
    label.addEventListener("pointerenter", () => {
      setTooltip(title, title.scrollWidth > title.clientWidth ? row.title : "");
    });

    const track = chart.createDiv({ cls: "axonite-projects-gantt-track" });
    const bar = barOfRow(row);
    if (bar) {
      this.renderBar(track, row, bar, range, dayWidth);
      return;
    }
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

  // --- Names column width ---------------------------------------------------------

  /** Keeps the drag handle on the sticky column's edge as the chart scrolls sideways. */
  private layoutResizer(): void {
    const scroll = this.scrollEl;
    const handle = this.resizerEl;
    if (!scroll || !handle || !handle.isConnected) return;
    handle.style.left = `${scroll.scrollLeft + this.labelWidth - 4}px`;
  }

  /** Writes the names column width into the chart's grid (also live, mid-drag). */
  private applyLabelWidth(chart: HTMLElement): void {
    chart.style.setProperty("--axonite-gantt-label", `${this.labelWidth}px`);
    chart.style.gridTemplateColumns = `${this.labelWidth}px var(--axonite-gantt-timeline)`;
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
      this.labelWidth = DEFAULT_LABEL_WIDTH;
      this.applyLabelWidth(chart);
      this.layoutMonthLabels();
      this.saveViewState();
    });

    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = this.labelWidth;
      handle.addClass("is-dragging");
      handle.setPointerCapture(event.pointerId);

      const onMove = (move: PointerEvent) => {
        this.labelWidth = sanitizeLabelWidth(startWidth + move.clientX - startX);
        this.applyLabelWidth(chart);
        this.layoutMonthLabels();
      };
      const onUp = () => {
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        handle.removeClass("is-dragging");
        if (this.labelWidth !== startWidth) this.saveViewState();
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
    const dates = el.createSpan({ cls: "axonite-projects-gantt-bar-dates" });
    const endHandle = el.createDiv({ cls: "axonite-projects-gantt-handle is-end" });
    this.positionBar(el, bar, range, dayWidth);
    this.labelBar(el, dates, bar);

    el.addEventListener("pointerdown", (event) => {
      const mode: GanttDragMode =
        event.target === startHandle
          ? "resize-start"
          : event.target === endHandle
            ? "resize-end"
            : "move";
      this.beginBarDrag(event, el, dates, row, bar, mode, range, dayWidth);
    });
    el.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.openBarMenu(event, row);
    });
  }

  /** Places a bar element on its track from its day indices. */
  private positionBar(el: HTMLElement, bar: Bar, range: GanttRange, dayWidth: number): void {
    el.style.left = `${(bar.start - range.start) * dayWidth + 1}px`;
    el.style.width = `${Math.max((bar.end - bar.start + 1) * dayWidth - 2, 4)}px`;
  }

  /** Writes a bar's `DD.MM – DD.MM` label (a single day shows once) and its tooltip. */
  private labelBar(el: HTMLElement, dates: HTMLElement, bar: Bar): void {
    const text =
      bar.start === bar.end
        ? formatShortDay(bar.start)
        : `${formatShortDay(bar.start)} – ${formatShortDay(bar.end)}`;
    dates.setText(text);
    const days = bar.end - bar.start + 1;
    setTooltip(el, `${isoOfDayIndex(bar.start)} — ${isoOfDayIndex(bar.end)} (${days} дн.)`);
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
    dates: HTMLElement,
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
    this.startDrag();
    el.addClass("is-dragging");
    el.setPointerCapture(event.pointerId);

    const onMove = (move: PointerEvent): void => {
      const dx = move.clientX - originX;
      const next = applyBarDrag(bar, mode, Math.round(dx / dayWidth));
      if (next.start === current.start && next.end === current.end) return;
      current = next;
      this.positionBar(el, next, range, dayWidth);
      this.labelBar(el, dates, next);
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
        void this.commitDates(row, current);
      }
    };
    const onCancel = (): void => {
      finish();
      this.positionBar(el, bar, range, dayWidth);
      this.labelBar(el, dates, bar);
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
    const dates = ghost.createSpan({ cls: "axonite-projects-gantt-bar-dates" });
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
      const result = moved ? current : { start: anchor, end: anchor + DEFAULT_BAR_DAYS - 1 };
      // The ghost stays as a stand-in until the vault change redraws the row.
      this.positionBar(ghost, result, range, dayWidth);
      this.labelBar(ghost, dates, result);
      void this.commitDates(row, result);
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
    if (this.refreshPending) this.renderChart();
  }

  /** Writes new dates for `row`; a failed write redraws from the vault to undo the live move. */
  private async commitDates(row: StreamRow, bar: Bar): Promise<void> {
    const ok = await this.setDates(row.path, bar);
    if (!ok) this.renderChart();
  }

  /** The bar's context menu: open the note, or clear its dates. */
  private openBarMenu(event: MouseEvent, row: StreamRow): void {
    const menu = new Menu();
    menu.setUseNativeMenu(false);
    menu.addItem((item) =>
      item
        .setTitle("Открыть стрим")
        .setIcon("file-text")
        .onClick(() => this.openStream(row.path)),
    );
    menu.addItem((item) =>
      item
        .setTitle("Убрать сроки")
        .setIcon("calendar-x")
        .onClick(() => void this.setDates(row.path, null)),
    );
    menu.showAtMouseEvent(event);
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
      return null;
    }
    this.notePath = project.path;
    return project.streams.map((stream) => streamToRow(stream, project.kinds));
  }

  private renderHint(parent: HTMLElement, text: string): void {
    parent.createDiv({ cls: "axonite-projects-streams-hint axonite-projects-gantt-hint", text });
  }
}

/**
 * Opens `project`'s Gantt page in the main tab area, or reveals the one already open
 * for it — the panel's menu never spawns a second tab for the same project. The
 * scale and the closed toggle are not passed here: a re-created tab starts from the
 * defaults, a restored one keeps what Obsidian persisted in its leaf state.
 */
export async function openProjectGanttTab(workspace: Workspace, project: string): Promise<void> {
  const existing = workspace
    .getLeavesOfType(PROJECT_GANTT_VIEW_TYPE)
    .find((leaf) => ganttProjectOfLeaf(leaf) === project);
  if (existing) {
    await workspace.revealLeaf(existing);
    return;
  }
  const leaf = workspace.getLeaf("tab");
  await leaf.setViewState({
    type: PROJECT_GANTT_VIEW_TYPE,
    active: true,
    state: { project } satisfies ProjectGanttViewState,
  });
  await workspace.revealLeaf(leaf);
}

/**
 * The project a Gantt leaf shows. Reads the live view when it is built, and falls back
 * to the leaf's persisted state — during a workspace restore the view may still be
 * deferred, and then only the state blob knows the project.
 */
function ganttProjectOfLeaf(leaf: WorkspaceLeaf): string {
  const view = leaf.view;
  if (view instanceof ProjectGanttView && view.project.length > 0) return view.project;
  return readState(leaf.getViewState().state).project;
}
