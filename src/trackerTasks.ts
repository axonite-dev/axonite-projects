import { sameDescription } from "@/adf";
import type { TrackerIssue, TrackerStatus, TrackerStatusCategory } from "@/integrations";
import { StreamTask, TASK_STATUSES, TaskStatus } from "@/tasks";

/**
 * Pulling a stream's tasks from its tracker (Задача 19): the issues of the stream's
 * container (Jira's epic, `tracker_parent`) become task notes, the known ones (by
 * `tracker_id`) are brought in step. Pure logic — the status mapping, the three-way
 * reading of the shared fields, the name matching of assignees — that the plugin's
 * sync (`main.ts`) applies through the repository.
 *
 * Who owns what (docs/tasks.md, «Задачи стрима»): the tracker alone owns the status and
 * the assignee, so those are always taken; the estimate too, a local one becoming the
 * plan's draft (`plan_estimate`). Title, description and links are shared: each is
 * compared with the **base** — the tracker's value at the last sync. A title or a
 * description is taken only while the note still holds the base; one edited locally
 * stays. Links are merged one by one: the tracker's, plus the ones made here, less the
 * ones dropped here. What the note's title, description and links then differ from the
 * base in is an outgoing change (`trackerChanges` in `sprintPlan.ts`). A description
 * changed on both sides stays the note's, marked in the base ({@link TrackerBase.diverged}).
 */

/** The tracker this module knows — the only one for now. */
export const TRACKER_JIRA = "jira";

/** A task's status for each tracker category: what an unmapped status reads as. */
export const CATEGORY_STATUS: Record<TrackerStatusCategory, TaskStatus> = {
  new: "todo",
  indeterminate: "in_progress",
  done: "done",
};

/** Colour of a tracker status category, like Jira's lozenges. */
export const CATEGORY_COLORS: Record<TrackerStatusCategory, string> = {
  new: "var(--text-muted)",
  indeterminate: "var(--color-blue)",
  done: "var(--color-green)",
};

function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && (TASK_STATUSES as readonly string[]).includes(value);
}

/**
 * The task status a tracker status reads as: the project's map when it names the
 * status, else the status's category. `mapped` is `false` when the project has a map
 * (its statuses were set on the integration's screen) and it does not know this one.
 */
export function mapTrackerStatus(
  status: TrackerStatus,
  projectMap: Readonly<Record<string, string>> | undefined,
): { status: TaskStatus; mapped: boolean } {
  const chosen = projectMap?.[status.id];
  if (isTaskStatus(chosen)) return { status: chosen, mapped: true };
  return { status: CATEGORY_STATUS[status.category], mapped: projectMap === undefined };
}

/** The project key of an issue key (`PAY-12` → `PAY`); `null` for anything else. */
export function projectKeyOf(issueKey: string): string | null {
  const match = /^([A-Z][A-Z0-9_]*)-\d+$/i.exec(issueKey.trim());
  return match ? match[1].toUpperCase() : null;
}

// --- The base: the shared fields as the tracker had them at the last sync ----------

/** The shared fields of a linked task at its last sync, in a neutral form. */
export interface TrackerBase {
  title: string;
  estimate: number | null;
  /** The description as Markdown, the way the note holds it (see `adf.ts`). */
  description: string;
  /** The description was changed in the tracker too while the note's was edited. */
  diverged?: boolean;
  /** Tracker ids of the issues it waits for, sorted. */
  dependsOn: string[];
  /** The container (Jira's epic key) it was pulled from; absent in a base of an earlier version. */
  epic?: string;
}

/** `true` when two container keys are the same one, whatever their case. */
export function sameEpic(a: string | undefined, b: string | undefined): boolean {
  return a !== undefined && b !== undefined && a.trim().toUpperCase() === b.trim().toUpperCase();
}

/** The key of a task's base in the store: the tracker and its id. */
export function baseKey(tracker: string, id: string): string {
  return `${tracker}:${id}`;
}

