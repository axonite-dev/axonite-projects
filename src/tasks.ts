import { asIsoDate, asNumber, linkpathOf, parseDependsOn, RawFrontmatter } from "@/model";
import {
  PullRequest,
  PULL_REQUEST_STATUSES,
  PullRequestReview,
  PullRequestReviewState,
  pullRequestReviewOf,
  PullRequestStatus,
  pullRequestStatusOf,
} from "@/pullRequests";
import { STREAM_STATUS_COLORS, STREAM_STATUS_ICONS, StreamStatus } from "@/settings";

/**
 * Tasks of a stream — the decomposition of a top-level stream into work items, kept as
 * notes in the stream's folder:
 *
 * ```
 * <root>/<PROJECT>/Streams/<YYYY>/<MM>/<STREAM>/Tasks/<TASK>.md   type: task
 * ```
 *
 * A task belongs to the stream whose folder holds it; its `stream` frontmatter link is
 * there for Obsidian (backlinks, Dataview), not for the plugin. There are no subtasks:
 * one level plus `depends_on` arrows between the tasks of the same stream. A task with
 * a `tracker_id` is a tracker's (Jira) task, one without it is local — a draft of the
 * decomposition or a task that stays outside the tracker (see docs/tasks.md, Задачи
 * 18–22). The tracker owns the status and the assignee of a linked task, so those are
 * not edited locally.
 */

/**
 * A task's five statuses; `canceled` is left out of the forecast. Keys, icons and
 * colours follow the stream's statuses wherever the two mean the same thing — `todo`
 * looks like a stream's `backlog`, `in_progress` like `active`, `done` and `canceled`
 * like their namesakes; only `review` is a task's own. A stream's `paused` / `blocked`
 * have no task status: a blocked task is a flag, drawn like the stream status.
 */
export const TASK_STATUSES = ["todo", "in_progress", "review", "done", "canceled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** The stream status each task status shares its look with; `review` has none. */
const STREAM_LOOK: Record<Exclude<TaskStatus, "review">, StreamStatus> = {
  todo: "backlog",
  in_progress: "active",
  done: "done",
  canceled: "canceled",
};

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  todo: "Новая",
  in_progress: "В работе",
  review: "На ревью",
  done: "Завершена",
  canceled: "Отменена",
};

export const TASK_STATUS_ICONS: Record<TaskStatus, string> = {
  todo: STREAM_STATUS_ICONS[STREAM_LOOK.todo],
  in_progress: STREAM_STATUS_ICONS[STREAM_LOOK.in_progress],
  review: "eye",
  done: STREAM_STATUS_ICONS[STREAM_LOOK.done],
  canceled: STREAM_STATUS_ICONS[STREAM_LOOK.canceled],
};

export const TASK_STATUS_COLORS: Record<TaskStatus, string> = {
  todo: STREAM_STATUS_COLORS[STREAM_LOOK.todo],
  in_progress: STREAM_STATUS_COLORS[STREAM_LOOK.in_progress],
  review: "var(--color-purple)",
  done: STREAM_STATUS_COLORS[STREAM_LOOK.done],
  canceled: STREAM_STATUS_COLORS[STREAM_LOOK.canceled],
};

/**
 * Local marks of a task: a draft, a task that wants attention, a blocked one, one left
 * out of the stream's scope. Not statuses.
 */
export const TASK_FLAGS = ["draft", "attention", "blocked", "out_of_scope"] as const;
export type TaskFlag = (typeof TASK_FLAGS)[number];

export const TASK_FLAG_LABELS: Record<TaskFlag, string> = {
  draft: "Черновик",
  attention: "Требует внимания",
  blocked: "Заблокирована",
  out_of_scope: "Вне стрима",
};

export const TASK_FLAG_ICONS: Record<TaskFlag, string> = {
  draft: "pencil-line",
  attention: "circle-alert",
  blocked: STREAM_STATUS_ICONS.blocked,
  out_of_scope: "circle-slash",
};

export const TASK_FLAG_COLORS: Record<TaskFlag, string> = {
  draft: "var(--text-muted)",
  attention: "var(--color-orange)",
  blocked: STREAM_STATUS_COLORS.blocked,
  out_of_scope: "var(--text-faint)",
};

/**
 * Whether the task counts towards its stream: one flagged `out_of_scope` (an epic's
 * issue the stream does not need) or another team's (`otherTeam`, see
 * `foreignTasks.ts`) stays on the board but is left out of the burndown, the stream's
 * health and what the sprint plan says the stream takes and needs.
 */
export function inStreamScope(task: StreamTask): boolean {
  return !task.flags.includes("out_of_scope") && task.otherTeam === undefined;
}

/** A task note of a stream. */
export interface StreamTask {
  /** Vault path of the task note — the task's identity. */
  path: string;
  /** `title`, falling back to the note's basename. */
  title: string;
  status: TaskStatus;
  /** `estimate`: story points. */
  estimate?: number;
  /** Raw linkpath of the `assignee` link (a person of the project). */
  assignee?: string;
  /** Vault path of the person note `assignee` resolves to. Filled by the repository. */
  assigneePath: string | null;
  /** Raw linkpaths of `depends_on` (tasks of the same stream). */
  dependsOn: string[];
  /** Vault paths `depends_on` resolves to among the stream's tasks. Filled by the repository. */
  dependsOnPaths: string[];
  /** `depends_on` entries that resolve to no task of the stream — kept on rewrite. */
  danglingDependsOn: string[];
  /** Raw linkpaths of `local_depends_on`: the links of `depends_on` kept here, never sent to the tracker. */
  localDependsOn: string[];
  /**
   * Vault paths `local_depends_on` resolves to — only those also in
   * {@link dependsOnPaths}. A link between two tracked tasks the tracker should not
   * have (another team's project, say): not a change to send. Filled by the repository.
   */
  localDependsOnPaths: string[];
  flags: TaskFlag[];
  /** `local_only`: never sent to the tracker. */
  localOnly: boolean;
  /** `created`, `YYYY-MM-DD HH:mm` (or a bare day), for a stable order. */
  created: string;
  /** `tracker_created`: when the tracker's issue was created, `YYYY-MM-DDTHH:mm:ss` (local). */
  trackerCreated?: string;
  /** `started`: when work on the task began, `YYYY-MM-DDTHH:mm:ss` (local); the tracker's for a tracked task. */
  started?: string;
  /** `finished`: when work on the task ended, `YYYY-MM-DDTHH:mm:ss` (local); the tracker's for a tracked task. */
  finished?: string;
  /** `tracker`: which tracker the task comes from (`jira`). */
  tracker?: string;
  /** `tracker_id`: the tracker's stable id — present only on a tracker's task. */
  trackerId?: string;
  /** `tracker_key` (`PAY-123`), shown on the card. */
  trackerKey?: string;
  /** `tracker_url`: the task in the tracker. */
  trackerUrl?: string;
  /** `tracker_status`: the tracker's own status name, for the tooltip. */
  trackerStatus?: string;
  /** `tracker_unmapped`: the tracker's status is missing from its project's status map. */
  trackerUnmapped?: boolean;
  /**
   * `pull_requests`: the task's pull requests — links, or objects with `url`, `title`,
   * `status` (the tracker's for a tracked task).
   */
  pullRequests: PullRequest[];
  /**
   * `tracker_sprint` (the name), `tracker_sprint_id`, `tracker_sprint_start` /
   * `tracker_sprint_end` (`YYYY-MM-DD`): the tracker's sprint the task is in.
   */
  trackerSprint?: TaskSprint;
  /**
   * `plan_sprint`: the sprint the task is planned into locally (a draft, not sent to the
   * tracker) — the raw linkpath of a link to a sprint note, or {@link PLAN_SPRINT_NONE}
   * for «no sprint». Wins over {@link trackerSprint}; see `sprintPlan.ts`.
   */
  planSprint?: string;
  /** Vault path of the note `plan_sprint` resolves to. Filled by the repository. */
  planSprintPath: string | null;
  /**
   * `plan_estimate`: the estimate the sprint plan has set for a tracked task — a draft of
   * a change to send to the tracker (see `trackerChanges` in `sprintPlan.ts`); `null` for
   * {@link PLAN_NONE} (no estimate). Wins over {@link estimate} on the plan screen.
   */
  planEstimate?: number | null;
  /** `plan_assignee`: the assignee the plan has set — a raw linkpath, or {@link PLAN_NONE} (nobody). */
  planAssignee?: string;
  /** Vault path of the person note `plan_assignee` resolves to. Filled by the repository. */
  planAssigneePath?: string | null;
  /** `plan_status`: the status the plan has set for a tracked task. */
  planStatus?: TaskStatus;
  /**
   * A tracked task's title as the tracker had it at the last pull (its base, see
   * `trackerTasks.ts`); the note's `title` differing from it is a change to send. Absent
   * while unknown. Filled by the repository.
   */
  trackerTitle?: string;
  /**
   * How a tracked task's links to other tracked tasks of the stream differ from the
   * tracker's at the last pull — each a change to send. Filled by the repository.
   */
  trackerLinkChanges?: TrackerLinkChange[];
  /**
   * A tracked task's description where the note's differs from the tracker's at the last
   * pull — a change to send. Filled by the repository.
   */
  trackerDescriptionChange?: TrackerDescriptionChange;
  /**
   * `group`: the name of the visual group the task is in — local, never pulled over nor
   * pushed. The boards keep a group's tasks together and draw a cloud behind them (see
   * {@link gatherGroups}, `taskGroups.ts`).
   */
  group?: string;
  /**
   * `substream`: the raw linkpath of the substream (a stage of the stream) the task is
   * in — local, never pulled over nor pushed. The task stays in its stream's `Tasks/`;
   * the substream's board shows the tasks naming it.
   */
  substream?: string;
  /**
   * Vault path of the substream `substream` resolves to — only a substream of the task's
   * own stream counts, else `null`. Filled by the repository.
   */
  substreamPath: string | null;
  /**
   * Set on another team's task — the feature's work another team does (see
   * `markForeignTasks` in `foreignTasks.ts`). Not a frontmatter field: set by the
   * readers that know the project's teams and the stream's epic.
   */
  otherTeam?: OtherTeam;
}

