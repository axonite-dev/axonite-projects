import { canonicalMarkdown, commonPairs } from "@/adf";
import type { Stream } from "@/model";
import type { TrackerSprintTask } from "@/integrations";
import { personPoints, type PersonCapacity, type PointsSource } from "@/capacity";
import {
  Burndown,
  BurndownSprintInput,
  computeBurndown,
  dayNumber,
  ForecastBasis,
} from "@/burndown";
import type { WorkCalendar } from "@/calendar";
import {
  compareTrackerKeys,
  formatEstimate,
  inStreamScope,
  isTrackerTask,
  shortTitle,
  TrackerDescriptionChange,
  TrackerLinkChange,
  withoutLinkChanges,
  PLAN_NONE,
  PLAN_SPRINT_NONE,
  StreamTask,
  TASK_STATUS_LABELS,
  TASK_STATUSES,
  TaskSprint,
  TaskStatus,
} from "@/tasks";
import type { Sprint } from "@/teams";

/**
 * Sprint planning — pure logic of the sprint plan screen (`SprintPlanView.ts`).
 *
 * A task's sprint is the tracker's (`tracker_sprint*`, written by the pull) unless the
 * task is **planned** locally: `plan_sprint` links to a sprint note (or says `none` —
 * no sprint), and wins. So do the plan's estimate, assignee and status of a tracked
 * task (`plan_estimate`, `plan_assignee`, `plan_status`): the screen changes a tracked
 * task only there, never the tracker's own fields. Where a plan differs from the
 * tracker it is a **change to make in the tracker** (see {@link trackerChanges}), and so
 * are a title or a link edited on the tasks screen — the
 * card's red asterisk and the screen's list of changes, sent on confirmation (`trackerPush.ts`).
 *
 * The screen weighs three things against each other: what the sprint can take (the
 * participants' person-days times the team's velocity, see `capacity.ts`), what the
 * streams need taken to make their deadlines (the burndown's required pace, see
 * `burndown.ts`) and what is taken — the estimates of the tasks standing in it.
 * A stream may name its `performers`: then only they are expected to do its tasks, and
 * the stream is short when it needs more than they can take.
 */

/** The day after `iso` (`YYYY-MM-DD`). */
function dayAfter(iso: string): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

const sprintName = (name: string): string => name.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * `true` when the tracker's sprint `sprint` is the one the sprint note `note` stands
 * for: by `jira_sprint` when the note names one; else by name (a cadence's note of a
 * future sprint, which in Jira has no dates yet), else by dates — the tracker's end
 * may run into the next sprint's first day, as the velocity sync cuts it back.
 */
export function trackerSprintIs(sprint: TaskSprint | undefined, note: Sprint): boolean {
  if (!sprint) return false;
  if (note.jiraSprint) return sprint.id === note.jiraSprint;
  if (sprint.name && sprintName(sprint.name) === sprintName(note.title)) return true;
  if (sprint.start === undefined || sprint.start !== note.start) return false;
  if (sprint.end === note.end) return true;
  return sprint.end !== undefined && note.end !== undefined && sprint.end === dayAfter(note.end);
}

/** Where a task stands: the sprint note (if any), the sprint's name, and how it got there. */
export interface TaskPlace {
  /** The sprint note the task stands in; `null` — no sprint, or a tracker's sprint with no note. */
  path: string | null;
  /** The sprint's name (the note's title, else the tracker's name); absent — no sprint. */
  name?: string;
  /** The sprint's last day, `YYYY-MM-DD`, when known. */
  end?: string;
  /** Planned locally (`plan_sprint`), not taken from the tracker. */
  local: boolean;
  /** The local plan of a tracked task differs from the tracker's sprint (or the lack of one). */
  diverges: boolean;
}

/** The sprint note a tracker's sprint stands for among `sprints`, if any. */
function noteOf(sprint: TaskSprint | undefined, sprints: readonly Sprint[]): Sprint | undefined {
  return sprint ? sprints.find((note) => trackerSprintIs(sprint, note)) : undefined;
}

