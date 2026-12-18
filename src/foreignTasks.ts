import { burndownTeam } from "@/burndown";
import type { Stream } from "@/model";
import { trackerSprintIs } from "@/sprintPlan";
import type { OtherTeam, StreamTask, TaskSprint } from "@/tasks";
import type { Sprint, Team } from "@/teams";

/**
 * **Another team's tasks** in a stream: an epic may hold the feature's work another team
 * does in its own sprints. A task is another team's when it is an issue of another
 * tracker project than the stream's epic (`BD-832` in an `OTAPAY` epic), or stands in
 * a tracker's sprint that is not the stream team's — the team whose sprints its tasks
 * share most (`burndownTeam`). It stays on the boards — its links are the point — but
 * counts nowhere (`inStreamScope`), and the sprints' projections stand it in the stream
 * team's sprint its own sprint ends in: not before that can the team build on it. Pure.
 */

/**
 * Whether the tracker's `sprint` is another team's than `team`'s: made on another board
 * (Jira's `boardId` against the team's `jira_board`), else — the board unknown — none
 * of the team's sprint notes, while its dates overlap one of them (a team's own
 * sprints never overlap each other).
 */
export function isForeignSprint(sprint: TaskSprint, team: Team): boolean {
  if (sprint.board && team.jiraBoard) return sprint.board !== team.jiraBoard;
  if (team.sprints.some((note) => trackerSprintIs(sprint, note))) return false;
  const { start, end } = sprint;
  if (!start || !end) return false;
  return team.sprints.some(
    (note) =>
      note.start !== undefined && note.end !== undefined && note.start <= end && start <= note.end,
  );
}

/** The tracker project of an issue key: `OTAPAY` of `OTAPAY-1469`. */
export function trackerProjectOf(key: string | undefined): string | undefined {
  const match = key ? /^([A-Za-z][A-Za-z0-9_]*)-\d+$/.exec(key.trim()) : null;
  return match ? match[1].toUpperCase() : undefined;
}

/** The epic of `stream`: its own `tracker_parent`, else its parent's (a substream's). */
export function streamEpicOf(stream: Stream, streams: readonly Stream[]): string | undefined {
  if (stream.trackerParent) return stream.trackerParent;
  return streams.find((each) => each.path === stream.parentPath)?.trackerParent;
}

/**
 * `tasks` (as their notes hold them — the tracker's sprint, not the plan's) with
 * {@link StreamTask.otherTeam} set on another team's: an issue of another tracker
 * project than `epic` (the stream's epic key), or one in another team's sprint than the
 * stream's team's, `team`, else the one {@link burndownTeam} finds among `teams`.
 */
export function markForeignTasks(
  tasks: readonly StreamTask[],
  teams: readonly Team[],
  epic: string | undefined,
  team: Team | undefined = burndownTeam(tasks, teams),
): StreamTask[] {
  const home = trackerProjectOf(epic);
  return tasks.map((task) => {
    const project = trackerProjectOf(task.trackerKey);
    const otherProject = home !== undefined && project !== undefined && project !== home;
    const sprint = task.trackerSprint;
    const otherSprint = sprint !== undefined && team !== undefined && isForeignSprint(sprint, team);
    if (!otherProject && !otherSprint) return task;
    const otherTeam: OtherTeam = {
      ...(otherSprint || (otherProject && sprint) ? { sprint } : {}),
      ...(otherProject ? { project } : {}),
    };
    return { ...task, otherTeam };
  });
}

/**
 * The sprint note of `team` another team's `sprint` stands in on the team's calendar:
 * the one its last day falls in, else the first starting after it; none for a sprint
 * without dates or ending after every note — the future.
 */
export function ownSprintNoteFor(sprint: TaskSprint, team: Team): Sprint | undefined {
  const end = sprint.end;
  if (!end) return undefined;
  const dated = team.sprints
    .filter((note) => note.start !== undefined && note.end !== undefined)
    .sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
  return (
    dated.find((note) => (note.start ?? "") <= end && end <= (note.end ?? "")) ??
    dated.find((note) => (note.start ?? "") > end)
  );
}

/**
 * `tasks` for the sprints' projections: another team's task not planned locally
 * (`plan_sprint` wins, as everywhere) stands in the sprint of `team` its own sprint
 * ends in ({@link ownSprintNoteFor}), named as the stream's own tasks name it — so it
 * joins their sprint's group —, or in no sprint (the future). For display only: what
 * compares with the tracker keeps the notes' own sprint.
 */
export function withForeignOnOwnSprints(
  tasks: readonly StreamTask[],
  team: Team | undefined,
): StreamTask[] {
  if (!team || !tasks.some((task) => task.otherTeam?.sprint)) return [...tasks];
  const own = tasks.filter((task) => !task.otherTeam);
  const sprintOf = (note: Sprint): TaskSprint => {
    const id =
      note.jiraSprint ??
      own.find((task) => task.trackerSprint && trackerSprintIs(task.trackerSprint, note))
        ?.trackerSprint?.id ??
      note.path;
    return { id, name: note.title, start: note.start, end: note.end };
  };
  return tasks.map((task) => {
    const sprint = task.otherTeam?.sprint;
    if (!sprint || task.planSprint !== undefined) return task;
    const note = ownSprintNoteFor(sprint, team);
    return { ...task, trackerSprint: note ? sprintOf(note) : undefined };
  });
}

/** A day `YYYY-MM-DD` as `D.MM`. */
export function foreignDay(iso: string): string {
  const [, month, date] = iso.split("-");
  return `${Number(date)}.${month}`;
}

/** The mark's text: the other team's sprint, else its tracker project. */
export function otherTeamLabel(other: OtherTeam): string {
  return other.sprint?.name ?? other.project ?? "Другая команда";
}

/** The tooltip of another team's task's mark on a card: its sprint and what that means. */
export function otherTeamText(other: OtherTeam): string {
  const { sprint } = other;
  const dates =
    sprint?.start && sprint.end ? `, ${foreignDay(sprint.start)} – ${foreignDay(sprint.end)}` : "";
  const where = sprint
    ? `спринт «${sprint.name}»${dates}`
    : `проект ${other.project ?? "Jira"}, в спринт не взята`;
  return [
    `Задача другой команды: ${where}.`,
    "Не входит в burndown, прогноз и план стрима; на спринтах стоит в спринте команды, на который приходится конец её спринта.",
  ].join("\n");
}