/** Why a task is another team's: its sprint (another team's), its tracker project (another than the epic's). */
export interface OtherTeam {
  /** The tracker's sprint the task stands in, when it is in one. */
  sprint?: TaskSprint;
  /** The issue's tracker project, when it is another than the stream's epic's. */
  project?: string;
}

/** A description the note and the tracker disagree on, both as Markdown. */
export interface TrackerDescriptionChange {
  /** The tracker's. */
  from: string;
  /** The note's. */
  to: string;
  /** The tracker's was changed too since the note's was edited — sending replaces it. */
  diverged: boolean;
}

/** A link the note and the tracker disagree on: `depends_on` holds it, or no longer does. */
export interface TrackerLinkChange {
  /** The task waited for: its note, tracker id, key and title. */
  path: string;
  id: string;
  key?: string;
  title: string;
  /** `true` — made here, to be made in the tracker; `false` — dropped here. */
  added: boolean;
}

/** The links `paths` with `changes` taken back: the made ones out, the dropped ones in. */
export function withoutLinkChanges(
  paths: readonly string[],
  changes: readonly TrackerLinkChange[],
): string[] {
  const made = new Set(changes.filter((link) => link.added).map((link) => link.path));
  const dropped = changes.filter((link) => !link.added).map((link) => link.path);
  return [...new Set([...paths.filter((path) => !made.has(path)), ...dropped])];
}

/** `task` with the estimate the plan has set (`plan_estimate`), when it has one. */
export function withPlannedEstimate(task: StreamTask): StreamTask {
  return task.planEstimate === undefined
    ? task
    : { ...task, estimate: task.planEstimate ?? undefined };
}

/** `plan_*: none` — the plan says «nothing» (no sprint, nobody, no estimate), whatever the tracker says. */
export const PLAN_NONE = "none";
/** The frontmatter fields of the sprint plan's drafts (`plan_*`). */
export const PLAN_FIELDS = [
  "plan_sprint",
  "plan_estimate",
  "plan_assignee",
  "plan_status",
] as const;
/** `plan_sprint: none` — the task is planned into no sprint, whatever the tracker says. */
export const PLAN_SPRINT_NONE = PLAN_NONE;

/** A tracker's sprint as a task note keeps it. */
export interface TaskSprint {
  id: string;
  name: string;
  start?: string;
  end?: string;
  /** `tracker_sprint_board`: the board the sprint was made on (Jira's `boardId`), when known. */
  board?: string;
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** A raw `status`: one of {@link TASK_STATUSES}, or the British `cancelled` an earlier version wrote. */
function parseTaskStatus(value: unknown): TaskStatus {
  if (value === "cancelled") return "canceled";
  return isTaskStatus(value) ? value : "todo";
}

function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && (TASK_STATUSES as readonly string[]).includes(value);
}

/** `flags` as a list (a scalar is one flag); unknown and repeated entries dropped, in canonical order. */
export function parseTaskFlags(value: unknown): TaskFlag[] {
  const items = Array.isArray(value) ? value : [value];
  const raw = new Set(items.map((item) => asTrimmedString(item)?.toLowerCase()));
  return TASK_FLAGS.filter((flag) => raw.has(flag));
}

/** `true` for a YAML truthy `local_only` (`true`, `yes`, `1`). */
function asFlag(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  return typeof value === "string" && /^(true|yes|1)$/i.test(value.trim());
}

/** Parses a task note (`type: task`); `null` for anything else. Links are resolved by the repository. */
export function parseTaskFrontmatter(
  fm: RawFrontmatter | undefined,
  path: string,
  basename: string,
): StreamTask | null {
  if (!fm || fm.type !== "task") return null;
  const estimate = asNumber(fm.estimate);
  const assignee = asTrimmedString(fm.assignee);
  const created = asTrimmedString(fm.created) ?? asIsoDate(fm.created) ?? "";
  return {
    path,
    title: asTrimmedString(fm.title) ?? basename,
    status: parseTaskStatus(fm.status),
    estimate: estimate !== undefined && estimate >= 0 ? estimate : undefined,
    assignee: assignee === undefined ? undefined : linkpathOf(assignee) || undefined,
    assigneePath: null,
    dependsOn: parseDependsOn(fm.depends_on),
    dependsOnPaths: [],
    danglingDependsOn: [],
    localDependsOn: parseDependsOn(fm.local_depends_on),
    localDependsOnPaths: [],
    flags: parseTaskFlags(fm.flags),
    localOnly: asFlag(fm.local_only),
    created,
    trackerCreated: asTrimmedString(fm.tracker_created) ?? asIsoDate(fm.tracker_created),
    started: asTrimmedString(fm.started) ?? asIsoDate(fm.started),
    finished: asTrimmedString(fm.finished) ?? asIsoDate(fm.finished),
    tracker: asTrimmedString(fm.tracker)?.toLowerCase(),
    trackerId: asTrimmedString(fm.tracker_id),
    trackerKey: asTrimmedString(fm.tracker_key),
    trackerUrl: asTrimmedString(fm.tracker_url),
    trackerStatus: asTrimmedString(fm.tracker_status),
    trackerUnmapped: asFlag(fm.tracker_unmapped) || undefined,
    pullRequests: parsePullRequests(fm.pull_requests),
    trackerSprint: parseTaskSprint(fm),
    planSprint: parsePlanSprint(fm.plan_sprint),
    planSprintPath: null,
    planEstimate: parsePlanEstimate(fm.plan_estimate),
    planAssignee: parsePlanSprint(fm.plan_assignee),
    planAssigneePath: null,
    planStatus:
      fm.plan_status === undefined || fm.plan_status === null
        ? undefined
        : fm.plan_status === "cancelled" || isTaskStatus(fm.plan_status)
          ? parseTaskStatus(fm.plan_status)
          : undefined,
    group: asTrimmedString(fm.group),
    substream: linkpathOf(asTrimmedString(fm.substream) ?? "") || undefined,
    substreamPath: null,
  };
}

/** `plan_estimate`: a number, `null` for {@link PLAN_NONE}; `undefined` when absent or unreadable. */
function parsePlanEstimate(value: unknown): number | null | undefined {
  if (typeof value === "string" && value.trim().toLowerCase() === PLAN_NONE) return null;
  const number = asNumber(value);
  return number !== undefined && number >= 0 ? number : undefined;
}

/** `plan_sprint` / `plan_assignee` as a linkpath, or {@link PLAN_NONE}; `undefined` when absent. */
function parsePlanSprint(value: unknown): string | undefined {
  const text = asTrimmedString(value);
  if (text === undefined) return undefined;
  if (text.toLowerCase() === PLAN_SPRINT_NONE) return PLAN_SPRINT_NONE;
  return linkpathOf(text) || undefined;
}

