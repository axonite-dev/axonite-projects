import { App, CachedMetadata, TFile } from "obsidian";
import { AxoniteProjectsSettings, StreamStatus } from "@/settings";
import { classifyEntityPath, toRootRelative } from "@/layout";
import {
  diffLogEntries,
  diffTodoTasks,
  LogEntry,
  parseLogEntries,
  parseStreamFrontmatter,
  parseTodoTasks,
  todoChangeMessage,
  TodoTask,
} from "@/model";
import { LogEntryEvent } from "@/events";
import { ProjectsRepository } from "@/repository";

/** Parses the change-log entries of a note body, dropping empty placeholder entries. */
function meaningfulEntries(content: string): LogEntry[] {
  return parseLogEntries(content).filter((entry) => entry.text.length > 0);
}

/**
 * Quiet window (ms) before `## ToDo` changes are reconciled. Each edit resets the
 * timer (see {@link StreamStatusWatcher.scheduleTodoReconcile}), so the reconcile
 * only fires after a full, uninterrupted 5-second pause in editing. A burst of
 * edits — typing a new task's name, then renaming it — thus coalesces into a
 * single, final event (e.g. one "created" with the finished name, not a premature
 * "created" followed by a "renamed"). Status and manual change-log edits stay
 * immediate; only the typing-heavy ToDo list is deferred.
 */
const TODO_RECONCILE_DELAY_MS = 5000;

/**
 * Watches stream notes for changes and reconciles their side effects:
 *
 * - **Status changes.** When a stream's `status` frontmatter changes — through the
 *   plugin's command or a manual edit — it bumps `updated` and appends a change-log
 *   entry recording the transition (via {@link ProjectsRepository.recordStatusChange}),
 *   then emits an `add` log event for that entry.
 * - **Manual change-log edits.** When the `## Логи` section is edited directly in
 *   the note (outside the plugin's API), it diffs the entries against the last seen
 *   snapshot and emits the corresponding add/update/delete log events (Task 8).
 * - **ToDo task changes.** When the `## ToDo` checkbox list changes, it diffs the
 *   tasks against the last seen snapshot and appends a change-log entry per task
 *   event (created / renamed / completed / reopened / deleted), emitting an `add`
 *   log event for each (via {@link ProjectsRepository.recordTodoEvents}). This
 *   reconciliation is debounced ({@link TODO_RECONCILE_DELAY_MS}) so a burst of
 *   keystrokes collapses to one final event.
 *
 * The last seen status and log entries per note are tracked in memory so a change
 * can be diffed against them. {@link seed} establishes the baselines at startup;
 * newly seen notes record their baseline on first sight (no event). API-driven
 * mutations call {@link syncLogSnapshot} right after writing, so the metadata-cache
 * change they trigger diffs to nothing — the plugin's API emits those events itself,
 * keeping a single code path. `pending` guards against overlapping status
 * reconciliations of the same note.
 */
