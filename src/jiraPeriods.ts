import { dayIndexOf, isoOfDayIndex } from "@/gantt";
import type { BoardSprint } from "@/integrations";
import type { NewPeriod, Period } from "@/periods";

/**
 * A period track fed from a Jira board — суперспринты kept in Jira as the sprints of a
 * board of their own. The track note says `source: jira` and `board: <id>`; the sync
 * (`AxoniteProjectsPlugin.syncJiraPeriods`) makes a period note per sprint of that board
 * and keeps its title and dates in step, the note knowing its sprint by `jira_sprint`
 * and linking to it in Jira by `jira`.
 * Jira owns the dates, so the Gantt draws such a track's cells read-only. Nothing is
 * ever deleted: a sprint gone from Jira leaves its note behind.
 */

/** How many of the board's latest closed sprints get a note; older history is not pulled. */
export const JIRA_PERIOD_CLOSED = 2;

/** What the sync writes into an existing period note. */
export interface JiraPeriodUpdate {
  path: string;
  jiraSprint: string;
  /** The sprint's address in Jira. */
  jira: string;
  title: string;
  start: string;
  end: string;
}

export interface JiraPeriodPlan {
  create: NewPeriod[];
  update: JiraPeriodUpdate[];
}

/** The inclusive local days `[from, to]` of a sprint's ISO date-times, as the team sprints read them. */
function sprintDays(start: string, end: string): { from: number; to: number } | null {
  const startTime = Date.parse(start);
  const endTime = Date.parse(end);
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime)) return null;
  const dayOf = (time: number): number => {
    const date = new Date(time);
    return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
  };
  const from = dayOf(startTime);
  const to = dayOf(endTime);
  return to < from ? null : { from, to };
}

/** A sprint with its title and inclusive local days. */
interface DatedSprint {
  sprint: BoardSprint;
  title: string;
  from: number;
  to: number;
}

/**
 * The board's sprints that have a name and a window of days, by start. An end running
 * into the next sprint's first day is cut back a day.
 */
function datedSprints(sprints: readonly BoardSprint[]): DatedSprint[] {
  const dated = sprints
    .flatMap((sprint) => {
      const days = sprintDays(sprint.start, sprint.end);
      const title = sprint.name.trim();
      return days && title.length > 0 ? [{ sprint, title, ...days }] : [];
    })
    .sort((a, b) => a.from - b.from);
  for (let i = 0; i + 1 < dated.length; i++) {
    const next = dated[i + 1].from;
    if (dated[i].to >= next && next - 1 >= dated[i].from) dated[i].to = next - 1;
  }
  return dated;
}

/** How many sprints a board's preview shows. */
export const SPRINT_PREVIEW_COUNT = 5;

/** A sprint as a board's preview lists it. */
export interface SprintPreview {
  title: string;
  /** First day, `YYYY-MM-DD`. */
  start: string;
  /** Last day, inclusive, `YYYY-MM-DD`. */
  end: string;
  /** The active sprint, else the one `today` falls into. */
  current: boolean;
}

/**
 * A sample of a board's sprints, to see what a track fed from it would hold: the last
 * {@link SPRINT_PREVIEW_COUNT} of `sprints` by start, the current one among them marked.
 */
export function previewSprints(sprints: readonly BoardSprint[], today: number): SprintPreview[] {
  const shown = datedSprints(sprints).slice(-SPRINT_PREVIEW_COUNT);
  const current =
    shown.find((d) => d.sprint.state === "active") ??
    shown.find((d) => d.from <= today && today <= d.to);
  return shown.map((d) => ({
    title: d.title,
    start: isoOfDayIndex(d.from),
    end: isoOfDayIndex(d.to),
    current: d === current,
  }));
}

/**
 * What to write so the track's period notes match the board's sprints: the open ones
 * (active and future), the last {@link JIRA_PERIOD_CLOSED} closed, and every sprint a
 * note already names. A sprint finds its note by `jira_sprint`, else a note of the same
 * title that names no sprint (a period made by hand before the track was connected);
 * without one a note is created. A note already matching is left alone.
 */
export function planJiraPeriods(
  periods: readonly Period[],
  sprints: readonly BoardSprint[],
): JiraPeriodPlan {
  const dated = datedSprints(sprints);
  const byJira = new Map<string, Period>();
  for (const period of periods) if (period.jiraSprint) byJira.set(period.jiraSprint, period);
  const recentClosed = new Set(
    dated
      .filter((d) => d.sprint.state === "closed")
      .sort((a, b) => a.to - b.to)
      .slice(-JIRA_PERIOD_CLOSED)
      .map((d) => d.sprint.id),
  );
  const adopted = new Set<string>();
  const plan: JiraPeriodPlan = { create: [], update: [] };
  for (const { sprint, title, from, to } of dated) {
    const wanted =
      sprint.state !== "closed" || recentClosed.has(sprint.id) || byJira.has(sprint.id);
    if (!wanted) continue;
    const start = isoOfDayIndex(from);
    const end = isoOfDayIndex(to);
    const note =
      byJira.get(sprint.id) ??
      periods.find((p) => !p.jiraSprint && !adopted.has(p.path) && p.title.trim() === title);
    if (!note) {
      plan.create.push({
        title,
        start,
        end,
        jiraSprint: sprint.id,
        jira: sprint.url,
        goal: sprint.goal,
      });
      continue;
    }
    adopted.add(note.path);
    const same =
      note.jiraSprint === sprint.id &&
      note.jira === sprint.url &&
      note.title === title &&
      note.start !== undefined &&
      note.end !== undefined &&
      dayIndexOf(note.start) === from &&
      dayIndexOf(note.end) === to;
    if (!same) {
      plan.update.push({
        path: note.path,
        jiraSprint: sprint.id,
        jira: sprint.url,
        title,
        start,
        end,
      });
    }
  }
  return plan;
}
