import { App, ButtonComponent, Modal, Setting, TextComponent } from "obsidian";

/** Prompts for a project name and creates it via `onSubmit`. */
export class CreateProjectModal extends Modal {
  private readonly onSubmit: (name: string) => Promise<boolean>;
  private nameInput!: TextComponent;
  private createButton!: ButtonComponent;
  private submitting = false;

  constructor(app: App, onSubmit: (name: string) => Promise<boolean>) {
    super(app);
    this.onSubmit = onSubmit;
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Новый проект");

    new Setting(contentEl).setName("Название").addText((text) => {
      this.nameInput = text;
      text.setPlaceholder("Например: Веб-платформа");
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          void this.submit();
        }
      });
      text.onChange(() => this.syncButton());
    });

    new Setting(contentEl).addButton((button) => {
      this.createButton = button;
      button
        .setButtonText("Создать")
        .setCta()
        .onClick(() => void this.submit());
    });

    this.syncButton();
    this.nameInput.inputEl.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private isEmpty(): boolean {
    return this.nameInput.getValue().trim().length === 0;
  }

  private syncButton(): void {
    this.createButton.setDisabled(this.submitting || this.isEmpty());
  }

  private async submit(): Promise<void> {
    if (this.submitting || this.isEmpty()) return;

    this.submitting = true;
    this.syncButton();
    try {
      if (await this.onSubmit(this.nameInput.getValue().trim())) {
        this.close();
      }
    } finally {
      this.submitting = false;
      this.syncButton();
    }
  }
}
