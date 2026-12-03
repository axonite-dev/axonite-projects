import {
  App,
  Platform,
  PluginSettingTab,
  setIcon,
  Setting,
  SettingGroup,
  setTooltip,
  TFolder,
} from "obsidian";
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
import { isValidMcpPort } from "@/settings";
import { McpAgentsSection } from "@/McpAgentsSettings";

/** What the MCP group's heading mark shows. */
type McpMarkKind = "on" | "off" | "busy";

/** How long the mark fades out before its icon is swapped (as long as it fades in), ms. */
const MCP_MARK_FADE_MS = 150;

export class AxoniteProjectsSettingTab extends PluginSettingTab {
  private readonly plugin: AxoniteProjectsPlugin;
  /** The MCP group's controls, each disabled while the server changes its state. */
  private mcpControls: ((busy: boolean) => void)[] = [];
  /** The MCP status line (the switch's description) and the heading's mark. */
  private mcpStatusEl: HTMLElement | null = null;
  /** `true` while the port in the status line is being edited — the line is not repainted. */
  private mcpPortEditing = false;
  private mcpMarkEl: HTMLElement | null = null;
  /** «Подключение»: the agents' rows (`McpAgentsSettings.ts`). */
  private mcpAgents: McpAgentsSection | null = null;
  /** What the mark shows now (`null` before the first paint), and its pending swap. */
  private mcpMarkKind: McpMarkKind | null = null;
  private mcpMarkTimer: number | null = null;
  /** Unsubscribes from the server's state while the tab is open. */
  private unsubscribeMcp: (() => void) | null = null;

  constructor(app: App, plugin: AxoniteProjectsPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    this.mcpControls = [];
    this.mcpStatusEl = null;
    this.mcpPortEditing = false;
    this.mcpMarkEl = null;
    this.mcpAgents?.dispose();
    this.mcpAgents = null;
    this.mcpMarkKind = null;
    if (this.mcpMarkTimer !== null) window.clearTimeout(this.mcpMarkTimer);
    this.mcpMarkTimer = null;
    this.unsubscribeMcp?.();
    this.unsubscribeMcp = this.plugin.onMcpStateChange(() => this.paintMcp());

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
    this.displayMcp(containerEl);
  }

  hide(): void {
    this.unsubscribeMcp?.();
    this.unsubscribeMcp = null;
    this.mcpAgents?.dispose();
    this.mcpAgents = null;
  }

  /**
   * «MCP-сервер» (Задача 24), one group: the switch with the server's state under it —
   * the port in that line dotted-underlined, a click editing it in place
   * ({@link editMcpPort}) — then the agents' rows (`McpAgentsSettings.ts`). All shown
   * whether the server runs or not; while it starts, stops or
   * restarts the controls are disabled, and a mark after the heading shows where it
   * stands — a green dot running, a red one off, a spinner on the way, each change
   * faded ({@link paintMcp}).
   */
  private displayMcp(containerEl: HTMLElement): void {
    const settings = this.plugin.settings.mcp;
    const heading = createFragment((el) => {
      el.appendText("MCP-сервер");
      this.mcpMarkEl = el.createSpan({ cls: "axonite-projects-mcp-mark" });
    });
    const add = settingGroup(containerEl, heading);

    if (!Platform.isDesktopApp) {
      add((setting) => setting.setDesc("Работает только в десктопном Obsidian."));
      this.paintMcp();
      return;
    }

    const restart = (): void => void this.plugin.restartMcp();

    add((setting) => {
      setting.setName("Включить").addToggle((toggle) => {
        this.mcpControls.push((busy) => toggle.setDisabled(busy));
        toggle.setValue(settings.enabled).onChange(async (value) => {
          settings.enabled = value;
          await this.plugin.saveSettings();
          restart();
        });
      });
      this.mcpStatusEl = setting.descEl;
    });

    // The agents' rows go into the same group: they are the server's too.
    this.mcpAgents = new McpAgentsSection(this.plugin, add);

    this.paintMcp();
  }

