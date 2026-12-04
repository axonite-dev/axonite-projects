import { asIsoDate, linkpathOf, RawFrontmatter } from "@/model";
import type { DutyEra, DutySource } from "@/duty";
import { INTEGRATIONS, isIntegrationId } from "@/integrations";

/**
 * Period tracks and their periods — a project's custom time scales (суперспринты,
 * релизы, …) next to `Teams/`:
 *
 * ```
 * <root>/<PROJECT>/Periods/<TRACK>/<TRACK>.md          type: period_track
 * <root>/<PROJECT>/Periods/<TRACK>/<YYYY>/<PERIOD>.md  type: period
 * ```
 *
 * A period belongs to the track whose folder holds it; its `track` frontmatter link is
 * there for Obsidian (backlinks, Dataview), not for the plugin. Unlike sprints there is
 * no cadence: periods are made by hand and their dates are moved on the Gantt.
 *
 * A period may name a `person` (a link to a person of the project): it is then that
 * person's turn — a hand-kept on-call rota — and the cell shows the person. A track may
 * instead be fed from an integration (`source` + `schedule`, see `duty.ts`): its period
 * notes are then ignored and the cells are the schedule's shifts, read-only. Or its
 * period notes may be made from the sprints of a Jira board (`source: jira` + `board`,
 * see `jiraPeriods.ts`): ordinary period notes, but Jira owns their dates.
 */

/** A period note. Drawn only when it has both dates. */
export interface Period {
  /** Vault path of the period note. */
  path: string;
  /** `title`, falling back to the note's basename. */
  title: string;
  /** First day, `YYYY-MM-DD`. */
  start?: string;
  /** Last day, inclusive, `YYYY-MM-DD`. */
  end?: string;
  /** Raw linkpath of the `person` frontmatter link, when the period is somebody's turn. */
  person?: string;
  /** Vault path of the person note `person` resolves to. Filled by the repository. */
  personPath: string | null;
  /** `jira_sprint`: the id of the Jira sprint the period is kept in step with (see `jiraPeriods.ts`). */
  jiraSprint?: string;
  /** `jira`: the address of that sprint in Jira. */
  jira?: string;
}

/** A track note with its periods (sorted by start). */
export interface PeriodTrack {
  /** Vault path of the track note. */
  path: string;
  /** Path-safe folder name of the track under `Periods/`. */
  folder: string;
  /** `title`, falling back to the folder name. */
  title: string;
  /** The scheduler the track is fed from, when its note names one with a `schedule`. */
  source?: DutySource;
  /** The schedule's id (or OpsGenie name) at the `source`. */
  schedule?: string;
  /**
   * `previous_sources`: the schedules a duty track was fed from before (by `until`),
   * written by «Сменить источник…» — their cached shifts still cover the days before.
   */
  previousSources?: DutyEra[];
  /**
   * The Jira board whose sprints the track's period notes are made from (`source: jira`
   * + `board`, see `jiraPeriods.ts`): Jira owns their dates, so the cells do not move.
   */
  jiraBoard?: string;
  periods: Period[];
}

/** What a new period note records. */
export interface NewPeriod {
  title: string;
  start: string;
  end: string;
  /** Vault path of the person whose turn the period is, when it is one. */
  personPath?: string;
  /** The id of the Jira sprint the period is made from. */
  jiraSprint?: string;
  /** The address of that sprint in Jira (`jira`). */
  jira?: string;
  /** The text under the goal heading (a Jira sprint's goal). */
  goal?: string;
}

