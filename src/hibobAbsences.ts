import { dayIndexOf, isoOfDayIndex } from "@/gantt";
import type { HolidayEntry, OutEntry, TimeOffRequest } from "@/integrations";
import type { KindDef } from "@/model";
import type { Absence, NewAbsence } from "@/persons";
import { KIND_COLOR_NAMES } from "@/settings";

/**
 * The persons' absences fed from HiBob (`AxoniteProjectsPlugin.syncHibobAbsences`): a
 * person is found among HiBob's employees by their `email` (else by the same name) once,
 * and keeps the employee's id as `hibob_id`; their time-off requests in the window
 * become absence notes carrying `hibob_request`, kept in step with HiBob — dates and
 * kind rewritten when the request changes, the note trashed when the request is
 * declined, cancelled or gone. HiBob owns such an absence, so the Gantt draws it locked.
 * A half day counts as a whole one: the absences are in whole days.
 */

/** How far back the sync reads time off, days — a short past keeps each answer small. */
export const HIBOB_PAST_DAYS = 30;

/** How far ahead the sync reads time off, days. */
export const HIBOB_FUTURE_DAYS = 180;

/** How long a person HiBob did not find is not looked up again, days. */
export const HIBOB_MISS_RETRY_DAYS = 7;

/**
 * How many days from today the who-is-out fallback reads — for the persons whose requests
 * the account may not see (HTTP 403); one call per weekday.
 */
export const HIBOB_OUT_DAYS = 7;

/** How many days before today the who-is-out fallback reads as well. */
export const HIBOB_OUT_PAST_DAYS = 14;

/**
 * How many days from today the holidays are read for the projects' work calendars — one
 * who-is-out call per weekday, once a day; the past is read only as far as
 * `HIBOB_OUT_PAST_DAYS`, a holiday once written staying in the note.
 */
export const HIBOB_HOLIDAY_DAYS = 90;

/** How often the holidays are read, hours: the calendars hardly change. */
export const HIBOB_HOLIDAYS_HOURS = 24;

/** The `hibob_request` prefix of an absence pieced together from who-is-out days. */
export const OUT_REQUEST_PREFIX = "out:";

/** The statuses of a request that make an absence; the rest (declined, cancelled) remove it. */
const KEPT_STATUSES = new Set(["approved", "pending"]);

/** An absence note's dates and kind rewritten by the sync. */
export interface AbsenceUpdate {
  path: string;
  start: string;
  end: string;
  kind: string;
}

/** What the sync does to one person's absences. */
export interface PersonAbsencePlan {
  create: (NewAbsence & { hibobRequest: string })[];
  update: AbsenceUpdate[];
  /** Absence notes to trash. */
  remove: string[];
}

/** The key of the absence kind made for a HiBob policy: stable, so renaming its label keeps it. */
/** What a kind is told by: a request's or a who-is-out entry's policy. */
type Policy = Pick<TimeOffRequest, "policyType" | "policy">;

function policyKey(request: Policy): string {
  const id = (request.policyType ?? request.policy)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `hibob-${id || "time-off"}`;
}

/**
 * The project's absence kinds for HiBob's policies: a kind of the policy's key, else one
 * labelled as the policy, else a new kind (key `hibob-<policy>`, the policy's name, the
 * first colour no kind has yet) added to `kinds` — which is mutated, so the caller writes
 * it back once when `added` is set.
 */
export class PolicyKinds {
  added = false;

  constructor(readonly kinds: KindDef[]) {}

  keyOf(request: Policy): string {
    const key = policyKey(request);
    const label = request.policy.trim().toLowerCase();
    const known =
      this.kinds.find((kind) => kind.key === key) ??
      this.kinds.find((kind) => kind.label.trim().toLowerCase() === label);
    if (known) return known.key;
    const used = new Set(this.kinds.map((kind) => kind.color));
    const color =
      KIND_COLOR_NAMES.find((name) => !used.has(name)) ??
      KIND_COLOR_NAMES[this.kinds.length % KIND_COLOR_NAMES.length];
    this.kinds.push({ key, label: request.policy.trim(), color });
    this.added = true;
    return key;
  }
}

/**
 * What to do to a person's `absences` given their `requests` read over `[from, to]`:
 * a kept request with no note is created, one whose note differs is updated; a note of
 * a request now declined or cancelled is removed, as is one overlapping the window whose
 * request is no longer listed. Absences not from HiBob are left alone.
 */
