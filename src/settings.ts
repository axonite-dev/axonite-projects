/** Stream lifecycle statuses, in workflow order. */
export const STREAM_STATUSES = ["backlog", "active", "paused", "blocked", "done"] as const;

export type StreamStatus = (typeof STREAM_STATUSES)[number];

export interface AxoniteProjectsSettings {
  /** Vault folder that holds the organization / project / stream notes. */
  rootFolder: string;
}

export const DEFAULT_SETTINGS: AxoniteProjectsSettings = {
  rootFolder: "Projects",
};
