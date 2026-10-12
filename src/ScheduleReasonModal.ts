import { App, ButtonComponent, Modal, Setting, TextComponent } from "obsidian";

/**
 * Asks why a stream's dates were changed on the Gantt page, right after the drop.
 * The answer goes into the 📅 change-log entry; it is optional — «Пропустить»,
 * Escape or closing the modal any other way records the change without a reason.
 * Use {@link askScheduleReason}, which resolves once the modal is closed.
 */
class ScheduleReasonModal extends Modal {
  private input!: TextComponent;
  private reason: string | null = null;

  constructor(
    app: App,
    private readonly subject: string,
    private readonly onDone: (reason: string | null) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Причина изменения сроков");
    contentEl.addClass("axonite-projects-stream-prompt");
    contentEl.createEl("p", { cls: "setting-item-description", text: this.subject });

    new Setting(contentEl).setClass("axonite-projects-stream-prompt-name").addText((text) => {
      this.input = text;
      text.setPlaceholder("Например: ждём ответа от смежной команды");
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          this.save();
        }
      });
    });

    new Setting(contentEl)
      .addButton((button: ButtonComponent) =>
        button.setButtonText("Пропустить").onClick(() => this.close()),
      )
      .addButton((button: ButtonComponent) =>
        button
          .setButtonText("Сохранить")
          .setCta()
          .onClick(() => this.save()),
      );

    this.input.inputEl.focus();
  }

  onClose(): void {
    this.contentEl.empty();
    this.onDone(this.reason);
  }

  private save(): void {
    const value = this.input.getValue().trim();
    this.reason = value.length > 0 ? value : null;
    this.close();
  }
}

/**
 * Opens the reason prompt for the date change described by `subject` (which streams
 * moved) and resolves with the typed reason, or `null` when it was skipped.
 */
export function askScheduleReason(app: App, subject: string): Promise<string | null> {
  return new Promise((resolve) => new ScheduleReasonModal(app, subject, resolve).open());
}
