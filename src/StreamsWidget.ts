import { App, Component, MarkdownRenderer, Notice, setIcon, setTooltip, TFile } from "obsidian";
import { ProjectsRepository, RootFolderMissingError } from "@/repository";
import { openStreamsFilterPopup } from "@/StreamsFilterPopup";
import { highlightActiveStreamRow, renderStreamsTable } from "@/StreamsTableView";
import { renderStreamsLogs, StreamLogGroup, streamLogsToMarkdown } from "@/StreamsLogsView";
import {
  applyStreamsFilter,
  createDefaultStreamsViewState,
  distinctProjects,
  filterByProject,
  filterBySearch,
  filterLogEntriesByPeriod,
  isLogPeriodActive,
  isStreamsFilterActive,
  StreamRow,
  StreamsViewKind,
  StreamsViewState,
} from "@/streamsView";
import { StreamsViewStore } from "@/streamViewStore";

/** View kinds offered by the toolbar switcher, in display order. */
const VIEW_OPTIONS: { kind: StreamsViewKind; label: string; icon: string }[] = [
  { kind: "table", label: "Таблица", icon: "table" },
  { kind: "logs", label: "Логи", icon: "scroll-text" },
];

/** A live streams widget the plugin redraws when the vault's streams change. */
export interface StreamsRefreshTarget {
  refresh(): void;
}

/**
 * How the toolbar exposes the project axis:
 *
 * - `"filter"` — the code block's optional narrowing dropdown: shown only when the
 *   scope spans several projects, with an "Все проекты" entry, and `null` (all) is a
 *   valid selection.
 * - `"picker"` — the sidebar panel's project chooser: always shown, no "all" entry,
 *   exactly one project selected (the last used one, or the first).
 */
export type ProjectSelectorMode = "filter" | "picker";

/** What one render sees: the rows in scope and, for the picker, the project list. */
export interface StreamsScope {
  /**
   * Rows in scope, or `null` when the scope cannot be resolved — the host explains
   * how to fix that via `hints.unscoped`.
   */
  rows: StreamRow[] | null;
  /**
   * Picker mode only: every project the dropdown offers, in display order. Kept
   * separate from `rows` so a project with no streams still appears in the list.
   */
  projects?: string[];
}

/** Host-supplied wiring — everything that differs between the block and the panel. */
export interface StreamsWidgetOptions {
  /** Element the widget owns and redraws (emptied on every render). */
  containerEl: HTMLElement;
  /** Component owning the async `MarkdownRenderer` children of the logs view. */
  component: Component;
  /**
   * Resolves what this render shows.
   *
   * @throws {RootFolderMissingError} when the root folder is unset/missing — the
   * widget catches it and renders the standard hint.
   */
  collectScope: () => StreamsScope;
  /**
   * Vault path links and rendered Markdown resolve against, given the currently
   * selected project (`null` = no single project selected).
   */
  sourcePath: (project: string | null) => string;
  /** Key of the persisted view state in `data.json`, or `null` to skip persistence. */
  stateKey: string | null;
  store: StreamsViewStore;
  projectSelector: ProjectSelectorMode;
  /**
   * Compact toolbar for narrow hosts (the sidebar panel): the view switcher drops its
   * labels and keeps only tooltipped icons, so the row fits a ~280px leaf.
   */
  compact?: boolean;
  /** Extra classes on the widget root (state modifiers such as `is-sidebar`). */
  rootClasses?: string[];
  /**
   * Class added to each rendered log-entry body. Hosts outside a Markdown view pass
   * `"markdown-rendered"` so Obsidian's Markdown styles still apply.
   */
  markdownHostClass?: string;
  /** Host-specific wording of the empty states. */
  hints?: {
    /** Shown when {@link collectScope} returns `rows: null`. */
    unscoped?: string;
    /** Picker mode: shown when the vault holds no projects at all. */
    noProjects?: string;
    /** Shown when the selected scope holds no streams. */
    noStreams?: string;
  };
}

/**
 * The streams widget: a sortable, filterable table (or change-log list) of streams,
 * with a toolbar carrying the view switcher, the project selector, the priority-group
 * and filter buttons, and a live search. It owns the view state and redraws in place;
 * the host calls {@link refresh} when the vault's streams change.
 *
 * Host-agnostic on purpose — {@link StreamsWidgetOptions} carries everything that
 * differs between its two adapters: `ProjectStreamsBlock` (an `axonite-projects-streams`
 * code block inside a note) and `ProjectsPanelView` (the left-sidebar panel).
 */
