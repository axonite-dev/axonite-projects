import {
  ItemView,
  MarkdownRenderer,
  Notice,
  setIcon,
  setTooltip,
  TFile,
  ViewStateResult,
  Workspace,
  WorkspaceLeaf,
} from "obsidian";
import { formatDate } from "@/datetime";
import { buildGanttTree } from "@/gantt";
import { ProjectsRepository, RootFolderMissingError } from "@/repository";
import { collectStreamLogGroups } from "@/streamLogs";
import { renderStreamsLogs, StreamLogGroup, streamLogsToMarkdown } from "@/StreamsLogsView";
import { EMPTY_LOG_PERIOD, LogPeriod, StreamRow, streamToRow } from "@/streamsView";
import { StreamsRefreshTarget } from "@/StreamsWidget";
import { LogPeriodStore } from "@/streamViewStore";

/** View type of a project's report page — also the `data-type` its leaf carries. */
export const PROJECT_REPORT_VIEW_TYPE = "axonite-project-report";

/** Icon of the report page — the scroll of the widget's «Логи» view. */
export const PROJECT_REPORT_ICON = "scroll-text";

/** Persisted leaf state of a project's report page. */
interface ProjectReportViewState {
  project: string;
}

/** Reads a leaf state blob back into the project name it names. */
function readState(raw: unknown): string {
  if (
    raw &&
    typeof raw === "object" &&
    typeof (raw as ProjectReportViewState).project === "string"
  ) {
    return (raw as ProjectReportViewState).project;
  }
  return "";
}

/** `YYYY-MM-DD` of today shifted by `days` (negative = into the past). */
function isoDaysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return formatDate(date);
}

/**
 * A project's **report page**: the logs view of the streams widget given a full tab of
 * its own, with the log period pulled out of the filter popup into a permanent filter
 * bar at the top (quick "за вчера" / "за неделю" / reset shortcuts included) and a copy
 * button that serializes the report with links to the stream notes instead of bare
 * titles.
 *
 * Unlike {@link ProjectStreamsView} this is a leaf in the **main** tab area — a report
 * is read and copied, not consulted alongside a note — and there is one tab per project
 * (see {@link openProjectReportTab}). The chosen period is persisted per project, so it
 * survives a restart.
 */
