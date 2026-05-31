import { STREAM_STATUSES, StreamStatus } from "@/settings";

/**
 * Data model for the project → stream hierarchy. Entities live in the vault as
 * Markdown notes with YAML frontmatter (see `docs/stream-format.md`); the types
 * here describe the parsed shape, and the pure parsers below turn a raw
 * frontmatter record (as returned by `app.metadataCache`) into typed entities.
 */

/** Frontmatter of a project note (`<PROJECT_NAME>/<PROJECT_NAME>.md`). */
export interface ProjectFrontmatter {
  type: "project";
  /** Human-readable project name; streams reference it via their `project`. */
  name: string;
}

/** Frontmatter of a stream note (see `docs/stream-format.md`). */
export interface StreamFrontmatter {
  title: string;
  /** Parent project name (matches a project's `name`). */
  project: string;
  status: StreamStatus;
  /**
   * `YYYY-MM-DDTHH:mm:ss` (local). Its date part fixes the `Streams/<YYYY>/<MM>/`
   * layout and never changes.
   */
  created: string;
  /** `YYYY-MM-DDTHH:mm:ss` (local); last status/log change. */
  updated: string;
  /** Planning period, e.g. `2026S2`. Logical grouping, not a folder. */
  period?: string;
}

/** A parsed project together with the streams attached to it. */
export interface Project extends ProjectFrontmatter {
  /** Vault path of the project note. */
  path: string;
  /** Path-safe folder name under the root folder. */
  folder: string;
  streams: Stream[];
}

/** A parsed stream, including the `<YYYY>/<MM>` taken from its vault location. */
export interface Stream extends StreamFrontmatter {
  /** Vault path of the stream note. */
  path: string;
  /** Path-safe folder name of the stream. */
  folder: string;
  /** Year segment of the `Streams/<YYYY>/<MM>/` layout. */
  year: string;
  /** Month segment (zero-padded) of the `Streams/<YYYY>/<MM>/` layout. */
  month: string;
}

/** The full hierarchy returned by the repository. */
export interface ProjectsTree {
  projects: Project[];
  /** Streams whose `project` matches no known project. */
  orphanStreams: Stream[];
}

/** Raw frontmatter as exposed by Obsidian's metadata cache. */
export type RawFrontmatter = Record<string, unknown>;

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isStreamStatus(value: unknown): value is StreamStatus {
  return typeof value === "string" && (STREAM_STATUSES as readonly string[]).includes(value);
}

/**
 * Parses project frontmatter. Returns `null` when the record is not a project
 * note (missing/incorrect `type` or no usable `name`).
 *
 * @param fm Raw frontmatter record.
 * @param fallbackName Name to use when `name` is absent (e.g. the file basename).
 */
export function parseProjectFrontmatter(
  fm: RawFrontmatter | undefined,
  fallbackName?: string,
): ProjectFrontmatter | null {
  if (!fm || fm.type !== "project") return null;
  const name = asTrimmedString(fm.name) ?? asTrimmedString(fallbackName);
  if (!name) return null;
  return { type: "project", name };
}

/**
 * Parses stream frontmatter. Returns `null` when the required fields
 * (`title`, `project`, valid `status`, `created`, `updated`) are missing.
 */
export function parseStreamFrontmatter(fm: RawFrontmatter | undefined): StreamFrontmatter | null {
  if (!fm) return null;

  const title = asTrimmedString(fm.title);
  const project = asTrimmedString(fm.project);
  const created = asTrimmedString(fm.created);
  const updated = asTrimmedString(fm.updated);

  if (!title || !project || !isStreamStatus(fm.status) || !created || !updated) {
    return null;
  }

  return {
    title,
    project,
    status: fm.status,
    created,
    updated,
    period: asTrimmedString(fm.period),
  };
}

/**
 * Renders a YAML scalar. Quotes (and escapes) the value when it could be
 * misread as YAML — otherwise leaves it bare for readability.
 */
