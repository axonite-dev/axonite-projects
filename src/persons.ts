import { isDayOff, WorkCalendar } from "@/calendar";
import { dayIndexOf, GanttRange } from "@/gantt";
import { asIsoDate, asNumber, asShare, KindDef, RawFrontmatter } from "@/model";

/**
 * Persons and their absences — a project's third branch next to `Streams/` and `Teams/`:
 *
 * ```
 * <root>/<PROJECT>/Persons/<PERSON>/<PERSON>.md                    type: person
 * <root>/<PROJECT>/Persons/<PERSON>/Absences/<YYYY>/<ABSENCE>.md   type: absence
 * ```
 *
 * The project stands in for the organisation: a person belongs to one project and may
 * be a member of several of its teams (the team note's `members` links). An absence
 * belongs to the person whose folder holds it; its `person` frontmatter link is there
 * for Obsidian (backlinks, Dataview), not for the plugin. Its `kind` is the key of one
 * of the project's `absence_kinds` (same shape as the stream `kinds`).
 */

/** An absence note. Drawn only when it has both dates. */
export interface Absence {
  /** Vault path of the absence note. */
  path: string;
  /** Key of one of the project's absence kinds; may be absent or unknown. */
  kind?: string;
  /** First day, `YYYY-MM-DD`. */
  start?: string;
  /** Last day, inclusive, `YYYY-MM-DD`. */
  end?: string;
  /**
   * `hibob_request`: the id of the HiBob time-off request the absence was made from —
   * HiBob owns its dates and kind (see `hibobAbsences.ts`), so the Gantt draws it locked.
   */
  hibobRequest?: string;
}

/** A person note with their absences (sorted by start). */
export interface Person {
  /** Vault path of the person note. */
  path: string;
  /** Path-safe folder name of the person under `Persons/`. */
  folder: string;
  /** `first_name`, when the note has one. */
  firstName?: string;
  /** `last_name`, when the note has one. */
  lastName?: string;
  /** «Имя Фамилия» from the name fields, falling back to `title`, then to the folder name. */
  title: string;
  /** `email`, lower-cased — how an on-call shift from a scheduler finds the person. */
  email?: string;
  /**
   * `capacity`: the share of the person's time the team plans on, 0…1 (a lead, a
   * part-time guest from another team); 1 when unset. See `capacity.ts`.
   */
  capacity: number;
  /**
   * `sprint_points`: the person's norm — the story points they take in a whole sprint
   * at a full share with no absence or duty. A sprint scales it by availability (see
   * `personPoints` in `capacity.ts`); unset, the team's rate stands in for it.
   */
  sprintPoints?: number;
  /** `jira_account`: the person's Jira `accountId` — how a task's assignee finds them. */
  jiraAccount?: string;
  /** `hibob_id`: the person's HiBob employee id — whose time off becomes their absences. */
  hibobId?: string;
  absences: Absence[];
}

/** A person's name, as the creation prompt asks for it. */
export interface PersonName {
  firstName: string;
  lastName: string;
}

/** What the creation prompt records about a new person. */
export interface NewPerson extends PersonName {
  /** `email`, when given — how an on-call shift finds the person. */
  email?: string;
  /** `jira_account`, for a person made from a Jira assignee. */
  jiraAccount?: string;
  /** Vault paths of the project's team notes whose `members` the person joins. */
  teamPaths: string[];
}

/** A loose `name@host` check: enough to catch a typo, not to validate an address. */
export function isPlausibleEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+$/.test(value);
}

/** «Имя Фамилия» — how a person is shown, and what their folder and note are named. */
export function personFullName(name: PersonName): string {
  return `${name.firstName} ${name.lastName}`.trim();
}

/**
 * Shorter forms of «Имя Фамилия» for a cell too narrow for the name, longest first:
 * the initials («ИФ»), then the first name's letter («И»). A one-word name has only
 * its letter.
 */
