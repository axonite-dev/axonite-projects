import { isDayOff, PLAIN_WEEK, WorkCalendar } from "@/calendar";
import { dayIndexOf, isoOfDayIndex } from "@/gantt";
import { DutyShift, dutyRuns, localNoonOfDay } from "@/duty";
import type { Person } from "@/persons";
import type { SprintParticipant } from "@/sprintRoster";
import type { Sprint, Team, TeamCadence } from "@/teams";
import type { VelocitySprint } from "@/integrations";

/**
 * Sprint capacity — «yesterday's weather» normalised by availability. A sprint's
 * capacity is the team's **person-days**: each participant's workdays, less their
 * absences and a share (`duty_load`) of their on-call workdays, times their share in
 * the sprint (the roster's, see `sprintRoster.ts`, else the person's `capacity`).
 * The closed sprints give **points per person-day** (`done_points / capacity_days`,
 * both written into the sprint note); the forecast is the coming sprint's person-days
 * times the median of the last {@link VELOCITY_HISTORY} of them. A failed sprint is
 * left out by hand (`velocity_exclude`). There is no separate focus factor: meetings,
 * interruptions and the team's way of estimating already sit in the history.
 */

/** How many closed sprints the velocity is the median of. */
export const VELOCITY_HISTORY = 5;
/** Fewer counted sprints than this, and there is no forecast — only person-days. */
export const MIN_VELOCITY_HISTORY = 3;
/** How many ended sprints back the capacity snapshot is written into (see `snapshotDue`). */
export const CAPACITY_SNAPSHOT_DEPTH = 8;

/**
 * The workdays of `[start, end]`, inclusive, as day indices: Monday to Friday, less the
 * project's holidays, plus its moved workdays (see `calendar.ts`).
 */
export function workdaysOf(
  start: number,
  end: number,
  calendar: WorkCalendar = PLAIN_WEEK,
): number[] {
  const days: number[] = [];
  for (let day = start; day <= end; day++) if (!isDayOff(day, calendar)) days.push(day);
  return days;
}

/**
 * The days each person is on duty within `[first, last]`, keyed by lower-cased email:
 * a day belongs to whoever is on duty at its local noon (`dutyRuns`, the rule the duty
 * cells follow). Shifts of every schedule go in together — a person on duty in two
 * rotations on one day is on duty once.
 */
export function dutyDaysByEmail(
  schedules: readonly (readonly DutyShift[])[],
  first: number,
  last: number,
  noonOfDay: (day: number) => number = localNoonOfDay,
): Map<string, Set<number>> {
  const byEmail = new Map<string, Set<number>>();
  for (const shifts of schedules) {
    for (const run of dutyRuns([...shifts], first, last, noonOfDay)) {
      for (const shift of run.shifts) {
        const email = shift.email?.toLowerCase();
        if (!email) continue;
        let days = byEmail.get(email);
        if (!days) byEmail.set(email, (days = new Set()));
        for (let day = run.start; day <= run.end; day++) days.add(day);
      }
    }
  }
  return byEmail;
}

/** A participant's line of the capacity table. */
export interface PersonCapacity {
  person: Person;
  /** Not a member of the team (the roster's role «гость»). */
  guest: boolean;
  /** The roster row's comment. */
  comment?: string;
  /** Workdays of the sprint. */
  workdays: number;
  /**
   * Weekdays of a whole sprint, holidays not taken out — the sprint a norm is set for
   * ({@link fullSprintWorkdays}); a holiday is lost time like an absence (see
   * {@link personPoints}).
   */
  fullWorkdays: number;
  /** Workdays the person is absent. */
  absenceDays: number;
  /** Workdays the person is on duty and not absent. */
  dutyDays: number;
  /** Person-days lost to the duty: `dutyDays × duty_load`. */
  dutyLoss: number;
  /** The share of the person's time in the sprint (the roster's, else their `capacity`). */
  share: number;
  /** `(workdays − absenceDays − dutyLoss) × share`, never below zero. */
  days: number;
  /** The absent workdays, day indices (ascending). */
  absent: number[];
  /** The on-call workdays the person is not absent on, day indices (ascending). */
  duty: number[];
  /** The roster's SP for this sprint, overriding the norm (see {@link personPoints}). */
  points?: number;
}

/** A sprint's capacity: the members' lines and their sum. */
export interface SprintCapacity {
  /** First and last day of the sprint, day indices. */
  start: number;
  end: number;
  workdays: number;
  /** The workdays themselves, day indices (ascending). */
  workdayList: number[];
  persons: PersonCapacity[];
  /** Person-days of the team. */
  days: number;
}

