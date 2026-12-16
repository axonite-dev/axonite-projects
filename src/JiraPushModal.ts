import { ButtonComponent, Modal, Notice, setIcon, Setting, setTooltip } from "obsidian";
import type AxoniteProjectsPlugin from "@/main";
import type { Project } from "@/model";
import { INTEGRATIONS, TrackerCreatedIssue } from "@/integrations";
import {
  isCreation,
  renderRevert,
  renderTrackerChange,
  revertTooltip,
  TrackerChangeRow,
} from "@/jiraChanges";
import {
  isOutsidePath,
  OutsidePlanField,
  TRACKER_CHANGE_LABELS,
  TrackerChange,
  trackerChangeKey,
  trackerChangeText,
} from "@/sprintPlan";
import type { StreamTask } from "@/tasks";
import {
  planTrackerCreation,
  planTrackerPush,
  PushTask,
  rowsAfterCreation,
  trackerSprintIdOf,
} from "@/trackerPush";

/** How many issues are written to at once. */
const PUSH_CONCURRENCY = 3;

/** A change line's state after the send. */
type LineState = { ok: true } | { ok: false; error: string };

/**
 * «Изменения для Jira»: a screen's pool of changes (`jiraChanges.ts`) — the new tasks to
 * create and the edits of the tracked ones — listed with what each changes, those that cannot be sent marked with the reason. Each
 * can be taken back on its own, or a task's all at once; the rest are sent only on
 * «Отправить»: the new tasks are created first, then their other fields and links go with
 * the rest of the changes. Each line then shows whether Jira took it; the project's epics are pulled
 * afterwards, which drops the drafts Jira has caught up with.
 */
export class JiraPushModal extends Modal {
  private items: PushTask[] = [];
  /** Plans {@link rows} anew — after the boards were asked, after a change is taken back. */
  private plan: () => PushTask[] = () => [];
  /** A change is being taken back: the buttons wait. */
  private reverting = false;
  private states = new Map<string, LineState>();
  private phase: "loading" | "ready" | "creating" | "sending" | "pulling" | "done" = "loading";
  private failure: string | null = null;

  constructor(
    private readonly plugin: AxoniteProjectsPlugin,
    private readonly project: Project,
    /** Whose changes they are — the stream's or the sprint's title. */
    private readonly scopeTitle: string,
    /** The tasks with changes; taking one back edits its row. */
    private rows: TrackerChangeRow[],
    /** Every task of the project's streams — where a sprint's tracker id may be read. */
    private readonly known: readonly StreamTask[],
    /** Called once the sent changes are pulled back. */
    private readonly onSent?: () => void,
  ) {
    super(plugin.app);
  }