export function personNameAbbreviations(name: string): string[] {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  if (words.length === 0) return [];
  const first = words[0].charAt(0).toUpperCase();
  if (words.length === 1) return [first];
  return [first + words[words.length - 1].charAt(0).toUpperCase(), first];
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** A non-negative number of story points, else `undefined`. */
function asPoints(value: unknown): number | undefined {
  const number = asNumber(value);
  return number !== undefined && number >= 0 ? number : undefined;
}

/** Parses a person note (`type: person`); `null` for anything else. Absences are filled by the repository. */
export function parsePersonFrontmatter(
  fm: RawFrontmatter | undefined,
  path: string,
  folder: string,
): Person | null {
  if (!fm || fm.type !== "person") return null;
  const firstName = asTrimmedString(fm.first_name);
  const lastName = asTrimmedString(fm.last_name);
  const fullName = personFullName({ firstName: firstName ?? "", lastName: lastName ?? "" });
  return {
    path,
    folder,
    firstName,
    lastName,
    title: fullName.length > 0 ? fullName : (asTrimmedString(fm.title) ?? folder),
    email: asTrimmedString(fm.email)?.toLowerCase(),
    capacity: asShare(fm.capacity) ?? 1,
    sprintPoints: asPoints(fm.sprint_points),
    jiraAccount: asTrimmedString(fm.jira_account),
    hibobId: asTrimmedString(fm.hibob_id),
    absences: [],
  };
}

/**
 * Parses an absence note (`type: absence`); `null` for anything else. Dates that do
 * not make a window (a missing one, or an end before the start) are dropped, so the
 * note is listed but not drawn.
 */
export function parseAbsenceFrontmatter(
  fm: RawFrontmatter | undefined,
  path: string,
): Absence | null {
  if (!fm || fm.type !== "absence") return null;
  const start = asIsoDate(fm.start);
  const end = asIsoDate(fm.end);
  const dated = start !== undefined && end !== undefined && end >= start;
  return {
    path,
    kind: asTrimmedString(fm.kind),
    start: dated ? start : undefined,
    end: dated ? end : undefined,
    hibobRequest: asTrimmedString(fm.hibob_request),
  };
}

/** Serializes a new person note; `email` only when given. */
export function serializePersonNote(person: NewPerson): string {
  return [
    "---",
    "type: person",
    `first_name: ${JSON.stringify(person.firstName)}`,
    `last_name: ${JSON.stringify(person.lastName)}`,
    ...(person.email ? [`email: ${JSON.stringify(person.email)}`] : []),
    ...(person.jiraAccount ? [`jira_account: ${JSON.stringify(person.jiraAccount)}`] : []),
    "---",
    "",
  ].join("\n");
}

/** What a new absence note records. */
export interface NewAbsence {
  /** Key of the absence kind, or `null` for none. */
  kind: string | null;
  start: string;
  end: string;
  /** `hibob_request`, for an absence made from a HiBob time-off request. */
  hibobRequest?: string;
}

/** Serializes a new absence note: flat frontmatter, an empty body. */
export function serializeAbsenceNote(absence: NewAbsence, personLink: string): string {
  return [
    "---",
    "type: absence",
    `person: ${JSON.stringify(personLink)}`,
    ...(absence.kind === null ? [] : [`kind: ${JSON.stringify(absence.kind)}`]),
    `start: ${absence.start}`,
    `end: ${absence.end}`,
    ...(absence.hibobRequest ? [`hibob_request: ${JSON.stringify(absence.hibobRequest)}`] : []),
    "---",
    "",
  ].join("\n");
}

/** The basename of a new absence note: its first day and the kind's label (`2026-11-02 Отпуск`). */
export function absenceNoteName(start: string, kind: KindDef | undefined): string {
  const label = kind?.label.trim() ?? "";
  return label.length > 0 ? `${start} ${label}` : `${start} Отсутствие`;
}

/** The label an absence is shown with: its kind's, or a neutral «Отсутствие». */
export function absenceLabel(absence: Absence, kinds: readonly KindDef[]): string {
  const kind = kinds.find((candidate) => candidate.key === absence.kind);
  const label = kind?.label.trim() ?? "";
  return label.length > 0 ? label : "Отсутствие";
}

/** An absence laid out on the Gantt timeline: clipped to the range, in day offsets. */
export interface AbsenceSegment {
  absence: Absence;
  /** Offset of the drawn first day from the range start. */
  offset: number;
  /** Drawn length in days (after clipping). */
  days: number;
}

/** The dated absences that touch `range`, clipped to it, in start order. */
export function absenceSegments(absences: readonly Absence[], range: GanttRange): AbsenceSegment[] {
  const segments: AbsenceSegment[] = [];
  for (const absence of absences) {
    if (absence.start === undefined || absence.end === undefined) continue;
    const from = Math.max(dayIndexOf(absence.start), range.start);
    const to = Math.min(dayIndexOf(absence.end) + 1, range.end);
    if (to <= from) continue;
    segments.push({ absence, offset: from - range.start, days: to - from });
  }
  return segments;
}

/** An absence segment placed in a lane of its person's row. */
export interface LanedAbsence extends AbsenceSegment {
  /** 0 — the row's first lane, top to bottom. */
  lane: number;
}

/**
 * Lays a person's absence segments out in lanes, so that overlapping ones — the same
 * leave from two sources, say a hand-made note and HiBob's — stand one under another
 * instead of one over another: by start, each in the first lane free on its first day;
 * on the same start a hand-made one comes before one from HiBob. Returns the segments
 * with their lanes and how many lanes the row needs (at least 1).
 */
export function absenceLanes(segments: readonly AbsenceSegment[]): {
  laned: LanedAbsence[];
  lanes: number;
} {
  const order = [...segments].sort(
    (a, b) =>
      a.offset - b.offset ||
      Number(a.absence.hibobRequest !== undefined) - Number(b.absence.hibobRequest !== undefined) ||
      b.days - a.days,
  );
  /** Each lane's first free offset. */
  const free: number[] = [];
  const laned = order.map((segment) => {
    let lane = free.findIndex((from) => from <= segment.offset);
    if (lane < 0) lane = free.push(0) - 1;
    free[lane] = segment.offset + segment.days;
    return { ...segment, lane };
  });
  return { laned, lanes: Math.max(free.length, 1) };
}

/**
 * The first day, from `today` on, that is neither off by the project's `calendar`
 * (a weekend, a holiday) nor covered by one of `absences` — where a quick one-day
 * absence of this person goes.
 */
export function firstFreeWorkday(
  absences: readonly Absence[],
  today: number,
  calendar: WorkCalendar,
): number {
  const taken = absences.flatMap((absence) =>
    absence.start === undefined || absence.end === undefined
      ? []
      : [{ start: dayIndexOf(absence.start), end: dayIndexOf(absence.end) }],
  );
  let day = today;
  while (
    isDayOff(day, calendar) ||
    taken.some((window) => window.start <= day && day <= window.end)
  ) {
    day++;
  }
  return day;
}