/** Where `task` stands among the project's sprint notes `sprints` (see {@link TaskPlace}). */
export function placeOf(task: StreamTask, sprints: readonly Sprint[]): TaskPlace {
  const tracker = task.trackerSprint;
  const trackerNote = noteOf(tracker, sprints);
  if (task.planSprint === PLAN_SPRINT_NONE) {
    return { path: null, local: true, diverges: tracker !== undefined };
  }
  if (task.planSprintPath) {
    const note = sprints.find((sprint) => sprint.path === task.planSprintPath);
    if (note) {
      return {
        path: note.path,
        name: note.title,
        end: note.end,
        local: true,
        // A tracked task in no sprint in the tracker diverges too: it is to be put there.
        diverges: isTrackerTask(task) && !trackerSprintIs(tracker, note),
      };
    }
  }
  if (!tracker) return { path: null, local: false, diverges: false };
  return {
    path: trackerNote?.path ?? null,
    name: trackerNote?.title ?? tracker.name,
    end: trackerNote?.end ?? tracker.end,
    local: false,
    diverges: false,
  };
}

/**
 * The sprint `task` stands in as a tracker's sprint, for the readings that know only
 * those (the board's projection on sprints, the burndown's strip): the local plan
 * wins, a planned sprint note read as `{ id: jira_sprint ?? path, … }`.
 */
export function effectiveSprint(
  task: StreamTask,
  sprints: readonly Sprint[],
): TaskSprint | undefined {
  if (task.planSprint === PLAN_SPRINT_NONE) return undefined;
  const note = task.planSprintPath
    ? sprints.find((sprint) => sprint.path === task.planSprintPath)
    : undefined;
  if (!note) return task.trackerSprint;
  return { id: note.jiraSprint ?? note.path, name: note.title, start: note.start, end: note.end };
}

/** `tasks` with their sprint replaced by the effective one (see {@link effectiveSprint}). */
export function withPlannedSprints(
  tasks: readonly StreamTask[],
  sprints: readonly Sprint[],
): StreamTask[] {
  return tasks.map((task) =>
    task.planSprint === undefined
      ? task
      : { ...task, trackerSprint: effectiveSprint(task, sprints) },
  );
}

/**
 * What writing `task` into the sprint note `target` (or out of every sprint, `null`)
 * takes: the `plan_sprint` value — `null` to drop the field when the tracker already
 * says so, else a sprint path or {@link PLAN_SPRINT_NONE}.
 */
export function planValueFor(
  task: StreamTask,
  target: Sprint | null,
): string | typeof PLAN_SPRINT_NONE | null {
  if (target === null) return task.trackerSprint ? PLAN_SPRINT_NONE : null;
  return trackerSprintIs(task.trackerSprint, target) ? null : target.path;
}

/** `true` for a task still to be done: not done, not canceled. */
export function isOpenTask(task: StreamTask): boolean {
  return task.status !== "done" && task.status !== "canceled";
}

/** What a stream needs from a sprint to make its deadline, from its burndown. */
export interface StreamNeed {
  /** SP per sprint to burn the rest by the end of `end`'s day. */
  need?: number;
  /** The deadline is behind: everything left is needed now. */
  overdue: boolean;
  /** The forecast's pace, SP per sprint (see `Burndown.forecast`). */
  pace?: number;
  /** SP left (open estimated tasks). */
  remaining: number;
}

/**
 * The stream's need from the sprint `sprintStart … sprintEnd` (`YYYY-MM-DD`), read off
 * its burndown (see `computeBurndown`) in the burndown's day weights — workdays, or the
 * team's person-days of each sprint (`capacity` of the sprints in `sprints`): the rest
 * spread over the weight of the days up to the deadline (from tomorrow; for a stream
 * not started yet, from its start), times the weight of the sprint's days up to the
 * deadline — so a sprint of holidays and leaves needs less, the one the deadline falls
 * in needs all that is left; past the deadline, the whole rest. A running sprint also
 * needs what was burnt in it so far, as it counts its done tasks as taken. The pace is
 * the forecast's over the sprint's weight.
 */
