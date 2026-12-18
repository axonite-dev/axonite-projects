import type { TrackerCreatedIssue, TrackerIssueUpdate } from "@/integrations";
import type { TrackerChangeRow } from "@/jiraChanges";
import type { Person } from "@/persons";
import type { Sprint } from "@/teams";
import {
  createdTask,
  trackerChanges,
  trackerSprintIs,
  TrackerChange,
  TrackerChangeField,
} from "@/sprintPlan";
import {
  isTrackerTask,
  PLAN_NONE,
  PLAN_SPRINT_NONE,
  StreamTask,
  TASK_STATUS_LABELS,
} from "@/tasks";
import { mapTrackerStatus, projectKeyOf } from "@/trackerTasks";

/**
 * Sending the changes of tracked tasks (the title, the description, the links, the `plan_*` drafts) to the tracker — pure
 * logic: what each change of {@link trackerChanges} writes into the issue
 * ({@link TrackerIssueUpdate}), or why it cannot be sent (a sprint the tracker does not
 * know, a person with no tracker account). The screen confirms, the plugin sends, and
 * the pull that follows drops the drafts the tracker has caught up with.
 *
 * A new task goes in two steps: its issue is created with the title and the description
 * ({@link planTrackerCreation}), its note becoming a tracked one whose estimate, assignee,
 * sprint, status and links are then changes like any other's ({@link rowsAfterCreation}).
 */

/** One change of a task as it will be sent. */
export interface PushChange {
  change: TrackerChange;
  /** Why it cannot be sent; absent — it can. */
  problem?: string;
  /** A creation's fields that will not go along, and why — the task is created without them. */
  left?: { field: TrackerChangeField; problem: string }[];
}

/** What a change's sending is planned with — the last arguments of {@link planTrackerPush}. */
type PushContext = [
  sprints: readonly Sprint[],
  persons: readonly Person[],
  sprintId: (note: Sprint) => string | undefined,
  statusMaps: Readonly<Record<string, Record<string, string>>>,
];

/** A task with its changes and what to write. */
export interface PushTask {
  task: StreamTask;
  changes: PushChange[];
  /** The sendable changes; `null` when none is. */
  update: TrackerIssueUpdate | null;
}

/**
 * The tracker's id of the sprint note `note`: its `jira_sprint`, else the id of a
 * tracker's sprint some task of `tasks` stands in and the note stands for, else the
 * board's open sprint of the note's name (`boardSprints`, when read).
 */
export function trackerSprintIdOf(
  note: Sprint,
  tasks: readonly StreamTask[],
  boardSprints: readonly { id: string; name: string }[] = [],
): string | undefined {
  if (note.jiraSprint) return note.jiraSprint;
  for (const task of tasks) {
    if (task.trackerSprint && trackerSprintIs(task.trackerSprint, note)) {
      return task.trackerSprint.id;
    }
  }
  const name = note.title.trim().toLowerCase();
  return boardSprints.find((sprint) => sprint.name.trim().toLowerCase() === name)?.id;
}

/**
 * What sending `task`'s plan takes: each change with what it writes or why it cannot.
 * `sprintId` gives a sprint note's tracker id, `persons` the project's persons (their
 * `jira_account`), `statusMaps` the tracker projects' status maps.
 */
