/**
 * The burndown of a stream's tasks: the story points left day by day against the
 * plan to the stream's `end` — burning on the project's workdays only. Pure logic — the drawing is
 * `renderBurndown` in `BurndownChart.ts`.
 *
 * Days are the axis' cells; a **boundary** `b` is the moment between them — `0` before
 * the first day, `b` the end of day `b - 1`. The fact is read at the boundaries:
 * a task is in scope from the day it was created (the tracker's `tracker_created`, else
 * the note's `created`; before the first day — from boundary 0), a `done` one burns on
 * the day it `finished`, a `canceled` one leaves the scope that day. Only tasks with an
 * estimate count; a closed task without `finished` cannot be placed and is left out.
 * Estimates are today's — there is no history of them.
 */

import { isDayOff, PLAIN_WEEK, WorkCalendar } from "@/calendar";
import { withPlannedEstimate, type StreamTask } from "@/tasks";
import type { Team } from "@/teams";

const DAY_MS = 86_400_000;
/**
 * Without sprints to read the pace by, the forecast's pace is the points burnt over
 * this many last days (today included).
 */
export const FORECAST_WINDOW = 14;
/** The forecast's sprint windows the summary's switch steps through; 0 = every sprint. */
export const FORECAST_SPRINT_WINDOWS = [1, 2, 0] as const;

/** What the forecast's pace is read from: a statistic over the last ended sprints. */
export interface ForecastBasis {
  stat: "median" | "mean";
  /** How many last ended sprints; 0 = every one since the axis' start. */
  window: number;
}

export const DEFAULT_FORECAST_BASIS: ForecastBasis = { stat: "median", window: 2 };

/** A sprint of the stream's calendar (`YYYY-MM-DD`, inclusive). */
export interface BurndownSprintInput {
  /** The tracker's sprint id (`jira_sprint` / `tracker_sprint_id`), when known. */
  id?: string;
  name: string;
  start: string;
  end: string;
  /** The team's person-days in the sprint (`capacity_days`, else computed), when known. */
  capacity?: number;
}

/** A sprint on the axis with the stream's points burnt in it. */
export interface SprintBurn {
  name: string;
  start: number;
  end: number;
  /** The sprint's workdays by the project's calendar. */
  workdays: number;
  /** The team's person-days in it, when known (see {@link BurndownSprintInput.capacity}). */
  capacity?: number;
  /** The stream's `done` points `finished` within the sprint's days. */
  done: number;
  /** The sprint is over (it ended before today). */
  ended: boolean;
  /**
   * A sprint not over yet: the points of the stream's tasks (not canceled) the tracker
   * puts in it now — what was taken into it. Absent for an ended one: a task keeps only
   * its last sprint, so what a past sprint took is not known.
   */
  taken?: number;
  /**
   * The stream's tasks were worked on in it: a task's work window (`started` …
   * `finished`, open while not closed) overlaps the sprint, or the tracker holds a task
   * in it. A sprint without is not the stream's and stays out of the forecast's pace.
   */
  active: boolean;
}

/**
 * A line from today's point down to zero: every day after today burns `rate` SP per
 * unit of its weight — a workday 1, a day off 0, or, by sprints' capacity, the sprint's
 * person-days spread over its workdays (see {@link Burndown.units}). `points[k]` is its
 * value at boundary `from + k` (`from` — the end of today), down to boundary `to`
 * (fractional) where it reaches zero, on day `finish`.
 */
export interface BurnLine {
  rate: number;
  from: number;
  points: number[];
  to: number;
  finish: number;
}

/** A line still above zero after this many days is not drawn (the pace is all but nil). */
const MAX_LINE_DAYS = 3650;

/** Without sprints, the length of a sprint the ruler's SP per sprint is spread over. */
export const DEFAULT_SPRINT_DAYS = 14;
/** The forecast stretches the axis at most this many days past today. */
const FORECAST_HORIZON = 365;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})/;

/** A `YYYY-MM-DD…` value's day as a whole number of days; `undefined` when it has none. */
export function dayNumber(value: string | undefined): number | undefined {
  const match = value === undefined ? null : DAY_RE.exec(value.trim());
  if (!match) return undefined;
  return Math.round(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS);
}