export class StreamsWidget implements StreamsRefreshTarget {
  private readonly state: StreamsViewState = createDefaultStreamsViewState();
  /** Rows in scope from the last render — reused for in-place content redraws. */
  private scoped: StreamRow[] = [];
  /** Rows left after the project narrowing of the last content draw — picks the empty message. */
  private inProjectCount = 0;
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
    private readonly app: App,
    private readonly repository: ProjectsRepository,
    private readonly options: StreamsWidgetOptions,
  ) {}

  /** Adopts the persisted view state (if any) and draws. Call once, from the host's load. */
  mount(): void {
    this.restoreState();
    // Keeping the active-stream highlight in sync needs no redraw — only a class
    // swap on the already-rendered rows.
    this.options.component.registerEvent(
      this.app.workspace.on("file-open", () => this.highlightActiveStream()),
    );
    this.render();
  }

  /** Recomputes the rows from the vault and redraws, preserving the view state. */
  refresh(): void {
    this.render();
  }

  /** Releases what outlives the container (the body-anchored popup). Idempotent. */
  destroy(): void {
    this.closeFilterPopup();
  }

  /** Adopts the saved view state for this host's key, if any (no-op without one). */
  private restoreState(): void {
    const key = this.options.stateKey;
    if (!key) return;
    const saved = this.options.store.load(key);
    if (saved) Object.assign(this.state, saved);
  }

  /** Writes the current view state to the store, keyed by this host's key (no-op without one). */
  private persist(): void {
    const key = this.options.stateKey;
    if (key) this.options.store.save(key, this.state);
  }

  private render(): void {
    const el = this.options.containerEl;
    this.closeFilterPopup();
    this.contentEl = null;
    el.empty();
    el.addClass("axonite-projects-streams");
    if (this.options.compact) el.addClass("is-compact");
    for (const cls of this.options.rootClasses ?? []) el.addClass(cls);

    let scope: StreamsScope;
    try {
      scope = this.options.collectScope();
    } catch (error) {
      if (error instanceof RootFolderMissingError) {
        this.renderHint(`Axonite Projects: ${error.message}`);
      } else {
        console.error("Axonite Projects: не удалось собрать стримы", error);
        this.renderHint("Axonite Projects: не удалось собрать стримы. Подробности в консоли.");
      }
      return;
    }

    const picker = this.options.projectSelector === "picker";
    const projects = picker ? (scope.projects ?? []) : distinctProjects(scope.rows ?? []);

    if (picker && projects.length === 0) {
      this.renderHint(this.options.hints?.noProjects ?? "Проектов пока нет.");
      return;
    }

    if (scope.rows === null) {
      this.renderHint(
        this.options.hints?.unscoped ?? "Не удалось определить, какие стримы показать.",
      );
      return;
    }

    // Picker mode keeps the toolbar (and therefore the picker) on screen even with no
    // rows, so a stream-less project can be left again; the content area explains itself.
    if (!picker && scope.rows.length === 0) {
      this.renderHint(this.options.hints?.noStreams ?? "Стримов пока нет.");
      return;
    }

    this.scoped = scope.rows;
    if (picker) this.resolveProjectSelection(projects);
    this.renderToolbar(el, projects);
    this.contentEl = el.createDiv({ cls: "axonite-projects-streams-content" });
    this.renderContent();
  }

  /**
   * Picker mode: pins the selection to a project that actually exists — the persisted
   * one when it is still there, else the first offered (the default on a first open,
   * and the fallback after a project is renamed or deleted).
   */
  private resolveProjectSelection(projects: string[]): void {
    const current = this.state.projectFilter;
    if (current !== null && projects.includes(current)) return;
    this.state.projectFilter = projects[0];
    this.persist();
  }

  /**
   * Redraws just the content (table or "no matches" hint) from {@link scoped},
   * applying the project selection, the toolbar search, and the popup filter. Kept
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

    const inProject = filterByProject(this.scoped, this.state.projectFilter);
    this.inProjectCount = inProject.length;
    const filtered = applyStreamsFilter(
      filterBySearch(inProject, this.state.search),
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
        onOpenStream: (path) => this.openStream(path),
      });
      this.highlightActiveStream();
      return;
    }

    void this.renderWithLogs(content, filtered);
  }

  /** Re-applies the active-stream highlight to the currently rendered table, if any. */
  private highlightActiveStream(): void {
    if (this.contentEl) {
      highlightActiveStreamRow(this.contentEl, this.app.workspace.getActiveFile()?.path ?? null);
    }
  }

  /**
   * The empty-content placeholder: "no streams at all" when the selected project has
   * none (only reachable in picker mode), else "nothing matches the filter".
   */
  private renderNoMatches(content: HTMLElement): void {
    content.createDiv({
      cls: "axonite-projects-streams-hint",
      text:
        this.inProjectCount === 0
          ? (this.options.hints?.noStreams ?? "Стримов пока нет.")
          : "Нет стримов, удовлетворяющих условиям.",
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
        { onOpenStream: (path) => this.openStream(path) },
      );
      this.highlightActiveStream();
      return;
    }
    renderStreamsLogs(content, visible, this.state, {
      onOpenStream: (path) => this.openStream(path),
      renderMarkdown: (el, markdown) => {
        const { markdownHostClass } = this.options;
        if (markdownHostClass) el.addClass(markdownHostClass);
        void MarkdownRenderer.render(
          this.app,
          markdown,
          el,
          this.options.sourcePath(this.state.projectFilter),
          this.options.component,
        );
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
   * Renders the common toolbar. Layout, left to right: view switcher, the project
   * filter (filter mode only), then — pushed to the far right via the action
   * cluster's `margin-left: auto` (so the gap sits in the middle) — the group and
   * filter buttons, the search field, and, in picker mode, the project picker in
   * the right corner.
   */
  private renderToolbar(el: HTMLElement, projects: string[]): void {
    const toolbar = el.createDiv({ cls: "axonite-projects-streams-toolbar" });

    const views = toolbar.createDiv({ cls: "axonite-projects-streams-views" });
    for (const option of VIEW_OPTIONS) {
      const button = views.createEl("button", { cls: "axonite-projects-streams-view-btn" });
      button.type = "button";
      if (option.kind === this.state.view) button.addClass("is-active");
      setIcon(button.createSpan(), option.icon);
      // Compact hosts keep the icon only — the label moves into the tooltip.
      if (this.options.compact) {
        setTooltip(button, option.label);
        button.setAttribute("aria-label", option.label);
      } else {
        button.createSpan({ text: option.label });
      }
      button.addEventListener("click", () => {
        this.state.view = option.kind;
        this.persist();
        this.render();
      });
    }

    if (this.options.projectSelector === "filter") this.renderProjectFilter(toolbar, projects);
    // Group + filter buttons sit tight together in their own flex cluster, which the
    // `margin-left: auto` pushes to the right; the search field trails it.
    const actions = toolbar.createDiv({ cls: "axonite-projects-streams-actions" });
    if (this.state.view === "logs") this.renderCopyButton(actions);
    this.renderGroupToggle(actions);
    this.renderFilterButton(actions);
    this.renderSearch(toolbar);
    if (this.options.projectSelector === "picker") this.renderProjectPicker(toolbar, projects);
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
  private renderProjectFilter(toolbar: HTMLElement, projects: string[]): void {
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

  /**
   * The panel's project chooser: every project in the vault, exactly one selected
   * (see {@link resolveProjectSelection}) and no "all projects" entry. Switching
   * projects only redraws the content — the scope already holds every project's rows.
   */
  private renderProjectPicker(toolbar: HTMLElement, projects: string[]): void {
    const select = toolbar.createEl("select", { cls: "dropdown axonite-projects-streams-project" });
    for (const project of projects) {
      select.createEl("option", { text: project, value: project });
    }
    select.value = this.state.projectFilter ?? "";
    setTooltip(select, "Проект");
    select.setAttribute("aria-label", "Проект");
    select.addEventListener("change", () => {
      this.state.projectFilter = select.value;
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

  private openStream(path: string): void {
    void this.app.workspace.openLinkText(
      path,
      this.options.sourcePath(this.state.projectFilter),
      false,
    );
  }

  private renderHint(text: string): void {
    this.options.containerEl.createDiv({ cls: "axonite-projects-streams-hint", text });
  }
}