/** Coerces the raw `trackerBases` blob of `data.json`. */
export function sanitizeTrackerBases(raw: unknown): Record<string, TrackerBase> {
  const out: Record<string, TrackerBase> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const item = value as Partial<TrackerBase> | null;
    if (!item || typeof item.title !== "string" || typeof item.description !== "string") continue;
    const estimate = typeof item.estimate === "number" ? item.estimate : null;
    const dependsOn = Array.isArray(item.dependsOn)
      ? item.dependsOn.filter((id): id is string => typeof id === "string")
      : [];
    out[key] = {
      title: item.title,
      estimate,
      description: item.description,
      dependsOn,
      ...(item.diverged === true ? { diverged: true } : {}),
      ...(typeof item.epic === "string" ? { epic: item.epic } : {}),
    };
  }
  return out;
}

/** The heading of a task note's description section. */
export const DESCRIPTION_HEADING = "## Описание";

/** The index of the first `#`/`##` heading of `lines` outside a code fence; `-1` without one. */
function sectionEnd(lines: readonly string[]): number {
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (fence !== null) {
      // Closed by the same sign, at least as long, with nothing after it.
      if (mark && mark[1].startsWith(fence) && mark[2].trim().length === 0) fence = null;
    } else if (mark) fence = mark[1];
    else if (/^#{1,2}\s/.test(lines[i])) return i;
  }
  return -1;
}

/** The text of a task note's `## Описание` section (up to the next `#`/`##` heading); `""` without one. */
export function readDescription(content: string): string {
  const lines = content.split("\n");
  const start = lines.findIndex((line) => line.trim() === DESCRIPTION_HEADING);
  if (start < 0) return "";
  const rest = lines.slice(start + 1);
  const end = sectionEnd(rest);
  return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
}

/**
 * The note with its `## Описание` section holding `description` — the section is made
 * after the frontmatter when the note has none.
 */
export function writeDescription(content: string, description: string): string {
  const body = description.trim();
  const block = body.length > 0 ? ["", body, ""] : [""];
  const lines = content.split("\n");
  const start = lines.findIndex((line) => line.trim() === DESCRIPTION_HEADING);
  if (start >= 0) {
    const rest = lines.slice(start + 1);
    const end = sectionEnd(rest);
    const tail = end < 0 ? [] : rest.slice(end);
    return [...lines.slice(0, start + 1), ...block, ...tail].join("\n");
  }
  const fm = /^---\n[\s\S]*?\n---\n?/.exec(content);
  const head = fm ? fm[0].replace(/\n?$/, "\n") : "";
  const after = content.slice(fm ? fm[0].length : 0).replace(/^\n+/, "");
  return `${head}\n${DESCRIPTION_HEADING}\n${block.join("\n")}${after.length > 0 ? `\n${after}` : ""}`;
}

// --- Planning a pull ---------------------------------------------------------------

/** What a task note looks like now, for the three-way reading. */
export interface LocalTaskState {
  task: StreamTask;
  /** The note's description section. */
  description: string;
  /** Tracker ids of the linked tasks it waits for, sorted. */
  dependsOn: string[];
}

/** What a pull writes for one issue. Shared fields are `undefined` when the note keeps its own. */
export interface TaskPullPlan {
  issue: TrackerIssue;
  /** The note being updated; `null` for an issue new to the stream (a note is made). */
  existing: StreamTask | null;
  status: TaskStatus;
  /** `false` when the issue's status is missing from its project's status map. */
  mapped: boolean;
  title?: string;
  /** The estimate to write; `null` removes it. */
  estimate?: number | null;
  /** A locally edited estimate, kept as the plan's draft (`plan_estimate`); `null` — none. */
  planEstimate?: number | null;
  /** The description section to write. */
  description?: string;
  /** Tracker ids the task is to wait for (its links to local tasks are kept). */
  dependsOn?: string[];
  /** The base after the pull. */
  base: TrackerBase;
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * Plans the pull of `issue` into the stream: a new note, or the fields of `local` to
 * rewrite. `inEpic` are the tracker ids of the container's issues (known locally or in
 * this pull) — a link to anything else is not a link between the stream's tasks;
 * `noted` are those with a note already: a link to an issue whose note was deleted was
 * not dropped by hand, so it comes back with the note.
 */
