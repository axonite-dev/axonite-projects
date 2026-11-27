import { ExtraButtonComponent, Notice, Setting, setIcon, setTooltip } from "obsidian";
import { renderIntegrationLogo } from "@/AxoniteProjectsSettingTab";
import type AxoniteProjectsPlugin from "@/main";
import {
  AgentStatus,
  checkAgent,
  connectAgent,
  disconnectAgent,
  MCP_AGENT_IDS,
  MCP_AGENTS,
  McpAgentId,
} from "@/mcpAgents";

/**
 * The settings tab's «MCP-сервер» group, under the switch (Задача 24): one row per agent (`mcpAgents.ts`) in the
 * integrations' look — the logo and the name; on the right the state (a green tick when
 * the agent knows the server at its current address, a warning triangle with the reason
 * in its tooltip when it knows another one or its tool fails, a spinner while checking)
 * and one icon button: connect, reconnect (after a warning — never done silently), or
 * disconnect. The button is disabled where the agent's tool is not found or the tools
 * cannot be run (Windows). Checked when the tab opens and whenever the port changes.
 */

/** A row's state: where the agent stands, or that its tool is running. */
type RowState = AgentStatus | { kind: "checking" } | { kind: "working" };

interface Row {
  state: RowState;
  /** The state before the tool started — the button keeps its look meanwhile. */
  settled: AgentStatus | null;
  mark: HTMLElement;
  button: ExtraButtonComponent;
  /** Bumped by every run, so a late answer of an older one is dropped. */
  run: number;
}

export class McpAgentsSection {
  private readonly rows = new Map<McpAgentId, Row>();
  /** The address the rows were last checked against. */
  private checkedUrl: string | null = null;
  private disposed = false;

  constructor(
    private readonly plugin: AxoniteProjectsPlugin,
    add: (build: (setting: Setting) => void) => void,
  ) {
    for (const id of MCP_AGENT_IDS) {
      const agent = MCP_AGENTS[id];
      add((setting) => {
        setting.setClass("axonite-projects-integration");
        setting.nameEl.append(renderIntegrationLogo(agent.logo), agent.title);
        const mark = setting.controlEl.createSpan({ cls: "axonite-projects-mcp-agent-mark" });
        setting.addExtraButton((button) => {
          button.onClick(() => void this.act(id));
          this.rows.set(id, { state: { kind: "checking" }, settled: null, mark, button, run: 0 });
        });
      });
    }
    this.serverChanged();
  }

  /** Stops painting: the tab was closed or redrawn. */
  dispose(): void {
    this.disposed = true;
  }

  /** The server's state changed: rechecks the agents when its address did; repaints. */
  serverChanged(): void {
    const url = this.plugin.mcpUrl();
    if (url !== this.checkedUrl) {
      this.checkedUrl = url;
      for (const id of MCP_AGENT_IDS) void this.check(id);
    }
    for (const id of MCP_AGENT_IDS) this.paint(id);
  }

  private async check(id: McpAgentId): Promise<void> {
    const row = this.rows.get(id);
    if (!row) return;
    const run = ++row.run;
    this.setState(id, { kind: "checking" });
    const status = await checkAgent(id, this.plugin.mcpUrl());
    if (row.run === run) this.setState(id, status);
  }

  /** The button: connect / reconnect, or disconnect a connected agent; then checks anew. */
  private async act(id: McpAgentId): Promise<void> {
    const row = this.rows.get(id);
    if (!row || !this.actionable(row)) return;
    const agent = MCP_AGENTS[id];
    const disconnect = row.state.kind === "ok";
    const run = ++row.run;
    this.setState(id, { kind: "working" });
    try {
      if (disconnect) await disconnectAgent(id);
      else await connectAgent(id, this.plugin.mcpUrl());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      new Notice(`${agent.title}: ${message}`);
      if (row.run === run) this.setState(id, { kind: "error", message });
      return;
    }
    if (row.run !== run) return;
    new Notice(disconnect ? `${agent.title} отключён` : `${agent.title} подключён`);
    await this.check(id);
  }

  private setState(id: McpAgentId, state: RowState): void {
    const row = this.rows.get(id);
    if (!row) return;
    if (state.kind !== "checking" && state.kind !== "working") row.settled = state;
    row.state = state;
    this.paint(id);
  }

  /** `true` when the row's button may be pressed now. */
  private actionable(row: Row): boolean {
    const kind = row.state.kind;
    return (
      !this.plugin.mcpBusy &&
      kind !== "checking" &&
      kind !== "working" &&
      kind !== "missing" &&
      kind !== "unsupported"
    );
  }

  private paint(id: McpAgentId): void {
    const row = this.rows.get(id);
    if (!row || this.disposed) return;
    const agent = MCP_AGENTS[id];
    const { state, mark, button } = row;

    mark.empty();
    mark.className = "axonite-projects-mcp-agent-mark";
    if (state.kind === "checking" || state.kind === "working") {
      mark.addClass("is-busy");
      setIcon(mark, "loader-circle");
      setTooltip(mark, state.kind === "checking" ? "Проверяется…" : "Выполняется…");
    } else if (state.kind === "ok") {
      mark.addClass("axonite-projects-integration-ready");
      setIcon(mark, "check");
      setTooltip(mark, `Подключён к ${this.plugin.mcpUrl()}`);
    } else if (state.kind === "stale" || state.kind === "error") {
      mark.addClass("is-warning");
      setIcon(mark, "triangle-alert");
      setTooltip(mark, state.message);
    }

    // While the tool runs the button keeps the look of the state before it.
    const shown = state.kind === "checking" || state.kind === "working" ? row.settled : state;
    let icon = "plug";
    let tooltip = "Подключить";
    switch (shown?.kind) {
      case "ok":
        icon = "unplug";
        tooltip = "Отключить";
        break;
      case "stale":
      case "error":
        icon = "refresh-cw";
        tooltip = "Переподключить";
        break;
      case "missing":
        tooltip = `Не найдена команда ${agent.binary}`;
        break;
      case "unsupported":
        tooltip = "Подключать агентов из настроек можно только на macOS и Linux";
        break;
    }
    button.setIcon(icon).setTooltip(tooltip).setDisabled(!this.actionable(row));
  }
}
