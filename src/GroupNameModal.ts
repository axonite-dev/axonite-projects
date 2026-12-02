import { App, ButtonComponent, Modal, Setting, TextComponent } from "obsidian";

/**
 * Asks for the name of a visual group of tasks (the tasks screen's «Сгруппировать…»):
 * one field, Enter or the button submits a non-empty name.
 */
export class GroupNameModal extends Modal {
  private input!: TextComponent;
  private button!: ButtonComponent;

  constructor(
    app: App,
    private readonly count: number,
    private readonly onSubmit: (name: string) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle(this.count === 1 ? "Группа задачи" : `Группа задач: ${this.count}`);
    new Setting(contentEl).setName("Название").addText((text) => {
      this.input = text;
      text.setPlaceholder("Например: Миграция БД");
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          this.submit();
        }
      });
      text.onChange(() => this.button.setDisabled(this.name().length === 0));
    });
    new Setting(contentEl).addButton((button) => {
      this.button = button;
      button
        .setButtonText("Сгруппировать")
        .setCta()
        .setDisabled(true)
        .onClick(() => this.submit());
    });
    this.input.inputEl.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private name(): string {
    return this.input.getValue().replace(/\s+/g, " ").trim();
  }

  private submit(): void {
    const name = this.name();
    if (name.length === 0) return;
    this.close();
    this.onSubmit(name);
  }
}
