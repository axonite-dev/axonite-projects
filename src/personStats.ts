import { median } from "@/capacity";
import type { SprintIssue, TrackerUser } from "@/integrations";

/**
 * What each person closes per sprint — the team's velocity split by assignee. The sync
 * reads the issues of the team's ended sprints from Jira and credits each done issue's
 * points to its assignee in the sprint it was closed in (see {@link closedBySprint}),
 * which gives the velocity report's own sums. The result and the person's free days in
 * the sprint go into the roster's «Закрыто» / «Дней» columns once (like
 * `capacity_days`), so the history outlives the duty cache and HiBob's window. The team
 * statistics tab (`TeamStatsView`) reads them back.
 */

/** What one assignee closed in one sprint. */
export interface ClosedPoints {
  user: TrackerUser;
  points: number;
}

/**
 * The points each assignee closed in each of `sprintIds`, by sprint id → Jira
 * `accountId`. A done issue counts in the first of its sprints (by close time) that was
 * closed at or after its resolution — the sprint it was done in; one resolved after its
 * last sprint closed counts nowhere (done outside a sprint). Unassigned issues and
 * issues without points are left out.
 */
export function closedBySprint(
  issues: readonly SprintIssue[],
  sprintIds: ReadonlySet<string>,
): Map<string, Map<string, ClosedPoints>> {
  const result = new Map<string, Map<string, ClosedPoints>>();
  for (const id of sprintIds) result.set(id, new Map());
  for (const issue of issues) {
    const { resolved, assignee, estimate } = issue;
    if (resolved === undefined || !assignee || !estimate) continue;
    const credited = issue.sprints
      .filter((sprint) => sprint.completed !== undefined && sprint.completed >= resolved)
      .sort((a, b) => (a.completed as number) - (b.completed as number))[0];
    const byUser = credited ? result.get(credited.id) : undefined;
    if (!byUser) continue;
    const entry = byUser.get(assignee.accountId);
    if (entry) entry.points += estimate;
    else byUser.set(assignee.accountId, { user: assignee, points: estimate });
  }
  return result;
}

/** One sprint's numbers of a person: what they closed and their free days. */
export interface PersonSprintStat {
  closed: number;
  days?: number;
}

/** A person's statistics over the counted sprints. */
export interface PersonSummary {
  /** The median of what they closed per sprint; absent without a counted sprint. */
  median?: number;
  /** The median of closed SP per free day over the sprints with free days. */
  rate?: number;
  /** How many sprints the median is taken over. */
  count: number;
}

/**
 * The summary of `stats` — a person's sprints with data, the excluded ones (a failed
 * sprint, see `velocity_exclude`) already left out.
 */
export function summarize(stats: readonly PersonSprintStat[]): PersonSummary {
  const closed = stats.map((stat) => stat.closed).sort((a, b) => a - b);
  const rates = stats
    .filter((stat) => stat.days !== undefined && stat.days > 0)
    .map((stat) => stat.closed / (stat.days as number))
    .sort((a, b) => a - b);
  return {
    median: closed.length > 0 ? median(closed) : undefined,
    rate: rates.length > 0 ? median(rates) : undefined,
    count: closed.length,
  };
}
