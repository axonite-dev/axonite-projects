import {
  ItemView,
  Menu,
  setIcon,
  setTooltip,
  ViewStateResult,
  Workspace,
  WorkspaceLeaf,
} from "obsidian";
import { openProjectReportTab, PROJECT_REPORT_ICON } from "@/ProjectReportView";
import { buildGanttTree } from "@/gantt";
import { openProjectGanttTab, projectGanttIcon } from "@/ProjectGanttView";
import { PROJECT_BASE_ICON, projectIconId, renderProjectIcon } from "@/projectIcon";
import { ProjectsRepository } from "@/repository";
import { streamToRow } from "@/streamsView";
import { StreamsRefreshTarget, StreamsScope, StreamsWidget } from "@/StreamsWidget";
import { projectStreamViewId, StreamsViewStore } from "@/streamViewStore";

/** View type of a project's streams tab — also the `data-type` its leaf carries. */
export const PROJECT_STREAMS_VIEW_TYPE = "axonite-project-streams";

/** Icon of the ribbon button that opens the projects menu. */
export const PROJECT_STREAMS_ICON = PROJECT_BASE_ICON;

/** Persisted leaf state of a project's streams tab. */
interface ProjectStreamsViewState {
  project: string;
}

/** Reads a leaf state blob back into {@link ProjectStreamsViewState}. */
function readState(raw: unknown): string {
  if (
    raw &&
    typeof raw === "object" &&
    typeof (raw as ProjectStreamsViewState).project === "string"
  ) {
    return (raw as ProjectStreamsViewState).project;
  }
  return "";
}

/**
 * A project's streams as a left-sidebar tab: the same widget the project note embeds,
 * scoped to the one project named in the leaf state. There is one tab per project —
 * the ribbon's projects menu reveals an open one instead of spawning a second (see
 * {@link openProjectStreamsTab}) — and each tab keeps its own view state under
 * {@link projectStreamViewId}, so sort, filter and search survive a restart.
 */
