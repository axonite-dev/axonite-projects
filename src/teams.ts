import { dayIndexOf, GanttRange, isoOfDayIndex } from "@/gantt";
import { asIsoDate, asNumber, asShare, linkpathOf, RawFrontmatter } from "@/model";

/**
 * Teams and their sprints — a project's second branch next to `Streams/`:
 *
 * ```
 * <root>/<PROJECT>/Teams/<TEAM>/<TEAM>.md                 type: team
 * <root>/<PROJECT>/Teams/<TEAM>/Sprints/<YYYY>/<SPRINT>.md type: sprint
 * ```
 *
 * A sprint belongs to the team whose folder it sits in; its `team` frontmatter link
 * is there for Obsidian (backlinks, Dataview), not for the plugin. Sprints are made by
 * hand or from the team's **cadence** — flat `sprint_*` fields of the team note: the
 * plugin keeps the notes of the current sprint and the next `sprint_horizon` ones in
 * existence (see {@link cadenceSprintsDue}), and never rewrites a note that exists.
 */

/** The sprint cadence of a team note: flat `sprint_*` frontmatter. */
export interface TeamCadence {
  /** `sprint_cadence_start`: the first day of the sprint numbered `firstNumber`. */
  start: string;
  /** `sprint_cadence_days`: the length of every sprint, in days. */
  days: number;
  /** `sprint_first_number`: the number of the sprint starting on `start` (default 1). */
  firstNumber: number;
  /** `sprint_name`: the sprint title pattern, `{n}` standing for the number (default `S{n}`). */
  name: string;
  /** `sprint_horizon`: how many sprints after the current one are kept created (default 3). */
  horizon: number;
}

/** A sprint note. Drawn only when it has both dates. */
export interface Sprint {
  /** Vault path of the sprint note. */
  path: string;
  /** `title`, falling back to the note's basename. */
  title: string;
  /** `number` — what the cadence recognises its sprints by. */
  number?: number;
  /** First day, `YYYY-MM-DD`. */
  start?: string;
  /** Last day, inclusive, `YYYY-MM-DD`. */
  end?: string;
  /** `jira_sprint`: the id of the Jira sprint this note was matched with (see `capacity.ts`). */
  jiraSprint?: string;
  /** `planned_points`: story points committed at the sprint's start, from Jira. */
  plannedPoints?: number;
  /** `done_points`: story points completed by its close, from Jira. */
  donePoints?: number;
  /** `capacity_days`: the team's person-days, written once the sprint is over. */
  capacityDays?: number;
  /** `velocity_exclude`: a failed sprint left out of the velocity. */
  velocityExclude: boolean;
  /** `velocity_exclude_reason`: why it is left out. */
  velocityExcludeReason?: string;
}

/** A team note with its sprints (sorted by start). */
export interface Team {
  /** Vault path of the team note. */
  path: string;
  /** Path-safe folder name of the team under `Teams/`. */
  folder: string;
  /** `title`, falling back to the folder name. */
  title: string;
  cadence: TeamCadence | null;
  sprints: Sprint[];
  /** Raw linkpaths of the `members` frontmatter links (persons of the project). */
  members: string[];
  /** Vault paths of the person notes `members` resolves to. Filled by the repository. */
  memberPaths: string[];
  /** `duty_load`: the share of an on-call workday lost to the duty, 0…1 (default 0.5). */
  dutyLoad: number;
  /** `jira_board`: the id of the Jira board the team's velocity is read from. */
  jiraBoard?: string;
}

export const DEFAULT_SPRINT_DAYS = 14;
export const DEFAULT_SPRINT_NAME = "S{n}";
export const DEFAULT_SPRINT_HORIZON = 3;
/** The share of an on-call workday lost to the duty, unless the team note says otherwise. */
export const DEFAULT_DUTY_LOAD = 0.5;
/** The farthest a cadence may reach ahead, so a typo cannot flood the vault with notes. */
const MAX_SPRINT_HORIZON = 26;

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** An integer frontmatter value (a number or a numeric string), or `undefined`. */
function asInteger(value: unknown): number | undefined {
  const number = typeof value === "string" ? Number(value.trim()) : value;
  return typeof number === "number" && Number.isInteger(number) ? number : undefined;
}

