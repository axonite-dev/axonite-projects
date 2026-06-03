import {
  App,
  MarkdownPostProcessorContext,
  MarkdownRenderChild,
  MarkdownRenderer,
  Notice,
  setIcon,
  setTooltip,
  TFile,
} from "obsidian";
import { ProjectsRepository, RootFolderMissingError } from "@/repository";
import { openStreamsFilterPopup } from "@/StreamsFilterPopup";
import { renderStreamsTable } from "@/StreamsTableView";
import { renderStreamsLogs, StreamLogGroup, streamLogsToMarkdown } from "@/StreamsLogsView";
import {
  applyStreamsFilter,
  createDefaultStreamsViewState,
  defaultSortDirection,
  distinctProjects,
  filterByProject,
  filterBySearch,
  filterLogEntriesByPeriod,
  isLogPeriodActive,
  isStreamsFilterActive,
  StreamRow,
  StreamsViewKind,
  StreamSortField,
  StreamsViewState,
  streamToRow,
} from "@/streamsView";
import { generateStreamViewId, StreamsViewStore } from "@/streamViewStore";

/** Code-block fence the streams widget is rendered from. */
export const STREAMS_BLOCK_LANGUAGE = "axonite-projects-streams";

/** Which streams a block shows: a project list, every project, or the host project. */
export interface StreamsBlockConfig {
  /** Explicit project names, the literal `"all"`, or `null` for the host project. */
  projects: string[] | "all" | null;
  /**
   * Stable id keying this block's persisted view state in `data.json`. `null` until
   * the block first assigns one (written back into the block's `id:` line on load).
   */
  id: string | null;
}

/**
 * Parses the code-block body. Two keys are recognized:
 *
 * ```
 * projects: all          # every project in the vault
 * projects: A, B         # the named projects
 * id: axp-k7m2x9q4       # persisted-view id (auto-assigned, not meant to be hand-set)
 * ```
 *
 * An empty body (the common case) leaves `projects` as `null`, meaning "the
 * project this note belongs to". Blank lines and `#` comments are ignored.
 */
export function parseStreamsBlockConfig(source: string): StreamsBlockConfig {
  let projects: string[] | "all" | null = null;
  let id: string | null = null;
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const match = /^(\w+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (key === "projects" || key === "project") {
      if (value.toLowerCase() === "all" || value === "*") {
        projects = "all";
      } else {
        const names = value
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name.length > 0);
        projects = names.length > 0 ? names : null;
      }
    } else if (key === "id") {
      id = value.length > 0 ? value : null;
    }
  }
  return { projects, id };
}

/** View kinds offered by the toolbar switcher, in display order. */
const VIEW_OPTIONS: { kind: StreamsViewKind; label: string; icon: string }[] = [
  { kind: "table", label: "Таблица", icon: "table" },
  { kind: "logs", label: "Логи", icon: "scroll-text" },
];

/**
 * The streams widget rendered from an `axonite-projects-streams` code block — works in
 * both Live Preview and Reading view (a `MarkdownCodeBlockProcessor` covers both,
 * unlike the editor-only widgets of Tasks 5–6). It owns the view state (sort,
 * filter, active view) and redraws in place; the host plugin calls {@link refresh}
 * when the vault's streams change so the table stays current without a re-open.
 *
 * Extends `MarkdownRenderChild` so its lifecycle is tied to the rendered block:
 * Obsidian unloads it when the block scrolls out, is edited, or the note closes,
 * which is when the plugin drops it from its refresh registry.
 */