export class ProjectReportView extends ItemView implements StreamsRefreshTarget {
  /** Project this page reports on; `""` until the first {@link setState}. */
  private projectName = "";
  /** Project note's path, refreshed on every render (link resolution root). */
  private notePath = "";
  /** Set once {@link onOpen} ran — before that, `setState` must not build the DOM. */
  private opened = false;
  /** The window this report covers — its whole state, persisted per project. */
  private period: LogPeriod = { ...EMPTY_LOG_PERIOD };
  private contentContainerEl: HTMLElement | null = null;
  private fromInput: HTMLInputElement | null = null;
  private toInput: HTMLInputElement | null = null;
  /** Log groups of the last render (sorted as shown) — what the copy button serializes. */
  private logGroups: StreamLogGroup[] = [];
  /**
   * Monotonic token discriminating renders: the logs are read from disk asynchronously,
   * so a later render makes an in-flight one discard its result instead of overwriting
   * the view.
   */
  private renderToken = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly repository: ProjectsRepository,
    private readonly store: LogPeriodStore,
    /** Joins the plugin's refresh registry; returns the un-registration. */
    private readonly registerHost: (host: StreamsRefreshTarget) => () => void,
  ) {
    super(leaf);
    // A static view, not a navigable file view: no back/forward history entries.
    this.navigation = false;
  }

  /** Project this page reports on — the identity {@link openProjectReportTab} matches on. */
  get project(): string {
    return this.projectName;
  }

  getViewType(): string {
    return PROJECT_REPORT_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.projectName.length > 0 ? `Отчёт: ${this.projectName}` : "Отчёт";
  }

  getIcon(): string {
    return PROJECT_REPORT_ICON;
  }

  getState(): Record<string, unknown> {
    return { project: this.projectName };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const project = readState(state);
    if (project !== this.projectName) {
      this.projectName = project;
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
  }

  /** Re-reads the logs from the vault and redraws the report, keeping the period. */
  refresh(): void {
    this.renderContent();
  }

  /** Adopts the saved period for this project, if any. */
  private restoreState(): void {
    this.period = this.store.load(this.projectName) ?? { ...EMPTY_LOG_PERIOD };
  }

  /** Writes the current period to the store (a debounced `data.json` write). */
  private persist(): void {
    if (this.projectName.length === 0) return;
    this.store.save(this.projectName, this.period);
  }

  /**
   * (Re)builds the page: the filter bar, then the report container. Called from both
   * `onOpen` and `setState` — Obsidian may run them in either order — and does nothing
   * until the container exists, so the later of the two does the work.
   */
  private rebuild(): void {
    if (!this.opened) return;
    this.contentEl.empty();
    this.renderFilters(this.contentEl);
    this.contentContainerEl = this.contentEl.createDiv({
      cls: "axonite-projects-report-content markdown-rendered",
    });
    this.renderContent();
  }

  /**
   * The filter bar: the log-period range (the same two date inputs the filter popup
   * offers), the quick-period shortcuts, and — pushed to the far right — the copy
   * button. Stays visible above the report; only the report below it scrolls.
   */
  private renderFilters(parent: HTMLElement): void {
    const bar = parent.createDiv({ cls: "axonite-projects-report-filters" });
    bar.createSpan({ cls: "axonite-projects-report-filters-label", text: "Период логов" });

    const range = bar.createDiv({ cls: "axonite-projects-streams-filter-range" });
    this.fromInput = this.renderDateInput(
      range,
      "от",
      () => this.period.from,
      (value) => {
        this.period.from = value;
      },
    );
    range.createSpan({ cls: "axonite-projects-streams-filter-range-sep", text: "—" });
    this.toInput = this.renderDateInput(
      range,
      "до",
      () => this.period.to,
      (value) => {
        this.period.to = value;
      },
    );

    const quick = bar.createDiv({ cls: "axonite-projects-report-quick" });
    this.renderQuickButton(quick, "Вчера", () => {
      const yesterday = isoDaysAgo(-1);
      return { from: yesterday, to: yesterday };
    });
    // «За неделю» — последние 7 дней, включая сегодня.
    this.renderQuickButton(quick, "За неделю", () => ({ from: isoDaysAgo(-6), to: isoDaysAgo(0) }));
    this.renderQuickButton(quick, "Сбросить", () => ({ from: "", to: "" }));

    this.renderCopyButton(bar);
  }

  /** One bound of the period: a date input writing into the state and redrawing. */
  private renderDateInput(
    parent: HTMLElement,
    label: string,
    get: () => string,
    set: (value: string) => void,
  ): HTMLInputElement {
    const input = parent.createEl("input", { cls: "axonite-projects-streams-filter-date" });
    input.type = "date";
    input.value = get();
    input.setAttribute("aria-label", `Период логов: ${label}`);
    input.addEventListener("change", () => {
      set(input.value);
      this.persist();
      this.renderContent();
    });
    return input;
  }

  /** A quick-period button: applies the bounds `period()` returns to both inputs. */
  private renderQuickButton(
    parent: HTMLElement,
    label: string,
    period: () => { from: string; to: string },
  ): void {
    const button = parent.createEl("button", { cls: "axonite-projects-report-quick-btn" });
    button.type = "button";
    button.setText(label);
    button.addEventListener("click", () => {
      const { from, to } = period();
      this.period.from = from;
      this.period.to = to;
      if (this.fromInput) this.fromInput.value = from;
      if (this.toInput) this.toInput.value = to;
      this.persist();
      this.renderContent();
    });
  }

  /**
   * Copy-to-clipboard button: serializes the rendered report to Markdown — with each
   * stream's heading turned into a link to its note (see {@link headingLink}) — and
   * flashes a check icon on success.
   */
  private renderCopyButton(parent: HTMLElement): void {
    const button = parent.createEl("button", { cls: "axonite-projects-report-copy-btn" });
    button.type = "button";
    const icon = button.createSpan();
    setIcon(icon, "clipboard-copy");
    setTooltip(button, "Скопировать отчёт");
    button.setAttribute("aria-label", "Скопировать отчёт");
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(
          streamLogsToMarkdown(this.logGroups, { heading: (row) => this.headingLink(row) }),
        );
        new Notice("Отчёт скопирован в буфер обмена");
        setIcon(icon, "check");
        window.setTimeout(() => setIcon(icon, "clipboard-copy"), 1500);
      } catch (error) {
        console.error("Axonite Projects: не удалось скопировать отчёт", error);
        new Notice("Не удалось скопировать отчёт");
      }
    });
  }

  /**
   * A stream's heading in the copied report: a link to its note, titled with the stream
   * name. Built through `generateMarkdownLink` so the vault's own link settings (wiki vs
   * Markdown, shortest path) are respected; a row whose note is gone falls back to a
   * plain wiki link on its path.
   */
  private headingLink(row: StreamRow): string {
    const file = this.app.vault.getAbstractFileByPath(row.path);
    if (file instanceof TFile) {
      return this.app.fileManager.generateMarkdownLink(file, this.notePath, undefined, row.title);
    }
    return `[[${row.path.replace(/\.md$/, "")}|${row.title}]]`;
  }

  /**
   * Redraws the report: collects the project's streams, reads their change-log entries
   * within the selected period, and renders the logs list. Guarded by
   * {@link renderToken} so a redraw started while a read is in flight wins.
   */
  private renderContent(): void {
    const content = this.contentContainerEl;
    if (!content) return;
    const token = ++this.renderToken;
    content.empty();
    this.logGroups = [];

    let rows: StreamRow[] | null;
    try {
      rows = this.collectRows();
    } catch (error) {
      if (error instanceof RootFolderMissingError) {
        this.renderHint(content, `Axonite Projects: ${error.message}`);
      } else {
        console.error("Axonite Projects: не удалось собрать стримы", error);
        this.renderHint(
          content,
          "Axonite Projects: не удалось собрать стримы. Подробности в консоли.",
        );
      }
      return;
    }

    if (rows === null) {
      this.renderHint(content, `Проект «${this.projectName}» не найден.`);
      return;
    }
    if (rows.length === 0) {
      this.renderHint(content, "Стримов пока нет.");
      return;
    }

    void this.renderLogs(content, rows, token);
  }

  /** Reads the project's streams asynchronously and draws them, unless superseded. */
  private async renderLogs(content: HTMLElement, rows: StreamRow[], token: number): Promise<void> {
    const { from, to } = this.period;
    const groups = await collectStreamLogGroups(this.app, this.repository, rows, from, to);
    if (token !== this.renderToken || this.contentContainerEl !== content) return;
    this.logGroups = groups.filter((group) => group.entries.length > 0);
    content.empty();
    renderStreamsLogs(content, this.logGroups, {
      onOpenStream: (path) => void this.app.workspace.openLinkText(path, this.notePath, false),
      renderMarkdown: (el, markdown) =>
        void MarkdownRenderer.render(this.app, markdown, el, this.notePath, this),
    });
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
    // Substreams get no group of their own: their entries are already mirrored into the
    // parent's log, and with the child absent from `rows` those copies are kept. Same
    // one-level rule as the streams tab and the Gantt.
    const rows = project.streams.map((stream) =>
      streamToRow(stream, project.kinds, project.persons, project.streamTypes),
    );
    const { parentOf } = buildGanttTree(rows);
    return rows.filter((row) => !parentOf.has(row.path));
  }

  private renderHint(parent: HTMLElement, text: string): void {
    parent.createDiv({ cls: "axonite-projects-streams-hint", text });
  }
}

