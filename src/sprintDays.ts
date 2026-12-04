import { setTooltip } from "obsidian";
import { isDayOff, WorkCalendar } from "@/calendar";
import { isoOfDayIndex } from "@/gantt";

/**
 * A person's sprint day by day — one small cell per day in the light shades of the
 * status colours: a workday green, on duty yellow, absent grey with a cross, a weekend or
 * a holiday red; a gap before every Monday; the days off a sprint starts with before its
 * first Monday left out. Drawn by the sprint plan's team and the team statistics' chart
 * (under a sprint, for the person lit). Styles: `.axonite-projects-plan-days` (the row,
 * its cells sharing its width) and `.axonite-projects-plan-day`.
 */

const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];

/** A day index as «пн 15.01». */
export function dayLabel(day: number): string {
  const iso = isoOfDayIndex(day);
  return `${WEEKDAYS[new Date(day * 86_400_000).getUTCDay()]} ${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
}

export interface SprintDaysInput {
  /** The sprint's first and last day, day indices. */
  start: number;
  end: number;
  /** The person's absent and on-call workdays. */
  absent: Iterable<number>;
  duty: Iterable<number>;
  calendar: WorkCalendar;
}

/** Appends the row of the sprint's days to `parent` and returns it. */
export function renderSprintDays(parent: HTMLElement, input: SprintDaysInput): HTMLElement {
  const row = parent.createSpan({ cls: "axonite-projects-plan-days" });
  const absent = new Set(input.absent);
  const duty = new Set(input.duty);
  const { calendar } = input;
  // A sprint started on a weekend (Jira's dates, say) begins with its first workday: a
  // lone day off before the first week's gap would read as a stray mark. Only the days
  // before the first Monday go — a week of holidays (New Year's) stays in sight.
  let first = input.start;
  while (
    first < input.end &&
    isDayOff(first, calendar) &&
    new Date(first * 86_400_000).getUTCDay() !== 1
  ) {
    first++;
  }
  for (let day = first; day <= input.end; day++) {
    const cell = row.createSpan({ cls: "axonite-projects-plan-day" });
    // A gap before every Monday but the first day: the weeks read apart.
    if (day > first && new Date(day * 86_400_000).getUTCDay() === 1) {
      cell.addClass("is-week-start");
    }
    let what = "работа";
    if (isDayOff(day, calendar)) {
      cell.addClass("is-weekend");
      what = calendar.holidays.has(day) ? "праздник" : "выходной";
    } else if (absent.has(day)) {
      cell.addClass("is-absent");
      what = "отсутствие";
    } else if (duty.has(day)) {
      cell.addClass("is-duty");
      what = "дежурство";
    }
    setTooltip(cell, `${dayLabel(day)} · ${what}`, { delay: 200 });
  }
  return row;
}