/** The cadence a team note declares, or `null` without a start day and a positive length. */
export function parseTeamCadence(fm: RawFrontmatter): TeamCadence | null {
  const start = asIsoDate(fm.sprint_cadence_start);
  const days = asInteger(fm.sprint_cadence_days);
  if (!start || days === undefined || days <= 0) return null;
  const horizon = asInteger(fm.sprint_horizon) ?? DEFAULT_SPRINT_HORIZON;
  return {
    start,
    days,
    firstNumber: asInteger(fm.sprint_first_number) ?? 1,
    name: asTrimmedString(fm.sprint_name) ?? DEFAULT_SPRINT_NAME,
    horizon: Math.min(Math.max(horizon, 0), MAX_SPRINT_HORIZON),
  };
}

/** A team's `members:` as raw linkpaths: a list (or a single link), blanks and repeats dropped. */
function parseMembers(value: unknown): string[] {
  const items = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  const members: string[] = [];
  for (const item of items) {
    const text = asTrimmedString(item);
    const linkpath = text === undefined ? "" : linkpathOf(text);
    if (linkpath.length > 0 && !members.includes(linkpath)) members.push(linkpath);
  }
  return members;
}

/** Parses a team note (`type: team`); `null` for anything else. Sprints are filled by the repository. */
export function parseTeamFrontmatter(
  fm: RawFrontmatter | undefined,
  path: string,
  folder: string,
): Team | null {
  if (!fm || fm.type !== "team") return null;
  return {
    path,
    folder,
    title: asTrimmedString(fm.title) ?? folder,
    cadence: parseTeamCadence(fm),
    sprints: [],
    members: parseMembers(fm.members),
    memberPaths: [],
    dutyLoad: asShare(fm.duty_load) ?? DEFAULT_DUTY_LOAD,
    jiraBoard: asTrimmedString(fm.jira_board),
  };
}

/**
 * Parses a sprint note (`type: sprint`); `null` for anything else. Dates that do not
 * make a window (a missing one, or an end before the start) are dropped, so the note
 * still counts for the cadence by its number but is not drawn.
 */
export function parseSprintFrontmatter(
  fm: RawFrontmatter | undefined,
  path: string,
  basename: string,
): Sprint | null {
  if (!fm || fm.type !== "sprint") return null;
  const start = asIsoDate(fm.start);
  const end = asIsoDate(fm.end);
  const dated = start !== undefined && end !== undefined && end >= start;
  return {
    path,
    title: asTrimmedString(fm.title) ?? basename,
    number: asInteger(fm.number),
    start: dated ? start : undefined,
    end: dated ? end : undefined,
    jiraSprint: asTrimmedString(fm.jira_sprint),
    plannedPoints: asNumber(fm.planned_points),
    donePoints: asNumber(fm.done_points),
    capacityDays: asNumber(fm.capacity_days),
    velocityExclude: fm.velocity_exclude === true || fm.velocity_exclude === "true",
    velocityExcludeReason: asTrimmedString(fm.velocity_exclude_reason),
  };
}

/** Letters a sprint's title must keep before the ellipsis; with fewer, only its number is shown. */
export const MIN_SPRINT_HEAD_CHARS = 3;

/**
 * A sprint title cut before its number, so a narrow place ellipsizes the head and keeps
 * the number («OTA Pay… 52»): `head`, the whitespace `gap`, and `number` with whatever
 * follows it; `readable` is the shortest form still worth reading (the head cut to
 * {@link MIN_SPRINT_HEAD_CHARS} letters), below which the number alone is shown.
 * `null` for a title with no number after some text.
 */
export function splitSprintTitle(
  title: string,
): { head: string; gap: string; number: string; readable: string } | null {
  const match = /^(.*?)(\s*)(\d+\D*)$/.exec(title);
  if (!match || match[1].trim().length === 0) return null;
  const [, head, gap, number] = match;
  const cut =
    head.length > MIN_SPRINT_HEAD_CHARS ? `${head.slice(0, MIN_SPRINT_HEAD_CHARS)}…` : head;
  return { head, gap, number, readable: cut + gap + number };
}

/** The title of sprint `number` by the cadence's pattern: `{n}` replaced, or the number appended. */
export function sprintTitle(pattern: string, number: number): string {
  return pattern.includes("{n}")
    ? pattern.split("{n}").join(String(number))
    : `${pattern} ${number}`;
}

