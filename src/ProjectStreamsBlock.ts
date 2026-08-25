import { App, MarkdownPostProcessorContext, MarkdownRenderChild, TFile } from "obsidian";
import { ProjectsRepository } from "@/repository";
import { StreamRow, streamToRow } from "@/streamsView";
import { StreamsRefreshTarget, StreamsWidget } from "@/StreamsWidget";
import { generateStreamViewId, StreamsViewStore } from "@/streamViewStore";

/** Code-block fence the streams widget is rendered from. */
export const STREAMS_BLOCK_LANGUAGE = "axonite-projects-streams";

/** Which streams a block shows: a project list, every project, or the host project. */
export interface StreamsBlockConfig {
  /** Explicit project names, the literal `"all"`, or `null` for the host project. */
  projects: string[] | "all" | null;
  /**
   * Stable id keying this block's persisted view state in `data.json`. `null` until
   * the block first assigns one (written back into the block's `id:` line on load).
   */
  id: string | null;
}

/**
 * Parses the code-block body. Two keys are recognized:
 *
 * ```
 * projects: all          # every project in the vault
 * projects: A, B         # the named projects
 * id: axp-k7m2x9q4       # persisted-view id (auto-assigned, not meant to be hand-set)
 * ```
 *
 * An empty body (the common case) leaves `projects` as `null`, meaning "the
 * project this note belongs to". Blank lines and `#` comments are ignored.
 */
export function parseStreamsBlockConfig(source: string): StreamsBlockConfig {
  let projects: string[] | "all" | null = null;
  let id: string | null = null;
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const match = /^(\w+)\s*:\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (key === "projects" || key === "project") {
      if (value.toLowerCase() === "all" || value === "*") {
        projects = "all";
      } else {
        const names = value
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name.length > 0);
        projects = names.length > 0 ? names : null;
      }
    } else if (key === "id") {
      id = value.length > 0 ? value : null;
    }
  }
  return { projects, id };
}

/**
 * Hosts the {@link StreamsWidget} inside an `axonite-projects-streams` code block —
 * works in both Live Preview and Reading view (a `MarkdownCodeBlockProcessor` covers
 * both, unlike the editor-only widgets of Tasks 5–6). The widget owns the view state
 * and redraws in place; the host plugin calls {@link refresh} when the vault's streams
 * change so the table stays current without a re-open.
 *
 * Extends `MarkdownRenderChild` so its lifecycle is tied to the rendered block:
 * Obsidian unloads it when the block scrolls out, is edited, or the note closes,
 * which is when the plugin drops it from its refresh registry. The same widget also
 * backs the project streams tab (`ProjectStreamsView`); everything block-specific —
 * the config parsing and the `id:` stamping below — stays here.
 */
export class ProjectStreamsBlock extends MarkdownRenderChild implements StreamsRefreshTarget {
  private widget: StreamsWidget | null = null;

  constructor(
    containerEl: HTMLElement,
    private readonly app: App,
    private readonly repository: ProjectsRepository,
    private readonly config: StreamsBlockConfig,
    private readonly ctx: MarkdownPostProcessorContext,
    private readonly store: StreamsViewStore,
  ) {
    super(containerEl);
  }

  onload(): void {
    this.widget = new StreamsWidget(this.app, this.repository, {
      containerEl: this.containerEl,
      component: this,
      collectScope: () => ({ rows: this.collectRows() }),
      sourcePath: () => this.ctx.sourcePath,
      stateKey: this.config.id,
      store: this.store,
      projectSelector: "filter",
      hints: {
        unscoped:
          "Блок «axonite-projects-streams» нужно разместить на заметке проекта " +
          "или указать `projects:` в его теле.",
      },
    });
    this.widget.mount();
    // First render of a block without an id: stamp one into its source so the view
    // state has a stable key. One write per block, ever — never on a filter change.
    void this.ensurePersistentId();
  }

  onunload(): void {
    this.widget?.destroy();
    this.widget = null;
  }

  /** Recomputes the rows from the vault and redraws, preserving the view state. */
  refresh(): void {
    this.widget?.refresh();
  }

  /**
   * When the block carries no `id:` yet, generates one and inserts it as the first
   * body line via a single `vault.process`. Editing the source re-runs the code-block
   * processor, so a fresh instance comes back with the id present and persistence
   * live — this instance stays ephemeral. Aborts quietly when the block's location is
   * unknown (e.g. an embed/export) or the fence no longer matches.
   *
   * Block-only by nature: it needs the block's location in the note's source. A
   * project streams tab has no source to stamp, so it derives its key from the
   * project name instead (`projectStreamViewId`).
   */
  private async ensurePersistentId(): Promise<void> {
    if (this.config.id) return;
    const info = this.ctx.getSectionInfo(this.containerEl);
    if (!info) return;
    const file = this.app.vault.getAbstractFileByPath(this.ctx.sourcePath);
    if (!(file instanceof TFile)) return;
    const id = generateStreamViewId();
    await this.app.vault.process(file, (data) => insertBlockId(data, info.lineStart, id));
  }

  /**
   * Builds the rows in scope: the configured project list, every project, or —
   * by default — the project this note belongs to. Returns `null` when the
   * default scope applies but the note sits in no known project (so the widget can
   * explain how to use the block).
   *
   * @throws {RootFolderMissingError} when the root folder is unset/missing.
   */
  private collectRows(): StreamRow[] | null {
    const tree = this.repository.buildTree();
    const { projects } = this.config;

    let inScope;
    if (projects === "all") {
      inScope = tree.projects;
    } else if (Array.isArray(projects)) {
      const wanted = new Set(projects);
      inScope = tree.projects.filter((project) => wanted.has(project.name));
    } else {
      const folder = this.repository.projectFolderForPath(this.ctx.sourcePath);
      const host = folder ? tree.projects.find((project) => project.folder === folder) : undefined;
      if (!host) return null;
      inScope = [host];
    }

    return inScope.flatMap((project) =>
      project.streams.map((stream) => streamToRow(stream, project.kinds)),
    );
  }
}

/**
 * Inserts an `id: <id>` line immediately after the block's opening fence at
 * `fenceLine`. Returns `content` unchanged if that line is not our opening fence
 * (a stale {@link MarkdownPostProcessorContext.getSectionInfo} offset) — better to
 * skip persistence this session than to corrupt the note.
 */
function insertBlockId(content: string, fenceLine: number, id: string): string {
  const lines = content.split("\n");
  if (!lines[fenceLine]?.includes(STREAMS_BLOCK_LANGUAGE)) return content;
  lines.splice(fenceLine + 1, 0, `id: ${id}`);
  return lines.join("\n");
}
