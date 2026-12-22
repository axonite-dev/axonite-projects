import { App, Modal, Setting } from "obsidian";

/** A link the confirmation lists: `task` waits for `predecessor`, and already does through `via`. */
export interface RedundantLinkRow {
  task: string;
  predecessor: string;
  via: string[];
}

/**
 * Confirms dropping the transitive links of a tasks board: lists each with the chain
 * that keeps the order without it. Asked for since the links live in the notes, which
 * the board's undo does not cover.
 */
export class RedundantLinksModal extends Modal {
  constructor(
    app: App,
    private readonly rows: readonly RedundantLinkRow[],
    /** Some of the links are in Jira: dropping them makes changes to send. */
    private readonly inTracker: boolean,
    private readonly onSubmit: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Удалить транзитивные связи");
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text:
        "Порядок задач не изменится: он уже задан цепочкой других связей." +
        (this.inTracker ? " В Jira удаление попадёт только после «Отправить в Jira»." : ""),
    });
    const list = contentEl.createEl("ul", { cls: "axonite-projects-redundant-links" });
    for (const row of this.rows) {
      const item = list.createEl("li");
      item.createDiv({ text: `${row.predecessor} → ${row.task}` });
      item.createDiv({
        cls: "axonite-projects-redundant-links-via",
        text: `остаётся через: ${row.via.join(" → ")}`,
      });
    }
    new Setting(contentEl)
      .addButton((button) => button.setButtonText("Отмена").onClick(() => this.close()))
      .addButton((button) => {
        button
          .setButtonText(`Удалить связи: ${this.rows.length}`)
          .setCta()
          .onClick(() => {
            this.close();
            this.onSubmit();
          });
        button.buttonEl.focus();
      });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
