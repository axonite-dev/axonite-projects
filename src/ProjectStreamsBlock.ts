import { App, MarkdownRenderChild, setIcon } from "obsidian";
import { ProjectsRepository, RootFolderMissingError } from "@/repository";
import { openStreamsFilterPopup } from "@/StreamsFilterPopup";
import { renderStreamsTable } from "@/StreamsTableView";
import {
  applyStreamsFilter,
  createDefaultStreamsViewState,
  defaultSortDirection,
  distinctProjects,
  filterByProject,
  filterBySearch,
  isStreamsFilterActive,
  StreamRow,
  StreamsViewKind,
  StreamSortField,
  StreamsViewState,
  streamToRow,
} from "@/streamsView";

/** Code-block fence the streams widget is rendered from. */
export const STREAMS_BLOCK_LANGUAGE = "axonite-projects-streams";

/** Which streams a block shows: a project list, every project, or the host project. */
export interface StreamsBlockConfig {
  /** Explicit project names, the literal `"all"`, or `null` for the host project. */
  projects: string[] | "all" | null;
}

/**
 * Parses the code-block body. Currently only `projects:` is recognized:
 *
 * ```
 * projects: all          # every project in the vault
 * projects: A, B         # the named projects
 * ```
 *
 * An empty body (the common case) leaves `projects` as `null`, meaning "the
 * project this note belongs to". Blank lines and `#` comments are ignored.
 */
export function parseStreamsBlockConfig(source: string): StreamsBlockConfig {
  let projects: string[] | "all" | null = null;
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
    }
  }
  return { projects };
}

/** View kinds offered by the toolbar switcher. Only the table exists today. */
const VIEW_OPTIONS: { kind: StreamsViewKind; label: string; icon: string }[] = [
  { kind: "table", label: "Таблица", icon: "table" },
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

  constructor(
    containerEl: HTMLElement,
    private readonly app: App,
    private readonly repository: ProjectsRepository,
    private readonly config: StreamsBlockConfig,
    private readonly sourcePath: string,
  ) {
    super(containerEl);
  }

  onload(): void {
    this.render();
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

    const filtered = applyStreamsFilter(
      filterBySearch(
        filterByProject(this.scoped, this.state.projectFilter),
        this.state.search,
      ),
      this.state.filter,
    );

    if (filtered.length === 0) {
      content.createDiv({
        cls: "axonite-projects-streams-hint",
        text: "Нет стримов, удовлетворяющих условиям.",
      });
      return;
    }

    switch (this.state.view) {
      case "table":
        renderStreamsTable(content, filtered, this.state, {
          onSortToggle: (field) => this.toggleSort(field),
          onOpenStream: (path) => this.openStream(path),
        });
        break;
    }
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
      const folder = this.repository.projectFolderForPath(this.sourcePath);
      const host = folder ? tree.projects.find((project) => project.folder === folder) : undefined;
      if (!host) return null;
      inScope = [host];
    }

    return inScope.flatMap((project) => project.streams.map(streamToRow));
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
        this.render();
      });
    }

    this.renderProjectFilter(toolbar, scoped);
    this.renderFilterButton(toolbar);
    this.renderSearch(toolbar);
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
      this.renderContent();
    });
  }

  /** Filter button: toggles the popup; shows an activity badge when a filter is set. */
  private renderFilterButton(toolbar: HTMLElement): void {
    const button = toolbar.createEl("button", { cls: "axonite-projects-streams-filter-btn" });
    button.type = "button";
    button.setAttribute("aria-label", "Фильтр");
    setIcon(button.createSpan(), "filter");
    if (isStreamsFilterActive(this.state.filter)) {
      button.addClass("is-active");
      button.createSpan({ cls: "axonite-projects-streams-filter-badge" });
    }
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
    this.renderContent();
  }

  private openStream(path: string): void {
    void this.app.workspace.openLinkText(path, this.sourcePath, false);
  }

  private renderHint(text: string): void {
    this.containerEl.createDiv({ cls: "axonite-projects-streams-hint", text });
  }
}
