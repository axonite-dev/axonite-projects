/**
 * Pure helpers that interpret the on-disk layout under the root folder:
 *
 * ```
 * <root>/<PROJECT>/<PROJECT>.md
 * <root>/<PROJECT>/Streams/<YYYY>/<MM>/<STREAM>/<STREAM>.md
 * ```
 *
 * Paths passed in are relative to the root folder (the root prefix removed).
 */

export type EntityLayout =
  | { kind: "project"; projectFolder: string }
  | { kind: "stream"; projectFolder: string; year: string; month: string; streamFolder: string }
  | { kind: "other" };

const YEAR = /^\d{4}$/;
const MONTH = /^\d{2}$/;

/** `true` when `base` is the note file (`<base>.md`) named after `folder`. */
function isFolderNote(folder: string, fileName: string): boolean {
  return fileName === `${folder}.md`;
}

/**
 * Classifies a root-relative note path as a project note, a stream note, or
 * neither. Returns `{ kind: "other" }` for anything outside the layout.
 */
export function classifyEntityPath(rootRelativePath: string): EntityLayout {
  const segments = rootRelativePath.split("/");

  // <PROJECT>/<PROJECT>.md
  if (segments.length === 2 && isFolderNote(segments[0], segments[1])) {
    return { kind: "project", projectFolder: segments[0] };
  }

  // <PROJECT>/Streams/<YYYY>/<MM>/<STREAM>/<STREAM>.md
  if (
    segments.length === 6 &&
    segments[1] === "Streams" &&
    YEAR.test(segments[2]) &&
    MONTH.test(segments[3]) &&
    isFolderNote(segments[4], segments[5])
  ) {
    return {
      kind: "stream",
      projectFolder: segments[0],
      year: segments[2],
      month: segments[3],
      streamFolder: segments[4],
    };
  }

  return { kind: "other" };
}

/** Strips the `<root>/` prefix from a vault path, or `null` if not under root. */
export function toRootRelative(rootFolder: string, vaultPath: string): string | null {
  const prefix = `${rootFolder}/`;
  return vaultPath.startsWith(prefix) ? vaultPath.slice(prefix.length) : null;
}

/** The project folder a root-relative path belongs to, or `null` if outside any. */
export function projectFolderOf(rootRelativePath: string): string | null {
  const first = rootRelativePath.split("/")[0];
  return first.length > 0 ? first : null;
}

// Characters Obsidian forbids in note titles / unsafe in filesystem paths.
const UNSAFE_NAME_CHARS = /[\\/:*?"<>|#^[\]]/g;

/**
 * Turns a human-readable name into a path-safe folder/file name: drops unsafe
 * characters, collapses whitespace, and trims surrounding dots/spaces. Returns
 * an empty string when nothing usable remains.
 */
export function sanitizePathName(name: string): string {
  return name
    .replace(UNSAFE_NAME_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .trim();
}

/** A folder and its folder-note path, named after `folder`. */
export interface FolderNote {
  folder: string;
  notePath: string;
}

/** `<root>/<folder>/` and its `<folder>.md` note. */
export function buildProjectPaths(root: string, folder: string): FolderNote {
  const dir = `${root}/${folder}`;
  return { folder: dir, notePath: `${dir}/${folder}.md` };
}

/** `<root>/<project>/Streams/<YYYY>/<MM>/<stream>/` and its `<stream>.md` note. */
export function buildStreamPaths(
  root: string,
  projectFolder: string,
  year: string,
  month: string,
  streamFolder: string,
): FolderNote {
  const dir = `${root}/${projectFolder}/Streams/${year}/${month}/${streamFolder}`;
  return { folder: dir, notePath: `${dir}/${streamFolder}.md` };
}