export function streamNeed(
  stream: Stream,
  tasks: readonly StreamTask[],
  today: string,
  sprints: readonly BurndownSprintInput[],
  basis: ForecastBasis,
  workCalendar: WorkCalendar,
  sprintStart: string,
  sprintEnd: string,
): StreamNeed {
  const burndown: Burndown = computeBurndown(
    tasks,
    stream.start,
    stream.end,
    today,
    sprints,
    basis,
    undefined,
    workCalendar,
  );
  const { remaining, weight, end } = burndown;
  const weightOf = (from: number, to: number): number => {
    let sum = 0;
    for (let day = from; day <= to; day++) sum += weight(day);
    return sum;
  };
  const from = dayNumber(sprintStart) as number;
  const to = dayNumber(sprintEnd) as number;
  const pace = burndown.forecast ? burndown.forecast.rate * weightOf(from, to) : undefined;
  if (end === undefined || remaining <= 0) return { overdue: false, pace, remaining };
  if (end <= burndown.today && burndown.today >= burndown.start)
    return { need: remaining, overdue: true, pace, remaining };
  if (from > end) return { need: 0, overdue: false, pace, remaining };
  // The days the rest is spread over: from tomorrow, or from the start of a stream not
  // started yet; only days off among them — each taken as a workday.
  const first = burndown.today < burndown.start ? burndown.start : burndown.today + 1;
  const left = weightOf(first, end);
  const share =
    left > 0
      ? weightOf(Math.max(from, first), Math.min(to, end)) / left
      : (Math.min(to, end) - Math.max(from, first) + 1) / Math.max(1, end - first + 1);
  // A running sprint: what it burnt already is part of what it took.
  let burnt = 0;
  for (let day = Math.max(from, burndown.start); day <= Math.min(to, burndown.today); day++)
    burnt += burndown.burnt[day - burndown.start] ?? 0;
  return { need: burnt + remaining * Math.max(0, share), overdue: false, pace, remaining };
}

/** A task on the plan screen with what the screen marks on it. */
export interface PlanTask {
  task: StreamTask;
  /** The stream the task is in; `null` — a tracker's issue no stream holds («Вне стримов»). */
  stream: Stream | null;
  place: TaskPlace;
  /** Assigned to somebody outside the stream's `performers`. */
  offPerformer: boolean;
  /**
   * For a task in the sprint: its open predecessors standing outside it — the sprint
   * takes a task whose wait is not taken with it. Empty elsewhere.
   */
  waitsFor: StreamTask[];
}

/** A stream's line of the plan. */
export interface PlanStream {
  stream: Stream;
  need: StreamNeed;
  /** SP of the stream's tasks in the sprint (not canceled, not out of its scope). */
  taken: number;
  /** Tasks of the stream in the sprint (in its scope) without an estimate. */
  unestimated: number;
  /** The stream's tasks in the sprint (not canceled). */
  tasks: PlanTask[];
  /** The stream's open tasks standing elsewhere — what may be taken in. */
  backlog: PlanTask[];
  /** SP the stream's `performers` can take in the sprint; absent without performers or velocity. */
  performersPoints?: number;
  /** The performers cannot take what the stream needs. */
  short: boolean;
}

/** A participant's line of the plan. */
export interface PlanPerson {
  capacity: PersonCapacity;
  /** SP the person can take (see `personPoints`); absent when neither a norm nor a rate is known. */
  points?: number;
  /** Where {@link points} come from. */
  source?: PointsSource;
  /** The norm scaled by availability, when the person has a norm. */
  normPoints?: number;
  /** SP of the sprint's tasks assigned to them. */
  taken: number;
  unestimated: number;
  tasks: PlanTask[];
}

/**
 * The tracker's issues no stream holds («Вне стримов»): those in the sprint (counted in
 * what is taken, the header's and the people's, not any stream's) and the rest — moved
 * out of it by the plan.
 */
export interface OutsideTasks {
  taken: number;
  unestimated: number;
  /** In the sprint (not canceled). */
  tasks: PlanTask[];
  /** Open, standing elsewhere. */
  backlog: PlanTask[];
}

export interface SprintPlan {
  streams: PlanStream[];
  /** The sprint's tasks in the tracker that no stream holds. */
  outside: OutsideTasks;
  persons: PlanPerson[];
  /** The sprint's tasks assigned to nobody among the participants. */
  unassigned: { taken: number; unestimated: number; tasks: PlanTask[] };
  taken: number;
  unestimated: number;
  /** The sum of the streams' needs. */
  need: number;
  /** What the sprint can take: the participants' SP summed; absent when nobody's is known. */
  target?: number;
}

/** A stream with its tasks and need, as the screen reads them. */
export interface PlanStreamInput {
  stream: Stream;
  tasks: readonly StreamTask[];
  need: StreamNeed;
}

