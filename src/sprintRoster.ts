import { asNumber, asShare } from "@/model";
import type { Person } from "@/persons";

/**
 * A sprint's **roster** — who took part and with what share — kept as a Markdown table
 * under the `## Участники` heading in the body of the sprint note:
 *
 * ```markdown
 * ## Участники
 *
 * | Сотрудник        | Доля | SP | Роль  | Комментарий       |
 * | ---------------- | ---- | -- | ----- | ----------------- |
 * | [[Тимур Иванов]] | 50%  | 4  | гость | на время миграции |
 * ```
 *
 * While the heading is absent, the sprint's participants are the team's members (a
 * preview, nothing is written); once it is there, they are exactly its rows. The table
 * is written when the sprint starts (`ProjectsRepository.ensureSprintRosters`) or on the
 * first edit from the capacity popup, so a started sprint keeps who was in it whatever
 * becomes of the team.
 *
 * The table is hand-editable, so reading it is lenient: the columns are found by their
 * header text, not their order, and unknown ones are kept; the share reads `50%`,
 * `0.5`, `0,5` or blank (the person's `capacity`); the optional «SP» column is what the
 * person takes in this sprint, overriding their norm (blank — the norm, see
 * `personPoints`); a row that cannot be read is reported and written back untouched.
 * The «Закрыто» / «Дней» columns — what the person closed in the sprint and their free
 * days — are written by the velocity sync once the sprint is over (`personStats.ts`).
 */

export const ROSTER_HEADING = "Участники";
/** The role cell of a participant who is not in the team. */
export const GUEST_ROLE = "гость";

/** The columns the plugin reads, by their header text (lower-cased). */
const COLUMN_NAMES: Record<RosterColumn, readonly string[]> = {
  person: ["сотрудник", "участник", "person", "member"],
  share: ["доля", "капасити", "capacity", "share"],
  points: ["sp", "story points", "points", "очки"],
  role: ["роль", "role"],
  comment: ["комментарий", "comment", "заметка", "note"],
  closed: ["закрыто", "closed"],
  days: ["дней", "дни", "days"],
};
/** How a column the plugin adds is titled. */
const COLUMN_TITLES: Record<RosterColumn, string> = {
  person: "Сотрудник",
  share: "Доля",
  points: "SP",
  role: "Роль",
  comment: "Комментарий",
  closed: "Закрыто",
  days: "Дней",
};
const COLUMN_ORDER: readonly RosterColumn[] = [
  "person",
  "share",
  "points",
  "role",
  "comment",
  "closed",
  "days",
];
/** The columns a new table starts with; «SP» is added by the first override. */
const NEW_TABLE_COLUMNS: readonly RosterColumn[] = ["person", "share", "role", "comment"];

export type RosterColumn = "person" | "share" | "points" | "role" | "comment" | "closed" | "days";

/** One line of the table under the header. */
export interface RosterRow {
  /** The line as it is in the note — written back as is when the row is not understood. */
  raw: string;
  /** The cells, by the header's columns (padded or cut to their number). */
  cells: string[];
  /** What the row says, or `null` when it cannot be read (see `problem`). */
  entry: RosterEntry | null;
  problem?: string;
}

/** A readable row. */
export interface RosterEntry {
  /** The linkpath of the person cell's wikilink, or its plain text. */
  linkpath: string;
  /** Whether the person cell is a wikilink (else a plain name). */
  linked: boolean;
  /** The share, 0…1; `undefined` — blank, the person's `capacity`. */
  share?: number;
  /** The SP the person takes in this sprint; `undefined` — blank, their norm. */
  points?: number;
  guest: boolean;
  comment?: string;
  /** The SP the person closed in the sprint — written by the sync once it is over. */
  closed?: number;
  /** The person's free days in the sprint (absences and duty taken out, times the share). */
  days?: number;
}

/** The roster table of a sprint note. */
export interface RosterTable {
  /** The header cells as they are. */
  header: string[];
  /** The column index of each column the plugin knows, when the header has it. */
  columns: Partial<Record<RosterColumn, number>>;
  rows: RosterRow[];
  /** A reason the whole table cannot be used (no person column), else `undefined`. */
  problem?: string;
}