export class ProjectStreamsView extends ItemView implements StreamsRefreshTarget {
  private widget: StreamsWidget | null = null;
  /** Project this tab shows; `""` until the first {@link setState}. */
  private projectName = "";
  /** Project note's path, refreshed on every scope collection (link resolution root). */
  private notePath = "";
  /** Set once {@link onOpen} ran — before that, `setState` must not build the widget. */
  private opened = false;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly repository: ProjectsRepository,
    private readonly store: StreamsViewStore,
    /** Joins the plugin's refresh registry; returns the un-registration. */
    private readonly registerHost: (host: StreamsRefreshTarget) => () => void,
    /** Opens the "new stream" prompt for the named project (the plugin owns the modal). */
    private readonly createStream: (project: string) => void,
  ) {
    super(leaf);
    // A static view, not a navigable file view: no back/forward history entries.
    this.navigation = false;
  }

  /** Project this tab shows — the identity {@link openProjectStreamsTab} matches on. */
  get project(): string {
    return this.projectName;
  }

  getViewType(): string {
    return PROJECT_STREAMS_VIEW_TYPE;
  }

  getDisplayText(): string {
    return this.projectName.length > 0 ? this.projectName : "Стримы";
  }

  /**
   * Вкладка носит иконку своего проекта — папку с инициалами в углу, ту же, что
   * стоит в заголовке панели (см. {@link projectIconId}).
   */
  getIcon(): string {
    return projectIconId(this.projectName);
  }

  getState(): Record<string, unknown> {
    return { project: this.projectName };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const project = readState(state);
    if (project !== this.projectName) {
      this.projectName = project;
      this.rebuild();
      // Заголовок вкладки уже отрисован с прежней иконкой и названием — просим
      // Obsidian перечитать их (метода нет в публичных типах, но он есть).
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
    this.widget?.destroy();
    this.widget = null;
  }

  /** Recomputes the rows from the vault and redraws, preserving the view state. */
  refresh(): void {
    this.widget?.refresh();
  }

  /**
   * (Re)builds the widget for the current project. Called from both `onOpen` and
   * `setState` — Obsidian may run them in either order — and does nothing until the
   * container exists, so the later of the two does the work.
   */
  private rebuild(): void {
    if (!this.opened) return;
    this.widget?.destroy();
    this.widget = null;
    this.contentEl.empty();
    // Название проекта над виджетом: у вкладки в боковой панели заголовок ленты
    // вкладок не видно, поэтому область подписывает себя сама.
    const title = this.contentEl.createDiv({ cls: "axonite-projects-panel-title" });
    renderProjectIcon(
      title.createSpan({ cls: "axonite-projects-panel-title-icon" }),
      this.projectName,
    );
    // Название — ссылка на заметку проекта: сама заметка в списке стримов не
    // появляется, а открывать её из панели надо чаще всего.
    const name = title.createEl("a", {
      cls: "axonite-projects-panel-title-name internal-link",
      text: this.getDisplayText(),
      href: "#",
    });
    name.addEventListener("click", (event) => {
      event.preventDefault();
      // Путь заполняется при сборе скоупа (ниже) — к моменту клика он уже есть,
      // а если проекта в хранилище нет, ссылка молча ничего не делает.
      if (this.notePath.length === 0) return;
      const newLeaf = event.metaKey || event.ctrlKey;
      void this.app.workspace.openLinkText(this.notePath, "", newLeaf);
    });
    // Распорка между названием и кнопками: без неё ссылка растягивалась бы на всю
    // свободную ширину заголовка и ловила клики далеко правее самого текста.
    title.createSpan({ cls: "axonite-projects-panel-title-spacer" });
    // Кнопка страницы проекта «Гантт» продублирована из меню «⋯» слева от поиска:
    // это самая частая точка входа, и лезть за ней в меню каждый раз неудобно.
    // «Отчёты» живут только в меню. Своя группа, а не `controls`: тот элемент
    // виджет очищает на каждой перерисовке.
    const pages = title.createDiv({ cls: "axonite-projects-panel-title-controls" });
    this.renderPageButton(pages, projectGanttIcon(), "Гантт", () =>
      openProjectGanttTab(this.app.workspace, this.projectName),
    );
    // Кнопки виджета (поиск и фильтр) живут в заголовке, слева от «⋯» — виджет
    // рисует их сюда сам (см. `controlsEl` ниже).
    const controls = title.createDiv({ cls: "axonite-projects-panel-title-controls" });
    // «⋯» справа от названия — меню второстепенных действий панели, как на странице
    // стрима (см. `StreamStatusPanel.openMoreMenu`).
    const more = title.createEl("button", {
      cls: "clickable-icon axonite-projects-panel-title-more",
    });
    more.type = "button";
    setIcon(more, "more-horizontal");
    setTooltip(more, "Дополнительные действия");
    more.setAttribute("aria-label", "Дополнительные действия");
    more.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openMoreMenu(more);
    });
    this.widget = new StreamsWidget(this.app, {
      containerEl: this.contentEl.createDiv(),
      component: this,
      collectScope: () => this.collectScope(),
      sourcePath: () => this.notePath,
      stateKey: projectStreamViewId(this.projectName),
      store: this.store,
      compact: true,
      controlsEl: controls,
      onCreateStream: () => this.createStream(this.projectName),
      rootClasses: ["is-sidebar"],
      hints: {
        unscoped: `Проект «${this.projectName}» не найден.`,
      },
    });
    this.widget.mount();
  }

  /**
   * A header page button («Гантт»): a flat `clickable-icon`
   * opening (or revealing) that page of the current project — the same action as the
   * "⋯" menu item of the same name.
   */
  private renderPageButton(
    parent: HTMLElement,
    icon: string,
    label: string,
    open: () => Promise<void>,
  ): void {
    const button = parent.createEl("button", {
      cls: "clickable-icon axonite-projects-panel-title-page-btn",
    });
    button.type = "button";
    setIcon(button, icon);
    setTooltip(button, label);
    button.setAttribute("aria-label", label);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      void open();
    });
  }

  /**
   * Opens the panel's secondary-actions menu under the "⋯" button: «Добавить стрим»
   * (the same prompt as the project note's button), «Отчёты», which opens (or
   * reveals) this project's report page — the logs list with its own period filter
   * and a copy button (see {@link openProjectReportTab}) — and «Гантт», the timeline
   * of the project's streams (see {@link openProjectGanttTab}).
   */
  private openMoreMenu(anchor: HTMLElement): void {
    const menu = new Menu();
    // Force the DOM menu: the native macOS menu can't render custom Lucide icons, so
    // the item's icon would silently not show (same as the stream panel's menus).
    menu.setUseNativeMenu(false);
    menu.addItem((item) =>
      item
        .setTitle("Добавить стрим")
        .setIcon("plus")
        .onClick(() => this.createStream(this.projectName)),
    );
    menu.addItem((item) =>
      item
        .setTitle("Отчёты")
        .setIcon(PROJECT_REPORT_ICON)
        .onClick(() => void openProjectReportTab(this.app.workspace, this.projectName)),
    );
    menu.addItem((item) =>
      item
        .setTitle("Гантт")
        .setIcon(projectGanttIcon())
        .onClick(() => void openProjectGanttTab(this.app.workspace, this.projectName)),
    );
    const rect = anchor.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom });
  }

  /**
   * The tab's scope: the rows of its one project, or `rows: null` when that project
   * is gone from the vault (renamed or deleted while the tab stayed open).
   *
   * @throws {RootFolderMissingError} when the root folder is unset/missing — the
   * widget catches it and renders the hint.
   */
  private collectScope(): StreamsScope {
    const { projects } = this.repository.buildTree();
    const project = projects.find((candidate) => candidate.name === this.projectName);
    if (!project) {
      this.notePath = "";
      return { rows: null };
    }
    this.notePath = project.path;
    // Nested streams live on the Gantt (and in the report); the table lists roots only,
    // by the same one-level rule the chart applies — a stream somebody points at stays a
    // root, so the two never disagree about who is a child.
    const rows = project.streams.map((stream) =>
      streamToRow(stream, project.kinds, project.persons, project.streamTypes),
    );
    const { parentOf } = buildGanttTree(rows);
    return { rows: rows.filter((row) => !parentOf.has(row.path)) };
  }
}

