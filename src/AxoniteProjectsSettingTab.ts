import { App, PluginSettingTab, Setting, TFolder } from "obsidian";
import { IntegrationModal } from "@/IntegrationModal";
import { CAPABILITY_LABELS, capabilitiesOf, INTEGRATION_IDS, INTEGRATIONS } from "@/integrations";
import type AxoniteProjectsPlugin from "@/main";

export class AxoniteProjectsSettingTab extends PluginSettingTab {
  private readonly plugin: AxoniteProjectsPlugin;

  constructor(app: App, plugin: AxoniteProjectsPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    const setting = new Setting(containerEl)
      .setName("Корневая папка проектов")
      .setDesc("Папка волта, в которой хранятся заметки проектов и стримов.");

    const messageEl = containerEl.createEl("div");

    const validate = (value: string): void => {
      const folder = value.trim();

      // Empty path is the only invalid state — a non-existent folder is created
      // automatically when the first project/stream note is written.
      if (folder.length === 0) {
        setting.controlEl.toggleClass("axonite-projects-settings-invalid", true);
        messageEl.className = "axonite-projects-settings-error";
        messageEl.setText("Укажите папку для проектов.");
        return;
      }

      const exists = this.app.vault.getAbstractFileByPath(folder) instanceof TFolder;
      setting.controlEl.toggleClass("axonite-projects-settings-invalid", false);
      messageEl.className = exists ? "" : "axonite-projects-settings-info";
      messageEl.setText(
        exists ? "" : `Папка «${folder}» не существует — будет создана автоматически.`,
      );
    };

    setting.addText((text) => {
      text
        .setPlaceholder("Projects")
        .setValue(this.plugin.settings.rootFolder)
        .onChange(async (value) => {
          const folder = value.trim();
          this.plugin.settings.rootFolder = folder;
          await this.plugin.saveSettings();
          validate(folder);
        });

      validate(this.plugin.settings.rootFolder);
    });

    this.displayIntegrations(containerEl);
  }

  /**
   * «Интеграции»: every external service the plugin can talk to, with what it provides
   * and whether it is set up; «Настроить» opens its screen (`IntegrationModal`).
   */
  private displayIntegrations(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName("Интеграции")
      .setDesc("Внешние сервисы, из которых плагин берёт данные.")
      .setHeading();

    for (const id of INTEGRATION_IDS) {
      const def = INTEGRATIONS[id];
      const ready = this.plugin.integrationAuth(id) !== null;
      const setting = new Setting(containerEl).setName(def.title);
      const desc = setting.descEl.createDiv({ cls: "axonite-projects-integration-capabilities" });
      for (const capability of capabilitiesOf(def)) {
        desc.createSpan({
          cls: "axonite-projects-integration-capability",
          text: CAPABILITY_LABELS[capability],
        });
      }
      desc.createSpan({
        cls: `axonite-projects-integration-state${ready ? " is-ready" : ""}`,
        text: ready ? "Настроена" : "Не настроена",
      });
      setting.addButton((button) =>
        button
          .setButtonText("Настроить")
          .onClick(() =>
            new IntegrationModal(this.app, this.plugin, id, () => this.display()).open(),
          ),
      );
    }

    new Setting(containerEl)
      .setName("Обновить дежурства")
      .setDesc("Дежурства обновляются при запуске и раз в час; эта кнопка — сразу.")
      .addButton((button) =>
        button.setButtonText("Обновить").onClick(() => void this.plugin.syncDuties(true)),
      );
  }
}