/** Where the roster sits in the note's lines. */
interface RosterLocation {
  /** The heading line. */
  heading: number;
  /** The section's end: the next heading of the same or a higher level, or the end. */
  end: number;
  /** The table's lines `[from, to)`, when the section has one. */
  table: { from: number; to: number } | null;
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;

/** Finds the `## Участники` section (any heading level) outside code blocks. */
function locateRoster(lines: readonly string[]): RosterLocation | null {
  let fenced = false;
  let heading = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    if (FENCE.test(lines[i])) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const match = HEADING.exec(lines[i]);
    if (!match) continue;
    if (heading >= 0) {
      if (match[1].length <= level) return withTable(lines, heading, i);
      continue;
    }
    if (match[2].trim().toLowerCase() === ROSTER_HEADING.toLowerCase()) {
      heading = i;
      level = match[1].length;
    }
  }
  return heading >= 0 ? withTable(lines, heading, lines.length) : null;
}

function withTable(lines: readonly string[], heading: number, end: number): RosterLocation {
  for (let i = heading + 1; i < end; i++) {
    if (!lines[i].trim().startsWith("|")) continue;
    let to = i;
    while (to < end && lines[to].trim().startsWith("|")) to++;
    return { heading, end, table: { from: i, to } };
  }
  return { heading, end, table: null };
}

/**
 * The cells of a table line: split at the pipes that are neither escaped (`\|`) nor
 * inside a wikilink (an alias typed without the escape), the outer pipes dropped.
 */
export function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "\\" && text[i + 1] === "|") {
      current += "\\|";
      i++;
    } else if (char === "[" && text[i + 1] === "[") {
      depth++;
      current += "[[";
      i++;
    } else if (char === "]" && text[i + 1] === "]" && depth > 0) {
      depth--;
      current += "]]";
      i++;
    } else if (char === "|" && depth === 0) {
      cells.push(current.trim());
      current = "";
    } else current += char;
  }
  cells.push(current.trim());
  return cells;
}

const SEPARATOR_CELL = /^:?-{1,}:?$/;

function isSeparator(cells: readonly string[]): boolean {
  return cells.length > 0 && cells.every((cell) => SEPARATOR_CELL.test(cell.replace(/\s/g, "")));
}

/** The person a cell names: the first wikilink's linkpath, else the cell's text. */
function personOfCell(cell: string): { linkpath: string; linked: boolean } | null {
  const link = /\[\[([^\]]+)\]\]/.exec(cell);
  if (link) {
    const linkpath = link[1].split(/\\?\|/)[0].split("#")[0].trim();
    return linkpath.length > 0 ? { linkpath, linked: true } : null;
  }
  const text = cell.trim();
  return text.length > 0 ? { linkpath: text, linked: false } : null;
}

function readEntry(
  cells: readonly string[],
  columns: Partial<Record<RosterColumn, number>>,
): { entry: RosterEntry | null; problem?: string } {
  const at = (column: RosterColumn): string =>
    columns[column] === undefined ? "" : (cells[columns[column]] ?? "").trim();
  const person = personOfCell(at("person"));
  if (!person) return { entry: null, problem: "не указан сотрудник" };
  const shareText = at("share");
  let share: number | undefined;
  if (shareText.length > 0) {
    share = asShare(shareText.replace(",", "."));
    if (share === undefined) return { entry: null, problem: `не понял долю «${shareText}»` };
  }
  const pointsText = at("points");
  let points: number | undefined;
  if (pointsText.length > 0) {
    points = asNumber(pointsText);
    if (points === undefined || points < 0) {
      return { entry: null, problem: `не понял SP «${pointsText}»` };
    }
  }
  const role = at("role").toLowerCase();
  const comment = at("comment");
  // Written by the sync, not by hand: an unreadable one is only left out.
  const amount = (column: RosterColumn): number | undefined => {
    const value = asNumber(at(column).replace(",", "."));
    return value !== undefined && value >= 0 ? value : undefined;
  };
  return {
    entry: {
      ...person,
      share,
      points,
      guest: role === GUEST_ROLE || role === "guest",
      comment: comment.length > 0 ? comment : undefined,
      closed: amount("closed"),
      days: amount("days"),
    },
  };
}

/** Reads the header of a table into the known columns' indices. */
function columnsOf(header: readonly string[]): Partial<Record<RosterColumn, number>> {
  const columns: Partial<Record<RosterColumn, number>> = {};
  header.forEach((title, index) => {
    const name = title.trim().toLowerCase();
    for (const column of COLUMN_ORDER) {
      if (columns[column] === undefined && COLUMN_NAMES[column].includes(name)) {
        columns[column] = index;
      }
    }
  });
  return columns;
}

/**
 * The roster of a sprint note's `content`, or `null` when it has no `## Участники`
 * heading (the participants are then the team's members). A heading without a table
 * is an empty roster.
 */
