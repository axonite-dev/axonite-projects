import { App, ButtonComponent, Modal, Setting, TextComponent } from "obsidian";

/**
 * Prompts for a stream title and creates it via `onSubmit`. Unlike
 * {@link CreateStreamModal} the parent project is fixed (the project note the
 * "Добавить стрим" button sits on), so there is no project picker — just a name.
 */
export class PromptStreamTitleModal extends Modal {
  private readonly projectName: string;
  private readonly onSubmit: (title: string) => Promise<boolean>;
  private titleInput!: TextComponent;
  private createButton!: ButtonComponent;
  private submitting = false;

  constructor(app: App, projectName: string, onSubmit: (title: string) => Promise<boolean>) {
    super(app);
    this.projectName = projectName;
    this.onSubmit = onSubmit;
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle(`Новый стрим: ${this.projectName}`);
    contentEl.addClass("axonite-projects-stream-prompt");

    new Setting(contentEl)
      .setClass("axonite-projects-stream-prompt-name")
      .setName("Название")
      .addText((text) => {
        this.titleInput = text;
        text.setPlaceholder("Например: Переезд поиска на новый бэкенд");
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

  private async submit(): Promise<void> {
    if (this.submitting || this.isEmpty()) return;

    this.submitting = true;
    this.syncButton();
    try {
      if (await this.onSubmit(this.titleInput.getValue().trim())) {
        this.close();
      }
    } finally {
      this.submitting = false;
      this.syncButton();
    }
  }
}
