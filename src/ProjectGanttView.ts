import {
  ItemView,
  Menu,
  MenuItem,
  setIcon,
  setTooltip,
  ViewStateResult,
  Workspace,
  WorkspaceLeaf,
} from "obsidian";
import {
  applyBarDrag,
  Bar,
  barOfRow,
  collectDependencies,
  computeGanttRange,
  constrainBarStart,
  dayOfMonth,
  daySegments,
  DEFAULT_LABEL_WIDTH,
  earliestStartOf,
  formatShortDay,
  GANTT_SCALE_DEFS,
  GANTT_SCALES,
  GanttDependency,
  GanttDragMode,
  GanttRange,
  GanttScale,
  GanttSegment,
  groupGanttRowsByPriority,
  isDependencySatisfied,
  isoOfDayIndex,
  isWeekend,
  monthSegments,
  pushSuccessors,
  sanitizeLabelWidth,
  sortGanttRows,
  todayDayIndex,
  weekSegments,
} from "@/gantt";
import { projectGanttIcon } from "@/ganttIcon";
import { projectIconId } from "@/projectIcon";
import { noteBasename, streamWikilink } from "@/model";
import { ProjectsRepository, RootFolderMissingError } from "@/repository";
import {
  STREAM_PRIORITY_COLORS,
  STREAM_PRIORITY_ICONS,
  STREAM_PRIORITY_LABELS,
  StreamPriority,
  STREAM_STATUS_COLORS,
  STREAM_STATUS_ICONS,
  STREAM_STATUS_LABELS,
} from "@/settings";
import { StreamsFilterButton } from "@/StreamsFilterButton";
import {
  applyStreamsFilter,
  cloneStreamsFilter,
  EMPTY_STREAMS_FILTER,
  isStreamsFilterActive,
  StreamRow,
  streamStaleness,
  streamToRow,
} from "@/streamsView";
import { StreamsRefreshTarget } from "@/StreamsWidget";
import {
  cloneGanttViewState,
  emptyGanttViewState,
  GanttStateStore,
  GanttViewState,
} from "@/streamViewStore";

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
const ROW_HEIGHT = 36;
/** Days a bar gets when it is created with a plain click (no drag) — one week. */
const DEFAULT_BAR_DAYS = 7;
/** Visible slice of a month (px) below which its header label is hidden rather than squeezed. */
const MIN_MONTH_LABEL_WIDTH = 24;
/** Pointer travel (px) below which a press-and-release counts as a click, not a drag. */
const CLICK_SLOP = 3;
/** Shortest horizontal run-in (px) a dependency arrow makes before its head — a shorter one reads as a bare triangle. */
const ARROW_RUN_IN = 12;
/** Horizontal stub (px) an arrow leaves the predecessor with before turning — keeps it off the bar's border. */
const ARROW_STUB = 8;
/** Radius (px) of the rounded corners of an arrow (shrunk when a segment is too short for it). */
const ARROW_RADIUS = 5;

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

