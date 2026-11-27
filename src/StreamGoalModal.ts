import { App, ButtonComponent, Modal, Notice, Setting, TextAreaComponent } from "obsidian";
import type { ProjectsRepository, StreamGoal } from "@/repository";

/**
 * Edits a stream's `## Цель` and `## DoD` sections: two text fields prefilled from the
 * note. «Сохранить» (or Mod+Enter) writes the changed ones — a field emptied removes its
 * section, a filled one adds or replaces it; Escape or «Отмена» writes nothing.
 */
class StreamGoalModal extends Modal {
  private goal!: TextAreaComponent;
  private dod!: TextAreaComponent;

  constructor(
    app: App,
    private readonly repository: ProjectsRepository,
    private readonly path: string,
    private readonly title: string,
    private readonly current: StreamGoal,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Цель и DoD");
    contentEl.addClass("axonite-projects-stream-prompt");
    contentEl.createEl("p", { cls: "setting-item-description", text: this.title });

    this.goal = this.addField(
      "Цель",
      "Зачем этот стрим, какой результат для бизнеса или команды",
      this.current.goal,
    );
    this.dod = this.addField(
      "DoD",
      "Критерий завершения — по нему стрим переводится в «Выполнен»",
      this.current.dod,
    );

    new Setting(contentEl)
      .addButton((button: ButtonComponent) =>
        button.setButtonText("Отмена").onClick(() => this.close()),
      )
      .addButton((button: ButtonComponent) =>
        button
          .setButtonText("Сохранить")
          .setCta()
          .onClick(() => void this.save()),
      );

    this.goal.inputEl.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private addField(name: string, placeholder: string, value: string | null): TextAreaComponent {
    let field!: TextAreaComponent;
    new Setting(this.contentEl)
      .setName(name)
      .setClass("axonite-projects-stream-prompt-name")
      .setClass("axonite-projects-goal-field")
      .addTextArea((text) => {
        field = text;
        text.setPlaceholder(placeholder).setValue(value ?? "");
        text.inputEl.rows = 4;
        text.inputEl.addEventListener("keydown", (event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing) {
            event.preventDefault();
            void this.save();
          }
        });
      });
    return field;
  }

  private async save(): Promise<void> {
    const goal = this.goal.getValue().trim();
    const dod = this.dod.getValue().trim();
    this.close();
    // Only a changed field is written: an untouched empty heading stays a placeholder.
    const changes = {
      ...(goal !== (this.current.goal ?? "") ? { goal } : {}),
      ...(dod !== (this.current.dod ?? "") ? { dod } : {}),
    };
    if (Object.keys(changes).length === 0) return;
    try {
      await this.repository.setStreamGoal(this.path, changes);
    } catch (error) {
      new Notice(`Не удалось сохранить цель и DoD: ${String(error)}`);
    }
  }
}

/** Opens the goal / DoD editor of the stream note at `path`, prefilled from the note. */
export async function openStreamGoalModal(
  app: App,
  repository: ProjectsRepository,
  path: string,
  title: string,
): Promise<void> {
  const current = await repository.readStreamGoal(path);
  new StreamGoalModal(app, repository, path, title, current).open();
}
