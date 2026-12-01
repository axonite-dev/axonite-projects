import type { Stream } from "@/model";
import { personPoints, type PersonCapacity, type PointsSource } from "@/capacity";
import { Burndown, BurndownSprintInput, computeBurndown, ForecastBasis } from "@/burndown";
import { compareTrackerKeys, PLAN_SPRINT_NONE, StreamTask, TaskSprint } from "@/tasks";
import type { Sprint } from "@/teams";

/**
 * Sprint planning — pure logic of the sprint plan screen (`SprintPlanView.ts`).
 *
 * A task's sprint is the tracker's (`tracker_sprint*`, written by the pull) unless the
 * task is **planned** locally: `plan_sprint` links to a sprint note (or says `none` —
 * no sprint), and wins. The plan is a draft that never goes to the tracker; where it
 * differs from the tracker's sprint the task is marked «≠ Jira».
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
  /** The local plan differs from the tracker's sprint. */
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
        diverges: tracker !== undefined && !trackerSprintIs(tracker, note),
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
 * The stream's need read off its burndown (see `computeBurndown`): the required pace
 * per sprint; for a stream not started yet, the rest spread evenly from its start to
 * its end; past the deadline, the whole rest.
 */
export function streamNeed(
  stream: Stream,
  tasks: readonly StreamTask[],
  today: string,
  calendar: readonly BurndownSprintInput[],
  basis: ForecastBasis,
): StreamNeed {
  const burndown: Burndown = computeBurndown(
    tasks,
    stream.start,
    stream.end,
    today,
    calendar,
    basis,
  );
  const { remaining, sprintDays } = burndown;
  const pace = burndown.forecast ? burndown.forecast.rate * sprintDays : undefined;
  if (burndown.required)
    return { need: burndown.required.perSprint, overdue: false, pace, remaining };
  if (burndown.end === undefined || remaining <= 0) return { overdue: false, pace, remaining };
  if (burndown.today < burndown.start) {
    const days = burndown.end - burndown.start + 1;
    return { need: (remaining / Math.max(1, days)) * sprintDays, overdue: false, pace, remaining };
  }
  return { need: remaining, overdue: true, pace, remaining };
}

/** A task on the plan screen with what the screen marks on it. */
export interface PlanTask {
  task: StreamTask;
  stream: Stream;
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
  /** SP of the stream's tasks in the sprint (not canceled). */
  taken: number;
  /** Tasks of the stream in the sprint without an estimate. */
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

export interface SprintPlan {
  streams: PlanStream[];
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
    let performersPoints: number | undefined;
    const performers = capacity.filter((line) => stream.performerPaths.includes(line.person.path));
    if (performers.some((line) => pointsOf(line) !== undefined)) {
      performersPoints = performers.reduce((sum, line) => sum + (pointsOf(line) ?? 0), 0);
    }
    return {
      stream,
      need,
      taken: points(inSprint),
      unestimated: unestimatedOf(inSprint),
      tasks: inSprint,
      backlog,
      performersPoints,
      short: performersPoints !== undefined && (need.need ?? 0) > performersPoints + 0.5,
    };
  });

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
