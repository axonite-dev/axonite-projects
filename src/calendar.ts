/**
 * A project's work calendar: the plain Monday-to-Friday week, amended by the project
 * note's `holidays:` (weekdays off — праздники) and `working_days:` (weekend days
 * worked — переносы), both lists of `YYYY-MM-DD`. One calendar for everyone in the
 * project; it decides what the Gantt shades and what capacity counts as a workday.
 *
 * Import-free on purpose: `model.ts` parses it, and the day arithmetic here is the
 * same as `gantt.ts`'s (`dayIndexOf` — whole UTC days since 1970-01-01).
 */

const DAY_MS = 86_400_000;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface WorkCalendar {
  /** Weekdays off, as day indices. */
  holidays: ReadonlySet<number>;
  /** Saturdays and Sundays worked, as day indices. */
  workingDays: ReadonlySet<number>;
}

/** The calendar of a project whose note amends nothing. */
export const PLAIN_WEEK: WorkCalendar = { holidays: new Set(), workingDays: new Set() };

/** Whether a day index falls on Saturday or Sunday. */
function weekendDay(day: number): boolean {
  // 1970-01-01 was a Thursday: (day + 3) mod 7 is 0 on Monday … 6 on Sunday.
  return (((day + 3) % 7) + 7) % 7 >= 5;
}

/** Whether nobody works on `day`: a holiday, or a weekend day not moved to a workday. */
export function isDayOff(day: number, calendar: WorkCalendar = PLAIN_WEEK): boolean {
  if (calendar.holidays.has(day)) return true;
  if (calendar.workingDays.has(day)) return false;
  return weekendDay(day);
}

/** Whether `day` is off by the calendar's own say rather than by the plain week. */
export function isHoliday(day: number, calendar: WorkCalendar): boolean {
  return calendar.holidays.has(day);
}

function parseDays(value: unknown): Set<number> {
  const days = new Set<number>();
  if (!Array.isArray(value)) return days;
  for (const item of value) {
    let iso: string | undefined;
    if (typeof item === "string") iso = item.trim();
    else if (item instanceof Date && !Number.isNaN(item.getTime())) {
      iso = item.toISOString().slice(0, 10);
    }
    const match = iso === undefined ? null : DAY_RE.exec(iso);
    if (!match) continue;
    days.add(Math.round(Date.UTC(+match[1], +match[2] - 1, +match[3]) / DAY_MS));
  }
  return days;
}

/** The calendar from a project note's `holidays:` and `working_days:`; unreadable entries are skipped. */
export function parseWorkCalendar(holidays: unknown, workingDays: unknown): WorkCalendar {
  const off = parseDays(holidays);
  const on = parseDays(workingDays);
  // A day in both lists is a holiday — the safer reading for capacity.
  for (const day of off) on.delete(day);
  return { holidays: off, workingDays: on };
}

/** Days as sorted `YYYY-MM-DD` strings — the frontmatter's form. */
export function serializeDays(days: Iterable<number>): string[] {
  return [...days]
    .sort((a, b) => a - b)
    .map((day) => new Date(day * DAY_MS).toISOString().slice(0, 10));
}

/**
 * The calendar with `day` flipped: a working day becomes a day off (a weekday a
 * holiday, a moved weekend day back to a weekend), a day off a working one (a holiday
 * back to a weekday, a weekend day a moved workday).
 */
export function toggleDayOff(calendar: WorkCalendar, day: number): WorkCalendar {
  const holidays = new Set(calendar.holidays);
  const workingDays = new Set(calendar.workingDays);
  if (isDayOff(day, calendar)) {
    holidays.delete(day);
    if (weekendDay(day)) workingDays.add(day);
  } else {
    workingDays.delete(day);
    if (!weekendDay(day)) holidays.add(day);
  }
  return { holidays, workingDays };
}
