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