/** The workdays of `[start, end]` a person is absent, whatever the absence's kind. */
function absentWorkdays(person: Person, workdays: ReadonlySet<number>): Set<number> {
  const absent = new Set<number>();
  for (const absence of person.absences) {
    if (!absence.start || !absence.end) continue;
    const from = dayIndexOf(absence.start);
    const to = dayIndexOf(absence.end);
    for (let day = from; day <= to; day++) if (workdays.has(day)) absent.add(day);
  }
  return absent;
}

/**
 * The weekdays of a whole sprint, holidays not taken out — what a norm (`sprint_points`)
 * is set for: the team's cadence length (`sprint_cadence_days`) counted from the sprint's
 * first day, else the sprint's own `[start, end]`.
 */
export function fullSprintWorkdays(start: number, end: number, cadenceDays?: number): number {
  const last = cadenceDays !== undefined && cadenceDays > 0 ? start + cadenceDays - 1 : end;
  return workdaysOf(start, last).length;
}

/**
 * The capacity of `sprint` for its `participants` (the roster's rows, or the team's
 * members — see `sprintRoster.ts`), in display order. `dutyDays` comes from
 * {@link dutyDaysByEmail}; a participant without an email is never on duty.
 * `cadenceDays` — the team's sprint length, for {@link fullSprintWorkdays}. `null` for a
 * sprint without dates.
 */
export function sprintCapacity(
  sprint: Sprint,
  participants: readonly SprintParticipant[],
  dutyLoad: number,
  dutyDays: ReadonlyMap<string, ReadonlySet<number>>,
  calendar: WorkCalendar,
  cadenceDays?: number,
): SprintCapacity | null {
  if (!sprint.start || !sprint.end) return null;
  const start = dayIndexOf(sprint.start);
  const end = dayIndexOf(sprint.end);
  const workdayList = workdaysOf(start, end, calendar);
  const workdays = new Set(workdayList);
  const fullWorkdays = fullSprintWorkdays(start, end, cadenceDays);
  const persons = participants.map(({ person, share, points, guest, comment }): PersonCapacity => {
    const absent = absentWorkdays(person, workdays);
    const onDuty = person.email ? dutyDays.get(person.email) : undefined;
    const dutyList = workdayList.filter((day) => onDuty?.has(day) && !absent.has(day));
    const duty = dutyList.length;
    const dutyLoss = duty * dutyLoad;
    const available = Math.max(0, workdays.size - absent.size - dutyLoss);
    return {
      person,
      guest,
      comment,
      workdays: workdays.size,
      fullWorkdays,
      absenceDays: absent.size,
      dutyDays: duty,
      dutyLoss,
      share,
      days: available * share,
      absent: workdayList.filter((day) => absent.has(day)),
      duty: dutyList,
      points,
    };
  });
  return {
    start,
    end,
    workdays: workdays.size,
    workdayList,
    persons,
    days: persons.reduce((sum, line) => sum + line.days, 0),
  };
}

/** The members of `team` among `persons`, in the order of the project's persons. */
export function teamMembers(team: Team, persons: readonly Person[]): Person[] {
  const paths = new Set(team.memberPaths);
  return persons.filter((person) => paths.has(person.path));
}

/** The team's members as a sprint's participants, each with their `capacity` share. */
export function teamParticipants(team: Team, persons: readonly Person[]): SprintParticipant[] {
  return teamMembers(team, persons).map((person) => ({
    person,
    share: person.capacity,
    guest: false,
  }));
}

/** `true` while `today` is within the sprint's days. */
export function sprintRunning(sprint: Sprint, today: number): boolean {
  return (
    sprint.start !== undefined &&
    sprint.end !== undefined &&
    dayIndexOf(sprint.start) <= today &&
    today <= dayIndexOf(sprint.end)
  );
}

/** `true` once the sprint's last day is behind `today`. */
export function sprintEnded(sprint: Sprint, today: number): boolean {
  return sprint.end !== undefined && dayIndexOf(sprint.end) < today;
}

/** A closed sprint's place in the velocity history. */
export interface VelocityPoint {
  sprint: Sprint;
  /** `done_points / capacity_days`. */
  rate: number;
  /** `planned_points / capacity_days` — what the team took per person-day; absent without a plan. */
  commitRate?: number;
  /** Left out by hand (`velocity_exclude`). */
  excluded: boolean;
}

/**
 * The ended sprints of `sprints` (sorted by start) before `before` (a day index — the
 * first day of the sprint the forecast is for, or today) that have both `done_points`
 * and a positive `capacity_days`, most recent last; at most `limit` of them.
 */
