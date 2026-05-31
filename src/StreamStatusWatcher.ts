import { App, CachedMetadata, TFile } from "obsidian";
import { AxoniteProjectsSettings, StreamStatus } from "@/settings";
import { classifyEntityPath, toRootRelative } from "@/layout";
import { diffLogEntries, LogEntry, parseLogEntries, parseStreamFrontmatter } from "@/model";
import { LogEntryEvent } from "@/events";
import { ProjectsRepository } from "@/repository";

/** Parses the change-log entries of a note body, dropping empty placeholder entries. */
function meaningfulEntries(content: string): LogEntry[] {
  return parseLogEntries(content).filter((entry) => entry.text.length > 0);
}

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
  private readonly pending = new Set<string>();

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
          this.lastEntries.set(
            stream.path,
            meaningfulEntries(await this.app.vault.cachedRead(file)),
          );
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
}
