import { Notice, Plugin } from "obsidian";
import { AxoniteProjectsSettings, DEFAULT_SETTINGS } from "@/settings";
import { AxoniteProjectsSettingTab } from "@/AxoniteProjectsSettingTab";
import { ProjectsRepository, RootFolderMissingError } from "@/repository";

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

    // The side-panel view and entity-creation commands are added per docs/tasks.md.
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
