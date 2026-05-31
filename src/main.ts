import { Notice, Plugin, TFile } from "obsidian";
import { AxoniteProjectsSettings, DEFAULT_SETTINGS, StreamStatus } from "@/settings";
import { AxoniteProjectsSettingTab } from "@/AxoniteProjectsSettingTab";
import { EntityCreateError, ProjectsRepository, RootFolderMissingError } from "@/repository";
import { projectFolderOf, toRootRelative } from "@/layout";
import { parseStreamFrontmatter, Project } from "@/model";
import { CreateProjectModal } from "@/CreateProjectModal";
import { CreateStreamModal } from "@/CreateStreamModal";
import { ChangeStreamStatusModal } from "@/ChangeStreamStatusModal";
import { AddLogEntryModal } from "@/AddLogEntryModal";
import { StreamStatusWatcher } from "@/StreamStatusWatcher";
import { logEntryButtonExtension } from "@/LogEntryButton";
import { streamStatusPanelExtension } from "@/StreamStatusPanel";

export default class AxoniteProjectsPlugin extends Plugin {
  settings: AxoniteProjectsSettings = { ...DEFAULT_SETTINGS };
  repository!: ProjectsRepository;
  private statusWatcher!: StreamStatusWatcher;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.repository = new ProjectsRepository(this.app, this.settings);
    this.statusWatcher = new StreamStatusWatcher(this.app, this.settings, this.repository);

    this.addSettingTab(new AxoniteProjectsSettingTab(this.app, this));

    this.addCommand({
      id: "scan-projects",
      name: "Просканировать проекты и стримы",
      callback: () => this.reportTree(),
    });

    this.addCommand({
      id: "create-project",
      name: "Создать проект",
      callback: () => this.openCreateProjectModal(),
    });

    this.addCommand({
      id: "create-stream",
      name: "Создать стрим",
      callback: () => this.openCreateStreamModal(),
    });

    this.addCommand({
      id: "change-stream-status",
      name: "Изменить статус стрима",
      callback: () => this.openChangeStatusModal(),
    });

    this.addCommand({
      id: "add-log-entry",
      name: "Добавить запись в журнал стрима",
      callback: () => this.openAddLogEntryModal(),
    });

