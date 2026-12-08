import {
  DEFAULT_STREAM_PRIORITY,
  STREAM_PRIORITIES,
  STREAM_STATUSES,
  StreamPriority,
  StreamStatus,
} from "@/settings";
import { parseWorkCalendar, WorkCalendar } from "@/calendar";
import type { Team } from "@/teams";
import type { Person } from "@/persons";
import type { PeriodTrack } from "@/periods";

/**
 * Data model for the project → stream hierarchy. Entities live in the vault as
 * Markdown notes with YAML frontmatter (see `docs/stream-format.md`); the types
 * here describe the parsed shape, and the pure parsers below turn a raw
 * frontmatter record (as returned by `app.metadataCache`) into typed entities.
 */

/**
 * A stream kind a project offers, parsed from its note's `kinds:` frontmatter.
 * `key` is the opaque, stable id a stream stores in its `kind` field (generated
 * once, never changes — so renaming a kind's label leaves streams pointing at it).
 * `color` is the palette color *name* (see `KIND_PALETTE`); the view layer resolves
 * it to a CSS value via `resolveKindColor`.
 */
export interface KindDef {
  /** Stable key referenced by a stream's `kind` field. */
  key: string;
  /** Human-readable label (tooltip); may be empty. */
  label: string;
  /** Palette color name (e.g. `blue`); empty/unknown renders as the faint default. */
  color: string;
  /** Lucide icon id (absence kinds only, see `ABSENCE_KIND_ICONS`); absent means no icon. */
  icon?: string;
}

/** A fresh, unique kind key not colliding with `existingKeys`. */
export function generateKindKey(existingKeys: readonly string[]): string {
  const used = new Set(existingKeys);
  let key: string;
  do {
    key = `kind-${Math.random().toString(36).slice(2, 8)}`;
  } while (used.has(key));
  return key;
}

/** Frontmatter of a project note (`<PROJECT_NAME>/<PROJECT_NAME>.md`). */
export interface ProjectFrontmatter {
  type: "project";
  /** Human-readable project name; streams reference it via their `project`. */
  name: string;
  /**
   * Stream kinds this project offers (its own classification axis). Always an
   * array in the parsed shape — empty when the note declares no `kinds:`.
   */
  kinds: KindDef[];
  /**
   * Absence kinds (отпуск, больничный, …) of the project's persons, from the note's
   * `absence_kinds:` frontmatter — same shape as {@link kinds}, empty when absent.
   */
  absenceKinds: KindDef[];
  /**
   * Stream types (Разработка, Тестирование, Запуск, …) — what work a stream or a
   * substream is, drawn as an icon on its bar — from the note's `stream_types:`, same
   * shape as {@link kinds} with an `icon` and no colour. A note without the field gets
   * {@link DEFAULT_STREAM_TYPES}; an empty list there means none.
   */
  streamTypes: KindDef[];
  /**
   * The project's work calendar — everyone's holidays (`holidays:`) and moved
   * workdays (`working_days:`) on top of the Monday-to-Friday week, see `calendar.ts`.
   */
  calendar: WorkCalendar;
}

/** Frontmatter of a stream note (see `docs/stream-format.md`). */
export interface StreamFrontmatter {
  title: string;
  /** Parent project name (matches a project's `name`). */
  project: string;
  status: StreamStatus;
  /**
   * Priority axis (orthogonal to `status`). Always defined in the parsed shape:
   * a note with no (valid) `priority` field resolves to {@link DEFAULT_STREAM_PRIORITY}.
   */
  priority: StreamPriority;
  /**
   * `YYYY-MM-DDTHH:mm:ss` (local). Its date part fixes the `Streams/<YYYY>/<MM>/`
   * layout and never changes.
   */
  created: string;
  /** `YYYY-MM-DDTHH:mm:ss` (local); last status/log change. */
  updated: string;
  /** Planning period, e.g. `2026S2`. Logical grouping, not a folder. */
  period?: string;
  /**
   * Kind key (вид/категория), referencing a {@link KindDef} declared by the
   * parent project. Optional — a stream without it shows a neutral grey stripe.
   * Stored as the raw key; the label/color are resolved against the project.
   */
  kind?: string;
  /**
   * Type key (`stream_type`: Разработка, Тестирование, …), referencing a stream type
   * of the parent project ({@link ProjectFrontmatter.streamTypes}). Optional.
   */
  streamType?: string;
  /**
   * Planned start date, `YYYY-MM-DD` (a calendar day, no time). Optional; together
   * with `end` it places the stream on the project's Gantt page. Absent (or
   * malformed) means "not scheduled" — the Gantt lists the stream without a bar.
   */
  start?: string;
  /** Planned end date, `YYYY-MM-DD`, inclusive. Optional (see `start`). */
  end?: string;
  /**
   * The stream this one is nested under, as the raw **linkpath** of the `parent`
   * frontmatter wikilink (`[[STREAM_NAME]]`, `[[path/STREAM_NAME|Title]]`) with the
   * alias stripped and the path kept — the repository resolves it the way Obsidian
   * resolves a link written in this note (see `Stream.parentPath`). Absent for a
   * top-level stream. The Gantt keeps the hierarchy exactly one level deep, whatever
   * the notes say (see `buildGanttTree`).
   */
  parent?: string;
  /**
   * Streams this one depends on (finish-to-start: it may start only after they
   * end), as the raw **linkpaths** of the `depends_on` frontmatter wikilinks with the
   * alias stripped and the path kept (see `parent`). Always an array in the parsed
   * shape; empty when absent. Resolved by the repository (see `Stream.dependsOnPaths`).
   */
  dependsOn: string[];
  /**
   * Who is responsible for the stream, as the raw **linkpath** of the `owner`
   * frontmatter wikilink to a person note of the project (see `parent`). Absent when
   * nobody is. Resolved by the repository (see `Stream.ownerPath`).
   */
  owner?: string;
  /**
   * `performers`: who may do the stream's work, as raw linkpaths of wikilinks to person
   * notes of the project (see `parent`). Empty — anybody. Resolved by the repository
   * (see `Stream.performerPaths`); used by the sprint planning (see `sprintPlan.ts`).
   */
  performers: string[];
  /**
   * `burndown_plan`: the substream whose `start` / `end` the burndown's plan follows
   * (the development stage, say), as the raw **linkpath** of the wikilink (see
   * `parent`). Absent — the stream's own dates. Resolved by the repository (see
   * `Stream.burndownPlanPath`).
   */
  burndownPlan?: string;
  /** `tracker`: the tracker the stream's tasks come from (`jira`); one stream, one tracker. */
  tracker?: string;
  /** `tracker_parent`: the container of the stream's tasks in the tracker — Jira's epic key. */
  trackerParent?: string;
}