/** The `tracker_sprint*` fields; `undefined` without a name. */
function parseTaskSprint(fm: RawFrontmatter): TaskSprint | undefined {
  const name = asTrimmedString(fm.tracker_sprint);
  if (name === undefined) return undefined;
  return {
    id: asTrimmedString(fm.tracker_sprint_id) ?? name,
    name,
    start: asIsoDate(fm.tracker_sprint_start),
    end: asIsoDate(fm.tracker_sprint_end),
    board: asTrimmedString(fm.tracker_sprint_board),
  };
}

export { PULL_REQUEST_STATUSES, pullRequestStatusOf };
export type { PullRequest, PullRequestReview, PullRequestReviewState, PullRequestStatus };

/** Whose move a review state is, as the card's mark tells it. */
export const PULL_REQUEST_REVIEW_LABELS: Record<PullRequestReviewState, string> = {
  pending: "Ждёт ревью",
  changes: "Замечания — ход автора",
  answered: "Автор ответил — ход ревьюера",
  approved: "Одобрен",
};

export const PULL_REQUEST_REVIEW_ICONS: Record<PullRequestReviewState, string> = {
  pending: "eye",
  changes: "message-square-warning",
  answered: "message-square-reply",
  approved: "check",
};

/** The author's move in orange, the reviewers' in blue, an approval in the done colour. */
export const PULL_REQUEST_REVIEW_COLORS: Record<PullRequestReviewState, string> = {
  pending: "var(--text-muted)",
  changes: "var(--color-orange)",
  answered: "var(--color-blue)",
  approved: TASK_STATUS_COLORS.done,
};

/**
 * A pull request's review in words: whose move, the threads waiting and how long it
 * has been so (`now` for the age).
 */
export function pullRequestReviewText(review: PullRequestReview, now = Date.now()): string {
  let text = PULL_REQUEST_REVIEW_LABELS[review.state];
  if (review.open) text += `, тредов без ответа: ${review.open}`;
  const since = review.since ? Date.parse(review.since) : NaN;
  if (Number.isFinite(since)) text += ` · ${ageText(now - since)}`;
  return text;
}

/** A span of time as «5 мин», «3 ч», «2 д». */
function ageText(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} мин`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ч`;
  return `${Math.round(hours / 24)} д`;
}

/**
 * The review the card's mark shows: of the open pull requests' reviews, the one asking
 * for a move first — the author's, then the reviewers' after an answer, a waiting one,
 * an approval.
 */
export function leadingReview(prs: readonly PullRequest[]): PullRequestReview | undefined {
  const order: PullRequestReviewState[] = ["changes", "answered", "pending", "approved"];
  return prs
    .filter((pr) => pr.status !== "merged" && pr.status !== "declined")
    .flatMap((pr) => pr.review ?? [])
    .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))[0];
}

export const PULL_REQUEST_STATUS_LABELS: Record<PullRequestStatus, string> = {
  draft: "Черновик",
  open: "Открыт",
  merged: "Влит",
  declined: "Закрыт",
};

export const PULL_REQUEST_STATUS_ICONS: Record<PullRequestStatus, string> = {
  draft: "git-pull-request-draft",
  open: "git-pull-request",
  merged: "git-merge",
  declined: "git-pull-request-closed",
};

/** The task statuses' colours: a draft as a new task, an open PR as one on review. */
export const PULL_REQUEST_STATUS_COLORS: Record<PullRequestStatus, string> = {
  draft: TASK_STATUS_COLORS.todo,
  open: TASK_STATUS_COLORS.review,
  merged: TASK_STATUS_COLORS.done,
  declined: TASK_STATUS_COLORS.canceled,
};

/** How long a pull request's title may be in the menu before it is cut with an ellipsis. */
export const PULL_REQUEST_TITLE_MAX = 40;

/**
 * `pull_requests` as a list of pull requests: each item a web link, or an object with
 * `url`, `title` and `status` (a scalar is one item); anything else and repeats dropped.
 */