    // Reconcile `updated` and the change log whenever a stream's status changes.
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => void this.statusWatcher.handleChange(file)),
    );
    this.app.workspace.onLayoutReady(() => this.statusWatcher.seed());

    // In-note widget: a "+" button at the `## Логи` heading of stream notes that
    // drops a fresh, empty change-log entry for inline typing (see docs/tasks.md).
    this.registerEditorExtension(logEntryButtonExtension(this.repository));

    // In-note widget: a status panel above a stream note's body — a button with
    // the current status that opens a dropdown of allowed transitions (Task 6).
    this.registerEditorExtension(
      streamStatusPanelExtension(this.repository, (file, status) =>
        void this.changeStreamStatus(file, status),
      ),
    );
  }

  async onunload(): Promise<void> {
    // Cleanup hooks will be added alongside the features that need them.
  }

  async loadSettings(): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS, ...(await this.loadData()) };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private openCreateProjectModal(): void {
    new CreateProjectModal(this.app, (name) => this.createProject(name)).open();
  }

  /** Creates a project and opens its note. Returns `false` on a reported error. */
  private async createProject(name: string): Promise<boolean> {
    try {
      const file = await this.repository.createProject(name);
      await this.openNote(file);
      new Notice(`Проект создан: ${file.path}`);
      return true;
    } catch (error) {
      this.reportCreateError(error, "проект");
      return false;
    }
  }

  private openCreateStreamModal(): void {
    let projects: Project[];
    try {
      projects = this.repository.buildTree().projects;
    } catch (error) {
      if (error instanceof RootFolderMissingError) {
        new Notice(`Axonite Projects: ${error.message} Укажите её в настройках.`);
        return;
      }
      console.error("Axonite Projects: не удалось прочитать проекты", error);
      new Notice("Axonite Projects: не удалось прочитать проекты. Подробности в консоли.");
      return;
    }

    if (projects.length === 0) {
      new Notice("Axonite Projects: сначала создайте проект.");
      return;
    }

    new CreateStreamModal(this.app, projects, this.activeProjectFolder(), (project, title) =>
      this.createStream(project, title),
    ).open();
  }

  /** Creates a stream and opens its note. Returns `false` on a reported error. */
  private async createStream(project: Project, title: string): Promise<boolean> {
    try {
      const file = await this.repository.createStream(project, title);
      await this.openNote(file);
      new Notice(`Стрим создан: ${file.path}`);
      return true;
    } catch (error) {
      this.reportCreateError(error, "стрим");
      return false;
    }
  }

  private openChangeStatusModal(): void {
    const stream = this.activeStream();
    if (!stream) {
      new Notice("Axonite Projects: откройте заметку стрима, чтобы изменить статус.");
      return;
    }
    new ChangeStreamStatusModal(this.app, stream.status, (status) =>
      this.changeStreamStatus(stream.file, status),
    ).open();
  }

  /** Writes the new status; the watcher reconciles `updated` and the log. */
  private async changeStreamStatus(file: TFile, status: StreamStatus): Promise<boolean> {
    try {
      await this.repository.setStreamStatus(file, status);
      return true;
    } catch (error) {
      console.error("Axonite Projects: не удалось изменить статус", error);
      new Notice("Axonite Projects: не удалось изменить статус. Подробности в консоли.");
      return false;
    }
  }

  private openAddLogEntryModal(): void {
    const stream = this.activeStream();
    if (!stream) {
      new Notice("Axonite Projects: откройте заметку стрима, чтобы добавить запись.");
      return;
    }
    new AddLogEntryModal(this.app, (text) => this.addLogEntry(stream.file, text)).open();
  }

  private async addLogEntry(file: TFile, text: string): Promise<boolean> {
    try {
      await this.repository.addLogEntry(file, text);
      new Notice("Запись добавлена в журнал стрима.");
      return true;
    } catch (error) {
      console.error("Axonite Projects: не удалось добавить запись", error);
      new Notice("Axonite Projects: не удалось добавить запись. Подробности в консоли.");
      return false;
    }
  }

  /** The active note as a stream (file + current status), or `null` if it is not one. */
  private activeStream(): { file: TFile; status: StreamStatus } | null {
    const active = this.app.workspace.getActiveFile();
    if (!active || !this.repository.isStreamNote(active)) return null;
    const parsed = parseStreamFrontmatter(this.app.metadataCache.getFileCache(active)?.frontmatter);
    return parsed ? { file: active, status: parsed.status } : null;
  }

  /** The project folder the active note belongs to, or `null` if outside one. */
  private activeProjectFolder(): string | null {
    const active = this.app.workspace.getActiveFile();
    if (!active) return null;
    const relative = toRootRelative(this.settings.rootFolder.trim(), active.path);
    return relative === null ? null : projectFolderOf(relative);
  }

  private async openNote(file: TFile): Promise<void> {
    await this.app.workspace.getLeaf(false).openFile(file);
  }

  private reportCreateError(error: unknown, entity: string): void {
    if (error instanceof EntityCreateError || error instanceof RootFolderMissingError) {
      new Notice(`Axonite Projects: ${error.message}`);
      return;
    }
    console.error(`Axonite Projects: не удалось создать ${entity}`, error);
    new Notice(`Axonite Projects: не удалось создать ${entity}. Подробности в консоли.`);
  }

  /** Builds the tree and reports a summary — manual verification for Task 2. */
  private reportTree(): void {
    try {
      const tree = this.repository.buildTree();
      const streamCount = tree.projects.reduce((sum, p) => sum + p.streams.length, 0);
      new Notice(
        `Axonite Projects: проектов — ${tree.projects.length}, стримов — ${streamCount}` +
          (tree.orphanStreams.length > 0
            ? `, стримов без проекта — ${tree.orphanStreams.length}`
            : ""),
      );
    } catch (error) {
      if (error instanceof RootFolderMissingError) {
        new Notice(`Axonite Projects: ${error.message} Укажите её в настройках.`);
        return;
      }
      console.error("Axonite Projects: не удалось просканировать волт", error);
      new Notice("Axonite Projects: не удалось просканировать волт. Подробности в консоли.");
    }
  }
}
