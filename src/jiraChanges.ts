import { setIcon, setTooltip } from "obsidian";
import type { Project, Stream } from "@/model";
import type { ProjectsRepository } from "@/repository";
import {
  TRACKER_CHANGE_LABELS,
  TrackerChange,
  trackerChanges,
  trackerChangeText,
  trackerCreation,
  planAssigneeFor,
  planEstimateFor,
  planStatusFor,
} from "@/sprintPlan";
import { compareTrackerKeys, isTrackerTask, StreamTask, TaskStatus } from "@/tasks";
import { TRACKER_JIRA } from "@/trackerTasks";

/**
 * The **changes to make in Jira** — a pool per screen: the new tasks of the screen's
 * streams with an epic, to be created in it (`trackerCreation`), and the tracked ones
 * whose title, links or `plan_*` drafts differ from the tracker (see
 * `trackerChanges`), whichever screen made them — a stream's or a substream's own on its
 * tasks screen, the shown streams' on the sprint plan (`projectTrackerChanges`' `shown`). The sprint plan lists them in its side
 * block, the tasks screen counts them on a button; both open `JiraPushModal`, where each
 * change can be taken back on its own and the rest sent.
 */

/** A task with what is to change in the tracker — a local one with its creation there. */
export interface TrackerChangeRow {
  task: StreamTask;
  /** `null` — an issue no stream holds («Вне стримов»). */
  stream: Stream | null;
  /** Every task of its `Tasks/` folder, `task` among them — a title taken back moves the note. */
  siblings: readonly StreamTask[];
  changes: TrackerChange[];
}

/**
 * The pool of the tasks at the paths `shown`: its rows — by stream (deadline first), then
 * by key, the new tasks last — and every task of the project, read for it. `outside` are the issues no
 * stream holds, with their drafts.
 */
export function projectTrackerChanges(
  repository: ProjectsRepository,
  project: Project,
  shown: ReadonlySet<string>,
  outside: readonly StreamTask[] = [],
): { rows: TrackerChangeRow[]; tasks: StreamTask[] } {
  const persons = new Set(project.persons.map((person) => person.path));
  const sprints = project.teams.flatMap((team) => team.sprints);
  const name = (path: string): string =>
    project.persons.find((person) => person.path === path)?.title ?? path;
  const rows: TrackerChangeRow[] = [];
  const all: StreamTask[] = [];
  const add = (stream: Stream | null, siblings: readonly StreamTask[]): void => {
    const own: TrackerChangeRow[] = [];
    const epic = stream ? jiraEpicOf(stream) : null;
    for (const task of siblings) {
      all.push(task);
      if (!shown.has(task.path)) continue;
      const creation =
        epic === null
          ? null
          : trackerCreation(
              task,
              epic,
              siblings,
              sprints,
              name,
              repository.taskDescription(task.path) ?? "",
            );
      const changes = creation ? [creation] : trackerChanges(task, sprints, name);
      if (changes.length > 0) own.push({ task, stream, siblings, changes });
    }
    own.sort((a, b) =>
      a.task.trackerKey && b.task.trackerKey
        ? compareTrackerKeys(a.task.trackerKey, b.task.trackerKey)
        : Number(!a.task.trackerKey) - Number(!b.task.trackerKey) ||
          a.task.created.localeCompare(b.task.created) ||
          a.task.title.localeCompare(b.task.title),
    );
    rows.push(...own);
  };
  const streams = project.streams
    .filter((stream) => repository.canHaveTasks(stream.path))
    .sort(
      (a, b) => (a.end ?? "9999").localeCompare(b.end ?? "9999") || a.title.localeCompare(b.title),
    );
  for (const stream of streams) add(stream, repository.listStreamTasks(stream.path, persons));
  add(null, outside);
  return { rows, tasks: all };
}

/** The stream's Jira epic — where its new tasks are created; `null` without one. */
export function jiraEpicOf(stream: Stream): string | null {
  return (stream.tracker ?? TRACKER_JIRA) === TRACKER_JIRA ? (stream.trackerParent ?? null) : null;
}

/** Whether the changes are the creation of a task not in the tracker yet. */
export function isCreation(changes: readonly TrackerChange[]): boolean {
  return changes.some((change) => change.field === "create");
}

/** The tooltip of a card's red «*»: what is to change in Jira. */
export function changesTooltip(changes: readonly TrackerChange[]): string {
  return isCreation(changes)
    ? "Новая: в Jira её ещё нет — создастся по «Отправить в Jira»"
    : ["Изменить в Jira:", ...changes.map(trackerChangeText)].join("\n");
}

/** What the «↶» of one change does, in words. */
export function revertTooltip(change: TrackerChange): string {
  return change.field === "create"
    ? "Не отправлять в Jira — оставить задачу локальной"
    : "Отменить это изменение — вернуть как в Jira";
}

/** Draws the change's text into `line`: the field, what the tracker holds, what it is to hold. */
export function renderTrackerChange(line: HTMLElement, change: TrackerChange): void {
  line.createSpan({
    cls: "axonite-projects-plan-change-field",
    text: TRACKER_CHANGE_LABELS[change.field],
  });
  const text = line.createSpan({ cls: "axonite-projects-plan-change-text" });
  if (change.from) {
    text.createSpan({ cls: "axonite-projects-plan-change-from", text: change.from });
    text.createSpan({ text: " → " });
  }
  text.createSpan({ cls: "axonite-projects-plan-change-to", text: change.to });
}

/** The «↶» taking back one change or a task's every one; shown while its row is hovered. */
export function renderRevert(parent: HTMLElement, tooltip: string, run: () => void): void {
  const revert = parent.createEl("button", {
    cls: "clickable-icon axonite-projects-plan-change-revert",
  });
  revert.type = "button";
  setIcon(revert, "undo-2");
  setTooltip(revert, tooltip);
  revert.addEventListener("click", (event) => {
    event.stopPropagation();
    run();
  });
}

// --- Writing a task's fields, a tracked one's as drafts -----------------------------------

/**
 * Sets the status of `task` (as its note holds it): a local task's own, a tracked one's
 * in its `plan_status` — a change to make in Jira, dropped when it says what Jira says.
 */
export function writeTaskStatus(
  repository: ProjectsRepository,
  task: StreamTask,
  status: TaskStatus,
): Promise<void> {
  return isTrackerTask(task)
    ? repository.setTaskPlanStatus(task.path, planStatusFor(task, status))
    : repository.setTaskStatus(task.path, status);
}

/** Sets the estimate — a tracked task's in its `plan_estimate` (see {@link writeTaskStatus}). */
export function writeTaskEstimate(
  repository: ProjectsRepository,
  task: StreamTask,
  value: number | null,
): Promise<void> {
  return isTrackerTask(task)
    ? repository.setTaskPlanEstimate(task.path, planEstimateFor(task, value))
    : repository.setTaskEstimate(task.path, value);
}

/** Sets the assignee — a tracked task's in its `plan_assignee` (see {@link writeTaskStatus}). */
export function writeTaskAssignee(
  repository: ProjectsRepository,
  task: StreamTask,
  personPath: string | null,
): Promise<void> {
  return isTrackerTask(task)
    ? repository.setTaskPlanAssignee(task.path, planAssigneeFor(task, personPath))
    : repository.setTaskAssignee(task.path, personPath);
}
