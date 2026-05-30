import { App, TFile, TFolder } from "obsidian";
import { AxoniteProjectsSettings } from "@/settings";
import { classifyEntityPath, toRootRelative } from "@/layout";
import {
  parseProjectFrontmatter,
  parseStreamFrontmatter,
  Project,
  ProjectsTree,
  Stream,
} from "@/model";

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
 * Reads the project → stream hierarchy from the vault. Entities are Markdown
 * notes under the configured root folder; this repository scans them, parses
 * frontmatter via the metadata cache, and assembles the tree. It never writes.
 */
export class ProjectsRepository {
  constructor(
    private readonly app: App,
    private readonly settings: AxoniteProjectsSettings,
  ) {}

  /** The configured root folder, or `null` when it is unset/missing. */
  getRootFolder(): TFolder | null {
    const root = this.settings.rootFolder.trim();
    if (root.length === 0) return null;
    const folder = this.app.vault.getAbstractFileByPath(root);
    return folder instanceof TFolder ? folder : null;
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
      }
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
    }

    return { projects, orphanStreams };
  }

  private readProject(file: TFile, folder: string): Project | null {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const parsed = parseProjectFrontmatter(fm, folder);
    if (!parsed) return null;
    return { ...parsed, path: file.path, folder, streams: [] };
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
    };
  }
}