/** A parsed project together with the streams attached to it. */
export interface Project extends ProjectFrontmatter {
  /** Vault path of the project note. */
  path: string;
  /** Path-safe folder name under the root folder. */
  folder: string;
  streams: Stream[];
  /** The project's teams (`Teams/` next to `Streams/`), by title, each with its sprints. */
  teams: Team[];
  /** The project's persons (`Persons/` next to `Teams/`), by title, each with their absences. */
  persons: Person[];
  /** The project's period tracks (`Periods/`, суперспринты, …), by title, each with its periods. */
  periodTracks: PeriodTrack[];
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
  /**
   * Vault path of the stream the `parent` link resolves to — a stream note of the
   * same project other than this one — or `null`. Filled by the repository, which
   * resolves the link from this note like Obsidian would, so a duplicate basename
   * under another parent is no ambiguity.
   */
  parentPath: string | null;
  /**
   * Vault paths the `depends_on` links resolve to (same rules as `parentPath`),
   * without duplicates. Filled by the repository.
   */
  dependsOnPaths: string[];
  /**
   * The raw `depends_on` entries that resolved to nothing usable (a typo, a deleted
   * stream, a note outside the project). Kept so a rewrite of the list preserves
   * them for the user to fix by hand.
   */
  danglingDependsOn: string[];
  /**
   * Vault path of the person note the `owner` link resolves to — a person of the same
   * project — or `null`. Filled by the repository.
   */
  ownerPath: string | null;
  /** Vault paths of the person notes `performers` resolves to (persons of the project). */
  performerPaths: string[];
  /**
   * Vault path of the substream `burndown_plan` resolves to — a stream whose `parent`
   * is this one — or `null` (the plan follows the stream's own dates). Filled by the
   * repository.
   */
  burndownPlanPath: string | null;
}

/** The full hierarchy returned by the repository. */
export interface ProjectsTree {
  projects: Project[];
  /** Streams whose `project` matches no known project. */
  orphanStreams: Stream[];
}

/** A single change-log entry of a stream note: a timestamp line plus its body text. */
export interface LogEntry {
  /** `YYYY-MM-DD HH:mm` local timestamp, without the system marker. */
  timestamp: string;
  /** Entry body — the lines under the timestamp, trimmed (empty for a placeholder). */
  text: string;
  /**
   * `true` for an entry carrying the legacy {@link SYSTEM_LOG_MARKER} gear after
   * its timestamp. Kept for entries written before events gained their own emoji
   * prefixes; nothing sets it on new entries.
   */
  system?: boolean;
}

/** Self-contained reference to a stream note, carried by log events (Task 8). */
export interface StreamRef {
  /** Parent project name (frontmatter `project`). */
  project: string;
  /** Stream title (frontmatter `title`). */
  title: string;
  /** Vault path of the stream note. */
  path: string;
}

/** Raw frontmatter as exposed by Obsidian's metadata cache. */
export type RawFrontmatter = Record<string, unknown>;

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Coerces a raw frontmatter date to `YYYY-MM-DD`, or `undefined` when it is not a
 * usable calendar day. Accepts a string opening with the date (a `YYYY-MM-DDTHH:mm`
 * value is cut to its day) and a `Date` (in case the YAML layer ever hands one over).
 */
/**
 * Normalizes a frontmatter date value to `YYYY-MM-DD`: a `Date` (YAML parsers may
 * turn an unquoted date into one) or a string opening with the date. `undefined`
 * for anything else.
 */
export function asIsoDate(value: unknown): string | undefined {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const pad = (n: number): string => n.toString().padStart(2, "0");
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  const text = asTrimmedString(value);
  const match = text ? /^(\d{4}-\d{2}-\d{2})(?:[T ]|$)/.exec(text) : null;
  return match ? match[1] : undefined;
}

/**
 * A finite number from frontmatter: a number, or a numeric string (a decimal comma
 * allowed); `undefined` for anything else.
 */
export function asNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const number = Number(value.trim().replace(",", "."));
  return Number.isFinite(number) ? number : undefined;
}

/**
 * A share 0…1 from frontmatter: a number or a numeric string, or a percentage
 * («50%»); clamped into the range. `undefined` for anything else.
 */
export function asShare(value: unknown): number | undefined {
  const text = typeof value === "string" ? value.trim() : undefined;
  const percent = text?.endsWith("%") ? asNumber(text.slice(0, -1)) : undefined;
  const share = percent !== undefined ? percent / 100 : asNumber(value);
  return share === undefined ? undefined : Math.min(Math.max(share, 0), 1);
}

function isStreamStatus(value: unknown): value is StreamStatus {
  return typeof value === "string" && (STREAM_STATUSES as readonly string[]).includes(value);
}

/**
 * Resolves a raw `priority` frontmatter value to a {@link StreamPriority},
 * falling back to {@link DEFAULT_STREAM_PRIORITY} when it is absent or not one of
 * the known keys — so legacy notes without the field read as the default.
 */
function parseStreamPriority(value: unknown): StreamPriority {
  return typeof value === "string" && (STREAM_PRIORITIES as readonly string[]).includes(value)
    ? (value as StreamPriority)
    : DEFAULT_STREAM_PRIORITY;
}

/**
 * Resolves a frontmatter note reference to the linked note's basename. The value
 * may be an Obsidian wikilink (`[[Note]]`, `[[path/Note|Alias]]`) or a bare name;
 * either way the alias, the folder path and a `.md` suffix are stripped. A bare
 * name is returned unchanged. Used for a stream's `project` only (matched by
 * {@link buildTree} against a project's name/folder); stream-to-stream links keep
 * their path — see {@link linkpathOf}.
 */
export function resolveNoteRef(value: string): string {
  const wikilink = /^\[\[(.+)\]\]$/.exec(value.trim());
  const inner = wikilink ? wikilink[1] : value;
  const target = inner.split("|")[0].split("/").pop() ?? inner;
  return target.replace(/\.md$/i, "").trim();
}

/**
 * The linkpath of a frontmatter note reference: the wikilink brackets, the display
 * alias (`|…`) and the subpath (`#heading`, `^block`) are stripped, the folder path
 * and any `.md` are **kept** — that is what Obsidian's own link resolution takes
 * (`metadataCache.getFirstLinkpathDest`), so a path-qualified link to one of two
 * same-named notes stays unambiguous. A bare name is returned unchanged.
 */
export function linkpathOf(value: string): string {
  const wikilink = /^\[\[(.+)\]\]$/.exec(value.trim());
  const inner = wikilink ? wikilink[1] : value;
  return inner.split("|")[0].split("#")[0].trim();
}

/**
 * Parses a stream's `depends_on:` frontmatter into raw linkpaths (see
 * {@link linkpathOf}). Accepts a list or a single scalar; anything that is not a
 * non-empty string is skipped and duplicates are dropped, so a hand-edited list
 * degrades gracefully. A missing field reads as "no dependencies".
 */
