import { App, TFile, TFolder } from "obsidian";
import {
  AxoniteProjectsSettings,
  DEFAULT_STREAM_PRIORITY,
  STREAM_STATUS_EMOJI,
  STREAM_STATUS_LABELS,
  StreamPriority,
  StreamStatus,
} from "@/settings";
import {
  formatDate,
  formatDateTime,
  formatLogTimestamp,
  pad2,
  parseLogTimestamp,
} from "@/datetime";
import {
  buildAbsencePath,
  buildPeriodPath,
  buildPeriodTrackPaths,
  buildPersonPaths,
  buildProjectPaths,
  buildStreamPaths,
  buildSprintPath,
  buildSubstreamPath,
  buildTaskPath,
  buildTeamPaths,
  classifyEntityPath,
  projectFolderOf,
  sanitizePathName,
  toRootRelative,
} from "@/layout";
import {
  appendLogEntry,
  asIsoDate,
  editTodoTasks,
  KindDef,
  LogEntry,
  LogEntryChange,
  linkpathOf,
  parseLogEntries,
  parseScheduleChangeMessage,
  parseProjectFrontmatter,
  parseStreamFrontmatter,
  Project,
  ProjectsTree,
  projectWikilink,
  readStreamSection,
  removeLogEntryAt,
  replaceLogEntryAt,
  scheduleChangeMessage,
  serializeProjectNote,
  serializeStreamNote,
  Stream,
  StreamDates,
  streamWikilink,
  TodoEdit,
  writeStreamSection,
} from "@/model";
import { editStreamLinks, NewStreamLink } from "@/streamLinks";
import {
  cadenceSprintsDue,
  parseSprintFrontmatter,
  parseTeamFrontmatter,
  serializeSprintNote,
  serializeTeamNote,
  Sprint,
  Team,
} from "@/teams";
import {
  absenceNoteName,
  NewAbsence,
  parseAbsenceFrontmatter,
  parsePersonFrontmatter,
  Absence,
  Person,
  NewPerson,
  personFullName,
  serializeAbsenceNote,
  serializePersonNote,
} from "@/persons";
import {
  NewPeriod,
  parsePeriodFrontmatter,
  parsePeriodTrackFrontmatter,
  Period,
  PeriodTrack,
  serializePeriodNote,
  serializePeriodTrackNote,
} from "@/periods";
import type { DutySource } from "@/duty";
import {
  localWorkWindow,
  parsePullRequests,
  parseTaskFrontmatter,
  PLAN_FIELDS,
  TrackerLinkChange,
  withoutLinkChanges,
  PLAN_SPRINT_NONE,
  PullRequestReview,
  serializePullRequests,
  serializeTaskNote,
  StreamTask,
  TaskFlag,
} from "@/tasks";
import { sameDescription } from "@/adf";
import { readDescription, TRACKER_JIRA, TrackerBase, writeDescription } from "@/trackerTasks";
import type { TrackerChange } from "@/sprintPlan";
import { isoOfDayIndex, todayDayIndex } from "@/gantt";
import { serializeDays, WorkCalendar } from "@/calendar";
import { parseSubstreamMirror, substreamEntryKey, substreamMirrorText } from "@/substreamLog";
import { BackfillSprint, sprintRunning, teamParticipants } from "@/capacity";
import type { JiraPeriodPlan } from "@/jiraPeriods";
import type { PersonAbsencePlan } from "@/hibobAbsences";
import {
  addRosterRow,
  emptyTable,
  findRosterRow,
  parseRoster,
  resolveRoster,
  RosterTable,
  setRosterPoints,
  setRosterStats,
  SprintParticipant,
  writeRoster,
} from "@/sprintRoster";

/** Thrown when the configured root folder does not exist in the vault. */
export class RootFolderMissingError extends Error {
  constructor(public readonly rootFolder: string) {
    super(
      rootFolder.length === 0
        ? "Корневая папка не задана в настройках Axonite Projects."
        : `Корневая папка «${rootFolder}» не найдена в волте.`,
    );
    this.name = "RootFolderMissingError";
  }
}

/**
 * How long after a schedule entry was written a further change of the same
 * stream's dates is folded into it instead of adding a new entry (one hour).
 */
export const SCHEDULE_LOG_MERGE_WINDOW_MS = 60 * 60 * 1000;

/** A user-facing, expected creation failure (invalid name, name collision). */
export class EntityCreateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EntityCreateError";
  }
}

/** Outcome of {@link ProjectsRepository.renameStream}. */
export interface StreamRenameResult {
  /** The renamed stream's note path afterwards (unchanged when only the title moved). */
  path: string;
  /**
   * Every note whose path changed, the renamed stream included: with a top-level
   * stream's folder its substreams move too, and whatever holds a path (the Gantt's
   * fold state, a pending focus) is rebased through this list.
   */
  moved: { from: string; to: string }[];
}

/** Thrown when a log-entry operation targets an index outside the `## Логи` section. */
export class LogEntryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LogEntryError";
  }
}

/** The optional fields of a new local task ({@link ProjectsRepository.createTask}). */
export interface NewTaskInput {
  estimate?: number;
  /** Vault path of the assignee's person note. */
  assigneePath?: string;
  /** Vault paths of the task notes it waits for. */
  dependsOnPaths?: readonly string[];
  description?: string;
  /**
   * Vault path of the substream (a stage of the stream) the task is in; a task created on
   * a substream's board is in that substream whatever this says.
   */
  substreamPath?: string;
}

/**
 * Where a stream's tasks live: the `Tasks/` folder `dir` of the top-level stream
 * `ownerPath`; for a substream (`stagePath`) — its parent's, the substream's tasks being
 * those whose `substream` names it.
 */
export interface TaskHome {
  dir: string;
  ownerPath: string;
  /** The substream whose tasks these are; `null` for the stream's own board. */
  stagePath: string | null;
}

/** The optional fields of a new stream ({@link ProjectsRepository.createStream}). */
export interface NewStreamInput {
  /** Default `backlog`. */
  status?: StreamStatus;
  /** Default the parent's, else {@link DEFAULT_STREAM_PRIORITY}. */
  priority?: StreamPriority;
  /** Planned `start` / `end`, `YYYY-MM-DD`. */
  dates?: StreamDates;
  /** A key of the project's stream types; default the type named like the title. */
  streamType?: string;
  /** Vault paths of the stream notes it depends on (finish-to-start). */
  dependsOnPaths?: readonly string[];
  /** Vault path of the owner's person note. */
  ownerPath?: string;
  /** Vault paths of the performers' person notes. */
  performerPaths?: readonly string[];
  /** Markdown for `## Описание`. */
  description?: string;
  /** Markdown for `## Цель`. */
  goal?: string;
  /** Markdown for `## DoD`. */
  dod?: string;
  /** Open items of `## ToDo`. */
  todo?: readonly string[];
  /** Rows of the `## Ссылки` table. */
  links?: readonly NewStreamLink[];
}

/** A stream's goal and definition of done — `null` where the note has no such section. */
export interface StreamGoal {
  goal: string | null;
  dod: string | null;
}

/**
 * Reads and writes the project → stream hierarchy in the vault. Entities are
 * Markdown notes under the configured root folder; this repository scans them
 * (parsing frontmatter via the metadata cache) to assemble the tree, and
 * creates new project/stream notes with the canonical layout and frontmatter.
 */
export class ProjectsRepository {
  constructor(
    private readonly app: App,
    private readonly settings: AxoniteProjectsSettings,
  ) {}

  /**
   * A tracked task's shared fields as the tracker had them at the last pull — kept in
   * the plugin's data, which sets this reader.
   */
  trackerBase: (tracker: string, id: string) => TrackerBase | undefined = () => undefined;

  /**
   * The `## Описание` of the task note at `path` — not in the metadata cache, so the plugin
   * keeps the texts and sets this reader; `undefined` while a note is not read yet.
   */
  taskDescription: (path: string) => string | undefined = () => undefined;

  /** The configured root folder, or `null` when it is unset/missing. */
  getRootFolder(): TFolder | null {
    const root = this.settings.rootFolder.trim();
    if (root.length === 0) return null;
    const folder = this.app.vault.getAbstractFileByPath(root);
    return folder instanceof TFolder ? folder : null;
  }

  /**
   * `true` when `file` sits at a stream note's path. Layout-only — ignores
   * frontmatter and the metadata cache, so it is stable across edits (handy for
   * editor widgets that re-render mid-edit, before the cache catches up).
   */
  isStreamPath(file: TFile): boolean {
    const relative = toRootRelative(this.settings.rootFolder.trim(), file.path);
    return relative !== null && classifyEntityPath(relative).kind === "stream";
  }

  /**
   * The project folder a vault `path` belongs to (its first segment under the
   * root folder), or `null` when the path is outside the root. Layout-only — used
   * by the streams widget to resolve the project a note hosting the block sits in.
   */
  projectFolderForPath(path: string): string | null {
    const relative = toRootRelative(this.settings.rootFolder.trim(), path);
    return relative === null ? null : projectFolderOf(relative);
  }

  /** The absence kinds declared by a project note, or `[]` when it declares none. */
  readProjectAbsenceKinds(file: TFile): KindDef[] {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    return parseProjectFrontmatter(fm, file.basename)?.absenceKinds ?? [];
  }

