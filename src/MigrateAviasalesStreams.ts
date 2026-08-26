/**
 * TEMPORARY one-off migration (remove once run).
 *
 * Copies the legacy Aviasales feature notes from `Aviasales/Фичи/<YYYY>/<sN>/`
 * into the canonical Axonite Projects layout under the `aviasales` project:
 * `<root>/aviasales/Streams/<YYYY>/<MM>/<Title>/<Title>.md`.
 *
 * Copy-only and non-destructive by contract: it never deletes, moves, or
 * overwrites anything. Source files are read but left untouched; a target that
 * already exists (or whose title already has a stream) is skipped, not replaced.
 *
 * The legacy `status` frontmatter is unreliable (it often stays "В работе" for
 * finished items), so the real status is taken from the emoji in the filename
 * (⏳/✅/⛔/…); `created` comes from the legacy `started` date; `title`, `period`
 * and `jira` are preserved, and the note body is carried over verbatim.
 *
 * To remove: delete this file and the `migrate-aviasales-streams` command in
 * `main.ts`.
 */
import { App, Notice, TAbstractFile, TFolder } from "obsidian";
import {
  AxoniteProjectsSettings,
  STREAM_STATUS_EMOJI,
  STREAM_STATUS_LABELS,
  StreamStatus,
} from "@/settings";
import { formatDateTime, pad2 } from "@/datetime";
import { buildStreamPaths, sanitizePathName } from "@/layout";
import { ProjectsRepository } from "@/repository";

/** Vault-relative folder holding the legacy feature notes. */
const SOURCE_FOLDER = "Aviasales/Фичи";
/** Project folder (under the configured root) the legacy streams belong to. */
const TARGET_PROJECT = "aviasales";

interface MigrationSummary {
  created: string[];
  skipped: { path: string; reason: string }[];
  failed: { path: string; error: string }[];
}

/**
 * Runs the migration and reports the outcome via a notice (details to console).
 * Safe to run repeatedly — already-migrated streams are skipped.
 */
export async function migrateAviasalesStreams(
  app: App,
  settings: AxoniteProjectsSettings,
  repository: ProjectsRepository,
): Promise<void> {
  const root = settings.rootFolder.trim();
  if (root.length === 0) {
    new Notice("Axonite Projects: корневая папка не задана в настройках.");
    return;
  }
  if (!(app.vault.getAbstractFileByPath(`${root}/${TARGET_PROJECT}`) instanceof TFolder)) {
    new Notice(`Axonite Projects: проект «${TARGET_PROJECT}» не найден в «${root}».`);
    return;
  }

  const sources = app.vault
    .getMarkdownFiles()
    .filter((file) => file.path.startsWith(`${SOURCE_FOLDER}/`))
    .sort((a, b) => a.path.localeCompare(b.path));

  if (sources.length === 0) {
    new Notice(`Axonite Projects: в «${SOURCE_FOLDER}» нет заметок для переноса.`);
    return;
  }

  // Titles of streams already present in the project — used to avoid duplicating
  // a stream that was created earlier (possibly under a different month).
  const existingTitles = new Set<string>();
  try {
    for (const project of repository.buildTree().projects) {
      if (project.folder !== TARGET_PROJECT && project.name !== TARGET_PROJECT) continue;
      for (const stream of project.streams) existingTitles.add(sanitizePathName(stream.title));
    }
  } catch {
    // No tree yet — fall back to per-path existence checks below.
  }

  const summary: MigrationSummary = { created: [], skipped: [], failed: [] };

  for (const file of sources) {
    try {
      const content = await app.vault.read(file);
      const { fmLines, body } = splitFrontmatter(content);

      const title = readField(fmLines, "title") || titleFromFilename(file.basename);
      if (!title) {
        summary.skipped.push({ path: file.path, reason: "не удалось определить заголовок" });
        continue;
      }

      const folder = sanitizePathName(title);
      if (existingTitles.has(folder)) {
        summary.skipped.push({ path: file.path, reason: `стрим «${title}» уже существует` });
        continue;
      }

      const { year, month, created } = resolveCreated(readField(fmLines, "started"));
      const status = resolveStatus(file.basename, readField(fmLines, "status"));
      const period = readField(fmLines, "period");
      const jira = readField(fmLines, "jira");

      const { folder: dir, notePath } = buildStreamPaths(root, TARGET_PROJECT, year, month, folder);
      if (app.vault.getAbstractFileByPath(notePath)) {
        summary.skipped.push({ path: file.path, reason: `${notePath} уже существует` });
        continue;
      }

      await ensureFolder(app, dir);
      await app.vault.create(
        notePath,
        buildStreamNote({ title, status, created, period, jira, body }),
      );
      existingTitles.add(folder);
      summary.created.push(notePath);
    } catch (error) {
      summary.failed.push({ path: file.path, error: String(error) });
    }
  }

  console.warn("Axonite Projects — миграция стримов Aviasales", summary);
  new Notice(
    `Перенос завершён: создано — ${summary.created.length}, пропущено — ${summary.skipped.length}` +
      (summary.failed.length > 0 ? `, ошибок — ${summary.failed.length}` : "") +
      ". Подробности в консоли.",
  );
}