export class ProjectStreamsBlock extends MarkdownRenderChild {
  private readonly state: StreamsViewState = createDefaultStreamsViewState();
  /** Rows in scope from the last render — reused for in-place content redraws. */
  private scoped: StreamRow[] = [];
  /** The content container (table or "no matches" hint), redrawn on search/sort. */
  private contentEl: HTMLElement | null = null;
  /** Closes the open filter popup, or `null` when none is open. */
  private closePopup: (() => void) | null = null;
  /**
   * Log groups from the last logs-view render (sorted as shown) — the source the
   * copy button serializes. Empty whenever the logs view is not the active draw.
   */
  private logGroups: StreamLogGroup[] = [];
  /**
   * Monotonic token discriminating logs renders: a fetch reads each stream's
   * body asynchronously, so a later render (sort/filter/refresh) bumps this to
   * make stale fetches discard their result instead of overwriting the view.
   */
  private logsRenderToken = 0;

  constructor(
    containerEl: HTMLElement,
    private readonly app: App,
    private readonly repository: ProjectsRepository,
    private readonly config: StreamsBlockConfig,
    private readonly ctx: MarkdownPostProcessorContext,
    private readonly store: StreamsViewStore,
  ) {
    super(containerEl);
  }

  onload(): void {
    this.restoreState();
    this.render();
    // First render of a block without an id: stamp one into its source so the view
    // state has a stable key. One write per block, ever — never on a filter change.
    void this.ensurePersistentId();
  }

  /** Adopts the saved view state for this block's id, if any (no-op until one is assigned). */
  private restoreState(): void {
    const id = this.config.id;
    if (!id) return;
    const saved = this.store.load(id);
    if (saved) Object.assign(this.state, saved);
  }

  /** Writes the current view state to the store, keyed by this block's id (no-op without one). */
  private persist(): void {
    if (this.config.id) this.store.save(this.config.id, this.state);
  }

  /**
   * When the block carries no `id:` yet, generates one and inserts it as the first
   * body line via a single `vault.process`. Editing the source re-runs the code-block
   * processor, so a fresh instance comes back with the id present and persistence
   * live — this instance stays ephemeral. Aborts quietly when the block's location is
   * unknown (e.g. an embed/export) or the fence no longer matches.
   */
  private async ensurePersistentId(): Promise<void> {
    if (this.config.id) return;
    const info = this.ctx.getSectionInfo(this.containerEl);
    if (!info) return;
    const file = this.app.vault.getAbstractFileByPath(this.ctx.sourcePath);
    if (!(file instanceof TFile)) return;
    const id = generateStreamViewId();
    await this.app.vault.process(file, (data) => insertBlockId(data, info.lineStart, id));
  }

  onunload(): void {
    this.closeFilterPopup();
  }

  /** Recomputes the rows from the vault and redraws, preserving the view state. */
  refresh(): void {
    this.render();
  }

  private render(): void {
    const el = this.containerEl;
    this.closeFilterPopup();
    this.contentEl = null;
    el.empty();
    el.addClass("axonite-projects-streams");

    let scoped: StreamRow[] | null;
    try {
      scoped = this.collectRows();
    } catch (error) {
      if (error instanceof RootFolderMissingError) {
        this.renderHint(`Axonite Projects: ${error.message}`);
      } else {
        console.error("Axonite Projects: не удалось собрать стримы", error);
        this.renderHint("Axonite Projects: не удалось собрать стримы. Подробности в консоли.");
      }
      return;
    }

    if (scoped === null) {
      this.renderHint(
        "Блок «axonite-projects-streams» нужно разместить на заметке проекта " +
          "или указать `projects:` в его теле.",
      );
      return;
    }

    if (scoped.length === 0) {
      this.renderHint("Стримов пока нет.");
      return;
    }

    this.scoped = scoped;
    this.renderToolbar(el, scoped);
    this.contentEl = el.createDiv({ cls: "axonite-projects-streams-content" });
    this.renderContent();
  }