/** Tracker key first (in key order), then by creation. */
function compareTasks(a: StreamTask, b: StreamTask): number {
  if (a.trackerKey && b.trackerKey) return compareTrackerKeys(a.trackerKey, b.trackerKey);
  if (a.trackerKey || b.trackerKey) return a.trackerKey ? -1 : 1;
  return a.created.localeCompare(b.created) || a.title.localeCompare(b.title);
}

const points = (tasks: readonly PlanTask[]): number =>
  tasks.reduce((sum, item) => sum + (item.task.estimate ?? 0), 0);
const unestimatedOf = (tasks: readonly PlanTask[]): number =>
  tasks.filter((item) => item.task.estimate === undefined).length;

/**
 * The plan of the sprint note `sprint`: each stream's tasks in it and its backlog, the
 * participants' load against what they can take, and the totals. `sprints` are the
 * project's sprint notes (to place the tasks), `capacity` the participants' lines of
 * the sprint, `rate` the team's SP per person-day — what a participant without a norm
 * takes per person-day (absent while too few sprints).
 * The backlog lists the open tasks standing in no sprint or in an ended one first,
 * then the ones planned elsewhere.
 */
export function buildSprintPlan(
  sprint: Sprint,
  streams: readonly PlanStreamInput[],
  sprints: readonly Sprint[],
  capacity: readonly PersonCapacity[],
  rate: number | undefined,
  today: string,
  outsideTasks: readonly StreamTask[] = [],
): SprintPlan {
  const pointsOf = (line: PersonCapacity): number | undefined => personPoints(line, rate)?.points;
  const all: PlanTask[] = [];
  const lines: PlanStream[] = streams.map(({ stream, tasks, need }) => {
    const inSprint: PlanTask[] = [];
    const backlog: PlanTask[] = [];
    for (const task of [...tasks].sort(compareTasks)) {
      if (task.status === "canceled") continue;
      const offPerformer =
        task.assigneePath !== null &&
        stream.performerPaths.length > 0 &&
        !stream.performerPaths.includes(task.assigneePath);
      const item: PlanTask = {
        task,
        stream,
        place: placeOf(task, sprints),
        offPerformer,
        waitsFor: [],
      };
      if (item.place.path === sprint.path) inSprint.push(item);
      else if (isOpenTask(task)) backlog.push(item);
    }
    const outside = new Map(backlog.map((item) => [item.task.path, item.task]));
    for (const item of inSprint) {
      if (!isOpenTask(item.task)) continue;
      item.waitsFor = item.task.dependsOnPaths.flatMap((path) => {
        const pred = outside.get(path);
        return pred ? [pred] : [];
      });
    }
    const waiting = (item: PlanTask): number =>
      item.place.name === undefined || (item.place.end !== undefined && item.place.end < today)
        ? 0
        : 1;
    backlog.sort((a, b) => waiting(a) - waiting(b));
    all.push(...inSprint);
    // The stream's own count leaves out what is not its work; the people's keep it.
    const inScope = inSprint.filter((item) => inStreamScope(item.task));
    let performersPoints: number | undefined;
    const performers = capacity.filter((line) => stream.performerPaths.includes(line.person.path));
    if (performers.some((line) => pointsOf(line) !== undefined)) {
      performersPoints = performers.reduce((sum, line) => sum + (pointsOf(line) ?? 0), 0);
    }
    return {
      stream,
      need,
      taken: points(inScope),
      unestimated: unestimatedOf(inScope),
      tasks: inSprint,
      backlog,
      performersPoints,
      short: performersPoints !== undefined && (need.need ?? 0) > performersPoints + 0.5,
    };
  });

  // The issues no stream holds: placed like a stream's tasks, counted in no stream.
  const offStreams: OutsideTasks = { taken: 0, unestimated: 0, tasks: [], backlog: [] };
  for (const task of [...outsideTasks].sort(compareTasks)) {
    if (task.status === "canceled") continue;
    const item: PlanTask = {
      task,
      stream: null,
      place: placeOf(task, sprints),
      offPerformer: false,
      waitsFor: [],
    };
    if (item.place.path === sprint.path) offStreams.tasks.push(item);
    else if (isOpenTask(task)) offStreams.backlog.push(item);
  }
  offStreams.taken = points(offStreams.tasks);
  offStreams.unestimated = unestimatedOf(offStreams.tasks);
  all.push(...offStreams.tasks);

  const persons: PlanPerson[] = capacity.map((line) => {
    const tasks = all.filter((item) => item.task.assigneePath === line.person.path);
    const own = personPoints(line, rate);
    return {
      capacity: line,
      points: own?.points,
      source: own?.source,
      normPoints: own?.normPoints,
      taken: points(tasks),
      unestimated: unestimatedOf(tasks),
      tasks,
    };
  });
  const participants = new Set(capacity.map((line) => line.person.path));
  const unassigned = all.filter(
    (item) => item.task.assigneePath === null || !participants.has(item.task.assigneePath),
  );
  return {
    streams: lines,
    outside: offStreams,
    persons,
    unassigned: {
      taken: points(unassigned),
      unestimated: unestimatedOf(unassigned),
      tasks: unassigned,
    },
    taken: points(all),
    unestimated: unestimatedOf(all),
    need: lines.reduce((sum, line) => sum + (line.need.need ?? 0), 0),
    target: persons.some((person) => person.points !== undefined)
      ? persons.reduce((sum, person) => sum + (person.points ?? 0), 0)
      : undefined,
  };
}