export function parseRoster(content: string): RosterTable | null {
  const lines = content.split("\n");
  const location = locateRoster(lines);
  if (!location) return null;
  if (!location.table) return emptyTable();
  const tableLines = lines.slice(location.table.from, location.table.to);
  const header = splitTableRow(tableLines[0]);
  const columns = columnsOf(header);
  const bodyStart = tableLines.length > 1 && isSeparator(splitTableRow(tableLines[1])) ? 2 : 1;
  const rows: RosterRow[] = [];
  for (const raw of tableLines.slice(bodyStart)) {
    const cells = splitTableRow(raw);
    while (cells.length < header.length) cells.push("");
    if (cells.every((cell) => cell.length === 0)) continue;
    const { entry, problem } = readEntry(cells, columns);
    rows.push({ raw, cells, entry, problem });
  }
  return {
    header,
    columns,
    rows,
    problem:
      columns.person === undefined ? `в таблице нет колонки «${COLUMN_TITLES.person}»` : undefined,
  };
}

/** A table with the plugin's columns and no rows. */
export function emptyTable(): RosterTable {
  const header = NEW_TABLE_COLUMNS.map((column) => COLUMN_TITLES[column]);
  return { header, columns: columnsOf(header), rows: [] };
}

/** A share as the table shows it: `50%`. */
export function formatShare(share: number): string {
  return `${Math.round(share * 1000) / 10}%`.replace(".", ",");
}

/** What a new or changed row says. */
export interface RosterRowInput {
  /** The person cell: a wikilink. */
  link: string;
  share: number;
  guest: boolean;
}

/** The column index of `column`, added at the end of the header when missing. */
function ensureColumn(table: RosterTable, column: RosterColumn): number {
  const existing = table.columns[column];
  if (existing !== undefined) return existing;
  table.header.push(COLUMN_TITLES[column]);
  for (const row of table.rows) row.cells.push("");
  const index = table.header.length - 1;
  table.columns[column] = index;
  return index;
}

/** Appends a row for a person. */
export function addRosterRow(table: RosterTable, input: RosterRowInput): void {
  const cells = table.header.map(() => "");
  const row: RosterRow = { raw: "", cells, entry: null };
  table.rows.push(row);
  setRosterRow(table, row, input);
}

/** Rewrites a row's person, share and role, leaving its other cells as they are. */
export function setRosterRow(table: RosterTable, row: RosterRow, input: RosterRowInput): void {
  row.cells[ensureColumn(table, "person")] = input.link;
  row.cells[ensureColumn(table, "share")] = formatShare(input.share);
  const roleIndex =
    input.guest || table.columns.role !== undefined ? ensureColumn(table, "role") : undefined;
  if (roleIndex !== undefined) row.cells[roleIndex] = input.guest ? GUEST_ROLE : "";
  const { entry, problem } = readEntry(row.cells, table.columns);
  row.entry = entry;
  row.problem = problem;
}

/** Sets a row's share, leaving its other cells as they are. */
export function setRosterShare(table: RosterTable, row: RosterRow, share: number): void {
  row.cells[ensureColumn(table, "share")] = formatShare(share);
  const { entry, problem } = readEntry(row.cells, table.columns);
  row.entry = entry;
  row.problem = problem;
}

/** Sets a row's SP for the sprint; `null` blanks it (the person's norm holds). */
export function setRosterPoints(table: RosterTable, row: RosterRow, points: number | null): void {
  row.cells[ensureColumn(table, "points")] =
    points === null ? "" : String(Math.round(points * 10) / 10).replace(".", ",");
  const { entry, problem } = readEntry(row.cells, table.columns);
  row.entry = entry;
  row.problem = problem;
}

/** A number as a cell shows it: at most one decimal, a decimal comma. */
function amountCell(value: number): string {
  return String(Math.round(value * 10) / 10).replace(".", ",");
}

/**
 * Sets what a row's person closed in the sprint and their free days in it — the
 * statistics the sync writes once the sprint is over (see `personStats.ts`).
 */
export function setRosterStats(
  table: RosterTable,
  row: RosterRow,
  closed: number,
  days: number,
): void {
  row.cells[ensureColumn(table, "closed")] = amountCell(closed);
  row.cells[ensureColumn(table, "days")] = amountCell(days);
  const { entry, problem } = readEntry(row.cells, table.columns);
  row.entry = entry;
  row.problem = problem;
}

/** Takes a row out of the table. */
export function removeRosterRow(table: RosterTable, row: RosterRow): void {
  table.rows = table.rows.filter((candidate) => candidate !== row);
}