  onOpen(): void {
    this.setTitle(`Изменения для Jira — ${this.scopeTitle}`);
    this.modalEl.addClass("axonite-projects-push-modal");
    this.draw();
    void this.prepare();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  /** Plans every task; the open sprints of the boards are read only for a sprint not found otherwise. */
  private async prepare(): Promise<void> {
    const sprints = this.project.teams.flatMap((team) => team.sprints);
    const maps = this.plugin.settings.integrations.jira.statusMaps ?? {};
    const boardSprints = new Map<string, { id: string; name: string }[]>();
    const sprintId = (note: (typeof sprints)[number]): string | undefined => {
      const team = this.project.teams.find((each) => each.sprints.includes(note));
      return trackerSprintIdOf(
        note,
        this.known,
        team?.jiraBoard ? boardSprints.get(team.jiraBoard) : undefined,
      );
    };
    const { persons } = this.project;
    this.plan = () =>
      this.rows.map(({ task, changes }) => {
        const creation = changes.find((change) => change.field === "create");
        return creation
          ? planTrackerCreation(task, creation, sprints, persons, sprintId, maps)
          : planTrackerPush(task, sprints, persons, sprintId, maps);
      });
    const items = this.plan();
    const auth = this.plugin.integrationAuth("jira");
    const provider = INTEGRATIONS.jira.tasks;
    if (!auth || !provider) {
      this.failure = `${this.plugin.integrationMissing("jira")}.`;
      this.items = items;
      this.phase = "ready";
      this.draw();
      return;
    }
    // Sprints not found by note or task: their teams' boards are asked once.
    const boards = new Set<string>();
    for (const item of items) {
      const unknown = item.changes.some(
        ({ change, problem, left }) =>
          (change.field === "sprint" && problem) || left?.some(({ field }) => field === "sprint"),
      );
      if (!unknown) continue;
      const note = sprints.find((sprint) => sprint.path === item.task.planSprintPath);
      const team = this.project.teams.find((each) => note && each.sprints.includes(note));
      if (team?.jiraBoard) boards.add(team.jiraBoard);
    }
    for (const board of boards) {
      try {
        boardSprints.set(board, await provider.openSprints(auth, board));
      } catch (error) {
        console.warn(`Axonite Projects: спринты доски ${board} не прочитались`, error);
      }
    }
    this.items = this.plan();
    this.phase = "ready";
    this.draw();
  }

  private sendable(): number {
    return this.items.reduce(
      (sum, item) => sum + item.changes.filter((line) => !line.problem).length,
      0,
    );
  }

  /** Takes back `changes` of the task at `path` (`null` — every one) and plans the rest anew. */
  private async revert(path: string, changes: readonly TrackerChange[] | null): Promise<void> {
    const row = this.rows.find((each) => each.task.path === path);
    if (!row || this.reverting || this.phase !== "ready") return;
    this.reverting = true;
    this.draw();
    try {
      const keys = changes?.map(trackerChangeKey);
      await this.plugin.discardTrackerChanges(
        row,
        keys ? row.changes.filter((change) => keys.includes(trackerChangeKey(change))) : null,
      );
      this.rows = this.rows.filter((each) => each.changes.length > 0);
    } catch (error) {
      console.error("Axonite Projects: не удалось отменить изменение", error);
      new Notice("Axonite Projects: не удалось отменить изменение. Подробности в консоли.");
    }
    this.reverting = false;
    this.items = this.plan();
    this.draw();
  }

  private draw(): void {
    const { contentEl } = this;
    const scrollTop = contentEl.querySelector(".axonite-projects-push-list")?.scrollTop ?? 0;
    contentEl.empty();
    if (this.phase === "loading") {
      contentEl.createDiv({ cls: "axonite-projects-plan-muted", text: "Собираю изменения…" });
      return;
    }
    if (this.failure) {
      contentEl.createDiv({ cls: "axonite-projects-push-error", text: this.failure });
    }
    if (this.items.length === 0 && !this.failure) {
      contentEl.createDiv({
        cls: "axonite-projects-plan-muted",
        text: "Изменений нет. Новые задачи стримов с эпиком и правки задач из Jira — связи, название, описание, исполнитель, оценка, статус — соберутся здесь; до отправки каждое изменение можно отменить.",
      });
    }
    const list = contentEl.createDiv({ cls: "axonite-projects-push-list" });
    for (const item of this.items) {
      const row = list.createDiv({ cls: "axonite-projects-push-task" });
      const top = row.createDiv({ cls: "axonite-projects-plan-change-top" });
      if (item.task.trackerKey) {
        top.createSpan({ cls: "axonite-projects-plan-change-key", text: item.task.trackerKey });
      }
      top.createSpan({ cls: "axonite-projects-push-title", text: item.task.title });
      const { path } = item.task;
      if (this.phase === "ready" && item.changes.length > 1) {
        renderRevert(top, "Отменить все изменения задачи", () => void this.revert(path, null));
      }
      for (const { change, problem, left } of item.changes) {
        const line = row.createDiv({ cls: "axonite-projects-push-line" });
        const mark = line.createSpan({ cls: "axonite-projects-push-mark" });
        const state = this.states.get(lineKey(path, trackerChangeKey(change)));
        renderTrackerChange(line, change);
        setTooltip(line, changeTooltip(change), { delay: 600 });
        if (this.phase === "ready") {
          renderRevert(line, revertTooltip(change), () => void this.revert(path, [change]));
        }
        let note: string | undefined;
        if (problem) {
          line.addClass("is-skipped");
          setIcon(mark, "circle-slash");
          note = `не отправится: ${problem}`;
        } else if (state?.ok) {
          line.addClass("is-ok");
          setIcon(mark, "check");
        } else if (state) {
          line.addClass("is-failed");
          setIcon(mark, "x");
          note = state.error;
        } else if (this.phase === "sending" || this.phase === "creating") {
          setIcon(mark, "loader-circle");
          mark.addClass("is-spinning");
        } else {
          setIcon(mark, "arrow-up-right");
        }
        if (note) row.createDiv({ cls: "axonite-projects-push-note", text: note });
        for (const each of left ?? []) {
          row.createDiv({
            cls: "axonite-projects-push-note is-warning",
            text: `${TRACKER_CHANGE_LABELS[each.field].toLowerCase()} не отправится: ${each.problem}`,
          });
        }
      }
    }

    list.scrollTop = scrollTop;

    const buttons = new Setting(contentEl).setClass("axonite-projects-push-buttons");
    if (this.phase === "ready") {
      const count = this.sendable();
      const skipped = this.items.reduce(
        (sum, item) => sum + item.changes.filter((line) => line.problem).length,
        0,
      );
      if (skipped > 0) buttons.setDesc(`Не отправится: ${skipped}`);
      buttons
        .addButton((button: ButtonComponent) =>
          button.setButtonText("Закрыть").onClick(() => this.close()),
        )
        .addButton((button: ButtonComponent) => {
          button.buttonEl.toggle(this.items.length > 0);
          button
            .setButtonText(`Отправить ${count} ${changesWord(count)}`)
            .setCta()
            .setDisabled(count === 0 || this.failure !== null || this.reverting)
            .onClick(() => void this.send());
        });
      return;
    }
    const text =
      this.phase === "creating"
        ? "Создаю задачи в Jira…"
        : this.phase === "sending"
          ? "Отправляется в Jira…"
          : this.phase === "pulling"
            ? "Обновляю задачи из Jira…"
            : this.summary();
    buttons.setDesc(text);
    buttons.addButton((button: ButtonComponent) =>
      button
        .setButtonText("Закрыть")
        .setDisabled(this.phase !== "done")
        .onClick(() => this.close()),
    );
  }

  private summary(): string {
    const states = [...this.states.values()];
    const ok = states.filter((state) => state.ok).length;
    const failed = states.length - ok;
    return failed > 0 ? `Отправлено: ${ok}, не удалось: ${failed}` : `Отправлено: ${ok}`;
  }

  /**
   * Creates the new tasks, then plans the list anew: each created one with its remaining
   * fields and links under its «Новая задача», the tasks waiting for it with theirs.
   */
  private async create(creations: readonly TrackerChangeRow[]): Promise<void> {
    this.phase = "creating";
    this.draw();
    const created = new Map<string, TrackerCreatedIssue>();
    const lines = new Map(creations.map((row) => [row.task.path, row.changes]));
    const onResult = (path: string, result: TrackerCreatedIssue | Error): void => {
      if (!(result instanceof Error)) created.set(path, result);
      this.states.set(
        lineKey(path, "create"),
        result instanceof Error ? { ok: false, error: result.message } : { ok: true },
      );
      this.draw();
    };
    try {
      await this.plugin.createTrackerTasks(creations, onResult);
    } catch (error) {
      console.error("Axonite Projects: создание задач в Jira", error);
    }
    const { persons, teams } = this.project;
    this.rows = rowsAfterCreation(
      this.rows,
      created,
      teams.flatMap((team) => team.sprints),
      (path) => persons.find((person) => person.path === path)?.title ?? path,
    );
    this.items = this.plan().map((item) =>
      created.has(item.task.path)
        ? {
            ...item,
            changes: [
              ...(lines.get(item.task.path) ?? []).map((change) => ({ change })),
              ...item.changes,
            ],
          }
        : item,
    );
  }

  private async send(): Promise<void> {
    const auth = this.plugin.integrationAuth("jira");
    const provider = INTEGRATIONS.jira.tasks;
    if (!auth || !provider || this.phase !== "ready" || this.reverting) return;
    const creations = this.rows.filter((row) => isCreation(row.changes));
    if (creations.length > 0) await this.create(creations);
    this.phase = "sending";
    this.draw();
    const queue = this.items.flatMap((item) =>
      item.update ? [{ item, update: item.update }] : [],
    );
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < queue.length) {
        const { item, update } = queue[next++];
        let result: Record<string, string | null>;
        try {
          result = await provider.updateIssue(auth, update);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          result = Object.fromEntries(
            item.changes
              .filter((line) => !line.problem && line.change.field !== "create")
              .map((line) => [trackerChangeKey(line.change), message]),
          );
        }
        for (const [key, error] of Object.entries(result)) {
          this.states.set(
            lineKey(item.task.path, key),
            error === null ? { ok: true } : { ok: false, error },
          );
        }
        // An issue no stream holds has no pull to settle its drafts: the sent ones go now.
        if (isOutsidePath(item.task.path)) {
          const sent = Object.keys(result).filter(
            (key) => result[key] === null,
          ) as OutsidePlanField[];
          if (sent.length > 0) await this.plugin.clearOutsidePlan(item.task.path, sent);
        }
        this.draw();
      }
    };
    await Promise.all(Array.from({ length: Math.min(PUSH_CONCURRENCY, queue.length) }, worker));
    this.phase = "pulling";
    this.draw();
    try {
      await this.plugin.syncStreamTasks(false, undefined, this.project.folder);
    } finally {
      this.phase = "done";
      this.draw();
      this.onSent?.();
    }
  }
}

/** How many lines of a description's change the tooltip names, and how long each. */
const TOOLTIP_LINES = 12;
const TOOLTIP_LINE_LENGTH = 90;

/** The change in words; a description's with the lines that go and come. */
function changeTooltip(change: TrackerChange): string {
  const lines = change.lines ?? [];
  const more = lines.length - TOOLTIP_LINES;
  return [
    trackerChangeText(change),
    ...lines
      .slice(0, TOOLTIP_LINES)
      .map((line) =>
        line.length > TOOLTIP_LINE_LENGTH ? `${line.slice(0, TOOLTIP_LINE_LENGTH)}…` : line,
      ),
    ...(more > 0 ? [`… ещё ${more}`] : []),
  ].join("\n");
}

const lineKey = (path: string, change: string): string => `${path}\n${change}`;

/** «изменение» in agreement with `count`. */
function changesWord(count: number): string {
  const tens = count % 100;
  const ones = count % 10;
  if (tens >= 11 && tens <= 14) return "изменений";
  if (ones === 1) return "изменение";
  if (ones >= 2 && ones <= 4) return "изменения";
  return "изменений";
}