// --- The plan's drafts of a tracked task's fields (`plan_*`) ---------------------------

/**
 * `task` as the plan sees it: its estimate, assignee and status replaced by the plan's
 * (`plan_estimate`, `plan_assignee`, `plan_status`); the sprint is read by
 * {@link placeOf} as before. An unresolved `plan_assignee` is ignored.
 */
export function plannedTask(task: StreamTask): StreamTask {
  const planned: StreamTask = { ...task };
  if (task.planEstimate !== undefined) planned.estimate = task.planEstimate ?? undefined;
  if (task.planAssignee === PLAN_NONE) {
    planned.assignee = undefined;
    planned.assigneePath = null;
  } else if (task.planAssigneePath) {
    planned.assignee = task.planAssignee;
    planned.assigneePath = task.planAssigneePath;
  }
  if (task.planStatus !== undefined) planned.status = task.planStatus;
  return planned;
}

/** The `plan_estimate` that makes the plan's estimate `value`: `null` drops the field. */
export function planEstimateFor(
  task: StreamTask,
  value: number | null,
): number | typeof PLAN_NONE | null {
  if (value === (task.estimate ?? null)) return null;
  return value === null ? PLAN_NONE : value;
}

/** The `plan_assignee` that makes the plan's assignee `personPath` (`null` — nobody). */
export function planAssigneeFor(
  task: StreamTask,
  personPath: string | null,
): string | typeof PLAN_NONE | null {
  if (personPath === task.assigneePath) return null;
  return personPath === null ? PLAN_NONE : personPath;
}

/** The `plan_status` that makes the plan's status `status`. */
export function planStatusFor(task: StreamTask, status: TaskStatus): TaskStatus | null {
  return status === task.status ? null : status;
}

/** A field the tracker is to change; `create` — the whole task, not in the tracker yet. */
export type TrackerChangeField =
  | "create"
  | "title"
  | "description"
  | "link"
  | "sprint"
  | "estimate"
  | "assignee"
  | "status";

/** A change to make in the tracker: a field from what it holds to what the plan says. */
export interface TrackerChange {
  field: TrackerChangeField;
  /** What the tracker holds; `""` — nothing (a link to be made). */
  from: string;
  to: string;
  /** The link a `link` change is about — a task has one change per link. */
  link?: TrackerLinkChange;
  /**
   * The lines a `description` change takes out («− …») and puts in («+ …»); what goes with
   * a `create`.
   */
  lines?: string[];
}

/** A change's id within its task, as `TasksProvider.updateIssue` answers: the field, `link:<key>` for a link. */
export function trackerChangeKey(change: TrackerChange): string {
  return change.link ? `link:${change.link.key ?? change.link.id}` : change.field;
}

/** A change in words: «Спринт: S21 → S22». */
export function trackerChangeText(change: TrackerChange): string {
  const from = change.from ? `${change.from} → ` : "";
  return `${TRACKER_CHANGE_LABELS[change.field]}: ${from}${change.to}`;
}

export const TRACKER_CHANGE_LABELS: Record<TrackerChangeField, string> = {
  create: "Новая задача",
  title: "Название",
  description: "Описание",
  link: "Связь",
  sprint: "Спринт",
  estimate: "Оценка",
  assignee: "Исполнитель",
  status: "Статус",
};

