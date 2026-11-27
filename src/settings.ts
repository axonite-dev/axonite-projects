import { defaultIntegrationSettings, IntegrationId, IntegrationSettings } from "@/integrations";

/** Stream lifecycle statuses, in workflow order. `done` and `canceled` are terminal. */
export const STREAM_STATUSES = [
  "backlog",
  "active",
  "paused",
  "blocked",
  "done",
  "canceled",
] as const;

export type StreamStatus = (typeof STREAM_STATUSES)[number];

/**
 * Human-readable Russian labels for each status. The status itself is stored as
 * the English key in frontmatter (see `docs/stream-format.md`); these labels are
 * the display layer used in the UI and in change-log entries.
 */
export const STREAM_STATUS_LABELS: Record<StreamStatus, string> = {
  backlog: "Новый",
  active: "В работе",
  paused: "На паузе",
  blocked: "Заблокирован",
  done: "Завершено",
  canceled: "Отменён",
};

/**
 * Emoji marker per status — the icon half of the display layer
 * (see the status table in `docs/stream-format.md`).
 */
export const STREAM_STATUS_EMOJI: Record<StreamStatus, string> = {
  backlog: "📋",
  active: "▶️",
  paused: "⏸️",
  blocked: "⛔",
  done: "✅",
  canceled: "🚫",
};

/** `"▶️ В работе"` — emoji + Russian label, the canonical way to show a status in UI. */
export function formatStreamStatus(status: StreamStatus): string {
  return `${STREAM_STATUS_EMOJI[status]} ${STREAM_STATUS_LABELS[status]}`;
}

/**
 * Built-in (Lucide) icon name per status — the icon-based alternative to the
 * emoji marker, used in editor widgets via Obsidian's `setIcon`. Kept alongside
 * `STREAM_STATUS_EMOJI` (the emoji are retained for plain-text contexts such as
 * the change log and `docs/stream-format.md`).
 */
export const STREAM_STATUS_ICONS: Record<StreamStatus, string> = {
  backlog: "list-todo",
  active: "play",
  paused: "pause",
  blocked: "ban",
  done: "circle-check",
  canceled: "circle-x",
};

/**
 * Accent color per status as an Obsidian CSS variable — used to tint the status
 * icon. Theme-aware (resolves in both light and dark themes); see the status
 * table in `docs/stream-format.md`.
 */
export const STREAM_STATUS_COLORS: Record<StreamStatus, string> = {
  backlog: "var(--text-muted)",
  active: "var(--color-blue)",
  paused: "var(--color-yellow)",
  blocked: "var(--color-red)",
  done: "var(--color-green)",
  canceled: "var(--text-faint)",
};

/** A single allowed status change: the target status and the action label for its button. */
export interface StreamStatusTransition {
  /** Target status this transition moves the stream to. */
  to: StreamStatus;
  /** Action label for the button/menu item (verb phrase), e.g. "Взять в работу". */
  label: string;
}

/**
 * Allowed status transitions per current status — the lifecycle map from
 * `docs/stream-format.md`. Keyed by the *current* status; each entry lists the
 * statuses it may move to with a human-readable action label. Drives the status
 * panel: for a stream's current `status`, render one button per allowed target.
 *
 * Note: this mirrors the recommended lifecycle (a guideline). Manual frontmatter
 * edits are not validated against it — the plugin only logs whatever transition
 * happens; this map governs which buttons the panel offers.
 */
export const STREAM_STATUS_TRANSITIONS: Record<StreamStatus, StreamStatusTransition[]> = {
  backlog: [
    { to: "active", label: "Взять в работу" },
    { to: "canceled", label: "Отменить" },
  ],
  active: [
    { to: "paused", label: "Поставить на паузу" },
    { to: "blocked", label: "Заблокировать" },
    { to: "done", label: "Завершить" },
    { to: "canceled", label: "Отменить" },
  ],
  paused: [
    { to: "active", label: "Возобновить" },
    { to: "canceled", label: "Отменить" },
  ],
  blocked: [
    { to: "active", label: "Разблокировать" },
    { to: "paused", label: "Отложить" },
    { to: "canceled", label: "Отменить" },
  ],
  done: [{ to: "active", label: "Переоткрыть" }],
  canceled: [{ to: "active", label: "Реанимировать" }],
};

/** Allowed transitions from the given current status (empty array never happens — every status has at least one). */
export function getStreamStatusTransitions(status: StreamStatus): StreamStatusTransition[] {
  return STREAM_STATUS_TRANSITIONS[status];
}

/**
 * Stream priority levels, highest first — an axis orthogonal to {@link StreamStatus}
 * (a stream has both). Stored as the English key in the optional `priority`
 * frontmatter field; a note without it is treated as {@link DEFAULT_STREAM_PRIORITY}
 * (the field is never written back just to fill the default — see the data model).
 */
export const STREAM_PRIORITIES = ["critical", "high", "medium", "low", "none"] as const;

export type StreamPriority = (typeof STREAM_PRIORITIES)[number];

/** Priority assumed when a stream note has no (valid) `priority` field. */
export const DEFAULT_STREAM_PRIORITY: StreamPriority = "medium";

/**
 * Russian labels per priority — the display layer (the key stays English in
 * frontmatter). Matches the long-standing manual convention documented in
 * `docs/stream-format.md` (🔴 критичный … 🔵 фоновый).
 */
export const STREAM_PRIORITY_LABELS: Record<StreamPriority, string> = {
  critical: "Критичный",
  high: "Высокий",
  medium: "Средний",
  low: "Низкий",
  none: "Фоновый",
};

/**
 * Built-in (Lucide) icon name per priority — a single chevron metaphor whose
 * direction encodes the weight, so the scale reads even without color (used via
 * Obsidian's `setIcon`).
 */