export function planTrackerPush(
  task: StreamTask,
  sprints: readonly Sprint[],
  persons: readonly Person[],
  sprintId: (note: Sprint) => string | undefined,
  statusMaps: Readonly<Record<string, Record<string, string>>>,
): PushTask {
  const personOf = (path: string): Person | undefined =>
    persons.find((person) => person.path === path);
  const changes = trackerChanges(task, sprints, (path) => personOf(path)?.title ?? path);
  if (!isTrackerTask(task) || !task.trackerKey) {
    return { task, changes: changes.map((change) => ({ change })), update: null };
  }
  const update: TrackerIssueUpdate = { key: task.trackerKey };
  const out: PushChange[] = [];
  for (const change of changes) {
    let problem: string | undefined;
    switch (change.field) {
      case "title":
        update.title = task.title.trim();
        break;
      case "description": {
        const edited = task.trackerDescriptionChange;
        if (edited) update.description = { text: edited.to, known: edited.from };
        break;
      }
      case "link": {
        const link = change.link;
        if (!link?.key) problem = "у задачи, которую она ждёт, нет ключа Jira";
        else (update.links ??= []).push({ id: link.id, key: link.key, added: link.added });
        break;
      }
      case "sprint": {
        if (task.planSprint === PLAN_SPRINT_NONE) {
          update.sprint = null;
          break;
        }
        const note = sprints.find((sprint) => sprint.path === task.planSprintPath);
        const id = note ? sprintId(note) : undefined;
        if (id) update.sprint = id;
        else problem = `спринт «${change.to}» не найден в Jira`;
        break;
      }
      case "estimate":
        update.estimate = task.planEstimate ?? null;
        break;
      case "assignee": {
        if (task.planAssignee === PLAN_NONE) {
          update.assignee = null;
          break;
        }
        const account = task.planAssigneePath
          ? personOf(task.planAssigneePath)?.jiraAccount
          : undefined;
        if (account) update.assignee = account;
        else problem = `у сотрудника «${change.to}» нет jira_account`;
        break;
      }
      case "status": {
        const target = task.planStatus;
        if (!target) break;
        const map = statusMaps[projectKeyOf(task.trackerKey) ?? ""];
        update.status = {
          label: TASK_STATUS_LABELS[target],
          accepts: (status) => mapTrackerStatus(status, map).status === target,
        };
        break;
      }
    }
    out.push(problem ? { change, problem } : { change });
  }
  const sendable = out.some((item) => !item.problem);
  return { task, changes: out, update: sendable ? update : null };
}

/**
 * What sending the creation `change` of the local task `task` takes: always sendable, with
 * the fields that cannot follow it named ({@link PushChange.left}). The other arguments
 * are {@link planTrackerPush}'s.
 */
export function planTrackerCreation(
  task: StreamTask,
  change: TrackerChange,
  ...context: PushContext
): PushTask {
  const next = planTrackerPush(createdTask(task, { id: "0", key: "NEW-0", url: "" }), ...context);
  const left = next.changes.flatMap(({ change: { field }, problem }) =>
    problem ? [{ field, problem }] : [],
  );
  return { task, changes: [{ change, ...(left.length > 0 ? { left } : {}) }], update: null };
}

/**
 * The rows to send once the issues `created` (by the task's path) are made: each new task
 * with the rest of its fields and its links to the tracked tasks, and the tracked tasks
 * waiting for it with their links to it — those that had no row get one.
 */
export function rowsAfterCreation(
  rows: readonly TrackerChangeRow[],
  created: ReadonlyMap<string, TrackerCreatedIssue>,
  sprints: readonly Sprint[],
  personName: (path: string) => string,
): TrackerChangeRow[] {
  const out: TrackerChangeRow[] = [];
  for (const folder of new Set(rows.map((row) => row.siblings))) {
    const own = rows.filter((row) => row.siblings === folder);
    if (!folder.some((task) => created.has(task.path))) {
      out.push(...own);
      continue;
    }
    const siblings = folder.map((task) => {
      const issue = created.get(task.path);
      return issue ? createdTask(task, issue) : { ...task };
    });
    const byPath = new Map(siblings.map((task) => [task.path, task]));
    const linked = new Set<string>();
    for (const task of siblings) {
      if (!isTrackerTask(task)) continue;
      const links = task.dependsOnPaths.flatMap((path) => {
        const other = byPath.get(path);
        if (!other?.trackerId || (!created.has(path) && !created.has(task.path))) return [];
        // A link kept here (`local_depends_on`) is not the tracker's to have.
        if (task.localDependsOnPaths.includes(path)) return [];
        return [
          { path, id: other.trackerId, key: other.trackerKey, title: other.title, added: true },
        ];
      });
      if (links.length === 0) continue;
      task.trackerLinkChanges = [...(task.trackerLinkChanges ?? []), ...links];
      linked.add(task.path);
    }
    const paths = new Set([...own.map((row) => row.task.path), ...linked]);
    for (const path of paths) {
      const task = byPath.get(path);
      if (!task) continue;
      const row = own.find((each) => each.task.path === path);
      const changes = isTrackerTask(task)
        ? trackerChanges(task, sprints, personName)
        : (row?.changes ?? []);
      out.push({ task, stream: own[0].stream, siblings, changes });
    }
  }
  return out;
}