export function parsePullRequests(value: unknown): PullRequest[] {
  const items = Array.isArray(value) ? value : [value];
  const result: PullRequest[] = [];
  for (const item of items) {
    const fields: Record<string, unknown> =
      item !== null && typeof item === "object" && !Array.isArray(item)
        ? (item as Record<string, unknown>)
        : { url: item };
    const url = asTrimmedString(fields.url);
    if (!url || !/^https?:\/\//i.test(url) || result.some((pr) => pr.url === url)) continue;
    const pr: PullRequest = { url };
    const title = asTrimmedString(fields.title);
    if (title) pr.title = title;
    const status = pullRequestStatusOf(fields.status);
    if (status) pr.status = status;
    const review = pullRequestReviewOf(fields.review);
    if (review) {
      pr.review = { state: review };
      const since = asTrimmedString(fields.review_since);
      if (since) pr.review.since = since;
      const open = Number(fields.review_open);
      if (Number.isInteger(open) && open > 0) pr.review.open = open;
    }
    result.push(pr);
  }
  return result;
}

/**
 * Pull requests as `pull_requests` is written: objects with only the fields known — the
 * review as `review`, `review_since` and `review_open`.
 */
export function serializePullRequests(
  prs: readonly PullRequest[],
): Record<string, string | number>[] {
  return prs.map((pr) => ({
    url: pr.url,
    ...(pr.title ? { title: pr.title } : {}),
    ...(pr.status ? { status: pr.status } : {}),
    ...(pr.review ? { review: pr.review.state } : {}),
    ...(pr.review?.since ? { review_since: pr.review.since } : {}),
    ...(pr.review?.open ? { review_open: pr.review.open } : {}),
  }));
}

/**
 * The tracker's fresh `prs` with the reviews `before` held for them: a review belongs
 * to the code host's sync, so the tracker's pull keeps it — while the PR stays open.
 */
export function keepReviews(
  prs: readonly PullRequest[],
  before: readonly PullRequest[],
): PullRequest[] {
  return prs.map((pr) => {
    const review = before.find((each) => each.url === pr.url)?.review;
    const open = pr.status !== "merged" && pr.status !== "declined";
    return review && open ? { ...pr, review } : pr;
  });
}

/**
 * The pull request whose state stands for the task's on the card: an open one first,
 * then a draft, a merged one, a declined one, one of unknown state.
 */
export function leadingPullRequest(prs: readonly PullRequest[]): PullRequest | undefined {
  const rank = (pr: PullRequest): number =>
    pr.status === undefined
      ? PULL_REQUEST_STATUSES.length
      : ["open", "draft", "merged", "declined"].indexOf(pr.status);
  return [...prs].sort((a, b) => rank(a) - rank(b))[0];
}

/** A title cut to `max` characters, the cut marked with an ellipsis. */
export function shortTitle(title: string, max = PULL_REQUEST_TITLE_MAX): string {
  const text = title.replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/**
 * A pull request's short name from its link: `repo #12` for GitHub and Bitbucket,
 * `repo !12` for a GitLab merge request, else the link without its scheme.
 */
export function pullRequestLabel(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const parts = parsed.pathname.split("/").filter((part) => part.length > 0);
  const mr = parts.indexOf("merge_requests");
  if (mr >= 1 && parts[mr + 1]) {
    const repo = parts[mr - 1] === "-" ? parts[mr - 2] : parts[mr - 1];
    if (repo) return `${repo} !${parts[mr + 1]}`;
  }
  const pull = parts.findIndex((part) => part === "pull" || part === "pull-requests");
  if (pull >= 1 && parts[pull + 1]) return `${parts[pull - 1]} #${parts[pull + 1]}`;
  return `${parsed.host}${parsed.pathname}`.replace(/\/$/, "");
}

/** The optional fields a new local task note may start with (links already as `[[…]]`). */
export interface NewTaskFields {
  estimate?: number;
  /** `[[…]]` link to the assignee's person note. */
  assignee?: string;
  /** `[[…]]` links to the tasks it waits for. */
  dependsOn?: readonly string[];
  /** The `## Описание` section's text. */
  description?: string;
  /** `[[…]]` link to the substream (the stage) the task is in. */
  substream?: string;
}

/** Serializes a new local task note: flat frontmatter and the description heading. */
export function serializeTaskNote(
  title: string,
  streamLink: string,
  created: string,
  flags: readonly TaskFlag[],
  fields: NewTaskFields = {},
): string {
  const dependsOn = fields.dependsOn ?? [];
  const description = fields.description?.trim() ?? "";
  return [
    "---",
    "type: task",
    `stream: ${JSON.stringify(streamLink)}`,
    `title: ${JSON.stringify(title)}`,
    "status: todo",
    ...(fields.estimate !== undefined ? [`estimate: ${fields.estimate}`] : []),
    ...(fields.assignee !== undefined ? [`assignee: ${JSON.stringify(fields.assignee)}`] : []),
    ...(dependsOn.length > 0
      ? ["depends_on:", ...dependsOn.map((link) => `  - ${JSON.stringify(link)}`)]
      : []),
    ...(flags.length > 0 ? ["flags:", ...flags.map((flag) => `  - ${flag}`)] : []),
    ...(fields.substream !== undefined ? [`substream: ${JSON.stringify(fields.substream)}`] : []),
    `created: ${created}`,
    "---",
    "",
    "## Описание",
    "",
    ...(description.length > 0 ? [description, ""] : []),
  ].join("\n");
}

/**
 * A local task's work window after its status became `status` at `now`, as the tracker
 * reads it: work begins with the first status past `todo` (`started` is kept from then
 * on) and ends with the last move to `done` / `canceled` — `finished` goes while the
 * task is not closed.
 */
export function localWorkWindow(
  status: string,
  started: unknown,
  finished: unknown,
  now: string,
): { started?: unknown; finished?: unknown } {
  const has = (value: unknown): boolean =>
    value !== undefined && value !== null && String(value).trim().length > 0;
  const closed = status === "done" || status === "canceled" || status === "cancelled";
  return {
    started: has(started) ? started : status === "todo" ? undefined : now,
    finished: !closed ? undefined : has(finished) ? finished : now,
  };
}

/** `true` while the tracker owns the task's status and assignee. */
export function isTrackerTask(task: StreamTask): boolean {
  return task.trackerId !== undefined;
}

/** Story points as shown on a card: `3`, `0.5`, `1,5` is never written back. */
export function formatEstimate(estimate: number): string {
  return Number.isInteger(estimate) ? String(estimate) : String(Math.round(estimate * 100) / 100);
}

/** A `depends_on` link between two tasks of a stream: `to` waits for `from`. */
export interface TaskLink {
  from: string;
  to: string;
}

/**
 * The tasks screen's grid goes down by even **steps**: a card takes {@link CARD_STEPS} of
 * them and the gap under it one more, so a card may stand between two rows of others — in
 * the very middle of the two tasks waiting for it. Odd, so that the middle of a card is the
 * middle of a step too (the arrows run along those) and the middle of two cards one right
 * under another is a step of the grid. A task's row is the step its card starts at.
 */
export const CARD_STEPS = 3;

/** From a card to the one right under it, in steps. */
export const ROW_PITCH = CARD_STEPS + 1;

/**
 * The empty steps kept between a visual group's rectangle and what stands above or below
 * it, besides the gap under a card: groups never touch each other or other tasks.
 */
export const GROUP_SPACE = 1;

/**
 * How much higher than its longest column stacked tight a visual group's rectangle may
 * be, in steps: up to a card, so that a task may stand at the middle of its links in a
 * full column too.
 */
export const GROUP_SLACK = ROW_PITCH;

/**
 * Where the tasks stand on the board — a grid: columns are abstract time slots, left to
 * right, rows go top to bottom — the steps of the tasks screen ({@link ROW_PITCH} from a
 * card to the next one), or, on a board with one task per row, the rows themselves.
 */
export interface TaskPlacement {
  /** Each task's slot (column). */
  slotOf: Map<string, number>;
  /** Each task's row. */
  rowOf: Map<string, number>;
  /** The task starting in each cell, by {@link cellKey}. */
  cells: Map<string, string>;
  /** Slots up to the rightmost occupied one. */
  columnCount: number;
  /** Rows down to the lowest card's end, the gap under it included. */
  rowCount: number;
  /** Every link between two tasks of the stream. */
  links: TaskLink[];
  /** The links the board breaks: the waiting task stands in the predecessor's slot or left of it. */
  conflicts: TaskLink[];
}

/** The key of a link in sets: `from` and `to` joined by a newline (no path holds one). */
export function taskLinkKey(link: TaskLink): string {
  return `${link.from}\n${link.to}`;
}

/** The key of a grid cell in maps. */
export function cellKey(slot: number, row: number): string {
  return `${slot}:${row}`;
}

/**
 * Where a task was put by hand on the tasks screen: its `slot` (column) when it was
 * dragged into one, and its `row` (a step of the grid, see {@link CARD_STEPS}).
 */
export interface TaskPosition {
  slot?: number;
  row?: number;
}

function validIndex(value: number | undefined): number | undefined {
  return value !== undefined && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Places the tasks on the grid. A task **pinned** to a slot (dragged there by hand)
 * stands exactly in it; any other one stands one slot right of the farthest of its
 * predecessors — the first slot when it waits for nothing — so it follows them when
 * they move. A pinned task may thus stand where its dependencies do not allow it: such
 * links are reported as `conflicts`, drawn, not repaired. A cycle (only a hand edit
 * makes one) does not hang the placement: its unpinned tasks go after everything else.
 *
 * In its slot a task takes its stored `row`; when another task is in its way (two tasks
 * drifted into one column) it moves down to the next free place. A task with no row takes
 * the first free place from the top, the tasks of a column in the order of their
 * predecessors' mean row, then `created`, then the title. `pitch` — how many rows a card
 * takes with the gap under it: 1 on a board of whole rows.
 */
export function placeTasks(
  tasks: readonly StreamTask[],
  positions: ReadonlyMap<string, TaskPosition> = new Map(),
  pitch = ROW_PITCH,
): TaskPlacement {
  const byPath = new Map(tasks.map((task) => [task.path, task]));
  const preds = (task: StreamTask): StreamTask[] =>
    task.dependsOnPaths
      .map((path) => byPath.get(path))
      .filter((pred): pred is StreamTask => pred !== undefined && pred !== task);
  const pin = (task: StreamTask): number | undefined => validIndex(positions.get(task.path)?.slot);

  // Kahn's order: a task is placed once all its predecessors are.
  const slotOf = new Map<string, number>();
  const indegree = new Map(tasks.map((task) => [task.path, preds(task).length]));
  const successors = new Map<string, StreamTask[]>();
  for (const task of tasks) {
    for (const pred of preds(task)) {
      const list = successors.get(pred.path) ?? [];
      list.push(task);
      successors.set(pred.path, list);
    }
  }
  const queue = tasks.filter((task) => indegree.get(task.path) === 0);
  for (let i = 0; i < queue.length; i++) {
    const task = queue[i];
    const after = Math.max(-1, ...preds(task).map((pred) => slotOf.get(pred.path) ?? -1));
    slotOf.set(task.path, pin(task) ?? after + 1);
    for (const next of successors.get(task.path) ?? []) {
      const left = (indegree.get(next.path) ?? 0) - 1;
      indegree.set(next.path, left);
      if (left === 0) queue.push(next);
    }
  }
  const deepest = Math.max(-1, ...slotOf.values());
  for (const task of tasks) {
    if (!slotOf.has(task.path)) slotOf.set(task.path, pin(task) ?? deepest + 1);
  }

  const links: TaskLink[] = tasks.flatMap((task) =>
    preds(task).map((pred) => ({ from: pred.path, to: task.path })),
  );
  const conflicts = links.filter(
    (link) => (slotOf.get(link.to) ?? 0) <= (slotOf.get(link.from) ?? 0),
  );

  const columns: StreamTask[][] = [];
  for (const task of tasks) {
    const index = slotOf.get(task.path) ?? 0;
    while (columns.length <= index) columns.push([]);
    columns[index].push(task);
  }
  const byCreated = (a: StreamTask, b: StreamTask): number =>
    a.created.localeCompare(b.created) || a.title.localeCompare(b.title);
  const rowOf = new Map<string, number>();
  const cells = new Map<string, string>();
  const take = (task: StreamTask, slot: number, from: number): void => {
    const row = freeRow(cells, slot, from, pitch);
    cells.set(cellKey(slot, row), task.path);
    rowOf.set(task.path, row);
  };
  columns.forEach((column, slot) => {
    const stored = (task: StreamTask): number | undefined =>
      validIndex(positions.get(task.path)?.row);
    const placed = column
      .filter((task) => stored(task) !== undefined)
      .sort((a, b) => (stored(a) ?? 0) - (stored(b) ?? 0) || byCreated(a, b));
    for (const task of placed) take(task, slot, stored(task) ?? 0);
    const weight = (task: StreamTask): number => {
      const rows = preds(task)
        .map((pred) => rowOf.get(pred.path))
        .filter((value): value is number => value !== undefined);
      return rows.length === 0 ? Infinity : rows.reduce((a, b) => a + b, 0) / rows.length;
    };
    const rest = column
      .filter((task) => stored(task) === undefined)
      .map((task) => ({ task, weight: weight(task) }))
      .sort((a, b) =>
        a.weight !== b.weight
          ? a.weight === Infinity
            ? 1
            : b.weight === Infinity
              ? -1
              : a.weight - b.weight
          : byCreated(a.task, b.task),
      );
    for (const { task } of rest) take(task, slot, 0);
  });

  return {
    slotOf,
    rowOf,
    cells,
    columnCount: columns.length,
    rowCount: rowCountOf(rowOf, pitch),
    links,
    conflicts,
  };
}

/** Whether a card starting at (`slot`, `row`) would touch none of the cards in `cells`. */
export function isFree(
  cells: Pick<ReadonlyMap<string, string>, "has">,
  slot: number,
  row: number,
  pitch = ROW_PITCH,
): boolean {
  for (let near = row - pitch + 1; near < row + pitch; near++) {
    if (cells.has(cellKey(slot, near))) return false;
  }
  return true;
}

/** The first row from `row` down a card may start at in `slot`. */
export function freeRow(
  cells: Pick<ReadonlyMap<string, string>, "has">,
  slot: number,
  row: number,
  pitch = ROW_PITCH,
): number {
  let free = row;
  while (!isFree(cells, slot, free, pitch)) free++;
  return free;
}

function rowCountOf(rowOf: ReadonlyMap<string, number>, pitch: number): number {
  return Math.max(0, ...[...rowOf.values()].map((row) => row + pitch));
}

/**
 * The stored positions for a board of whole rows (the sprint plan's lanes): the row a
 * task's step is nearest to. Tasks of one column, a card apart at least, keep apart.
 */
export function wholeRowPositions(
  positions: ReadonlyMap<string, TaskPosition>,
): Map<string, TaskPosition> {
  return new Map(
    [...positions].map(([path, position]) => [
      path,
      position.row === undefined
        ? position
        : { ...position, row: Math.round(position.row / ROW_PITCH) },
    ]),
  );
}

// --- Groups -----------------------------------------------------------------------------

/** A task's cell on a grid. */
export interface TaskCell {
  slot: number;
  row: number;
}

/**
 * The rectangle of cells a visual group takes: the columns `first`…`last`, `height` rows —
 * the gap under its last card included.
 */
export interface GroupBlock {
  top: number;
  height: number;
  first: number;
  last: number;
  /** Where each of the group's tasks stands in it: rows below `top`. */
  offsets: Map<string, number>;
}

/**
 * Whether a group's column may stand at these rows (top to bottom): one card under
 * another, any gap left between two of them under a card and all of them within the
 * group's slack. Always stacked tight on a board of whole rows.
 */
export function isGroupColumn(rows: readonly number[], pitch = ROW_PITCH): boolean {
  const spare = rows.slice(1).map((row, i) => row - rows[i] - pitch);
  const slack = pitch === ROW_PITCH ? GROUP_SLACK : 0;
  return spare.every((gap) => gap >= 0 && gap < pitch) && spare.reduce((a, b) => a + b, 0) <= slack;
}

/**
 * The groups' rectangles: from a group's leftmost column to its rightmost one, as high as
 * its longest column (from that column's top row, the topmost of the equally long) — and
 * up to {@link GROUP_SLACK} higher where the columns stand shifted against each other or
 * leave gaps between their cards ({@link isGroupColumn}; a looser one is stacked tight). A
 * column that does not fit in that is moved into the rectangle of the others.
 */
export function groupBlocks(
  cells: ReadonlyMap<string, TaskCell>,
  groupOf: (path: string) => string | undefined,
  pitch = ROW_PITCH,
): Map<string, GroupBlock> {
  const columns = new Map<string, Map<number, { path: string; row: number }[]>>();
  for (const [path, { slot, row }] of cells) {
    const group = groupOf(path);
    if (group === undefined) continue;
    const bySlot = columns.get(group) ?? new Map<number, { path: string; row: number }[]>();
    columns.set(group, bySlot);
    bySlot.set(slot, [...(bySlot.get(slot) ?? []), { path, row }]);
  }
  const slack = pitch === ROW_PITCH ? GROUP_SLACK : 0;
  const out = new Map<string, GroupBlock>();
  for (const [group, bySlot] of columns) {
    const most = Math.max(...[...bySlot.values()].map((column) => column.length));
    const runs = [...bySlot].map(([slot, column]) => {
      column.sort((a, b) => a.row - b.row || a.path.localeCompare(b.path));
      let rows = column.map(({ row }) => row);
      if (!isGroupColumn(rows, pitch)) {
        // Stacked tight: the longest column from its top, a shorter one round its middle.
        const mean = rows.reduce((a, b) => a + b, 0) / rows.length;
        const start =
          rows.length === most ? rows[0] : Math.round(mean - ((rows.length - 1) * pitch) / 2);
        rows = rows.map((_, i) => start + i * pitch);
      }
      return { slot, paths: column.map(({ path }) => path), rows };
    });
    runs.sort((a, b) => b.rows.length - a.rows.length || a.rows[0] - b.rows[0] || a.slot - b.slot);
    // The longest column first, then every other one the rectangle may grow to.
    let top = runs[0].rows[0];
    let end = runs[0].rows[most - 1] + pitch;
    for (const { rows } of runs) {
      const from = Math.min(top, rows[0]);
      const to = Math.max(end, rows[rows.length - 1] + pitch);
      if (to - from <= most * pitch + slack) [top, end] = [from, to];
    }
    const offsets = new Map<string, number>();
    for (const { paths, rows } of runs) {
      const span = rows[rows.length - 1] + pitch - rows[0];
      const fits = span <= end - top;
      const height = fits ? span : rows.length * pitch;
      const start = Math.min(Math.max(rows[0] - top, 0), end - top - height);
      paths.forEach((path, i) => offsets.set(path, start + (fits ? rows[i] - rows[0] : i * pitch)));
    }
    out.set(group, {
      top,
      height: end - top,
      first: Math.min(...bySlot.keys()),
      last: Math.max(...bySlot.keys()),
      offsets,
    });
  }
  return out;
}

/**
 * The rows that keep every group's tasks in one rectangle of its own (`groupOf`: a task's
 * group, none for a task in no group; {@link groupBlocks}): in each column a group's tasks
 * stand one under another, the rectangle as high as the longest column — a little higher
 * where the tasks' own rows ask for it — and every column keeping to its rows within it, so
 * a task the rest of its group waits for stays at their middle. Nothing else stands in the
 * rectangle, the columns between the group's own included: the tasks in the way — and the
 * groups below — move down as far as they must, those above staying. Columns never change, so neither do the conflicts. The
 * order inside a group's column is the rows' order. Between a rectangle and what stands
 * above or below it {@link GROUP_SPACE} is left. Without groups the cells come back as
 * they were. `pitch` as in {@link placeTasks}; on a board of whole rows the space is the
 * drawing's (`groupRowShifts`).
 */
export function gatherGroups(
  cells: ReadonlyMap<string, TaskCell>,
  groupOf: (path: string) => string | undefined,
  pitch = ROW_PITCH,
): Map<string, TaskCell> {
  const out = new Map<string, TaskCell>();
  for (const [path, cell] of cells) out.set(path, { ...cell });
  const blocks = groupBlocks(cells, groupOf, pitch);
  if (blocks.size === 0) return out;
  const space = pitch === ROW_PITCH ? GROUP_SPACE : 0;

  const rowOf = (path: string): number => cells.get(path)?.row ?? 0;
  const columns = new Map<number, { loose: string[]; runs: Map<string, string[]> }>();
  const sorted = [...cells.keys()].sort((a, b) => rowOf(a) - rowOf(b) || a.localeCompare(b));
  for (const path of sorted) {
    const slot = cells.get(path)?.slot ?? 0;
    const column = columns.get(slot) ?? { loose: [], runs: new Map<string, string[]>() };
    columns.set(slot, column);
    const group = groupOf(path);
    if (group === undefined) column.loose.push(path);
    else column.runs.set(group, [...(column.runs.get(group) ?? []), path]);
  }
  // Groups sharing a column stand in the same order in each.
  const order = [...blocks].sort(([a, x], [b, y]) => x.top - y.top || a.localeCompare(b));

  // A rectangle pushed down in one column goes down in all of them: repeated until none
  // moves (they only go down, and no further than the tasks above them reach).
  for (let pushed = true; pushed; ) {
    pushed = false;
    for (const [slot, { loose, runs }] of columns) {
      const items: { want: number; block?: GroupBlock; group?: string; path?: string }[] = [];
      let free = 0;
      for (const [group, block] of order) {
        if (slot < block.first || slot > block.last) continue;
        const want = Math.max(free, block.top);
        items.push({ want, block, group });
        free = want + block.height + space;
      }
      if (items.length === 0) continue;
      // On one row a group goes first (the sort is stable).
      for (const path of loose) items.push({ want: rowOf(path), path });
      items.sort((a, b) => a.want - b.want);
      let cursor = 0;
      let above: (typeof items)[number] | undefined;
      for (const item of items) {
        const { want, block, group, path } = item;
        const start = Math.max(cursor + (above && (above.block || block) ? space : 0), want);
        cursor = start + (block?.height ?? pitch);
        above = item;
        if (path !== undefined) {
          const cell = out.get(path);
          if (cell) cell.row = start;
        }
        if (!block) continue;
        if (start > block.top) {
          block.top = start;
          pushed = true;
        }
        const run = runs.get(group ?? "") ?? [];
        for (const member of run) {
          const cell = out.get(member);
          if (cell) cell.row = start + (block.offsets.get(member) ?? 0);
        }
      }
    }
  }
  return out;
}

/** `placement` with its rows gathered by the tasks' groups (see {@link gatherGroups}). */
export function gatherPlacement(
  placement: TaskPlacement,
  tasks: readonly StreamTask[],
  pitch = ROW_PITCH,
): TaskPlacement {
  const groupOf = new Map(
    tasks.flatMap((task) => (task.group !== undefined ? [[task.path, task.group] as const] : [])),
  );
  if (![...placement.slotOf.keys()].some((path) => groupOf.has(path))) return placement;
  const cells = new Map<string, TaskCell>();
  for (const [path, slot] of placement.slotOf) {
    cells.set(path, { slot, row: placement.rowOf.get(path) ?? 0 });
  }
  const gathered = gatherGroups(cells, (path) => groupOf.get(path), pitch);
  const rowOf = new Map<string, number>();
  const byCell = new Map<string, string>();
  for (const [path, cell] of gathered) {
    rowOf.set(path, cell.row);
    byCell.set(cellKey(cell.slot, cell.row), path);
  }
  return {
    ...placement,
    rowOf,
    cells: byCell,
    rowCount: rowCountOf(rowOf, pitch),
  };
}

// --- Projection on sprints ------------------------------------------------------------

/** A group of columns of the sprints' projection: one sprint, or the tasks in none. */
export interface SprintGroup {
  /** The sprint; `null` for the rightmost group — the tasks in no sprint (the future). */
  sprint: TaskSprint | null;
  /** The group's first column. */
  first: number;
  /** How many columns it spans (at least one). */
  span: number;
  /** How many of the tasks are in it. */
  count: number;
}

/** The board laid out by sprints: the placement with its columns regrouped. */
export interface SprintProjection {
  placement: TaskPlacement;
  /** The groups left to right; the last is always the future's. */
  groups: SprintGroup[];
}

/** Sprints in time order: by start (an undated one after the dated), then by id, then name. */
export function compareSprints(a: TaskSprint, b: TaskSprint): number {
  if (a.start !== b.start) {
    if (a.start === undefined) return 1;
    if (b.start === undefined) return -1;
    return a.start.localeCompare(b.start);
  }
  const ia = Number(a.id);
  const ib = Number(b.id);
  if (Number.isFinite(ia) && Number.isFinite(ib) && ia !== ib) return ia - ib;
  return a.id.localeCompare(b.id) || a.name.localeCompare(b.name);
}

/**
 * Projects a placement on the sprints its tasks are in: only the sprints some task is
 * in get columns, in time order, then one group for the tasks in no sprint. Inside a
 * group the columns are the placement's own, in their order, with the ones none of its
 * tasks stands in left out; a task keeps its row and one cell — except a task linked to
 * nothing standing below every other task of its new column: such tasks are lifted to
 * stand right under them, an empty row apart (from the top in a column of their own),
 * since the board put them under rows the projection may have taken elsewhere. Nothing is stored — the
 * projection is a reading of the board, and a link whose waiting task now stands in its
 * predecessor's column or left of it is a conflict as on the board itself; so is one
 * waiting for another team's open task (`otherTeam`) in its sprint or an earlier
 * one, since that task is ready only at its sprint's end.
 */
export function projectOnSprints(
  tasks: readonly StreamTask[],
  placement: TaskPlacement,
): SprintProjection {
  const sprints = new Map<string, TaskSprint>();
  const members = new Map<string | null, StreamTask[]>([[null, []]]);
  for (const task of tasks) {
    if (!placement.slotOf.has(task.path)) continue;
    const sprint = task.trackerSprint ?? null;
    if (sprint && !sprints.has(sprint.id)) sprints.set(sprint.id, sprint);
    const key = sprint?.id ?? null;
    const list = members.get(key) ?? [];
    list.push(task);
    members.set(key, list);
  }
  const order: (TaskSprint | null)[] = [...[...sprints.values()].sort(compareSprints), null];

  const slotOf = new Map<string, number>();
  const groupIndexOf = new Map<string, number>();
  const groups: SprintGroup[] = [];
  let cursor = 0;
  for (const sprint of order) {
    const list = members.get(sprint?.id ?? null) ?? [];
    const slots = [...new Set(list.map((task) => placement.slotOf.get(task.path) ?? 0))].sort(
      (a, b) => a - b,
    );
    const column = new Map(slots.map((slot, i) => [slot, cursor + i]));
    for (const task of list) {
      slotOf.set(task.path, column.get(placement.slotOf.get(task.path) ?? 0) ?? cursor);
    }
    const span = Math.max(1, slots.length);
    for (const task of list) groupIndexOf.set(task.path, groups.length);
    groups.push({ sprint, first: cursor, span, count: list.length });
    cursor += span;
  }

  const rowOf = liftUnlinked(slotOf, placement);
  const cells = new Map<string, string>();
  for (const [path, slot] of slotOf) cells.set(cellKey(slot, rowOf.get(path) ?? 0), path);
  // Another team's open task is ready only at its sprint's end, which falls in the group
  // it stands in: a task of the stream waiting for it stands in a later sprint, or the
  // future.
  const byPath = new Map(tasks.map((task) => [task.path, task]));
  const future = groups.length - 1;
  const waitsTooEarly = (link: TaskLink): boolean => {
    const from = byPath.get(link.from);
    if (!from?.otherTeam || from.status === "done" || from.status === "canceled") return false;
    if (byPath.get(link.to)?.otherTeam) return false;
    const group = groupIndexOf.get(link.to);
    return group !== undefined && group !== future && group <= (groupIndexOf.get(link.from) ?? 0);
  };
  const conflicts = placement.links.filter(
    (link) => (slotOf.get(link.to) ?? 0) <= (slotOf.get(link.from) ?? 0) || waitsTooEarly(link),
  );
  return {
    // The projection moves tasks between columns and rows: a group is gathered anew,
    // and the rows the tasks moved out of leave no hole.
    placement: squeezeRows(
      gatherPlacement(
        {
          slotOf,
          rowOf,
          cells,
          columnCount: cursor,
          rowCount: rowCountOf(rowOf, ROW_PITCH),
          links: placement.links,
          conflicts,
        },
        tasks,
      ),
      ROW_PITCH,
    ),
    groups,
  };
}

/**
 * `placement` with the empty rows above its first task dropped and every longer run of
 * empty rows between tasks cut to `most` — the order and the places of the cards beside
 * each other kept. The projection's rows are the board's, and a task whose column the
 * projection emptied (its neighbours gone to other sprints) would otherwise hang far below
 * the rest.
 */
export function squeezeRows(placement: TaskPlacement, most: number): TaskPlacement {
  const used = [...new Set(placement.rowOf.values())].sort((a, b) => a - b);
  const map = new Map<number, number>();
  /** Where the cards so far end, and how far up the next ones go. */
  let end = 0;
  let shift = 0;
  used.forEach((row, index) => {
    if (row > end) shift += Math.max(0, row - end - (index === 0 ? 0 : most));
    end = Math.max(end, row + ROW_PITCH);
    map.set(row, row - shift);
  });
  if (shift === 0) return placement;
  const rowOf = new Map<string, number>();
  const cells = new Map<string, string>();
  for (const [path, slot] of placement.slotOf) {
    const row = map.get(placement.rowOf.get(path) ?? 0) ?? 0;
    rowOf.set(path, row);
    cells.set(cellKey(slot, row), path);
  }
  return { ...placement, rowOf, cells, rowCount: rowCountOf(rowOf, ROW_PITCH) };
}

/**
 * The projection's rows (see {@link projectOnSprints}): in each projected column, the
 * tasks linked to nothing below the last other task are stacked up under it.
 */
function liftUnlinked(
  slotOf: ReadonlyMap<string, number>,
  placement: TaskPlacement,
): Map<string, number> {
  const rowOf = new Map(placement.rowOf);
  const linked = new Set(placement.links.flatMap((link) => [link.from, link.to]));
  const columns = new Map<number, string[]>();
  for (const [path, slot] of slotOf) {
    const column = columns.get(slot) ?? [];
    column.push(path);
    columns.set(slot, column);
  }
  for (const column of columns.values()) {
    const row = (path: string): number => rowOf.get(path) ?? 0;
    column.sort((a, b) => row(a) - row(b));
    let last = -1;
    column.forEach((path, i) => {
      if (linked.has(path)) last = i;
    });
    const anchor = last === -1 ? undefined : row(column[last]);
    let next = anchor === undefined ? 0 : anchor + 2 * ROW_PITCH;
    for (const path of column.slice(last + 1)) {
      const at = Math.min(row(path), next);
      rowOf.set(path, at);
      next = at + ROW_PITCH;
    }
  }
  return rowOf;
}

/** Where the tasks of a move go: each moved task's target cell. */
export type TaskMoves = ReadonlyMap<string, { slot: number; row: number }>;

/**
 * The cells after the tasks in `moves` are dropped into their target cells: each takes
 * its cell, and the tasks left standing in the way make room — one that stands half a card
 * higher or more goes up, any other one down, each as far as it must and pushing the ones
 * beyond it. When there is no room left over the board's top, the moved task itself stops
 * lower: so a move by a step or two never swaps two tasks. The places the moved tasks
 * leave are free; the rest stay. What a drop writes; a drag shows them with the visual
 * groups gathered ({@link gatherGroups}), as the board draws them after it.
 */
export function cellsAfterMove(
  placement: TaskPlacement,
  moves: TaskMoves,
): Map<string, { slot: number; row: number }> {
  const out = new Map<string, { slot: number; row: number }>();
  const columns = new Map<number, { path: string; row: number; moved: boolean }[]>();
  for (const [path, from] of placement.slotOf) {
    const target = moves.get(path);
    const slot = target?.slot ?? from;
    const row = target?.row ?? placement.rowOf.get(path) ?? 0;
    const column = columns.get(slot) ?? [];
    column.push({ path, row, moved: target !== undefined });
    columns.set(slot, column);
  }
  for (const [slot, column] of columns) {
    if (column.some(({ moved }) => moved)) {
      // A task that stays goes before a moved one from half a card above it.
      const order = ({ row, moved }: (typeof column)[number]): number =>
        moved ? row : row + ROW_PITCH / 2;
      column.sort((a, b) => order(a) - order(b) || Number(a.moved) - Number(b.moved));
      for (let i = column.length - 2; i >= 0; i--) {
        const [task, below] = [column[i], column[i + 1]];
        // Only what stands above a moved task goes up.
        if (!task.moved && column.slice(i + 1).some(({ moved }) => moved)) {
          task.row = Math.max(0, Math.min(task.row, below.row - ROW_PITCH));
        }
      }
      let free = 0;
      for (const task of column) {
        task.row = Math.max(task.row, free);
        free = task.row + ROW_PITCH;
      }
    }
    for (const { path, row } of column) out.set(path, { slot, row });
  }
  return out;
}

/** {@link cellsAfterMove} for one task dropped into (`slot`, `row`). */
export function cellsAfterDrop(
  placement: TaskPlacement,
  path: string,
  slot: number,
  row: number,
): Map<string, { slot: number; row: number }> {
  return cellsAfterMove(placement, new Map([[path, { slot, row }]]));
}

/**
 * The conflicts moving the tasks to the slots in `slots` (pinning them there) would add
 * to those the board already has — what a drag shows before the drop. Unpinned tasks
 * after them follow them, so they add nothing; a pinned one they cannot pass does.
 */
export function newConflictsAt(
  tasks: readonly StreamTask[],
  positions: ReadonlyMap<string, TaskPosition>,
  slots: ReadonlyMap<string, number>,
): TaskLink[] {
  const before = new Set(placeTasks(tasks, positions).conflicts.map(taskLinkKey));
  return conflictsAt(tasks, positions, slots).filter((link) => !before.has(taskLinkKey(link)));
}

/** Every conflict of the board with the tasks moved to the slots in `slots` (pinned there). */
export function conflictsAt(
  tasks: readonly StreamTask[],
  positions: ReadonlyMap<string, TaskPosition>,
  slots: ReadonlyMap<string, number>,
): TaskLink[] {
  const next = new Map(positions);
  for (const [path, slot] of slots) next.set(path, { ...next.get(path), slot });
  return placeTasks(tasks, next).conflicts;
}

/**
 * The positions after a drop of the tasks in `moves` into their cells: every task keeps
 * the row it stands in (so nothing jumps later), the cells shift as
 * {@link cellsAfterMove} says, and the moved tasks are pinned to their slots when they
 * changed columns (`pin`; a move within the columns leaves them following their
 * dependencies). Entries of tasks no longer in the stream are dropped.
 */
export function dropPositions(
  tasks: readonly StreamTask[],
  positions: ReadonlyMap<string, TaskPosition>,
  placement: TaskPlacement,
  moves: TaskMoves,
  pin: boolean,
): Record<string, TaskPosition> {
  const next = new Map(positions);
  for (const [path, cell] of cellsAfterMove(placement, moves)) {
    next.set(path, { ...next.get(path), row: cell.row });
  }
  if (pin) {
    for (const [path, cell] of moves) next.set(path, { ...next.get(path), slot: cell.slot });
  }
  return prunePositions(tasks, next);
}

/**
 * Compares two tracker keys (`PAY-9` before `PAY-10`): the project's prefix as text,
 * then the number as a number.
 */
export function compareTrackerKeys(a: string, b: string): number {
  const split = (key: string): [string, number] => {
    const match = /^(.*?)(\d+)$/.exec(key);
    return match ? [match[1], Number(match[2])] : [key, -1];
  };
  const [prefixA, numberA] = split(a);
  const [prefixB, numberB] = split(b);
  return prefixA.localeCompare(prefixB) || numberA - numberB || a.localeCompare(b);
}

/**
 * The positions after sorting every column of the board by tracker key — a one-off
 * action, the order being manual otherwise: each column keeps its tasks (pins stay),
 * which are laid out from the top row down, the tasks with a key in key order, those
 * without one after them in the order they stood. Only the `tasks` given (the visible
 * ones) are moved; the stored positions of the rest are kept.
 */
export function sortPositionsByKey(
  tasks: readonly StreamTask[],
  positions: ReadonlyMap<string, TaskPosition>,
  placement: TaskPlacement,
): Map<string, TaskPosition> {
  const next = new Map(positions);
  const columns = new Map<number, StreamTask[]>();
  for (const task of tasks) {
    const slot = placement.slotOf.get(task.path) ?? 0;
    const column = columns.get(slot) ?? [];
    column.push(task);
    columns.set(slot, column);
  }
  const rowOf = (task: StreamTask): number => placement.rowOf.get(task.path) ?? 0;
  for (const column of columns.values()) {
    column.sort((a, b) => {
      if (a.trackerKey && b.trackerKey) return compareTrackerKeys(a.trackerKey, b.trackerKey);
      if (a.trackerKey) return -1;
      if (b.trackerKey) return 1;
      return rowOf(a) - rowOf(b);
    });
    column.forEach((task, i) =>
      next.set(task.path, { ...next.get(task.path), row: i * ROW_PITCH }),
    );
  }
  return next;
}

/** The positions of the tasks still in the stream, empty ones left out. */
export function prunePositions(
  tasks: readonly StreamTask[],
  positions: ReadonlyMap<string, TaskPosition>,
): Record<string, TaskPosition> {
  const out: Record<string, TaskPosition> = {};
  for (const task of tasks) {
    const position = positions.get(task.path);
    if (position && (position.slot !== undefined || position.row !== undefined)) {
      out[task.path] = { ...position };
    }
  }
  return out;
}

function sanitizePosition(raw: unknown): TaskPosition | null {
  const index = (value: unknown): number | undefined =>
    typeof value === "number" ? validIndex(value) : undefined;
  // An earlier shape stored the bare slot.
  if (typeof raw === "number") {
    const slot = index(raw);
    return slot === undefined ? null : { slot };
  }
  if (!raw || typeof raw !== "object") return null;
  const record = raw as { slot?: unknown; row?: unknown; rank?: unknown };
  const slot = index(record.slot);
  // An earlier version ordered a column by `rank`: it reads as the row.
  const row = index(record.row) ?? index(record.rank);
  if (slot === undefined && row === undefined) return null;
  return { ...(slot !== undefined ? { slot } : {}), ...(row !== undefined ? { row } : {}) };
}

/**
 * The stored positions of the tasks screens (`taskSlots` in `data.json`: stream path →
 * task path → {@link TaskPosition}), coerced from the raw blob. `pitch` — how many rows a
 * card took when they were stored (`taskRowPitch`; none — whole rows, one card each): the
 * rows are brought to the grid's present steps.
 */
export function sanitizeTaskSlots(
  raw: unknown,
  pitch: unknown,
): Record<string, Record<string, TaskPosition>> {
  const stored = typeof pitch === "number" && pitch > 0 ? pitch : 1;
  const out: Record<string, Record<string, TaskPosition>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [stream, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const positions: Record<string, TaskPosition> = {};
    for (const [task, item] of Object.entries(value as Record<string, unknown>)) {
      const position = sanitizePosition(item);
      if (!position) continue;
      if (position.row !== undefined) {
        position.row = Math.round((position.row * ROW_PITCH) / stored);
      }
      positions[task] = position;
    }
    if (Object.keys(positions).length > 0) out[stream] = positions;
  }
  return out;
}

/**
 * Re-keys the stored positions after a vault rename of `from` to `to` — a note (a task
 * or a stream) or a folder holding them (a stream's folder moves its `Tasks/` too).
 * Returns `true` when anything moved.
 */
export function remapTaskSlots(
  slots: Record<string, Record<string, TaskPosition>>,
  from: string,
  to: string,
): boolean {
  const move = (path: string): string =>
    path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : path;
  let changed = false;
  for (const stream of Object.keys(slots)) {
    const inner = slots[stream];
    const next: Record<string, TaskPosition> = {};
    for (const [task, position] of Object.entries(inner)) {
      const moved = move(task);
      if (moved !== task) changed = true;
      next[moved] = position;
    }
    const target = move(stream);
    if (target !== stream) {
      changed = true;
      delete slots[stream];
    }
    slots[target] = next;
  }
  return changed;
}

/**
 * The tasks `from` may become a predecessor of: any other task of the stream that does
 * not already wait for it and that `from` does not (transitively) wait for — a link to
 * one of those would close a cycle.
 */
export function taskDependencyTargets(from: string, tasks: readonly StreamTask[]): Set<string> {
  const byPath = new Map(tasks.map((task) => [task.path, task]));
  // Everything `from` waits for, directly or through others.
  const upstream = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const path = stack.pop() as string;
    for (const pred of byPath.get(path)?.dependsOnPaths ?? []) {
      if (!upstream.has(pred)) {
        upstream.add(pred);
        stack.push(pred);
      }
    }
  }
  const targets = new Set<string>();
  for (const task of tasks) {
    if (task.path === from || upstream.has(task.path)) continue;
    if (task.dependsOnPaths.includes(from)) continue;
    targets.add(task.path);
  }
  return targets;
}

/** A link the others make superfluous, and the tasks (paths) the order still goes through. */
export interface RedundantLink extends TaskLink {
  via: string[];
}

/**
 * The transitive links among `tasks`: `to` waits for `from` directly and also through
 * other tasks, so dropping all of them together leaves the order as it is. A canceled
 * task keeps no order, so a chain through one does not count. A link the tracker may
 * have (not kept here only, neither end `local_only`) needs a chain of such links — else
 * the tracker would lose the order. Links are taken out one by one, each weighed against
 * those still left, so a cycle (a hand edit) is not dropped whole.
 */
export function redundantLinks(tasks: readonly StreamTask[]): RedundantLink[] {
  const byPath = new Map(tasks.map((task) => [task.path, task]));
  const shared = (from: string, to: string): boolean => {
    const waiting = byPath.get(to);
    return (
      !waiting?.localOnly &&
      !byPath.get(from)?.localOnly &&
      !waiting?.localDependsOnPaths.includes(from)
    );
  };
  // Each task's predecessors, less the links already found superfluous.
  const preds = new Map(
    tasks.map((task) => [
      task.path,
      new Set(task.dependsOnPaths.filter((path) => path !== task.path && byPath.has(path))),
    ]),
  );
  /** The shortest chain from `from` to `to` other than their own link: the tasks between. */
  const chain = ({ from, to }: TaskLink): string[] | null => {
    const sharedOnly = shared(from, to);
    // Backwards from `to`; `next` — the task a visited one leads to.
    const next = new Map<string, string>();
    const queue = [to];
    for (let i = 0; i < queue.length; i++) {
      const path = queue[i];
      for (const pred of preds.get(path) ?? []) {
        if (pred === to || next.has(pred) || (path === to && pred === from)) continue;
        if (sharedOnly && !shared(pred, path)) continue;
        if (pred === from) {
          const via: string[] = [];
          for (let step = path; step !== to; step = next.get(step) as string) via.push(step);
          return via;
        }
        if (byPath.get(pred)?.status === "canceled") continue;
        next.set(pred, path);
        queue.push(pred);
      }
    }
    return null;
  };
  const dropped: TaskLink[] = [];
  for (const task of tasks) {
    for (const from of [...(preds.get(task.path) ?? [])]) {
      const link = { from, to: task.path };
      if (chain(link) === null) continue;
      preds.get(task.path)?.delete(from);
      dropped.push(link);
    }
  }
  // The chains are read over what is left, so none goes through another dropped link.
  return dropped.map((link) => ({ ...link, via: chain(link) ?? [] }));
}

/**
 * The tasks screens' filter — one for every project and stream, kept in `data.json`:
 * the statuses whose tasks are hidden. By default the canceled ones.
 */
export interface TaskFilter {
  hiddenStatuses: TaskStatus[];
}

export const DEFAULT_TASK_FILTER: TaskFilter = { hiddenStatuses: ["canceled"] };

export function cloneTaskFilter(filter: TaskFilter): TaskFilter {
  return { hiddenStatuses: [...filter.hiddenStatuses] };
}

/** Whether `filter` hides exactly what the default does. */
export function isDefaultTaskFilter(filter: TaskFilter): boolean {
  const hidden = new Set(filter.hiddenStatuses);
  const preset = DEFAULT_TASK_FILTER.hiddenStatuses;
  return hidden.size === preset.length && preset.every((status) => hidden.has(status));
}

/** The tasks `filter` lets through. */
export function filterTasks(tasks: readonly StreamTask[], filter: TaskFilter): StreamTask[] {
  const hidden = new Set(filter.hiddenStatuses);
  return tasks.filter((task) => !hidden.has(task.status));
}

/** A stored filter, its unknown statuses dropped; the default when there is none. */
export function sanitizeTaskFilter(raw: unknown): TaskFilter {
  const hidden = (raw as { hiddenStatuses?: unknown } | null | undefined)?.hiddenStatuses;
  if (!Array.isArray(hidden)) return cloneTaskFilter(DEFAULT_TASK_FILTER);
  return { hiddenStatuses: TASK_STATUSES.filter((status) => hidden.includes(status)) };
}