/** Splits a note into its frontmatter lines and the body after the closing `---`. */
function splitFrontmatter(content: string): { fmLines: string[]; body: string } {
  const lines = content.split("\n");
  if (lines[0]?.trim() !== "---") return { fmLines: [], body: content };
  const close = lines.findIndex((line, i) => i > 0 && line.trim() === "---");
  if (close === -1) return { fmLines: [], body: content };
  return { fmLines: lines.slice(1, close), body: lines.slice(close + 1).join("\n") };
}

/** Reads a simple `key: value` field from frontmatter lines, unquoting the value. */
function readField(fmLines: string[], key: string): string {
  const re = new RegExp(`^${key}\\s*:\\s*(.*)$`);
  for (const line of fmLines) {
    const match = re.exec(line);
    if (match)
      return match[1]
        .trim()
        .replace(/^"(.*)"$/, "$1")
        .trim();
  }
  return "";
}

/** Title from a `NN - 🔵 ⏳ Title` filename: drops the index prefix and leading emoji. */
function titleFromFilename(basename: string): string {
  return basename
    .replace(/^\s*\d+\s*-\s*/, "")
    .replace(/^[\s\p{Extended_Pictographic}️]+/u, "")
    .trim();
}

/** Maps the legacy `started` date to the `<YYYY>/<MM>` layout and a `created` datetime. */
function resolveCreated(started: string): { year: string; month: string; created: string } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(started);
  if (match) {
    return { year: match[1], month: match[2], created: `${started}T00:00:00` };
  }
  const now = new Date();
  return {
    year: now.getFullYear().toString(),
    month: pad2(now.getMonth() + 1),
    created: formatDateTime(now),
  };
}

/** Resolves the real status from the filename emoji, falling back to the legacy label. */
function resolveStatus(basename: string, label: string): StreamStatus {
  for (const [status, emoji] of Object.entries(STREAM_STATUS_EMOJI)) {
    if (basename.includes(emoji)) return status as StreamStatus;
  }
  if (basename.includes("⏸")) return "paused";
  // Legacy spelling of "active" — the canonical emoji is now ▶️.
  if (basename.includes("⏳")) return "active";
  for (const [status, statusLabel] of Object.entries(STREAM_STATUS_LABELS)) {
    if (label === statusLabel) return status as StreamStatus;
  }
  return "backlog";
}

/** Quotes a YAML scalar only when it carries characters that could be misread. */
function yamlValue(value: string): string {
  const needsQuote =
    /^\s|\s$/.test(value) || /[:#"'[\]{}|>&*!?,]/.test(value) || /^[-?]/.test(value);
  return needsQuote ? `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : value;
}

interface NoteParts {
  title: string;
  status: StreamStatus;
  created: string;
  period: string;
  jira: string;
  body: string;
}

/** Assembles the new stream note: canonical frontmatter plus the verbatim body. */
function buildStreamNote({ title, status, created, period, jira, body }: NoteParts): string {
  const front = [
    "---",
    `title: ${yamlValue(title)}`,
    `project: "[[${TARGET_PROJECT}]]"`,
    `status: ${status}`,
    `created: ${created}`,
    `updated: ${created}`,
    `period:${period ? ` ${yamlValue(period)}` : ""}`,
  ];
  if (jira) front.push(`jira: ${jira}`);
  front.push("---");

  const result = `${front.join("\n")}\n${body.replace(/^\n+/, "")}`;
  return result.endsWith("\n") ? result : `${result}\n`;
}

/** Creates `path` and any missing parent folders (idempotent). */
async function ensureFolder(app: App, path: string): Promise<void> {
  const segments = path.split("/");
  let current = "";
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    const existing: TAbstractFile | null = app.vault.getAbstractFileByPath(current);
    if (existing instanceof TFolder) continue;
    await app.vault.createFolder(current);
  }
}