function yamlScalar(value: string): string {
  if (/^[\w .\-/]+$/.test(value) && !/^\s|\s$/.test(value)) {
    return value;
  }
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Serializes a project note: `type`/`name` frontmatter only. */
export function serializeProjectNote(name: string): string {
  return ["---", "type: project", `name: ${yamlScalar(name)}`, "---", ""].join("\n");
}

// Body section headings of a stream note, in the canonical order (see
// `docs/stream-format.md`). Created empty as a ready-to-fill skeleton.
const STREAM_SECTIONS = [
  "Цель",
  "DoD",
  "Описание",
  "Ссылки",
  "Инциденты",
  "ToDo",
  "Логи",
  "Итоги",
] as const;

/** Matches the `## Логи` change-log heading (the only allowed spelling). */
const LOG_HEADING = /^##\s+Логи\s*$/;

/**
 * Appends a dated entry to the `## Логи` section of a stream note body, keeping
 * the canonical format (a timestamp line, the text below it, a blank line
 * between entries — see `docs/stream-format.md`). Entries are added at the end
 * of the section, preserving chronological order. When the section is absent it
 * is created at the end of the note. The result always ends with a newline.
 */
export function appendLogEntry(content: string, timestamp: string, text: string): string {
  const entry = [timestamp, ...text.trim().split("\n").map((line) => line.trimEnd())].join("\n");
  const lines = content.split("\n");
  const headingIdx = lines.findIndex((line) => LOG_HEADING.test(line));

  if (headingIdx === -1) {
    const base = content.replace(/\s+$/, "");
    return `${base}\n\n## Логи\n\n${entry}\n`;
  }

  // The section runs until the next heading of any level, or end of file.
  let end = lines.length;
  for (let i = headingIdx + 1; i < lines.length; i++) {
    if (/^#{1,6}\s/.test(lines[i])) {
      end = i;
      break;
    }
  }

  const body = lines.slice(headingIdx + 1, end);
  while (body.length && body[0].trim() === "") body.shift();
  while (body.length && body[body.length - 1].trim() === "") body.pop();

  const section = body.length ? [...body, "", entry] : [entry];
  const after = lines.slice(end);
  const rebuilt = [...lines.slice(0, headingIdx + 1), "", ...section];
  if (after.length) rebuilt.push("", ...after);

  const result = rebuilt.join("\n");
  return result.endsWith("\n") ? result : `${result}\n`;
}

/**
 * Replaces the `updated:` value inside a note's leading YAML frontmatter,
 * preserving the line count (so positions computed elsewhere stay valid). Leaves
 * the content untouched when there is no frontmatter or no `updated` field.
 */
function setUpdatedFrontmatter(content: string, value: string): string {
  if (!/^---\r?\n/.test(content)) return content;
  const lines = content.split("\n");
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      close = i;
      break;
    }
  }
  if (close === -1) return content;
  for (let i = 1; i < close; i++) {
    if (/^updated\s*:/.test(lines[i])) {
      lines[i] = `updated: ${value}`;
      return lines.join("\n");
    }
  }
  return content;
}

/**
 * Prepares a stream note for typing a fresh change-log entry: appends a new,
 * empty entry (a `timestamp` line with a blank body line below it) to the
 * `## Логи` section and bumps `updated`, then reports the line of that blank
 * body line so the caller can place the cursor there. Reuses
 * {@link appendLogEntry} for the section handling — the new entry is always the
 * last one, so its timestamp line is located from the section's end.
 */
export function insertEmptyLogEntry(
  content: string,
  timestamp: string,
  updated: string,
): { content: string; cursorLine: number } {
  const next = appendLogEntry(setUpdatedFrontmatter(content, updated), timestamp, "");
  const lines = next.split("\n");

  const headingIdx = lines.findIndex((line) => LOG_HEADING.test(line));
  let end = lines.length;
  for (let i = headingIdx + 1; i < lines.length; i++) {
    if (/^#{1,6}\s/.test(lines[i])) {
      end = i;
      break;
    }
  }

  // The just-appended entry is the section's last one; its timestamp line is the
  // last line in the section equal to `timestamp`, and the cursor goes below it.
  let timestampLine = headingIdx + 1;
  for (let i = headingIdx + 1; i < end; i++) {
    if (lines[i] === timestamp) timestampLine = i;
  }

  return { content: next, cursorLine: timestampLine + 1 };
}

/** Serializes a stream note from frontmatter plus the empty section skeleton. */
export function serializeStreamNote(fm: StreamFrontmatter): string {
  const front = [
    "---",
    `title: ${yamlScalar(fm.title)}`,
    `project: ${yamlScalar(fm.project)}`,
    `status: ${fm.status}`,
    `created: ${fm.created}`,
    `updated: ${fm.updated}`,
    `period:${fm.period ? ` ${yamlScalar(fm.period)}` : ""}`,
    "---",
  ];
  const body = STREAM_SECTIONS.map((heading) => `## ${heading}`);
  return [...front, ...body, ""].join("\n");
}
