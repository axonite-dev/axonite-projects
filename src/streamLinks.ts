import { insertStreamSections, linksSectionLineRange } from "@/model";

/**
 * The `## Ссылки` table of a stream note (Ссылка / Описание — see
 * `docs/stream-format.md`), read and edited row by row: the MCP server's view of a
 * stream's links. Columns are found by their header text, not their order; other
 * columns are kept (and left empty in a new row); the template's empty row is not a
 * link and goes when the first link is added.
 */

/** One row of the links table. */
export interface StreamLink {
  /** The «Ссылка» cell as written (`[title](url)`, a bare URL, a wikilink…). */
  link: string;
  /** The address the cell points at, when it holds a Markdown link or a bare URL. */
  url?: string;
  /** The Markdown link's text, when it has one. */
  title?: string;
  /** The «Описание» cell. */
  description: string;
}

/** A link to add: its address, an optional title (made a Markdown link) and description. */
export interface NewStreamLink {
  url: string;
  title?: string;
  description?: string;
}

/** The cells of a table row, `\|` kept inside a cell. */
function rowCells(line: string): string[] {
  const inner = line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "");
  return inner.split(/(?<!\\)\|/).map((cell) => cell.trim());
}

const SEPARATOR_ROW = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

/** The table of the `## Ссылки` section: its lines and its link / description columns. */
interface LinksTable {
  /** Line of the header row. */
  header: number;
  /** One past the last row. */
  end: number;
  columns: number;
  linkColumn: number;
  descriptionColumn: number;
}

function locateTable(lines: readonly string[], start: number, end: number): LinksTable | null {
  for (let i = start; i + 1 < end; i++) {
    if (!lines[i].trim().startsWith("|") || !SEPARATOR_ROW.test(lines[i + 1])) continue;
    const head = rowCells(lines[i]).map((cell) => cell.toLocaleLowerCase());
    const linkColumn = Math.max(
      head.findIndex((cell) => cell.includes("ссылк")),
      0,
    );
    const found = head.findIndex((cell) => cell.includes("описан"));
    const descriptionColumn = found !== -1 ? found : linkColumn === 0 && head.length > 1 ? 1 : -1;
    let stop = i + 2;
    while (stop < end && lines[stop].trim().startsWith("|")) stop++;
    return { header: i, end: stop, columns: head.length, linkColumn, descriptionColumn };
  }
  return null;
}

const MARKDOWN_LINK = /^\[([^\]]*)\]\((?:<([^>]*)>|([^)\s]+))(?:\s+"[^"]*")?\)$/;

/** A row as a {@link StreamLink}, or `null` for an empty one. */
function readRow(line: string, table: LinksTable): StreamLink | null {
  const cells = rowCells(line);
  const link = (cells[table.linkColumn] ?? "").replace(/\\\|/g, "|");
  const description =
    table.descriptionColumn === -1
      ? ""
      : (cells[table.descriptionColumn] ?? "").replace(/\\\|/g, "|");
  if (link.length === 0 && description.length === 0) return null;
  const markdown = MARKDOWN_LINK.exec(link);
  if (markdown) {
    return { link, url: (markdown[2] ?? markdown[3]).trim(), title: markdown[1], description };
  }
  const bare = /^<?([a-z][a-z0-9+.-]*:\/\/\S+?)>?$/i.exec(link);
  return { link, ...(bare ? { url: bare[1] } : {}), description };
}

/** The links of a stream note's `## Ссылки` table, in order; `[]` without one. */
export function parseStreamLinks(content: string): StreamLink[] {
  const lines = content.split("\n");
  const range = linksSectionLineRange(content);
  if (!range) return [];
  const table = locateTable(lines, range.start, range.end);
  if (!table) return [];
  const out: StreamLink[] = [];
  for (let i = table.header + 2; i < table.end; i++) {
    const row = readRow(lines[i], table);
    if (row) out.push(row);
  }
  return out;
}