/**
 * Opens `project`'s report page in the main tab area, or reveals the one already open
 * for it — so the panel's menu never spawns a second tab for the same project. Unlike
 * the streams tab this is a leaf in the main area: a report is a full-width document to
 * read and copy, not a companion to the notes beside it.
 */
export async function openProjectReportTab(workspace: Workspace, project: string): Promise<void> {
  const existing = workspace
    .getLeavesOfType(PROJECT_REPORT_VIEW_TYPE)
    .find((leaf) => reportProjectOfLeaf(leaf) === project);
  if (existing) {
    await workspace.revealLeaf(existing);
    return;
  }
  const leaf = workspace.getLeaf("tab");
  await leaf.setViewState({
    type: PROJECT_REPORT_VIEW_TYPE,
    active: true,
    state: { project } satisfies ProjectReportViewState,
  });
  await workspace.revealLeaf(leaf);
}

/**
 * The project a report leaf shows. Reads the live view when it is built, and falls back
 * to the leaf's persisted state — during a workspace restore the view may still be
 * deferred, and then only the state blob knows the project.
 */
function reportProjectOfLeaf(leaf: WorkspaceLeaf): string {
  const view = leaf.view;
  if (view instanceof ProjectReportView && view.project.length > 0) return view.project;
  return readState(leaf.getViewState().state);
}
