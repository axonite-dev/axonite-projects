import { App, TFile } from "obsidian";
import { AxoniteProjectsSettings, StreamStatus } from "@/settings";
import { classifyEntityPath, toRootRelative } from "@/layout";
import { parseStreamFrontmatter } from "@/model";
import { ProjectsRepository } from "@/repository";

/**
 * Watches stream notes for status changes and reconciles their side effects:
 * when a stream's `status` frontmatter changes — whether through the plugin's
 * command or a manual edit — it bumps `updated` and appends a change-log entry
 * recording the transition (via {@link ProjectsRepository.recordStatusChange}).
 *
 * The last seen status per note is tracked in memory so a change can be diffed
 * against it. {@link seed} establishes the baseline for existing streams at
 * startup; newly created streams record their baseline on first sight (no log).
 * Reconciliation writes back to the note, which fires another change event, but
 * by then the tracked status already equals the new one, so it is a no-op — no
 * feedback loop. `pending` guards against overlapping reconciliations of the
 * same note.
 */
export class StreamStatusWatcher {
  private readonly lastStatus = new Map<string, StreamStatus>();
  private readonly pending = new Set<string>();

  constructor(
    private readonly app: App,
    private readonly settings: AxoniteProjectsSettings,
    private readonly repository: ProjectsRepository,
  ) {}

  /** Records the current status of every existing stream as the baseline. */
  seed(): void {
    try {
      const tree = this.repository.buildTree();
      const streams = [...tree.orphanStreams, ...tree.projects.flatMap((p) => p.streams)];
      for (const stream of streams) {
        this.lastStatus.set(stream.path, stream.status);
      }
    } catch {
      // No root folder (or it is missing) — nothing to seed yet.
    }
  }

  /** Handles a metadata-cache change for a single file. */
  async handleChange(file: TFile): Promise<void> {
    const relative = toRootRelative(this.settings.rootFolder.trim(), file.path);
    if (relative === null || classifyEntityPath(relative).kind !== "stream") return;

    const parsed = parseStreamFrontmatter(this.app.metadataCache.getFileCache(file)?.frontmatter);
    if (!parsed) return;

    const previous = this.lastStatus.get(file.path);
    this.lastStatus.set(file.path, parsed.status);

    // First sight (baseline) or unchanged status: nothing to record.
    if (previous === undefined || previous === parsed.status) return;
    if (this.pending.has(file.path)) return;

    this.pending.add(file.path);
    try {
      await this.repository.recordStatusChange(file, previous, parsed.status);
    } catch (error) {
      console.error("Axonite Projects: не удалось зафиксировать смену статуса", error);
    } finally {
      this.pending.delete(file.path);
    }
  }
}
