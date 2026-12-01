/**
 * A task's pull requests: the model the tracker's adapters fill. Kept free of imports —
 * `jira.ts` reads it while `settings.ts` → `integrations.ts` → `jira.ts` is still being
 * evaluated, so importing `tasks.ts` (which needs `settings.ts`) from there would break
 * the cycle's order. The looks (icons, colours) live in `tasks.ts`.
 */

/** A pull request's state, as the tracker reports it. */
export const PULL_REQUEST_STATUSES = ["draft", "open", "merged", "declined"] as const;
export type PullRequestStatus = (typeof PULL_REQUEST_STATUSES)[number];

/**
 * A pull request of a task: its link, its title and state when the tracker gave them,
 * and its review while it is open, when the code host's integration read it.
 */
export interface PullRequest {
  url: string;
  title?: string;
  status?: PullRequestStatus;
  review?: PullRequestReview;
}

/** A tracker's or a note's state name (`OPEN`, `merged`, …) as a status; else `undefined`. */
export function pullRequestStatusOf(value: unknown): PullRequestStatus | undefined {
  const name = typeof value === "string" ? value.trim().toLowerCase() : undefined;
  if (name === "closed") return "declined";
  return PULL_REQUEST_STATUSES.find((status) => status === name);
}

/**
 * Whose move it is on an open pull request's review: `pending` — nobody has reviewed it
 * yet (the reviewers'); `changes` — a reviewer's remarks wait for the author (the
 * author's); `answered` — the author answered them, pushed after them or asked for the
 * review again (the reviewers' again); `approved` — approved.
 */
export const PULL_REQUEST_REVIEWS = ["pending", "changes", "answered", "approved"] as const;
export type PullRequestReviewState = (typeof PULL_REQUEST_REVIEWS)[number];

/** An open pull request's review, as the code host has it. */
export interface PullRequestReview {
  state: PullRequestReviewState;
  /** Since when it is this side's move, `YYYY-MM-DDTHH:mm:ss` local. */
  since?: string;
  /** `changes`: the reviewers' threads still waiting for the author's answer. */
  open?: number;
}

/** A note's `review` value as a review state; else `undefined`. */
export function pullRequestReviewOf(value: unknown): PullRequestReviewState | undefined {
  const name = typeof value === "string" ? value.trim().toLowerCase() : undefined;
  return PULL_REQUEST_REVIEWS.find((state) => state === name);
}

/** A pull request's review event, the neutral shape {@link reviewOf} reads. */
export interface ReviewAction {
  /** The actor's login. */
  by: string;
  /** Epoch ms. */
  at: number;
}

/** What a code host tells of an open pull request's review. */
export interface ReviewFacts {
  /** The author's login. */
  author: string;
  /** When the pull request was opened (epoch ms). */
  created: number;
  /** The host's verdict over the required reviews, when it keeps one. */
  decision?: "approved" | "changes" | "required";
  /** Submitted reviews, bots left out; `state` approved / changes / commented. */
  reviews: (ReviewAction & { state: "approved" | "changes" | "commented" })[];
  /** Review threads: resolved / outdated, and their last comment (bots left out). */
  threads: { resolved: boolean; outdated: boolean; last?: ReviewAction }[];
  /** The conversation's comments, bots left out. */
  comments: ReviewAction[];
  /** When the branch was pushed to (epoch ms): its last commit, its force pushes. */
  pushes: number[];
  /** The users whose review is requested now. */
  requested: string[];
}

/**
 * Whose move it is, from the review's facts. The author's (`changes`): a reviewer's
 * unresolved thread whose last comment is not the author's (an outdated one counts as
 * answered by a later push), a change request or a reviewer's conversation comment with
 * nothing of the author's (a reply, a comment, a push) after it. A review asked again
 * of a reviewer who has reviewed is the reviewers' move whatever else; so is the rest —
 * `answered` once the author has acted, else `pending`. An approval wins over all.
 */
export function reviewOf(facts: ReviewFacts, local: (at: number) => string): PullRequestReview {
  const { author } = facts;
  const others = <T extends ReviewAction>(items: readonly T[]): T[] =>
    items.filter((item) => item.by !== author);
  const mine = <T extends ReviewAction>(items: readonly T[]): T[] =>
    items.filter((item) => item.by === author);
  const latest = (times: readonly number[]): number | undefined =>
    times.length === 0 ? undefined : Math.max(...times);

  const reviewerAt = latest([
    ...others(facts.reviews).map((review) => review.at),
    ...others(facts.comments).map((comment) => comment.at),
  ]);
  if (reviewerAt === undefined) return { state: "pending", since: local(facts.created) };

  // Each reviewer's last opinion — an approval or a change request (comments keep it).
  const opinion = new Map<string, { state: "approved" | "changes"; at: number }>();
  for (const review of [...others(facts.reviews)].sort((a, b) => a.at - b.at)) {
    if (review.state !== "commented")
      opinion.set(review.by, { state: review.state, at: review.at });
  }
  const opinions = [...opinion.values()];
  const changes = opinions.filter((each) => each.state === "changes");
  const approvals = opinions.filter((each) => each.state === "approved");
  const approved =
    facts.decision === "approved" ||
    (facts.decision === undefined && approvals.length > 0 && changes.length === 0);
  if (approved) {
    return {
      state: "approved",
      since: local(latest(approvals.map((each) => each.at)) ?? reviewerAt),
    };
  }

  const lastPush = latest(facts.pushes);
  const authorAt = latest([
    ...mine(facts.reviews).map((review) => review.at),
    ...mine(facts.comments).map((comment) => comment.at),
    ...facts.pushes,
  ]);
  const reviewed = new Set(others(facts.reviews).map((review) => review.by));
  const askedAgain = facts.requested.some((login) => reviewed.has(login));
  // The request's own time is unknown: the author's last act, or the review it follows.
  if (askedAgain) {
    return { state: "answered", since: local(Math.max(authorAt ?? reviewerAt, reviewerAt)) };
  }

  const waiting = facts.threads.filter(
    (thread) =>
      !thread.resolved &&
      thread.last !== undefined &&
      thread.last.by !== author &&
      !(thread.outdated && lastPush !== undefined && lastPush > thread.last.at),
  ).length;
  const after = (at: number): boolean => authorAt === undefined || authorAt <= at;
  const unanswered = changes.some((each) => after(each.at));
  const talkedAt = latest(others(facts.comments).map((comment) => comment.at));
  if (waiting > 0 || unanswered || (talkedAt !== undefined && after(talkedAt))) {
    return {
      state: "changes",
      since: local(reviewerAt),
      ...(waiting > 0 ? { open: waiting } : {}),
    };
  }
  // Nothing waits for the author: a reviewer's move — again, once the author has acted.
  return authorAt === undefined
    ? { state: "pending", since: local(facts.created) }
    : { state: "answered", since: local(authorAt) };
}