export function velocityHistory(
  sprints: readonly Sprint[],
  before: number,
  limit = CAPACITY_SNAPSHOT_DEPTH,
): VelocityPoint[] {
  const points: VelocityPoint[] = [];
  for (const sprint of sprints) {
    if (!sprint.end || dayIndexOf(sprint.end) >= before) continue;
    if (sprint.donePoints === undefined || !sprint.capacityDays || sprint.capacityDays <= 0)
      continue;
    points.push({
      sprint,
      rate: sprint.donePoints / sprint.capacityDays,
      commitRate:
        sprint.plannedPoints !== undefined ? sprint.plannedPoints / sprint.capacityDays : undefined,
      excluded: sprint.velocityExclude,
    });
  }
  return points.slice(-limit);
}

/** What a sprint's bar on the velocity chart stands for. */
export type ChartBarState = "done" | "nodata" | "running" | "future";

/** One bar of the velocity chart in the capacity popup. */
export interface ChartBar {
  sprint: Sprint;
  state: ChartBarState;
  /** `done_points` of an ended sprint — the team's velocity, in SP. */
  done?: number;
  /** `planned_points` — the commitment, drawn left of the fact like Jira's. */
  planned?: number;
}

/** How many sprints the velocity chart shows — a view only; the median reads further back. */
export const CHART_BARS = 5;

/**
 * The bars of the velocity chart — the team's SP per sprint, as Jira draws it: `count` consecutive dated sprints of the team with
 * `selected` in the middle (moved off the middle at either end of the list), ended,
 * running and future alike. Sprints without dates are left out.
 */
export function velocityChart(
  sprints: readonly Sprint[],
  selected: Sprint,
  today: number,
  count = CHART_BARS,
): ChartBar[] {
  const dated = sprints.filter((sprint) => sprint.start && sprint.end);
  const index = dated.findIndex((sprint) => sprint.path === selected.path);
  if (index < 0) return [];
  const first = Math.max(0, Math.min(index - Math.floor(count / 2), dated.length - count));
  return dated.slice(first, first + count).map((sprint): ChartBar => {
    const planned = sprint.plannedPoints;
    if (!sprintEnded(sprint, today)) {
      return { sprint, state: sprintRunning(sprint, today) ? "running" : "future", planned };
    }
    if (sprint.donePoints === undefined) return { sprint, state: "nodata", planned };
    return { sprint, state: "done", done: sprint.donePoints, planned };
  });
}

/** How many sprints the chart's median / mean may be taken over, switched in its heading. */
export const CHART_STAT_WINDOWS = [3, 5, 7, 10] as const;

/**
 * The last `count` sprints of `sprints` (sorted by start) ended before `before` (a day
 * index) that have `done_points` and are not left out of the velocity — what the chart's
 * median / mean of points is taken over. Unlike the forecast's history, `capacity_days`
 * is not needed: the team's points alone, as Jira averages them.
 */
export function pointsHistory(sprints: readonly Sprint[], before: number, count: number): Sprint[] {
  return sprints
    .filter(
      (sprint) =>
        sprint.end !== undefined &&
        dayIndexOf(sprint.end) < before &&
        sprint.donePoints !== undefined &&
        !sprint.velocityExclude,
    )
    .slice(-count);
}

