import { App, PluginSettingTab, setIcon, Setting, setTooltip, TFolder } from "obsidian";
import { IntegrationModal } from "@/IntegrationModal";
import {
  CAPABILITY_LABELS,
  capabilitiesOf,
  INTEGRATION_IDS,
  INTEGRATIONS,
  type IntegrationDef,
  type IntegrationLogo,
} from "@/integrations";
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
   * «Интеграции»: every external service the plugin can talk to, with its logo and
   * what it provides — the configured ones first (a green tick), then the rest, each
   * group by title; the gear opens the service's screen (`IntegrationModal`).
   */
  private displayIntegrations(containerEl: HTMLElement): void {
    new Setting(containerEl)
      .setName("Интеграции")
      .setDesc("Внешние сервисы, из которых плагин берёт данные.")
      .setHeading();

    const byTitle = (a: IntegrationDef, b: IntegrationDef): number =>
      a.title.localeCompare(b.title);
    const defs = INTEGRATION_IDS.map((id) => INTEGRATIONS[id]);
    const ready = defs.filter((def) => this.plugin.integrationAuth(def.id) !== null).sort(byTitle);
    const rest = defs.filter((def) => !ready.includes(def)).sort(byTitle);

    this.displayIntegrationGroup(containerEl, "Настроены", ready, true);
    this.displayIntegrationGroup(containerEl, "Не настроены", rest, false);
  }

  private displayIntegrationGroup(
    containerEl: HTMLElement,
    label: string,
    defs: IntegrationDef[],
    ready: boolean,
  ): void {
    if (defs.length === 0) return;
    containerEl.createDiv({ cls: "axonite-projects-integration-group", text: label });

    for (const def of defs) {
      const setting = new Setting(containerEl).setClass("axonite-projects-integration");
      setting.nameEl.append(renderIntegrationLogo(def.logo), def.title);
      const desc = setting.descEl.createDiv({ cls: "axonite-projects-integration-capabilities" });
      for (const capability of capabilitiesOf(def)) {
        desc.createSpan({
          cls: "axonite-projects-integration-capability",
          text: CAPABILITY_LABELS[capability],
        });
      }
      if (ready) {
        const tick = setting.controlEl.createSpan({ cls: "axonite-projects-integration-ready" });
        setIcon(tick, "check");
        setTooltip(tick, "Настроена");
      }
      setting.addExtraButton((button) =>
        button
          .setIcon("settings")
          .setTooltip("Настроить")
          .onClick(() =>
            new IntegrationModal(this.app, this.plugin, def.id, () => this.display()).open(),
          ),
      );
    }
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** An integration's colored logo. */
export function renderIntegrationLogo(logo: IntegrationLogo): HTMLSpanElement {
  const el = createSpan({ cls: "axonite-projects-integration-logo" });
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "svg-icon");
  svg.setAttribute("viewBox", logo.viewBox ?? "0 0 24 24");
  for (const glyph of logo.glyphs) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", glyph.d);
    path.setAttribute("fill", glyph.fill);
    svg.appendChild(path);
  }
  el.appendChild(svg);
  return el;
}