/** The DOM of one drawn row: its name cell, its track, and its bar element and label when scheduled. */
interface RowEls {
  label: HTMLElement;
  track: HTMLElement;
  bar: HTMLElement | null;
  dates: HTMLElement | null;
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
  private monthLabels: { el: HTMLElement; left: number; width: number; natural?: number }[] = [];
  /** `true` while a bar (or a new-bar ghost) is being dragged — redraws wait for the drop. */
  private dragging = false;
  /** A refresh arrived mid-drag; run it when the drag ends. */
  private refreshPending = false;
  /** Every row of the project (before the filter), as of the last render. */
  private allRows: StreamRow[] = [];
  /** The rows passing the current filter — the ones drawn, as of the last render. */
  private visibleRows: StreamRow[] = [];
  /** The scheduled rows' bars by path (filtered-out rows included — the constraints need them). */
  private bars = new Map<string, Bar>();
  /** The project's resolved dependencies, as of the last render. */
  private deps: GanttDependency[] = [];
  /** The drawn rows by path (visible ones only). */
  private rowEls = new Map<string, RowEls>();
  /** The SVG layer the dependency arrows are drawn on, and the chart it sits in. */
  private depsLayer: SVGSVGElement | null = null;
  private chartEl: HTMLElement | null = null;
  /**
   * Path of a stream to scroll to and flash once the chart is drawn (see
   * {@link focusStream}) — set by a jump from the stream's note, consumed by the next
   * {@link renderChart} (or right away when the chart is already up).
   */
  private pendingFocus: string | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly repository: ProjectsRepository,
    /** Remembers the zoom / filter / column width per project across openings. */
    private readonly store: GanttStateStore,
    /** Joins the plugin's refresh registry; returns the un-registration. */
    private readonly registerHost: (host: StreamsRefreshTarget) => () => void,
    /** Writes a stream's planned dates (or clears them); the plugin owns the vault write. */
    private readonly setDates: (path: string, dates: Bar | null) => Promise<boolean>,
    /** Writes a stream's `depends_on` wikilinks (empty clears the field); the plugin owns the write. */
    private readonly setDependencies: (path: string, links: string[]) => Promise<boolean>,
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
    this.rebuild();
  }

  protected async onClose(): Promise<void> {
    this.opened = false;
    this.filterButton.close();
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
    if (this.dragging) {
      this.refreshPending = true;
      return;
    }
    this.renderChart();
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
    this.renderProjectSwitcher(bar);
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
   * The project switcher at the toolbar's left: the current project's icon and name
   * with a chevron; clicking opens a menu of every project in the vault, and picking
   * one re-targets *this* tab (see {@link switchProject}) — the page is not left.
   */
  private renderProjectSwitcher(bar: HTMLElement): void {
    const button = bar.createEl("button", {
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
   * if the stream is hidden by the streams filter, the filter is cleared first so the
   * row exists to land on. Nothing happens for a path that is not a stream of this
   * project.
   */
  focusStream(path: string): void {
    this.pendingFocus = path;
    if (this.rowEls.size > 0 || this.allRows.length > 0) this.applyPendingFocus();
  }

  /**
   * Consumes {@link pendingFocus}: scrolls the row into the viewport vertically (past
   * the sticky timeline header), scrolls its bar into the timeline horizontally when
   * it is scheduled but off-screen, and runs the flash animation on the name cell. Deferred a frame so a leaf that was just revealed has its
   * real size — during `setViewState` the chart may still measure zero.
   */
  private applyPendingFocus(): void {
    const path = this.pendingFocus;
    if (path === null) return;
    if (!this.rowEls.has(path)) {
      // Not drawn: either hidden by the filter (then drop the filter and redraw — the
      // redraw comes back here) or simply not a stream of this project.
      const row = this.allRows.find((candidate) => candidate.path === path);
      const hidden = row && applyStreamsFilter([row], this.state.filter).length === 0;
      if (hidden && isStreamsFilterActive(this.state.filter)) {
        this.state.filter = cloneStreamsFilter(EMPTY_STREAMS_FILTER);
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
    const header = chart.querySelector<HTMLElement>(".axonite-projects-gantt-header");
    const headerHeight = header?.offsetHeight ?? 0;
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
    this.allRows = rows;
    this.deps = collectDependencies(rows);
    this.bars = new Map();
    for (const row of rows) {
      const bar = barOfRow(row);
      if (bar) this.bars.set(row.path, bar);
    }
    this.rowEls = new Map();
    this.depsLayer = null;
    this.chartEl = null;

    const visible = applyStreamsFilter(rows, this.state.filter);
    this.visibleRows = visible;
    if (visible.length === 0) {
      this.renderHint(scroll, "Нет стримов, удовлетворяющих условиям.");
      return;
    }

    const today = todayDayIndex();
    const now = new Date();
    const range = computeGanttRange(visible, today);
    const { dayWidth, unit } = GANTT_SCALE_DEFS[this.state.scale];
    const timelineWidth = (range.end - range.start) * dayWidth;

    const chart = scroll.createDiv({ cls: "axonite-projects-gantt" });
    chart.style.setProperty("--axonite-gantt-day", `${dayWidth}px`);
    chart.style.setProperty("--axonite-gantt-row", `${ROW_HEIGHT}px`);
    chart.style.setProperty("--axonite-gantt-timeline", `${timelineWidth}px`);
    this.applyLabelWidth(chart);

    this.renderGridOverlay(chart, range, unit, today, timelineWidth);
    this.renderTimelineHeader(chart, range, unit, today);
    if (this.state.groupBy === "priority") {
      for (const group of groupGanttRowsByPriority(visible)) {
        this.renderGroupHeader(chart, group.priority);
        for (const row of group.rows) this.renderRow(chart, row, range, dayWidth, now);
      }
    } else {
      for (const row of sortGanttRows(visible)) this.renderRow(chart, row, range, dayWidth, now);
    }
    this.renderDependencyLayer(chart, timelineWidth);
    this.renderLabelResizer(chart);

    this.lastView = { range, dayWidth };
    this.layoutDependencies(this.bars);
    if (leftEdgeDay === null) this.scrollToToday(false);
    else scroll.scrollLeft = (leftEdgeDay - range.start) * dayWidth;
    this.layoutResizer();
    this.applyPendingFocus();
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
    const dayWidth = GANTT_SCALE_DEFS[this.state.scale].dayWidth;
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
    const windowRight = windowLeft + Math.max(scroll.clientWidth - this.state.labelWidth, 0);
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
   * A section heading of the grouped chart: one cell spanning both grid columns, with
   * the priority's icon and label sticky in the names column so it stays readable
   * while the timeline scrolls sideways.
   */
  private renderGroupHeader(chart: HTMLElement, priority: StreamPriority): void {
    const header = chart.createDiv({ cls: "axonite-projects-gantt-group" });
    const caption = header.createDiv({ cls: "axonite-projects-gantt-group-caption" });
    const icon = caption.createSpan({ cls: "axonite-projects-streams-priority-icon" });
    setIcon(icon, STREAM_PRIORITY_ICONS[priority]);
    icon.style.color = STREAM_PRIORITY_COLORS[priority];
    caption.createSpan({
      cls: "axonite-projects-gantt-group-title",
      text: STREAM_PRIORITY_LABELS[priority],
    });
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
    chart: HTMLElement,
    row: StreamRow,
    range: GanttRange,
    dayWidth: number,
    now: Date,
  ): void {
    const label = chart.createDiv({ cls: "axonite-projects-gantt-label" });
    label.dataset.path = row.path;
    label.style.boxShadow = `inset 5px 0 0 0 ${row.kindColor}`;
    // Stale marker, the same accent dot the streams tab draws at a row's right edge:
    // the stream has not changed for longer than its priority allows (CSS hook only).
    if (streamStaleness(row, now)) label.addClass("is-stale");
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
    label.addEventListener("click", () => this.openStream(row.path));
    // The same menu as the bar's, so an unscheduled stream's dependencies are
    // reachable too (it has no bar to right-click).
    label.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.openBarMenu(event, row);
    });

    const track = chart.createDiv({ cls: "axonite-projects-gantt-track" });
    this.rowEls.set(row.path, { label, track, bar: null, dates: null });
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
    handle.style.left = `${scroll.scrollLeft + this.state.labelWidth - 4}px`;
  }

  /** Writes the names column width into the chart's grid (also live, mid-drag). */
  private applyLabelWidth(chart: HTMLElement): void {
    chart.style.setProperty("--axonite-gantt-label", `${this.state.labelWidth}px`);
    chart.style.gridTemplateColumns = `${this.state.labelWidth}px var(--axonite-gantt-timeline)`;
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
    const dates = el.createSpan({ cls: "axonite-projects-gantt-bar-dates" });
    const endHandle = el.createDiv({ cls: "axonite-projects-gantt-handle is-end" });
    this.positionBar(el, bar, range, dayWidth);
    this.labelBar(el, dates, bar);
    const els = this.rowEls.get(row.path);
    if (els) {
      els.bar = el;
      els.dates = dates;
    }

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
    el.addEventListener("pointerenter", () => this.highlightDependencies(row.path, true));
    el.addEventListener("pointerleave", () => this.highlightDependencies(row.path, false));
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
      pushed = this.previewPush(row.path, next, pushed, range, dayWidth);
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
      if (changes.size > 0) void this.commitDates(changes);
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
      const drawn = moved ? current : { start: anchor, end: anchor + DEFAULT_BAR_DAYS - 1 };
      // A new bar obeys the dependencies like a dragged one: it lands no earlier than
      // its predecessors end, and its successors make room for it.
      const floor = earliestStartOf(row.path, this.bars, this.deps);
      const result = constrainBarStart(drawn, "move", floor);
      // The ghost stays as a stand-in until the vault change redraws the row.
      this.positionBar(ghost, result, range, dayWidth);
      this.labelBar(ghost, dates, result);
      const changes = this.previewPush(row.path, result, new Map(), range, dayWidth);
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
    if (this.refreshPending) this.renderChart();
  }

  /**
   * Shows, mid-drag, where the successors of `path` would land if its bar became
   * `bar` (see {@link pushSuccessors}): the pushed bars are moved live and the arrows
   * follow; successors pushed by the previous pointer position but not this one snap
   * back. Returns the currently pushed bars (the next call's `previous`).
   */
  private previewPush(
    path: string,
    bar: Bar,
    previous: ReadonlyMap<string, Bar>,
    range: GanttRange,
    dayWidth: number,
  ): Map<string, Bar> {
    const live = new Map(this.bars);
    live.set(path, bar);
    const pushed = pushSuccessors(path, live, this.deps);
    for (const [other, moved] of pushed) live.set(other, moved);
    for (const other of new Set([...previous.keys(), ...pushed.keys()])) {
      const els = this.rowEls.get(other);
      const current = live.get(other);
      if (!els?.bar || !els.dates || !current) continue;
      els.bar.toggleClass("is-pushed", pushed.has(other));
      this.positionBar(els.bar, current, range, dayWidth);
      this.labelBar(els.bar, els.dates, current);
    }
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
      if (!els?.bar || !els.dates || !bar) continue;
      els.bar.removeClass("is-pushed");
      this.positionBar(els.bar, bar, range, dayWidth);
      this.labelBar(els.bar, els.dates, bar);
    }
    this.layoutDependencies(this.bars);
  }

  /**
   * Writes the new dates of every changed bar, one note after another; a failed write
   * redraws from the vault so the live moves that did not land are undone.
   */
  private async commitDates(changes: ReadonlyMap<string, Bar>): Promise<void> {
    let ok = true;
    for (const [path, bar] of changes) {
      if (!(await this.setDates(path, bar))) ok = false;
    }
    if (!ok) this.renderChart();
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
    for (const path of Array.from(svg.querySelectorAll("path.axonite-projects-gantt-dep"))) {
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
      const ok = isDependencySatisfied(from, to);
      const xStub = x1 + ARROW_STUB;
      let points: { x: number; y: number }[];
      if (x2 >= xStub + ARROW_RUN_IN) {
        points = [
          { x: x1, y: y1 },
          { x: xStub, y: y1 },
          { x: xStub, y: y2 },
          { x: x2, y: y2 },
        ];
      } else if (y1 === y2) {
        // The same row cannot happen (a stream does not depend on itself), but a
        // degenerate geometry should still draw something sane.
        points = [
          { x: x1, y: y1 },
          { x: x2, y: y2 },
        ];
      } else {
        // Double back through the gap between the rows: the boundary right before
        // the dependent's row (its top when it lies below, its bottom when above).
        const gap =
          y2 > y1 ? toEls.track.offsetTop : toEls.track.offsetTop + toEls.track.offsetHeight;
        points = [
          { x: x1, y: y1 },
          { x: xStub, y: y1 },
          { x: xStub, y: gap },
          { x: x2 - ARROW_RUN_IN, y: gap },
          { x: x2 - ARROW_RUN_IN, y: y2 },
          { x: x2, y: y2 },
        ];
      }
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.classList.add("axonite-projects-gantt-dep");
      if (!ok) path.classList.add("is-violated");
      path.dataset.from = dep.from;
      path.dataset.to = dep.to;
      path.setAttribute("d", roundedPath(points));
      path.setAttribute("marker-end", `url(#${this.markerId()})`);
      svg.appendChild(path);
    }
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
    menu.addItem((item) => this.buildDependsOnItem(item, menu, row));
    if (barOfRow(row)) {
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
    const downstream = this.transitiveSuccessors(row.path);
    const predecessors = new Set(
      this.deps.filter((dep) => dep.to === row.path).map((dep) => dep.from),
    );
    const visible = new Set(this.visibleRows.map((other) => other.path));
    const candidates = this.allRows
      .filter(
        (other) =>
          other.path !== row.path &&
          !downstream.has(other.path) &&
          (visible.has(other.path) || predecessors.has(other.path)),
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

  /** Paths of every stream that depends on `path`, directly or through others. */
  private transitiveSuccessors(path: string): Set<string> {
    const seen = new Set<string>();
    const queue = [path];
    while (queue.length > 0) {
      const node = queue.shift() as string;
      for (const dep of this.deps) {
        if (dep.from !== node || seen.has(dep.to)) continue;
        seen.add(dep.to);
        queue.push(dep.to);
      }
    }
    return seen;
  }

  /**
   * Writes `row`'s predecessors as `depends_on` wikilinks — in the project's row order
   * so the list is stable — keeping the entries that name no known stream (a typo the
   * user may still want to fix by hand) at the end.
   */
  private async commitDependencies(
    row: StreamRow,
    predecessors: ReadonlySet<string>,
  ): Promise<void> {
    const known = new Set(this.allRows.map((other) => noteBasename(other.path)));
    const links = this.allRows
      .filter((other) => predecessors.has(other.path))
      .map((other) => streamWikilink(noteBasename(other.path), other.title));
    for (const name of row.dependsOn) {
      if (!known.has(name)) links.push(`[[${name}]]`);
    }
    await this.setDependencies(row.path, links);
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