  /**
   * Redraws just the content (table or "no matches" hint) from {@link scoped},
   * applying the project filter, the toolbar search, and the popup filter. Kept
   * separate from {@link render} so search keystrokes and sort clicks redraw the
   * table without rebuilding the toolbar (which would steal the input's focus).
   */
  private renderContent(): void {
    const content = this.contentEl;
    if (!content) return;
    content.empty();
    // Any in-flight logs fetch is now stale; bump the token so it discards itself.
    this.logsRenderToken++;
    this.logGroups = [];

    const filtered = applyStreamsFilter(
      filterBySearch(filterByProject(this.scoped, this.state.projectFilter), this.state.search),
      this.state.filter,
    );

    // Table view without a log-period filter renders straight from the metadata
    // cache — no disk reads. Any other case (logs view, or a log-period filter in
    // either view) needs each stream's change-log entries, fetched asynchronously.
    if (this.state.view === "table" && !isLogPeriodActive(this.state.filter)) {
      if (filtered.length === 0) {
        this.renderNoMatches(content);
        return;
      }
      renderStreamsTable(content, filtered, this.state, {
        onSortToggle: (field) => this.toggleSort(field),
        onOpenStream: (path) => this.openStream(path),
      });
      return;
    }

    void this.renderWithLogs(content, filtered);
  }

  /** The "nothing matches the current filter" placeholder. */
  private renderNoMatches(content: HTMLElement): void {
    content.createDiv({
      cls: "axonite-projects-streams-hint",
      text: "Нет стримов, удовлетворяющих условиям.",
    });
  }

  /**
   * Renders any view that needs change-log entries: reads each filtered stream's
   * log from disk (entries are not in the metadata cache), keeps only the entries
   * within the log period, then draws the active view. When the log period is set,
   * a stream qualifies only if it has a matching entry, so empty groups are dropped
   * for both the table and the logs list. Guarded by {@link logsRenderToken} so a
   * redraw started while this fetch is in flight wins — a superseded fetch returns
   * without touching the DOM or state.
   */
  private async renderWithLogs(content: HTMLElement, rows: StreamRow[]): Promise<void> {
    const token = this.logsRenderToken;
    const groups = await this.collectLogGroups(rows);
    if (token !== this.logsRenderToken || this.contentEl !== content) return;
    // A log-period filter narrows the set to streams that actually logged in the
    // window; without it, every in-scope stream stays (the logs list omits empty
    // ones itself, the table shows them regardless).
    const visible = isLogPeriodActive(this.state.filter)
      ? groups.filter((group) => group.entries.length > 0)
      : groups;
    this.logGroups = visible;
    content.empty();
    if (visible.length === 0) {
      this.renderNoMatches(content);
      return;
    }
    if (this.state.view === "table") {
      renderStreamsTable(
        content,
        visible.map((group) => group.row),
        this.state,
        {
          onSortToggle: (field) => this.toggleSort(field),
          onOpenStream: (path) => this.openStream(path),
        },
      );
      return;
    }
    renderStreamsLogs(content, visible, this.state, {
      onOpenStream: (path) => this.openStream(path),
      renderMarkdown: (el, markdown) => {
        void MarkdownRenderer.render(this.app, markdown, el, this.ctx.sourcePath, this);
      },
    });
  }

  /**
   * Pairs each row with its stream note's change-log entries (read from disk),
   * keeping only the entries inside the filter's log period — the authoritative
   * "logs made in this window" selection.
   */
  private async collectLogGroups(rows: StreamRow[]): Promise<StreamLogGroup[]> {
    const { logFrom, logTo } = this.state.filter;
    const groups: StreamLogGroup[] = [];
    for (const row of rows) {
      const file = this.app.vault.getAbstractFileByPath(row.path);
      const entries = file instanceof TFile ? await this.repository.readLogEntries(file) : [];
      groups.push({ row, entries: filterLogEntriesByPeriod(entries, logFrom, logTo) });
    }
    return groups;
  }