/** The median of `sorted` (not empty, ascending). */
export function median(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Points per person-day: the median of the counted sprints and its spread. */
export interface Velocity {
  /** How many sprints it is made of. */
  count: number;
  median: number;
  /** The lower and upper quartile-ish bounds: the 2nd and 4th of five, min and max of three. */
  low: number;
  high: number;
}

/**
 * The velocity of the last {@link VELOCITY_HISTORY} non-excluded sprints of `history`;
 * `null` with fewer than {@link MIN_VELOCITY_HISTORY}.
 */
export function velocityOf(history: readonly VelocityPoint[]): Velocity | null {
  const rates = history
    .filter((point) => !point.excluded)
    .slice(-VELOCITY_HISTORY)
    .map((point) => point.rate);
  if (rates.length < MIN_VELOCITY_HISTORY) return null;
  const sorted = [...rates].sort((a, b) => a - b);
  const n = sorted.length;
  return {
    count: n,
    median: median(sorted),
    low: sorted[Math.floor((n - 1) / 4)],
    high: sorted[Math.ceil((3 * (n - 1)) / 4)],
  };
}

/**
 * What the team **takes** per person-day: the median of `planned_points / capacity_days`
 * over the last {@link VELOCITY_HISTORY} non-excluded sprints that have a plan; `null`
 * with fewer than {@link MIN_VELOCITY_HISTORY}. A team that takes more than it closes
 * has this above its {@link velocityOf}.
 */
export function commitmentOf(history: readonly VelocityPoint[]): number | null {
  const rates = history
    .filter((point) => !point.excluded && point.commitRate !== undefined)
    .slice(-VELOCITY_HISTORY)
    .map((point) => point.commitRate as number);
  if (rates.length < MIN_VELOCITY_HISTORY) return null;
  return median([...rates].sort((a, b) => a - b));
}

/** Where a participant's SP for a sprint come from. */
export type PointsSource = "sprint" | "norm" | "team";

/** How each {@link PointsSource} is told in a tooltip. */
export const POINTS_SOURCE_TEXT: Record<PointsSource, string> = {
  sprint: "Задано на этот спринт",
  norm: "Норма × доступность",
  team: "Нормы нет: чел-дни × ставка команды",
};

/** A participant's SP for a sprint, see {@link personPoints}. */
export interface PersonPoints {
  points: number;
  source: PointsSource;
  /** The person's norm scaled by availability — what `sprint` overrides; absent without a norm. */
  normPoints?: number;
}

/**
 * What a participant takes in a sprint, in SP: the roster's number for the sprint when
 * set (`sprint`); else the person's norm (`sprint_points`, a whole sprint at a full
 * share) times their availability — `line.days / line.fullWorkdays`, the holidays, the
 * absences, the duty and the share taken out (`norm`); else their person-days at the team's `rate`
 * per person-day (`team`). `null` when none of them is known.
 */
export function personPoints(line: PersonCapacity, rate: number | undefined): PersonPoints | null {
  const norm = line.person.sprintPoints;
  const normPoints =
    norm !== undefined && line.fullWorkdays > 0
      ? (norm * line.days) / line.fullWorkdays
      : undefined;
  if (line.points !== undefined) return { points: line.points, source: "sprint", normPoints };
  if (normPoints !== undefined) return { points: normPoints, source: "norm", normPoints };
  if (rate !== undefined) return { points: line.days * rate, source: "team" };
  return null;
}

/**
 * The norm a person without one would get from the team's `rate` per person-day: a whole
 * sprint of `workdays` at a full share — what the norm's field offers.
 */
export function suggestedNorm(workdays: number, rate: number | undefined): number | undefined {
  return rate === undefined ? undefined : Math.round(workdays * rate);
}

/** The forecast of a sprint with `days` person-days, in points. */
export interface Forecast {
  points: number;
  low: number;
  high: number;
}

export function forecastOf(days: number, velocity: Velocity): Forecast {
  return {
    points: Math.round(days * velocity.median),
    low: Math.round(days * velocity.low),
    high: Math.round(days * velocity.high),
  };
}

/**
 * The ended sprints that still lack `capacity_days`, among the last
 * {@link CAPACITY_SNAPSHOT_DEPTH} ended ones.
 */
export function snapshotDue(sprints: readonly Sprint[], today: number): Sprint[] {
  return snapshotWindow(sprints, today).filter((sprint) => sprint.capacityDays === undefined);
}

/**
 * The last {@link CAPACITY_SNAPSHOT_DEPTH} ended sprints — those whose `capacity_days`
 * the velocity sync still writes, and so may take anew when their roster changes.
 */
export function snapshotWindow(sprints: readonly Sprint[], today: number): Sprint[] {
  return sprints
    .filter((sprint) => sprint.start && sprintEnded(sprint, today))
    .slice(-CAPACITY_SNAPSHOT_DEPTH);
}

/** The local calendar day of an ISO date-time, as a day index. */
function localDayOf(iso: string): number | null {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  const date = new Date(time);
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
}

/** What a Jira sprint writes into the sprint note it is matched with. */
export interface VelocityMatch {
  sprint: Sprint;
  jira: VelocitySprint;
}

/**
 * Pairs the board's closed sprints with the team's sprint notes: a note already
 * carrying a `jira_sprint` keeps it; the rest go by the largest overlap of dates
 * (at least a day), each Jira sprint and each note used once.
 */
export function matchVelocitySprints(
  sprints: readonly Sprint[],
  jiraSprints: readonly VelocitySprint[],
): VelocityMatch[] {
  const matches: VelocityMatch[] = [];
  const usedJira = new Set<string>();
  const usedNotes = new Set<string>();
  const byId = new Map(jiraSprints.map((jira) => [jira.id, jira]));
  for (const sprint of sprints) {
    const jira = sprint.jiraSprint ? byId.get(sprint.jiraSprint) : undefined;
    if (!jira) continue;
    matches.push({ sprint, jira });
    usedJira.add(jira.id);
    usedNotes.add(sprint.path);
  }
  const candidates: { sprint: Sprint; jira: VelocitySprint; overlap: number }[] = [];
  for (const jira of jiraSprints) {
    if (usedJira.has(jira.id)) continue;
    const from = localDayOf(jira.start);
    const to = localDayOf(jira.end);
    if (from === null || to === null) continue;
    for (const sprint of sprints) {
      if (usedNotes.has(sprint.path) || sprint.jiraSprint || !sprint.start || !sprint.end) continue;
      const overlap =
        Math.min(to, dayIndexOf(sprint.end)) - Math.max(from, dayIndexOf(sprint.start)) + 1;
      if (overlap > 0) candidates.push({ sprint, jira, overlap });
    }
  }
  candidates.sort((a, b) => b.overlap - a.overlap);
  for (const { sprint, jira } of candidates) {
    if (usedJira.has(jira.id) || usedNotes.has(sprint.path)) continue;
    matches.push({ sprint, jira });
    usedJira.add(jira.id);
    usedNotes.add(sprint.path);
  }
  return matches;
}

/** A past sprint note to make from a closed Jira sprint that has none. */
export interface BackfillSprint {
  /** The cadence's number, when the Jira sprint sits exactly on the cadence's grid. */
  number?: number;
  title: string;
  start: string;
  end: string;
  jira: VelocitySprint;
}

/**
 * The board's closed sprints that have no note yet, among its last
 * {@link CAPACITY_SNAPSHOT_DEPTH} ended before `today` — older ones the velocity never
 * reads. `matched` are the Jira ids already paired with a note; a Jira sprint whose
 * days overlap any dated note is skipped too, so the row never shows a sprint twice
 * when the notes and Jira disagree by a day. An end that runs into the next closed
 * sprint's first day (Jira closes and starts on the same morning) is cut back a day.
 * The number comes from `cadence` only when the start falls on its grid, since the
 * cadence knows its sprints by number and a wrong one could stand in for a future sprint.
 */
export function backfillSprints(
  sprints: readonly Sprint[],
  jiraSprints: readonly VelocitySprint[],
  matched: ReadonlySet<string>,
  cadence: TeamCadence | null,
  today: number,
): BackfillSprint[] {
  const dated = jiraSprints
    .flatMap((jira) => {
      const from = localDayOf(jira.start);
      const to = localDayOf(jira.end);
      return from === null || to === null || to < from ? [] : [{ jira, from, to }];
    })
    .sort((a, b) => a.from - b.from);
  for (let i = 0; i + 1 < dated.length; i++) {
    const next = dated[i + 1].from;
    if (dated[i].to >= next && next - 1 >= dated[i].from) dated[i].to = next - 1;
  }
  const taken = sprints.flatMap((sprint) =>
    sprint.start && sprint.end ? [[dayIndexOf(sprint.start), dayIndexOf(sprint.end)]] : [],
  );
  const overlaps = (from: number, to: number): boolean =>
    taken.some(([start, end]) => from <= end && start <= to);
  const anchor = cadence ? dayIndexOf(cadence.start) : 0;
  const result: BackfillSprint[] = [];
  for (const { jira, from, to } of dated
    .filter((d) => d.to < today)
    .slice(-CAPACITY_SNAPSHOT_DEPTH)) {
    if (matched.has(jira.id) || overlaps(from, to)) continue;
    const title = jira.name.trim();
    if (title.length === 0) continue;
    taken.push([from, to]);
    const offset = from - anchor;
    const number =
      cadence && offset >= 0 && offset % cadence.days === 0
        ? cadence.firstNumber + offset / cadence.days
        : undefined;
    result.push({ number, title, start: isoOfDayIndex(from), end: isoOfDayIndex(to), jira });
  }
  return result;
}

/** The `[from, to)` instants covering the days `[first, last]`, for fetching shifts. */
export function dayWindow(first: number, last: number): { from: Date; to: Date } {
  const [fy, fm, fd] = isoOfDayIndex(first).split("-").map(Number);
  const [ty, tm, td] = isoOfDayIndex(last + 1)
    .split("-")
    .map(Number);
  return { from: new Date(fy, fm - 1, fd), to: new Date(ty, tm - 1, td) };
}

/** Working hours in a person-day — what turns person-days into person-hours. */
export const HOURS_PER_DAY = 8;

/** A number of person-days or points for display: at most one decimal, no trailing zero. */
export function formatAmount(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(".", ",");
}
