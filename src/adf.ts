/**
 * Jira's rich text (ADF — Atlassian Document Format, the JSON of `description` in the
 * REST API v3) and the Markdown of a task note's `## Описание`, both ways. Pure and
 * import-free.
 *
 * The two are not one-to-one: ADF has things Markdown has not (a mention, an attachment,
 * a coloured text, merged cells). So nothing is sent as a plain conversion —
 * {@link mergeAdf} takes the document Jira holds and rewrites only the blocks whose text
 * was changed; every other block stays the node it was, and inside a rewritten one the
 * mentions, attachments and the like still named in the text are put back as they were.
 * Two texts are the same description when their canonical forms are
 * ({@link canonicalMarkdown}): the list marker, the blank lines, the escapes do not count.
 *
 * Headings are kept two levels deeper in the note (`h2` is `####`), so none of them ends
 * the note's section; Jira's `h4`–`h6` all read as `######`.
 */

/** A node of the document. */
export interface AdfNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
  text?: string;
  marks?: AdfMark[];
  version?: number;
}

export interface AdfMark {
  type: string;
  attrs?: Record<string, unknown>;
}

/** How much deeper a heading stands in the note than in Jira. */
const HEADING_SHIFT = 2;

const PANEL_CALLOUTS: Record<string, string> = {
  info: "info",
  note: "note",
  tip: "tip",
  success: "success",
  warning: "warning",
  error: "error",
};