  /** Writes the project note's `absence_kinds:` frontmatter; an empty list removes the field. */
  async setProjectAbsenceKinds(file: TFile, kinds: KindDef[]): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (kinds.length === 0) {
        delete fm.absence_kinds;
        return;
      }
      fm.absence_kinds = kinds.map((kind) => ({
        key: kind.key,
        label: kind.label,
        color: kind.color,
        ...(kind.icon ? { icon: kind.icon } : {}),
      }));
    });
  }

  /** `true` when `file` sits at a team note's path (`<root>/<project>/Teams/<team>/<team>.md`). Layout-only. */
  isTeamPath(file: TFile): boolean {
    const relative = toRootRelative(this.settings.rootFolder.trim(), file.path);
    return relative !== null && classifyEntityPath(relative).kind === "team";
  }

  /** `true` when `file` sits where a task note does (layout only, not frontmatter). */
  isTaskPath(file: TFile): boolean {
    const relative = toRootRelative(this.settings.rootFolder.trim(), file.path);
    return relative !== null && classifyEntityPath(relative).kind === "task";
  }

  /** `true` when `file` sits where a period track note does (layout only, not frontmatter). */
  isPeriodTrackPath(file: TFile): boolean {
    const relative = toRootRelative(this.settings.rootFolder.trim(), file.path);
    return relative !== null && classifyEntityPath(relative).kind === "periodTrack";
  }

  /**
   * Resolves the parent project of a stream `file` from its path: the project
   * note (`<root>/<project>/<project>.md`) and a display name. Prefers the
   * project note's `name` frontmatter, falling back to the folder name. Returns
   * `null` when the path is outside the root or has no project segment.
   * Layout/cache-only — used by the stream panel (its «Показать на Ганте» jump).
   */
  projectNoteForStream(file: TFile): { path: string; name: string } | null {
    const root = this.settings.rootFolder.trim();
    const folder = this.projectFolderForPath(file.path);
    if (root.length === 0 || folder === null) return null;
    const { notePath } = buildProjectPaths(root, folder);
    const note = this.app.vault.getAbstractFileByPath(notePath);
    const name =
      note instanceof TFile
        ? (parseProjectFrontmatter(this.app.metadataCache.getFileCache(note)?.frontmatter, folder)
            ?.name ?? folder)
        : folder;
    return { path: notePath, name };
  }

  /**
   * `true` when `file` sits at a project note's path (`<root>/<project>/<project>.md`).
   * Layout-only — like {@link isStreamPath}, ignores frontmatter so it is stable
   * mid-edit (used by the project toolbar panel).
   */
  isProjectPath(file: TFile): boolean {
    const relative = toRootRelative(this.settings.rootFolder.trim(), file.path);
    return relative !== null && classifyEntityPath(relative).kind === "project";
  }

  /** The stream types of a project note (the defaults when it declares none). */
  readProjectStreamTypes(file: TFile): KindDef[] {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    return parseProjectFrontmatter(fm, file.basename)?.streamTypes ?? [];
  }

  /**
   * Writes the project note's `stream_types:` — always a list, an empty one too, since
   * a note without the field reads as the default types.
   */
  async setProjectStreamTypes(file: TFile, types: KindDef[]): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm.stream_types = types.map((type) => ({
        key: type.key,
        label: type.label,
        ...(type.icon ? { icon: type.icon } : {}),
      }));
    });
  }

  /**
   * Writes a project note's work calendar — `holidays:` and `working_days:`, each
   * removed when empty.
   */
  async setProjectCalendar(path: string, calendar: WorkCalendar): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      const holidays = serializeDays(calendar.holidays);
      const workingDays = serializeDays(calendar.workingDays);
      if (holidays.length > 0) fm.holidays = holidays;
      else delete fm.holidays;
      if (workingDays.length > 0) fm.working_days = workingDays;
      else delete fm.working_days;
    });
  }

  /** Writes a stream's `stream_type` (a key of the project's stream types); `null` removes it. */
  async setStreamType(path: string, type: string | null): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (type === null) delete fm.stream_type;
      else fm.stream_type = type;
    });
  }

  /** Clears the `stream_type` of every stream under `projectFolder` typed one of `keys` (deleted types). */
  async clearStreamsTypes(projectFolder: string, keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const keySet = new Set(keys);
    const project = this.buildTree().projects.find((p) => p.folder === projectFolder);
    for (const stream of project?.streams ?? []) {
      if (stream.streamType && keySet.has(stream.streamType)) {
        await this.setStreamType(stream.path, null);
      }
    }
  }

  /** The stream kinds declared by a project note, or `[]` when it declares none. */
  readProjectKinds(file: TFile): KindDef[] {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    return parseProjectFrontmatter(fm, file.basename)?.kinds ?? [];
  }

  /**
   * Writes the project note's `kinds:` frontmatter, replacing whatever was there.
   * An empty list removes the field entirely (keeping the note clean).
   */
  async setProjectKinds(file: TFile, kinds: KindDef[]): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (kinds.length === 0) {
        delete fm.kinds;
        return;
      }
      fm.kinds = kinds.map((kind) => ({ key: kind.key, label: kind.label, color: kind.color }));
    });
  }

  /**
   * Clears the `kind` of every stream under `projectFolder` whose kind is one of
   * `keys` — used when a kind is deleted, so no stream is left referencing a kind
   * that no longer exists. A no-op for an unknown project or an empty `keys`.
   */
  async clearStreamsKinds(projectFolder: string, keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const keySet = new Set(keys);
    const project = this.buildTree().projects.find((p) => p.folder === projectFolder);
    if (!project) return;
    for (const stream of project.streams) {
      if (!stream.kind || !keySet.has(stream.kind)) continue;
      const file = this.app.vault.getAbstractFileByPath(stream.path);
      if (file instanceof TFile) {
        await this.app.fileManager.processFrontMatter(file, (fm) => {
          delete fm.kind;
        });
      }
    }
  }

  /**
   * Writes what Jira knows of a closed sprint into its note: `jira_sprint`, and the
   * planned / done points when the velocity report has them. Untouched when nothing
   * changes, so an hourly sync does not rewrite the notes. Returns whether it wrote.
   */
  async setSprintVelocity(
    sprint: Sprint,
    jiraSprint: string,
    planned: number | undefined,
    done: number | undefined,
  ): Promise<boolean> {
    if (
      sprint.jiraSprint === jiraSprint &&
      (planned === undefined || sprint.plannedPoints === planned) &&
      (done === undefined || sprint.donePoints === done)
    ) {
      return false;
    }
    const file = this.app.vault.getAbstractFileByPath(sprint.path);
    if (!(file instanceof TFile)) throw new Error(`Заметка спринта не найдена: ${sprint.path}`);
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm.jira_sprint = /^\d+$/.test(jiraSprint) ? Number(jiraSprint) : jiraSprint;
      if (planned !== undefined) fm.planned_points = planned;
      if (done !== undefined) fm.done_points = done;
    });
    return true;
  }

  /** Writes a sprint note's `capacity_days` — the team's person-days, once it is over. */
  async setSprintCapacityDays(path: string, days: number): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`Заметка спринта не найдена: ${path}`);
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm.capacity_days = Math.round(days * 10) / 10;
    });
  }

  /** Leaves a sprint out of the velocity (`velocity_exclude` with a reason), or back in. */
  async setSprintExclusion(path: string, excluded: boolean, reason: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`Заметка спринта не найдена: ${path}`);
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (excluded) fm.velocity_exclude = true;
      else delete fm.velocity_exclude;
      const text = reason.trim();
      if (excluded && text.length > 0) fm.velocity_exclude_reason = text;
      else delete fm.velocity_exclude_reason;
    });
  }

  /**
   * The roster table of the sprint note at `path` (see `sprintRoster.ts`), or `null`
   * when the note has no `## Участники` section.
   */
  async readSprintRoster(path: string): Promise<RosterTable | null> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return null;
    return parseRoster(await this.app.vault.cachedRead(file));
  }

  /**
   * Who takes part in `sprint` of `team`: the roster's rows once the note has one
   * (`explicit`), else the team's members with their `capacity`. `problems` lists the
   * roster's rows that could not be used.
   */
  async sprintParticipants(
    project: Project,
    team: Team,
    sprint: Sprint,
  ): Promise<{ participants: SprintParticipant[]; explicit: boolean; problems: string[] }> {
    const table = await this.readSprintRoster(sprint.path);
    if (!table) {
      return {
        participants: teamParticipants(team, project.persons),
        explicit: false,
        problems: [],
      };
    }
    return {
      ...resolveRoster(table, project.persons, this.linkResolver(sprint.path)),
      explicit: true,
    };
  }

  /** Resolves a linkpath written in the note at `sourcePath` to the vault path it points at. */
  linkResolver(sourcePath: string): (linkpath: string) => string | null {
    return (linkpath) =>
      this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)?.path ?? null;
  }

  /** `[[…]]` to the note at `path`, as written from the note at `sourcePath`. */
  private wikilinkTo(path: string, sourcePath: string): string | null {
    const file = this.app.vault.getAbstractFileByPath(path);
    return file instanceof TFile
      ? `[[${this.app.metadataCache.fileToLinktext(file, sourcePath)}]]`
      : null;
  }

  /**
   * Rewrites the roster of the sprint note at `sprintPath`: `edit` changes the table —
   * the note's own, or, while it has none, one made of `seed` (the team's members, so
   * the first edit fixes the whole roster) — and the table is written back atomically.
   * `edit` gets a link maker for new rows. A table without a person column is refused.
   */
  async updateSprintRoster(
    sprintPath: string,
    seed: readonly SprintParticipant[],
    edit: (table: RosterTable, linkTo: (path: string) => string | null) => void,
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(sprintPath);
    if (!(file instanceof TFile)) throw new Error(`Заметка спринта не найдена: ${sprintPath}`);
    const linkTo = (path: string): string | null => this.wikilinkTo(path, sprintPath);
    await this.app.vault.process(file, (content) => {
      let table = parseRoster(content);
      if (!table) {
        table = emptyTable();
        for (const { person, share, guest } of seed) {
          const link = linkTo(person.path);
          if (link) addRosterRow(table, { link, share, guest });
        }
      }
      if (table.problem) throw new Error(`Таблица «Участники»: ${table.problem}`);
      edit(table, linkTo);
      return writeRoster(content, table);
    });
  }

  /**
   * Sets what `person` takes in the sprint at `sprintPath` — the roster's «SP» cell;
   * `null` blanks it (the person's norm holds). The first edit fixes `seed` (the team's
   * members) into the note; a person not in the roster is left alone.
   */
  async setSprintPersonPoints(
    sprintPath: string,
    seed: readonly SprintParticipant[],
    person: Person,
    points: number | null,
  ): Promise<void> {
    const resolve = this.linkResolver(sprintPath);
    await this.updateSprintRoster(sprintPath, seed, (table) => {
      const row = findRosterRow(table, person, resolve);
      if (row) setRosterPoints(table, row, points);
    });
  }

  /**
   * Writes what each of `lines` closed in the sprint at `sprintPath` and their free days
   * into its roster's «Закрыто» / «Дней» columns: a person not in the roster yet (one who
   * closed points without being in it) gets a row of their own. While the note has no
   * table, `seed` (the team's members) makes it first.
   */
  async setSprintPersonStats(
    sprintPath: string,
    seed: readonly SprintParticipant[],
    lines: readonly { participant: SprintParticipant; closed: number; days: number }[],
  ): Promise<void> {
    const resolve = this.linkResolver(sprintPath);
    await this.updateSprintRoster(sprintPath, seed, (table, linkTo) => {
      for (const { participant, closed, days } of lines) {
        let row = findRosterRow(table, participant.person, resolve);
        if (!row) {
          const link = linkTo(participant.person.path);
          if (!link) continue;
          const { share, guest } = participant;
          addRosterRow(table, { link, share, guest });
          row = table.rows[table.rows.length - 1];
        }
        setRosterStats(table, row, closed, days);
      }
    });
  }

  /** Writes a person's `sprint_points` — their SP norm for a whole sprint; `null` removes it. */
  async setPersonSprintPoints(path: string, points: number | null): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`Заметка сотрудника не найдена: ${path}`);
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (points === null) delete fm.sprint_points;
      else fm.sprint_points = Math.round(points * 10) / 10;
    });
  }

  /**
   * Fixes the roster of every running sprint that has none yet: the team's members
   * with their `capacity` shares, written as the sprint's `## Участники` table. A team
   * without members gets nothing. Returns how many notes were written.
   */
  async ensureSprintRosters(today: number = todayDayIndex()): Promise<number> {
    if (!this.getRootFolder()) return 0;
    let written = 0;
    for (const project of this.buildTree().projects) {
      for (const team of project.teams) {
        const members = teamParticipants(team, project.persons);
        if (members.length === 0) continue;
        for (const sprint of team.sprints) {
          if (!sprintRunning(sprint, today)) continue;
          if (await this.readSprintRoster(sprint.path)) continue;
          await this.updateSprintRoster(sprint.path, members, () => undefined);
          written++;
        }
      }
    }
    return written;
  }

  /** Writes a sprint note's `capacity_days` away, so the next velocity sync takes it anew. */
  async clearSprintCapacityDays(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      delete fm.capacity_days;
    });
  }

  /** Writes a team note's `jira_board`; an empty id removes it. */
  async setTeamJiraBoard(path: string, board: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`Заметка команды не найдена: ${path}`);
    const id = board.trim();
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (id.length === 0) delete fm.jira_board;
      else fm.jira_board = /^\d+$/.test(id) ? Number(id) : id;
    });
  }

  /** Writes an absence note's `start` / `end` (`YYYY-MM-DD`, inclusive). */
  async setAbsenceDates(path: string, start: string, end: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`Заметка отсутствия не найдена: ${path}`);
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm.start = start;
      fm.end = end;
    });
  }

  /** Writes an absence note's `kind` (a key of the project's absence kinds); `null` removes it. */
  async setAbsenceKind(path: string, kind: string | null): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`Заметка отсутствия не найдена: ${path}`);
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (kind === null) delete fm.kind;
      else fm.kind = kind;
    });
  }

  /** Clears the `kind` of every absence under `projectFolder` whose kind is one of `keys`. */
  async clearAbsencesKinds(projectFolder: string, keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const keySet = new Set(keys);
    const project = this.buildTree().projects.find((p) => p.folder === projectFolder);
    if (!project) return;
    for (const absence of project.persons.flatMap((person) => person.absences)) {
      if (!absence.kind || !keySet.has(absence.kind)) continue;
      const file = this.app.vault.getAbstractFileByPath(absence.path);
      if (file instanceof TFile) {
        await this.app.fileManager.processFrontMatter(file, (fm) => {
          delete fm.kind;
        });
      }
    }
  }

  /** `true` when `file` is a valid stream note (right layout and frontmatter). */
  isStreamNote(file: TFile): boolean {
    if (!this.isStreamPath(file)) return false;
    return parseStreamFrontmatter(this.app.metadataCache.getFileCache(file)?.frontmatter) !== null;
  }

  /**
   * Builds the full project → stream tree from the root folder.
   *
   * @throws {RootFolderMissingError} when the root folder does not exist.
   */
  buildTree(): ProjectsTree {
    const root = this.settings.rootFolder.trim();
    if (!this.getRootFolder()) {
      throw new RootFolderMissingError(root);
    }

    const byFolder = new Map<string, Project>();
    const byName = new Map<string, Project>();
    const streams: Stream[] = [];
    // Teams by `<project>/<team>` folder key; sprints join them by the same key.
    const teams = new Map<string, Team>();
    const sprints: { key: string; sprint: Sprint }[] = [];
    // Persons by `<project>/<person>` folder key; absences join them the same way.
    const persons = new Map<string, Person>();
    const absences: { key: string; absence: Absence }[] = [];
    // Period tracks by `<project>/<track>` folder key; periods join them the same way.
    const tracks = new Map<string, PeriodTrack>();
    const periods: { key: string; period: Period }[] = [];

    for (const file of this.app.vault.getMarkdownFiles()) {
      const relative = toRootRelative(root, file.path);
      if (relative === null) continue;

      const layout = classifyEntityPath(relative);
      if (layout.kind === "project") {
        const project = this.readProject(file, layout.projectFolder);
        if (project) {
          byFolder.set(layout.projectFolder, project);
          byName.set(project.name, project);
        }
      } else if (layout.kind === "stream") {
        const stream = this.readStream(file, layout);
        if (stream) streams.push(stream);
      } else if (layout.kind === "team") {
        const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
        const team = parseTeamFrontmatter(fm, file.path, layout.teamFolder);
        if (team) teams.set(`${layout.projectFolder}/${layout.teamFolder}`, team);
      } else if (layout.kind === "sprint") {
        const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
        const sprint = parseSprintFrontmatter(fm, file.path, file.basename);
        if (sprint) sprints.push({ key: `${layout.projectFolder}/${layout.teamFolder}`, sprint });
      } else if (layout.kind === "person") {
        const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
        const person = parsePersonFrontmatter(fm, file.path, layout.personFolder);
        if (person) persons.set(`${layout.projectFolder}/${layout.personFolder}`, person);
      } else if (layout.kind === "absence") {
        const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
        const absence = parseAbsenceFrontmatter(fm, file.path);
        if (absence) {
          absences.push({ key: `${layout.projectFolder}/${layout.personFolder}`, absence });
        }
      } else if (layout.kind === "periodTrack") {
        const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
        const track = parsePeriodTrackFrontmatter(fm, file.path, layout.trackFolder);
        if (track) tracks.set(`${layout.projectFolder}/${layout.trackFolder}`, track);
      } else if (layout.kind === "period") {
        const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
        const period = parsePeriodFrontmatter(fm, file.path, file.basename);
        if (period) periods.push({ key: `${layout.projectFolder}/${layout.trackFolder}`, period });
      }
    }

    for (const { key, sprint } of sprints) teams.get(key)?.sprints.push(sprint);
    for (const [key, team] of teams) {
      team.sprints.sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
      byFolder.get(key.slice(0, key.lastIndexOf("/")))?.teams.push(team);
    }
    for (const { key, absence } of absences) persons.get(key)?.absences.push(absence);
    for (const [key, person] of persons) {
      person.absences.sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
      byFolder.get(key.slice(0, key.lastIndexOf("/")))?.persons.push(person);
    }
    for (const { key, period } of periods) tracks.get(key)?.periods.push(period);
    for (const [key, track] of tracks) {
      track.periods.sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
      byFolder.get(key.slice(0, key.lastIndexOf("/")))?.periodTracks.push(track);
    }

    const orphanStreams: Stream[] = [];
    for (const stream of streams) {
      const parent = byName.get(stream.project) ?? byFolder.get(stream.project);
      if (parent) {
        parent.streams.push(stream);
      } else {
        orphanStreams.push(stream);
      }
    }

    const projects = [...byFolder.values()];
    projects.sort((a, b) => a.name.localeCompare(b.name));
    for (const project of projects) {
      project.streams.sort((a, b) => b.created.localeCompare(a.created));
      project.teams.sort((a, b) => a.title.localeCompare(b.title));
      project.persons.sort((a, b) => a.title.localeCompare(b.title));
      project.periodTracks.sort((a, b) => a.title.localeCompare(b.title));
      this.resolveStreamLinks(project);
      this.resolveTeamMembers(project);
      this.resolvePeriodPersons(project);
      this.resolveStreamOwners(project);
    }

    return { projects, orphanStreams };
  }

  /**
   * Creates a project note at `<root>/<name>/<name>.md`.
   *
   * @throws {EntityCreateError} on an unusable name or a folder collision.
   */
  async createProject(name: string): Promise<TFile> {
    const root = this.requireRoot();
    const folder = this.toFolderName(name);

    const { folder: dir, notePath } = buildProjectPaths(root, folder);
    if (this.app.vault.getAbstractFileByPath(dir)) {
      throw new EntityCreateError(`Проект «${folder}» уже существует.`);
    }

    await this.ensureFolder(dir);
    return this.app.vault.create(notePath, serializeProjectNote(name.trim()));
  }

  /**
   * Creates a team note at `<root>/<project>/Teams/<name>/<name>.md`, its cadence
   * fields present but without a start day (see `serializeTeamNote`).
   *
   * @throws {EntityCreateError} on an unusable name or a folder collision.
   */
  async createTeam(project: Project, name: string): Promise<TFile> {
    const root = this.requireRoot();
    const folder = this.toFolderName(name);
    const { folder: dir, notePath } = buildTeamPaths(root, project.folder, folder);
    if (this.app.vault.getAbstractFileByPath(dir)) {
      throw new EntityCreateError(`Команда «${folder}» в этом проекте уже существует.`);
    }
    await this.ensureFolder(dir);
    return this.app.vault.create(notePath, serializeTeamNote(name.trim()));
  }

  /**
   * Creates a person note at `<root>/<project>/Persons/<Имя Фамилия>/<Имя Фамилия>.md`
   * with `first_name` / `last_name` (and `email`) frontmatter, then appends a link to
   * it to the `members` of each team at `person.teamPaths`. Resolves to the note and
   * the person as the tree will read it, so a caller can go on with them before the
   * metadata cache has caught up.
   *
   * @throws {EntityCreateError} on an unusable name or a folder collision.
   */
  async createPerson(
    project: Project,
    person: NewPerson,
  ): Promise<{ file: TFile; person: Person }> {
    const root = this.requireRoot();
    const folder = this.toFolderName(personFullName(person));
    const { folder: dir, notePath } = buildPersonPaths(root, project.folder, folder);
    if (this.app.vault.getAbstractFileByPath(dir)) {
      throw new EntityCreateError(`Сотрудник «${folder}» в этом проекте уже есть.`);
    }
    await this.ensureFolder(dir);
    const file = await this.app.vault.create(notePath, serializePersonNote(person));
    for (const team of project.teams.filter((t) => person.teamPaths.includes(t.path))) {
      await this.setTeamMember(team.path, file, true);
    }
    return {
      file,
      person: {
        path: file.path,
        folder,
        firstName: person.firstName,
        lastName: person.lastName,
        title: personFullName(person),
        email: person.email?.toLowerCase(),
        capacity: 1,
        jiraAccount: person.jiraAccount,
        absences: [],
      },
    };
  }

  /**
   * Adds the person note `person` (a path or the file) to the `members` of the team note
   * at `teamPath`, or takes it out of them. A link already resolving to the person is
   * not added twice; removing drops every entry resolving to them, whatever its link
   * text. A plain frontmatter write, no log.
   */
  async setTeamMember(teamPath: string, person: string | TFile, member: boolean): Promise<void> {
    const teamFile = this.app.vault.getAbstractFileByPath(teamPath);
    const personFile =
      typeof person === "string" ? this.app.vault.getAbstractFileByPath(person) : person;
    if (!(teamFile instanceof TFile) || !(personFile instanceof TFile)) return;
    const resolvesToPerson = (entry: unknown): boolean => {
      if (typeof entry !== "string") return false;
      const linkpath = linkpathOf(entry);
      if (!linkpath) return false;
      return (
        this.app.metadataCache.getFirstLinkpathDest(linkpath, teamPath)?.path === personFile.path
      );
    };
    await this.app.fileManager.processFrontMatter(teamFile, (fm: Record<string, unknown>) => {
      const current = fm.members;
      const list: unknown[] = Array.isArray(current)
        ? current
        : typeof current === "string" && current.trim().length > 0
          ? [current]
          : [];
      if (member) {
        if (list.some(resolvesToPerson)) return;
        fm.members = [
          ...list,
          `[[${this.app.metadataCache.fileToLinktext(personFile, teamPath)}]]`,
        ];
      } else {
        fm.members = list.filter((entry) => !resolvesToPerson(entry));
      }
    });
  }

  /**
   * Creates an absence note of `person` at
   * `<root>/<project>/Persons/<person>/Absences/<YYYY>/<start> <kind>.md` (the year of
   * its first day), numbering the name when it is taken.
   *
   * @throws {EntityCreateError} on a window that ends before it starts.
   */
  async createAbsence(project: Project, person: Person, absence: NewAbsence): Promise<TFile> {
    const root = this.requireRoot();
    if (absence.end < absence.start) {
      throw new EntityCreateError("Отсутствие не может закончиться раньше, чем началось.");
    }
    const personFile = this.app.vault.getAbstractFileByPath(person.path);
    if (!(personFile instanceof TFile)) {
      throw new EntityCreateError(`Заметка сотрудника «${person.title}» не найдена.`);
    }
    const kind = project.absenceKinds.find((candidate) => candidate.key === absence.kind);
    const base = sanitizePathName(absenceNoteName(absence.start, kind)) || absence.start;
    const year = absence.start.slice(0, 4);
    let paths = buildAbsencePath(root, project.folder, person.folder, year, base);
    for (let n = 2; this.app.vault.getAbstractFileByPath(paths.notePath); n++) {
      paths = buildAbsencePath(root, project.folder, person.folder, year, `${base} ${n}`);
    }
    await this.ensureFolder(paths.folder);
    const link = `[[${this.app.metadataCache.fileToLinktext(personFile, paths.notePath)}]]`;
    return this.app.vault.create(paths.notePath, serializeAbsenceNote(absence, link));
  }

  /**
   * Creates a period note in the project's track titled `trackTitle` at
   * `<root>/<project>/Periods/<track>/<YYYY>/<title>.md` (the year of its first day),
   * numbering the name when it is taken. A track the project does not have yet (matched
   * by title or folder) is created first.
   *
   * @throws {EntityCreateError} on an unusable name or a window that ends before it starts.
   */
  async createPeriod(project: Project, trackTitle: string, period: NewPeriod): Promise<TFile> {
    const root = this.requireRoot();
    if (period.end < period.start) {
      throw new EntityCreateError("Период не может закончиться раньше, чем начался.");
    }
    const base = sanitizePathName(period.title);
    if (base.length === 0) throw new EntityCreateError("Укажите название периода.");
    const title = trackTitle.trim();
    const known = project.periodTracks.find((track) => track.title === title);
    const trackFolder = known?.folder ?? this.toFolderName(title);
    const trackPaths = buildPeriodTrackPaths(root, project.folder, trackFolder);
    const found = this.app.vault.getAbstractFileByPath(trackPaths.notePath);
    let trackFile: TFile;
    if (found instanceof TFile) {
      trackFile = found;
    } else {
      await this.ensureFolder(trackPaths.folder);
      trackFile = await this.app.vault.create(trackPaths.notePath, serializePeriodTrackNote(title));
    }
    const year = period.start.slice(0, 4);
    let paths = buildPeriodPath(root, project.folder, trackFolder, year, base);
    for (let n = 2; this.app.vault.getAbstractFileByPath(paths.notePath); n++) {
      paths = buildPeriodPath(root, project.folder, trackFolder, year, `${base} ${n}`);
    }
    await this.ensureFolder(paths.folder);
    const link = `[[${this.app.metadataCache.fileToLinktext(trackFile, paths.notePath)}]]`;
    const personFile = period.personPath
      ? this.app.vault.getAbstractFileByPath(period.personPath)
      : null;
    const personLink =
      personFile instanceof TFile
        ? `[[${this.app.metadataCache.fileToLinktext(personFile, paths.notePath)}]]`
        : undefined;
    return this.app.vault.create(
      paths.notePath,
      serializePeriodNote({ ...period, title: period.title.trim() }, link, personLink),
    );
  }

  /**
   * Creates a duty track — a period track fed from `schedule` of the integration
   * `source` — at `<root>/<project>/Periods/<title>/<title>.md`.
   *
   * @throws {EntityCreateError} on an unusable name or a track of that name already there.
   */
  async createDutyTrack(
    project: Project,
    title: string,
    source: DutySource,
    schedule: string,
  ): Promise<TFile> {
    const root = this.requireRoot();
    const name = title.trim();
    const folder = this.toFolderName(name);
    const paths = buildPeriodTrackPaths(root, project.folder, folder);
    if (this.app.vault.getAbstractFileByPath(paths.folder)) {
      throw new EntityCreateError(`Шкала «${name}» уже есть в проекте.`);
    }
    await this.ensureFolder(paths.folder);
    return this.app.vault.create(
      paths.notePath,
      serializePeriodTrackNote(name, { source, schedule }),
    );
  }

  /**
   * Creates a period track at `<root>/<project>/Periods/<title>/<title>.md` — kept by
   * hand, or with `board` fed from that Jira board (see `jiraPeriods.ts`), whose sync
   * then makes its periods.
   *
   * @throws {EntityCreateError} on an unusable name or a track of that name already there.
   */
  async createPeriodTrack(project: Project, title: string, board?: string): Promise<TFile> {
    const root = this.requireRoot();
    const name = title.trim();
    const folder = this.toFolderName(name);
    const paths = buildPeriodTrackPaths(root, project.folder, folder);
    if (this.app.vault.getAbstractFileByPath(paths.folder)) {
      throw new EntityCreateError(`Шкала «${name}» уже есть в проекте.`);
    }
    await this.ensureFolder(paths.folder);
    return this.app.vault.create(
      paths.notePath,
      serializePeriodTrackNote(name, board === undefined ? undefined : { board }),
    );
  }

  /**
   * Points a duty track at another schedule — of the same integration or another one:
   * writes its `source` and `schedule`, so its title, place and periods stay. The old
   * schedule goes to `previous_sources` until today (see `DutyEra`), so the days before
   * the switch keep its shifts — the new schedule rarely has the old one's history.
   */
  async setDutySource(path: string, source: DutySource, schedule: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`Заметка шкалы не найдена: ${path}`);
    const today = isoOfDayIndex(todayDayIndex());
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      const oldSource = typeof fm.source === "string" ? fm.source.trim().toLowerCase() : "";
      const oldSchedule =
        typeof fm.schedule === "string" || typeof fm.schedule === "number"
          ? String(fm.schedule).trim()
          : "";
      if (oldSource && oldSchedule && (oldSource !== source || oldSchedule !== schedule)) {
        const eras: unknown[] = Array.isArray(fm.previous_sources) ? fm.previous_sources : [];
        const last = eras[eras.length - 1] as { until?: unknown } | undefined;
        // An era ending the day the previous one did covers no day: a pick fixed the same day.
        if (String(last?.until ?? "") !== today) {
          fm.previous_sources = [
            ...eras,
            { source: oldSource, schedule: oldSchedule, until: today },
          ];
        }
      }
      fm.source = source;
      fm.schedule = schedule;
    });
  }

  /** Writes a period note's `start` / `end` (`YYYY-MM-DD`, inclusive). */
  async setPeriodDates(path: string, start: string, end: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`Заметка периода не найдена: ${path}`);
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm.start = start;
      fm.end = end;
    });
  }

  /**
   * Brings a Jira-fed track's period notes in step with its board (see
   * `planJiraPeriods`): the planned notes are created at
   * `<track>/<YYYY>/<title>.md` — a taken path is skipped, never rewritten, so a run
   * racing the metadata cache makes no duplicates — and the changed ones get their
   * `title`, dates and `jira_sprint`. Returns how many notes were written.
   */
  async applyJiraPeriods(
    project: Project,
    track: PeriodTrack,
    plan: JiraPeriodPlan,
  ): Promise<number> {
    const root = this.settings.rootFolder.trim();
    const trackFile = this.app.vault.getAbstractFileByPath(track.path);
    if (!this.getRootFolder() || !(trackFile instanceof TFile)) return 0;
    let written = 0;
    for (const period of plan.create) {
      const name = sanitizePathName(period.title);
      if (name.length === 0) continue;
      const paths = buildPeriodPath(
        root,
        project.folder,
        track.folder,
        period.start.slice(0, 4),
        name,
      );
      if (this.app.vault.getAbstractFileByPath(paths.notePath)) continue;
      await this.ensureFolder(paths.folder);
      const link = `[[${this.app.metadataCache.fileToLinktext(trackFile, paths.notePath)}]]`;
      await this.app.vault.create(paths.notePath, serializePeriodNote(period, link));
      written++;
    }
    for (const update of plan.update) {
      const file = this.app.vault.getAbstractFileByPath(update.path);
      if (!(file instanceof TFile)) continue;
      const id = update.jiraSprint;
      await this.app.fileManager.processFrontMatter(file, (fm) => {
        fm.title = update.title;
        fm.start = update.start;
        fm.end = update.end;
        fm.jira_sprint = /^\d+$/.test(id) ? Number(id) : id;
        fm.jira = update.jira;
      });
      written++;
    }
    return written;
  }

  /**
   * Creates the sprint notes the teams' cadences call for today (see
   * `cadenceSprintsDue`): a team's sprint is known by its `number`, and a note whose
   * path is taken is left alone — existing notes are never rewritten. Returns how
   * many notes were created. A missing root folder creates nothing.
   */
  async ensureCadenceSprints(today: number = todayDayIndex()): Promise<number> {
    const root = this.settings.rootFolder.trim();
    if (!this.getRootFolder()) return 0;
    let created = 0;
    for (const project of this.buildTree().projects) {
      for (const team of project.teams) {
        if (!team.cadence) continue;
        const teamFile = this.app.vault.getAbstractFileByPath(team.path);
        if (!(teamFile instanceof TFile)) continue;
        const existing = new Set(
          team.sprints.flatMap((s) => (s.number === undefined ? [] : [s.number])),
        );
        for (const sprint of cadenceSprintsDue(team.cadence, today, existing)) {
          const name = sanitizePathName(sprint.title);
          if (name.length === 0) continue;
          const year = sprint.start.slice(0, 4);
          const { folder: dir, notePath } = buildSprintPath(
            root,
            project.folder,
            team.folder,
            year,
            name,
          );
          if (this.app.vault.getAbstractFileByPath(notePath)) continue;
          await this.ensureFolder(dir);
          const link = `[[${this.app.metadataCache.fileToLinktext(teamFile, notePath)}]]`;
          await this.app.vault.create(notePath, serializeSprintNote(sprint, link));
          created++;
        }
      }
    }
    return created;
  }

  /**
   * Creates the notes of a team's past sprints taken from Jira (see `backfillSprints`),
   * carrying `jira_sprint` and the points, and returns them as sprints — the metadata
   * cache has not read the new notes yet. A taken path is skipped, never rewritten.
   */
  async createBackfillSprints(
    project: Project,
    team: Team,
    backfill: readonly BackfillSprint[],
  ): Promise<Sprint[]> {
    const root = this.settings.rootFolder.trim();
    const teamFile = this.app.vault.getAbstractFileByPath(team.path);
    if (!this.getRootFolder() || !(teamFile instanceof TFile)) return [];
    const created: Sprint[] = [];
    for (const item of backfill) {
      const name = sanitizePathName(item.title);
      if (name.length === 0) continue;
      const { folder: dir, notePath } = buildSprintPath(
        root,
        project.folder,
        team.folder,
        item.start.slice(0, 4),
        name,
      );
      if (this.app.vault.getAbstractFileByPath(notePath)) continue;
      await this.ensureFolder(dir);
      const link = `[[${this.app.metadataCache.fileToLinktext(teamFile, notePath)}]]`;
      const seed = {
        number: item.number,
        title: item.title,
        start: item.start,
        end: item.end,
        jiraSprint: item.jira.id,
        plannedPoints: item.jira.planned,
        donePoints: item.jira.done,
      };
      await this.app.vault.create(notePath, serializeSprintNote(seed, link));
      created.push({ ...seed, path: notePath, velocityExclude: false });
    }
    return created;
  }

  /**
   * Where {@link createStream} would put a stream titled `title` under `project` (with
   * `parent`, a substream of it): the note's path and folder. Top-level streams go to
   * `<root>/<project>/Streams/<YYYY>/<MM>/<title>/<title>.md` with today's `<YYYY>/<MM>`;
   * a substream to `<parent folder>/Substreams/<title>.md`.
   *
   * @throws {EntityCreateError} on an unusable title, a taken path, or a parent that is
   * itself a substream.
   */
  newStreamPath(
    project: Project,
    title: string,
    parent?: Stream,
    now: Date = new Date(),
  ): { folder: string; notePath: string } {
    const root = this.requireRoot();
    const folder = this.toFolderName(title);
    if (parent) {
      const relative = toRootRelative(root, parent.path);
      const layout = relative === null ? null : classifyEntityPath(relative);
      if (
        !layout ||
        layout.kind !== "stream" ||
        !(this.app.vault.getAbstractFileByPath(parent.path) instanceof TFile)
      ) {
        throw new EntityCreateError("Родительский стрим не найден.");
      }
      if (layout.parentFolder !== undefined) {
        throw new EntityCreateError("Подстрим нельзя вложить в подстрим.");
      }
      const paths = buildSubstreamPath(
        root,
        project.folder,
        layout.year,
        layout.month,
        layout.streamFolder,
        folder,
      );
      if (this.app.vault.getAbstractFileByPath(paths.notePath)) {
        throw new EntityCreateError(`Подстрим «${folder}» у этого стрима уже существует.`);
      }
      return paths;
    }
    const year = now.getFullYear().toString();
    const month = pad2(now.getMonth() + 1);
    const paths = buildStreamPaths(root, project.folder, year, month, folder);
    if (this.app.vault.getAbstractFileByPath(paths.folder)) {
      throw new EntityCreateError(`Стрим «${folder}» в этом периоде уже существует.`);
    }
    return paths;
  }

  /**
   * Creates a stream note under `project` at its {@link newStreamPath}, where
   * `<YYYY>/<MM>` come from today's date and are fixed thereafter.
   *
   * With `parent`, creates a **substream** instead: a flat note in the parent's
   * `Substreams/`, nested via `parent` frontmatter and inheriting the parent's `kind`,
   * `priority` and `period`. One level only: a parent that is itself a substream is
   * refused.
   *
   * By default no dates, status `backlog`; `fields` sets them and the rest at once, in
   * the one note written — so a stream created `active` logs no status change.
   *
   * @throws {EntityCreateError} on an unusable title, a collision, or a nested parent.
   */
  async createStream(
    project: Project,
    title: string,
    parent?: Stream,
    fields: NewStreamInput = {},
  ): Promise<TFile> {
    const now = new Date();
    const { folder: dir, notePath } = this.newStreamPath(project, title, parent, now);
    // A stream named after one of the project's types («Разработка») is of that type.
    const name = title.trim().toLocaleLowerCase();
    const streamType =
      fields.streamType ??
      project.streamTypes.find((type) => type.label.trim().toLocaleLowerCase() === name)?.key;
    const created = formatDateTime(now);
    const fileAt = (path: string): TFile | null => {
      const file = this.app.vault.getAbstractFileByPath(path);
      return file instanceof TFile ? file : null;
    };
    const parentFile = parent ? fileAt(parent.path) : null;
    const owner = fields.ownerPath ? fileAt(fields.ownerPath) : null;

    await this.ensureFolder(dir);
    const content = serializeStreamNote(
      {
        title: title.trim(),
        project: projectWikilink(project.folder, project.name),
        status: fields.status ?? "backlog",
        priority: fields.priority ?? parent?.priority ?? DEFAULT_STREAM_PRIORITY,
        created,
        updated: created,
        ...(parent ? { period: parent.period, kind: parent.kind } : {}),
        streamType,
        ...(parentFile ? { parent: this.streamLink(parentFile, notePath) } : {}),
        ...(fields.dates ? { start: fields.dates.start, end: fields.dates.end } : {}),
        ...(owner ? { owner: this.plainLink(owner, notePath) } : {}),
        dependsOn: (fields.dependsOnPaths ?? []).flatMap((path) => {
          const target = fileAt(path);
          return target ? [this.streamLink(target, notePath)] : [];
        }),
        performers: (fields.performerPaths ?? []).flatMap((path) => {
          const person = fileAt(path);
          return person ? [this.plainLink(person, notePath)] : [];
        }),
      },
      fields.description,
    );
    const withGoal = writeStreamSection(
      writeStreamSection(content, "Цель", fields.goal ?? null),
      "DoD",
      fields.dod ?? null,
    );
    const withTodo = fields.todo?.length
      ? editTodoTasks(withGoal, { add: fields.todo }, formatDate(new Date()))
      : withGoal;
    const withLinks = fields.links?.length
      ? editStreamLinks(withTodo, { add: fields.links })
      : withTodo;
    return this.app.vault.create(notePath, withLinks);
  }

  /** The `## Цель` and `## DoD` sections of the stream note at `path`. */
  async readStreamGoal(path: string): Promise<StreamGoal> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return { goal: null, dod: null };
    const content = await this.app.vault.cachedRead(file);
    return { goal: readStreamSection(content, "Цель"), dod: readStreamSection(content, "DoD") };
  }

  /**
   * Writes the stream's goal / DoD sections given in `sections` (`undefined` leaves
   * one as it is; empty text or `null` removes the section), in one write. No log
   * entry and no `updated` bump: like the description, it is not progress on the stream.
   */
  async setStreamGoal(path: string, sections: Partial<StreamGoal>): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    await this.app.vault.process(file, (content) => {
      let next = content;
      if (sections.goal !== undefined) next = writeStreamSection(next, "Цель", sections.goal);
      if (sections.dod !== undefined) next = writeStreamSection(next, "DoD", sections.dod);
      return next;
    });
  }

  /**
   * Edits the `## ToDo` list of the stream note at `path` ({@link editTodoTasks}). No log
   * entry here: the status watcher logs the ticks and reopens, as for an edit by hand.
   *
   * @throws {Error} when an item to change is not in the list (nothing is written).
   */
  async updateStreamTodo(path: string, edit: TodoEdit): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    const today = formatDate(new Date());
    await this.app.vault.process(file, (content) => editTodoTasks(content, edit, today));
  }

  /**
   * Edits the `## Ссылки` table of the stream note at `path` ({@link editStreamLinks}).
   * No log entry: links are not progress on the stream.
   *
   * @throws {Error} when a link to remove is not in the table (nothing is written).
   */
  async updateStreamLinks(
    path: string,
    edit: { add?: readonly NewStreamLink[]; remove?: readonly string[] },
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    await this.app.vault.process(file, (content) => editStreamLinks(content, edit));
  }

  /**
   * Replaces the `## Описание` section of the stream note at `path` (made when missing).
   * No log entry: a description is not progress on the stream.
   */
  async setStreamDescription(path: string, description: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    await this.app.vault.process(file, (content) => writeDescription(content, description));
  }

  /**
   * Renames a stream: its note (and, for a top-level stream, its folder — the
   * `Substreams/` inside move with it), then `title` in its frontmatter, then the
   * alias of every `parent` / `depends_on` link pointing at it from the project's other
   * streams. The file moves go through `fileManager.renameFile`, so Obsidian rewrites
   * the links vault-wide as it does for a rename in the file explorer (subject to the
   * user's «Automatically update internal links»); the plugin's own links are rewritten
   * regardless, as their alias — the old title — is not something Obsidian touches.
   * A title whose path-safe form is unchanged moves no file. A stream's `<YYYY>/<MM>`
   * stays where it is. No change-log entry and no `updated` bump: like nesting and
   * dependencies, a name is not progress on the stream.
   *
   * @throws {EntityCreateError} on an unusable title or a collision.
   */
  async renameStream(
    project: Project,
    stream: Stream,
    newTitle: string,
  ): Promise<StreamRenameResult> {
    const root = this.requireRoot();
    const title = newTitle.trim();
    if (title.length === 0) throw new EntityCreateError("Название не может быть пустым.");
    const file = this.app.vault.getAbstractFileByPath(stream.path);
    const relative = toRootRelative(root, stream.path);
    const layout = relative === null ? null : classifyEntityPath(relative);
    if (!(file instanceof TFile) || !layout || layout.kind !== "stream") {
      throw new EntityCreateError("Заметка стрима не найдена.");
    }
    if (title === stream.title) return { path: stream.path, moved: [] };
    const name = this.toFolderName(title);

    const moved: { from: string; to: string }[] = [];
    let notePath = stream.path;
    if (name !== layout.streamFolder) {
      if (layout.parentFolder !== undefined) {
        const { notePath: next } = buildSubstreamPath(
          root,
          layout.projectFolder,
          layout.year,
          layout.month,
          layout.parentFolder,
          name,
        );
        if (this.app.vault.getAbstractFileByPath(next)) {
          throw new EntityCreateError(`Подстрим «${name}» у этого стрима уже существует.`);
        }
        await this.app.fileManager.renameFile(file, next);
        moved.push({ from: stream.path, to: next });
        notePath = next;
      } else {
        const oldDir = buildStreamPaths(
          root,
          layout.projectFolder,
          layout.year,
          layout.month,
          layout.streamFolder,
        ).folder;
        const { folder: newDir, notePath: next } = buildStreamPaths(
          root,
          layout.projectFolder,
          layout.year,
          layout.month,
          name,
        );
        if (this.app.vault.getAbstractFileByPath(newDir)) {
          throw new EntityCreateError(`Стрим «${name}» в этом периоде уже существует.`);
        }
        // The note first, inside its old folder, then the folder: two moves Obsidian
        // follows one at a time, the second carrying the substreams along.
        await this.app.fileManager.renameFile(file, `${oldDir}/${name}.md`);
        const dir = this.app.vault.getAbstractFileByPath(oldDir);
        if (dir instanceof TFolder) await this.app.fileManager.renameFile(dir, newDir);
        const prefix = `${oldDir}/`;
        for (const other of project.streams) {
          if (other.path === stream.path) continue;
          if (other.path.startsWith(prefix)) {
            moved.push({ from: other.path, to: `${newDir}/${other.path.slice(prefix.length)}` });
          }
        }
        moved.push({ from: stream.path, to: next });
        notePath = next;
      }
    }

    const renamed = this.app.vault.getAbstractFileByPath(notePath);
    if (!(renamed instanceof TFile)) throw new EntityCreateError("Заметка стрима не найдена.");
    await this.app.fileManager.processFrontMatter(renamed, (fm) => {
      fm.title = title;
    });

    // Inbound links carry the title as their alias; rewrite them with the new one. The
    // project tree still holds the paths from before the move, hence the rebase.
    const rebase = (path: string): string => moved.find((m) => m.from === path)?.to ?? path;
    const fileAt = (path: string): TFile | null => {
      const f = this.app.vault.getAbstractFileByPath(rebase(path));
      return f instanceof TFile ? f : null;
    };
    for (const other of project.streams) {
      if (other.path === stream.path) continue;
      const source = fileAt(other.path);
      if (!source) continue;
      if (other.parentPath === stream.path) {
        await this.app.fileManager.processFrontMatter(source, (fm) => {
          fm.parent = this.streamLink(renamed, source.path, title);
        });
      }
      if (other.burndownPlanPath === stream.path) {
        await this.app.fileManager.processFrontMatter(source, (fm) => {
          fm.burndown_plan = this.streamLink(renamed, source.path, title);
        });
      }
      if (other.dependsOnPaths.includes(stream.path)) {
        const links = [
          ...other.dependsOnPaths.flatMap((path) => {
            const target = fileAt(path);
            if (!target) return [];
            return [this.streamLink(target, source.path, path === stream.path ? title : undefined)];
          }),
          ...other.danglingDependsOn.map((raw) => `[[${raw}]]`),
        ];
        await this.app.fileManager.processFrontMatter(source, (fm) => {
          fm.depends_on = links;
        });
      }
    }
    return { path: notePath, moved };
  }

  /**
   * Writes a new `status` to a stream note's frontmatter. The `updated` field
   * and the change-log entry are reconciled separately by the status watcher,
   * which reacts to the resulting frontmatter change (see {@link recordStatusChange}).
   */
  async setStreamStatus(file: TFile, status: StreamStatus): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm.status = status;
    });
  }

  /**
   * Writes a new `priority` to a stream note's frontmatter (adding the field when
   * absent). Priority is an axis independent of status — this is a plain
   * frontmatter write with no change-log entry or `updated` bump (the status
   * watcher ignores it, as only `status` and `## Логи` edits are reconciled).
   */
  async setStreamPriority(file: TFile, priority: StreamPriority): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm.priority = priority;
    });
  }

  /**
   * Writes a new `kind` to a stream note's frontmatter, or removes the field when
   * `kind` is `null` (back to "no kind"). Like priority, the kind axis is a plain
   * frontmatter write with no change-log entry or `updated` bump.
   */
  async setStreamKind(file: TFile, kind: string | null): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (kind === null) delete fm.kind;
      else fm.kind = kind;
    });
  }

  /**
   * Writes a stream's `depends_on:` — wikilinks to `targets` (see {@link streamLink})
   * followed by `keepRaw`, the entries that resolved to nothing and are preserved
   * verbatim — replacing whatever was there, or removes the field when both are
   * empty. Like priority and kind, a plain frontmatter write with no change-log entry
   * or `updated` bump: the dependency is a planning relation, not progress on the stream.
   */
  async setStreamDependencies(
    file: TFile,
    targets: readonly TFile[],
    keepRaw: readonly string[] = [],
  ): Promise<void> {
    const links = [
      ...targets.map((target) => this.streamLink(target, file.path)),
      ...keepRaw.map((raw) => `[[${raw}]]`),
    ];
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (links.length === 0) delete fm.depends_on;
      else fm.depends_on = links;
    });
  }

  // --- Tasks of a stream ------------------------------------------------------------

  /**
   * The folder of the top-level stream note at `streamPath` — where its `Tasks/` lives —
   * or `null` for a substream or anything that is not a stream note.
   */
  private topStreamDir(streamPath: string): string | null {
    const relative = toRootRelative(this.settings.rootFolder.trim(), streamPath);
    const layout = relative === null ? null : classifyEntityPath(relative);
    if (!layout || layout.kind !== "stream" || layout.parentFolder !== undefined) return null;
    return streamPath.slice(0, streamPath.lastIndexOf("/"));
  }

  /**
   * `true` when the note at `streamPath` is a top-level stream — one with a `Tasks/` folder
   * of its own, whose tasks the tracker's pull, the sprint plan and the stream's health read.
   */
  canHaveTasks(streamPath: string): boolean {
    return this.topStreamDir(streamPath) !== null;
  }

  /** `true` when the stream has a tasks board: a top-level stream, or a substream of one. */
  hasTaskBoard(streamPath: string): boolean {
    return this.taskHome(streamPath) !== null;
  }

  /**
   * Where the tasks of the stream at `streamPath` live (see {@link TaskHome}): its own
   * `Tasks/`, or — for a substream with no folder of its own — its parent's; `null` when
   * it has none.
   */
  taskHome(streamPath: string): TaskHome | null {
    const dir = this.topStreamDir(streamPath);
    if (dir !== null) return { dir, ownerPath: streamPath, stagePath: null };
    if (!this.isStreamNotePath(streamPath)) return null;
    const parentPath = this.streamParentPath(streamPath);
    const parentDir = parentPath === null ? null : this.topStreamDir(parentPath);
    if (parentPath === null || parentDir === null) return null;
    return { dir: parentDir, ownerPath: parentPath, stagePath: streamPath };
  }

  /** `true` for a stream note under the root folder (by its path). */
  private isStreamNotePath(path: string): boolean {
    const relative = toRootRelative(this.settings.rootFolder.trim(), path);
    return relative !== null && classifyEntityPath(relative)?.kind === "stream";
  }

  /** The vault path the stream note's `parent` resolves to, or `null`. */
  private streamParentPath(streamPath: string): string | null {
    const raw: unknown = this.app.metadataCache.getCache(streamPath)?.frontmatter?.parent;
    const linkpath = typeof raw === "string" ? linkpathOf(raw.trim()) : "";
    if (!linkpath) return null;
    const target = this.app.metadataCache.getFirstLinkpathDest(linkpath, streamPath);
    return target && target.path !== streamPath && this.isStreamNotePath(target.path)
      ? target.path
      : null;
  }

  /**
   * The task notes of the stream at `streamPath` (`type: task` in its {@link taskHome}),
   * with `depends_on` resolved among them, `assignee` among `personPaths` (the persons of
   * the stream's project) and `substream` among the owner's substreams. A substream's are
   * those naming it — unless `whole` — their links to the stream's other tasks kept as
   * dangling, so the board leaves them out and a rewrite keeps them. `[]` for a stream
   * without tasks or a path that is not a stream.
   */
  listStreamTasks(
    streamPath: string,
    personPaths: ReadonlySet<string>,
    whole = false,
  ): StreamTask[] {
    const home = this.taskHome(streamPath);
    if (home === null) return [];
    const folder = this.app.vault.getAbstractFileByPath(buildTaskPath(home.dir, "").folder);
    if (!(folder instanceof TFolder)) return [];
    const tasks: StreamTask[] = [];
    for (const child of folder.children) {
      if (!(child instanceof TFile) || child.extension !== "md") continue;
      const fm = this.app.metadataCache.getFileCache(child)?.frontmatter;
      const task = parseTaskFrontmatter(fm, child.path, child.basename);
      if (task) tasks.push(task);
    }
    const paths = new Set(tasks.map((task) => task.path));
    const stages = new Map<string, boolean>();
    const isStage = (path: string): boolean => {
      let stage = stages.get(path);
      if (stage === undefined) {
        const other = this.taskHome(path);
        stage = other?.stagePath === path && other.ownerPath === home.ownerPath;
        stages.set(path, stage);
      }
      return stage;
    };
    for (const task of tasks) {
      for (const raw of task.dependsOn) {
        const target = this.app.metadataCache.getFirstLinkpathDest(raw, task.path);
        if (target && paths.has(target.path) && target.path !== task.path) {
          if (!task.dependsOnPaths.includes(target.path)) task.dependsOnPaths.push(target.path);
        } else {
          task.danglingDependsOn.push(raw);
        }
      }
      for (const raw of task.localDependsOn) {
        const target = this.app.metadataCache.getFirstLinkpathDest(raw, task.path);
        if (target && task.dependsOnPaths.includes(target.path)) {
          if (!task.localDependsOnPaths.includes(target.path)) {
            task.localDependsOnPaths.push(target.path);
          }
        }
      }
      if (task.assignee) {
        const target = this.app.metadataCache.getFirstLinkpathDest(task.assignee, task.path);
        task.assigneePath = target && personPaths.has(target.path) ? target.path : null;
      }
      if (task.planSprint && task.planSprint !== PLAN_SPRINT_NONE) {
        const target = this.app.metadataCache.getFirstLinkpathDest(task.planSprint, task.path);
        task.planSprintPath = target?.path ?? null;
      }
      if (task.planAssignee && task.planAssignee !== PLAN_SPRINT_NONE) {
        const target = this.app.metadataCache.getFirstLinkpathDest(task.planAssignee, task.path);
        task.planAssigneePath = target && personPaths.has(target.path) ? target.path : null;
      }
      if (task.substream) {
        const target = this.app.metadataCache.getFirstLinkpathDest(task.substream, task.path);
        task.substreamPath = target && isStage(target.path) ? target.path : null;
      }
    }
    this.fillTrackerDiffs(tasks);
    if (home.stagePath === null || whole) return tasks;
    const stage = tasks.filter((task) => task.substreamPath === home.stagePath);
    const kept = new Set(stage.map((task) => task.path));
    for (const task of stage) {
      const outside = new Set(task.dependsOnPaths.filter((path) => !kept.has(path)));
      if (outside.size === 0) continue;
      task.dependsOnPaths = task.dependsOnPaths.filter((path) => kept.has(path));
      for (const raw of task.dependsOn) {
        const target = this.app.metadataCache.getFirstLinkpathDest(raw, task.path);
        if (target && outside.has(target.path)) task.danglingDependsOn.push(raw);
      }
    }
    return stage;
  }

  /**
   * Notes on each tracked task of `tasks` (a whole `Tasks/` folder) where its title, its
   * description and its links to the other tracked ones differ from the tracker's at the last pull. A
   * link to or from a local task is never the tracker's.
   */
  private fillTrackerDiffs(tasks: readonly StreamTask[]): void {
    const byPath = new Map(tasks.map((task) => [task.path, task]));
    const byId = new Map(tasks.flatMap((task) => (task.trackerId ? [[task.trackerId, task]] : [])));
    for (const task of tasks) {
      if (!task.trackerId) continue;
      const base = this.trackerBase(task.tracker ?? TRACKER_JIRA, task.trackerId);
      if (!base) continue;
      task.trackerTitle = base.title;
      const description = this.taskDescription(task.path);
      if (description !== undefined && !sameDescription(description, base.description)) {
        task.trackerDescriptionChange = {
          from: base.description,
          to: description,
          diverged: base.diverged === true,
        };
      }
      const changes: TrackerLinkChange[] = [];
      const note = (other: StreamTask | undefined, added: boolean): void => {
        if (!other?.trackerId) return;
        changes.push({
          path: other.path,
          id: other.trackerId,
          key: other.trackerKey,
          title: other.title,
          added,
        });
      };
      for (const path of task.dependsOnPaths) {
        // A link kept here (`local_depends_on`) is not the tracker's to have.
        if (task.localDependsOnPaths.includes(path)) continue;
        const other = byPath.get(path);
        if (other?.trackerId && !base.dependsOn.includes(other.trackerId)) note(other, true);
      }
      for (const id of base.dependsOn) {
        const other = byId.get(id);
        if (other && !task.dependsOnPaths.includes(other.path)) note(other, false);
      }
      if (changes.length > 0) task.trackerLinkChanges = changes;
    }
  }

  /**
   * Creates a local task note in the `Tasks/` folder of the stream at `streamPath` (a
   * substream's go to its parent's, naming the substream — see {@link taskHome}), named
   * after `title` (a taken name gets « 2», « 3», …), status `todo`, with `flags` (a quick
   * sketch is a `draft`) and, when given, its estimate, assignee (a person note's path),
   * the tasks it waits for (task note paths), substream and description — written at
   * once, in one note.
   *
   * @throws {EntityCreateError} for a stream without tasks or an unusable title.
   */
  async createTask(
    streamPath: string,
    title: string,
    flags: readonly TaskFlag[] = ["draft"],
    fields: NewTaskInput = {},
  ): Promise<TFile> {
    const home = this.taskHome(streamPath);
    const stream = home === null ? null : this.app.vault.getAbstractFileByPath(home.ownerPath);
    if (home === null || !(stream instanceof TFile)) {
      throw new EntityCreateError("Задачи есть только у стримов верхнего уровня и их подстримов.");
    }
    const dir = home.dir;
    const name = this.toFolderName(title);
    const notePath = this.freeTaskPath(dir, name);
    await this.ensureFolder(buildTaskPath(dir, name).folder);
    const link = (path: string): string | null => {
      const target = this.app.vault.getAbstractFileByPath(path);
      return target instanceof TFile ? this.plainLink(target, notePath) : null;
    };
    const assignee = fields.assigneePath ? link(fields.assigneePath) : null;
    const stagePath = home.stagePath ?? fields.substreamPath ?? null;
    const stageFile = stagePath === null ? null : this.app.vault.getAbstractFileByPath(stagePath);
    const substream = stageFile instanceof TFile ? this.streamLink(stageFile, notePath) : null;
    const content = serializeTaskNote(
      title.trim(),
      this.streamLink(stream, notePath),
      formatDateTime(new Date()),
      flags,
      {
        ...(fields.estimate !== undefined ? { estimate: fields.estimate } : {}),
        ...(assignee !== null ? { assignee } : {}),
        dependsOn: (fields.dependsOnPaths ?? [])
          .map(link)
          .filter((value): value is string => value !== null),
        ...(fields.description !== undefined ? { description: fields.description } : {}),
        ...(substream !== null ? { substream } : {}),
      },
    );
    return this.app.vault.create(notePath, content);
  }

  /** The first free `<name>.md`, `<name> 2.md`, … in the stream's `Tasks/`. */
  private freeTaskPath(streamDir: string, name: string): string {
    for (let n = 1; ; n++) {
      const { notePath } = buildTaskPath(streamDir, n === 1 ? name : `${name} ${n}`);
      if (!this.app.vault.getAbstractFileByPath(notePath)) return notePath;
    }
  }

  /** Runs `mutate` over the frontmatter of the task note at `path` (a no-op when it is gone). */
  private async updateTask(
    path: string,
    mutate: (fm: Record<string, unknown>) => void,
  ): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    await this.app.fileManager.processFrontMatter(file, mutate);
  }

  /** The `[[…]]` link a note at `sourcePath` stores to point at `target`. */
  private plainLink(target: TFile, sourcePath: string): string {
    return `[[${this.app.metadataCache.fileToLinktext(target, sourcePath)}]]`;
  }

  /**
   * Renames a task: writes `title` and moves the note to the matching name when that
   * name is free (else the file keeps its name), then re-points the `depends_on` of the
   * stream's other tasks at the moved note. Returns the task's path afterwards.
   *
   * @throws {EntityCreateError} on an unusable title.
   */
  async renameTask(
    task: StreamTask,
    title: string,
    siblings: readonly StreamTask[],
  ): Promise<string> {
    const file = this.app.vault.getAbstractFileByPath(task.path);
    if (!(file instanceof TFile)) return task.path;
    const name = this.toFolderName(title);
    await this.updateTask(task.path, (fm) => {
      fm.title = title.trim();
    });
    if (name === file.basename) return task.path;
    const dir = task.path.slice(0, task.path.lastIndexOf("/"));
    const target = `${dir}/${name}.md`;
    if (this.app.vault.getAbstractFileByPath(target)) return task.path;
    await this.app.fileManager.renameFile(file, target);
    const moved = (path: string): string => (path === task.path ? target : path);
    for (const sibling of siblings) {
      if (sibling.path === task.path || !sibling.dependsOnPaths.includes(task.path)) continue;
      await this.setTaskDependencies(
        sibling,
        sibling.dependsOnPaths.map(moved),
        sibling.localDependsOnPaths.map(moved),
      );
    }
    return target;
  }

  /** Writes a task's `status`. */
  async setTaskStatus(path: string, status: string): Promise<void> {
    const now = formatDateTime(new Date());
    await this.updateTask(path, (fm) => {
      fm.status = status;
      // A tracked task's work window is the tracker's (the pull writes it).
      if (fm.tracker_id !== undefined && fm.tracker_id !== null) return;
      const window = localWorkWindow(status, fm.started, fm.finished, now);
      for (const field of ["started", "finished"] as const) {
        if (window[field] === undefined) delete fm[field];
        else fm[field] = window[field];
      }
    });
  }

  /** Writes a task's `estimate` (story points), or removes it for `null`. */
  async setTaskEstimate(path: string, estimate: number | null): Promise<void> {
    await this.updateTask(path, (fm) => {
      if (estimate === null) delete fm.estimate;
      else fm.estimate = estimate;
    });
  }

  /** Writes a task's `assignee` — a link to the person note at `personPath` — or removes it for `null`. */
  async setTaskAssignee(path: string, personPath: string | null): Promise<void> {
    const person = personPath === null ? null : this.app.vault.getAbstractFileByPath(personPath);
    const link = person instanceof TFile ? this.plainLink(person, path) : null;
    await this.updateTask(path, (fm) => {
      if (link === null) delete fm.assignee;
      else fm.assignee = link;
    });
  }

  /**
   * Writes a task's `plan_sprint` — the sprint it is planned into locally, never sent to
   * the tracker: a link to the sprint note at `sprintPath`, {@link PLAN_SPRINT_NONE}
   * (planned into no sprint, whatever the tracker says), or `null` to remove the field
   * (the tracker's sprint holds again). See `sprintPlan.ts`.
   */
  async setTaskPlanSprint(
    path: string,
    sprintPath: string | typeof PLAN_SPRINT_NONE | null,
  ): Promise<void> {
    let value: string | null = null;
    if (sprintPath === PLAN_SPRINT_NONE) value = PLAN_SPRINT_NONE;
    else if (sprintPath !== null) {
      const sprint = this.app.vault.getAbstractFileByPath(sprintPath);
      if (!(sprint instanceof TFile)) return;
      value = this.plainLink(sprint, path);
    }
    await this.updateTask(path, (fm) => {
      if (value === null) delete fm.plan_sprint;
      else fm.plan_sprint = value;
    });
  }

  /**
   * Writes a task's `plan_estimate` — the estimate the sprint plan sets for the tracker
   * (a draft until sent): a number, {@link PLAN_SPRINT_NONE} (no estimate), or `null`
   * to remove the field (the tracker's estimate holds again).
   */
  async setTaskPlanEstimate(
    path: string,
    value: number | typeof PLAN_SPRINT_NONE | null,
  ): Promise<void> {
    await this.updateTask(path, (fm) => {
      if (value === null) delete fm.plan_estimate;
      else fm.plan_estimate = value;
    });
  }

  /**
   * Writes a task's `plan_assignee` — a link to the person note at `personPath`,
   * {@link PLAN_SPRINT_NONE} (nobody), or `null` to remove the field.
   */
  async setTaskPlanAssignee(
    path: string,
    personPath: string | typeof PLAN_SPRINT_NONE | null,
  ): Promise<void> {
    let value: string | null = null;
    if (personPath === PLAN_SPRINT_NONE) value = PLAN_SPRINT_NONE;
    else if (personPath !== null) {
      const person = this.app.vault.getAbstractFileByPath(personPath);
      if (!(person instanceof TFile)) return;
      value = this.plainLink(person, path);
    }
    await this.updateTask(path, (fm) => {
      if (value === null) delete fm.plan_assignee;
      else fm.plan_assignee = value;
    });
  }

  /** Writes a task's `plan_status`, or removes it for `null` (the tracker's status holds again). */
  async setTaskPlanStatus(path: string, status: string | null): Promise<void> {
    await this.updateTask(path, (fm) => {
      if (status === null) delete fm.plan_status;
      else fm.plan_status = status;
    });
  }

  /**
   * Takes back `changes` (`null` — every one) of a tracked task, so its note says what
   * the tracker does: the `plan_*` drafts are removed, the links and the
   * description put back, the title restored (moving the note, see {@link renameTask}). `task` is read with its whole
   * folder, `siblings`. Returns the task's path afterwards.
   */
  async discardTrackerChanges(
    task: StreamTask,
    siblings: readonly StreamTask[],
    changes: readonly TrackerChange[] | null,
  ): Promise<string> {
    const drafts =
      changes === null
        ? PLAN_FIELDS
        : PLAN_FIELDS.filter((field) => changes.some((change) => field === `plan_${change.field}`));
    if (drafts.length > 0) {
      await this.updateTask(task.path, (fm) => {
        for (const field of drafts) delete fm[field];
      });
    }
    const links =
      changes === null
        ? (task.trackerLinkChanges ?? [])
        : changes.flatMap((change) => change.link ?? []);
    if (links.length > 0) {
      await this.setTaskDependencies(task, withoutLinkChanges(task.dependsOnPaths, links));
    }
    const description = task.trackerDescriptionChange;
    if (
      description &&
      (changes === null || changes.some((change) => change.field === "description"))
    ) {
      await this.setTaskDescription(task.path, description.from);
    }
    const title = task.trackerTitle;
    const renamed = changes === null || changes.some((change) => change.field === "title");
    if (!renamed || title === undefined || title === task.title) return task.path;
    return this.renameTask(task, title, siblings);
  }

  /** Writes a task's `substream` — a link to the substream at `substreamPath` — or removes it for `null`. */
  async setTaskSubstream(path: string, substreamPath: string | null): Promise<void> {
    const target =
      substreamPath === null ? null : this.app.vault.getAbstractFileByPath(substreamPath);
    const link = target instanceof TFile ? this.streamLink(target, path) : null;
    await this.updateTask(path, (fm) => {
      if (link === null) delete fm.substream;
      else fm.substream = link;
    });
  }

  /** Writes a task's `group` (the name of its visual group); `null` removes the field. */
  async setTaskGroup(path: string, group: string | null): Promise<void> {
    await this.updateTask(path, (fm) => {
      if (group === null) delete fm.group;
      else fm.group = group;
    });
  }

  /** Writes a task's `flags`; an empty list removes the field. */
  async setTaskFlags(path: string, flags: readonly TaskFlag[]): Promise<void> {
    await this.updateTask(path, (fm) => {
      if (flags.length === 0) delete fm.flags;
      else fm.flags = [...flags];
    });
  }

  /** Writes a task's `local_only` (removed when off). */
  async setTaskLocalOnly(path: string, localOnly: boolean): Promise<void> {
    await this.updateTask(path, (fm) => {
      if (localOnly) fm.local_only = true;
      else delete fm.local_only;
    });
  }

  /**
   * Writes a task's `depends_on`: links to the task notes at `paths`, followed by its
   * entries that resolve to no task (kept as they were); an empty list removes the field.
   * `local_depends_on` follows: the links of `local` (by default the task's own) still
   * among `paths` — the ones never sent to the tracker.
   */
  async setTaskDependencies(
    task: Pick<StreamTask, "path" | "danglingDependsOn" | "localDependsOnPaths">,
    paths: readonly string[],
    local: readonly string[] = task.localDependsOnPaths,
  ): Promise<void> {
    const linksOf = (list: readonly string[]): string[] =>
      list
        .map((path) => this.app.vault.getAbstractFileByPath(path))
        .filter((file): file is TFile => file instanceof TFile)
        .map((file) => this.plainLink(file, task.path));
    const links = [...linksOf(paths), ...task.danglingDependsOn.map((raw) => `[[${raw}]]`)];
    const localLinks = linksOf([...new Set(local)].filter((path) => paths.includes(path)));
    await this.updateTask(task.path, (fm) => {
      if (links.length === 0) delete fm.depends_on;
      else fm.depends_on = links;
      if (localLinks.length === 0) delete fm.local_depends_on;
      else fm.local_depends_on = localLinks;
    });
  }

  /**
   * Keeps the link of `task` to its predecessor `from` here only (`local`: added to
   * `local_depends_on`, never sent to the tracker) or lets the tracker have it again.
   */
  async setTaskLinkLocal(task: StreamTask, from: string, local: boolean): Promise<void> {
    const rest = task.localDependsOnPaths.filter((path) => path !== from);
    await this.setTaskDependencies(task, task.dependsOnPaths, local ? [...rest, from] : rest);
  }

  /**
   * Creates the note of a tracker's task in the `Tasks/` folder of the top-level stream
   * at `streamPath`, named after `title` (`fallback` — the issue's key — when the title
   * makes no file name; a taken name gets « 2», …), without flags. The pull fills its
   * fields next ({@link patchTask}).
   */
  async createTrackerTask(streamPath: string, title: string, fallback: string): Promise<TFile> {
    try {
      return await this.createTask(streamPath, title, []);
    } catch (error) {
      if (!(error instanceof EntityCreateError) || this.topStreamDir(streamPath) === null) {
        throw error;
      }
      return this.createTask(streamPath, fallback, []);
    }
  }

  /**
   * Makes the local task at `path` the tracker's `issue`, just created from it with the
   * title and the description alone: the `tracker_*` fields are written, and its
   * estimate, assignee and status move to the drafts (`plan_*`) still to be sent — see
   * `createdTask` in `sprintPlan.ts`.
   *
   * @throws {EntityCreateError} when the note is gone.
   */
  async linkTaskToTracker(
    path: string,
    tracker: string,
    issue: { id: string; key: string; url: string },
  ): Promise<void> {
    if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFile)) {
      throw new EntityCreateError(`Заметка задачи ${path} не найдена.`);
    }
    await this.updateTask(path, (fm) => {
      const task = parseTaskFrontmatter(fm, path, "");
      fm.tracker = tracker;
      fm.tracker_id = issue.id;
      fm.tracker_key = issue.key;
      fm.tracker_url = issue.url;
      if (task?.estimate !== undefined) fm.plan_estimate = task.estimate;
      if (task?.assignee !== undefined) fm.plan_assignee = fm.assignee;
      if (task && task.status !== "todo") fm.plan_status = task.status;
      delete fm.estimate;
      delete fm.assignee;
      fm.status = "todo";
    });
  }

  /** Writes the frontmatter fields of `set` into the task note at `path` and removes those of `remove`. */
  async patchTask(
    path: string,
    set: Record<string, unknown>,
    remove: readonly string[] = [],
  ): Promise<void> {
    await this.updateTask(path, (fm) => {
      for (const [key, value] of Object.entries(set)) fm[key] = value;
      for (const key of remove) delete fm[key];
    });
  }

  /**
   * Writes the reviews of the task's pull requests: each of `reviews` (link → review,
   * `null` to drop it) into the `pull_requests` entry of that link, merged into the
   * note's current list — the rest of each entry, and the entries not named, untouched.
   * Nothing is written when nothing changes.
   */
  async setPullRequestReviews(
    path: string,
    reviews: ReadonlyMap<string, PullRequestReview | null>,
  ): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return false;
    const current = parsePullRequests(
      this.app.metadataCache.getFileCache(file)?.frontmatter?.pull_requests,
    );
    const differs = current.some(
      (pr) =>
        reviews.has(pr.url) &&
        JSON.stringify(pr.review ?? null) !== JSON.stringify(reviews.get(pr.url) ?? null),
    );
    if (!differs) return false;
    await this.updateTask(path, (fm) => {
      const prs = parsePullRequests(fm.pull_requests).map((pr) => {
        if (!reviews.has(pr.url)) return pr;
        const review = reviews.get(pr.url);
        const next = { ...pr };
        if (review) next.review = review;
        else delete next.review;
        return next;
      });
      if (prs.length > 0) fm.pull_requests = serializePullRequests(prs);
    });
    return true;
  }

  /** Replaces the `## Описание` section of the task note at `path` (made when missing). */
  async setTaskDescription(path: string, description: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    await this.app.vault.process(file, (content) => writeDescription(content, description));
  }

  /** The text of the `## Описание` section of the task note at `path`. */
  async readTaskDescription(path: string): Promise<string> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return "";
    return readDescription(await this.app.vault.cachedRead(file));
  }

  /**
   * Links the stream note at `path` to the tracker's container `key` (`tracker` +
   * `tracker_parent`), or unlinks it for `null`. A plain frontmatter write, no log.
   */
  async setStreamTrackerParent(path: string, tracker: string, key: string | null): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      if (key === null) {
        delete fm.tracker;
        delete fm.tracker_parent;
      } else {
        fm.tracker = tracker;
        fm.tracker_parent = key;
      }
    });
  }

  /** Writes a person's `jira_account`. */
  async setPersonJiraAccount(path: string, account: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      fm.jira_account = account;
    });
  }

  /** Writes a person's `hibob_id` (their HiBob employee id). */
  async setPersonHibobId(path: string, id: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      fm.hibob_id = /^\d{1,15}$/.test(id) ? Number(id) : id;
    });
  }

  /**
   * Applies the HiBob sync's plan to a person's absences (see `hibobAbsences.ts`):
   * creates the new notes, rewrites the dates and kind of the changed ones, trashes the
   * removed ones. Returns how many notes it wrote or trashed.
   */
  async applyPersonAbsences(
    project: Project,
    person: Person,
    plan: PersonAbsencePlan,
  ): Promise<number> {
    let written = 0;
    for (const absence of plan.create) {
      await this.createAbsence(project, person, absence);
      written++;
    }
    for (const update of plan.update) {
      const file = this.app.vault.getAbstractFileByPath(update.path);
      if (!(file instanceof TFile)) continue;
      await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
        fm.start = update.start;
        fm.end = update.end;
        if (update.kind) fm.kind = update.kind;
      });
      written++;
    }
    for (const path of plan.remove) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) continue;
      await this.app.fileManager.trashFile(file);
      written++;
    }
    return written;
  }

  /** Moves a task note to the trash and drops the links of the stream's other tasks to it. */
  async deleteTask(task: StreamTask, siblings: readonly StreamTask[]): Promise<void> {
    await this.deleteTasks([task], siblings);
  }

  /**
   * Moves the notes of `tasks` to the trash and drops the links of the stream's other
   * tasks to them, each note written once. Returns how many `depends_on` entries each
   * rewritten note is left with, by its path.
   */
  async deleteTasks(
    tasks: readonly StreamTask[],
    siblings: readonly StreamTask[],
  ): Promise<Map<string, number>> {
    const gone = new Set(tasks.map((task) => task.path));
    const rewritten = new Map<string, number>();
    for (const sibling of siblings) {
      if (gone.has(sibling.path)) continue;
      const kept = sibling.dependsOnPaths.filter((path) => !gone.has(path));
      if (kept.length === sibling.dependsOnPaths.length) continue;
      await this.setTaskDependencies(sibling, kept);
      rewritten.set(sibling.path, kept.length + sibling.danglingDependsOn.length);
    }
    for (const path of gone) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile) await this.app.fileManager.trashFile(file);
    }
    return rewritten;
  }

  /**
   * Moves a task note into the `Tasks/` of another top-level stream (a taken name gets
   * « 2», …): its `stream` is re-pointed and its `substream`, a stage of the old stream,
   * dropped; everything else stays. Returns the note's path afterwards.
   *
   * @throws {EntityCreateError} for a stream without tasks of its own or a missing note.
   */
  async moveTaskToStream(path: string, streamPath: string): Promise<string> {
    const file = this.app.vault.getAbstractFileByPath(path);
    const stream = this.app.vault.getAbstractFileByPath(streamPath);
    const dir = this.topStreamDir(streamPath);
    if (!(file instanceof TFile) || !(stream instanceof TFile) || dir === null) {
      throw new EntityCreateError(`Не удалось перенести задачу ${path} в ${streamPath}.`);
    }
    const target = this.freeTaskPath(dir, file.basename);
    await this.ensureFolder(buildTaskPath(dir, file.basename).folder);
    await this.app.fileManager.renameFile(file, target);
    await this.updateTask(target, (fm) => {
      fm.stream = this.streamLink(stream, target);
      delete fm.substream;
    });
    return target;
  }

  /**
   * Moves a stream to the trash — a top-level stream's whole folder (its `Tasks/` and
   * `Substreams/` with it), a substream's note — after dropping the `depends_on` links
   * of the project's other streams to it. The caller decides what may be deleted.
   */
  async deleteStream(project: Project, stream: Stream): Promise<void> {
    for (const other of project.streams) {
      if (other.path === stream.path || !other.dependsOnPaths.includes(stream.path)) continue;
      const file = this.app.vault.getAbstractFileByPath(other.path);
      if (!(file instanceof TFile)) continue;
      const targets = other.dependsOnPaths
        .filter((path) => path !== stream.path)
        .map((path) => this.app.vault.getAbstractFileByPath(path))
        .filter((target): target is TFile => target instanceof TFile);
      await this.setStreamDependencies(file, targets, other.danglingDependsOn);
    }
    const dir = this.topStreamDir(stream.path);
    const target = this.app.vault.getAbstractFileByPath(dir ?? stream.path);
    if (target) await this.app.fileManager.trashFile(target);
  }

  /**
   * Writes a stream's `parent:` — a wikilink to `target`, the stream it is nested
   * under (see {@link streamLink}) — or removes the field when `target` is `null`
   * (back to top-level). Like dependencies, a plain frontmatter write with no
   * change-log entry or `updated` bump: nesting is a planning relation, not progress
   * on the stream.
   */
  async setStreamParent(file: TFile, target: TFile | null): Promise<void> {
    const link = target === null ? null : this.streamLink(target, file.path);
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (link === null) delete fm.parent;
      else fm.parent = link;
    });
  }

  /**
   * Writes a stream's `owner:` — a wikilink to the person note at `personPath` — or
   * removes the field when `personPath` is `null`. Like the parent, a plain
   * frontmatter write with no change-log entry or `updated` bump.
   */
  async setStreamOwner(path: string, personPath: string | null): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    const person = personPath === null ? null : this.app.vault.getAbstractFileByPath(personPath);
    const link =
      person instanceof TFile ? `[[${this.app.metadataCache.fileToLinktext(person, path)}]]` : null;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (link === null) delete fm.owner;
      else fm.owner = link;
    });
  }

  /**
   * Writes a stream's `burndown_plan:` — a link to the substream at `planPath` whose
   * dates the burndown's plan follows — or removes the field when `planPath` is `null`
   * (the stream's own dates). A plain frontmatter write, no log entry.
   */
  async setStreamBurndownPlan(path: string, planPath: string | null): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    const plan = planPath === null ? null : this.app.vault.getAbstractFileByPath(planPath);
    const link = plan instanceof TFile ? this.streamLink(plan, path) : null;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (link === null) delete fm.burndown_plan;
      else fm.burndown_plan = link;
    });
  }

  /**
   * Writes a stream's `performers:` — wikilinks to the person notes at `personPaths` —
   * or removes the field for an empty list (anybody may do the work). No log entry.
   */
  async setStreamPerformers(path: string, personPaths: readonly string[]): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    const links = personPaths.flatMap((personPath) => {
      const person = this.app.vault.getAbstractFileByPath(personPath);
      return person instanceof TFile ? [this.plainLink(person, path)] : [];
    });
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (links.length === 0) delete fm.performers;
      else fm.performers = links;
    });
  }

  /**
   * The wikilink a note at `sourcePath` stores to point at the stream note `target`:
   * the shortest link text Obsidian resolves to it unambiguously from there (so two
   * streams sharing a basename get path-qualified links), aliased with the stream's
   * title when that differs — `knownTitle` when the cache may still hold an old one.
   */
  private streamLink(target: TFile, sourcePath: string, knownTitle?: string): string {
    const title =
      knownTitle ??
      parseStreamFrontmatter(this.app.metadataCache.getFileCache(target)?.frontmatter)?.title ??
      target.basename;
    return streamWikilink(this.app.metadataCache.fileToLinktext(target, sourcePath), title);
  }

  /**
   * Writes a stream's planned `start`/`end` (`YYYY-MM-DD`) to its frontmatter, or
   * removes both fields when `dates` is `null` (back to "not scheduled"). Unlike
   * priority and kind, a real change is recorded in the change log and `updated`
   * is bumped. Normally a dated entry opening with `SCHEDULE_LOG_MARKER` (dates
   * set / moved / cleared) is appended (`add`). But when the log already ends with
   * such an entry younger than {@link SCHEDULE_LOG_MERGE_WINDOW_MS} — the bar is
   * being nudged repeatedly — the change is folded into it instead: the entry is
   * rewritten to describe the move from the dates it originally started from to
   * the new ones (`update`, its timestamp kept), or removed altogether when the
   * dates are back where they were (`delete`). So a burst of edits within an hour
   * leaves one entry. A `reason` is appended to the entry (see `scheduleChangeMessage`);
   * an entry that already carries one is never folded into. Returns the resulting change and note content, or `null`
   * when the dates did not change (then only the frontmatter is rewritten).
   */
  async setStreamDates(
    file: TFile,
    dates: StreamDates | null,
    reason?: string | null,
  ): Promise<{ change: LogEntryChange; content: string } | null> {
    let previous: StreamDates | null = null;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      const start = asIsoDate(fm.start);
      const end = asIsoDate(fm.end);
      previous = start && end ? { start, end } : null;
      if (dates === null) {
        delete fm.start;
        delete fm.end;
        return;
      }
      fm.start = dates.start;
      fm.end = dates.end;
    });
    if (scheduleChangeMessage(previous, dates) === null) return null;
    const now = new Date();
    await this.bumpUpdated(file, now);

    const entries = await this.readLogEntries(file);
    const last = entries[entries.length - 1];
    const recent = last ? this.recentScheduleEntry(last, now) : null;
    if (recent) {
      const index = entries.length - 1;
      const merged = scheduleChangeMessage(recent.previous, dates, reason);
      if (merged === null) {
        const content = await this.app.vault.process(file, (c) => removeLogEntryAt(c, index));
        return { change: { op: "delete", entry: last }, content };
      }
      const content = await this.app.vault.process(file, (c) =>
        replaceLogEntryAt(c, index, merged),
      );
      const entry = { timestamp: last.timestamp, text: merged };
      return { change: { op: "update", entry, previous: last }, content };
    }

    const text = scheduleChangeMessage(previous, dates, reason) as string;
    const timestamp = formatLogTimestamp(now);
    const content = await this.app.vault.process(file, (c) => appendLogEntry(c, timestamp, text));
    return { change: { op: "add", entry: { timestamp, text } }, content };
  }

  /**
   * The dates a schedule entry recorded, when `entry` is a `SCHEDULE_LOG_MARKER`
   * line written less than {@link SCHEDULE_LOG_MERGE_WINDOW_MS} before `now`;
   * `null` for any other entry (older, manually edited, or about something else).
   */
  private recentScheduleEntry(
    entry: LogEntry,
    now: Date,
  ): { previous: StreamDates | null; next: StreamDates | null } | null {
    const written = parseLogTimestamp(entry.timestamp);
    if (!written) return null;
    const age = now.getTime() - written.getTime();
    if (age < 0 || age >= SCHEDULE_LOG_MERGE_WINDOW_MS) return null;
    return parseScheduleChangeMessage(entry.text);
  }

  /** The kinds declared by the parent project of a stream `file`, or `[]` if none. */
  projectKindsForStream(file: TFile): KindDef[] {
    const note = this.projectNoteForStream(file);
    if (!note) return [];
    const projectFile = this.app.vault.getAbstractFileByPath(note.path);
    return projectFile instanceof TFile ? this.readProjectKinds(projectFile) : [];
  }

  /**
   * Reconciles the side effects of a status change on a stream note: bumps
   * `updated` to today and appends a dated change-log entry recording the
   * transition, opening with the emoji of the target status. Called by the
   * watcher for both command-driven and manual edits.
   * Returns the appended entry and the resulting note content.
   */
  async recordStatusChange(
    file: TFile,
    from: StreamStatus,
    to: StreamStatus,
  ): Promise<{ entry: LogEntry; content: string }> {
    const now = new Date();
    await this.bumpUpdated(file, now);
    const timestamp = formatLogTimestamp(now);
    // Prefixed with the target status' emoji, the way a ToDo completion carries
    // its checkbox — the new state is readable at a glance in the log.
    const text = `${STREAM_STATUS_EMOJI[to]} Статус изменён: ${STREAM_STATUS_LABELS[from]} → ${STREAM_STATUS_LABELS[to]}.`;
    const content = await this.app.vault.process(file, (c) => appendLogEntry(c, timestamp, text));
    return { entry: { timestamp, text }, content };
  }

  /**
   * Appends one dated change-log entry per `messages` item to a stream note's
   * `## Логи` section (all sharing one timestamp, each opening with its event
   * emoji) and bumps `updated` once. Used
   * by the watcher to record `## ToDo` task events. Returns the appended entries
   * and the resulting note content. A no-op (no write) for an empty `messages`.
   */
  async recordTodoEvents(
    file: TFile,
    messages: string[],
  ): Promise<{ entries: LogEntry[]; content: string }> {
    if (messages.length === 0) {
      return { entries: [], content: await this.app.vault.read(file) };
    }
    const now = new Date();
    await this.bumpUpdated(file, now);
    const timestamp = formatLogTimestamp(now);
    const content = await this.app.vault.process(file, (c) =>
      messages.reduce((acc, text) => appendLogEntry(acc, timestamp, text), c),
    );
    const entries = messages.map((text) => ({ timestamp, text: text.trim() }));
    return { entries, content };
  }

  /**
   * Repeats a change of a substream's log in its parent's log (see `substreamLog.ts`
   * for the copy's form): an `add` appends a copy under the same timestamp, an
   * `update` / `delete` rewrites / removes the copy of the previous text — found by
   * timestamp, text and the link resolving to `child` — and does nothing when there is
   * none (an entry from before copying existed). Bumps the parent's `updated`, as the
   * child's activity is the parent's. Returns the change made to the parent's log and
   * its content, or `null` when nothing was written.
   */
  async mirrorSubstreamLog(
    parent: TFile,
    child: TFile,
    change: LogEntryChange,
  ): Promise<{ change: LogEntryChange; content: string } | null> {
    const link = this.streamLink(child, parent.path);
    const target = change.op === "update" ? change.previous : change.entry;
    if (!target) return null;
    const key = substreamEntryKey(target.text);
    const findCopy = (entries: LogEntry[]): number =>
      entries.findIndex((entry) => {
        if (entry.timestamp !== target.timestamp) return false;
        const copy = parseSubstreamMirror(entry.text);
        if (!copy || copy.key !== key) return false;
        const dest = this.app.metadataCache.getFirstLinkpathDest(copy.linkpath, parent.path);
        return dest?.path === child.path;
      });

    const text = substreamMirrorText(link, change.entry.text);
    if (change.op === "add") {
      await this.bumpUpdated(parent);
      const content = await this.app.vault.process(parent, (c) =>
        appendLogEntry(c, change.entry.timestamp, text),
      );
      return { change: { op: "add", entry: { timestamp: change.entry.timestamp, text } }, content };
    }

    const entries = await this.readLogEntries(parent);
    const existing = entries[findCopy(entries)];
    if (!existing) return null;
    await this.bumpUpdated(parent);
    // Located again inside `process`: other copies may have landed since the read.
    const content = await this.app.vault.process(parent, (c) => {
      const index = findCopy(parseLogEntries(c));
      if (index < 0) return c;
      return change.op === "delete"
        ? removeLogEntryAt(c, index)
        : replaceLogEntryAt(c, index, text);
    });
    if (change.op === "delete") return { change: { op: "delete", entry: existing }, content };
    const entry = { timestamp: existing.timestamp, text };
    return { change: { op: "update", entry, previous: existing }, content };
  }

  /** Reads the change-log entries of a stream note from disk, in file order. */
  async readLogEntries(file: TFile): Promise<LogEntry[]> {
    return parseLogEntries(await this.app.vault.read(file));
  }

  /**
   * Appends a dated entry to a stream note's `## Логи` section and bumps
   * `updated`. Returns the appended entry and the resulting note content.
   */
  async appendLog(file: TFile, text: string): Promise<{ entry: LogEntry; content: string }> {
    const now = new Date();
    const timestamp = formatLogTimestamp(now);
    // Bump `updated` first, then write the body last, so the caller can refresh
    // the watcher snapshot with no `await` in between — closing the window where
    // the body change could be observed and re-emitted before the snapshot updates.
    await this.bumpUpdated(file, now);
    const content = await this.app.vault.process(file, (c) => appendLogEntry(c, timestamp, text));
    return { entry: { timestamp, text: text.trim() }, content };
  }

  /**
   * Replaces the text of the entry at `index` (its timestamp is kept) and bumps
   * `updated`. Returns the new entry, its previous value, and the note content.
   *
   * @throws {LogEntryError} when `index` is out of range.
   */
  async replaceLog(
    file: TFile,
    index: number,
    text: string,
  ): Promise<{ entry: LogEntry; previous: LogEntry; content: string }> {
    const previous = (await this.readLogEntries(file))[index];
    if (!previous) throw new LogEntryError(`Записи журнала №${index} не существует.`);
    await this.bumpUpdated(file);
    const content = await this.app.vault.process(file, (c) => replaceLogEntryAt(c, index, text));
    return { entry: { timestamp: previous.timestamp, text: text.trim() }, previous, content };
  }

  /**
   * Removes the entry at `index` and bumps `updated`. Returns the removed entry
   * and the resulting note content.
   *
   * @throws {LogEntryError} when `index` is out of range.
   */
  async removeLog(file: TFile, index: number): Promise<{ entry: LogEntry; content: string }> {
    const removed = (await this.readLogEntries(file))[index];
    if (!removed) throw new LogEntryError(`Записи журнала №${index} не существует.`);
    await this.bumpUpdated(file);
    const content = await this.app.vault.process(file, (c) => removeLogEntryAt(c, index));
    return { entry: removed, content };
  }

  /** Sets `updated` in a stream note's frontmatter to `now` (today by default). */
  private async bumpUpdated(file: TFile, now: Date = new Date()): Promise<void> {
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm.updated = formatDateTime(now);
    });
  }

  /** Returns the configured root folder name, creating it lazily on write. */
  private requireRoot(): string {
    const root = this.settings.rootFolder.trim();
    if (root.length === 0) throw new RootFolderMissingError(root);
    return root;
  }

  private toFolderName(name: string): string {
    const folder = sanitizePathName(name);
    if (folder.length === 0) {
      throw new EntityCreateError("Название содержит только недопустимые символы.");
    }
    return folder;
  }

  /** Creates `path` and any missing parent folders. */
  private async ensureFolder(path: string): Promise<void> {
    if (this.app.vault.getAbstractFileByPath(path) instanceof TFolder) return;
    await this.app.vault.createFolder(path);
  }

  /**
   * Resolves every team's `members` links from the team note, the way Obsidian would,
   * keeping only those that land on a person of the same project.
   */
  private resolveTeamMembers(project: Project): void {
    const personPaths = new Set(project.persons.map((person) => person.path));
    for (const team of project.teams) {
      const paths: string[] = [];
      for (const linkpath of team.members) {
        const target = this.app.metadataCache.getFirstLinkpathDest(linkpath, team.path);
        if (target && personPaths.has(target.path) && !paths.includes(target.path)) {
          paths.push(target.path);
        }
      }
      team.memberPaths = paths;
    }
  }

  /** Resolves every period's `person` link from the period note to a person of the same project. */
  private resolvePeriodPersons(project: Project): void {
    const personPaths = new Set(project.persons.map((person) => person.path));
    for (const period of project.periodTracks.flatMap((track) => track.periods)) {
      if (!period.person) continue;
      const target = this.app.metadataCache.getFirstLinkpathDest(period.person, period.path);
      period.personPath = target && personPaths.has(target.path) ? target.path : null;
    }
  }

  /** Resolves every stream's `owner` link from the stream note to a person of the same project. */
  private resolveStreamOwners(project: Project): void {
    const personPaths = new Set(project.persons.map((person) => person.path));
    for (const stream of project.streams) {
      for (const raw of stream.performers) {
        const target = this.app.metadataCache.getFirstLinkpathDest(raw, stream.path);
        if (target && personPaths.has(target.path) && !stream.performerPaths.includes(target.path))
          stream.performerPaths.push(target.path);
      }
      if (!stream.owner) continue;
      const target = this.app.metadataCache.getFirstLinkpathDest(stream.owner, stream.path);
      stream.ownerPath = target && personPaths.has(target.path) ? target.path : null;
    }
  }

  private readProject(file: TFile, folder: string): Project | null {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const parsed = parseProjectFrontmatter(fm, folder);
    if (!parsed) return null;
    return {
      ...parsed,
      path: file.path,
      folder,
      streams: [],
      teams: [],
      persons: [],
      periodTracks: [],
    };
  }

  private readStream(
    file: TFile,
    layout: { projectFolder: string; year: string; month: string; streamFolder: string },
  ): Stream | null {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const parsed = parseStreamFrontmatter(fm);
    if (!parsed) return null;
    return {
      ...parsed,
      path: file.path,
      folder: layout.streamFolder,
      year: layout.year,
      month: layout.month,
      parentPath: null,
      dependsOnPaths: [],
      danglingDependsOn: [],
      ownerPath: null,
      performerPaths: [],
      burndownPlanPath: null,
    };
  }

  /**
   * Resolves every stream's `parent` / `depends_on` linkpaths within `project` the way
   * Obsidian resolves a link written in that note (`getFirstLinkpathDest` from the
   * stream's own path), accepting only another stream note of the same project. What
   * does not resolve is kept as-is in `danglingDependsOn` so a rewrite preserves it.
   */
  private resolveStreamLinks(project: Project): void {
    const paths = new Set(project.streams.map((stream) => stream.path));
    const resolve = (linkpath: string, from: Stream): string | null => {
      const target = this.app.metadataCache.getFirstLinkpathDest(linkpath, from.path);
      return target && paths.has(target.path) && target.path !== from.path ? target.path : null;
    };
    for (const stream of project.streams) {
      stream.parentPath = stream.parent ? resolve(stream.parent, stream) : null;
      stream.burndownPlanPath = stream.burndownPlan ? resolve(stream.burndownPlan, stream) : null;
      stream.dependsOnPaths = [];
      stream.danglingDependsOn = [];
      for (const raw of stream.dependsOn) {
        const path = resolve(raw, stream);
        if (path === null) stream.danglingDependsOn.push(raw);
        else if (!stream.dependsOnPaths.includes(path)) stream.dependsOnPaths.push(path);
      }
    }
    // The burndown follows only a substream of the stream; anything else — its own dates.
    for (const stream of project.streams) {
      const plan = project.streams.find((other) => other.path === stream.burndownPlanPath);
      if (plan?.parentPath !== stream.path) stream.burndownPlanPath = null;
    }
  }
}
