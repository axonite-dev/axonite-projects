/**
 * Pure helpers that interpret the on-disk layout under the root folder:
 *
 * ```
 * <root>/<PROJECT>/<PROJECT>.md
 * <root>/<PROJECT>/Streams/<YYYY>/<MM>/<STREAM>/<STREAM>.md
 * <root>/<PROJECT>/Streams/<YYYY>/<MM>/<PARENT>/Substreams/<STREAM>.md
 * <root>/<PROJECT>/Streams/<YYYY>/<MM>/<STREAM>/Tasks/<TASK>.md
 * <root>/<PROJECT>/Teams/<TEAM>/<TEAM>.md
 * <root>/<PROJECT>/Teams/<TEAM>/Sprints/<YYYY>/<SPRINT>.md
 * <root>/<PROJECT>/Persons/<PERSON>/<PERSON>.md
 * <root>/<PROJECT>/Persons/<PERSON>/Absences/<YYYY>/<ABSENCE>.md
 * <root>/<PROJECT>/Periods/<TRACK>/<TRACK>.md
 * <root>/<PROJECT>/Periods/<TRACK>/<YYYY>/<PERIOD>.md
 * ```
 *
 * The third form is a substream created from the Gantt: a flat note (no folder of its
 * own) under the parent stream's folder, sharing the parent's `<YYYY>/<MM>`. It is a
 * stream like any other — the nesting itself is the `parent` frontmatter, not the path.
 *
 * Paths passed in are relative to the root folder (the root prefix removed).
 */

export type EntityLayout =
  | { kind: "project"; projectFolder: string }
  | {
      kind: "stream";
      projectFolder: string;
      year: string;
      month: string;
      /** The stream's own folder name, or its note basename for a substream. */
      streamFolder: string;
      /** Folder name of the parent stream when the note is a substream (third form). */
      parentFolder?: string;
    }
  | {
      kind: "task";
      projectFolder: string;
      year: string;
      month: string;
      /** Folder name of the (top-level) stream the task belongs to. */
      streamFolder: string;
    }
  | { kind: "team"; projectFolder: string; teamFolder: string }
  | { kind: "sprint"; projectFolder: string; teamFolder: string; year: string }
  | { kind: "person"; projectFolder: string; personFolder: string }
  | { kind: "absence"; projectFolder: string; personFolder: string; year: string }
  | { kind: "periodTrack"; projectFolder: string; trackFolder: string }
  | { kind: "period"; projectFolder: string; trackFolder: string; year: string }
  | { kind: "other" };

const YEAR = /^\d{4}$/;
const MONTH = /^\d{2}$/;

/** Folder inside a stream's folder that holds the substreams created from the Gantt. */
export const SUBSTREAMS_DIR = "Substreams";

/** Folder inside a top-level stream's folder that holds its task notes. */
export const TASKS_DIR = "Tasks";

/** Folder of a project that holds its teams, next to `Streams/`. */
export const TEAMS_DIR = "Teams";

/** Folder inside a team's folder that holds its sprint notes, by year. */
export const SPRINTS_DIR = "Sprints";

/** Folder of a project that holds its persons, next to `Teams/`. */
export const PERSONS_DIR = "Persons";

/** Folder inside a person's folder that holds their absence notes, by year. */
export const ABSENCES_DIR = "Absences";