export function planTaskPull(
  issue: TrackerIssue,
  local: LocalTaskState | null,
  base: TrackerBase | undefined,
  projectMap: Readonly<Record<string, string>> | undefined,
  inEpic: ReadonlySet<string>,
  noted: ReadonlySet<string>,
): TaskPullPlan {
  const { status, mapped } = mapTrackerStatus(issue.status, projectMap);
  const remote: TrackerBase = {
    title: issue.title,
    estimate: issue.estimate ?? null,
    // Not read — nothing is known to have changed.
    description: issue.description ?? base?.description ?? local?.description ?? "",
    dependsOn: issue.blockedBy.filter((id) => inEpic.has(id) && id !== issue.id).sort(),
  };
  if (!local) {
    return {
      issue,
      existing: null,
      status,
      mapped,
      title: remote.title,
      estimate: remote.estimate,
      description: remote.description,
      dependsOn: remote.dependsOn,
      base: remote,
    };
  }
  const now: TrackerBase = {
    title: local.task.title,
    estimate: local.task.estimate ?? null,
    description: local.description,
    dependsOn: [...local.dependsOn].sort(),
  };
  // A field is taken while the note holds the base's value (no base: the tracker is
  // the master); else the note keeps its own.
  const take = <T>(field: keyof TrackerBase, same: (a: T, b: T) => boolean): boolean => {
    const mine = now[field] as T;
    return base === undefined || same(mine, base[field] as T);
  };
  const eq = <T>(a: T, b: T): boolean => a === b;
  const takeTitle = take<string>("title", eq);
  const takeDescription = take<string>("description", sameDescription);
  const descriptionStays =
    !takeDescription && !sameDescription(now.description, remote.description);
  const diverged =
    descriptionStays &&
    (base?.diverged === true || !sameDescription(remote.description, base?.description ?? ""));
  const draftEstimate =
    !take<number | null>("estimate", eq) &&
    now.estimate !== remote.estimate &&
    local.task.planEstimate === undefined;
  // The links: the tracker's with the ones made and dropped here applied.
  const was = base?.dependsOn ?? now.dependsOn;
  const dropped = was.filter((id) => noted.has(id) && !now.dependsOn.includes(id));
  const made = now.dependsOn.filter((id) => !was.includes(id));
  const dependsOn = [...new Set([...remote.dependsOn, ...made])]
    .filter((id) => !dropped.includes(id))
    .sort();
  return {
    issue,
    existing: local.task,
    status,
    mapped,
    title: takeTitle && now.title !== remote.title ? remote.title : undefined,
    estimate: now.estimate !== remote.estimate ? remote.estimate : undefined,
    planEstimate: draftEstimate ? now.estimate : undefined,
    description:
      takeDescription && !sameDescription(now.description, remote.description)
        ? remote.description
        : undefined,
    dependsOn: sameIds(now.dependsOn, dependsOn) ? undefined : dependsOn,
    // The base is what the tracker holds now, so a local edit shows as a change from it.
    base: { ...remote, ...(diverged ? { diverged } : {}) },
  };
}

// --- Persons -------------------------------------------------------------------------

/** A name's words, lower-cased and sorted — «Иван Петров» and «петров иван» read the same. */
function nameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .sort()
    .join(" ");
}

/** `true` when two names are the same words, whatever their case and order. */
export function sameName(a: string, b: string): boolean {
  const key = nameKey(a);
  return key.length > 0 && key === nameKey(b);
}

/** A tracker's display name as a person's: its last word the last name, the rest the first name. */
export function splitDisplayName(name: string): { firstName: string; lastName: string } {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  if (words.length <= 1) return { firstName: words[0] ?? "", lastName: "" };
  return { firstName: words.slice(0, -1).join(" "), lastName: words[words.length - 1] };
}

/** What «Сопоставить сотрудников с Jira» found. */
export interface PersonMatchReport {
  matched: number;
  notFound: number;
  ambiguous: number;
  noEmail: number;
}

/** «Сопоставлено: N, не найдено: N, …» — the outcome of «Сопоставить сотрудников с Jira». */
export function describePersonMatch(report: PersonMatchReport): string {
  return (
    `сопоставлено с Jira: ${report.matched}, не найдено: ${report.notFound}, ` +
    `неоднозначно: ${report.ambiguous}, без email: ${report.noEmail}.`
  );
}