/** A day number as `YYYY-MM-DD`. */
export function dayString(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** A day number's weekday, 0 = Sunday. */
export function weekday(day: number): number {
  return new Date(day * DAY_MS).getUTCDay();
}

export interface Burndown {
  /** The first day of the axis. */
  start: number;
  /** The number of days on the axis (at least one). */
  days: number;
  /** The stream's `end` (the deadline), when it has one. */
  end?: number;
  /** Today, as a day number (may lie off the axis). */
  today: number;
  /**
   * The points left at boundaries `0 … actual.length - 1` — up to the end of today, or
   * the axis' end, whichever is earlier.
   */
  actual: number[];
  /** Points added to the scope on each day of the axis (by index). */
  added: number[];
  /** Points burnt (done) on each day. */
  burnt: number[];
  /** Points taken out of the scope (canceled) on each day. */
  dropped: number[];
  /**
   * The plan: from `value` at `from` (the first boundary with points in scope) to zero
   * at the end of the deadline's day (`to`), burning evenly over the workdays of the
   * project's calendar — flat over weekends and holidays (straight when the window has
   * no workday). `points[i]` is its value at boundary `from + i`. A window starting
   * after today starts from today's remainder. Absent without a deadline or any scope
   * before it (see {@link planLine}).
   */
  ideal?: { from: number; value: number; to: number; points: number[] };
  /**
   * The forecast: the points left today burnt at the pace of the counted sprints (or of
   * the last {@link FORECAST_WINDOW} days) — a {@link BurnLine} from today's point,
   * broken by the days' weights (it may run past the axis when the finish is further
   * than {@link FORECAST_HORIZON}); `rate` is SP per unit of weight. Absent before the
   * start, with nothing left, or when nothing was burnt (then {@link stalled}).
   */
  forecast?: {
    /**
     * What the pace was read from: the sprints counted (their statistic `perSprint` SP
     * a sprint of {@link sprintUnits}, their mean length `sprintDays`), or the last
     * `days` days when there are none.
     */
    basis:
      | { kind: "sprints"; counted: number; perSprint: number; sprintDays: number }
      | { kind: "days"; days: number };
  } & BurnLine;
  /**
   * The ruler: what if the stream took `perSprint` SP a sprint of {@link sprintUnits} —
   * a {@link BurnLine} like the forecast's, at `perSprint / sprintUnits` a unit.
   */
  ruler?: { perSprint: number } & BurnLine;
  /**
   * What a day weighs: `capacity` — the sprint's person-days spread over its workdays
   * (the counted sprints all have their capacity; a day in no sprint with one takes
   * their mean per workday), `workdays` — a workday 1. A day off weighs 0 either way.
   */
  units: "workdays" | "capacity";
  /** A day's weight in {@link units} (a day number); 0 for a day off. */
  weight: (day: number) => number;
  /**
   * A sprint's weight in {@link units}: the counted sprints' mean person-days (or
   * workdays), else every sprint's workdays, else those of {@link DEFAULT_SPRINT_DAYS}.
   */
  sprintUnits: number;
  /** A sprint's length in days: the forecast's sprints' mean, else every sprint's, else 14. */
  sprintDays: number;
  /**
   * What it takes to make the deadline: the points left today burnt by the end of
   * `end`'s day — `perSprint` SP a sprint of {@link sprintUnits}, over the weight of
   * the `days` days from tomorrow (that make `sprints` sprints of {@link sprintDays}).
   * Absent without a deadline, before the start, with nothing left, or when the
   * deadline is today or past (`days` ≤ 0 is not given).
   */
  required?: { perSprint: number; days: number; sprints: number };
  /** Nothing was burnt in the forecast's window while points are left. */
  stalled: boolean;
  /** The sprints the pace could be read from (those ending on or after the axis' start). */
  sprints: SprintBurn[];
  /** The forecast's basis as asked (its window may be wider than the sprints there are). */
  basisAsked: ForecastBasis;
  /** The scope now (points not canceled). */
  scope: number;
  /** Points left now. */
  remaining: number;
  /** Tasks without an estimate — not on the chart. */
  unestimated: number;
  /** Closed tasks with an estimate but no `finished` — not on the chart. */
  undated: number;
}

interface TaskSpan {
  points: number;
  /** Day index (relative to the axis' start) it entered the scope; negative = before. */
  added: number;
  /** Day index it was closed, when it is. */
  closed?: number;
  canceled: boolean;
}

/** The workdays among days `from … to` (inclusive) by the calendar. */
function workdaysBetween(from: number, to: number, calendar: WorkCalendar): number {
  let count = 0;
  for (let day = from; day <= to; day++) if (!isDayOff(day, calendar)) count++;
  return count;
}

/**
 * The plan's values at boundaries `from … to`: `value` burnt evenly over the workdays
 * between them (day `start + b` lies between boundaries `b` and `b + 1`), every day
 * when none of them is a workday.
 */
function planPoints(
  value: number,
  start: number,
  from: number,
  to: number,
  calendar: WorkCalendar,
): number[] {
  const burns: boolean[] = [];
  for (let b = from; b < to; b++) burns.push(!isDayOff(start + b, calendar));
  const workdays = burns.filter(Boolean).length;
  const share = workdays > 0 ? burns.map((w) => (w ? 1 : 0)) : burns.map(() => 1);
  const total = workdays > 0 ? workdays : burns.length;
  const points = [value];
  let done = 0;
  for (const s of share) {
    done += s;
    points.push(total > 0 ? value * (1 - done / total) : 0);
  }
  return points;
}

/**
 * The plan of a window from boundary `from` to boundary `to` (relative to the axis'
 * `start`) over the fact `actual`: from the first boundary at or after `from` with
 * points left — today's remainder at `from` when the window starts after today (a
 * boundary before the axis reads as its first) — down to zero at `to`, burning on
 * workdays only. `undefined` for an empty window or no points. Also the preview of the
 * plan's ends being dragged on the chart.
 */
export function planLine(
  actual: readonly number[],
  start: number,
  from: number,
  to: number,
  calendar: WorkCalendar = PLAIN_WEEK,
): Burndown["ideal"] {
  if (to <= from || actual.length === 0) return undefined;
  if (from >= actual.length) {
    const value = actual[actual.length - 1];
    return value > 0
      ? { from, value, to, points: planPoints(value, start, from, to, calendar) }
      : undefined;
  }
  for (let b = Math.max(0, from); b < Math.min(to, actual.length); b++) {
    if (actual[b] > 0)
      return {
        from: b,
        value: actual[b],
        to,
        points: planPoints(actual[b], start, b, to, calendar),
      };
  }
  return undefined;
}

/** The plan's value at boundary `b`; `undefined` outside it. */
export function idealAt(burndown: Burndown, b: number): number | undefined {
  const ideal = burndown.ideal;
  if (!ideal || b < ideal.from || b > ideal.to) return undefined;
  const i = b - ideal.from;
  const lo = Math.floor(i);
  const at = ideal.points[lo];
  if (lo === i || lo + 1 >= ideal.points.length) return at;
  return at + (ideal.points[lo + 1] - at) * (i - lo);
}

/** The forecast's value at boundary `b`; `undefined` outside it (before today, past zero). */
export function forecastAt(burndown: Burndown, b: number): number | undefined {
  return burnLineAt(burndown.forecast, b);
}

/** The ruler's value at boundary `b`; `undefined` outside it. */
export function rulerAt(burndown: Burndown, b: number): number | undefined {
  return burnLineAt(burndown.ruler, b);
}

/** A {@link BurnLine}'s value at boundary `b`; `undefined` outside it. */
export function burnLineAt(line: BurnLine | undefined, b: number): number | undefined {
  if (!line || b < line.from || b > line.to) return undefined;
  const k = b - line.from;
  const lo = Math.floor(k);
  const last = line.points.length - 1;
  if (lo >= last) {
    // The last day: from its first boundary down to zero at `to`.
    const span = line.to - (line.from + last);
    return span > 0 ? line.points[last] * (1 - (k - last) / span) : 0;
  }
  const at = line.points[lo];
  return Math.max(0, at + (line.points[lo + 1] - at) * (k - lo));
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The team whose sprints are the stream's calendar: the one whose sprint notes share
 * the most Jira sprints with the tasks (`jira_sprint` ↔ `tracker_sprint_id`), if any.
 */
export function burndownTeam(
  tasks: readonly StreamTask[],
  teams: readonly Team[],
): Team | undefined {
  const ids = new Set(tasks.flatMap((task) => (task.trackerSprint ? [task.trackerSprint.id] : [])));
  let best: Team | undefined;
  let bestCount = 0;
  for (const team of teams) {
    const count = team.sprints.filter((s) => s.jiraSprint && ids.has(s.jiraSprint)).length;
    if (count > bestCount) {
      best = team;
      bestCount = count;
    }
  }
  return best;
}

/**
 * The stream's sprint calendar: the dated sprints of the project's team whose sprint
 * notes share the most Jira sprints with the tasks (`jira_sprint` ↔ `tracker_sprint_id`)
 * — a sprint nothing of the stream was closed in is still there —, else the tasks' own
 * dated sprints.
 */
export function burndownSprints(
  tasks: readonly StreamTask[],
  teams: readonly Team[],
  /** The team's person-days by sprint note path (see {@link BurndownSprintInput.capacity}). */
  capacities?: ReadonlyMap<string, number>,
): BurndownSprintInput[] {
  const best = burndownTeam(tasks, teams);
  if (best) {
    return best.sprints.flatMap((s) =>
      s.start && s.end
        ? [
            {
              id: s.jiraSprint,
              name: s.title,
              start: s.start,
              end: s.end,
              capacity: capacities?.get(s.path),
            },
          ]
        : [],
    );
  }
  const byId = new Map<string, BurndownSprintInput>();
  for (const task of tasks) {
    const sprint = task.trackerSprint;
    if (sprint?.start && sprint.end && !byId.has(sprint.id)) {
      byId.set(sprint.id, {
        id: sprint.id,
        name: sprint.name,
        start: sprint.start,
        end: sprint.end,
      });
    }
  }
  return [...byId.values()];
}

/**
 * The burndown of `allTasks` (every task of the stream, whatever the board's filter;
 * those flagged `out_of_scope` left out) for
 * a stream planned `streamStart` … `streamEnd` (`YYYY-MM-DD`, either may be absent),
 * read on `today` (`YYYY-MM-DD`). The forecast's pace is `basis` over the ended
 * `sprints`; with none of them since the axis' start, the last {@link FORECAST_WINDOW} days.
 */
export function computeBurndown(
  allTasks: readonly StreamTask[],
  streamStart: string | undefined,
  streamEnd: string | undefined,
  today: string,
  sprintCalendar: readonly BurndownSprintInput[] = [],
  basis: ForecastBasis = DEFAULT_FORECAST_BASIS,
  /** The ruler's SP per sprint; none when absent or not positive. */
  ruler?: number,
  /** The project's work calendar: the plan burns on its workdays only. */
  calendar: WorkCalendar = PLAIN_WEEK,
  /**
   * The plan line's own window (a substream's dates, `YYYY-MM-DD`): the line runs from
   * its start (else the axis') to zero at the end of its end's day — none without an
   * end. Absent — the stream's. The axis is widened to it; the deadline stays `streamEnd`.
   */
  planWindow?: { start?: string; end?: string },
): Burndown {
  // A task flagged out of the stream's scope counts nowhere (`inStreamScope`).
  // A tracked task's estimate not sent to the tracker yet counts already.
  const tasks = allTasks
    .filter((task) => !task.flags.includes("out_of_scope"))
    .map(withPlannedEstimate);
  const todayDay = dayNumber(today) as number;
  let unestimated = 0;
  let undated = 0;
  const raw: Array<{ points: number; added?: number; closed?: number; canceled: boolean }> = [];
  for (const task of tasks) {
    if (task.estimate === undefined) {
      if (task.status !== "canceled") unestimated++;
      continue;
    }
    const closedStatus = task.status === "done" || task.status === "canceled";
    const added = dayNumber(task.trackerCreated ?? task.created);
    let closed: number | undefined;
    if (closedStatus) {
      closed = dayNumber(task.finished);
      if (closed === undefined) {
        undated++;
        continue;
      }
      if (added !== undefined && closed < added) closed = added;
    }
    raw.push({ points: task.estimate, added, closed, canceled: task.status === "canceled" });
  }

  const known = raw.flatMap((t) => [t.added, t.closed]).filter((d): d is number => d !== undefined);
  const end = dayNumber(streamEnd);
  const axisStart =
    dayNumber(streamStart) ??
    (raw.some((t) => t.added !== undefined)
      ? Math.min(...raw.flatMap((t) => (t.added === undefined ? [] : [t.added])))
      : Math.min(todayDay, end ?? todayDay));
  const planStart = dayNumber(planWindow?.start);
  const planEnd = planWindow ? dayNumber(planWindow.end) : end;
  const start = Math.min(
    axisStart,
    ...(planStart === undefined ? [] : [planStart]),
    ...(planWindow && planEnd !== undefined ? [planEnd] : []),
  );
  let last = Math.max(start, todayDay, end ?? start, planEnd ?? start, ...known);

  // Points done within [from, to] (days, inclusive).
  const burntBetween = (from: number, to: number): number =>
    raw.reduce(
      (sum, t) =>
        !t.canceled && t.closed !== undefined && t.closed >= from && t.closed <= to
          ? sum + t.points
          : sum,
      0,
    );
  // What the tracker puts in a sprint now: by its id, else by its dates.
  const takenInto = (sprint: BurndownSprintInput): number =>
    tasks.reduce((sum, task) => {
      const own = task.trackerSprint;
      if (!own || task.estimate === undefined || task.status === "canceled") return sum;
      const same = sprint.id !== undefined ? own.id === sprint.id : own.start === sprint.start;
      return same ? sum + task.estimate : sum;
    }, 0);
  // The stream's work windows (a task never started has none).
  const windows = tasks.flatMap((task) => {
    const closedStatus = task.status === "done" || task.status === "canceled";
    const finished = dayNumber(task.finished);
    const from = dayNumber(task.started) ?? finished;
    if (from === undefined) return [];
    const to = finished ?? (closedStatus ? from : todayDay);
    return [{ from, to: Math.max(from, to) }];
  });
  const workedIn = (sprint: BurndownSprintInput, from: number, to: number): boolean =>
    windows.some((w) => w.from <= to && w.to >= from) ||
    (sprint.id !== undefined && tasks.some((task) => task.trackerSprint?.id === sprint.id));
  const sprints: SprintBurn[] = sprintCalendar
    .flatMap((sprint) => {
      const from = dayNumber(sprint.start);
      const to = dayNumber(sprint.end);
      if (from === undefined || to === undefined || to < from || to < start) return [];
      return [
        {
          name: sprint.name,
          start: from,
          end: to,
          workdays: workdaysBetween(from, to, calendar),
          capacity:
            sprint.capacity !== undefined && sprint.capacity > 0 ? sprint.capacity : undefined,
          done: burntBetween(from, to),
          ended: to < todayDay,
          taken: to < todayDay ? undefined : takenInto(sprint),
          active: workedIn(sprint, from, to),
        },
      ];
    })
    .sort((a, b) => a.start - b.start);

  // The pace: the last ended sprints the stream was worked in — by their capacity when
  // every one of them has it, else by their workdays.
  const remaining = raw.reduce((sum, t) => (t.closed === undefined ? sum + t.points : sum), 0);
  const ended = sprints.filter((sprint) => sprint.ended && sprint.active);
  const counted = basis.window > 0 ? ended.slice(-basis.window) : ended;
  const mean = (values: readonly number[]): number =>
    values.reduce((sum, v) => sum + v, 0) / values.length;
  const stat = (values: readonly number[]): number =>
    basis.stat === "mean" ? mean(values) : median(values);
  const units: Burndown["units"] =
    counted.length > 0 && counted.every((sprint) => sprint.capacity !== undefined)
      ? "capacity"
      : "workdays";
  const lengths = sprints.map((sprint) => sprint.end - sprint.start + 1);
  const sprintDays =
    counted.length > 0
      ? mean(counted.map((sprint) => sprint.end - sprint.start + 1))
      : lengths.length > 0
        ? mean(lengths)
        : DEFAULT_SPRINT_DAYS;
  const sprintUnits = Math.max(
    1e-9,
    units === "capacity"
      ? mean(counted.map((sprint) => sprint.capacity as number))
      : counted.length > 0
        ? mean(counted.map((sprint) => sprint.workdays))
        : sprints.length > 0
          ? mean(sprints.map((sprint) => sprint.workdays))
          : workdaysBetween(todayDay + 1, todayDay + DEFAULT_SPRINT_DAYS, calendar),
  );

  // What a day weighs: by capacity, the person-days of its sprint over the sprint's
  // workdays (a day in no sprint with a capacity — their mean per workday).
  const perWorkday = sprints
    .filter((sprint) => sprint.capacity !== undefined && sprint.workdays > 0)
    .map((sprint) => (sprint.capacity as number) / sprint.workdays);
  const meanPerWorkday = perWorkday.length > 0 ? mean(perWorkday) : 1;
  const weight = (day: number): number => {
    if (isDayOff(day, calendar)) return 0;
    if (units === "workdays") return 1;
    const sprint = sprints.find((s) => s.start <= day && day <= s.end);
    return sprint?.capacity !== undefined && sprint.workdays > 0
      ? sprint.capacity / sprint.workdays
      : meanPerWorkday;
  };
  // A line from today's point at `rate` SP a unit; none when it never reaches zero.
  const lineFrom = (rate: number): BurnLine | undefined => {
    const from = todayDay - start + 1;
    const points = [remaining];
    let value = remaining;
    for (let k = 0; k < MAX_LINE_DAYS; k++) {
      const burn = rate * weight(todayDay + 1 + k);
      if (burn > 0 && burn >= value - 1e-9) {
        return { rate, from, points, to: from + k + value / burn, finish: todayDay + 1 + k };
      }
      value -= burn;
      points.push(value);
    }
    return undefined;
  };

  // The forecast: today's remainder at the pace of the last sprints (or days).
  let forecast: Burndown["forecast"];
  let stalled = false;
  if (todayDay >= start && remaining > 0) {
    let rate: number;
    let pace: NonNullable<Burndown["forecast"]>["basis"];
    if (counted.length > 0) {
      // By capacity: the points per person-day of each sprint, their statistic.
      rate =
        units === "capacity"
          ? stat(counted.map((sprint) => sprint.done / (sprint.capacity as number)))
          : stat(counted.map((sprint) => sprint.done)) / sprintUnits;
      pace = {
        kind: "sprints",
        counted: counted.length,
        perSprint: rate * sprintUnits,
        sprintDays,
      };
    } else {
      const from = Math.max(start, todayDay - FORECAST_WINDOW + 1);
      const days = todayDay - from + 1;
      rate = burntBetween(from, todayDay) / Math.max(1, workdaysBetween(from, todayDay, calendar));
      pace = { kind: "days", days };
    }
    const line = rate > 0 ? lineFrom(rate) : undefined;
    if (line) {
      forecast = { ...line, basis: pace };
      last = Math.max(last, Math.min(forecast.finish, todayDay + FORECAST_HORIZON));
    } else stalled = true;
  }

  let rulerLine: Burndown["ruler"];
  if (ruler !== undefined && ruler > 0 && todayDay >= start && remaining > 0) {
    const line = lineFrom(ruler / sprintUnits);
    if (line) {
      rulerLine = { ...line, perSprint: ruler };
      last = Math.max(last, Math.min(rulerLine.finish, todayDay + FORECAST_HORIZON));
    }
  }
  const days = last - start + 1;

  const spans: TaskSpan[] = raw.map((t) => ({
    points: t.points,
    added: t.added === undefined ? -1 : t.added - start,
    closed: t.closed === undefined ? undefined : t.closed - start,
    canceled: t.canceled,
  }));

  const added = new Array<number>(days).fill(0);
  const burnt = new Array<number>(days).fill(0);
  const dropped = new Array<number>(days).fill(0);
  for (const span of spans) {
    if (span.added >= 0 && span.added < days) added[span.added] += span.points;
    if (span.closed !== undefined && span.closed >= 0 && span.closed < days) {
      (span.canceled ? dropped : burnt)[span.closed] += span.points;
    }
  }

  // Left at boundary b: in scope (added before it) and not closed before it.
  const leftAt = (b: number): number =>
    spans.reduce(
      (sum, s) => (s.added < b && !(s.closed !== undefined && s.closed < b) ? sum + s.points : sum),
      0,
    );
  const elapsed = Math.min(days, Math.max(0, todayDay - start + 1));
  const actual: number[] = [];
  for (let b = 0; b <= elapsed; b++) actual.push(leftAt(b));

  let required: Burndown["required"];
  if (end !== undefined && remaining > 0 && todayDay >= start) {
    const left = end - start + 1 - elapsed;
    if (left > 0) {
      // The weight of the days left; only days off left — as if each weighed a workday.
      let weightLeft = 0;
      for (let day = todayDay + 1; day <= end; day++) weightLeft += weight(day);
      required = {
        perSprint:
          weightLeft > 0
            ? (remaining / weightLeft) * sprintUnits
            : (remaining / left) * sprintUnits,
        days: left,
        sprints: left / sprintDays,
      };
    }
  }

  const planFrom = planStart ?? start;
  const ideal =
    planEnd !== undefined && planEnd >= planFrom
      ? planLine(actual, start, planFrom - start, planEnd - start + 1, calendar)
      : undefined;

  const scope = spans.reduce((sum, s) => (s.canceled ? sum : sum + s.points), 0);
  return {
    start,
    days,
    end,
    today: todayDay,
    actual,
    added,
    burnt,
    dropped,
    ideal,
    forecast,
    ruler: rulerLine,
    required,
    units,
    weight,
    sprintUnits,
    sprintDays,
    stalled,
    sprints,
    basisAsked: basis,
    scope,
    remaining,
    unestimated,
    undated,
  };
}