export function planPersonAbsences(
  absences: readonly Absence[],
  requests: readonly TimeOffRequest[],
  kinds: PolicyKinds,
  from: string,
  to: string,
): PersonAbsencePlan {
  const plan: PersonAbsencePlan = { create: [], update: [], remove: [] };
  const byRequest = new Map<string, Absence[]>();
  for (const absence of absences) {
    if (!absence.hibobRequest) continue;
    const list = byRequest.get(absence.hibobRequest) ?? [];
    list.push(absence);
    byRequest.set(absence.hibobRequest, list);
  }
  const listed = new Set<string>();
  for (const request of requests) {
    listed.add(request.id);
    const notes = byRequest.get(request.id) ?? [];
    if (!KEPT_STATUSES.has(request.status) || request.end < request.start) {
      plan.remove.push(...notes.map((note) => note.path));
      continue;
    }
    const kind = kinds.keyOf(request);
    const [note, ...duplicates] = notes;
    plan.remove.push(...duplicates.map((duplicate) => duplicate.path));
    if (!note) {
      plan.create.push({ kind, start: request.start, end: request.end, hibobRequest: request.id });
    } else if (note.start !== request.start || note.end !== request.end || note.kind !== kind) {
      plan.update.push({ path: note.path, start: request.start, end: request.end, kind });
    }
  }
  for (const [id, notes] of byRequest) {
    if (listed.has(id)) continue;
    for (const note of notes) {
      // Only within the window read: a request outside it was simply not asked for.
      if (
        note.start !== undefined &&
        note.end !== undefined &&
        note.end >= from &&
        note.start <= to
      ) {
        plan.remove.push(note.path);
      }
    }
  }
  return plan;
}

/**
 * The weekdays of the who-is-out window — `HIBOB_OUT_PAST_DAYS` back and `HIBOB_OUT_DAYS`
 * from `today` on (`YYYY-MM-DD`): weekends are not asked.
 */
export function outDays(today: number): string[] {
  return weekdays(today - HIBOB_OUT_PAST_DAYS, today + HIBOB_OUT_DAYS);
}

/**
 * The weekdays whose holidays are read — `HIBOB_OUT_PAST_DAYS` back and
 * `HIBOB_HOLIDAY_DAYS` from `today` on: a holiday on a weekend changes nothing.
 */
export function holidayDays(today: number): string[] {
  return weekdays(today - HIBOB_OUT_PAST_DAYS, today + HIBOB_HOLIDAY_DAYS);
}

/** The weekdays of `[from, to)` (day indices) as `YYYY-MM-DD`. */
function weekdays(from: number, to: number): string[] {
  const days: string[] = [];
  for (let day = from; day < to; day++) {
    const weekday = new Date(day * 86_400_000).getUTCDay();
    if (weekday !== 0 && weekday !== 6) days.push(isoOfDayIndex(day));
  }
  return days;
}

/** What the holidays from HiBob do to a project's `holidays:`. */
export interface HolidayPlan {
  /** The project's holidays after the sync, day indices. */
  holidays: Set<number>;
  /** HiBob's holidays as of this sync — the next one's base, `YYYY-MM-DD`, sorted. */
  base: string[];
  added: number;
  removed: number;
}

/**
 * A project's holidays brought in step with HiBob. One calendar serves the whole
 * project while HiBob keeps one per site, so a day read is HiBob's holiday when more
 * than half of the project's employees (`employeeIds`, HiBob ids) have a company-calendar
 * day off on it. Against the `base` — HiBob's holidays as of the last sync — only what
 * HiBob changed is applied, so a day added or removed by hand stays as it is: a day that
 * became HiBob's holiday is added, one that stopped being one is removed. Days not read
 * (`holidays` holds only those read) keep their base; with no employee nothing changes.
 */
