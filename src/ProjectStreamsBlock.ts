import { App, MarkdownRenderChild, setIcon } from "obsidian";
import { ProjectsRepository, RootFolderMissingError } from "@/repository";
import { renderStreamsTable } from "@/StreamsTableView";
import {
  defaultSortDirection,
  DEFAULT_STREAMS_VIEW_STATE,
  distinctProjects,
  filterByProject,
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
  private readonly state: StreamsViewState = { ...DEFAULT_STREAMS_VIEW_STATE };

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

  /** Recomputes the rows from the vault and redraws, preserving the view state. */
  refresh(): void {
    this.render();
  }

  private render(): void {
    const el = this.containerEl;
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

    this.renderToolbar(el, scoped);

    const filtered = filterByProject(scoped, this.state.projectFilter);
    const content = el.createDiv({ cls: "axonite-projects-streams-content" });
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

  /** Renders the common toolbar: the view switcher and (multi-project) filter. */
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
      this.render();
    });
  }

  /** Flips the direction when re-clicking the sorted column, else switches to it. */
  private toggleSort(field: StreamSortField): void {
    if (this.state.sortBy === field) {
      this.state.sortDir = this.state.sortDir === "asc" ? "desc" : "asc";
    } else {
      this.state.sortBy = field;
      this.state.sortDir = defaultSortDirection(field);
    }
    this.render();
  }

  private openStream(path: string): void {
    void this.app.workspace.openLinkText(path, this.sourcePath, false);
  }

  private renderHint(text: string): void {
    this.containerEl.createDiv({ cls: "axonite-projects-streams-hint", text });
  }
}