export const STREAM_PRIORITY_ICONS: Record<StreamPriority, string> = {
  critical: "chevrons-up",
  high: "chevron-up",
  medium: "equal",
  low: "chevron-down",
  none: "chevrons-down",
};

/**
 * Accent color per priority as an Obsidian CSS variable — theme-aware, used to
 * tint the priority icon. Mirrors the manual emoji convention's colors.
 */
export const STREAM_PRIORITY_COLORS: Record<StreamPriority, string> = {
  // Critical and high both read red (their chevron glyphs tell them apart) so any
  // raised priority jumps out; the "normal" baseline stays a light, unobtrusive grey.
  critical: "var(--color-red)",
  high: "var(--color-red)",
  medium: "var(--text-faint)",
  low: "var(--color-blue)",
  none: "var(--text-faint)",
};

/**
 * **Staleness** threshold per priority — how many whole days a stream may go
 * without a change (its `updated` frontmatter) before the streams table marks it
 * as stale ("давно не менялся"). The more urgent the stream, the shorter the
 * leash: a critical stream should move every couple of days, a low one may sit
 * for a month. `null` disables the marker for that priority (background work is
 * expected to idle). The check is calendar-day based and applies only to streams
 * in {@link STREAM_STALE_STATUSES}.
 */
export const STREAM_STALE_AFTER_DAYS: Record<StreamPriority, number | null> = {
  critical: 2,
  high: 5,
  medium: 14,
  low: 30,
  none: null,
};

/**
 * Statuses in which a stream is expected to keep moving, so a long silence is
 * worth flagging. Backlog and paused streams idle by design; terminal ones are
 * finished — none of those are ever marked stale.
 */
export const STREAM_STALE_STATUSES: readonly StreamStatus[] = ["active", "blocked"];

/** Whether moving `from → to` is part of the recommended lifecycle. */
export function canTransitionStreamStatus(from: StreamStatus, to: StreamStatus): boolean {
  return STREAM_STATUS_TRANSITIONS[from].some((t) => t.to === to);
}

/**
 * Stream **kind** (вид/категория) — a third axis orthogonal to status and
 * priority, classifying *what sort of work* a stream is (план полугодия, баг,
 * улучшение процесса, …). Unlike status/priority, the set of kinds is **not
 * global**: each project declares its own in its note's `kinds:` frontmatter
 * (see `docs/stream-format.md`). Only the color palette a project may pick from
 * lives here — kinds are shown in the streams table as a colored left stripe.
 */

/**
 * Color names a kind may pick from, in palette order — the order they appear in
 * the picker grid, and `[0]` is the color a freshly-added kind starts with.
 */
export const KIND_COLOR_NAMES = [
  "red",
  "orange",
  "yellow",
  "green",
  "cyan",
  "blue",
  "purple",
  "pink",
  "gray",
] as const;

export type KindColorName = (typeof KIND_COLOR_NAMES)[number];

/**
 * Each {@link KindColorName} mapped to a theme-aware Obsidian CSS variable (so it
 * resolves in both light and dark themes). A kind references a color by name; an
 * unknown name (or none) falls back to {@link DEFAULT_KIND_COLOR}.
 */
export const KIND_PALETTE: Record<KindColorName, string> = {
  red: "var(--color-red)",
  orange: "var(--color-orange)",
  yellow: "var(--color-yellow)",
  green: "var(--color-green)",
  cyan: "var(--color-cyan)",
  blue: "var(--color-blue)",
  purple: "var(--color-purple)",
  pink: "var(--color-pink)",
  gray: "var(--text-muted)",
};

/**
 * Stripe color of a stream with no kind (or an unresolved one): a very light grey
 * (the default border tint), so an unclassified stream's stripe stays unobtrusive.
 */
export const DEFAULT_KIND_COLOR = "var(--background-modifier-border)";

/** Resolves a kind color *name* to its CSS value, falling back to the light grey. */
export function resolveKindColor(name: string | undefined): string {
  return name !== undefined && name in KIND_PALETTE
    ? KIND_PALETTE[name as KindColorName]
    : DEFAULT_KIND_COLOR;
}

export interface AxoniteProjectsSettings {
  /** Vault folder that holds the project / stream notes. */
  rootFolder: string;
  /** Each integration's settings (see `integrations.ts`); the keys stay in secret storage. */
  integrations: Record<IntegrationId, IntegrationSettings>;
  /** The velocity chart's heading statistic in the capacity popup, for every team and sprint. */
  velocityStat: "median" | "mean";
  /** Over how many sprints that statistic is taken (one of `CHART_STAT_WINDOWS`). */
  velocityWindow: number;
  /** The burndown forecast's statistic over the sprints, for every stream. */
  burndownStat: "median" | "mean";
  /** Over how many last ended sprints it is taken (one of `FORECAST_SPRINT_WINDOWS`; 0 = all). */
  burndownWindow: number;
  /** The MCP server for agents (Задача 24). */
  mcp: McpSettings;
}

/** The MCP server's settings: whether it runs and on which local port. */
export interface McpSettings {
  enabled: boolean;
  port: number;
}

/** The MCP server's port unless changed. */
export const DEFAULT_MCP_PORT = 27150;

/** `true` for a port the server may take (not a privileged one). */
export function isValidMcpPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

export const DEFAULT_SETTINGS: AxoniteProjectsSettings = {
  rootFolder: "Projects",
  integrations: defaultIntegrationSettings(),
  velocityStat: "median",
  velocityWindow: 5,
  burndownStat: "median",
  burndownWindow: 2,
  mcp: { enabled: false, port: DEFAULT_MCP_PORT },
};