const estimateText = (value: number | null | undefined): string =>
  value === null || value === undefined ? "без оценки" : `${formatEstimate(value)} SP`;

/** A description's change: how many lines go and come, and which. */
function descriptionChange({ from, to, diverged }: TrackerDescriptionChange): TrackerChange {
  const split = (text: string): string[] =>
    canonicalMarkdown(text)
      .split("\n")
      .filter((line) => line.trim().length > 0);
  const before = split(from);
  const after = split(to);
  const pairs = commonPairs(before, after);
  const kept = new Set(pairs.map(([i]) => i));
  const held = new Set(pairs.map(([, j]) => j));
  const gone = before.filter((_, i) => !kept.has(i));
  const come = after.filter((_, j) => !held.has(j));
  const counts = [
    ...(come.length > 0 ? [`+${come.length}`] : []),
    ...(gone.length > 0 ? [`−${gone.length}`] : []),
  ].join(" ");
  const text = after.length === 0 ? "убрать" : `${counts || "переставлено"} стр.`;
  return {
    field: "description",
    from: "",
    to: diverged ? `${text} — в Jira его тоже изменили, отправка заменит их правку` : text,
    lines: [...gone.map((line) => `− ${line}`), ...come.map((line) => `+ ${line}`)],
  };
}

/**
 * The creation of the local task `task` in the stream's epic `epic` as a change to make in
 * the tracker, with what goes along; `null` for a task that is not to go there: tracked
 * already, kept local (`local_only`), canceled or out of the stream's scope. `siblings` —
 * every task of its folder; `description` — its note's.
 */
export function trackerCreation(
  task: StreamTask,
  epic: string,
  siblings: readonly StreamTask[],
  sprints: readonly Sprint[],
  personName: (path: string) => string,
  description: string,
): TrackerChange | null {
  if (isTrackerTask(task) || task.localOnly || task.status === "canceled") return null;
  if (!inStreamScope(task) || task.title.trim().length === 0) return null;
  const place = placeOf(task, sprints);
  const about = [
    `в ${epic}`,
    ...(task.flags.includes("draft") ? ["черновик"] : []),
    ...(task.estimate !== undefined ? [estimateText(task.estimate)] : []),
    ...(task.assigneePath ? [personName(task.assigneePath)] : []),
    ...(place.path !== null && place.name ? [place.name] : []),
    ...(task.status !== "todo" ? [TASK_STATUS_LABELS[task.status]] : []),
  ];
  const named = (other: StreamTask): string =>
    `${other.trackerKey ? `${other.trackerKey} ` : ""}«${shortTitle(other.title)}»`;
  // The links kept here (`local_depends_on`) do not go with it.
  const waits = siblings.filter(
    (other) =>
      task.dependsOnPaths.includes(other.path) && !task.localDependsOnPaths.includes(other.path),
  );
  const waiting = siblings.filter(
    (other) =>
      other.dependsOnPaths.includes(task.path) && !other.localDependsOnPaths.includes(task.path),
  );
  return {
    field: "create",
    from: "",
    to: about.join(" · "),
    lines: [
      ...waits.map((other) => `Ждёт ${named(other)}`),
      ...waiting.map((other) => `Её ждёт ${named(other)}`),
      ...description.split("\n").filter((line) => line.trim().length > 0),
    ],
  };
}

/**
 * `task` as it is once its issue `issue` is made in the tracker, which then holds only the
 * title and the description: the estimate, the assignee and the status are drafts
 * (`plan_*`) to send next — as `ProjectsRepository.linkTaskToTracker` writes the note.
 */
export function createdTask(
  task: StreamTask,
  issue: { id: string; key: string; url: string },
): StreamTask {
  return {
    ...task,
    trackerId: issue.id,
    trackerKey: issue.key,
    trackerUrl: issue.url,
    trackerTitle: task.title,
    estimate: undefined,
    planEstimate: task.estimate,
    assignee: undefined,
    assigneePath: null,
    planAssignee: task.assignee,
    planAssigneePath: task.assigneePath,
    status: "todo",
    planStatus: task.status === "todo" ? undefined : task.status,
  };
}

/**
 * What is to change in the tracker for the tracked task `task` (read as the note
 * holds it, not {@link plannedTask}): its title, description and links edited here since the last
 * pull, and each `plan_*` field differing from the tracker's value. `[]` for a local task — it is not in the tracker. `personName` names a person
 * by their note's path.
 */