/** Escapes the pipes of a cell that are not escaped yet, so they do not split it. */
function escapeCell(cell: string): string {
  return cell.replace(/(^|[^\\])\|/g, "$1\\|");
}

/** The table's lines: the header, the separator and the rows, padded into columns. */
export function serializeRosterTable(table: RosterTable): string[] {
  const readable = table.rows.filter((row) => row.entry);
  const cellsOf = (cells: readonly string[]): string[] =>
    table.header.map((_, index) => escapeCell(cells[index] ?? ""));
  const widths = table.header.map((title, index) =>
    Math.max(3, title.length, ...readable.map((row) => cellsOf(row.cells)[index].length)),
  );
  const line = (cells: readonly string[]): string =>
    `| ${cells.map((cell, index) => cell.padEnd(widths[index])).join(" | ")} |`;
  return [
    line(table.header),
    line(widths.map((width) => "-".repeat(width))),
    ...table.rows.map((row) => (row.entry || !row.raw ? line(cellsOf(row.cells)) : row.raw)),
  ];
}

/**
 * `content` with its roster set to `table`: the table under the heading replaced (the
 * section's other text kept), a table put under a heading that has none, or the whole
 * section appended at the end of the note.
 */
export function writeRoster(content: string, table: RosterTable): string {
  const lines = content.split("\n");
  const tableLines = serializeRosterTable(table);
  const location = locateRoster(lines);
  if (location?.table) {
    lines.splice(location.table.from, location.table.to - location.table.from, ...tableLines);
    return lines.join("\n");
  }
  if (location) {
    // A line right under a table would read as one more row.
    const next = lines[location.heading + 1];
    const after = next !== undefined && next.trim().length > 0 ? [""] : [];
    lines.splice(location.heading + 1, 0, "", ...tableLines, ...after);
    return lines.join("\n");
  }
  const body = content.replace(/\s*$/, "");
  return `${body}\n\n## ${ROSTER_HEADING}\n\n${tableLines.join("\n")}\n`;
}

/** A participant of a sprint, the input of the capacity computation. */
export interface SprintParticipant {
  person: Person;
  /** The share of the person's time in this sprint, 0…1. */
  share: number;
  /** The roster's SP for this sprint, overriding the person's norm. */
  points?: number;
  /** Not a member of the team. */
  guest: boolean;
  comment?: string;
  /** What the person closed in the sprint, once the sync has written it. */
  closed?: number;
  /** Their free days in the sprint, written with `closed`. */
  days?: number;
}

/** What the roster resolves to among the project's persons. */
export interface ResolvedRoster {
  participants: SprintParticipant[];
  /** One line per row (or the table) that could not be used. */
  problems: string[];
}

/**
 * The participants a roster names, among `persons`: a wikilink resolved by `resolve`
 * (the vault path it points at), a plain name matched against the persons' names. A
 * person named twice counts once.
 */
export function resolveRoster(
  table: RosterTable,
  persons: readonly Person[],
  resolve: (linkpath: string) => string | null,
): ResolvedRoster {
  if (table.problem) return { participants: [], problems: [table.problem] };
  const participants: SprintParticipant[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const row of table.rows) {
    const { entry } = row;
    if (!entry) {
      problems.push(`«${row.raw.trim()}»: ${row.problem ?? "строка не распознана"}`);
      continue;
    }
    const path = entry.linked ? resolve(entry.linkpath) : null;
    const name = entry.linkpath.toLowerCase();
    const person = entry.linked
      ? persons.find((candidate) => candidate.path === path)
      : persons.find((candidate) => candidate.title.toLowerCase() === name);
    if (!person) {
      problems.push(`«${entry.linkpath}»: нет такого сотрудника в проекте`);
      continue;
    }
    if (seen.has(person.path)) continue;
    seen.add(person.path);
    participants.push({
      person,
      share: entry.share ?? person.capacity,
      points: entry.points,
      guest: entry.guest,
      comment: entry.comment,
      closed: entry.closed,
      days: entry.days,
    });
  }
  return { participants, problems };
}

/** The row of `table` naming the person at `personPath`, by the same rules as {@link resolveRoster}. */
export function findRosterRow(
  table: RosterTable,
  person: Person,
  resolve: (linkpath: string) => string | null,
): RosterRow | undefined {
  return table.rows.find(
    (row) =>
      row.entry &&
      (row.entry.linked
        ? resolve(row.entry.linkpath) === person.path
        : row.entry.linkpath.toLowerCase() === person.title.toLowerCase()),
  );
}