  /** Paints the MCP server's state: the heading's mark, the status line, the controls. */
  private paintMcp(): void {
    const state = this.plugin.mcpState;
    const busy = this.plugin.mcpBusy;
    for (const disable of this.mcpControls) disable(busy);
    // The port may have changed — the snippet follows it.
    this.mcpAgents?.serverChanged();

    const port = state.port ?? this.plugin.settings.mcp.port;
    let text: string;
    switch (state.phase) {
      case "running":
        text = `Работает: ${this.plugin.mcpUrl(port)}`;
        break;
      case "starting":
        text = `Запускается на порту ${port}…`;
        break;
      case "restarting":
        text = `Перезапускается на порту ${port}…`;
        break;
      case "stopping":
        text = "Останавливается…";
        break;
      case "error":
        text = state.error ?? `Не запустился на порту ${port}.`;
        if (!portIn(text, port)) text += ` Порт ${port}.`;
        break;
      default:
        text = `Выключен, порт ${port}.`;
    }
    const statusEl = this.mcpStatusEl;
    if (statusEl && !this.mcpPortEditing) {
      statusEl.empty();
      statusEl.toggleClass("axonite-projects-mcp-error", state.phase === "error");
      const at = portIn(text, port);
      if (!at) statusEl.setText(text);
      else {
        statusEl.appendText(text.slice(0, at.index));
        const portEl = statusEl.createSpan({
          cls: "axonite-projects-mcp-port",
          text: String(port),
        });
        if (busy) portEl.addClass("is-disabled");
        else {
          setTooltip(portEl, "Изменить порт");
          portEl.addEventListener("click", () => this.editMcpPort(portEl));
        }
        statusEl.appendText(text.slice(at.index + at.length));
      }
    }

    const mark = this.mcpMarkEl;
    if (!mark) return;
    setTooltip(mark, text);
    const kind: McpMarkKind = busy ? "busy" : state.phase === "running" ? "on" : "off";
    if (kind === this.mcpMarkKind) return;
    const first = this.mcpMarkKind === null;
    this.mcpMarkKind = kind;
    // The icon fades out, is swapped, and fades back in (the opacity's transition).
    const swap = (): void => {
      this.mcpMarkTimer = null;
      const now = this.mcpMarkKind ?? kind;
      mark.empty();
      mark.removeClass("is-busy", "is-on", "is-off", "is-leaving");
      mark.addClass(`is-${now}`);
      // A dot is the mark's own `::before`; only the spinner is an icon.
      if (now === "busy") setIcon(mark, "loader-circle");
    };
    if (first) swap();
    else if (this.mcpMarkTimer === null) {
      mark.addClass("is-leaving");
      this.mcpMarkTimer = window.setTimeout(swap, MCP_MARK_FADE_MS);
    }
  }