export function trackerChanges(
  task: StreamTask,
  sprints: readonly Sprint[],
  personName: (path: string) => string,
): TrackerChange[] {
  if (!isTrackerTask(task)) return [];
  const out: TrackerChange[] = [];
  if (task.trackerTitle !== undefined && task.trackerTitle !== task.title) {
    out.push({ field: "title", from: task.trackerTitle, to: task.title });
  }
  if (task.trackerDescriptionChange) {
    out.push(descriptionChange(task.trackerDescriptionChange));
  }
  for (const link of task.trackerLinkChanges ?? []) {
    const waits = `ждёт ${link.key ? `${link.key} ` : ""}«${shortTitle(link.title)}»`;
    out.push({
      field: "link",
      from: link.added ? "" : waits,
      to: link.added ? waits : "убрать",
      link,
    });
  }
  const place = placeOf(task, sprints);
  if (place.local && place.diverges) {
    out.push({
      field: "sprint",
      from: task.trackerSprint?.name ?? "без спринта",
      to: place.name ?? "без спринта",
    });
  }
  if (task.planEstimate !== undefined && task.planEstimate !== (task.estimate ?? null)) {
    out.push({
      field: "estimate",
      from: estimateText(task.estimate),
      to: estimateText(task.planEstimate),
    });
  }
  const planned =
    task.planAssignee === PLAN_NONE
      ? null
      : task.planAssigneePath
        ? task.planAssigneePath
        : undefined;
  if (planned !== undefined && planned !== task.assigneePath) {
    out.push({
      field: "assignee",
      from: task.assigneePath ? personName(task.assigneePath) : "никто",
      to: planned ? personName(planned) : "никто",
    });
  }
  if (task.planStatus !== undefined && task.planStatus !== task.status) {
    out.push({
      field: "status",
      from: TASK_STATUS_LABELS[task.status],
      to: TASK_STATUS_LABELS[task.planStatus],
    });
  }
  return out;
}

/**
 * Takes `changes` (`null` — every one) back from `task` as read, after they were taken
 * back from what it was read from — a list going on with it needs no new reading.
 */
export function forgetTrackerChanges(
  task: StreamTask,
  changes: readonly TrackerChange[] | null,
): void {
  const has = (field: TrackerChangeField): boolean =>
    changes === null || changes.some((change) => change.field === field);
  if (has("title") && task.trackerTitle !== undefined) task.title = task.trackerTitle;
  if (has("description")) task.trackerDescriptionChange = undefined;
  if (has("sprint")) {
    task.planSprint = undefined;
    task.planSprintPath = null;
  }
  if (has("estimate")) task.planEstimate = undefined;
  if (has("assignee")) {
    task.planAssignee = undefined;
    task.planAssigneePath = null;
  }
  if (has("status")) task.planStatus = undefined;
  const all = task.trackerLinkChanges ?? [];
  const links = changes === null ? all : changes.flatMap((change) => change.link ?? []);
  task.dependsOnPaths = withoutLinkChanges(task.dependsOnPaths, links);
  task.trackerLinkChanges = all.filter((link) => !links.some((gone) => gone.id === link.id));
}

/** What the tracker holds of a task after a pull, to settle the plan's drafts against. */
export interface TrackerFields {
  status: TaskStatus;
  estimate: number | null;
  /** The assignee's person note; `undefined` — unknown (no person stands for them). */
  assigneePath: string | null | undefined;
  /** The tracker's sprint; `undefined` — unknown (the site has no sprints field). */
  sprint: TaskSprint | null | undefined;
}

/**
 * The `plan_*` fields of `task` the tracker has caught up with — each saying what the
 * tracker now holds, so the draft is spent and would only hide the tracker's later
 * changes. The pull drops them.
 */
export function settledPlanFields(
  task: StreamTask,
  tracker: TrackerFields,
  sprints: readonly Sprint[],
): string[] {
  const out: string[] = [];
  if (task.planStatus !== undefined && task.planStatus === tracker.status) out.push("plan_status");
  if (task.planEstimate !== undefined && task.planEstimate === tracker.estimate) {
    out.push("plan_estimate");
  }
  if (task.planAssignee !== undefined && tracker.assigneePath !== undefined) {
    const planned = task.planAssignee === PLAN_NONE ? null : (task.planAssigneePath ?? undefined);
    if (planned !== undefined && planned === tracker.assigneePath) out.push("plan_assignee");
  }
  if (task.planSprint !== undefined && tracker.sprint !== undefined) {
    if (task.planSprint === PLAN_NONE) {
      if (tracker.sprint === null) out.push("plan_sprint");
    } else {
      const note = sprints.find((sprint) => sprint.path === task.planSprintPath);
      if (note && tracker.sprint && trackerSprintIs(tracker.sprint, note)) out.push("plan_sprint");
    }
  }
  return out;
}

