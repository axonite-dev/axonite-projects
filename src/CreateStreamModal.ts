import { App, ButtonComponent, DropdownComponent, Modal, Setting, TextComponent } from "obsidian";
import { Project } from "@/model";

/** The texts that tell the modal's entity apart (a stream by default, or a team). */
export interface CreateInProjectLabels {
  title: string;
  placeholder: string;
}

const STREAM_LABELS: CreateInProjectLabels = {
  title: "Новый стрим",
  placeholder: "Например: Переезд поиска на новый бэкенд",
};

/**
 * Prompts for a stream title and parent project, then creates it via
 * `onSubmit`. When `preselectedFolder` matches a project, it is selected by
 * default — e.g. the project the active note belongs to. With other `labels` the
 * same prompt creates another entity of a project (a team).
 */
export class CreateStreamModal extends Modal {
  private readonly projects: Project[];
  private readonly preselectedFolder: string | null;
  private readonly onSubmit: (project: Project, title: string) => Promise<boolean>;

  private titleInput!: TextComponent;
  private projectDropdown!: DropdownComponent;
  private createButton!: ButtonComponent;
  private submitting = false;

  constructor(
    app: App,
    projects: Project[],
    preselectedFolder: string | null,
    onSubmit: (project: Project, title: string) => Promise<boolean>,
    private readonly labels: CreateInProjectLabels = STREAM_LABELS,
  ) {
    super(app);
    this.projects = projects;
    this.preselectedFolder = preselectedFolder;
    this.onSubmit = onSubmit;
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle(this.labels.title);

    new Setting(contentEl).setName("Название").addText((text) => {
      this.titleInput = text;
      text.setPlaceholder(this.labels.placeholder);
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          void this.submit();
        }
      });
      text.onChange(() => this.syncButton());
    });

    new Setting(contentEl).setName("Проект").addDropdown((dropdown) => {
      this.projectDropdown = dropdown;
      // Index into `this.projects` keeps the option value stable regardless of
      // project names (which need not be unique-safe as dropdown keys).
      this.projects.forEach((project, index) => dropdown.addOption(String(index), project.name));

      const preselected = this.projects.findIndex((p) => p.folder === this.preselectedFolder);
      dropdown.setValue(String(preselected >= 0 ? preselected : 0));
    });

    new Setting(contentEl).addButton((button) => {
      this.createButton = button;
      button
        .setButtonText("Создать")
        .setCta()
        .onClick(() => void this.submit());
    });

    this.syncButton();
    this.titleInput.inputEl.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private isEmpty(): boolean {
    return this.titleInput.getValue().trim().length === 0;
  }

  private syncButton(): void {
    this.createButton.setDisabled(this.submitting || this.isEmpty());
  }

  private selectedProject(): Project | undefined {
    return this.projects[Number(this.projectDropdown.getValue())];
  }

  private async submit(): Promise<void> {
    const project = this.selectedProject();
    if (this.submitting || this.isEmpty() || !project) return;

    this.submitting = true;
    this.syncButton();
    try {
      if (await this.onSubmit(project, this.titleInput.getValue().trim())) {
        this.close();
      }
    } finally {
      this.submitting = false;
      this.syncButton();
    }
  }
}