export class StreamStatusWatcher {
  private readonly lastStatus = new Map<string, StreamStatus>();
  private readonly lastEntries = new Map<string, LogEntry[]>();
  private readonly lastTasks = new Map<string, TodoTask[]>();
  private readonly pending = new Set<string>();
  /** Pending debounced `## ToDo` reconcile timers, keyed by note path. */
  private readonly todoTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly app: App,
    private readonly settings: AxoniteProjectsSettings,
    private readonly repository: ProjectsRepository,
    private readonly emit: (event: LogEntryEvent) => void,
  ) {}

  /** Records the current status and log entries of every existing stream as the baseline. */
  async seed(): Promise<void> {
    try {
      const tree = this.repository.buildTree();
      const streams = [...tree.orphanStreams, ...tree.projects.flatMap((p) => p.streams)];
      for (const stream of streams) {
        this.lastStatus.set(stream.path, stream.status);
        const file = this.app.vault.getAbstractFileByPath(stream.path);
        if (file instanceof TFile) {
          const content = await this.app.vault.cachedRead(file);
          this.lastEntries.set(stream.path, meaningfulEntries(content));
          this.lastTasks.set(stream.path, parseTodoTasks(content));
        }
      }
    } catch {
      // No root folder (or it is missing) — nothing to seed yet.
    }
  }

  /**
   * Refreshes the tracked log-entry baseline for a note to match `content`.
   * Called by the plugin right after an API-driven write so the metadata-cache
   * change it triggers diffs to nothing (the API emits that event itself).
   */
  syncLogSnapshot(path: string, content: string): void {
    this.lastEntries.set(path, meaningfulEntries(content));
  }

  /** Handles a metadata-cache change for a single file. */
  async handleChange(file: TFile, data: string, cache: CachedMetadata): Promise<void> {
    const relative = toRootRelative(this.settings.rootFolder.trim(), file.path);
    if (relative === null || classifyEntityPath(relative).kind !== "stream") return;

    const parsed = parseStreamFrontmatter(cache.frontmatter);
    if (!parsed) return;
    const stream = { project: parsed.project, title: parsed.title, path: file.path };

    // Manual edits to the change log: emit add/update/delete per changed entry.
    const nextEntries = meaningfulEntries(data);
    const previousEntries = this.lastEntries.get(file.path);
    this.lastEntries.set(file.path, nextEntries);
    if (previousEntries !== undefined) {
      for (const change of diffLogEntries(previousEntries, nextEntries)) {
        this.emit({ ...change, stream });
      }
    }

    // ToDo task changes: record on the baseline's first sight (no event), otherwise
    // schedule a debounced reconcile so a typing burst collapses to one final event.
    if (this.lastTasks.has(file.path)) {
      this.scheduleTodoReconcile(file.path);
    } else {
      this.lastTasks.set(file.path, parseTodoTasks(data));
    }

    // Status change: bump `updated`, append a transition entry, emit an `add` event.
    const previousStatus = this.lastStatus.get(file.path);
    this.lastStatus.set(file.path, parsed.status);
    if (previousStatus === undefined || previousStatus === parsed.status) return;
    if (this.pending.has(file.path)) return;

    this.pending.add(file.path);
    try {
      const { entry, content } = await this.repository.recordStatusChange(
        file,
        previousStatus,
        parsed.status,
      );
      // The append fires another change event; keep the baseline ahead of it so
      // that diff is empty — this `add` is emitted here, not duplicated there.
      this.lastEntries.set(file.path, meaningfulEntries(content));
      this.emit({ op: "add", stream, entry });
    } catch (error) {
      console.error("Axonite Projects: не удалось зафиксировать смену статуса", error);
    } finally {
      this.pending.delete(file.path);
    }
  }

  /** (Re)arms the debounced `## ToDo` reconcile for `path`, resetting any pending timer. */
  private scheduleTodoReconcile(path: string): void {
    const existing = this.todoTimers.get(path);
    if (existing !== undefined) clearTimeout(existing);
    this.todoTimers.set(
      path,
      setTimeout(() => {
        this.todoTimers.delete(path);
        void this.reconcileTodos(path);
      }, TODO_RECONCILE_DELAY_MS),
    );
  }

  /**
   * Reconciles the `## ToDo` list of the note at `path` against its baseline after
   * the debounce settles: diffs the current tasks, appends a change-log entry per
   * task event, and emits an `add` for each. Reads the note fresh so it acts on the
   * final text, not the partial snapshot that armed the timer.
   */
  private async reconcileTodos(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    const parsed = parseStreamFrontmatter(this.app.metadataCache.getFileCache(file)?.frontmatter);
    const previousTasks = this.lastTasks.get(path);
    if (!parsed || previousTasks === undefined) return;

    const nextTasks = parseTodoTasks(await this.app.vault.read(file));
    const messages = diffTodoTasks(previousTasks, nextTasks).map(todoChangeMessage);
    if (messages.length === 0) {
      this.lastTasks.set(path, nextTasks);
      return;
    }
    // A status reconcile is mid-flight: retry shortly rather than drop the change.
    if (this.pending.has(path)) {
      this.scheduleTodoReconcile(path);
      return;
    }

    this.pending.add(path);
    try {
      const stream = { project: parsed.project, title: parsed.title, path };
      const { entries, content } = await this.repository.recordTodoEvents(file, messages);
      // The append re-triggers a change; keep both baselines ahead of it so the log
      // diff and the ToDo diff are empty there (these `add`s are emitted here).
      this.lastEntries.set(path, meaningfulEntries(content));
      this.lastTasks.set(path, parseTodoTasks(content));
      for (const entry of entries) this.emit({ op: "add", stream, entry });
    } catch (error) {
      console.error("Axonite Projects: не удалось записать события ToDo", error);
    } finally {
      this.pending.delete(path);
    }
  }

  /** Cancels any pending debounced reconcile timers (call on plugin unload). */
  dispose(): void {
    for (const timer of this.todoTimers.values()) clearTimeout(timer);
    this.todoTimers.clear();
  }
}