// --- The drafts of issues no stream holds («Вне стримов») -----------------------------

/**
 * The plan's drafts of a tracker's issue no task note stands for — the `plan_*` of a
 * task note, kept in the plugin's data instead (`outsidePlans`, by the card's path
 * `jira:<id>`), with paths for the links.
 */
export interface OutsidePlan {
  /** A sprint note's path, or {@link PLAN_NONE}. */
  sprint?: string;
  /** Story points, or {@link PLAN_NONE}. */
  estimate?: number | typeof PLAN_NONE;
  /** A person note's path, or {@link PLAN_NONE}. */
  assignee?: string;
  status?: TaskStatus;
}

export type OutsidePlanField = keyof OutsidePlan;

/** The path a card of an issue no stream holds goes by — no note stands behind it. */
export function outsidePath(issueId: string): string {
  return `jira:${issueId}`;
}

/** `true` for the path of such a card (see {@link outsidePath}). */
export function isOutsidePath(path: string): boolean {
  return path.startsWith("jira:");
}

/** The stored drafts read defensively: unknown fields and values dropped, empty ones too. */
export function sanitizeOutsidePlans(raw: unknown): Record<string, OutsidePlan> {
  const out: Record<string, OutsidePlan> = {};
  if (typeof raw !== "object" || raw === null) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isOutsidePath(key) || typeof value !== "object" || value === null) continue;
    const item = value as Record<string, unknown>;
    const plan: OutsidePlan = {};
    if (typeof item.sprint === "string" && item.sprint) plan.sprint = item.sprint;
    if (
      item.estimate === PLAN_NONE ||
      (typeof item.estimate === "number" && Number.isFinite(item.estimate))
    ) {
      plan.estimate = item.estimate;
    }
    if (typeof item.assignee === "string" && item.assignee) plan.assignee = item.assignee;
    if ((TASK_STATUSES as readonly unknown[]).includes(item.status)) {
      plan.status = item.status as TaskStatus;
    }
    if (Object.keys(plan).length > 0) out[key] = plan;
  }
  return out;
}

/**
 * An issue no stream holds as a task of the plan: tracked (so the screen writes it as
 * drafts), standing in the tracker's sprint `sprint` it was read from, with the drafts
 * `plan` laid over it as a note's `plan_*` would be — read it through
 * {@link plannedTask} as the others.
 */
export function outsideTask(
  issue: TrackerSprintTask,
  status: TaskStatus,
  assigneePath: string | null,
  sprint: TaskSprint,
  plan: OutsidePlan | undefined,
): StreamTask {
  const task: StreamTask = {
    path: outsidePath(issue.id),
    title: issue.title,
    status,
    estimate: issue.estimate,
    assignee: issue.assignee?.displayName,
    assigneePath,
    dependsOn: [],
    dependsOnPaths: [],
    localDependsOn: [],
    localDependsOnPaths: [],
    danglingDependsOn: [],
    flags: [],
    localOnly: false,
    created: "",
    tracker: "jira",
    trackerId: issue.id,
    trackerKey: issue.key,
    trackerUrl: issue.url,
    trackerStatus: issue.status.name,
    pullRequests: [],
    trackerSprint: sprint,
    planSprintPath: null,
    substreamPath: null,
  };
  if (plan?.sprint !== undefined) {
    task.planSprint = plan.sprint;
    if (plan.sprint !== PLAN_NONE) task.planSprintPath = plan.sprint;
  }
  if (plan?.estimate !== undefined) {
    task.planEstimate = plan.estimate === PLAN_NONE ? null : plan.estimate;
  }
  if (plan?.assignee !== undefined) {
    task.planAssignee = plan.assignee;
    task.planAssigneePath = plan.assignee === PLAN_NONE ? null : plan.assignee;
  }
  if (plan?.status !== undefined) task.planStatus = plan.status;
  return task;
}
