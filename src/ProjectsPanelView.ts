import { ItemView, WorkspaceLeaf } from "obsidian";
import { ProjectsRepository } from "@/repository";
import { streamToRow } from "@/streamsView";
import { StreamsRefreshTarget, StreamsScope, StreamsWidget } from "@/StreamsWidget";
import { PANEL_STREAM_VIEW_ID, StreamsViewStore } from "@/streamViewStore";

/** View type of the projects panel — also the `data-type` its leaf carries in the DOM. */
export const PROJECTS_PANEL_VIEW_TYPE = "axonite-projects-panel";

/** Ribbon / tab icon of the projects panel. */
export const PROJECTS_PANEL_ICON = "folder-kanban";

/** Ribbon tooltip and tab title of the projects panel. */
export const PROJECTS_PANEL_TITLE = "Проекты";

/**
 * The left-sidebar projects panel: the same streams widget the project note shows,
 * with a project picker in the toolbar's right corner instead of the note's implicit
 * scope. Its selected project and view state persist under
 * {@link PANEL_STREAM_VIEW_ID}, so re-opening Obsidian comes back to the last project
 * (the first one, alphabetically, on a first open).
 *
 * The whole vault's rows are collected in one pass, so switching projects is a
 * content redraw — no rescan, no toolbar rebuild.
 */
export class ProjectsPanelView extends ItemView implements StreamsRefreshTarget {
  private widget: StreamsWidget | null = null;
  /** Project name → project-note path, refreshed on every scope collection. */
  private notePaths = new Map<string, string>();

  constructor(
    leaf: WorkspaceLeaf,
    private readonly repository: ProjectsRepository,
    private readonly store: StreamsViewStore,
    /** Joins the plugin's refresh registry; returns the un-registration. */
    private readonly registerHost: (host: StreamsRefreshTarget) => () => void,
  ) {
    super(leaf);
    // A static panel, not a navigable file view: no back/forward history entries.
    this.navigation = false;
  }

  getViewType(): string {
    return PROJECTS_PANEL_VIEW_TYPE;
  }

  getDisplayText(): string {
    return PROJECTS_PANEL_TITLE;
  }

  getIcon(): string {
    return PROJECTS_PANEL_ICON;
  }

  protected async onOpen(): Promise<void> {
    this.widget = new StreamsWidget(this.app, this.repository, {
      containerEl: this.contentEl.createDiv(),
      component: this,
      collectScope: () => this.collectScope(),
      sourcePath: (project) => (project ? (this.notePaths.get(project) ?? "") : ""),
      stateKey: PANEL_STREAM_VIEW_ID,
      store: this.store,
      projectSelector: "picker",
      compact: true,
      rootClasses: ["is-sidebar"],
      // Outside a Markdown view Obsidian's Markdown styles are not in the cascade,
      // so rendered log bodies have to bring the class themselves.
      markdownHostClass: "markdown-rendered",
      hints: {
        noProjects: "Проектов пока нет. Создайте проект командой «Создать проект».",
      },
    });
    // Dropped automatically when the view unloads (Component.register).
    this.register(this.registerHost(this));
    this.widget.mount();
  }

  protected async onClose(): Promise<void> {
    this.widget?.destroy();
    this.widget = null;
  }

  /** Recomputes the rows from the vault and redraws, preserving the view state. */
  refresh(): void {
    this.widget?.refresh();
  }

  /**
   * One {@link ProjectsRepository.buildTree} pass per render: the picker's options
   * (every project, already sorted by name — including projects with no streams) and
   * every project's rows, so switching projects needs no rescan.
   *
   * @throws {RootFolderMissingError} when the root folder is unset/missing — the
   * widget catches it and renders the hint.
   */
  private collectScope(): StreamsScope {
    const { projects } = this.repository.buildTree();
    this.notePaths = new Map(projects.map((project) => [project.name, project.path]));
    return {
      projects: projects.map((project) => project.name),
      rows: projects.flatMap((project) =>
        project.streams.map((stream) => streamToRow(stream, project.kinds)),
      ),
    };
  }
}
