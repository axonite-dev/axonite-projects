import { App, ButtonComponent, Modal, SecretComponent, Setting } from "obsidian";
import type AxoniteProjectsPlugin from "@/main";
import { CAPABILITY_LABELS, capabilitiesOf, IntegrationId, INTEGRATIONS } from "@/integrations";

/**
 * An integration's screen: what it is and can provide, its API key (picked from
 * Obsidian's secret storage), its region when the service has several, and a check of
 * the connection. Opened from the settings' «Интеграции» and from the duty prompt;
 * `onClose` lets the opener re-read the state.
 */
export class IntegrationModal extends Modal {
  private statusEl!: HTMLElement;
  private checkButton: ButtonComponent | null = null;

  constructor(
    app: App,
    private readonly plugin: AxoniteProjectsPlugin,
    private readonly id: IntegrationId,
    private readonly onDone?: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const def = INTEGRATIONS[this.id];
    const settings = this.plugin.settings.integrations[this.id];
    const { contentEl } = this;
    this.setTitle(def.title);
    contentEl.createEl("p", { text: def.description });
    const capabilities = contentEl.createDiv({ cls: "axonite-projects-integration-capabilities" });
    for (const capability of capabilitiesOf(def)) {
      capabilities.createSpan({
        cls: "axonite-projects-integration-capability",
        text: CAPABILITY_LABELS[capability],
      });
    }

    const key = new Setting(contentEl).setName("Ключ API").setDesc(def.keyHint);
    if (this.app.secretStorage === undefined) {
      key.setDesc("Нужен Obsidian 1.11.4 или новее: ключ хранится в его хранилище секретов.");
    } else {
      key.addComponent((el) =>
        new SecretComponent(this.app, el).setValue(settings.secret).onChange(async (value) => {
          settings.secret = value;
          await this.plugin.saveSettings();
          this.syncCheck();
        }),
      );
    }

    if (def.regions) {
      new Setting(contentEl)
        .setName("Регион")
        .setDesc("У EU-аккаунтов свой адрес API.")
        .addDropdown((dropdown) =>
          dropdown
            .addOption("us", "US")
            .addOption("eu", "EU")
            .setValue(settings.region ?? "us")
            .onChange(async (value) => {
              settings.region = value === "eu" ? "eu" : "us";
              await this.plugin.saveSettings();
            }),
        );
    }

    if (def.account) {
      new Setting(contentEl)
        .setName("Адрес")
        .setDesc("Адрес сайта Jira.")
        .addText((text) =>
          text
            .setPlaceholder("https://company.atlassian.net")
            .setValue(settings.site ?? "")
            .onChange(async (value) => {
              settings.site = value.trim();
              await this.plugin.saveSettings();
              this.syncCheck();
            }),
        );
      new Setting(contentEl)
        .setName("Email")
        .setDesc("Email аккаунта, которому выдан токен; для Jira Server оставьте пустым.")
        .addText((text) =>
          text
            .setPlaceholder("name@company.com")
            .setValue(settings.email ?? "")
            .onChange(async (value) => {
              settings.email = value.trim();
              await this.plugin.saveSettings();
            }),
        );
    }

    new Setting(contentEl).setName("Подключение").then((setting) => {
      this.statusEl = setting.descEl;
      setting.addButton((button) => {
        this.checkButton = button;
        button.setButtonText("Проверить").onClick(() => void this.check());
      });
    });
    this.syncCheck();
  }

  onClose(): void {
    this.contentEl.empty();
    this.onDone?.();
  }

  /** Offers the check only once a key (and, for a site-hosted service, the site) is set. */
  private syncCheck(): void {
    if (!this.checkButton) return;
    const ready = this.plugin.integrationAuth(this.id) !== null;
    this.checkButton.setDisabled(!ready);
    const missing = INTEGRATIONS[this.id].account ? "Ключ или адрес не заданы." : "Ключ не задан.";
    this.setStatus(ready ? "Ключ задан." : missing, false);
  }

  private setStatus(text: string, error: boolean): void {
    this.statusEl.setText(text);
    this.statusEl.toggleClass("mod-warning", error);
  }

  /** Asks the service for what the integration provides, so a wrong key shows here. */
  private async check(): Promise<void> {
    const auth = this.plugin.integrationAuth(this.id);
    const { duties, velocity } = INTEGRATIONS[this.id];
    if (!auth || (!duties && !velocity)) return;
    this.checkButton?.setDisabled(true);
    this.setStatus("Проверяю…", false);
    try {
      if (duties) {
        const schedules = await duties.listSchedules(auth);
        this.setStatus(`Подключено. Расписаний дежурств: ${schedules.length}.`, false);
      } else if (velocity) {
        const boards = await velocity.listBoards(auth);
        const scrum = boards.filter((board) => board.type === "scrum").length;
        this.setStatus(`Подключено. Досок: ${boards.length}, из них scrum: ${scrum}.`, false);
      }
    } catch (error) {
      this.setStatus(error instanceof Error ? error.message : String(error), true);
    } finally {
      this.checkButton?.setDisabled(false);
    }
  }
}