/** Folder of a project that holds its period tracks (суперспринты, …), next to `Teams/`. */
export const PERIODS_DIR = "Periods";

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

  // <PROJECT>/Streams/<YYYY>/<MM>/<PARENT>/Substreams/<STREAM>.md
  if (
    segments.length === 7 &&
    segments[1] === "Streams" &&
    YEAR.test(segments[2]) &&
    MONTH.test(segments[3]) &&
    segments[4].length > 0 &&
    segments[5] === SUBSTREAMS_DIR &&
    /\.md$/.test(segments[6]) &&
    segments[6].length > 3
  ) {
    return {
      kind: "stream",
      projectFolder: segments[0],
      year: segments[2],
      month: segments[3],
      streamFolder: segments[6].slice(0, -3),
      parentFolder: segments[4],
    };
  }

  // <PROJECT>/Streams/<YYYY>/<MM>/<STREAM>/Tasks/<TASK>.md
  if (
    segments.length === 7 &&
    segments[1] === "Streams" &&
    YEAR.test(segments[2]) &&
    MONTH.test(segments[3]) &&
    segments[4].length > 0 &&
    segments[5] === TASKS_DIR &&
    /\.md$/.test(segments[6]) &&
    segments[6].length > 3
  ) {
    return {
      kind: "task",
      projectFolder: segments[0],
      year: segments[2],
      month: segments[3],
      streamFolder: segments[4],
    };
  }

  // <PROJECT>/Teams/<TEAM>/<TEAM>.md
  if (
    segments.length === 4 &&
    segments[1] === TEAMS_DIR &&
    isFolderNote(segments[2], segments[3])
  ) {
    return { kind: "team", projectFolder: segments[0], teamFolder: segments[2] };
  }

  // <PROJECT>/Teams/<TEAM>/Sprints/<YYYY>/<SPRINT>.md
  if (
    segments.length === 6 &&
    segments[1] === TEAMS_DIR &&
    segments[2].length > 0 &&
    segments[3] === SPRINTS_DIR &&
    YEAR.test(segments[4]) &&
    /\.md$/.test(segments[5]) &&
    segments[5].length > 3
  ) {
    return {
      kind: "sprint",
      projectFolder: segments[0],
      teamFolder: segments[2],
      year: segments[4],
    };
  }

  // <PROJECT>/Persons/<PERSON>/<PERSON>.md
  if (
    segments.length === 4 &&
    segments[1] === PERSONS_DIR &&
    isFolderNote(segments[2], segments[3])
  ) {
    return { kind: "person", projectFolder: segments[0], personFolder: segments[2] };
  }

  // <PROJECT>/Persons/<PERSON>/Absences/<YYYY>/<ABSENCE>.md
  if (
    segments.length === 6 &&
    segments[1] === PERSONS_DIR &&
    segments[2].length > 0 &&
    segments[3] === ABSENCES_DIR &&
    YEAR.test(segments[4]) &&
    /\.md$/.test(segments[5]) &&
    segments[5].length > 3
  ) {
    return {
      kind: "absence",
      projectFolder: segments[0],
      personFolder: segments[2],
      year: segments[4],
    };
  }

  // <PROJECT>/Periods/<TRACK>/<TRACK>.md
  if (
    segments.length === 4 &&
    segments[1] === PERIODS_DIR &&
    isFolderNote(segments[2], segments[3])
  ) {
    return { kind: "periodTrack", projectFolder: segments[0], trackFolder: segments[2] };
  }

  // <PROJECT>/Periods/<TRACK>/<YYYY>/<PERIOD>.md
  if (
    segments.length === 5 &&
    segments[1] === PERIODS_DIR &&
    segments[2].length > 0 &&
    YEAR.test(segments[3]) &&
    /\.md$/.test(segments[4]) &&
    segments[4].length > 3
  ) {
    return {
      kind: "period",
      projectFolder: segments[0],
      trackFolder: segments[2],
      year: segments[3],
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

/**
 * `<root>/<project>/Streams/<YYYY>/<MM>/<parent>/Substreams/` and the flat `<name>.md`
 * note of a substream in it (the folder is shared by the parent's substreams).
 */
export function buildSubstreamPath(
  root: string,
  projectFolder: string,
  year: string,
  month: string,
  parentFolder: string,
  name: string,
): FolderNote {
  const dir = `${root}/${projectFolder}/Streams/${year}/${month}/${parentFolder}/${SUBSTREAMS_DIR}`;
  return { folder: dir, notePath: `${dir}/${name}.md` };
}

/** The `Tasks/` folder of the top-level stream whose folder is `streamDir`, and the flat `<name>.md` task note in it. */
export function buildTaskPath(streamDir: string, name: string): FolderNote {
  const dir = `${streamDir}/${TASKS_DIR}`;
  return { folder: dir, notePath: `${dir}/${name}.md` };
}

/** `<root>/<project>/Teams/<team>/` and its `<team>.md` note. */
export function buildTeamPaths(
  root: string,
  projectFolder: string,
  teamFolder: string,
): FolderNote {
  const dir = `${root}/${projectFolder}/${TEAMS_DIR}/${teamFolder}`;
  return { folder: dir, notePath: `${dir}/${teamFolder}.md` };
}

/** `<root>/<project>/Teams/<team>/Sprints/<YYYY>/` and the flat `<name>.md` sprint note in it. */
export function buildSprintPath(
  root: string,
  projectFolder: string,
  teamFolder: string,
  year: string,
  name: string,
): FolderNote {
  const dir = `${root}/${projectFolder}/${TEAMS_DIR}/${teamFolder}/${SPRINTS_DIR}/${year}`;
  return { folder: dir, notePath: `${dir}/${name}.md` };
}

/** `<root>/<project>/Persons/<person>/` and its `<person>.md` note. */
export function buildPersonPaths(
  root: string,
  projectFolder: string,
  personFolder: string,
): FolderNote {
  const dir = `${root}/${projectFolder}/${PERSONS_DIR}/${personFolder}`;
  return { folder: dir, notePath: `${dir}/${personFolder}.md` };
}

/** `<root>/<project>/Persons/<person>/Absences/<YYYY>/` and the flat `<name>.md` absence note in it. */
export function buildAbsencePath(
  root: string,
  projectFolder: string,
  personFolder: string,
  year: string,
  name: string,
): FolderNote {
  const dir = `${root}/${projectFolder}/${PERSONS_DIR}/${personFolder}/${ABSENCES_DIR}/${year}`;
  return { folder: dir, notePath: `${dir}/${name}.md` };
}

/** `<root>/<project>/Periods/<track>/` and its `<track>.md` note. */
export function buildPeriodTrackPaths(
  root: string,
  projectFolder: string,
  trackFolder: string,
): FolderNote {
  const dir = `${root}/${projectFolder}/${PERIODS_DIR}/${trackFolder}`;
  return { folder: dir, notePath: `${dir}/${trackFolder}.md` };
}

/** `<root>/<project>/Periods/<track>/<YYYY>/` and the flat `<name>.md` period note in it. */
export function buildPeriodPath(
  root: string,
  projectFolder: string,
  trackFolder: string,
  year: string,
  name: string,
): FolderNote {
  const dir = `${root}/${projectFolder}/${PERIODS_DIR}/${trackFolder}/${year}`;
  return { folder: dir, notePath: `${dir}/${name}.md` };
}
