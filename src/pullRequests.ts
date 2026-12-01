/**
 * A task's pull requests: the model the tracker's adapters fill. Kept free of imports —
 * `jira.ts` reads it while `settings.ts` → `integrations.ts` → `jira.ts` is still being
 * evaluated, so importing `tasks.ts` (which needs `settings.ts`) from there would break
 * the cycle's order. The looks (icons, colours) live in `tasks.ts`.
 */

/** A pull request's state, as the tracker reports it. */
export const PULL_REQUEST_STATUSES = ["draft", "open", "merged", "declined"] as const;
export type PullRequestStatus = (typeof PULL_REQUEST_STATUSES)[number];

/** A pull request of a task: its link, and its title and state when the tracker gave them. */
export interface PullRequest {
  url: string;
  title?: string;
  status?: PullRequestStatus;
}

/** A tracker's or a note's state name (`OPEN`, `merged`, …) as a status; else `undefined`. */
export function pullRequestStatusOf(value: unknown): PullRequestStatus | undefined {
  const name = typeof value === "string" ? value.trim().toLowerCase() : undefined;
  if (name === "closed") return "declined";
  return PULL_REQUEST_STATUSES.find((status) => status === name);
}