  /**
   * Builds the rows in scope: the configured project list, every project, or —
   * by default — the project this note belongs to. Returns `null` when the
   * default scope applies but the note sits in no known project (so the host can
   * explain how to use the block).
   *
   * @throws {RootFolderMissingError} when the root folder is unset/missing.
   */
  private collectRows(): StreamRow[] | null {
    const tree = this.repository.buildTree();
    const { projects } = this.config;

    let inScope;
    if (projects === "all") {
      inScope = tree.projects;
    } else if (Array.isArray(projects)) {
      const wanted = new Set(projects);
      inScope = tree.projects.filter((project) => wanted.has(project.name));
    } else {
      const folder = this.repository.projectFolderForPath(this.ctx.sourcePath);
      const host = folder ? tree.projects.find((project) => project.folder === folder) : undefined;
      if (!host) return null;
      inScope = [host];
    }

    return inScope.flatMap((project) =>
      project.streams.map((stream) => streamToRow(stream, project.kinds)),
    );
  }

  /**
   * Renders the common toolbar. Layout, left to right: view switcher, optional
   * project filter, then — pushed to the far right via the filter button's
   * `margin-left: auto` (so the gap sits in the middle) — the filter button and
   * the search field in the right corner.
   */
  private renderToolbar(el: HTMLElement, scoped: StreamRow[]): void {
    const toolbar = el.createDiv({ cls: "axonite-projects-streams-toolbar" });

    const views = toolbar.createDiv({ cls: "axonite-projects-streams-views" });
    for (const option of VIEW_OPTIONS) {
      const button = views.createEl("button", { cls: "axonite-projects-streams-view-btn" });
      button.type = "button";
      if (option.kind === this.state.view) button.addClass("is-active");
      setIcon(button.createSpan(), option.icon);
      button.createSpan({ text: option.label });
      button.addEventListener("click", () => {
        this.state.view = option.kind;
        this.persist();
        this.render();
      });
    }

    this.renderProjectFilter(toolbar, scoped);
    // Group + filter buttons sit tight together in their own flex cluster, which the
    // `margin-left: auto` pushes to the right; the search field trails it.
    const actions = toolbar.createDiv({ cls: "axonite-projects-streams-actions" });
    if (this.state.view === "logs") this.renderCopyButton(actions);
    this.renderGroupToggle(actions);
    this.renderFilterButton(actions);
    this.renderSearch(toolbar);
  }