/**
 * Whether the `## Ссылки` section holds nothing but its table (or nothing at all), so
 * {@link parseStreamLinks} tells all there is in it.
 */
export function linksSectionIsTable(content: string): boolean {
  const lines = content.split("\n");
  const range = linksSectionLineRange(content);
  if (!range) return true;
  const table = locateTable(lines, range.start, range.end);
  return lines
    .slice(range.start, range.end)
    .every(
      (line, index) =>
        line.trim() === "" ||
        (table !== null && range.start + index >= table.header && range.start + index < table.end),
    );
}

const cellText = (text: string): string => text.replace(/\s+/g, " ").trim().replace(/\|/g, "\\|");

/** Whether `link` is the one `ref` names: by its address, its cell or its title (case ignored). */
function linkIs(link: StreamLink, ref: string): boolean {
  const wanted = ref.trim().toLocaleLowerCase();
  return [link.url, link.link, link.title].some(
    (value) => value !== undefined && value.trim().toLocaleLowerCase() === wanted,
  );
}

/**
 * The stream note with links removed (by address, cell text or title) and added —
 * a new row at the table's end, `[title](url)` with a title, else the bare address; an
 * address already in the table is not added twice. The section and its table are made
 * when missing (the template's empty rows go).
 *
 * @throws {Error} naming the links to remove that are not in the table, before anything is changed.
 */
export function editStreamLinks(
  content: string,
  edit: { add?: readonly NewStreamLink[]; remove?: readonly string[] },
): string {
  const existing = parseStreamLinks(content);
  const missing = (edit.remove ?? []).filter((ref) => !existing.some((link) => linkIs(link, ref)));
  if (missing.length > 0) {
    throw new Error(`В ссылках стрима нет: ${missing.map((ref) => `«${ref}»`).join(", ")}.`);
  }
  const adding = (edit.add ?? []).filter((link) => link.url.trim().length > 0);
  if (adding.length === 0 && (edit.remove ?? []).length === 0) return content;

  let next = insertStreamSections(content, ["Ссылки"]);
  const lines = next.split("\n");
  let range = linksSectionLineRange(next);
  if (!range) return content;
  if (!locateTable(lines, range.start, range.end)) {
    // A section of prose: the table goes under it.
    let last = range.start - 1;
    for (let i = range.start; i < range.end; i++) if (lines[i].trim() !== "") last = i;
    const block = ["| Ссылка | Описание |", "| --- | --- |"];
    lines.splice(last + 1, 0, ...(last >= range.start ? ["", ...block] : block));
    next = lines.join("\n");
    range = linksSectionLineRange(next);
    if (!range) return content;
  }
  const table = locateTable(lines, range.start, range.end) as LinksTable;

  const kept: string[] = [];
  const urls = new Set<string>();
  for (let i = table.header + 2; i < table.end; i++) {
    const row = readRow(lines[i], table);
    if (!row || (edit.remove ?? []).some((ref) => linkIs(row, ref))) continue;
    kept.push(lines[i]);
    if (row.url) urls.add(row.url);
  }
  for (const link of adding) {
    const url = link.url.trim();
    if (urls.has(url)) continue;
    urls.add(url);
    const target = (/[\s()<>]/.test(url) ? `<${url}>` : url).replace(/\|/g, "%7C");
    // Brackets would end the link's text early: they become parentheses.
    const title = link.title?.trim()
      ? cellText(link.title).replace(/\[/g, "(").replace(/\]/g, ")")
      : "";
    const cells = Array.from({ length: Math.max(table.columns, 1) }, () => "");
    cells[table.linkColumn] = title ? `[${title}](${target})` : cellText(url);
    if (table.descriptionColumn !== -1) {
      cells[table.descriptionColumn] = cellText(link.description ?? "");
    }
    kept.push(`| ${cells.join(" | ")} |`);
  }
  lines.splice(table.header + 2, table.end - table.header - 2, ...kept);
  const result = lines.join("\n");
  return result.endsWith("\n") ? result : `${result}\n`;
}