export function planProjectHolidays(
  current: ReadonlySet<number>,
  base: readonly string[],
  holidays: ReadonlyMap<string, readonly HolidayEntry[]>,
  employeeIds: readonly string[],
): HolidayPlan {
  const ids = new Set(employeeIds);
  const result = new Set(current);
  const nextBase = new Set(base.filter((day) => !holidays.has(day)));
  let added = 0;
  let removed = 0;
  if (ids.size === 0) return { holidays: result, base: [...base].sort(), added, removed };
  const before = new Set(base);
  for (const [day, entries] of holidays) {
    const off = new Set(
      entries
        .filter((entry) => ids.has(entry.employeeId) && entry.start <= day && day <= entry.end)
        .map((entry) => entry.employeeId),
    );
    const holiday = off.size * 2 > ids.size;
    const index = dayIndexOf(day);
    if (holiday) nextBase.add(day);
    if (holiday && !before.has(day) && !result.has(index)) {
      result.add(index);
      added++;
    } else if (!holiday && before.has(day) && result.has(index)) {
      result.delete(index);
      removed++;
    }
  }
  return { holidays: result, base: [...nextBase].sort(), added, removed };
}

/**
 * What to do to a person's absences given who-is-out lists (`outs`, by day, only the days
 * that were read) — for a person whose requests the account may not see. Days with the
 * same kind make one absence, a day not asked (a weekend) bridging them. Such an absence
 * has no request behind it: it carries `hibob_request: out:<employee>:<first day>` and is
 * matched by kind and overlap — a note of the same kind overlapping or touching a run
 * takes the run's days within the window and keeps its own outside it (a past start, an
 * end past the window, which the lists cannot tell); a note of these days no run covers
 * ends the day before the window when it began before it, else is removed. Notes from
 * requests and hand-made ones are left alone.
 */
export function planOutAbsences(
  absences: readonly Absence[],
  outs: ReadonlyMap<string, readonly OutEntry[]>,
  employeeId: string,
  kinds: PolicyKinds,
): PersonAbsencePlan {
  const plan: PersonAbsencePlan = { create: [], update: [], remove: [] };
  const days = [...outs.keys()].sort();
  if (days.length === 0) return plan;
  const first = days[0];
  const last = days[days.length - 1];
  const runs: { start: string; end: string; kind: string }[] = [];
  let previous: string | null = null;
  for (const day of days) {
    const entry = outs.get(day)?.find((out) => out.employeeId === employeeId);
    const kind = entry ? kinds.keyOf(entry) : null;
    const run = runs[runs.length - 1];
    if (kind !== null && run && previous !== null && run.end === previous && run.kind === kind) {
      run.end = day;
    } else if (kind !== null) {
      runs.push({ start: day, end: day, kind });
    }
    previous = kind === null ? null : day;
  }
  const notes = absences.filter(
    (absence) =>
      absence.hibobRequest?.startsWith(OUT_REQUEST_PREFIX) &&
      absence.start !== undefined &&
      absence.end !== undefined,
  );
  const used = new Set<string>();
  const touches = (note: Absence, run: { start: string; end: string }): boolean =>
    dayIndexOf(note.end as string) >= dayIndexOf(run.start) - 1 &&
    dayIndexOf(note.start as string) <= dayIndexOf(run.end) + 1;
  for (const run of runs) {
    const note = notes.find(
      (candidate) =>
        !used.has(candidate.path) && candidate.kind === run.kind && touches(candidate, run),
    );
    if (!note) {
      plan.create.push({
        kind: run.kind,
        start: run.start,
        end: run.end,
        hibobRequest: `${OUT_REQUEST_PREFIX}${employeeId}:${run.start}`,
      });
      continue;
    }
    used.add(note.path);
    const noteStart = note.start as string;
    const noteEnd = note.end as string;
    const start = run.start === first && noteStart < first ? noteStart : run.start;
    const end = run.end === last && noteEnd > last ? noteEnd : run.end;
    if (start !== noteStart || end !== noteEnd) {
      plan.update.push({ path: note.path, start, end, kind: run.kind });
    }
  }
  for (const note of notes) {
    if (used.has(note.path)) continue;
    const noteStart = note.start as string;
    const noteEnd = note.end as string;
    if (noteEnd < first || noteStart > last) continue;
    if (noteStart < first) {
      const end = isoOfDayIndex(dayIndexOf(first) - 1);
      if (end !== noteEnd) {
        // An empty kind leaves the note's own.
        plan.update.push({ path: note.path, start: noteStart, end, kind: note.kind ?? "" });
      }
    } else {
      plan.remove.push(note.path);
    }
  }
  return plan;
}