  /**
   * The port in the status line is edited in place — the number itself becomes editable,
   * so nothing in the line moves: Enter or leaving it takes a valid new port (and
   * restarts the server), Esc or an invalid one leaves it as it was.
   */
  private editMcpPort(portEl: HTMLElement): void {
    if (this.mcpPortEditing || this.plugin.mcpBusy) return;
    const settings = this.plugin.settings.mcp;
    this.mcpPortEditing = true;
    portEl.addClass("is-editing");
    portEl.contentEditable = "plaintext-only";
    portEl.inputMode = "numeric";
    portEl.spellcheck = false;
    portEl.focus();
    const range = document.createRange();
    range.selectNodeContents(portEl);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    const read = (): number => {
      const text = (portEl.textContent ?? "").trim();
      return /^\d{1,5}$/.test(text) ? Number(text) : NaN;
    };
    let done = false;
    const finish = async (take: boolean): Promise<void> => {
      if (done) return;
      done = true;
      this.mcpPortEditing = false;
      const port = read();
      if (take && isValidMcpPort(port) && port !== settings.port) {
        settings.port = port;
        await this.plugin.saveSettings();
        void this.plugin.restartMcp();
      }
      this.paintMcp();
    };
    portEl.addEventListener("input", () =>
      portEl.toggleClass("is-invalid", !isValidMcpPort(read())),
    );
    portEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        if (isValidMcpPort(read())) void finish(true);
      } else if (event.key === "Escape") {
        // Esc would otherwise close the settings window.
        event.preventDefault();
        event.stopPropagation();
        void finish(false);
      }
    });
    portEl.addEventListener("blur", () => void finish(true));
  }

  /**
   * «Интеграции», one group like the MCP agents': every external service the plugin
   * can talk to, with its logo and what it provides — the configured ones first (a
   * green tick and a switch — switched off, the row is faded and the service is not
   * asked for anything), then the rest, each part by title; the gear opens the
   * service's screen (`IntegrationModal`).
   */
  private displayIntegrations(containerEl: HTMLElement): void {
    const add = settingGroup(containerEl, "Интеграции");

    const byTitle = (a: IntegrationDef, b: IntegrationDef): number =>
      a.title.localeCompare(b.title);
    const defs = INTEGRATION_IDS.map((id) => INTEGRATIONS[id]);
    const ready = defs
      .filter((def) => this.plugin.integrationCredentials(def.id) !== null)
      .sort(byTitle);
    const rest = defs.filter((def) => !ready.includes(def)).sort(byTitle);

    for (const def of [...ready, ...rest]) {
      add((setting) => {
        setting.setClass("axonite-projects-integration");
        setting.nameEl.append(renderIntegrationLogo(def.logo), def.title);
        const desc = setting.descEl.createDiv({
          cls: "axonite-projects-integration-capabilities",
        });
        for (const capability of capabilitiesOf(def)) {
          desc.createSpan({
            cls: "axonite-projects-integration-capability",
            text: CAPABILITY_LABELS[capability],
          });
        }
        if (ready.includes(def)) {
          const disabled = this.plugin.integrationDisabled(def.id);
          setting.settingEl.toggleClass("is-disabled", disabled);
          if (!disabled) {
            const tick = setting.controlEl.createSpan({
              cls: "axonite-projects-integration-ready",
            });
            setIcon(tick, "check");
            setTooltip(tick, "Настроена");
          }
          setting.addToggle((toggle) =>
            toggle
              .setValue(!disabled)
              .setTooltip(disabled ? "Отключена — включить" : "Включена — отключить")
              .onChange(async (value) => {
                await this.plugin.setIntegrationEnabled(def.id, value);
                this.display();
              }),
          );
        }
        setting.addExtraButton((button) =>
          button
            .setIcon("settings")
            .setTooltip("Настроить")
            .onClick(() =>
              new IntegrationModal(this.app, this.plugin, def.id, () => this.display()).open(),
            ),
        );
      });
    }
  }
}

/** Where `port` stands in `text` as a number of its own, if it does. */
function portIn(text: string, port: number): { index: number; length: number } | null {
  const match = new RegExp(`(?<!\\d)${port}(?!\\d)`).exec(text);
  return match ? { index: match.index, length: match[0].length } : null;
}

/**
 * A titled group of settings in Obsidian's own grey bubble (`SettingGroup`, 1.11+);
 * before that, a heading with the settings under it. Returns the group's `addSetting`.
 */
function settingGroup(
  containerEl: HTMLElement,
  heading: string | DocumentFragment,
): (build: (setting: Setting) => void) => void {
  if (typeof SettingGroup === "function") {
    const group = new SettingGroup(containerEl).setHeading(heading);
    return (build) => void group.addSetting(build);
  }
  new Setting(containerEl).setName(heading).setHeading();
  return (build) => build(new Setting(containerEl));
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