/** The length a new period is offered with, in days: about a quarter. */
export const DEFAULT_PERIOD_DAYS = 13 * 7;

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Parses a track note (`type: period_track`); `null` for anything else. Periods are filled by the repository. */
export function parsePeriodTrackFrontmatter(
  fm: RawFrontmatter | undefined,
  path: string,
  folder: string,
): PeriodTrack | null {
  if (!fm || fm.type !== "period_track") return null;
  const source = asTrimmedString(fm.source)?.toLowerCase();
  const schedule = asTrimmedString(fm.schedule);
  const fed =
    schedule !== undefined &&
    source !== undefined &&
    isIntegrationId(source) &&
    INTEGRATIONS[source].duties !== undefined;
  const board = asTrimmedString(fm.board);
  return {
    jiraBoard: source === "jira" ? board : undefined,
    path,
    folder,
    title: asTrimmedString(fm.title) ?? folder,
    source: fed ? (source as DutySource) : undefined,
    schedule: fed ? schedule : undefined,
    previousSources: fed ? parseDutyEras(fm.previous_sources) : undefined,
    periods: [],
  };
}

/** Reads `previous_sources`: entries naming a duty integration, a schedule and a day, by `until`. */
function parseDutyEras(raw: unknown): DutyEra[] {
  if (!Array.isArray(raw)) return [];
  const eras: DutyEra[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const entry = item as Record<string, unknown>;
    const source = asTrimmedString(entry.source)?.toLowerCase();
    const schedule = asTrimmedString(entry.schedule);
    const until = asIsoDate(entry.until);
    if (!source || !schedule || !until) continue;
    if (!isIntegrationId(source) || INTEGRATIONS[source].duties === undefined) continue;
    eras.push({ source, schedule, until });
  }
  return eras.sort((a, b) => a.until.localeCompare(b.until));
}

/**
 * Parses a period note (`type: period`); `null` for anything else. Dates that do not
 * make a window (a missing one, or an end before the start) are dropped, so the note
 * is listed but not drawn.
 */
export function parsePeriodFrontmatter(
  fm: RawFrontmatter | undefined,
  path: string,
  basename: string,
): Period | null {
  if (!fm || fm.type !== "period") return null;
  const start = asIsoDate(fm.start);
  const end = asIsoDate(fm.end);
  const dated = start !== undefined && end !== undefined && end >= start;
  const person = asTrimmedString(fm.person);
  return {
    path,
    title: asTrimmedString(fm.title) ?? basename,
    start: dated ? start : undefined,
    end: dated ? end : undefined,
    person: person === undefined ? undefined : linkpathOf(person) || undefined,
    personPath: null,
    jiraSprint: asTrimmedString(fm.jira_sprint),
    jira: asTrimmedString(fm.jira),
  };
}

/**
 * Serializes a new track note; `feed` connects it to a schedule of an integration, or
 * to a Jira board (`board`).
 */
export function serializePeriodTrackNote(
  title: string,
  feed?: { source: DutySource; schedule: string } | { board: string },
): string {
  const lines = !feed
    ? []
    : "board" in feed
      ? [
          "source: jira",
          `board: ${/^\d+$/.test(feed.board) ? feed.board : JSON.stringify(feed.board)}`,
        ]
      : [`source: ${feed.source}`, `schedule: ${JSON.stringify(feed.schedule)}`];
  return ["---", "type: period_track", `title: ${JSON.stringify(title)}`, ...lines, "---", ""].join(
    "\n",
  );
}

/**
 * Serializes a new period note: flat frontmatter and an empty goal heading — but no
 * heading for somebody's turn, which has no goal.
 */
export function serializePeriodNote(
  period: NewPeriod,
  trackLink: string,
  personLink?: string,
): string {
  const jira = period.jiraSprint;
  return [
    "---",
    "type: period",
    `track: ${JSON.stringify(trackLink)}`,
    `title: ${JSON.stringify(period.title)}`,
    ...(personLink ? [`person: ${JSON.stringify(personLink)}`] : []),
    `start: ${period.start}`,
    `end: ${period.end}`,
    ...(jira ? [`jira_sprint: ${/^\d+$/.test(jira) ? jira : JSON.stringify(jira)}`] : []),
    ...(period.jira ? [`jira: ${JSON.stringify(period.jira)}`] : []),
    "---",
    "",
    ...(personLink ? [] : ["## Цель", "", ...(period.goal ? [period.goal, ""] : [])]),
  ].join("\n");
}
