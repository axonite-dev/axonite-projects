import { App, ButtonComponent, Modal, Setting, TextAreaComponent } from "obsidian";

/**
 * Prompts for the text of a change-log entry and adds it via `onSubmit`. The
 * date is supplied by the caller (today), so the modal only collects the body.
 */
export class AddLogEntryModal extends Modal {
  private readonly onSubmit: (text: string) => Promise<boolean>;

  private textInput!: TextAreaComponent;
  private addButton!: ButtonComponent;
  private submitting = false;

  constructor(app: App, onSubmit: (text: string) => Promise<boolean>) {
    super(app);
    this.onSubmit = onSubmit;
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Запись в журнал");

    new Setting(contentEl)
      .setName("Текст записи")
      .setDesc("Будет добавлена в раздел «Логи» с сегодняшней датой.")
      .addTextArea((text) => {
        this.textInput = text;
        text.setPlaceholder("Например: Задача передана в тестирование.");
        text.inputEl.rows = 4;
        text.inputEl.addEventListener("keydown", (event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void this.submit();
          }
        });
        text.onChange(() => this.syncButton());
      });

    new Setting(contentEl).addButton((button) => {
      this.addButton = button;
      button
        .setButtonText("Добавить")
        .setCta()
        .onClick(() => void this.submit());
    });

    this.syncButton();
    this.textInput.inputEl.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private isEmpty(): boolean {
    return this.textInput.getValue().trim().length === 0;
  }

  private syncButton(): void {
    this.addButton.setDisabled(this.submitting || this.isEmpty());
  }

  private async submit(): Promise<void> {
    if (this.submitting || this.isEmpty()) return;

    this.submitting = true;
    this.syncButton();
    try {
      if (await this.onSubmit(this.textInput.getValue().trim())) {
        this.close();
      }
    } finally {
      this.submitting = false;
      this.syncButton();
    }
  }
}