/** A link written as it is. */
const BARE_URL = /https?:\/\/(?:(?!~~)[^\s<>"`|\\*])+/;
/** What at a bare link's end is the sentence's, not the link's. */
const URL_TAIL = /[.,;:!?'*_~)\]»”]+$/;

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** The bare link `text` starts with at `at`; `""` without one. */
function urlAt(text: string, at: number): string {
  if (!text.startsWith("http", at)) return "";
  const match = BARE_URL.exec(text.slice(at));
  if (!match || match.index !== 0) return "";
  let url = match[0];
  for (;;) {
    const tail = URL_TAIL.exec(url);
    if (!tail) return url;
    // A closing bracket whose opening one is in the link is the link's.
    const open = (url.match(/\(/g) ?? []).length;
    const closed = (url.match(/\)/g) ?? []).length;
    if (url.endsWith(")") && open >= closed) return url;
    url = url.slice(0, -1);
  }
}

// --- ADF → Markdown ------------------------------------------------------------------

/** The text of a node Markdown has no word for, or `null` when the node is not one. */
function atomText(node: AdfNode): string | null {
  const attrs = node.attrs ?? {};
  switch (node.type) {
    case "mention": {
      const name = str(attrs.text) || str(attrs.id);
      return name.startsWith("@") ? name : `@${name}`;
    }
    case "emoji":
      return str(attrs.text) || str(attrs.shortName);
    case "status":
      return `[${str(attrs.text)}]`;
    case "date": {
      const time = Number(attrs.timestamp);
      return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : "";
    }
    case "inlineCard":
    case "blockCard":
    case "embedCard": {
      const url = str(attrs.url);
      if (!url) return "[ссылка]";
      const key = /\/browse\/([A-Z][A-Z0-9_]*-\d+)$/.exec(url);
      if (key) return `[${key[1]}](${url})`;
      return urlAt(url, 0) === url ? url : `<${url}>`;
    }
    case "media":
    case "mediaInline": {
      const name = str(attrs.alt) || str(attrs.url) || str(attrs.id).slice(0, 8);
      return `[вложение${name ? `: ${name.replace(/[[\]\n]/g, " ")}` : ""}]`;
    }
    case "mediaSingle":
    case "mediaGroup":
      return (node.content ?? [])
        .map((child) => (child.type === "caption" ? plainText(child) : (atomText(child) ?? "")))
        .filter((text) => text.length > 0)
        .join(" ");
    case "extension":
    case "inlineExtension":
    case "syncBlock":
      return `[макрос${str(attrs.extensionKey) ? `: ${str(attrs.extensionKey)}` : ""}]`;
    default:
      return null;
  }
}

function plainText(node: AdfNode): string {
  if (node.type === "hardBreak") return "\n";
  return (
    node.text ?? atomText(node) ?? (node.content ?? []).map((child) => plainText(child)).join("")
  );
}

const WORD = /[\p{L}\p{N}]/u;

/** A text with what Markdown (and Obsidian) would read as markup escaped; its links left alone. */
function escapeText(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const url = urlAt(text, i);
    if (url) {
      out += url;
      i += url.length - 1;
      continue;
    }
    const char = text[i];
    const before = text[i - 1] ?? "";
    const after = text[i + 1] ?? "";
    let escape = false;
    if (char === "*" || char === "`") escape = true;
    else if (char === "\\") escape = !WORD.test(after);
    else if (char === "_") escape = !(WORD.test(before) && WORD.test(after));
    else if (char === "~") escape = after === "~" || before === "~";
    else if (char === "<") escape = /[a-z/!]/i.test(after);
    else if (char === "#") escape = /\p{L}/u.test(after) && !/\S/.test(before);
    else if (char === "[") escape = after === "[" || /^\[[^[\]]*\]\(/.test(text.slice(i));
    out += escape ? `\\${char}` : char;
  }
  return out;
}

/** `line`, a paragraph's, with a start that would make it another block escaped. */
function escapeLineStart(line: string): string {
  const ordered = /^(\d+)([.)])(?=\s|$)/.exec(line);
  if (ordered) return `${ordered[1]}\\${line.slice(ordered[1].length)}`;
  if (/^(#{1,6}(\s|$)|[-+](\s|$)|>|\||(-\s*){3,}$|=+\s*$|~~~)/.test(line)) return `\\${line}`;
  return line;
}

/** The marks written around a text, outermost first; the rest (colours, …) have no Markdown. */
const MARK_ORDER = ["strong", "em", "strike", "underline", "subsup", "link", "code"] as const;

const markOf = (node: AdfNode, type: string): AdfMark | undefined =>
  node.marks?.find((mark) => mark.type === type);

function inlineToMarkdown(nodes: readonly AdfNode[], depth = 0): string {
  if (depth === MARK_ORDER.length) {
    return nodes
      .map((node) => {
        if (node.type === "hardBreak") return "\n";
        if (node.type === "text") return escapeText((node.text ?? "").replace(/\s*\n\s*/g, " "));
        return atomText(node) ?? inlineToMarkdown(node.content ?? []);
      })
      .join("");
  }
  const type = MARK_ORDER[depth];
  let out = "";
  for (let i = 0; i < nodes.length; ) {
    const mark = markOf(nodes[i], type);
    const key = JSON.stringify(mark?.attrs ?? null);
    let end = i + 1;
    while (end < nodes.length) {
      const next = markOf(nodes[end], type);
      if ((next === undefined) !== (mark === undefined)) break;
      if (mark && JSON.stringify(next?.attrs ?? null) !== key) break;
      end++;
    }
    const run = nodes.slice(i, end);
    out += mark ? wrapMark(mark, run, depth) : inlineToMarkdown(run, depth + 1);
    i = end;
  }
  return out;
}

function wrapMark(mark: AdfMark, run: readonly AdfNode[], depth: number): string {
  if (mark.type === "code") {
    const text = run.map((node) => plainText(node)).join("");
    if (text.length === 0) return "";
    let fence = "`";
    while (text.includes(fence)) fence += "`";
    const pad = /^`|`$|^ .*[^ ].* $/.test(text) ? " " : "";
    return `${fence}${pad}${text}${pad}${fence}`;
  }
  const inner = inlineToMarkdown(run, depth + 1);
  if (mark.type === "link") {
    const href = str(mark.attrs?.href);
    if (!href || inner.trim().length === 0) return inner;
    if (run.map((node) => plainText(node)).join("") === href && run.length === 1) {
      return urlAt(href, 0) === href && !run[0].marks?.some((other) => other.type === "code")
        ? inner
        : `[${inner}](${linkTarget(href)})`;
    }
    return `[${inner}](${linkTarget(href)})`;
  }
  // The spaces at the edges stand outside the marks, or they would not be marks.
  const [, before, text, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner) as RegExpExecArray;
  if (text.length === 0) return inner;
  const tags: Record<string, [string, string]> = {
    strong: ["**", "**"],
    em: ["*", "*"],
    strike: ["~~", "~~"],
    underline: ["<u>", "</u>"],
    subsup: mark.attrs?.type === "sup" ? ["<sup>", "</sup>"] : ["<sub>", "</sub>"],
  };
  const [open, close] = tags[mark.type];
  return `${before}${open}${text}${close}${after}`;
}

const linkTarget = (href: string): string =>
  /[\s()<>]/.test(href) ? `<${href.replace(/[<>\n]/g, encodeURIComponent)}>` : href;

const indent = (text: string, by: string): string =>
  text
    .split("\n")
    .map((line) => (line.length > 0 ? by + line : line))
    .join("\n");

const quote = (text: string): string =>
  text
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n");

function paragraphToMarkdown(nodes: readonly AdfNode[]): string {
  return inlineToMarkdown(nodes)
    .split("\n")
    .map((line) => escapeLineStart(line.trim()))
    .join("\n")
    .trim();
}

/** The blocks' Markdown, a blank line between them (none between an item's text and its sublist). */
function blocksToMarkdown(nodes: readonly AdfNode[], tight = false): string {
  let out = "";
  for (const node of nodes) {
    const text = blockToMarkdown(node);
    if (text.length === 0) continue;
    if (out.length > 0) out += tight && /List$/.test(node.type) ? "\n" : "\n\n";
    out += text;
  }
  return out;
}

function listItem(marker: string, body: string): string {
  return (
    marker + indent(body, " ".repeat(marker.length)).slice(body.length > 0 ? marker.length : 0)
  );
}

function blockToMarkdown(node: AdfNode): string {
  const content = node.content ?? [];
  const attrs = node.attrs ?? {};
  switch (node.type) {
    case "paragraph":
      return paragraphToMarkdown(content);
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(attrs.level) || 1) + HEADING_SHIFT);
      const text = inlineToMarkdown(content)
        .replace(/\s*\n\s*/g, " ")
        .trim()
        .replace(/(^|\s)(#+)$/, "$1\\$2");
      return text.length > 0 ? `${"#".repeat(level)} ${text}` : "";
    }
    case "bulletList":
    case "decisionList":
      return content
        .map((item) =>
          listItem(
            "- ",
            item.type === "decisionItem"
              ? paragraphToMarkdown(item.content ?? [])
              : blocksToMarkdown(item.content ?? [], true),
          ),
        )
        .join("\n");
    case "orderedList": {
      const first = Number.isFinite(Number(attrs.order ?? 1)) ? Number(attrs.order ?? 1) : 1;
      return content
        .map((item, i) => listItem(`${first + i}. `, blocksToMarkdown(item.content ?? [], true)))
        .join("\n");
    }
    case "taskList":
      return content
        .map((item) => {
          if (item.type === "taskList") return indent(blockToMarkdown(item), "  ");
          const mark = item.attrs?.state === "DONE" ? "x" : " ";
          const inner = item.content ?? [];
          const body =
            item.type === "blockTaskItem"
              ? blocksToMarkdown(inner, true)
              : paragraphToMarkdown(inner);
          return `- [${mark}] ${indent(body, "  ").trimStart()}`;
        })
        .join("\n");
    case "codeBlock": {
      const text = content.map((child) => child.text ?? "").join("");
      let fence = "```";
      while (text.includes(fence)) fence += "`";
      return `${fence}${str(attrs.language)}\n${text}${text.length > 0 ? "\n" : ""}${fence}`;
    }
    case "blockquote":
      return quote(blocksToMarkdown(content));
    case "panel": {
      const callout = PANEL_CALLOUTS[str(attrs.panelType)] ?? "info";
      return quote(`[!${callout}]\n${blocksToMarkdown(content)}`);
    }
    case "expand":
    case "nestedExpand": {
      const title = str(attrs.title).replace(/\s+/g, " ").trim();
      return quote(`[!expand]-${title ? ` ${title}` : ""}\n${blocksToMarkdown(content)}`);
    }
    case "rule":
      return "---";
    case "table":
      return tableToMarkdown(node);
    default: {
      const atom = atomText(node);
      if (atom !== null) return atom;
      if (node.text !== undefined) return paragraphToMarkdown([node]);
      return blocksToMarkdown(content);
    }
  }
}

function tableToMarkdown(table: AdfNode): string {
  const rows = (table.content ?? []).filter((row) => row.type === "tableRow");
  const grid = rows.map((row) =>
    (row.content ?? []).flatMap((cell) => {
      const text = (cell.content ?? [])
        .map((block) => cellText(block))
        .filter((part) => part.length > 0)
        .join("<br>");
      const span = Math.max(1, Number(cell.attrs?.colspan) || 1);
      return [text, ...Array<string>(span - 1).fill("")];
    }),
  );
  const width = Math.max(0, ...grid.map((row) => row.length));
  if (width === 0) return "";
  const headed = (rows[0]?.content ?? []).every((cell) => cell.type === "tableHeader");
  if (!headed) grid.unshift([]);
  const line = (row: readonly string[]): string =>
    `| ${Array.from({ length: width }, (_, i) => row[i] ?? "").join(" | ")} |`;
  return [line(grid[0]), `|${" --- |".repeat(width)}`, ...grid.slice(1).map(line)].join("\n");
}

/** A block inside a table's cell: on one line, its breaks and items split by `<br>`. */
function cellText(block: AdfNode): string {
  const text =
    block.type === "codeBlock"
      ? (block.content ?? [])
          .map((child) => child.text ?? "")
          .join("")
          .split("\n")
          .map((line) => (line.trim().length > 0 ? `\`${line.replace(/`/g, "'")}\`` : ""))
          .join("\n")
      : blockToMarkdown(block).replace(/^\\(?=[-+#>|])/gm, "");
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("<br>")
    .replace(/\|/g, "\\|");
}

/** The document as the Markdown of a note's section; `""` for none. */
export function adfToMarkdown(doc: unknown): string {
  const node = doc as AdfNode | null | undefined;
  if (!node || typeof node !== "object" || !Array.isArray(node.content)) return "";
  return blocksToMarkdown(node.content).trim();
}

// --- Markdown → ADF ------------------------------------------------------------------

/** The nodes Markdown has no word for, by the text they are written as — put back on parsing. */
class Atoms {
  private readonly inline = new Map<string, AdfNode[]>();
  private readonly block = new Map<string, AdfNode[]>();
  private texts: string[] = [];

  constructor(nodes: readonly AdfNode[] = []) {
    for (const node of nodes) this.collect(node);
    this.texts = [...this.inline.keys()].sort((a, b) => b.length - a.length);
  }

  private collect(node: AdfNode): void {
    const text = atomText(node);
    if (text === null) {
      for (const child of node.content ?? []) this.collect(child);
      return;
    }
    if (text.length === 0) return;
    const inline = ["mention", "emoji", "status", "date", "inlineCard", "mediaInline"];
    const map =
      inline.includes(node.type) || node.type === "inlineExtension" ? this.inline : this.block;
    map.set(text, [...(map.get(text) ?? []), node]);
  }

  private static take(map: Map<string, AdfNode[]>, text: string): AdfNode | null {
    return map.get(text)?.shift() ?? null;
  }

  /** The block written as `text`. */
  takeBlock(text: string): AdfNode | null {
    return Atoms.take(this.block, text);
  }

  /** The inline node written as exactly `text`. */
  takeInline(text: string): AdfNode | null {
    return Atoms.take(this.inline, text);
  }

  /** The inline node whose text stands in `text` at `at` (a bare link's is looked up whole). */
  at(text: string, at: number): { node: AdfNode; length: number } | null {
    for (const key of this.texts) {
      if (key.startsWith("http") || !text.startsWith(key, at)) continue;
      const node = this.takeInline(key);
      if (node) return { node, length: key.length };
    }
    return null;
  }
}

let localIds = 0;
/** An id for a checklist's nodes — unique within a document is enough. */
const localId = (): string => `axonite-${Date.now().toString(36)}-${(localIds++).toString(36)}`;

const ESCAPABLE = /[!-/:-@[-`{-~]/;

const isEscape = (text: string, at: number): boolean =>
  text[at] === "\\" && ESCAPABLE.test(text[at + 1] ?? "");

/** `text` with one more mark; a code text keeps none but a link — Jira refuses the rest. */
function withMark(nodes: readonly AdfNode[], mark: AdfMark): AdfNode[] {
  return nodes.map((node) => {
    if (node.type !== "text") return node;
    const marks = node.marks ?? [];
    if (marks.some((other) => other.type === mark.type)) return node;
    if (mark.type !== "link" && marks.some((other) => other.type === "code")) return node;
    return { ...node, marks: [mark, ...marks] };
  });
}

/** The end (exclusive) of the code span opening at `at`, with its text; `null` — no span. */
function codeSpan(text: string, at: number): { end: number; code: string } | null {
  const fence = /^`+/.exec(text.slice(at))?.[0];
  if (!fence) return null;
  for (let i = at + fence.length; i < text.length; ) {
    if (text[i] !== "`") {
      i++;
      continue;
    }
    const run = (/^`+/.exec(text.slice(i)) as RegExpExecArray)[0];
    if (run.length === fence.length) {
      let code = text.slice(at + fence.length, i).replace(/\n/g, " ");
      if (/^ .*[^ ].* $/.test(code) || /^ `|` $/.test(code)) code = code.slice(1, -1);
      return { end: i + run.length, code };
    }
    i += run.length;
  }
  return null;
}

/** The index of the bracket closing the one at `at`; `-1` without one. */
function closingBracket(text: string, at: number, open: string, close: string): number {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (isEscape(text, i)) i++;
    else if (text[i] === "`") i = (codeSpan(text, i)?.end ?? i + 1) - 1;
    else if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i;
  }
  return -1;
}

/** Where the emphasis `delimiter` opened before `from` closes; `-1` — it does not. */
function closingDelimiter(text: string, from: number, delimiter: string): number {
  const char = delimiter[0];
  // Whether the other emphasis of the same sign is open inside: it closes first in `***`.
  let inner = false;
  for (let i = from; i < text.length; i++) {
    if (isEscape(text, i)) {
      i++;
      continue;
    }
    if (text[i] === "`") {
      i = (codeSpan(text, i)?.end ?? i + 1) - 1;
      continue;
    }
    const url = urlAt(text, i);
    if (url) {
      i += url.length - 1;
      continue;
    }
    if (text[i] !== char) continue;
    let end = i;
    while (text[end] === char) end++;
    const run = end - i;
    const closes = i > from && !/\s/.test(text[i - 1]);
    const apart = char !== "_" || !WORD.test(text[end] ?? "");
    const fits = delimiter.length === 1 ? run === 1 || run >= 3 : run >= delimiter.length;
    if (closes && apart && fits) return inner ? end - delimiter.length : i;
    if (run === 3 - delimiter.length) inner = !inner;
    i = end - 1;
  }
  return -1;
}

const DELIMITERS: [string, AdfMark][] = [
  ["**", { type: "strong" }],
  ["__", { type: "strong" }],
  ["~~", { type: "strike" }],
  ["*", { type: "em" }],
  ["_", { type: "em" }],
];

const TAGS: Record<string, AdfMark> = {
  u: { type: "underline" },
  sub: { type: "subsup", attrs: { type: "sub" } },
  sup: { type: "subsup", attrs: { type: "sup" } },
};

const linkMark = (href: string): AdfMark => ({ type: "link", attrs: { href } });

/** An address Jira takes as a link's. */
const isHref = (href: string): boolean => /^(https?:\/\/|mailto:|tel:|\/|#)\S+$/i.test(href);

function parseInline(text: string, atoms: Atoms): AdfNode[] {
  const out: AdfNode[] = [];
  let plain = "";
  const flush = (): void => {
    if (plain.length > 0) out.push({ type: "text", text: plain });
    plain = "";
  };
  const push = (nodes: readonly AdfNode[]): void => {
    flush();
    out.push(...nodes);
  };
  for (let i = 0; i < text.length; ) {
    const char = text[i];
    const atom = atoms.at(text, i);
    if (atom) {
      push([atom.node]);
      i += atom.length;
      continue;
    }
    if (char === "\\" && text[i + 1] === "\n") {
      i++;
      continue;
    }
    if (isEscape(text, i)) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (char === "\n") {
      plain = plain.trimEnd();
      push([{ type: "hardBreak" }]);
      i++;
      continue;
    }
    if (char === "`") {
      const span = codeSpan(text, i);
      if (span && span.code.length > 0) {
        push([{ type: "text", text: span.code, marks: [{ type: "code" }] }]);
        i = span.end;
      } else {
        const run = (/^`+/.exec(text.slice(i)) as RegExpExecArray)[0];
        plain += run;
        i += run.length;
      }
      continue;
    }
    // A note's own link means nothing in Jira: its text goes.
    const wiki = /^!?\[\[([^[\]|]+)(?:\|([^[\]]*))?\]\]/.exec(text.slice(i));
    if (wiki) {
      plain += wiki[2]?.trim() || (wiki[1].split("/").pop() as string).replace(/\.md$/, "");
      i += wiki[0].length;
      continue;
    }
    const bracket = char === "[" ? i : char === "!" && text[i + 1] === "[" ? i + 1 : -1;
    if (bracket >= 0) {
      const close = closingBracket(text, bracket, "[", "]");
      if (close > 0 && text[close + 1] === "(") {
        const angled = /^\(<([^<>\n]*)>\s*\)/.exec(text.slice(close + 1));
        const end = angled ? close + angled[0].length : closingBracket(text, close + 1, "(", ")");
        if (end > 0) {
          const raw = angled ? angled[1] : text.slice(close + 2, end);
          const href = raw.trim().replace(/\s+("[^"]*"|'[^']*')$/, "");
          const label = text.slice(bracket + 1, close);
          const inner = parseInline(label || href, atoms);
          push(isHref(href) ? withMark(inner, linkMark(href)) : inner);
          i = end + 1;
          continue;
        }
      }
    }
    if (char === "<") {
      const auto = /^<((?:https?:\/\/|mailto:)[^<>\s]+)>/.exec(text.slice(i));
      if (auto) {
        const card = atoms.takeInline(auto[0]);
        push([card ?? { type: "text", text: auto[1], marks: [linkMark(auto[1])] }]);
        i += auto[0].length;
        continue;
      }
      const br = /^<br\s*\/?>/i.exec(text.slice(i));
      if (br) {
        plain = plain.trimEnd();
        push([{ type: "hardBreak" }]);
        i += br[0].length;
        continue;
      }
      const tag = /^<(u|sub|sup)>([\s\S]*?)<\/\1>/.exec(text.slice(i));
      if (tag) {
        push(withMark(parseInline(tag[2], atoms), TAGS[tag[1]]));
        i += tag[0].length;
        continue;
      }
    }
    const url = urlAt(text, i);
    if (url) {
      const card = atoms.takeInline(url);
      push([card ?? { type: "text", text: url, marks: [linkMark(url)] }]);
      i += url.length;
      continue;
    }
    let matched = false;
    for (const [delimiter, mark] of DELIMITERS) {
      if (!text.startsWith(delimiter, i)) continue;
      const from = i + delimiter.length;
      if (/^(\s|$)/.test(text.slice(from, from + 1))) continue;
      if (char === "_" && WORD.test(text[i - 1] ?? "")) continue;
      const close = closingDelimiter(text, from, delimiter);
      if (close < 0) continue;
      push(withMark(parseInline(text.slice(from, close), atoms), mark));
      i = close + delimiter.length;
      matched = true;
      break;
    }
    if (matched) continue;
    plain += char;
    i++;
  }
  flush();
  return out;
}

/** {@link parseInline} as a block's content: no break at the edges, equal neighbours joined. */
function inlineContent(text: string, atoms: Atoms): AdfNode[] {
  const nodes: AdfNode[] = [];
  for (const node of parseInline(text, atoms)) {
    const last = nodes[nodes.length - 1];
    if (
      last?.type === "text" &&
      node.type === "text" &&
      JSON.stringify(last.marks ?? []) === JSON.stringify(node.marks ?? [])
    ) {
      nodes[nodes.length - 1] = { ...last, text: `${last.text}${node.text}` };
    } else {
      nodes.push(node);
    }
  }
  while (nodes[0]?.type === "hardBreak") nodes.shift();
  while (nodes[nodes.length - 1]?.type === "hardBreak") nodes.pop();
  return nodes;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const RULE = /^ {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(\s+|$)/;
const DIVIDER = /^ {0,3}\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** A line's leading tabs as four spaces each, so a tab-indented sublist nests. */
const expandTabs = (line: string): string =>
  line.replace(/^[ \t]+/, (lead) => lead.replace(/\t/g, "    "));

const isTableAt = (lines: readonly string[], i: number): boolean =>
  lines[i].includes("|") &&
  i + 1 < lines.length &&
  lines[i + 1].includes("-") &&
  DIVIDER.test(lines[i + 1]) &&
  tableCells(lines[i]).length === tableCells(lines[i + 1]).length;

/** Whether `lines[i]` starts a block of its own, ending the paragraph above it. */
function startsBlock(lines: readonly string[], i: number): boolean {
  const line = lines[i];
  if (FENCE.test(line) || HEADING.test(line) || RULE.test(line) || /^ {0,3}>/.test(line)) {
    return true;
  }
  const item = ITEM.exec(line);
  if (item && item[3].length > 0 && item[0].length < line.length) return true;
  return isTableAt(lines, i);
}

function parseBlocks(source: readonly string[], atoms: Atoms): AdfNode[] {
  const lines = source.map(expandTabs);
  const out: AdfNode[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (line.trim().length === 0) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const body: string[] = [];
      const close = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
      i++;
      while (i < lines.length && !close.test(source[i])) body.push(source[i++]);
      i++;
      const text = body.join("\n");
      out.push({
        type: "codeBlock",
        ...(fence[2] ? { attrs: { language: fence[2] } } : {}),
        ...(text.length > 0 ? { content: [{ type: "text", text }] } : {}),
      });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const content = inlineContent(heading[2], atoms);
      const level = Math.max(1, heading[1].length - HEADING_SHIFT);
      if (content.length > 0) out.push({ type: "heading", attrs: { level }, content });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push({ type: "rule" });
      i++;
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
        body.push(lines[i++].replace(/^ {0,3}> ?/, ""));
      }
      out.push(...quoteNodes(body, atoms));
      continue;
    }
    if (isTableAt(lines, i)) {
      const rows = [tableCells(lines[i])];
      i += 2;
      while (i < lines.length && lines[i].trim().length > 0 && lines[i].includes("|")) {
        rows.push(tableCells(lines[i++]));
      }
      out.push(tableNode(rows, atoms));
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      i = parseList(lines, source, i, atoms, out);
      continue;
    }
    const text = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim().length > 0 && !startsBlock(lines, i)) {
      text.push(lines[i++].trim());
    }
    // An attachment stands in its own paragraph; with text around it, it is split off.
    let pending: string[] = [];
    const paragraph = (): void => {
      const content = inlineContent(pending.join("\n"), atoms);
      if (content.length > 0) out.push({ type: "paragraph", content });
      pending = [];
    };
    for (const part of text) {
      const block = atoms.takeBlock(part);
      if (block) {
        paragraph();
        out.push(block);
      } else {
        pending.push(part);
      }
    }
    paragraph();
  }
  return out;
}

function quoteNodes(body: readonly string[], atoms: Atoms): AdfNode[] {
  const callout = /^\[!([\w-]+)\]([+-]?)\s*(.*)$/.exec(body[0]?.trim() ?? "");
  if (!callout) {
    const content = fit(parseBlocks(body, atoms), QUOTE_CONTENT);
    return content.length > 0 ? [{ type: "blockquote", content }] : [];
  }
  const content = parseBlocks(body.slice(1), atoms);
  const title = callout[3].trim();
  const kind = callout[1].toLowerCase();
  if (kind === "expand" || callout[2]) {
    const inner = fit(content, EXPAND_CONTENT);
    return [
      {
        type: "expand",
        attrs: { title },
        content: inner.length > 0 ? inner : [{ type: "paragraph", content: [] }],
      },
    ];
  }
  if (title.length > 0) {
    const text = withMark(inlineContent(title, atoms), { type: "strong" });
    content.unshift({ type: "paragraph", content: text });
  }
  const inner = fit(content, PANEL_CONTENT);
  return [
    {
      type: "panel",
      attrs: { panelType: PANEL_CALLOUTS[kind] ?? "info" },
      content: inner.length > 0 ? inner : [{ type: "paragraph", content: [] }],
    },
  ];
}

/** Parses the list starting at `lines[start]` (`source` — with its tabs) into `out`; returns the line after it. */
function parseList(
  lines: readonly string[],
  source: readonly string[],
  start: number,
  atoms: Atoms,
  out: AdfNode[],
): number {
  const first = ITEM.exec(lines[start]) as RegExpExecArray;
  const ordered = /\d/.test(first[2]);
  const items: string[][] = [];
  let i = start;
  while (i < lines.length) {
    const match = ITEM.exec(lines[i]);
    if (!match || RULE.test(lines[i]) || /\d/.test(match[2]) !== ordered) break;
    // The item's text starts after one space; more than four are the text's own.
    const gap = match[3].length === 0 || match[3].length > 4 ? 1 : match[3].length;
    const width = match[1].length + match[2].length + gap;
    const body = [lines[i].slice(width)];
    i++;
    while (i < lines.length) {
      const line = lines[i];
      if (line.trim().length === 0) {
        // A blank line is the item's only when its text goes on after it.
        let next = i + 1;
        while (next < lines.length && lines[next].trim().length === 0) next++;
        if (next >= lines.length || !lines[next].startsWith(" ".repeat(width))) break;
        body.push(...Array<string>(next - i).fill(""));
        i = next;
        continue;
      }
      // The line as written when its indent is spaces: a code's own tabs stay.
      if (source[i].startsWith(" ".repeat(width))) body.push(source[i].slice(width));
      else if (line.startsWith(" ".repeat(width))) body.push(line.slice(width));
      else if (!startsBlock(lines, i) && !ITEM.test(line)) body.push(line.trim());
      else break;
      i++;
    }
    items.push(body);
    // Blank lines between two items leave them one list.
    let next = i;
    while (next < lines.length && lines[next].trim().length === 0) next++;
    if (next > i && next < lines.length && ITEM.test(lines[next])) i = next;
  }
  const checks = items.map((body) => /^\[([ xX])\]\s+(?=\S)/.exec(body[0]));
  if (!ordered && checks.every((check) => check !== null)) {
    const tasks = taskList(items, atoms);
    if (tasks) {
      out.push(tasks);
      return i;
    }
  }
  const content = items.map((body): AdfNode => {
    const inner = fit(parseBlocks(body, atoms), ITEM_CONTENT);
    // An item begins with a text (or an attachment, a code), never with a sublist.
    if (!inner[0] || /List$/.test(inner[0].type)) inner.unshift({ type: "paragraph", content: [] });
    return { type: "listItem", content: inner };
  });
  out.push(
    ordered
      ? { type: "orderedList", attrs: { order: parseInt(first[2], 10) }, content }
      : { type: "bulletList", content },
  );
  return i;
}

/** A checklist of one-paragraph items and nested checklists; `null` — an item holds more. */
function taskList(items: readonly (readonly string[])[], atoms: Atoms): AdfNode | null {
  const content: AdfNode[] = [];
  // Tried on throw-away atoms first: a refused attempt must not spend the real ones.
  const simple = items.every((body) =>
    parseBlocks(body, new Atoms()).every((block, i) =>
      i === 0 ? block.type === "paragraph" : block.type === "taskList",
    ),
  );
  if (!simple) return null;
  for (const body of items) {
    const check = /^\[([ xX])\]\s+/.exec(body[0]) as RegExpExecArray;
    const blocks = parseBlocks([body[0].slice(check[0].length), ...body.slice(1)], atoms);
    const [text, ...nested] = blocks;
    content.push({
      type: "taskItem",
      attrs: { localId: localId(), state: check[1] === " " ? "TODO" : "DONE" },
      ...(text?.type === "paragraph" ? { content: text.content } : {}),
    });
    content.push(...nested);
  }
  return { type: "taskList", attrs: { localId: localId() }, content };
}

/** A table line's cells, split at the bars that are neither escaped nor in a code span. */
function tableCells(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  const text = line.trim().replace(/^\|/, "");
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\" && text[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (text[i] === "|") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += text[i];
    }
  }
  if (cell.trim().length > 0) cells.push(cell.trim());
  return cells;
}

function tableNode(rows: readonly (readonly string[])[], atoms: Atoms): AdfNode {
  const width = rows[0].length;
  const headed = rows[0].some((cell) => cell.length > 0);
  const row = (cells: readonly string[], type: string): AdfNode => ({
    type: "tableRow",
    content: Array.from({ length: width }, (_, i) => ({
      type,
      attrs: {},
      content: [{ type: "paragraph", content: inlineContent(cells[i] ?? "", atoms) }],
    })),
  });
  return {
    type: "table",
    attrs: { isNumberColumnEnabled: false, layout: "default" },
    content: [
      ...(headed ? [row(rows[0], "tableHeader")] : []),
      ...(headed || rows.length > 1
        ? rows.slice(1).map((cells) => row(cells, "tableCell"))
        : [row([], "tableCell")]),
    ],
  };
}

// What each container takes; Jira refuses a document with anything else in it.
const ITEM_CONTENT = new Set([
  "paragraph",
  "bulletList",
  "orderedList",
  "codeBlock",
  "mediaSingle",
]);
const QUOTE_CONTENT = new Set([
  "paragraph",
  "bulletList",
  "orderedList",
  "codeBlock",
  "mediaSingle",
  "mediaGroup",
]);
const PANEL_CONTENT = new Set([...QUOTE_CONTENT, "heading", "taskList", "rule", "blockCard"]);
const EXPAND_CONTENT = new Set([...PANEL_CONTENT, "blockquote", "panel", "table", "embedCard"]);

/** `nodes` with those the container does not take reduced to what it does. */
function fit(nodes: readonly AdfNode[], allowed: ReadonlySet<string>): AdfNode[] {
  return nodes.flatMap((node): AdfNode[] => {
    if (allowed.has(node.type)) return [node];
    switch (node.type) {
      case "heading":
        return [{ type: "paragraph", content: withMark(node.content ?? [], { type: "strong" }) }];
      case "rule":
        return [];
      case "taskList":
        return [
          {
            type: "bulletList",
            content: (node.content ?? []).map((item) => ({
              type: "listItem",
              content:
                item.type === "taskList"
                  ? [{ type: "paragraph", content: [] }, ...fit([item], allowed)]
                  : [
                      {
                        type: "paragraph",
                        content: [
                          { type: "text", text: item.attrs?.state === "DONE" ? "[x] " : "[ ] " },
                          ...(item.content ?? []),
                        ],
                      },
                    ],
            })),
          },
        ];
      case "table":
        return (node.content ?? []).map((row) => ({
          type: "paragraph",
          content: (row.content ?? []).flatMap((cell, i) => [
            ...(i > 0 ? [{ type: "text", text: " | " }] : []),
            ...(cell.content?.[0]?.content ?? []),
          ]),
        }));
      case "blockquote":
      case "panel":
      case "expand":
        return fit(node.content ?? [], allowed);
      default: {
        const text = atomText(node);
        return text ? [{ type: "paragraph", content: [{ type: "text", text }] }] : [];
      }
    }
  });
}

/** `markdown` as a document, nothing of an earlier one kept. */
export function markdownToAdf(markdown: string): AdfNode {
  return { type: "doc", version: 1, content: parseBlocks(markdown.split("\n"), new Atoms()) };
}

/** `markdown` in the one form every writing of the same description shares. */
export function canonicalMarkdown(markdown: string): string {
  return adfToMarkdown(markdownToAdf(markdown));
}

/** Canonical forms met so far: every redraw compares the same few texts. */
const canonical = new Map<string, string>();

function canonicalOf(text: string): string {
  let form = canonical.get(text);
  if (form === undefined) {
    if (canonical.size > 2000) canonical.clear();
    form = canonicalMarkdown(text);
    canonical.set(text, form);
  }
  return form;
}

/**
 * Whether two descriptions say the same, however they are written — the list marker,
 * blank lines and escapes do not count.
 */
export function sameDescription(a: string, b: string): boolean {
  return a.trim() === b.trim() || canonicalOf(a) === canonicalOf(b);
}

// --- Merging -------------------------------------------------------------------------

/** The longest common subsequence of two lists, as pairs of indices. */
export function commonPairs(a: readonly string[], b: readonly string[]): [number, number][] {
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i][j] =
        a[i] === b[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (lengths[i + 1][j] >= lengths[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/** The blocks of `markdown`, each in its canonical form. */
const canonicalBlocks = (markdown: string): string[] =>
  parseBlocks(markdown.split("\n"), new Atoms()).map((node) => blockToMarkdown(node));

/**
 * The document `current` (what Jira holds) brought to say `markdown`: the blocks whose
 * text did not change stay as they were, whatever is in them, the rest are written anew
 * with the mentions, attachments, … of the blocks they replace put back where the text
 * still names them. `null` for an empty text — no description.
 */
export function mergeAdf(current: unknown, markdown: string): AdfNode | null {
  const doc = current as AdfNode | null | undefined;
  const before = doc && Array.isArray(doc.content) ? doc.content : [];
  if (markdown.trim().length === 0) return null;
  // A block may read as several (a layout's columns): it stays only when all of them do.
  const parts = before.map((node) => canonicalBlocks(blockToMarkdown(node)));
  const flat = parts.flatMap((texts, node) => texts.map((text) => ({ text, node })));
  const after = canonicalBlocks(markdown);
  const pairs = commonPairs(
    flat.map((part) => part.text),
    after,
  );
  const matches = new Map<number, number[]>();
  for (const [i, j] of pairs) matches.set(flat[i].node, [...(matches.get(flat[i].node) ?? []), j]);
  const keptAt = new Map<number, number>();
  const covered = new Set<number>();
  for (const [node, at] of matches) {
    const whole = at.length === parts[node].length && at[at.length - 1] - at[0] === at.length - 1;
    if (!whole) continue;
    keptAt.set(at[0], node);
    for (const j of at) covered.add(j);
  }
  const kept = new Set(keptAt.values());
  const atoms = new Atoms(before.filter((_, node) => !kept.has(node)));
  // The same parse as `after`, with the atoms: its blocks are counted by their text, as an
  // attachment put back is still one block. The kept ones' texts are parsed on no atoms.
  const content: AdfNode[] = [];
  for (let j = 0; j < after.length; j++) {
    const node = keptAt.get(j);
    if (node !== undefined) content.push(before[node]);
    else if (!covered.has(j)) content.push(...parseBlocks(after[j].split("\n"), atoms));
  }
  return { type: "doc", version: 1, content };
}
