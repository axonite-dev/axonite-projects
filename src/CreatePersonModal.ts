import { App, ButtonComponent, DropdownComponent, Modal, Setting, TextComponent } from "obsidian";
import { Project } from "@/model";
import { PersonName } from "@/persons";

/**
 * Prompts for a person's first and last name and the project they belong to, then
 * creates the person via `onSubmit`. When `preselectedFolder` matches a project, it
 * is selected by default — the project the active note belongs to.
 */
export class CreatePersonModal extends Modal {
  private firstNameInput!: TextComponent;
  private lastNameInput!: TextComponent;
  private projectDropdown!: DropdownComponent;
  private createButton!: ButtonComponent;
  private submitting = false;

  constructor(
    app: App,
    private readonly projects: Project[],
    private readonly preselectedFolder: string | null,
    private readonly onSubmit: (project: Project, name: PersonName) => Promise<boolean>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Новый сотрудник");

    const submitOnEnter = (text: TextComponent): void => {
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          void this.submit();
        }
      });
      text.onChange(() => this.syncButton());
    };

    new Setting(contentEl).setName("Имя").addText((text) => {
      this.firstNameInput = text;
      text.setPlaceholder("Иван");
      submitOnEnter(text);
    });

    new Setting(contentEl).setName("Фамилия").addText((text) => {
      this.lastNameInput = text;
      text.setPlaceholder("Петров");
      submitOnEnter(text);
    });

    new Setting(contentEl).setName("Проект").addDropdown((dropdown) => {
      this.projectDropdown = dropdown;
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
    this.firstNameInput.inputEl.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private name(): PersonName {
    return {
      firstName: this.firstNameInput.getValue().trim(),
      lastName: this.lastNameInput.getValue().trim(),
    };
  }

  private isValid(): boolean {
    const { firstName, lastName } = this.name();
    return firstName.length > 0 && lastName.length > 0;
  }

  private syncButton(): void {
    this.createButton.setDisabled(this.submitting || !this.isValid());
  }

  private async submit(): Promise<void> {
    const project = this.projects[Number(this.projectDropdown.getValue())];
    if (this.submitting || !this.isValid() || !project) return;
    this.submitting = true;
    this.syncButton();
    try {
      if (await this.onSubmit(project, this.name())) this.close();
    } finally {
      this.submitting = false;
      this.syncButton();
    }
  }
}