  /**
   * Copy-to-clipboard button, shown only in the logs view: serializes the current
   * (filtered, sorted) log groups to Markdown and writes them to the clipboard,
   * flashing a check icon on success. Logs are fetched asynchronously, so the
   * button reflects whatever {@link logGroups} held at click time.
   */
  private renderCopyButton(toolbar: HTMLElement): void {
    const button = toolbar.createEl("button", { cls: "axonite-projects-streams-copy-btn" });
    button.type = "button";
    const icon = button.createSpan();
    setIcon(icon, "clipboard-copy");
    setTooltip(button, "Скопировать логи");
    button.setAttribute("aria-label", "Скопировать логи");
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(streamLogsToMarkdown(this.logGroups, this.state));
        new Notice("Логи скопированы в буфер обмена");
        setIcon(icon, "check");
        window.setTimeout(() => setIcon(icon, "clipboard-copy"), 1500);
      } catch (error) {
        console.error("Axonite Projects: не удалось скопировать логи", error);
        new Notice("Не удалось скопировать логи");
      }
    });
  }

  /**
   * Toggle for {@link StreamsViewState.groupByPriority}: when active, rows are grouped
   * by priority (critical → none) and the column sort orders within each band.
   */
  private renderGroupToggle(toolbar: HTMLElement): void {
    const button = toolbar.createEl("button", { cls: "axonite-projects-streams-group-btn" });
    button.type = "button";
    setIcon(button.createSpan(), "layers");
    setTooltip(button, "Группировать по приоритету");
    button.setAttribute("aria-label", "Группировать по приоритету");
    button.toggleClass("is-active", this.state.groupByPriority);
    button.addEventListener("click", () => {
      this.state.groupByPriority = !this.state.groupByPriority;
      button.toggleClass("is-active", this.state.groupByPriority);
      this.persist();
      this.renderContent();
    });
  }

  /** Multi-project scope only: a dropdown to narrow the table to one project. */
  private renderProjectFilter(toolbar: HTMLElement, scoped: StreamRow[]): void {
    const projects = distinctProjects(scoped);
    if (projects.length <= 1) {
      // Single project in scope: the filter is meaningless — drop any stale value.
      this.state.projectFilter = null;
      return;
    }
    if (this.state.projectFilter && !projects.includes(this.state.projectFilter)) {
      this.state.projectFilter = null;
    }

    const select = toolbar.createEl("select", { cls: "dropdown axonite-projects-streams-filter" });
    select.createEl("option", { text: "Все проекты", value: "" });
    for (const project of projects) {
      select.createEl("option", { text: project, value: project });
    }
    select.value = this.state.projectFilter ?? "";
    select.addEventListener("change", () => {
      this.state.projectFilter = select.value.length > 0 ? select.value : null;
      this.persist();
      this.renderContent();
    });
  }

  /** Toolbar search field: filters by title substring live, as the user types. */
  private renderSearch(toolbar: HTMLElement): void {
    const search = toolbar.createDiv({ cls: "axonite-projects-streams-search" });
    const input = search.createEl("input", { cls: "axonite-projects-streams-search-input" });
    input.type = "text";
    input.placeholder = "Поиск";
    input.value = this.state.search;
    setIcon(search.createSpan({ cls: "axonite-projects-streams-search-icon" }), "search");
    input.addEventListener("input", () => {
      this.state.search = input.value;
      this.persist();
      this.renderContent();
    });
  }

  /** Filter button: toggles the popup; lit with the active color when a filter is set. */
  private renderFilterButton(toolbar: HTMLElement): void {
    const button = toolbar.createEl("button", { cls: "axonite-projects-streams-filter-btn" });
    button.type = "button";
    button.setAttribute("aria-label", "Фильтр");
    setIcon(button.createSpan(), "filter");
    button.toggleClass("is-active", isStreamsFilterActive(this.state.filter));
    button.addEventListener("click", () => this.toggleFilterPopup(button));
  }

  /** Opens the filter popup anchored to `anchor`, or closes it if already open. */
  private toggleFilterPopup(anchor: HTMLElement): void {
    if (this.closePopup) {
      this.closeFilterPopup();
      return;
    }
    this.closePopup = openStreamsFilterPopup(anchor, this.state.filter, {
      onApply: (filter) => {
        this.state.filter = filter;
        this.persist();
        this.render();
      },
      onClose: () => {
        this.closePopup = null;
      },
    });
  }

  /** Closes the filter popup if open (idempotent). */
  private closeFilterPopup(): void {
    this.closePopup?.();
  }

  /** Flips the direction when re-clicking the sorted column, else switches to it. */
  private toggleSort(field: StreamSortField): void {
    if (this.state.sortBy === field) {
      this.state.sortDir = this.state.sortDir === "asc" ? "desc" : "asc";
    } else {
      this.state.sortBy = field;
      this.state.sortDir = defaultSortDirection(field);
    }
    this.persist();
    this.renderContent();
  }

  private openStream(path: string): void {
    void this.app.workspace.openLinkText(path, this.ctx.sourcePath, false);
  }

  private renderHint(text: string): void {
    this.containerEl.createDiv({ cls: "axonite-projects-streams-hint", text });
  }
}

/**
 * Inserts an `id: <id>` line immediately after the block's opening fence at
 * `fenceLine`. Returns `content` unchanged if that line is not our opening fence
 * (a stale {@link MarkdownPostProcessorContext.getSectionInfo} offset) — better to
 * skip persistence this session than to corrupt the note.
 */
function insertBlockId(content: string, fenceLine: number, id: string): string {
  const lines = content.split("\n");
  if (!lines[fenceLine]?.includes(STREAMS_BLOCK_LANGUAGE)) return content;
  lines.splice(fenceLine + 1, 0, `id: ${id}`);
  return lines.join("\n");
}
