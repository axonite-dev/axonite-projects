import { asIsoDate, RawFrontmatter } from "@/model";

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
}

/** A track note with its periods (sorted by start). */
export interface PeriodTrack {
  /** Vault path of the track note. */
  path: string;
  /** Path-safe folder name of the track under `Periods/`. */
  folder: string;
  /** `title`, falling back to the folder name. */
  title: string;
  periods: Period[];
}

/** What a new period note records. */
export interface NewPeriod {
  title: string;
  start: string;
  end: string;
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
  return { path, folder, title: asTrimmedString(fm.title) ?? folder, periods: [] };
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
  return {
    path,
    title: asTrimmedString(fm.title) ?? basename,
    start: dated ? start : undefined,
    end: dated ? end : undefined,
  };
}

/** Serializes a new track note. */
export function serializePeriodTrackNote(title: string): string {
  return ["---", "type: period_track", `title: ${JSON.stringify(title)}`, "---", ""].join("\n");
}

/** Serializes a new period note: flat frontmatter and an empty goal heading. */
export function serializePeriodNote(period: NewPeriod, trackLink: string): string {
  return [
    "---",
    "type: period",
    `track: ${JSON.stringify(trackLink)}`,
    `title: ${JSON.stringify(period.title)}`,
    `start: ${period.start}`,
    `end: ${period.end}`,
    "---",
    "",
    "## Цель",
    "",
  ].join("\n");
}