/** One sprint a cadence calls for. */
export interface CadenceSprint {
  number: number;
  title: string;
  start: string;
  end: string;
}

/**
 * The sprints `cadence` wants to exist on day `today`: the current one (the first,
 * while the cadence has not started yet) and the next `horizon` — minus those whose
 * number is in `existing`. Past sprints are never back-filled.
 */
export function cadenceSprintsDue(
  cadence: TeamCadence,
  today: number,
  existing: ReadonlySet<number>,
): CadenceSprint[] {
  const anchor = dayIndexOf(cadence.start);
  const first = Math.max(0, Math.floor((today - anchor) / cadence.days));
  const due: CadenceSprint[] = [];
  for (let k = first; k <= first + cadence.horizon; k++) {
    const number = cadence.firstNumber + k;
    if (existing.has(number)) continue;
    const start = anchor + k * cadence.days;
    due.push({
      number,
      title: sprintTitle(cadence.name, number),
      start: isoOfDayIndex(start),
      end: isoOfDayIndex(start + cadence.days - 1),
    });
  }
  return due;
}

/**
 * What a new sprint note is made of: a cadence's sprint, or a past one taken from
 * Jira (no number unless the cadence knows it, plus what Jira says of it).
 */
export interface SprintNoteSeed {
  number?: number;
  title: string;
  start: string;
  end: string;
  jiraSprint?: string;
  plannedPoints?: number;
  donePoints?: number;
}

/** Serializes a new sprint note: flat frontmatter and an empty goal heading. */
export function serializeSprintNote(sprint: SprintNoteSeed, teamLink: string): string {
  const jira = sprint.jiraSprint;
  return [
    "---",
    "type: sprint",
    `team: ${JSON.stringify(teamLink)}`,
    `title: ${JSON.stringify(sprint.title)}`,
    ...(sprint.number === undefined ? [] : [`number: ${sprint.number}`]),
    `start: ${sprint.start}`,
    `end: ${sprint.end}`,
    ...(jira === undefined
      ? []
      : [`jira_sprint: ${/^\d+$/.test(jira) ? jira : JSON.stringify(jira)}`]),
    ...(sprint.plannedPoints === undefined ? [] : [`planned_points: ${sprint.plannedPoints}`]),
    ...(sprint.donePoints === undefined ? [] : [`done_points: ${sprint.donePoints}`]),
    "---",
    "",
    "## Цель",
    "",
  ].join("\n");
}

/**
 * Serializes a new team note. The cadence fields are written empty-but-present (a
 * start day to fill in), so they show up in Obsidian's properties and the cadence is
 * one value away; until the start is set the team's sprints are made by hand.
 */
export function serializeTeamNote(title: string): string {
  return [
    "---",
    "type: team",
    `title: ${JSON.stringify(title)}`,
    "sprint_cadence_start:",
    `sprint_cadence_days: ${DEFAULT_SPRINT_DAYS}`,
    "sprint_first_number: 1",
    `sprint_name: ${JSON.stringify(DEFAULT_SPRINT_NAME)}`,
    `sprint_horizon: ${DEFAULT_SPRINT_HORIZON}`,
    "members: []",
    "---",
    "",
  ].join("\n");
}

/** A sprint laid out on the Gantt timeline: clipped to the range, in day offsets. */
export interface SprintSegment {
  sprint: Sprint;
  /** Offset of the drawn first day from the range start. */
  offset: number;
  /** Drawn length in days (after clipping). */
  days: number;
}

/** The dated sprints that touch `range`, clipped to it, in start order. */
export function sprintSegments(sprints: readonly Sprint[], range: GanttRange): SprintSegment[] {
  const segments: SprintSegment[] = [];
  for (const sprint of sprints) {
    if (sprint.start === undefined || sprint.end === undefined) continue;
    const start = dayIndexOf(sprint.start);
    const end = dayIndexOf(sprint.end) + 1;
    const from = Math.max(start, range.start);
    const to = Math.min(end, range.end);
    if (to <= from) continue;
    segments.push({
      sprint,
      offset: from - range.start,
      days: to - from,
    });
  }
  return segments;
}