export function parseDependsOn(value: unknown): string[] {
  const items = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  const names: string[] = [];
  for (const item of items) {
    const text = asTrimmedString(item);
    if (!text) continue;
    const name = linkpathOf(text);
    if (name.length > 0 && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Parses a stream's `parent:` frontmatter into a raw linkpath (see
 * {@link linkpathOf}). A stream has at most one parent, so a scalar is the expected
 * shape; a hand-edited list degrades to its first usable entry rather than being
 * thrown away. Anything else — a missing field, an empty string — reads as
 * "top-level".
 */
function parseParent(value: unknown): string | undefined {
  const items = Array.isArray(value) ? value : [value];
  for (const item of items) {
    const text = asTrimmedString(item);
    if (!text) continue;
    const name = linkpathOf(text);
    if (name.length > 0) return name;
  }
  return undefined;
}

/**
 * Builds the wikilink stored in a `parent` / `depends_on` entry. `linktext` is what
 * `metadataCache.fileToLinktext` returns for the target note — the shortest text that
 * resolves to it unambiguously from the writing note, so two streams sharing a
 * basename get path-qualified links. When the human-readable `title` differs from
 * it, the title is kept as the link's display alias.
 */
export function streamWikilink(linktext: string, title: string): string {
  return linktext === title ? `[[${linktext}]]` : `[[${linktext}|${title}]]`;
}

/** Basename of a note's vault path: the file name without its folder and `.md`. */
export function noteBasename(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

/**
 * Builds the wikilink stored in a stream's `project` frontmatter, pointing at the
 * project's folder note (basename = `folder`). When the human-readable `name`
 * differs from the path-safe `folder`, it is kept as the link's display alias.
 */
export function projectWikilink(folder: string, name: string): string {
  return folder === name ? `[[${folder}]]` : `[[${folder}|${name}]]`;
}

/**
 * Parses a project's `kinds:` frontmatter into {@link KindDef}s. Accepts a list of
 * `{ key, label?, color? }` records; entries without a usable `key` are skipped,
 * `label`/`color` default to empty strings, and `color` is kept as the raw palette
 * *name* (resolved to CSS only at the view layer). A non-array value yields an empty
 * list, so a note without (or with a malformed) `kinds:` reads as "no kinds".
 */
export function parseProjectKinds(value: unknown): KindDef[] {
  if (!Array.isArray(value)) return [];
  const kinds: KindDef[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as RawFrontmatter;
    const key = asTrimmedString(record.key);
    if (!key) continue;
    const icon = asTrimmedString(record.icon);
    kinds.push({
      key,
      label: asTrimmedString(record.label) ?? "",
      color: asTrimmedString(record.color) ?? "",
      ...(icon === undefined ? {} : { icon }),
    });
  }
  return kinds;
}

/**
 * The stream types of a project whose note declares none (`stream_types:` absent): the
 * usual stages of delivery. The first edit in the manager writes them into the note.
 */
export const DEFAULT_STREAM_TYPES: readonly { key: string; label: string; icon: string }[] = [
  { key: "discovery", label: "Дискавери", icon: "search" },
  { key: "design", label: "Дизайн", icon: "pen-tool" },
  { key: "development", label: "Разработка", icon: "code" },
  { key: "testing", label: "Тестирование", icon: "flask-conical" },
  { key: "launch", label: "Запуск", icon: "rocket" },
];

/** A project's `stream_types:`, or {@link DEFAULT_STREAM_TYPES} when the note has no such list. */
export function parseStreamTypes(value: unknown): KindDef[] {
  if (!Array.isArray(value)) return DEFAULT_STREAM_TYPES.map((type) => ({ ...type, color: "" }));
  return parseProjectKinds(value);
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
  return {
    type: "project",
    name,
    kinds: parseProjectKinds(fm.kinds),
    absenceKinds: parseProjectKinds(fm.absence_kinds),
    streamTypes: parseStreamTypes(fm.stream_types),
    calendar: parseWorkCalendar(fm.holidays, fm.working_days),
  };
}

/**
 * Parses stream frontmatter. Returns `null` when the required fields
 * (`title`, `project`, valid `status`, `created`, `updated`) are missing.
 */
export function parseStreamFrontmatter(fm: RawFrontmatter | undefined): StreamFrontmatter | null {
  if (!fm) return null;

  const title = asTrimmedString(fm.title);
  const projectRaw = asTrimmedString(fm.project);
  const project = projectRaw ? resolveNoteRef(projectRaw) : undefined;
  const created = asTrimmedString(fm.created);
  const updated = asTrimmedString(fm.updated);
  const owner = asTrimmedString(fm.owner);
  const burndownPlan = asTrimmedString(fm.burndown_plan);

  if (!title || !project || !isStreamStatus(fm.status) || !created || !updated) {
    return null;
  }

  return {
    title,
    project,
    status: fm.status,
    priority: parseStreamPriority(fm.priority),
    created,
    updated,
    period: asTrimmedString(fm.period),
    kind: asTrimmedString(fm.kind),
    streamType: asTrimmedString(fm.stream_type),
    start: asIsoDate(fm.start),
    end: asIsoDate(fm.end),
    parent: parseParent(fm.parent),
    dependsOn: parseDependsOn(fm.depends_on),
    owner: owner === undefined ? undefined : linkpathOf(owner) || undefined,
    performers: parseDependsOn(fm.performers),
    burndownPlan: burndownPlan === undefined ? undefined : linkpathOf(burndownPlan) || undefined,
    tracker: asTrimmedString(fm.tracker)?.toLowerCase(),
    trackerParent: asTrimmedString(fm.tracker_parent),
  };
}

/**
 * Builds a self-contained {@link StreamRef} from a note's path and frontmatter,
 * or `null` when the frontmatter is not a valid stream. Used to stamp log events
 * with the stream they belong to.
 */
export function streamRefOf(path: string, fm: RawFrontmatter | undefined): StreamRef | null {
  const parsed = parseStreamFrontmatter(fm);
  return parsed ? { project: parsed.project, title: parsed.title, path } : null;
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
// `docs/stream-format.md`). This is the full set the "Добавить пункты" menu of
// the status panel can add; a new note starts with only
// {@link STREAM_INITIAL_SECTIONS}.
export const STREAM_SECTIONS = [
  "Цель",
  "DoD",
  "Описание",
  "Участники",
  "Ссылки",
  "Инциденты",
  "ToDo",
  "Логи",
  "Итоги",
] as const;

/** One of the canonical stream body sections ({@link STREAM_SECTIONS}). */
export type StreamSection = (typeof STREAM_SECTIONS)[number];

/**
 * The sections a freshly created stream note gets ({@link serializeStreamNote}):
 * only `## Описание` and `## ToDo`, as empty headings. Everything else in
 * {@link STREAM_SECTIONS} is added on demand via "Добавить пункты" in the status
 * panel, and `## Логи` is created by the first log entry (see
 * {@link appendLogEntry}) if it isn't there yet.
 */
export const STREAM_INITIAL_SECTIONS: readonly StreamSection[] = ["Описание", "ToDo"];

/**
 * Default body lines inserted beneath a section's heading when the section is
 * created — both in the initial skeleton ({@link serializeStreamNote}) and when
 * added later ({@link insertOneStreamSection}). Sections absent from this map are
 * created as a bare heading with no body. `Участники` gets an empty
 * Участник/Роль/Описание table, and `Ссылки` an empty Ссылка/Описание table,
 * ready to fill in.
 */
const STREAM_SECTION_BODIES: Partial<Record<StreamSection, readonly string[]>> = {
  Участники: ["| Участник | Роль | Описание |", "| --- | --- | --- |", "|  |  |  |"],
  Ссылки: ["| Ссылка | Описание |", "| --- | --- |", "|  |  |"],
};

/** Matches the `## <name>` heading line of a given stream section (exact name). */
function sectionHeadingRegex(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^##\\s+${escaped}\\s*$`);
}

/**
 * Returns the canonical {@link STREAM_SECTIONS} not yet present in `content` as a
 * `## <name>` heading, in canonical order. A section "exists" once its heading is
 * there (regardless of any body beneath it).
 */
export function missingStreamSections(content: string): StreamSection[] {
  const lines = content.split("\n");
  return STREAM_SECTIONS.filter(
    (name) => !lines.some((line) => sectionHeadingRegex(name).test(line)),
  );
}

/**
 * Line index (0-based) of the topmost heading among `sections` present in
 * `content`, or `-1` when none of them is present. Used to park the cursor on a
 * just-inserted section heading.
 */
export function firstStreamSectionLine(
  content: string,
  sections: readonly StreamSection[],
): number {
  const lines = content.split("\n");
  let result = -1;
  for (const name of sections) {
    const idx = lines.findIndex((line) => sectionHeadingRegex(name).test(line));
    if (idx !== -1 && (result === -1 || idx < result)) result = idx;
  }
  return result;
}

/** Line index of each present canonical section's heading, keyed by section. */
function streamSectionHeadingLines(lines: string[]): Map<StreamSection, number> {
  const map = new Map<StreamSection, number>();
  for (const name of STREAM_SECTIONS) {
    const idx = lines.findIndex((line) => sectionHeadingRegex(name).test(line));
    if (idx !== -1) map.set(name, idx);
  }
  return map;
}

/**
 * Inserts the missing `## <name>` heading for a single canonical section at its
 * place in the canonical order: right before the earliest-positioned existing
 * section that should follow it, or appended at the end when none does. The
 * heading is followed by the section's default body when it has one (see
 * {@link STREAM_SECTION_BODIES}), otherwise nothing — no blank lines. A no-op when
 * the heading is already present. The result always ends with a newline.
 */
function insertOneStreamSection(content: string, name: StreamSection): string {
  const lines = content.split("\n");
  if (lines.some((line) => sectionHeadingRegex(name).test(line))) return content;

  const targetIdx = STREAM_SECTIONS.indexOf(name);
  const present = streamSectionHeadingLines(lines);

  // Anchor: the existing section that should come after `name` and sits earliest
  // in the note — `name`'s heading goes right above it.
  let nextLine = -1;
  for (let i = targetIdx + 1; i < STREAM_SECTIONS.length; i++) {
    const line = present.get(STREAM_SECTIONS[i]);
    if (line !== undefined && (nextLine === -1 || line < nextLine)) nextLine = line;
  }

  const body = STREAM_SECTION_BODIES[name] ?? [];
  const block = [`## ${name}`, ...body];
  if (nextLine !== -1) {
    lines.splice(nextLine, 0, ...block);
  } else {
    while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
    lines.push(...block);
  }

  const result = lines.join("\n");
  return result.endsWith("\n") ? result : `${result}\n`;
}

/**
 * Adds the `## <name>` headings for `sections` (each a canonical
 * {@link StreamSection}) to a stream note body, each at its canonical position —
 * see {@link insertOneStreamSection}. Inserting in canonical order keeps the
 * relative ordering correct as each lands. Headings only: no blank lines or body.
 * The result always ends with a newline.
 */
export function insertStreamSections(content: string, sections: readonly StreamSection[]): string {
  let result = content;
  for (const name of STREAM_SECTIONS) {
    if (sections.includes(name)) result = insertOneStreamSection(result, name);
  }
  return result;
}

/**
 * The `[heading, end)` line range of section `name` in `lines` — the body runs up to
 * the next `#` / `##` heading outside a code fence — or `null` when it is absent.
 */
function streamSectionRange(
  lines: readonly string[],
  name: StreamSection,
): { heading: number; end: number } | null {
  const heading = lines.findIndex((line) => sectionHeadingRegex(name).test(line));
  if (heading === -1) return null;
  let fenced = false;
  for (let i = heading + 1; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fenced = !fenced;
    else if (!fenced && /^#{1,2}\s/.test(lines[i])) return { heading, end: i };
  }
  return { heading, end: lines.length };
}

/** The trimmed text of section `name` of a stream note; `null` when the note has no such heading. */
export function readStreamSection(content: string, name: StreamSection): string | null {
  const lines = content.split("\n");
  const range = streamSectionRange(lines, name);
  if (!range) return null;
  return lines
    .slice(range.heading + 1, range.end)
    .join("\n")
    .trim();
}

/**
 * The stream note with section `name` holding `text`: the section is made at its
 * canonical place when missing ({@link insertStreamSections}) and its body replaced
 * when present; an empty `text` (or `null`) removes the section, heading and all.
 */
export function writeStreamSection(
  content: string,
  name: StreamSection,
  text: string | null,
): string {
  const body = text?.trim() ?? "";
  if (body.length === 0) {
    const lines = content.split("\n");
    const range = streamSectionRange(lines, name);
    if (!range) return content;
    lines.splice(range.heading, range.end - range.heading);
    const result = lines.join("\n");
    return result.endsWith("\n") ? result : `${result}\n`;
  }
  const lines = insertStreamSections(content, [name]).split("\n");
  const range = streamSectionRange(lines, name);
  if (!range) return content;
  // A blank line closes the body only when another section follows it.
  const block = range.end < lines.length ? ["", body, ""] : ["", body];
  lines.splice(range.heading + 1, range.end - range.heading - 1, ...block);
  const result = lines.join("\n");
  return result.endsWith("\n") ? result : `${result}\n`;
}

/** Matches the `## Логи` change-log heading (the only allowed spelling). */
const LOG_HEADING = /^##\s+Логи\s*$/;

/** Matches the `## ToDo` task-list heading (the only allowed spelling). */
const TODO_HEADING = /^##\s+ToDo\s*$/;

/**
 * Matches a change-log entry's timestamp line. The plugin writes `YYYY-MM-DD HH:mm`,
 * but hand-kept logs commonly date entries with the day alone, so the time is
 * optional — both `2026-05-22` and `2026-05-22 18:58` start an entry. (The line is
 * trimmed before testing, so a trailing space is tolerated.)
 */
const LOG_TIMESTAMP = /^(\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?)(\s+\u2699\ufe0f?)?$/;

/**
 * Legacy marker of a plugin-written change-log entry: a gear appended to the
 * timestamp line (`2026-08-26 22:12 ⚙️`). No longer written — each auto-logged
 * event now opens its text with its own emoji instead (see
 * {@link TODO_LOG_MARKERS} and `STREAM_STATUS_EMOJI`) — but still parsed and
 * rendered, so entries already in the vault keep their marker.
 */
export const SYSTEM_LOG_MARKER = "\u2699\ufe0f";

/** Renders the timestamp line of `entry`, appending the system marker when set. */
export function formatLogTimestampLine(entry: LogEntry): string {
  return entry.system ? `${entry.timestamp} ${SYSTEM_LOG_MARKER}` : entry.timestamp;
}

/** Line range of a stream-note section body within the note's split lines. */
interface Section {
  /** Line index of the section heading. */
  headingIdx: number;
  /** First body line (right after the heading). */
  bodyStart: number;
  /** One past the last body line (the next heading of any level, or EOF). */
  bodyEnd: number;
}

/**
 * Locates a `## <name>` section (matched by `heading`) in `lines`, returning its
 * heading and body line range, or `null` when the heading is absent. The body
 * runs from just after the heading up to the next heading of any level (or EOF).
 */
function locateSection(lines: string[], heading: RegExp): Section | null {
  const headingIdx = lines.findIndex((line) => heading.test(line));
  if (headingIdx === -1) return null;
  let bodyEnd = lines.length;
  for (let i = headingIdx + 1; i < lines.length; i++) {
    if (/^#{1,6}\s/.test(lines[i])) {
      bodyEnd = i;
      break;
    }
  }
  return { headingIdx, bodyStart: headingIdx + 1, bodyEnd };
}

/** Locates the `## Логи` section in `lines`, or `null` when the heading is absent. */
function locateLogSection(lines: string[]): Section | null {
  return locateSection(lines, LOG_HEADING);
}

/**
 * Line range of the `## Логи` section body in `content` — `[start, end)`, 0-based
 * line indices — or `null` when the section is absent. Lets a renderer tell log
 * lines apart from the rest of a stream note (the event-emoji decorations only
 * apply inside the change log).
 */
export function logSectionLineRange(content: string): { start: number; end: number } | null {
  const section = locateLogSection(content.split("\n"));
  return section ? { start: section.bodyStart, end: section.bodyEnd } : null;
}

/** Matches the `## Ссылки` heading of a stream note. */
const LINKS_HEADING = /^##\s+Ссылки\s*$/;

/**
 * Line range of the `## Ссылки` section body in `content` — `[start, end)`, 0-based
 * line indices — or `null` when the section is absent. Mirrors
 * {@link logSectionLineRange}: it lets a renderer tell the links table apart from
 * the rest of a stream note (service icons only decorate links inside it).
 */
export function linksSectionLineRange(content: string): { start: number; end: number } | null {
  const section = locateSection(content.split("\n"), LINKS_HEADING);
  return section ? { start: section.bodyStart, end: section.bodyEnd } : null;
}

/** A parsed log entry together with the line range it occupies (for in-place edits). */
interface LogEntrySpan extends LogEntry {
  /** 0-based line index of the timestamp line. */
  startLine: number;
  /** One past the entry's last text line. */
  endLine: number;
}

/**
 * Parses the entries of the `## Логи` section. Entry boundaries are the timestamp
 * lines: an entry owns every line from its `YYYY-MM-DD HH:mm` timestamp up to (but
 * not including) the next entry's timestamp, or the section end. This keeps
 * multi-paragraph entries — blank lines *inside* an entry included — intact, and
 * never drops an entry when the blank separator between two is missing (delimiting
 * on blank lines did both). Any lines before the first timestamp are ignored.
 * Returns the entries with their line spans (trailing blank separators excluded),
 * in file order.
 */
function parseLogEntrySpans(lines: string[]): LogEntrySpan[] {
  const section = locateLogSection(lines);
  if (!section) return [];

  const starts: number[] = [];
  for (let i = section.bodyStart; i < section.bodyEnd; i++) {
    if (LOG_TIMESTAMP.test(lines[i].trim())) starts.push(i);
  }

  return starts.map((startLine, index) => {
    const blockEnd = index + 1 < starts.length ? starts[index + 1] : section.bodyEnd;
    // Trim the blank separator line(s) before the next entry off this one's body.
    let endLine = blockEnd;
    while (endLine > startLine + 1 && lines[endLine - 1].trim() === "") endLine--;
    const stamp = LOG_TIMESTAMP.exec(lines[startLine].trim());
    return {
      timestamp: stamp ? stamp[1] : lines[startLine].trim(),
      system: stamp?.[3] !== undefined,
      text: lines
        .slice(startLine + 1, endLine)
        .join("\n")
        .trim(),
      startLine,
      endLine,
    };
  });
}

/** Parses the change-log entries of a note body, in file order. */
export function parseLogEntries(content: string): LogEntry[] {
  return parseLogEntrySpans(content.split("\n")).map(({ timestamp, text, system }) => ({
    timestamp,
    text,
    system,
  }));
}

/**
 * Appends a dated entry to the `## Логи` section of a stream note body, keeping
 * the canonical format (a timestamp line, the text below it, a blank line
 * between entries — see `docs/stream-format.md`). The first entry follows the
 * heading directly and the last entry abuts the next heading (no blank padding
 * around the section). Entries are added at the end of the section, preserving
 * chronological order. When the section is absent it is created at the end of
 * the note. The result always ends with a newline.
 */
export function appendLogEntry(content: string, timestamp: string, text: string): string {
  const entry = [
    timestamp,
    ...text
      .trim()
      .split("\n")
      .map((line) => line.trimEnd()),
  ].join("\n");
  const lines = content.split("\n");
  const section = locateLogSection(lines);

  if (!section) {
    const base = content.replace(/\s+$/, "");
    return `${base}\n\n## Логи\n${entry}\n`;
  }

  const body = lines.slice(section.bodyStart, section.bodyEnd);
  while (body.length && body[0].trim() === "") body.shift();
  while (body.length && body[body.length - 1].trim() === "") body.pop();

  const newBody = body.length ? [...body, "", entry] : [entry];
  const after = lines.slice(section.bodyEnd);
  const rebuilt = [...lines.slice(0, section.bodyStart), ...newBody];
  if (after.length) rebuilt.push(...after);

  const result = rebuilt.join("\n");
  return result.endsWith("\n") ? result : `${result}\n`;
}

/**
 * Replaces the body text of the entry at `index` (its timestamp is kept), keeping
 * the surrounding entries untouched. A no-op when `index` is out of range. The
 * result always ends with a newline.
 */
export function replaceLogEntryAt(content: string, index: number, text: string): string {
  const lines = content.split("\n");
  const span = parseLogEntrySpans(lines)[index];
  if (!span) return content;

  const body = text.trim().length
    ? text
        .trim()
        .split("\n")
        .map((line) => line.trimEnd())
    : [];
  lines.splice(span.startLine + 1, span.endLine - span.startLine - 1, ...body);
  const result = lines.join("\n");
  return result.endsWith("\n") ? result : `${result}\n`;
}

/**
 * Removes the entry at `index` together with one adjacent blank separator, so the
 * remaining entries keep the canonical spacing. A no-op when `index` is out of
 * range. The result always ends with a newline.
 */
export function removeLogEntryAt(content: string, index: number): string {
  const lines = content.split("\n");
  const span = parseLogEntrySpans(lines)[index];
  if (!span) return content;

  let from = span.startLine;
  let to = span.endLine;
  if (to < lines.length && lines[to].trim() === "") {
    to++;
  } else if (from > 0 && lines[from - 1].trim() === "") {
    from--;
  }
  lines.splice(from, to - from);
  const result = lines.join("\n");
  return result.endsWith("\n") ? result : `${result}\n`;
}

/** A single change between two entry lists: an add, a text update, or a delete. */
export interface LogEntryChange {
  op: "add" | "update" | "delete";
  /** The entry after the change (the removed entry for `delete`). */
  entry: LogEntry;
  /** Previous value — present only for `update`. */
  previous?: LogEntry;
}

/**
 * Diffs two ordered change-log entry lists, matching entries by timestamp, and
 * returns the adds, text-only updates, and deletes from `previous` to `next`.
 * Used to recognize manual edits to the `## Логи` section. Entries sharing a
 * timestamp collapse to one key (minute-precision timestamps rarely collide);
 * this is good enough for the one-edit-at-a-time case manual editing produces.
 */
export function diffLogEntries(previous: LogEntry[], next: LogEntry[]): LogEntryChange[] {
  const prevByTimestamp = new Map(previous.map((entry) => [entry.timestamp, entry]));
  const nextByTimestamp = new Map(next.map((entry) => [entry.timestamp, entry]));
  const changes: LogEntryChange[] = [];

  for (const entry of next) {
    const before = prevByTimestamp.get(entry.timestamp);
    if (!before) changes.push({ op: "add", entry });
    else if (before.text !== entry.text) changes.push({ op: "update", entry, previous: before });
  }
  for (const entry of previous) {
    if (!nextByTimestamp.has(entry.timestamp)) changes.push({ op: "delete", entry });
  }
  return changes;
}

/** A single task of the `## ToDo` section: its name and checkbox state. */
export interface TodoTask {
  /** Task name — the checkbox label, trimmed, with a trailing `✅ YYYY-MM-DD` stripped. */
  text: string;
  /** `true` when the checkbox is ticked (`- [x]`). */
  done: boolean;
}

/** Matches a Markdown task list item, capturing the checkbox state and its label. */
const TODO_ITEM = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/;

/** Trailing completion mark Obsidian appends to a ticked task (`✅ YYYY-MM-DD`). */
const TODO_DONE_MARK = /\s*✅\s*\d{4}-\d{2}-\d{2}\s*$/;

/**
 * Parses the task list of the `## ToDo` section, in file order. A task is any
 * Markdown checkbox item (`- [ ] …` / `- [x] …`, at any indentation). The name is
 * the label trimmed, with a trailing completion mark (`✅ YYYY-MM-DD`) stripped so
 * that ticking a task doesn't read as a rename. Items with an empty name are kept
 * (they still exist as tasks). Returns `[]` when the section is absent.
 */
export function parseTodoTasks(content: string): TodoTask[] {
  const lines = content.split("\n");
  const section = locateSection(lines, TODO_HEADING);
  if (!section) return [];

  const tasks: TodoTask[] = [];
  for (let i = section.bodyStart; i < section.bodyEnd; i++) {
    const match = TODO_ITEM.exec(lines[i]);
    if (!match) continue;
    tasks.push({
      text: match[2].replace(TODO_DONE_MARK, "").trim(),
      done: match[1] === "x" || match[1] === "X",
    });
  }
  return tasks;
}

/** A single change between two task lists. */
export interface TodoTaskChange {
  op: "completed" | "reopened";
  /** The task name after the change. */
  text: string;
}

/**
 * Diffs two ordered task lists from `previous` to `next`, recognizing completions
 * and reopens. Creating, renaming and deleting a task is deliberately *not*
 * reported: task bookkeeping says nothing about the stream's progress, only
 * ticking a task off (or reopening it) does.
 *
 * 1. Exact matches (same name and state) are dropped as unchanged.
 * 2. Remaining tasks sharing a name but differing in state are completions
 *    (unticked → ticked) or reopens (ticked → unticked).
 * 3. Everything still unmatched is a creation, rename or deletion — ignored.
 */
export function diffTodoTasks(previous: TodoTask[], next: TodoTask[]): TodoTaskChange[] {
  const changes: TodoTaskChange[] = [];

  // 1. Drop exact matches (one previous task per next task), keeping leftovers.
  const prevLeft = [...previous];
  const nextLeft: TodoTask[] = [];
  for (const task of next) {
    const idx = prevLeft.findIndex((p) => p.text === task.text && p.done === task.done);
    if (idx === -1) nextLeft.push(task);
    else prevLeft.splice(idx, 1);
  }

  // 2. Same name, different state → completion / reopen. Leftovers (creations,
  //    renames, deletions) are intentionally dropped.
  const consumedNext = new Set<number>();
  for (const prev of prevLeft) {
    const idx = nextLeft.findIndex((n, i) => !consumedNext.has(i) && n.text === prev.text);
    if (idx === -1) continue;
    consumedNext.add(idx);
    const task = nextLeft[idx];
    changes.push({ op: task.done ? "completed" : "reopened", text: task.text });
  }

  return changes;
}

/** A batch of edits to the `## ToDo` list (by item name, case ignored) — see {@link editTodoTasks}. */
export interface TodoEdit {
  /** New open items, appended in this order. */
  add?: readonly string[];
  /** Items to tick (`✅ <today>` appended); an already ticked one is left alone. */
  complete?: readonly string[];
  /** Items to untick (the `✅` mark dropped); an open one is left alone. */
  reopen?: readonly string[];
  /** Items to delete, with the lines nested under them. */
  remove?: readonly string[];
}

/**
 * The stream note with `edit` applied to its `## ToDo` list: the named items are
 * removed, reopened and completed (a ticked item gets Obsidian's `✅ <today>` mark,
 * reopening drops it), then the new items are appended ({@link insertEmptyTodoTask},
 * the section made at its place when missing). An item is found by its name
 * ({@link parseTodoTasks}' text, case ignored) — the first one in the wanted state
 * when names repeat. The watcher logs the ticks and reopens, as for an edit by hand.
 *
 * @throws {Error} naming the items not found, before anything is changed.
 */
export function editTodoTasks(content: string, edit: TodoEdit, today: string): string {
  const key = (text: string): string => text.trim().toLocaleLowerCase();
  let lines = content.split("\n");
  const section = locateSection(lines, TODO_HEADING);
  const items: { line: number; key: string; done: boolean }[] = [];
  if (section) {
    for (let i = section.bodyStart; i < section.bodyEnd; i++) {
      const match = TODO_ITEM.exec(lines[i]);
      if (!match) continue;
      items.push({
        line: i,
        key: key(match[2].replace(TODO_DONE_MARK, "")),
        done: match[1] !== " ",
      });
    }
  }

  // Resolve every name first, so a miss changes nothing.
  const taken = new Set<number>();
  const missing: string[] = [];
  const pick = (name: string, prefer?: boolean): number | null => {
    const wanted = key(name);
    const free = items.filter((item) => item.key === wanted && !taken.has(item.line));
    const found = free.find((item) => prefer === undefined || item.done === prefer) ?? free[0];
    if (!found) {
      missing.push(name);
      return null;
    }
    taken.add(found.line);
    return found.line;
  };
  const removed = (edit.remove ?? []).map((name) => pick(name));
  const reopened = (edit.reopen ?? []).map((name) => pick(name, true));
  const completed = (edit.complete ?? []).map((name) => pick(name, false));
  if (missing.length > 0) {
    throw new Error(`В ToDo нет пунктов: ${missing.map((name) => `«${name}»`).join(", ")}.`);
  }

  for (const line of reopened) {
    if (line === null) continue;
    lines[line] = lines[line].replace(/\[[xX]\]/, "[ ]").replace(TODO_DONE_MARK, "");
  }
  for (const line of completed) {
    if (line === null || !/\[ \]/.test(lines[line])) continue;
    lines[line] = `${lines[line].replace(/\[ \]/, "[x]").trimEnd()} ✅ ${today}`;
  }
  // Delete bottom-up, each item with the lines indented deeper under it.
  const indent = (line: string): number => /^\s*/.exec(line)?.[0].length ?? 0;
  let end = section?.bodyEnd ?? lines.length;
  for (const line of removed
    .filter((line): line is number => line !== null)
    .sort((a, b) => b - a)) {
    let stop = line + 1;
    while (stop < end && lines[stop].trim() !== "" && indent(lines[stop]) > indent(lines[line])) {
      stop++;
    }
    lines.splice(line, stop - line);
    end -= stop - line;
  }

  let result = lines.join("\n");
  for (const text of edit.add ?? []) {
    const name = text.replace(/\s+/g, " ").trim();
    if (name.length === 0) continue;
    const inserted = insertEmptyTodoTask(result);
    lines = inserted.content.split("\n");
    lines[inserted.cursorLine] += name;
    result = lines.join("\n");
  }
  return result.endsWith("\n") ? result : `${result}\n`;
}

/**
 * Emoji prefix per ToDo event in the change log — a ticked checkbox for a
 * completion, a U-turn for a reopen — so the event kind reads at a glance, the
 * way a status entry carries the emoji of its target status.
 */
export const TODO_LOG_MARKERS: Record<TodoTaskChange["op"], string> = {
  completed: "\u2611\ufe0f",
  reopened: "\u21a9\ufe0f",
};

/**
 * Emoji prefix of a change-log entry the user adds by hand — the "+" button at
 * the `## Логи` heading, the «Добавить лог» button of the status panel, the
 * command. A pencil, so a hand-written entry reads as one at a glance next to
 * the auto-logged events, whose emoji names the event itself.
 */
export const MANUAL_LOG_MARKER = "\u270f\ufe0f";

/**
 * Emoji opening a change-log entry about the stream's planned dates (`start` /
 * `end` set, moved or cleared on the project's Gantt page) — the calendar, the
 * closest emoji to the Gantt page's own icon. Rendered as that icon by
 * `StreamLogEventIcon`.
 */
export const SCHEDULE_LOG_MARKER = "\ud83d\udcc5";

/** Planned dates of a stream as stored in frontmatter (`YYYY-MM-DD`, inclusive). */
export interface StreamDates {
  start: string;
  end: string;
}

/** `2026-09-01 — 2026-09-05`, or the single day when the range is one day long. */
export function formatStreamDates(dates: StreamDates): string {
  return dates.start === dates.end ? dates.start : `${dates.start} \u2014 ${dates.end}`;
}

/**
 * Renders the change-log line for a change of a stream's planned dates, opening
 * with {@link SCHEDULE_LOG_MARKER}: dates set for the first time, moved, or cleared.
 * A non-empty `reason` (asked on the Gantt page) is appended as `Причина: …`, folded
 * to one line since a log entry is one. `null` when nothing changed (the caller then
 * writes no entry). An entry carrying a reason no longer matches
 * {@link parseScheduleChangeMessage}, so later nudges never fold into it.
 */
export function scheduleChangeMessage(
  previous: StreamDates | null,
  next: StreamDates | null,
  reason?: string | null,
): string | null {
  const base = scheduleChangeBase(previous, next);
  if (base === null) return null;
  const why = reason?.replace(/\s+/g, " ").trim();
  return why ? `${base} Причина: ${why}` : base;
}

function scheduleChangeBase(previous: StreamDates | null, next: StreamDates | null): string | null {
  if (previous === null && next === null) return null;
  if (previous === null && next !== null) {
    return `${SCHEDULE_LOG_MARKER} Сроки установлены: ${formatStreamDates(next)}.`;
  }
  if (previous !== null && next === null) {
    return `${SCHEDULE_LOG_MARKER} Сроки убраны (были ${formatStreamDates(previous)}).`;
  }
  if (previous !== null && next !== null) {
    if (previous.start === next.start && previous.end === next.end) return null;
    return `${SCHEDULE_LOG_MARKER} Сроки изменены: ${formatStreamDates(previous)} → ${formatStreamDates(next)}.`;
  }
  return null;
}

/** A `YYYY-MM-DD` or `YYYY-MM-DD — YYYY-MM-DD` range as written by {@link formatStreamDates}. */
const STREAM_DATES_PATTERN = "(\\d{4}-\\d{2}-\\d{2})(?: \u2014 (\\d{4}-\\d{2}-\\d{2}))?";
const SCHEDULE_SET_MESSAGE = new RegExp(
  `^${SCHEDULE_LOG_MARKER} Сроки установлены: ${STREAM_DATES_PATTERN}\\.$`,
);
const SCHEDULE_CLEARED_MESSAGE = new RegExp(
  `^${SCHEDULE_LOG_MARKER} Сроки убраны \\(были ${STREAM_DATES_PATTERN}\\)\\.$`,
);
const SCHEDULE_MOVED_MESSAGE = new RegExp(
  `^${SCHEDULE_LOG_MARKER} Сроки изменены: ${STREAM_DATES_PATTERN} → ${STREAM_DATES_PATTERN}\\.$`,
);

/** Inverse of {@link formatStreamDates} for an already matched pattern. */
function datesOf(start: string, end: string | undefined): StreamDates {
  return { start, end: end ?? start };
}

/**
 * Parses a change-log line written by {@link scheduleChangeMessage} back into the
 * dates it recorded: the planned dates before (`previous`) and after (`next`) the
 * change, `null` standing for "not scheduled". Returns `null` for any other text
 * (a manually edited or unrelated entry), so callers never merge into those.
 */
export function parseScheduleChangeMessage(
  text: string,
): { previous: StreamDates | null; next: StreamDates | null } | null {
  const line = text.trim();
  let m = SCHEDULE_SET_MESSAGE.exec(line);
  if (m) return { previous: null, next: datesOf(m[1], m[2]) };
  m = SCHEDULE_CLEARED_MESSAGE.exec(line);
  if (m) return { previous: datesOf(m[1], m[2]), next: null };
  m = SCHEDULE_MOVED_MESSAGE.exec(line);
  if (m) return { previous: datesOf(m[1], m[2]), next: datesOf(m[3], m[4]) };
  return null;
}

/** Renders the change-log line for a {@link TodoTaskChange}. */
export function todoChangeMessage(change: TodoTaskChange): string {
  const marker = TODO_LOG_MARKERS[change.op];
  switch (change.op) {
    case "completed":
      return `${marker} Задача «${change.text}» завершена`;
    case "reopened":
      return `${marker} Задача «${change.text}» снова открыта`;
  }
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
 * Prepares a stream note for typing a fresh change-log entry: appends a new
 * entry (a `timestamp` line with a body line holding just the manual-entry
 * pencil, {@link MANUAL_LOG_MARKER}) to the `## Логи` section and bumps
 * `updated`, then reports the line of that body line and the column right after
 * the marker, so the caller can park the cursor where the text is typed. Reuses
 * {@link appendLogEntry} for the section handling — the new entry is always the
 * last one, so its timestamp line is located from the section's end.
 */
export function insertEmptyLogEntry(
  content: string,
  timestamp: string,
  updated: string,
): { content: string; cursorLine: number; cursorCh: number } {
  const next = appendLogEntry(
    setUpdatedFrontmatter(content, updated),
    timestamp,
    MANUAL_LOG_MARKER,
  );
  const lines = next.split("\n");

  // `appendLogEntry` created the section if it was missing, so it exists here.
  const section = locateLogSection(lines);
  const bodyStart = section ? section.bodyStart : 0;
  const bodyEnd = section ? section.bodyEnd : lines.length;

  // The just-appended entry is the section's last one; its timestamp line is the
  // last line in the section equal to `timestamp`, and the cursor goes below it.
  let timestampLine = bodyStart;
  for (let i = bodyStart; i < bodyEnd; i++) {
    if (lines[i] === timestamp) timestampLine = i;
  }

  // `appendLogEntry` trims the body, so the space separating the marker from the
  // text is put back here — the cursor lands after it and the typed text stays
  // detached from the emoji (which is how `parseStreamLogEvent` recognizes it).
  const bodyLine = timestampLine + 1;
  const body = `${MANUAL_LOG_MARKER} `;
  if (lines[bodyLine] === MANUAL_LOG_MARKER) lines[bodyLine] = body;

  return { content: lines.join("\n"), cursorLine: bodyLine, cursorCh: body.length };
}

/**
 * Prepares a stream note for typing a fresh ToDo task: appends an empty checkbox
 * item (`- [ ] `) to the `## ToDo` section and reports the line of that item and
 * the column right after the checkbox, so the caller can park the cursor where the
 * task name is typed. The item lands right after the last task of the section
 * (keeping the list contiguous); when the section holds only prose, a blank line
 * separates the new list from it; an empty section gets the item right under the
 * heading. The section is created at its canonical position when it is missing
 * (see {@link insertStreamSections}). Unlike {@link insertEmptyLogEntry} this does
 * not bump `updated` — creating a task is not an event of the stream's progress
 * (only ticking and reopening are logged by the watcher).
 */
export function insertEmptyTodoTask(content: string): {
  content: string;
  cursorLine: number;
  cursorCh: number;
} {
  const lines = insertStreamSections(content, ["ToDo"]).split("\n");
  // `insertStreamSections` created the heading if it was missing, so it exists here.
  const section = locateSection(lines, TODO_HEADING);
  const bodyStart = section ? section.bodyStart : lines.length;
  const bodyEnd = section ? section.bodyEnd : lines.length;

  // The last non-empty body line decides where the task goes: after it when it is
  // a task itself, after it plus a blank line when it is prose, or right under the
  // heading when the body is empty (any blank lines it had stay below the task).
  let lastText = -1;
  for (let i = bodyStart; i < bodyEnd; i++) {
    if (lines[i].trim() !== "") lastText = i;
  }
  const item = "- [ ] ";
  let cursorLine: number;
  if (lastText === -1) {
    lines.splice(bodyStart, 0, item);
    cursorLine = bodyStart;
  } else if (TODO_ITEM.test(lines[lastText])) {
    lines.splice(lastText + 1, 0, item);
    cursorLine = lastText + 1;
  } else {
    lines.splice(lastText + 1, 0, "", item);
    cursorLine = lastText + 2;
  }

  const result = lines.join("\n");
  return {
    content: result.endsWith("\n") ? result : `${result}\n`,
    cursorLine,
    cursorCh: item.length,
  };
}

/**
 * Serializes a stream note from frontmatter plus the initial section skeleton —
 * only {@link STREAM_INITIAL_SECTIONS} (`## Описание`, `## ToDo`), as empty
 * headings in canonical order. The link fields (`parent`, `owner`, `depends_on`,
 * `performers`) are written as given — full wikilinks, not the parsed linkpaths —
 * and `description`, when given, fills `## Описание`.
 */
export function serializeStreamNote(fm: StreamFrontmatter, description?: string): string {
  const list = (key: string, values: readonly string[]): string[] =>
    values.length > 0 ? [`${key}:`, ...values.map((value) => `  - ${JSON.stringify(value)}`)] : [];
  const front = [
    "---",
    `title: ${yamlScalar(fm.title)}`,
    `project: ${yamlScalar(fm.project)}`,
    `status: ${fm.status}`,
    `priority: ${fm.priority}`,
    `created: ${fm.created}`,
    `updated: ${fm.updated}`,
    `period:${fm.period ? ` ${yamlScalar(fm.period)}` : ""}`,
    ...(fm.kind ? [`kind: ${yamlScalar(fm.kind)}`] : []),
    ...(fm.streamType ? [`stream_type: ${yamlScalar(fm.streamType)}`] : []),
    ...(fm.parent ? [`parent: ${yamlScalar(fm.parent)}`] : []),
    ...(fm.start && fm.end ? [`start: ${fm.start}`, `end: ${fm.end}`] : []),
    ...(fm.owner ? [`owner: ${yamlScalar(fm.owner)}`] : []),
    ...list("depends_on", fm.dependsOn),
    ...list("performers", fm.performers),
    "---",
  ];
  const text = description?.trim() ?? "";
  const body = STREAM_SECTIONS.filter((heading) =>
    STREAM_INITIAL_SECTIONS.includes(heading),
  ).flatMap((heading) => [
    `## ${heading}`,
    ...(heading === "Описание" && text.length > 0 ? ["", text, ""] : []),
    ...(STREAM_SECTION_BODIES[heading] ?? []),
  ]);
  return [...front, ...body, ""].join("\n");
}
