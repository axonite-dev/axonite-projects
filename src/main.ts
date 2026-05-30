import { Notice, Plugin, TFile } from "obsidian";
import { AxoniteProjectsSettings, DEFAULT_SETTINGS } from "@/settings";
import { AxoniteProjectsSettingTab } from "@/AxoniteProjectsSettingTab";
import { EntityCreateError, ProjectsRepository, RootFolderMissingError } from "@/repository";
import { projectFolderOf, toRootRelative } from "@/layout";
import { Project } from "@/model";
import { CreateProjectModal } from "@/CreateProjectModal";
import { CreateStreamModal } from "@/CreateStreamModal";

export default class AxoniteProjectsPlugin extends Plugin {
  settings: AxoniteProjectsSettings = { ...DEFAULT_SETTINGS };
  repository!: ProjectsRepository;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.repository = new ProjectsRepository(this.app, this.settings);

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

    // The side-panel view is added per docs/tasks.md.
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