/**
 * The project a streams-tab leaf shows. Reads the live view when it is built, and
 * falls back to the leaf's persisted state — during a workspace restore the view
 * may still be deferred, and then only the state blob knows the project.
 */
export function projectOfLeaf(leaf: WorkspaceLeaf): string {
  const view = leaf.view;
  if (view instanceof ProjectStreamsView && view.project.length > 0) return view.project;
  return readState(leaf.getViewState().state);
}

/** Projects that currently have a streams tab, in the order their leaves sit in. */
export function openProjectStreamsTabs(workspace: Workspace): string[] {
  return workspace
    .getLeavesOfType(PROJECT_STREAMS_VIEW_TYPE)
    .map((leaf) => projectOfLeaf(leaf))
    .filter((project) => project.length > 0);
}

/**
 * Opens `project`'s streams tab in the left sidebar, or reveals the one already
 * open for it — so the projects menu never spawns a second tab for the same
 * project. The tab is a sidebar leaf on purpose: the streams list sits next to the
 * notes the user opens from it, instead of taking over the editor area.
 *
 * `reveal: false` opens the tab in the background without focusing it or unfolding
 * the sidebar — how the session restore re-creates the tabs that were open last
 * time, which must not steal the startup focus.
 */
export async function openProjectStreamsTab(
  workspace: Workspace,
  project: string,
  options: { reveal?: boolean } = {},
): Promise<void> {
  const reveal = options.reveal ?? true;
  const existing = workspace
    .getLeavesOfType(PROJECT_STREAMS_VIEW_TYPE)
    .find((leaf) => projectOfLeaf(leaf) === project);
  if (existing) {
    if (reveal) await workspace.revealLeaf(existing);
    return;
  }
  const leaf = workspace.getLeftLeaf(false);
  if (!leaf) return;
  await leaf.setViewState({
    type: PROJECT_STREAMS_VIEW_TYPE,
    active: reveal,
    state: { project } satisfies ProjectStreamsViewState,
  });
  if (reveal) await workspace.revealLeaf(leaf);
}
