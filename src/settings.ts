/** Stream lifecycle statuses, in workflow order. */
export const STREAM_STATUSES = ["backlog", "active", "paused", "blocked", "done"] as const;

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
};

export interface AxoniteProjectsSettings {
  /** Vault folder that holds the project / stream notes. */
  rootFolder: string;
}

export const DEFAULT_SETTINGS: AxoniteProjectsSettings = {
  rootFolder: "Projects",
};
