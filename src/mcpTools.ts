import { App, EventRef, getFrontMatterInfo, TFile } from "obsidian";
import { dependencyAllowed } from "@/gantt";
import { sanitizePathName } from "@/layout";
import type { McpTool } from "@/mcpServer";
import {
  asIsoDate,
  editTodoTasks,
  parseScheduleChangeMessage,
  parseTodoTasks,
  Project,
  readStreamSection,
  Stream,
  StreamDates,
  StreamSection,
  TodoEdit,
  writeStreamSection,
} from "@/model";
import { formatDate } from "@/datetime";
import {
  editStreamLinks,
  linksSectionIsTable,
  NewStreamLink,
  parseStreamLinks,
} from "@/streamLinks";
import type { ProjectsRepository } from "@/repository";
import { STREAM_PRIORITIES, STREAM_STATUSES, StreamPriority, StreamStatus } from "@/settings";
import { parseSubstreamMirror } from "@/substreamLog";
import {
  isOpenTask,
  placeOf,
  planAssigneeFor,
  planEstimateFor,
  plannedTask,
  planStatusFor,
  planValueFor,
  trackerChanges,
  withPlannedSprints,
} from "@/sprintPlan";
import type { Sprint } from "@/teams";
import { burndownTeam } from "@/burndown";
import { markForeignTasks, streamEpicOf, withForeignOnOwnSprints } from "@/foreignTasks";
import { autoLayoutPositions } from "@/taskLayout";
import {
  filterTasks,
  gatherPlacement,
  isTrackerTask,
  PLAN_NONE,
  placeTasks,
  prunePositions,
  StreamTask,
  TASK_FLAGS,
  TASK_STATUSES,
  TaskFilter,
  TaskFlag,
  TaskPosition,
  TaskStatus,
  taskDependencyTargets,
} from "@/tasks";

/**
 * The tools of the plugin's MCP server (Задача 24): an agent reads projects, streams,
 * persons and tasks, and sketches a stream's decomposition — local draft tasks with
 * links, estimates and descriptions, nothing sent to Jira. Every write goes through
 * {@link ProjectsRepository}, one at a time, and a tool answers only once Obsidian has
 * indexed what it wrote, so the next read sees it.
 */

/** What the tools need from the plugin. */
export interface McpHost {
  app: App;
  repository: ProjectsRepository;
  /** The positions stored for a stream's tasks on its tasks screen. */
  taskPositions(stream: string): Record<string, TaskPosition>;
  /** Stores them and redraws the stream's open tasks screen. */
  saveTaskPositions(stream: string, positions: Record<string, TaskPosition>): void;
  /** The tasks screens' filter (the automatic layout lays out the visible tasks). */
  taskFilter(): TaskFilter;
  /**
   * Writes a stream's `start` / `end` (`null` clears them) the way the Gantt does: a 📅
   * change-log entry ending with `reason`, copied into the parent's log. Resolves once the
   * copy is written too; returns whether the dates changed.
   */
  setStreamDates(path: string, dates: StreamDates | null, reason?: string): Promise<boolean>;
  /** Appends an entry to a stream's change log; resolves once the parent's copy is written too. */
  addStreamLog(path: string, text: string): Promise<void>;
}

/** How to use the server, sent to the agent on `initialize`. */
export const MCP_INSTRUCTIONS = [
  "Axonite Projects — плагин Obsidian для ведения проектов: проекты → стримы (направления работ) → задачи стрима.",
  "Всё хранится заметками Markdown в волте; идентификатор стрима и задачи — путь заметки в волте (например «Projects/Pay/Streams/2026/11/Оплата/Tasks/API.md»).",
  "План проекта — Гант стримов: у стрима сроки start / end (YYYY-MM-DD, включительно), статус (backlog → active → paused / blocked → done / canceled), приоритет, depends_on (finish-to-start: стрим начинается после конца тех, кого ждёт). Вложенность — один уровень: подстрим (этап) у стрима верхнего уровня. Связи: стрим не связывают с его подстримом, а подстрим может быть предшественником только подстрима того же стрима.",
  "Планирование: прочитай проект (list_streams), затем создай стрим и его подстримы одним вызовом create_streams — с parent, сроками и depends_on; правь их update_stream (сроки — с причиной reason, она попадёт в лог). У стрима и подстрима есть цель (goal: зачем, какой результат) и DoD (dod: проверяемый критерий завершения) — задавай их, когда они ясны. Нарушения связей по датам не запрещены — Гант рисует их красным; держи сроки согласованными.",
  "Декомпозиция стрима: прочитай стрим (get_stream) и его задачи (list_tasks), затем создай черновики одним вызовом create_tasks — со связями depends_on (задача ждёт перечисленные), предварительной оценкой estimate в story points (1, 2, 3, 5, 8, 13) и коротким описанием там, где названия мало.",
  "Новые задачи локальные: сами в Jira не уходят, в эпике стрима их создаёт человек кнопкой «Отправить в Jira». Флаг draft — задача не проработана; снимай его (update_task, remove_flags) только когда ясно, что сделать и как проверить готовность, и есть оценка. Флаг attention — вопрос к человеку: задай его в описании одной строкой «Вопрос: …». Флаг blocked — задача заблокирована извне. Флаг out_of_scope — задача эпика, которая стриму не нужна: она не входит в его объём, burndown и прогноз; ставь его только по просьбе человека.",
  "У стрима есть чек-лист ToDo (мелкие дела, не задачи: задачи — create_tasks) и таблица ссылок (тредики, страницы, макеты, задачи Jira) — get_stream отдаёт их полями todo и links, update_stream правит (todo_add / todo_done / todo_reopen / todo_remove, links_add / links_remove), create_streams задаёт сразу (todo, links).",
  "Пункт ToDo отвечает на вопрос «что нужно сделать?»: одно действие, начинается с глагола в неопределённой форме, коротко — до 6–8 слов, без пояснений и точки в конце. Хорошо: «Согласовать макет оплаты с дизайном», «Завести эпик в Jira». Плохо: «Макет оплаты», «Нужно не забыть обсудить с командой, как мы будем…». Не влезает в строку — значит, это задача (create_tasks) или несколько пунктов.",
  "Лог стрима — его история для людей и отчётов: заметный результат, решение, договорённость или препятствие запиши add_stream_log — коротко, по факту, одна запись на событие. Смену статуса и сроков и отметки ToDo плагин пишет в лог сам.",
  "Описания читают люди — пиши коротко и только то, чего не видно из названия и полей. Задача: 1–3 предложения, что сделать; критерий готовности — списком, только если он не очевиден; всего не больше 8 строк. Стрим: 2–5 строк, что это за работа; цель, DoD, ToDo и ссылки — в свои поля, не в описание.",
  "В описание не пиши: пересказ стрима, проекта и соседних задач; название, оценку, исполнителя, связи и флаги (они в полях); общие слова («обеспечить качество», «согласовать с командой», «протестировать»); риски, альтернативы и планы на всякий случай; пустые разделы и заголовки ради шаблона. Нечего добавить к названию — не передавай description вовсе. Не знаешь — не выдумывай: поставь attention и спроси.",
  "Описание — Markdown; заголовки ### и мельче — только если без них не прочесть (# и ## понижаются автоматически).",
  "Ход работы по задаче — status (update_task): todo → in_progress → review → done, canceled — отказались. Спринт задачи — sprint (спринты даёт list_sprints), визуальная группа на доске — group или group_tasks для нескольких сразу; layout_tasks раскладывает доску заново.",
  "Задачи из Jira (tracked: true): название и описание у них не меняются. status, estimate, assignee и sprint пишутся черновиком плана, связи (add_depends_on / remove_depends_on) — в заметку; в Jira ничего не уходит, изменения видны в jira_changes; discard_jira_changes отменяет их все. Связь с локальной задачей остаётся локальной, связь с задачей другой команды (other_team) — тоже: такие связи видны в local_depends_on. Отправляет изменения в Jira только человек — кнопкой в плагине, инструмента для этого нет. Задачи есть у стримов верхнего уровня и их подстримов (can_have_tasks: true): задачи подстрима (этапа) лежат в стриме с полем substream — их видно и на доске стрима, и на доске подстрима; связи между задачами разных этапов одного стрима допустимы.",
  "Стрим, связанный с эпиком Jira (epic), меняй осторожно: его задачи приходят из Jira. Удалить (delete_stream) можно только пустой набросок.",
].join("\n");

/** At most this many tasks are created by one `create_tasks` call. */
const MAX_BATCH = 60;

/** At most this many streams are created by one `create_streams` call. */
const MAX_STREAM_BATCH = 40;

/** How long a write waits for Obsidian to index the notes it touched, ms. */
const INDEX_TIMEOUT = 3000;

/** The stream log entries `get_stream` returns by default. */
const DEFAULT_LOG_ENTRIES = 10;

/** A wrong argument or a refused change: reported to the agent as the tool's error. */
export class McpToolError extends Error {}

// --- Arguments -------------------------------------------------------------------------

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new McpToolError(`Нужен непустой «${key}».`);
  }
  return value.trim();
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new McpToolError(`«${key}» — строка.`);
  return value;
}

/** A string argument that may be `null` (to clear): `undefined` when absent. */
function nullableString(args: Record<string, unknown>, key: string): string | null | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new McpToolError(`«${key}» — строка или null.`);
  return value;
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new McpToolError(`«${key}» — true или false.`);
  return value;
}

function stringList(value: unknown, what: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new McpToolError(`«${what}» — список строк.`);
  }
  return (value as string[]).map((item) => item.trim()).filter((item) => item.length > 0);
}

function flagList(value: unknown, what: string): TaskFlag[] {
  const flags = stringList(value, what);
  for (const flag of flags) {
    if (!(TASK_FLAGS as readonly string[]).includes(flag)) {
      throw new McpToolError(
        `Неизвестный флаг «${flag}» в «${what}»: есть ${TASK_FLAGS.join(", ")}.`,
      );
    }
  }
  return flags as TaskFlag[];
}

/** An estimate in story points: a finite number ≥ 0, `null` to clear, `undefined` when absent. */
function estimateOf(value: unknown, what: string): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new McpToolError(`«${what}» — число story points не меньше 0.`);
  }
  return value;
}

/** A calendar day `YYYY-MM-DD`; `undefined` when absent. */
function dayOf(value: unknown, what: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  const day = typeof value === "string" ? asIsoDate(value) : undefined;
  if (
    typeof value !== "string" ||
    day === undefined ||
    day !== value.trim() ||
    Number.isNaN(Date.parse(`${day}T00:00:00`))
  ) {
    throw new McpToolError(`«${what}» — дата YYYY-MM-DD.`);
  }
  return day;
}

/** The dates of `start` / `end`: both or neither, the start not after the end. */
function datesOf(
  start: string | undefined,
  end: string | undefined,
  what: string,
): StreamDates | undefined {
  if (start === undefined && end === undefined) return undefined;
  if (start === undefined || end === undefined) {
    throw new McpToolError(`${what}: нужны оба срока, start и end.`);
  }
  if (start > end) throw new McpToolError(`${what}: start ${start} позже end ${end}.`);
  return { start, end };
}

function statusOf(value: unknown, what: string): StreamStatus | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !(STREAM_STATUSES as readonly string[]).includes(value)) {
    throw new McpToolError(`«${what}» — один из статусов: ${STREAM_STATUSES.join(", ")}.`);
  }
  return value as StreamStatus;
}

function taskStatusOf(value: unknown, what: string): TaskStatus | undefined {
  if (value === undefined || value === null) return undefined;
  const name = typeof value === "string" ? value.trim() : value;
  if (name === "cancelled") return "canceled";
  if (typeof name !== "string" || !(TASK_STATUSES as readonly string[]).includes(name)) {
    throw new McpToolError(`«${what}» — один из статусов задачи: ${TASK_STATUSES.join(", ")}.`);
  }
  return name as TaskStatus;
}

function taskStatusList(value: unknown, what: string): TaskStatus[] {
  return stringList(value, what).map((item) => taskStatusOf(item, what) as TaskStatus);
}

function priorityOf(value: unknown, what: string): StreamPriority | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !(STREAM_PRIORITIES as readonly string[]).includes(value)) {
    throw new McpToolError(`«${what}» — один из приоритетов: ${STREAM_PRIORITIES.join(", ")}.`);
  }
  return value as StreamPriority;
}

/** `Foo.md` for `Foo`, as an agent may drop the extension of a path. */
function withMd(path: string): string {
  return path.endsWith(".md") ? path : `${path}.md`;
}

function sameText(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
}

/** A person's name with its words sorted, so «Фамилия Имя» finds «Имя Фамилия». */
function nameKey(name: string): string {
  return name.trim().toLocaleLowerCase().split(/\s+/).sort().join(" ");
}

/**
 * The description as the task note keeps it: `#` / `##` headings (outside code fences)
 * demoted two levels, since a `##` heading would end the `## Описание` section.
 */
export function demoteHeadings(text: string): string {
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      return !fenced && /^#{1,2}\s/.test(line) ? `##${line}` : line;
    })
    .join("\n");
}

/**
 * An agent's text as the body of one change-log entry. The log section ends at any
 * heading and splits at any line that is only a date (`parseLogEntries`), so a heading
 * becomes bold (inside a code block it is indented) and a bare date line gets a colon.
 */
export function logEntryText(text: string): string {
  let fenced = false;
  return text
    .trim()
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (/^\s*\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?\s*$/.test(line)) return `${line.trimEnd()}:`;
      const heading = /^#{1,6}\s+(.*)$/.exec(line);
      if (!heading) return line;
      if (fenced) return ` ${line}`;
      const title = heading[1].replace(/\s+#+\s*$/, "").trim();
      return title.length > 0 ? `**${title}**` : "";
    })
    .join("\n");
}

/** Whether the `## ToDo` section holds nothing but checkbox items, so {@link parseTodoTasks} tells all of it. */
function todoSectionIsList(content: string): boolean {
  return (readStreamSection(content, "ToDo") ?? "")
    .split("\n")
    .every((line) => line.trim() === "" || /^\s*[-*+]\s+\[[ xX]\]/.test(line));
}

/**
 * A note's body without its frontmatter and without the `## Логи`, `## Цель` and
 * `## DoD` sections (the last two are given as fields of their own, {@link streamGoalJson}),
 * nor `## ToDo` and `## Ссылки` while they hold only their list and table (given as
 * `todo` and `links`, {@link streamNoteJson}).
 */
export function streamBody(content: string): string {
  const info = getFrontMatterInfo(content);
  const sections: StreamSection[] = [
    "Логи",
    "Цель",
    "DoD",
    ...(todoSectionIsList(content) ? (["ToDo"] as const) : []),
    ...(linksSectionIsTable(content) ? (["Ссылки"] as const) : []),
  ];
  return sections
    .reduce((body, name) => writeStreamSection(body, name, null), content.slice(info.contentStart))
    .trim();
}

/** A stream note's goal, DoD, ToDo, links and the rest of its body, as answered to the agent. */
function streamNoteJson(content: string): Record<string, unknown> {
  return {
    ...streamGoalJson(content),
    todo: parseTodoTasks(content).map((task) => ({ text: task.text, done: task.done })),
    links: parseStreamLinks(content),
    body: streamBody(content),
  };
}

/** The `todo_*` arguments of `update_stream` as a {@link TodoEdit}, or `undefined` when none is given. */
function todoEditOf(args: Record<string, unknown>): TodoEdit | undefined {
  const edit: TodoEdit = {
    add: stringList(args.todo_add, "todo_add"),
    complete: stringList(args.todo_done, "todo_done"),
    reopen: stringList(args.todo_reopen, "todo_reopen"),
    remove: stringList(args.todo_remove, "todo_remove"),
  };
  return Object.values(edit).some((list) => list.length > 0) ? edit : undefined;
}

/** A list of links to add, each `{ url, title?, description? }`. */
function linkList(value: unknown, what: string): NewStreamLink[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new McpToolError(`${what} — список ссылок.`);
  return value.map((raw, index) => {
    const at = `${what}[${index}]`;
    if (typeof raw === "string") {
      if (raw.trim().length === 0) throw new McpToolError(`${at}: пустой url.`);
      return { url: raw.trim() };
    }
    if (typeof raw !== "object" || raw === null) {
      throw new McpToolError(`${at} — объект { url, title?, description? }.`);
    }
    const link = raw as Record<string, unknown>;
    const url = optionalString(link, "url")?.trim();
    if (!url) throw new McpToolError(`${at}: нет url.`);
    const title = optionalString(link, "title")?.trim() || undefined;
    const description = optionalString(link, "description")?.trim() || undefined;
    return {
      url,
      ...(title !== undefined ? { title } : {}),
      ...(description !== undefined ? { description } : {}),
    };
  });
}

/** A stream note's goal and DoD as answered to the agent: only the sections that have text. */
export function streamGoalJson(content: string): { goal?: string; dod?: string } {
  const goal = readStreamSection(content, "Цель");
  const dod = readStreamSection(content, "DoD");
  return { ...(goal ? { goal } : {}), ...(dod ? { dod } : {}) };
}

// --- Batch planning (pure) ---------------------------------------------------------------

/** One task of a `create_tasks` call, its arguments checked. */
export interface DraftTask {
  ref?: string;
  title: string;
  description?: string;
  estimate?: number;
  flags: TaskFlag[];
  assignee?: string;
  /** The substream (a stage of the stream) the task goes into: its path or title. */
  substream?: string;
  dependsOn: string[];
}

/** What a draft waits for: other drafts of the batch (indices) and existing tasks (paths). */
export interface DraftLinks {
  drafts: number[];
  existing: string[];
}

/**
 * Resolves the drafts' `depends_on` — a `ref` of the batch, the path of an existing task
 * of the stream, the title of an existing task, else the title of another draft — and
 * orders the drafts so that each comes after the drafts it waits for.
 *
 * @throws {McpToolError} on an unknown or ambiguous reference, or a cycle.
 */
export function planDrafts(
  drafts: readonly DraftTask[],
  existing: readonly StreamTask[],
): { links: DraftLinks[]; order: number[] } {
  const refs = new Map<string, number>();
  drafts.forEach((draft, index) => {
    if (draft.ref === undefined) return;
    if (refs.has(draft.ref)) throw new McpToolError(`ref «${draft.ref}» повторяется.`);
    refs.set(draft.ref, index);
  });
  const byPath = new Map(existing.map((task) => [task.path, task]));

  const links = drafts.map((draft, index): DraftLinks => {
    const out: DraftLinks = { drafts: [], existing: [] };
    for (const entry of draft.dependsOn) {
      const ref = refs.get(entry);
      if (ref !== undefined) {
        if (ref === index) throw new McpToolError(`«${draft.title}» не может ждать саму себя.`);
        if (!out.drafts.includes(ref)) out.drafts.push(ref);
        continue;
      }
      const known = byPath.get(entry) ?? byPath.get(withMd(entry));
      if (known) {
        if (!out.existing.includes(known.path)) out.existing.push(known.path);
        continue;
      }
      const titled = existing.filter((task) => sameText(task.title, entry));
      if (titled.length > 1) {
        throw new McpToolError(
          `В стриме несколько задач «${entry}» — укажи путь: ${titled.map((task) => task.path).join(", ")}.`,
        );
      }
      if (titled.length === 1) {
        if (!out.existing.includes(titled[0].path)) out.existing.push(titled[0].path);
        continue;
      }
      const sketched = drafts
        .map((other, at) => (sameText(other.title, entry) ? at : -1))
        .filter((at) => at >= 0 && at !== index);
      if (sketched.length === 1) {
        if (!out.drafts.includes(sketched[0])) out.drafts.push(sketched[0]);
        continue;
      }
      throw new McpToolError(
        sketched.length > 1
          ? `«${entry}» в depends_on у «${draft.title}» неоднозначна — задай задачам ref.`
          : `«${entry}» в depends_on у «${draft.title}»: нет такого ref, пути или задачи стрима.`,
      );
    }
    return out;
  });

  // Kahn's order over the links among the drafts; what is left over sits on a cycle.
  const waiting = links.map((link) => link.drafts.length);
  const order: number[] = [];
  const ready = waiting.flatMap((count, index) => (count === 0 ? [index] : []));
  while (ready.length > 0) {
    const index = ready.shift() as number;
    order.push(index);
    links.forEach((link, other) => {
      if (link.drafts.includes(index) && --waiting[other] === 0) ready.push(other);
    });
  }
  if (order.length < drafts.length) {
    const cycle = drafts.filter((_, index) => !order.includes(index)).map((draft) => draft.title);
    throw new McpToolError(`Связи образуют цикл: ${cycle.join(", ")}.`);
  }
  return { links, order };
}

function parseDraft(raw: unknown, index: number): DraftTask {
  const what = `tasks[${index}]`;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new McpToolError(`${what} — объект.`);
  }
  const args = raw as Record<string, unknown>;
  const title = optionalString(args, "title")?.trim();
  if (!title) throw new McpToolError(`У ${what} нет title.`);
  const ref = optionalString(args, "ref")?.trim() || undefined;
  const estimate = estimateOf(args.estimate, `${what}.estimate`) ?? undefined;
  const description = optionalString(args, "description");
  const assignee = optionalString(args, "assignee")?.trim() || undefined;
  const substream = optionalString(args, "substream")?.trim() || undefined;
  return {
    ...(ref !== undefined ? { ref } : {}),
    title,
    ...(substream !== undefined ? { substream } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(estimate !== undefined ? { estimate } : {}),
    flags: args.flags === undefined ? ["draft"] : flagList(args.flags, `${what}.flags`),
    ...(assignee !== undefined ? { assignee } : {}),
    dependsOn: stringList(args.depends_on, `${what}.depends_on`),
  };
}

/** One stream of a `create_streams` call, its arguments checked. */
export interface DraftStream {
  ref?: string;
  title: string;
  parent?: string;
  dependsOn: string[];
  status?: StreamStatus;
  priority?: StreamPriority;
  dates?: StreamDates;
  type?: string;
  owner?: string;
  performers: string[];
  description?: string;
  goal?: string;
  dod?: string;
  todo: string[];
  links: NewStreamLink[];
}

/** What a reference of a `create_streams` call names: a draft of the batch or an existing stream. */
export type StreamTarget = { draft: number } | { existing: string };

/** The resolved batch: each draft's parent and predecessors, and an order to create them in. */
export interface StreamDraftPlan {
  parents: (StreamTarget | null)[];
  links: DraftLinks[];
  order: number[];
}

/**
 * Resolves the drafts' `parent` and `depends_on` — a `ref` of the batch, the path of an
 * existing stream of the project, the title of an existing stream, else the title of
 * another draft — checks them against the nesting rules the Gantt keeps (one level; no
 * link between a stream and its own substream; a substream precedes only substreams of
 * its own parent — `dependencyAllowed`) and the names (two siblings may not share a
 * note name), and orders the drafts so that parents and predecessors come first.
 *
 * @throws {McpToolError} on an unknown or ambiguous reference, a broken rule, or a cycle.
 */
export function planStreamDrafts(
  drafts: readonly DraftStream[],
  existing: readonly Stream[],
): StreamDraftPlan {
  const refs = new Map<string, number>();
  drafts.forEach((draft, index) => {
    if (draft.ref === undefined) return;
    if (refs.has(draft.ref)) throw new McpToolError(`ref «${draft.ref}» повторяется.`);
    refs.set(draft.ref, index);
  });
  const byPath = new Map(existing.map((stream) => [stream.path, stream]));

  const resolve = (entry: string, index: number, field: string): StreamTarget => {
    const draft = drafts[index];
    const ref = refs.get(entry);
    if (ref !== undefined) {
      if (ref === index)
        throw new McpToolError(`«${draft.title}»: ${field} указывает на сам стрим.`);
      return { draft: ref };
    }
    const known = byPath.get(entry) ?? byPath.get(withMd(entry));
    if (known) return { existing: known.path };
    const titled = existing.filter((stream) => sameText(stream.title, entry));
    if (titled.length > 1) {
      throw new McpToolError(
        `В проекте несколько стримов «${entry}» — укажи путь: ${titled.map((stream) => stream.path).join(", ")}.`,
      );
    }
    if (titled.length === 1) return { existing: titled[0].path };
    const sketched = drafts
      .map((other, at) => (sameText(other.title, entry) ? at : -1))
      .filter((at) => at >= 0 && at !== index);
    if (sketched.length === 1) return { draft: sketched[0] };
    throw new McpToolError(
      sketched.length > 1
        ? `«${entry}» в ${field} у «${draft.title}» неоднозначна — задай стримам ref.`
        : `«${entry}» в ${field} у «${draft.title}»: нет такого ref, пути или стрима проекта.`,
    );
  };
  const keyOf = (target: StreamTarget): string =>
    "draft" in target ? `#draft:${target.draft}` : target.existing;
  const titleOf = (target: StreamTarget): string =>
    "draft" in target
      ? drafts[target.draft].title
      : (byPath.get(target.existing)?.title ?? target.existing);

  const parents = drafts.map((draft, index): StreamTarget | null => {
    if (draft.parent === undefined) return null;
    const parent = resolve(draft.parent, index, "parent");
    const nested =
      "draft" in parent
        ? drafts[parent.draft].parent !== undefined
        : byPath.get(parent.existing)?.parentPath != null;
    if (nested) {
      throw new McpToolError(
        `«${titleOf(parent)}» сам подстрим — «${draft.title}» в него не вложить: вложенность в один уровень.`,
      );
    }
    return parent;
  });

  const parentOf = new Map<string, string>();
  for (const stream of existing) {
    if (stream.parentPath) parentOf.set(stream.path, stream.parentPath);
  }
  parents.forEach((parent, index) => {
    if (parent) parentOf.set(`#draft:${index}`, keyOf(parent));
  });

  const links = drafts.map((draft, index): DraftLinks => {
    const out: DraftLinks = { drafts: [], existing: [] };
    for (const entry of draft.dependsOn) {
      const target = resolve(entry, index, "depends_on");
      if (!dependencyAllowed(keyOf(target), `#draft:${index}`, { parentOf })) {
        throw new McpToolError(
          `«${draft.title}» не может ждать «${titleOf(target)}»: стрим не связывают с его подстримом, а подстрим бывает предшественником только подстримов своего стрима.`,
        );
      }
      if ("draft" in target) {
        if (!out.drafts.includes(target.draft)) out.drafts.push(target.draft);
      } else if (!out.existing.includes(target.existing)) {
        out.existing.push(target.existing);
      }
    }
    return out;
  });

  // Two siblings may not share a note name (the file system ignores case).
  const names = new Map<string, number>();
  drafts.forEach((draft, index) => {
    const parent = parents[index];
    const key = `${parent ? keyOf(parent) : ""}\n${sanitizePathName(draft.title).toLocaleLowerCase()}`;
    const other = names.get(key);
    if (other !== undefined) {
      throw new McpToolError(
        `«${drafts[other].title}» и «${draft.title}» дали бы одно имя заметки — переименуй один.`,
      );
    }
    names.set(key, index);
  });

  // Kahn's order: a parent and the predecessors before the stream.
  const waits = drafts.map((_, index) => {
    const parent = parents[index];
    const before = new Set(links[index].drafts);
    if (parent && "draft" in parent) before.add(parent.draft);
    return before;
  });
  const waiting = waits.map((before) => before.size);
  const order: number[] = [];
  const ready = waiting.flatMap((count, index) => (count === 0 ? [index] : []));
  while (ready.length > 0) {
    const index = ready.shift() as number;
    order.push(index);
    waits.forEach((before, other) => {
      if (before.has(index) && --waiting[other] === 0) ready.push(other);
    });
  }
  if (order.length < drafts.length) {
    const cycle = drafts.filter((_, index) => !order.includes(index)).map((draft) => draft.title);
    throw new McpToolError(`Связи образуют цикл: ${cycle.join(", ")}.`);
  }
  return { parents, links, order };
}

function parseStreamDraft(raw: unknown, index: number): DraftStream {
  const what = `streams[${index}]`;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new McpToolError(`${what} — объект.`);
  }
  const args = raw as Record<string, unknown>;
  const title = optionalString(args, "title")?.trim();
  if (!title) throw new McpToolError(`У ${what} нет title.`);
  const ref = optionalString(args, "ref")?.trim() || undefined;
  const parent = optionalString(args, "parent")?.trim() || undefined;
  const status = statusOf(args.status, `${what}.status`);
  const priority = priorityOf(args.priority, `${what}.priority`);
  const dates = datesOf(
    dayOf(args.start, `${what}.start`),
    dayOf(args.end, `${what}.end`),
    `«${title}»`,
  );
  const type = optionalString(args, "type")?.trim() || undefined;
  const owner = optionalString(args, "owner")?.trim() || undefined;
  const description = optionalString(args, "description");
  const goal = optionalString(args, "goal")?.trim() || undefined;
  const dod = optionalString(args, "dod")?.trim() || undefined;
  return {
    ...(ref !== undefined ? { ref } : {}),
    title,
    ...(parent !== undefined ? { parent } : {}),
    dependsOn: stringList(args.depends_on, `${what}.depends_on`),
    ...(status !== undefined ? { status } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(dates !== undefined ? { dates } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(owner !== undefined ? { owner } : {}),
    performers: stringList(args.performers, `${what}.performers`),
    ...(description !== undefined ? { description } : {}),
    ...(goal !== undefined ? { goal } : {}),
    ...(dod !== undefined ? { dod } : {}),
    todo: stringList(args.todo, `${what}.todo`),
    links: linkList(args.links, `${what}.links`),
  };
}

// --- Index -------------------------------------------------------------------------------

/**
 * Follows Obsidian's metadata cache while a write runs: {@link settle} waits until the
 * cache has parsed the current content of each note (`changed` hands over the content
 * it parsed), so a read right after the write sees it.
 */
class IndexWatch {
  private readonly parsed = new Map<string, string>();
  private readonly waiters = new Set<() => void>();
  private readonly metadataRef: EventRef;
  private readonly renameRef: EventRef;

  constructor(private readonly app: App) {
    this.metadataRef = app.metadataCache.on("changed", (file, data) => {
      this.parsed.set(file.path, data);
      for (const wake of [...this.waiters]) wake();
    });
    this.renameRef = app.vault.on("rename", (file, oldPath) => {
      const data = this.parsed.get(oldPath);
      if (data !== undefined && !this.parsed.has(file.path)) this.parsed.set(file.path, data);
    });
  }

  /** Reads the notes' content now — what {@link settle} needs no wait for. */
  async snapshot(paths: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const path of paths) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile) out.set(path, await this.app.vault.read(file));
    }
    return out;
  }

  /** Waits (at most {@link INDEX_TIMEOUT}) until the cache holds the notes' current content. */
  async settle(paths: readonly string[], before?: ReadonlyMap<string, string>): Promise<void> {
    const deadline = Date.now() + INDEX_TIMEOUT;
    for (const path of paths) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) continue;
      const content = await this.app.vault.read(file);
      if (before?.get(path) === content) continue;
      while (this.parsed.get(path) !== content && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          const wake = (): void => {
            this.waiters.delete(wake);
            window.clearTimeout(timer);
            resolve();
          };
          const timer = window.setTimeout(wake, 100);
          this.waiters.add(wake);
        });
      }
    }
  }

  dispose(): void {
    this.app.metadataCache.offref(this.metadataRef);
    this.app.vault.offref(this.renameRef);
  }
}

// --- Tools -------------------------------------------------------------------------------

interface StreamHome {
  project: Project;
  stream: Stream;
}

interface TaskHome extends StreamHome {
  tasks: StreamTask[];
  task: StreamTask;
}

/** Builds the server's tools over the plugin's repository. */
export function createMcpTools(host: McpHost): McpTool[] {
  const { app, repository } = host;
  let writes: Promise<unknown> = Promise.resolve();

  /** Runs `job` after every write before it, so two agents' writes never interleave. */
  const serialized = <T>(job: () => Promise<T>): Promise<T> => {
    const run = writes.then(job, job);
    writes = run.catch(() => undefined);
    return run;
  };

  /** Runs a write with an {@link IndexWatch} open around it. */
  const writing = <T>(job: (watch: IndexWatch) => Promise<T>): Promise<T> =>
    serialized(async () => {
      const watch = new IndexWatch(app);
      try {
        return await job(watch);
      } finally {
        watch.dispose();
      }
    });

  const projects = (): Project[] => repository.buildTree().projects;

  const findProject = (ref: string): Project => {
    const all = projects();
    const found =
      all.find((project) => project.path === ref || project.path === withMd(ref)) ??
      all.find((project) => sameText(project.name, ref) || sameText(project.folder, ref));
    if (!found) {
      throw new McpToolError(
        `Проект «${ref}» не найден. Есть: ${all.map((project) => project.name).join(", ") || "—"}.`,
      );
    }
    return found;
  };

  const findStream = (ref: string): StreamHome => {
    const homes = projects().flatMap((project) =>
      project.streams.map((stream) => ({ project, stream })),
    );
    const byPath = homes.find(({ stream }) => stream.path === ref || stream.path === withMd(ref));
    if (byPath) return byPath;
    const titled = homes.filter(({ stream }) => sameText(stream.title, ref));
    if (titled.length === 1) return titled[0];
    if (titled.length > 1) {
      throw new McpToolError(
        `Стримов «${ref}» несколько — укажи путь: ${titled.map(({ stream }) => stream.path).join(", ")}.`,
      );
    }
    throw new McpToolError(`Стрим «${ref}» не найден — пути стримов даёт list_streams.`);
  };

  /** Every sprint note of the project's teams. */
  const sprintsOf = (project: Project): Sprint[] => project.teams.flatMap((team) => team.sprints);

  /**
   * A stream's tasks as their notes hold them: a tracked task's `plan_*` drafts beside the
   * tracker's values (see `sprintPlan.ts`), `trackerSprint` the tracker's own.
   */
  const streamTasks = (home: StreamHome): StreamTask[] =>
    markForeignTasks(
      repository.listStreamTasks(
        home.stream.path,
        new Set(home.project.persons.map((person) => person.path)),
      ),
      home.project.teams,
      streamEpicOf(home.stream, home.project.streams),
    );

  /** Lays out a stream's visible tasks anew, as the board's «Разложить автоматически». */
  const autoLayout = (home: StreamHome): void => {
    const raw = streamTasks(home);
    // As the board lays them out: another team's task in the stream team's sprint.
    const tasks = withForeignOnOwnSprints(
      withPlannedSprints(raw, sprintsOf(home.project)),
      burndownTeam(raw, home.project.teams),
    );
    const visible = filterTasks(tasks, host.taskFilter());
    const positions = new Map(Object.entries(host.taskPositions(home.stream.path)));
    const next = autoLayoutPositions(visible, positions, placeTasks(visible, positions));
    host.saveTaskPositions(home.stream.path, prunePositions(tasks, next));
  };

  /**
   * Gathers the rows of the tasks `grouped` (now in groups) on the board, as the board
   * does on «Сгруппировать»: columns and pins stay.
   */
  const gatherGroupRows = (home: StreamHome, grouped: ReadonlyMap<string, string | null>): void => {
    const tasks = streamTasks(home).map((task) =>
      grouped.has(task.path) ? { ...task, group: grouped.get(task.path) ?? undefined } : task,
    );
    const visible = filterTasks(tasks, host.taskFilter());
    const positions = new Map(Object.entries(host.taskPositions(home.stream.path)));
    const placement = gatherPlacement(placeTasks(visible, positions), visible);
    const next = new Map(positions);
    for (const task of visible) {
      const row = placement.rowOf.get(task.path);
      if (row !== undefined) next.set(task.path, { ...next.get(task.path), row });
    }
    host.saveTaskPositions(home.stream.path, prunePositions(tasks, next));
  };

  /** The stream a task-holding stream ref names; refuses a stream without tasks. */
  const findTaskStream = (ref: string): StreamHome => {
    const home = findStream(ref);
    if (!repository.hasTaskBoard(home.stream.path)) {
      throw new McpToolError(
        `У «${home.stream.title}» задач нет: они есть только у стримов верхнего уровня и их подстримов.`,
      );
    }
    return home;
  };

  /** Every task of the stream's `Tasks/` — a substream's parent's whole set. */
  const allTasks = (home: StreamHome): StreamTask[] =>
    repository.listStreamTasks(
      home.stream.path,
      new Set(home.project.persons.map((person) => person.path)),
      true,
    );

  /**
   * A substream of the top-level stream `ownerPath` that may hold its tasks (a stage), by
   * path or exact title.
   */
  const findStage = (project: Project, ownerPath: string, ref: string): string => {
    const stages = project.streams.filter(
      (stream) =>
        stream.parentPath === ownerPath &&
        repository.taskHome(stream.path)?.ownerPath === ownerPath,
    );
    const byPath = stages.find((stream) => stream.path === ref || stream.path === withMd(ref));
    if (byPath) return byPath.path;
    const titled = stages.filter((stream) => sameText(stream.title, ref));
    if (titled.length === 1) return titled[0].path;
    throw new McpToolError(
      titled.length > 1
        ? `Подстримов «${ref}» несколько — укажи путь.`
        : `Подстрим «${ref}» не найден у стрима${stages.length > 0 ? ` — есть: ${stages.map((stream) => stream.title).join(", ")}` : ": у него нет подстримов"}.`,
    );
  };

  const findTask = (ref: string): TaskHome => {
    const path = withMd(ref);
    for (const project of projects()) {
      for (const stream of project.streams) {
        if (!repository.canHaveTasks(stream.path)) continue;
        const dir = stream.path.slice(0, stream.path.lastIndexOf("/"));
        if (!path.startsWith(`${dir}/Tasks/`)) continue;
        const home = { project, stream };
        const tasks = streamTasks(home);
        const task = tasks.find((candidate) => candidate.path === path);
        if (task) return { ...home, tasks, task };
      }
    }
    throw new McpToolError(`Задача «${ref}» не найдена — пути задач даёт list_tasks.`);
  };

  const findPerson = (project: Project, ref: string): string => {
    const byPath = project.persons.find(
      (person) => person.path === ref || person.path === withMd(ref),
    );
    if (byPath) return byPath.path;
    const named = project.persons.filter((person) => nameKey(person.title) === nameKey(ref));
    if (named.length === 1) return named[0].path;
    throw new McpToolError(
      named.length > 1
        ? `Сотрудников «${ref}» несколько — укажи путь: ${named.map((person) => person.path).join(", ")}.`
        : `Сотрудник «${ref}» не найден в проекте «${project.name}» — список даёт list_persons.`,
    );
  };

  const personName = (project: Project, path: string | null): string | undefined =>
    path === null ? undefined : project.persons.find((person) => person.path === path)?.title;

  /** A sprint note of `project`'s teams, by path or title (`«Команда» / «Спринт»` disambiguates). */
  const findSprint = (project: Project, ref: string): Sprint => {
    const sprints = sprintsOf(project);
    const byPath = sprints.find((sprint) => sprint.path === ref || sprint.path === withMd(ref));
    if (byPath) return byPath;
    const slash = ref.lastIndexOf("/");
    const teamRef = slash > 0 ? ref.slice(0, slash).trim() : undefined;
    const titleRef = slash > 0 ? ref.slice(slash + 1).trim() : ref;
    const titled = project.teams
      .filter((team) => teamRef === undefined || sameText(team.title, teamRef))
      .flatMap((team) => team.sprints.filter((sprint) => sameText(sprint.title, titleRef)));
    if (titled.length === 1) return titled[0];
    throw new McpToolError(
      titled.length > 1
        ? `Спринтов «${ref}» несколько — укажи путь: ${titled.map((sprint) => sprint.path).join(", ")}.`
        : `Спринт «${ref}» не найден в проекте «${project.name}» — список даёт list_sprints.`,
    );
  };

  /** Where a sprint stands against today. */
  const sprintState = (sprint: Sprint, today: string): string =>
    !sprint.start || !sprint.end
      ? "undated"
      : sprint.end < today
        ? "past"
        : sprint.start > today
          ? "future"
          : "current";

  /** A stream of `project` by path or exact title. */
  const findProjectStream = (project: Project, ref: string): Stream => {
    const byPath = project.streams.find(
      (stream) => stream.path === ref || stream.path === withMd(ref),
    );
    if (byPath) return byPath;
    const titled = project.streams.filter((stream) => sameText(stream.title, ref));
    if (titled.length === 1) return titled[0];
    throw new McpToolError(
      titled.length > 1
        ? `Стримов «${ref}» в проекте несколько — укажи путь: ${titled.map((stream) => stream.path).join(", ")}.`
        : `Стрим «${ref}» не найден в проекте «${project.name}» — список даёт list_streams.`,
    );
  };

  /** The key of a stream type of `project`, named by its key or label. */
  const findStreamType = (project: Project, ref: string): string => {
    const found = project.streamTypes.find((type) => type.key === ref || sameText(type.label, ref));
    if (!found) {
      throw new McpToolError(
        `Типа стрима «${ref}» нет в проекте «${project.name}». Есть: ${project.streamTypes.map((type) => type.label).join(", ") || "—"}.`,
      );
    }
    return found.key;
  };

  /** Whether `from` waits for `target`, directly or through other streams. */
  const waitsFor = (project: Project, from: string, target: string): boolean => {
    const byPath = new Map(project.streams.map((stream) => [stream.path, stream]));
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length > 0) {
      const path = stack.pop() as string;
      if (path === target) return true;
      if (seen.has(path)) continue;
      seen.add(path);
      stack.push(...(byPath.get(path)?.dependsOnPaths ?? []));
    }
    return false;
  };

  const errorText = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

  /**
   * A task as the agent sees it. A tracked task shows the plan's drafts (`plan_*`) as its
   * status, estimate, assignee and sprint, and lists them under `jira_changes`.
   */
  const taskJson = (project: Project, raw: StreamTask): Record<string, unknown> => {
    const sprints = sprintsOf(project);
    const task = isTrackerTask(raw) ? plannedTask(raw) : raw;
    const place = placeOf(raw, sprints);
    const changes = trackerChanges(raw, sprints, (path) => personName(project, path) ?? path);
    return {
      path: task.path,
      title: task.title,
      status: task.status,
      ...(task.estimate !== undefined ? { estimate: task.estimate } : {}),
      ...(task.assigneePath !== null
        ? { assignee: personName(project, task.assigneePath) ?? task.assigneePath }
        : task.assignee
          ? { assignee: task.assignee }
          : {}),
      flags: task.flags,
      depends_on: task.dependsOnPaths,
      ...(task.localDependsOnPaths.length > 0
        ? { local_depends_on: task.localDependsOnPaths }
        : {}),
      ...(task.danglingDependsOn.length > 0 ? { dangling_depends_on: task.danglingDependsOn } : {}),
      ...(place.name !== undefined ? { sprint: place.name } : {}),
      ...(place.path !== null ? { sprint_path: place.path } : {}),
      ...(task.group !== undefined ? { group: task.group } : {}),
      ...(task.substreamPath !== null ? { substream: task.substreamPath } : {}),
      ...(raw.otherTeam
        ? {
            other_team: {
              ...(raw.otherTeam.sprint ? { sprint: raw.otherTeam.sprint.name } : {}),
              ...(raw.otherTeam.project ? { project: raw.otherTeam.project } : {}),
            },
          }
        : {}),
      tracked: raw.trackerId !== undefined,
      ...(raw.trackerKey ? { tracker_key: raw.trackerKey } : {}),
      ...(raw.trackerUrl ? { tracker_url: raw.trackerUrl } : {}),
      ...(raw.trackerStatus ? { tracker_status: raw.trackerStatus } : {}),
      ...(changes.length > 0
        ? {
            jira_changes: changes.map((change) => ({
              field: change.field,
              from: change.from,
              to: change.to,
            })),
          }
        : {}),
      ...(task.localOnly ? { local_only: true } : {}),
      ...(task.created ? { created: task.created } : {}),
      ...(task.started ? { started: task.started } : {}),
      ...(task.finished ? { finished: task.finished } : {}),
      ...(task.pullRequests.length > 0
        ? {
            pull_requests: task.pullRequests.map((pr) => ({
              url: pr.url,
              ...(pr.title ? { title: pr.title } : {}),
              ...(pr.status ? { status: pr.status } : {}),
              ...(pr.review
                ? {
                    review: pr.review.state,
                    ...(pr.review.since ? { review_since: pr.review.since } : {}),
                    ...(pr.review.open !== undefined ? { review_open: pr.review.open } : {}),
                  }
                : {}),
            })),
          }
        : {}),
    };
  };

  const streamJson = (project: Project, stream: Stream): Record<string, unknown> => {
    const canHaveTasks = repository.hasTaskBoard(stream.path);
    const tasks = canHaveTasks ? streamTasks({ project, stream }) : [];
    return {
      path: stream.path,
      title: stream.title,
      status: stream.status,
      priority: stream.priority,
      ...(stream.start ? { start: stream.start } : {}),
      ...(stream.end ? { end: stream.end } : {}),
      ...(stream.parentPath ? { parent: stream.parentPath } : {}),
      ...(stream.dependsOnPaths.length > 0 ? { depends_on: stream.dependsOnPaths } : {}),
      ...(stream.danglingDependsOn.length > 0
        ? { dangling_depends_on: stream.danglingDependsOn }
        : {}),
      ...(stream.streamType
        ? {
            type:
              project.streamTypes.find((type) => type.key === stream.streamType)?.label ??
              stream.streamType,
          }
        : {}),
      ...(stream.trackerParent ? { epic: stream.trackerParent } : {}),
      ...(stream.ownerPath ? { owner: personName(project, stream.ownerPath) } : {}),
      ...(stream.performerPaths.length > 0
        ? { performers: stream.performerPaths.map((path) => personName(project, path) ?? path) }
        : {}),
      can_have_tasks: canHaveTasks,
      ...(canHaveTasks
        ? {
            tasks: tasks.length,
            open_tasks: tasks.filter((task) => task.status !== "done" && task.status !== "canceled")
              .length,
          }
        : {}),
    };
  };

  const STREAM_ARG = {
    type: "string",
    description: "Путь заметки стрима в волте (из list_streams) или его точное название.",
  };
  const TASK_ARG = { type: "string", description: "Путь заметки задачи в волте (из list_tasks)." };
  const TASK_DESCRIPTION = {
    type: "string",
    description:
      "Коротко: 1–3 предложения, что сделать, и критерий готовности, если не очевиден; до 8 строк. Без пересказа стрима, общих слов и повтора полей. Нечего добавить к названию — не передавай.",
  };
  const STREAM_DESCRIPTION = {
    type: "string",
    description:
      "2–5 строк: что это за работа. Цель, DoD, ToDo и ссылки — в свои поля. Без общих слов и пересказа соседних стримов.",
  };
  const TODO_ITEMS = {
    type: "array",
    items: { type: "string" },
    description:
      "Пункты «что нужно сделать»: глагол в неопределённой форме, одно действие, до 6–8 слов, без пояснений и точки. Например: «Согласовать макет оплаты с дизайном».",
  };
  const GOAL_HINT = "1–2 предложения: зачем и какой результат.";
  const DOD_HINT = "Проверяемый критерий завершения: 1–3 пункта, без общих слов.";
  const FLAGS_SCHEMA = { type: "array", items: { type: "string", enum: [...TASK_FLAGS] } };
  const LINK_SCHEMA = {
    type: "object",
    properties: {
      url: { type: "string" },
      title: { type: "string", description: "Текст ссылки; без него в ячейке сам url." },
      description: { type: "string" },
    },
    required: ["url"],
  };

  return [
    {
      name: "list_projects",
      title: "Проекты",
      description:
        "Проекты волта: название, путь, число стримов и сотрудников, типы стримов (stream_types — для поля type).",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      run: async () =>
        projects().map((project) => ({
          name: project.name,
          path: project.path,
          streams: project.streams.length,
          persons: project.persons.length,
          stream_types: project.streamTypes.map((type) => ({ key: type.key, label: type.label })),
        })),
    },
    {
      name: "list_streams",
      title: "Стримы проекта",
      description:
        "Стримы проекта: путь, название, статус, приоритет, сроки (start/end), parent (путь стрима, чей это подстрим), depends_on (пути стримов, которых он ждёт), тип, эпик Jira, ответственный, исполнители, can_have_tasks (задачи есть у стримов верхнего уровня и их подстримов) и число задач. Закрытые (done / canceled) скрыты, пока не попросишь.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "Название или путь проекта." },
          include_closed: { type: "boolean", description: "Показать и done / canceled." },
        },
        required: ["project"],
      },
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const project = findProject(requiredString(args, "project"));
        const closed = optionalBoolean(args, "include_closed") ?? false;
        return project.streams
          .filter((stream) => closed || (stream.status !== "done" && stream.status !== "canceled"))
          .map((stream) => streamJson(project, stream));
      },
    },
    {
      name: "get_stream",
      title: "Стрим",
      description:
        "Стрим целиком: поля, цель и DoD, todo (пункты раздела ToDo: text, done), links (таблица раздела «Ссылки»: link — ячейка как написана, url, title, description), остальной текст заметки (body, без логов), последние записи лога, подстримы и задачи кратко.",
      inputSchema: {
        type: "object",
        properties: {
          stream: STREAM_ARG,
          logs: {
            type: "integer",
            minimum: 0,
            description: `Сколько последних записей лога вернуть (по умолчанию ${DEFAULT_LOG_ENTRIES}).`,
          },
        },
        required: ["stream"],
      },
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const home = findStream(requiredString(args, "stream"));
        const file = app.vault.getAbstractFileByPath(home.stream.path);
        if (!(file instanceof TFile)) throw new McpToolError("Заметка стрима пропала.");
        const content = await app.vault.read(file);
        const count =
          typeof args.logs === "number" && args.logs >= 0
            ? Math.floor(args.logs)
            : DEFAULT_LOG_ENTRIES;
        const logs = count > 0 ? (await repository.readLogEntries(file)).slice(-count) : [];
        const tasks = repository.hasTaskBoard(home.stream.path) ? streamTasks(home) : [];
        return {
          ...streamJson(home.project, home.stream),
          project: home.project.name,
          ...streamNoteJson(content),
          logs: logs.map((entry) => ({ at: entry.timestamp, text: entry.text })),
          substreams: home.project.streams
            .filter((stream) => stream.parentPath === home.stream.path)
            .map((stream) => ({
              path: stream.path,
              title: stream.title,
              status: stream.status,
              ...(stream.start ? { start: stream.start } : {}),
              ...(stream.end ? { end: stream.end } : {}),
            })),
          task_list: tasks.map((task) => ({
            path: task.path,
            title: task.title,
            status: task.status,
            ...(task.estimate !== undefined ? { estimate: task.estimate } : {}),
            flags: task.flags,
          })),
        };
      },
    },
    {
      name: "list_tasks",
      title: "Задачи стрима",
      description: [
        "Задачи стрима: путь, название, статус (todo / in_progress / review / done / canceled), оценка в SP, исполнитель, флаги (draft — не проработана, attention — вопрос к человеку, blocked — заблокирована извне, out_of_scope — вне объёма стрима), other_team (задача другой команды — её спринт sprint или проект Jira project: в объём, burndown и прогноз стрима не входит), depends_on (пути задач, которых она ждёт), спринт (sprint, sprint_path), группа (group), tracked (из Jira) с ключом, ссылкой и статусом Jira, jira_changes — изменения, которые план ещё должен внести в Jira, started / finished — когда работа началась и закончилась, pull_requests с состоянием ревью.",
        "Фильтры: status — только эти статусы; assignee — исполнитель (имя или путь; пустая строка — без исполнителя); sprint — спринт (название или путь; пустая строка — без спринта); flag — с этим флагом.",
      ].join("\n"),
      inputSchema: {
        type: "object",
        properties: {
          stream: STREAM_ARG,
          include_closed: {
            type: "boolean",
            description: "Показать и done / canceled (по умолчанию да).",
          },
          status: { type: "array", items: { type: "string", enum: [...TASK_STATUSES] } },
          assignee: { type: "string" },
          sprint: { type: "string" },
          flag: { type: "string", enum: [...TASK_FLAGS] },
        },
        required: ["stream"],
      },
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const home = findTaskStream(requiredString(args, "stream"));
        const { project } = home;
        const closed = optionalBoolean(args, "include_closed") ?? true;
        const statuses = taskStatusList(args.status, "status");
        const assigneeRef = optionalString(args, "assignee")?.trim();
        const assignee =
          assigneeRef === undefined
            ? undefined
            : assigneeRef.length === 0
              ? null
              : findPerson(project, assigneeRef);
        const sprintRef = optionalString(args, "sprint")?.trim();
        const sprint =
          sprintRef === undefined
            ? undefined
            : sprintRef.length === 0
              ? null
              : findSprint(project, sprintRef).path;
        const flag = flagList(args.flag === undefined ? undefined : [args.flag], "flag")[0];
        const sprints = sprintsOf(project);
        return streamTasks(home)
          .filter((raw) => {
            const task = isTrackerTask(raw) ? plannedTask(raw) : raw;
            if (!closed && !isOpenTask(task)) return false;
            if (statuses.length > 0 && !statuses.includes(task.status)) return false;
            if (assignee !== undefined && task.assigneePath !== assignee) return false;
            if (sprint !== undefined && placeOf(raw, sprints).path !== sprint) return false;
            return flag === undefined || task.flags.includes(flag);
          })
          .sort((a, b) => a.created.localeCompare(b.created))
          .map((task) => taskJson(project, task));
      },
    },
    {
      name: "get_task",
      title: "Задача",
      description: "Задача целиком: поля как в list_tasks, стрим и описание (Markdown).",
      inputSchema: { type: "object", properties: { task: TASK_ARG }, required: ["task"] },
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const home = findTask(requiredString(args, "task"));
        return {
          ...taskJson(home.project, home.task),
          stream: home.stream.path,
          description: await repository.readTaskDescription(home.task.path),
        };
      },
    },
    {
      name: "list_persons",
      title: "Сотрудники проекта",
      description:
        "Сотрудники проекта — кого можно назначить исполнителем: путь, имя, email, команды.",
      inputSchema: {
        type: "object",
        properties: { project: { type: "string", description: "Название или путь проекта." } },
        required: ["project"],
      },
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const project = findProject(requiredString(args, "project"));
        return project.persons.map((person) => ({
          path: person.path,
          name: person.title,
          ...(person.email ? { email: person.email } : {}),
          teams: project.teams
            .filter((team) => team.memberPaths.includes(person.path))
            .map((team) => team.title),
        }));
      },
    },
    {
      name: "list_sprints",
      title: "Спринты проекта",
      description:
        "Спринты команд проекта — куда можно взять задачу (update_task, sprint): путь, название, команда, номер, даты, state (past / current / future / undated). По умолчанию — текущие, будущие и последний прошедший у каждой команды.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "Название или путь проекта." },
          team: { type: "string", description: "Только эта команда (название)." },
          include_past: { type: "boolean", description: "Все прошедшие спринты тоже." },
        },
        required: ["project"],
      },
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const project = findProject(requiredString(args, "project"));
        const teamRef = optionalString(args, "team")?.trim();
        const teams = project.teams.filter(
          (team) => !teamRef || sameText(team.title, teamRef) || team.path === withMd(teamRef),
        );
        if (teamRef && teams.length === 0) {
          throw new McpToolError(
            `Команда «${teamRef}» не найдена. Есть: ${project.teams.map((team) => team.title).join(", ") || "—"}.`,
          );
        }
        const past = optionalBoolean(args, "include_past") ?? false;
        const today = formatDate(new Date());
        return teams.flatMap((team) => {
          const lastPast = team.sprints
            .filter((sprint) => sprintState(sprint, today) === "past")
            .sort((a, b) => (a.end ?? "").localeCompare(b.end ?? ""))
            .pop();
          return team.sprints
            .filter(
              (sprint) => past || sprintState(sprint, today) !== "past" || sprint === lastPast,
            )
            .map((sprint) => ({
              path: sprint.path,
              title: sprint.title,
              team: team.title,
              ...(sprint.number !== undefined ? { number: sprint.number } : {}),
              ...(sprint.start ? { start: sprint.start } : {}),
              ...(sprint.end ? { end: sprint.end } : {}),
              state: sprintState(sprint, today),
            }));
        });
      },
    },
    {
      name: "create_project",
      title: "Создать проект",
      description:
        "Создаёт пустой проект: папку и заметку проекта в корневой папке плагина. Имя — и название, и имя папки (символы, недопустимые в пути, заменяются). Занятое имя — ошибка. Ответ — проект, как в list_projects.",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string", description: "Название проекта." } },
        required: ["name"],
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      run: (args) =>
        writing(async (watch) => {
          const name = requiredString(args, "name").trim();
          if (name === "") throw new McpToolError("Нужно непустое имя проекта.");
          let path: string;
          try {
            path = (await repository.createProject(name)).path;
          } catch (error) {
            throw new McpToolError(error instanceof Error ? error.message : String(error));
          }
          await watch.settle([path]);
          const project = projects().find((candidate) => candidate.path === path);
          return {
            name: project?.name ?? name,
            path,
            streams: project?.streams.length ?? 0,
            persons: project?.persons.length ?? 0,
          };
        }),
    },
    {
      name: "create_streams",
      title: "Создать стримы",
      description: [
        "Создаёт в проекте стримы и подстримы — весь план одним вызовом (например, стрим и его этапы для Ганта).",
        "У каждого: title; необязательные ref (метка для ссылок внутри вызова), parent (чей это подстрим: ref стрима этого вызова, путь или точное название стрима верхнего уровня), start и end (YYYY-MM-DD, включительно, оба сразу), depends_on (кого ждёт, finish-to-start: ref, путь или название стрима), status (по умолчанию backlog), priority (по умолчанию medium, у подстрима — как у родителя), type (ключ или название типа из list_projects), owner (ответственный) и performers (исполнители) — имена или пути сотрудников проекта, description (Markdown, в раздел «Описание»), goal (цель: зачем стрим, какой результат — раздел «Цель») и dod (критерий завершения, по которому стрим закрывают — раздел «DoD»), todo (пункты чек-листа — раздел «ToDo») и links (ссылки { url, title?, description? } — таблица раздела «Ссылки»).",
        "Вложенность в один уровень. Подстрим ждёт только подстримы своего стрима; стрим не связывают с его подстримом.",
        "Сначала проверяется весь набор (ссылки, вложенность, циклы, имена заметок), потом всё пишется. Ответ — созданные стримы с путями (и ref).",
      ].join("\n"),
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "Название или путь проекта." },
          streams: {
            type: "array",
            minItems: 1,
            maxItems: MAX_STREAM_BATCH,
            items: {
              type: "object",
              properties: {
                ref: { type: "string" },
                title: { type: "string" },
                parent: { type: "string" },
                start: { type: "string", format: "date" },
                end: { type: "string", format: "date" },
                depends_on: { type: "array", items: { type: "string" } },
                status: { type: "string", enum: [...STREAM_STATUSES] },
                priority: { type: "string", enum: [...STREAM_PRIORITIES] },
                type: { type: "string" },
                owner: { type: "string" },
                performers: { type: "array", items: { type: "string" } },
                description: STREAM_DESCRIPTION,
                goal: { type: "string", description: GOAL_HINT },
                dod: { type: "string", description: DOD_HINT },
                todo: TODO_ITEMS,
                links: { type: "array", items: LINK_SCHEMA },
              },
              required: ["title"],
            },
          },
        },
        required: ["project", "streams"],
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      run: (args) =>
        writing(async (watch) => {
          const project = findProject(requiredString(args, "project"));
          if (!Array.isArray(args.streams) || args.streams.length === 0) {
            throw new McpToolError("Нужен непустой список streams.");
          }
          if (args.streams.length > MAX_STREAM_BATCH) {
            throw new McpToolError(`Не больше ${MAX_STREAM_BATCH} стримов за вызов.`);
          }
          const drafts = args.streams.map(parseStreamDraft);
          const types = drafts.map((draft) =>
            draft.type === undefined ? undefined : findStreamType(project, draft.type),
          );
          const owners = drafts.map((draft) =>
            draft.owner === undefined ? undefined : findPerson(project, draft.owner),
          );
          const performers = drafts.map((draft) =>
            draft.performers.map((person) => findPerson(project, person)),
          );
          const { parents, links, order } = planStreamDrafts(drafts, project.streams);
          // The notes' places, for what goes under an existing stream or the project itself.
          drafts.forEach((draft, index) => {
            const parent = parents[index];
            if (parent !== null && "draft" in parent) return;
            const home =
              parent === null
                ? undefined
                : project.streams.find((stream) => stream.path === parent.existing);
            try {
              repository.newStreamPath(project, draft.title, home);
            } catch (error) {
              throw new McpToolError(`«${draft.title}»: ${errorText(error)}`);
            }
          });

          const paths: string[] = [];
          for (const index of order) {
            const draft = drafts[index];
            const parent = parents[index];
            const parentPath =
              parent === null
                ? undefined
                : "draft" in parent
                  ? paths[parent.draft]
                  : parent.existing;
            try {
              const home =
                parentPath === undefined
                  ? undefined
                  : findProject(project.path).streams.find((stream) => stream.path === parentPath);
              if (parentPath !== undefined && !home) {
                throw new Error("родительский стрим ещё не виден Obsidian — повтори вызов.");
              }
              const file = await repository.createStream(project, draft.title, home, {
                ...(draft.status !== undefined ? { status: draft.status } : {}),
                ...(draft.priority !== undefined ? { priority: draft.priority } : {}),
                ...(draft.dates !== undefined ? { dates: draft.dates } : {}),
                ...(types[index] !== undefined ? { streamType: types[index] } : {}),
                ...(owners[index] !== undefined ? { ownerPath: owners[index] } : {}),
                performerPaths: performers[index],
                dependsOnPaths: [
                  ...links[index].drafts.map((at) => paths[at]),
                  ...links[index].existing,
                ],
                ...(draft.description !== undefined
                  ? { description: demoteHeadings(draft.description) }
                  : {}),
                ...(draft.goal !== undefined ? { goal: demoteHeadings(draft.goal) } : {}),
                ...(draft.dod !== undefined ? { dod: demoteHeadings(draft.dod) } : {}),
                todo: draft.todo,
                links: draft.links,
              });
              paths[index] = file.path;
              // The next drafts resolve this one as a parent from the index.
              await watch.settle([file.path]);
            } catch (error) {
              const made = paths.filter((path) => path !== undefined);
              throw new McpToolError(
                `«${draft.title}» не создан: ${errorText(error)}` +
                  (made.length > 0 ? ` Уже создано: ${made.join(", ")}.` : " Ничего не создано."),
              );
            }
          }

          const fresh = findProject(project.path);
          const byPath = new Map(fresh.streams.map((stream) => [stream.path, stream]));
          return {
            project: fresh.name,
            created: drafts.map((draft, index) => {
              const stream = byPath.get(paths[index]);
              return {
                ...(draft.ref !== undefined ? { ref: draft.ref } : {}),
                ...(stream
                  ? streamJson(fresh, stream)
                  : { path: paths[index], title: draft.title }),
              };
            }),
          };
        }),
    },
    {
      name: "update_stream",
      title: "Изменить стрим",
      description: [
        "Меняет стрим или подстрим: title (заметка переименуется — ответ даёт новый путь), description (Markdown, заменяет раздел «Описание»), goal и dod (Markdown, заменяют разделы «Цель» и «DoD»; null или пустая строка — убрать раздел), status (смена пишется в лог), priority, start / end (YYYY-MM-DD; можно один — второй останется прежним; оба null — снять сроки; смена пишется в лог с причиной reason), parent (путь или название стрима верхнего уровня; null — вынести в корень), add_depends_on / remove_depends_on (путь или название стрима проекта), owner (имя или путь сотрудника; null — снять), performers (список, заменяет прежний; [] — снять), type (ключ или название; null — снять), log (запись в лог стрима).",
        "ToDo (чек-лист стрима): todo_add — новые пункты в конец списка; todo_done / todo_reopen — отметить выполненным / снова открыть (по тексту пункта из get_stream; отметка и переоткрытие пишутся в лог сами); todo_remove — удалить пункт (с вложенными строками).",
        "Ссылки (таблица «Ссылка / Описание»: тредики Slack, страницы Confluence, задачи Jira, макеты): links_add — { url, title?, description? } (url уже в таблице не дублируется); links_remove — по url, тексту ячейки или title.",
        "Изменения в логе подстрима повторяются в логе родителя, как в самом плагине.",
      ].join("\n"),
      inputSchema: {
        type: "object",
        properties: {
          stream: STREAM_ARG,
          title: { type: "string" },
          description: STREAM_DESCRIPTION,
          goal: { type: ["string", "null"], description: GOAL_HINT },
          dod: { type: ["string", "null"], description: DOD_HINT },
          status: { type: "string", enum: [...STREAM_STATUSES] },
          priority: { type: "string", enum: [...STREAM_PRIORITIES] },
          start: { type: ["string", "null"], format: "date" },
          end: { type: ["string", "null"], format: "date" },
          reason: {
            type: "string",
            description: "Почему сдвинулись сроки — попадёт в запись лога.",
          },
          parent: { type: ["string", "null"] },
          add_depends_on: { type: "array", items: { type: "string" } },
          remove_depends_on: { type: "array", items: { type: "string" } },
          owner: { type: ["string", "null"] },
          performers: { type: "array", items: { type: "string" } },
          type: { type: ["string", "null"] },
          log: { type: "string", description: "Текст записи в лог стрима." },
          todo_add: TODO_ITEMS,
          todo_done: { type: "array", items: { type: "string" } },
          todo_reopen: { type: "array", items: { type: "string" } },
          todo_remove: { type: "array", items: { type: "string" } },
          links_add: { type: "array", items: LINK_SCHEMA },
          links_remove: { type: "array", items: { type: "string" } },
        },
        required: ["stream"],
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      run: (args) =>
        writing(async (watch) => {
          const { project, stream } = findStream(requiredString(args, "stream"));
          const title = optionalString(args, "title")?.trim();
          if (title !== undefined && title.length === 0) throw new McpToolError("title пуст.");
          const description = optionalString(args, "description");
          const goal = nullableString(args, "goal");
          const dod = nullableString(args, "dod");
          const status = statusOf(args.status, "status");
          const priority = priorityOf(args.priority, "priority");
          const reason = optionalString(args, "reason")?.trim() || undefined;
          const log = optionalString(args, "log")?.trim() || undefined;
          const todo = todoEditOf(args);
          const linksAdd = linkList(args.links_add, "links_add");
          const linksRemove = stringList(args.links_remove, "links_remove");
          const links =
            linksAdd.length > 0 || linksRemove.length > 0
              ? { add: linksAdd, remove: linksRemove }
              : undefined;

          let dates: StreamDates | null | undefined;
          if (args.start === null || args.end === null) {
            if (args.start !== null || args.end !== null) {
              throw new McpToolError("Чтобы снять сроки, передай start: null и end: null.");
            }
            dates = null;
          } else if (args.start !== undefined || args.end !== undefined) {
            dates = datesOf(
              dayOf(args.start, "start") ?? stream.start,
              dayOf(args.end, "end") ?? stream.end,
              `«${stream.title}»`,
            );
          }

          const parentOf = new Map<string, string>();
          for (const other of project.streams) {
            if (other.parentPath) parentOf.set(other.path, other.parentPath);
          }
          let parentPath: string | null | undefined;
          if (args.parent === null) {
            parentPath = null;
          } else if (args.parent !== undefined) {
            if (typeof args.parent !== "string")
              throw new McpToolError("parent — строка или null.");
            const parent = findProjectStream(project, args.parent.trim());
            if (parent.path === stream.path) {
              throw new McpToolError("Стрим не может быть подстримом самого себя.");
            }
            if (parent.parentPath) {
              throw new McpToolError(
                `«${parent.title}» сам подстрим — вложенность в один уровень.`,
              );
            }
            const children = project.streams.filter((other) => other.parentPath === stream.path);
            if (children.length > 0) {
              throw new McpToolError(
                `У «${stream.title}» есть подстримы (${children.map((child) => child.title).join(", ")}) — его не вложить: вложенность в один уровень.`,
              );
            }
            parentPath = parent.path;
          }
          if (parentPath === null) parentOf.delete(stream.path);
          else if (parentPath !== undefined) parentOf.set(stream.path, parentPath);

          let dependsOn = [...stream.dependsOnPaths];
          for (const ref of stringList(args.remove_depends_on, "remove_depends_on")) {
            const path = findProjectStream(project, ref).path;
            dependsOn = dependsOn.filter((other) => other !== path);
          }
          for (const ref of stringList(args.add_depends_on, "add_depends_on")) {
            const other = findProjectStream(project, ref);
            if (dependsOn.includes(other.path)) continue;
            if (other.path === stream.path)
              throw new McpToolError("Стрим не может ждать сам себя.");
            if (!dependencyAllowed(other.path, stream.path, { parentOf })) {
              throw new McpToolError(
                `«${stream.title}» не может ждать «${other.title}»: стрим не связывают с его подстримом, а подстрим бывает предшественником только подстримов своего стрима.`,
              );
            }
            if (waitsFor(project, other.path, stream.path)) {
              throw new McpToolError(
                `Связь с «${other.title}» дала бы цикл: он уже ждёт «${stream.title}».`,
              );
            }
            dependsOn.push(other.path);
          }

          const ownerArg = args.owner;
          if (ownerArg !== undefined && ownerArg !== null && typeof ownerArg !== "string") {
            throw new McpToolError("owner — строка или null.");
          }
          const ownerPath =
            ownerArg === undefined
              ? undefined
              : ownerArg === null || ownerArg.trim().length === 0
                ? null
                : findPerson(project, ownerArg);
          const performerPaths =
            args.performers === undefined
              ? undefined
              : stringList(args.performers, "performers").map((ref) => findPerson(project, ref));
          const typeArg = args.type;
          if (typeArg !== undefined && typeArg !== null && typeof typeArg !== "string") {
            throw new McpToolError("type — строка или null.");
          }
          const streamType =
            typeArg === undefined
              ? undefined
              : typeArg === null || typeArg.trim().length === 0
                ? null
                : findStreamType(project, typeArg.trim());

          const paths = project.streams.map((other) => other.path);
          const before = await watch.snapshot(paths);
          const file = app.vault.getAbstractFileByPath(stream.path);
          if (!(file instanceof TFile)) throw new McpToolError("Заметка стрима пропала.");
          const fileAt = (path: string): TFile | null => {
            const target = app.vault.getAbstractFileByPath(path);
            return target instanceof TFile ? target : null;
          };
          // A ToDo item or link that is not there refuses the call before anything is written.
          const current = before.get(stream.path) ?? "";
          try {
            if (todo) editTodoTasks(current, todo, formatDate(new Date()));
            if (links) editStreamLinks(current, links);
          } catch (error) {
            throw new McpToolError(errorText(error));
          }

          if (priority !== undefined && priority !== stream.priority) {
            await repository.setStreamPriority(file, priority);
          }
          if (streamType !== undefined && streamType !== (stream.streamType ?? null)) {
            await repository.setStreamType(stream.path, streamType);
          }
          if (ownerPath !== undefined && ownerPath !== stream.ownerPath) {
            await repository.setStreamOwner(stream.path, ownerPath);
          }
          if (
            performerPaths !== undefined &&
            performerPaths.join("\n") !== stream.performerPaths.join("\n")
          ) {
            await repository.setStreamPerformers(stream.path, performerPaths);
          }
          if (parentPath !== undefined && parentPath !== stream.parentPath) {
            await repository.setStreamParent(file, parentPath === null ? null : fileAt(parentPath));
          }
          if (dependsOn.join("\n") !== stream.dependsOnPaths.join("\n")) {
            await repository.setStreamDependencies(
              file,
              dependsOn.map(fileAt).filter((target): target is TFile => target !== null),
              stream.danglingDependsOn,
            );
          }
          if (description !== undefined) {
            await repository.setStreamDescription(stream.path, demoteHeadings(description));
          }
          if (goal !== undefined || dod !== undefined) {
            await repository.setStreamGoal(stream.path, {
              ...(goal !== undefined ? { goal: goal === null ? null : demoteHeadings(goal) } : {}),
              ...(dod !== undefined ? { dod: dod === null ? null : demoteHeadings(dod) } : {}),
            });
          }
          if (dates !== undefined) await host.setStreamDates(stream.path, dates, reason);
          if (status !== undefined && status !== stream.status) {
            // The status watcher logs the change, as for an edit in the note.
            await repository.setStreamStatus(file, status);
          }
          if (todo) await repository.updateStreamTodo(stream.path, todo);
          if (links) await repository.updateStreamLinks(stream.path, links);
          if (log !== undefined) await host.addStreamLog(stream.path, logEntryText(log));
          let path = stream.path;
          let moved: { from: string; to: string }[] = [];
          if (title !== undefined && title !== stream.title) {
            try {
              ({ path, moved } = await repository.renameStream(project, stream, title));
            } catch (error) {
              throw new McpToolError(`Не переименован: ${errorText(error)}`);
            }
          }
          const rebase = (key: string): string =>
            moved.find((move) => move.from === key)?.to ?? key;
          await watch.settle(
            paths.map(rebase),
            new Map([...before].map(([key, value]) => [rebase(key), value])),
          );

          const fresh = findProject(project.path);
          const after = fresh.streams.find((candidate) => candidate.path === path);
          const note = fileAt(path);
          return {
            ...(after ? streamJson(fresh, after) : { path }),
            ...(note ? streamNoteJson(await app.vault.read(note)) : {}),
            ...(note
              ? {
                  logs: (await repository.readLogEntries(note))
                    .slice(-3)
                    .map((entry) => ({ at: entry.timestamp, text: entry.text })),
                }
              : {}),
          };
        }),
    },
    {
      name: "add_stream_log",
      title: "Записать в лог стрима",
      description:
        "Добавляет запись в лог стрима или подстрима (раздел «Логи») с текущими датой и временем: что сделано, решено, выяснилось, что мешает. Запись подстрима повторяется в логе родителя сама. Смену статуса, сроков и отметки ToDo плагин пишет в лог сам — не дублируй их. Прежние записи не меняются; читает лог get_stream (logs).",
      inputSchema: {
        type: "object",
        properties: {
          stream: STREAM_ARG,
          text: {
            type: "string",
            description:
              "Текст записи, Markdown без заголовков и без даты: 1–3 предложения или короткий список.",
          },
        },
        required: ["stream", "text"],
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      run: (args) =>
        writing(async (watch) => {
          const { stream } = findStream(requiredString(args, "stream"));
          const text = logEntryText(requiredString(args, "text"));
          if (text.trim().length === 0) throw new McpToolError("Текст записи пуст.");
          const file = app.vault.getAbstractFileByPath(stream.path);
          if (!(file instanceof TFile)) throw new McpToolError("Заметка стрима пропала.");
          const paths = [stream.path, ...(stream.parentPath ? [stream.parentPath] : [])];
          const before = await watch.snapshot(paths);
          await host.addStreamLog(stream.path, text);
          await watch.settle(paths, before);
          return {
            path: stream.path,
            title: stream.title,
            logs: (await repository.readLogEntries(file))
              .slice(-3)
              .map((entry) => ({ at: entry.timestamp, text: entry.text })),
          };
        }),
    },
    {
      name: "delete_stream",
      title: "Удалить пустой стрим",
      description:
        "Удаляет набросок стрима — в бэклоге, без подстримов, без задач, без эпика Jira, а в логе только записи о сроках (📅) и копии из подстримов: заметка (у стрима верхнего уровня — вся папка) уходит в корзину Obsidian, связи других стримов с ним снимаются. Остальное удаляет только человек.",
      inputSchema: { type: "object", properties: { stream: STREAM_ARG }, required: ["stream"] },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      run: (args) =>
        writing(async (watch) => {
          const home = findStream(requiredString(args, "stream"));
          const { project, stream } = home;
          const refuse = (why: string): never => {
            throw new McpToolError(`«${stream.title}» ${why} — удалить его может только человек.`);
          };
          const children = project.streams.filter((other) => other.parentPath === stream.path);
          if (children.length > 0) {
            throw new McpToolError(
              `У «${stream.title}» есть подстримы (${children.map((child) => child.title).join(", ")}) — сначала удали их.`,
            );
          }
          if (stream.status !== "backlog") refuse(`не в бэклоге (${stream.status})`);
          if (stream.trackerParent) refuse(`связан с эпиком ${stream.trackerParent}`);
          if (repository.hasTaskBoard(stream.path) && streamTasks(home).length > 0) {
            refuse("с задачами");
          }
          const file = app.vault.getAbstractFileByPath(stream.path);
          if (!(file instanceof TFile)) throw new McpToolError("Заметка стрима пропала.");
          const written = (await repository.readLogEntries(file)).filter(
            (entry) =>
              parseScheduleChangeMessage(entry.text) === null &&
              parseSubstreamMirror(entry.text) === null,
          );
          if (written.length > 0) refuse("с записями в логе");

          const others = project.streams.filter((other) => other.path !== stream.path);
          const before = await watch.snapshot(others.map((other) => other.path));
          const unlinked = others.filter((other) => other.dependsOnPaths.includes(stream.path));
          await repository.deleteStream(project, stream);
          await watch.settle(
            others.map((other) => other.path),
            before,
          );
          return { deleted: stream.path, unlinked: unlinked.map((other) => other.path) };
        }),
    },
    {
      name: "create_tasks",
      title: "Создать задачи",
      description: [
        "Создаёт в стриме локальные задачи — всю декомпозицию одним вызовом. В Jira ничего не уходит.",
        'У каждой задачи: title; необязательные ref (метка для ссылок внутри вызова), description (Markdown), estimate (SP), flags (по умолчанию ["draft"]), assignee (имя или путь сотрудника проекта), substream — подстрим (этап) стрима, путь или название, depends_on — чего задача ждёт: ref задачи этого вызова, путь или точное название существующей задачи стрима (у подстрима — и задачи других этапов стрима).',
        "stream может быть подстримом: задачи лягут в стрим с этим этапом.",
        "Сначала проверяется весь набор (названия, ссылки, циклы), потом всё пишется. Занятое имя заметки получает « 2». Ответ — созданные задачи с путями (и ref).",
        'layout: "auto" — разложить доску задач стрима заново, как кнопка «Разложить автоматически»; без него новые задачи встают по зависимостям.',
      ].join("\n"),
      inputSchema: {
        type: "object",
        properties: {
          stream: STREAM_ARG,
          tasks: {
            type: "array",
            minItems: 1,
            maxItems: MAX_BATCH,
            items: {
              type: "object",
              properties: {
                ref: { type: "string" },
                title: { type: "string" },
                description: TASK_DESCRIPTION,
                estimate: { type: "number", minimum: 0 },
                flags: FLAGS_SCHEMA,
                assignee: { type: "string" },
                substream: { type: "string" },
                depends_on: { type: "array", items: { type: "string" } },
              },
              required: ["title"],
            },
          },
          layout: { type: "string", enum: ["auto"] },
        },
        required: ["stream", "tasks"],
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      run: (args) =>
        writing(async (watch) => {
          const home = findTaskStream(requiredString(args, "stream"));
          if (!Array.isArray(args.tasks) || args.tasks.length === 0) {
            throw new McpToolError("Нужен непустой список tasks.");
          }
          if (args.tasks.length > MAX_BATCH) {
            throw new McpToolError(`Не больше ${MAX_BATCH} задач за вызов.`);
          }
          const layout = optionalString(args, "layout");
          if (layout !== undefined && layout !== "auto") {
            throw new McpToolError("layout — только «auto».");
          }
          const drafts = args.tasks.map(parseDraft);
          const assignees = drafts.map((draft) =>
            draft.assignee === undefined ? undefined : findPerson(home.project, draft.assignee),
          );
          const owner = repository.taskHome(home.stream.path);
          const stages = drafts.map((draft) => {
            if (draft.substream === undefined || owner === null) return undefined;
            const stage = findStage(home.project, owner.ownerPath, draft.substream);
            if (owner.stagePath !== null && stage !== owner.stagePath) {
              throw new McpToolError(
                `«${draft.title}»: задачи создаются в подстриме «${home.stream.title}» — substream другого не бывает.`,
              );
            }
            return stage;
          });
          const { links, order } = planDrafts(drafts, allTasks(home));

          const paths: string[] = [];
          for (const index of order) {
            const draft = drafts[index];
            try {
              const file = await repository.createTask(home.stream.path, draft.title, draft.flags, {
                ...(draft.estimate !== undefined ? { estimate: draft.estimate } : {}),
                ...(assignees[index] !== undefined ? { assigneePath: assignees[index] } : {}),
                dependsOnPaths: [
                  ...links[index].drafts.map((at) => paths[at]),
                  ...links[index].existing,
                ],
                ...(draft.description !== undefined
                  ? { description: demoteHeadings(draft.description) }
                  : {}),
                ...(stages[index] !== undefined ? { substreamPath: stages[index] } : {}),
              });
              paths[index] = file.path;
            } catch (error) {
              const made = paths.filter((path) => path !== undefined);
              const message = error instanceof Error ? error.message : String(error);
              throw new McpToolError(
                `«${draft.title}» не создана: ${message}` +
                  (made.length > 0 ? ` Уже создано: ${made.join(", ")}.` : " Ничего не создано."),
              );
            }
          }
          await watch.settle(paths);

          if (layout === "auto") autoLayout(home);
          const tasks = allTasks(home);
          const byPath = new Map(tasks.map((task) => [task.path, task]));
          return {
            stream: home.stream.path,
            created: drafts.map((draft, index) => {
              const task = byPath.get(paths[index]);
              return {
                ...(draft.ref !== undefined ? { ref: draft.ref } : {}),
                ...(task
                  ? taskJson(home.project, task)
                  : { path: paths[index], title: draft.title }),
              };
            }),
          };
        }),
    },
    {
      name: "update_task",
      title: "Изменить задачу",
      description: [
        "Меняет задачу. Поля: title (заметка переименуется — ответ даёт новый путь), description (Markdown, заменяет описание целиком), status (todo / in_progress / review / done / canceled), estimate (SP; null — убрать), assignee (имя или путь сотрудника; null — снять), sprint (название или путь спринта из list_sprints, «Команда/Спринт» при совпадении названий; null — убрать из спринта), group (имя визуальной группы на доске; null — убрать из группы), substream (подстрим стрима — этап задачи, путь или название; null — без этапа; можно и у задачи из Jira), add_flags / remove_flags, add_depends_on / remove_depends_on (путь или точное название задачи стрима), local_only (true — не отправлять в трекер).",
        "Локальной задаче status ставит и даты работы: started — при первом уходе из todo, finished — при переходе в done / canceled.",
        "Задача из Jira (tracked): title, description и local_only не меняются. status, estimate, assignee и sprint пишутся черновиком плана (как на экране планирования спринта), связи — в заметку (как на экране задач); в Jira ничего не уходит — отправляет человек кнопкой в плагине. Ответ показывает отличия от Jira в jira_changes (связь с локальной задачей туда не входит); значение, равное Jira, изменение снимает. discard_jira_changes: true — отменить все изменения задачи для Jira, и сделанные человеком в плагине.",
      ].join("\n"),
      inputSchema: {
        type: "object",
        properties: {
          task: TASK_ARG,
          title: { type: "string" },
          description: TASK_DESCRIPTION,
          status: { type: "string", enum: [...TASK_STATUSES] },
          estimate: { type: ["number", "null"], minimum: 0 },
          assignee: { type: ["string", "null"] },
          sprint: { type: ["string", "null"] },
          group: { type: ["string", "null"] },
          substream: { type: ["string", "null"] },
          add_flags: FLAGS_SCHEMA,
          remove_flags: FLAGS_SCHEMA,
          add_depends_on: { type: "array", items: { type: "string" } },
          remove_depends_on: { type: "array", items: { type: "string" } },
          local_only: { type: "boolean" },
          discard_jira_changes: { type: "boolean" },
        },
        required: ["task"],
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      run: (args) =>
        writing(async (watch) => {
          const home = findTask(requiredString(args, "task"));
          const { task, tasks, project } = home;
          const tracked = isTrackerTask(task);
          const title = optionalString(args, "title")?.trim();
          if (title !== undefined && title.length === 0) throw new McpToolError("title пуст.");
          const description = optionalString(args, "description");
          const status = taskStatusOf(args.status, "status");
          const estimate = estimateOf(args.estimate, "estimate");
          const addFlags = flagList(args.add_flags, "add_flags");
          const removeFlags = flagList(args.remove_flags, "remove_flags");
          const addDeps = stringList(args.add_depends_on, "add_depends_on");
          const removeDeps = stringList(args.remove_depends_on, "remove_depends_on");
          const assigneeArg = nullableString(args, "assignee");
          const sprintArg = nullableString(args, "sprint");
          const groupArg = nullableString(args, "group");
          const substreamArg = nullableString(args, "substream");
          const localOnly = optionalBoolean(args, "local_only");
          const discard = optionalBoolean(args, "discard_jira_changes") ?? false;

          if (tracked) {
            const shared = [
              title !== undefined && "title",
              description !== undefined && "description",
              localOnly !== undefined && "local_only",
            ].filter(Boolean);
            if (shared.length > 0) {
              throw new McpToolError(
                `${task.trackerKey ?? task.title} — задача из Jira: ${shared.join(", ")} у неё не меняются.`,
              );
            }
            if (discard) {
              const drafts = [
                status !== undefined && "status",
                estimate !== undefined && "estimate",
                assigneeArg !== undefined && "assignee",
                sprintArg !== undefined && "sprint",
                addDeps.length > 0 && "add_depends_on",
                removeDeps.length > 0 && "remove_depends_on",
              ].filter(Boolean);
              if (drafts.length > 0) {
                throw new McpToolError(
                  `discard_jira_changes отменяет все изменения для Jira — не передавай вместе с ним ${drafts.join(", ")}.`,
                );
              }
            }
          } else if (discard) {
            throw new McpToolError(
              `«${task.title}» — локальная задача: изменений для Jira у неё нет.`,
            );
          }

          const resolveTask = (ref: string): string => {
            const byPath = tasks.find((other) => other.path === ref || other.path === withMd(ref));
            if (byPath) return byPath.path;
            const titled = tasks.filter((other) => sameText(other.title, ref));
            if (titled.length === 1) return titled[0].path;
            throw new McpToolError(
              titled.length > 1
                ? `Задач «${ref}» в стриме несколько — укажи путь.`
                : `Задача «${ref}» не найдена в стриме.`,
            );
          };
          let dependsOn = [...task.dependsOnPaths];
          const localDeps = [...task.localDependsOnPaths];
          for (const ref of removeDeps) {
            const path = resolveTask(ref);
            dependsOn = dependsOn.filter((other) => other !== path);
          }
          for (const ref of addDeps) {
            const path = resolveTask(ref);
            if (dependsOn.includes(path)) continue;
            if (path === task.path) throw new McpToolError("Задача не может ждать саму себя.");
            if (!taskDependencyTargets(path, tasks).has(task.path)) {
              const other = tasks.find((candidate) => candidate.path === path);
              throw new McpToolError(
                `Связь с «${other?.title ?? path}» дала бы цикл: она уже ждёт эту задачу.`,
              );
            }
            dependsOn.push(path);
            // A link with another team's task stays here: their project is theirs.
            const other = tasks.find((candidate) => candidate.path === path);
            if ((task.otherTeam || other?.otherTeam) && !localDeps.includes(path)) {
              localDeps.push(path);
            }
          }
          const assigneePath =
            assigneeArg === undefined
              ? undefined
              : assigneeArg === null || assigneeArg.trim().length === 0
                ? null
                : findPerson(project, assigneeArg);
          const sprint =
            sprintArg === undefined
              ? undefined
              : sprintArg === null || sprintArg.trim().length === 0
                ? null
                : findSprint(project, sprintArg.trim());
          const group =
            groupArg === undefined
              ? undefined
              : groupArg === null || groupArg.trim().length === 0
                ? null
                : groupArg.trim();

          const substream =
            substreamArg === undefined
              ? undefined
              : substreamArg === null || substreamArg.trim().length === 0
                ? null
                : findStage(project, home.stream.path, substreamArg.trim());

          const before = await watch.snapshot(tasks.map((other) => other.path));
          // What the task holds now: a tracked one's drafts over the tracker's values.
          const current = tracked ? plannedTask(task) : task;
          let flags = task.flags.filter((flag) => !removeFlags.includes(flag));
          for (const flag of addFlags) if (!flags.includes(flag)) flags.push(flag);
          flags = TASK_FLAGS.filter((flag) => flags.includes(flag));
          if (flags.join() !== task.flags.join()) await repository.setTaskFlags(task.path, flags);
          if (status !== undefined && status !== current.status) {
            if (tracked) await repository.setTaskPlanStatus(task.path, planStatusFor(task, status));
            else await repository.setTaskStatus(task.path, status);
          }
          if (estimate !== undefined && estimate !== (current.estimate ?? null)) {
            if (tracked) {
              await repository.setTaskPlanEstimate(task.path, planEstimateFor(task, estimate));
            } else {
              await repository.setTaskEstimate(task.path, estimate);
            }
          }
          if (assigneePath !== undefined && assigneePath !== current.assigneePath) {
            if (tracked) {
              await repository.setTaskPlanAssignee(task.path, planAssigneeFor(task, assigneePath));
            } else {
              await repository.setTaskAssignee(task.path, assigneePath);
            }
          }
          if (sprint !== undefined) {
            const next = planValueFor(task, sprint);
            const stored =
              task.planSprint === undefined || task.planSprint === PLAN_NONE
                ? (task.planSprint ?? null)
                : (task.planSprintPath ?? task.planSprint);
            if (next !== stored) await repository.setTaskPlanSprint(task.path, next);
          }
          if (localOnly !== undefined && localOnly !== task.localOnly) {
            await repository.setTaskLocalOnly(task.path, localOnly);
          }
          if (group !== undefined && group !== (task.group ?? null)) {
            if (group !== null) gatherGroupRows(home, new Map([[task.path, group]]));
            await repository.setTaskGroup(task.path, group);
          }
          if (substream !== undefined && substream !== task.substreamPath) {
            await repository.setTaskSubstream(task.path, substream);
          }
          if (dependsOn.join("\n") !== task.dependsOnPaths.join("\n")) {
            await repository.setTaskDependencies(task, dependsOn, localDeps);
          }
          if (description !== undefined) {
            await repository.setTaskDescription(task.path, demoteHeadings(description));
          }
          let path = task.path;
          if (discard) {
            const folder = allTasks(home);
            const own = folder.find((other) => other.path === task.path);
            if (own) path = await repository.discardTrackerChanges(own, folder, null);
          }
          if (title !== undefined && title !== task.title) {
            path = await repository.renameTask(task, title, tasks);
          }
          // A rename re-points the siblings' `depends_on` too; unchanged notes need no wait.
          const renamed = (key: string): string => (key === task.path ? path : key);
          await watch.settle(
            tasks.map((other) => renamed(other.path)),
            new Map([...before].map(([key, value]) => [renamed(key), value])),
          );

          const after = streamTasks(home).find((candidate) => candidate.path === path);
          return {
            ...(after ? taskJson(project, after) : { path }),
            description: await repository.readTaskDescription(path),
          };
        }),
    },
    {
      name: "group_tasks",
      title: "Сгруппировать задачи",
      description:
        "Кладёт задачи стрима в визуальную группу (облако на доске; group — имя, новое или существующее) или убирает из групп (group: null). Задачи группы встают на доске одна под другой, колонки не меняются. Работает и для задач из Jira: группа локальная.",
      inputSchema: {
        type: "object",
        properties: {
          stream: STREAM_ARG,
          tasks: {
            type: "array",
            minItems: 1,
            items: { type: "string" },
            description: "Пути или точные названия задач стрима.",
          },
          group: { type: ["string", "null"] },
        },
        required: ["stream", "tasks", "group"],
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      run: (args) =>
        writing(async (watch) => {
          const home = findTaskStream(requiredString(args, "stream"));
          const refs = stringList(args.tasks, "tasks");
          if (refs.length === 0) throw new McpToolError("Нужен непустой список tasks.");
          if (args.group === undefined) throw new McpToolError("Нужен group (имя или null).");
          const groupArg = nullableString(args, "group");
          const group =
            groupArg === null || groupArg === undefined || groupArg.trim().length === 0
              ? null
              : groupArg.trim();
          const tasks = streamTasks(home);
          const targets = refs.map((ref) => {
            const byPath = tasks.find((task) => task.path === ref || task.path === withMd(ref));
            if (byPath) return byPath;
            const titled = tasks.filter((task) => sameText(task.title, ref));
            if (titled.length === 1) return titled[0];
            throw new McpToolError(
              titled.length > 1
                ? `Задач «${ref}» в стриме несколько — укажи путь.`
                : `Задача «${ref}» не найдена в стриме.`,
            );
          });
          const changed = targets.filter((task) => (task.group ?? null) !== group);
          if (changed.length > 0) {
            const before = await watch.snapshot(changed.map((task) => task.path));
            if (group !== null) {
              gatherGroupRows(home, new Map(changed.map((task) => [task.path, group])));
            }
            for (const task of changed) await repository.setTaskGroup(task.path, group);
            await watch.settle(
              changed.map((task) => task.path),
              before,
            );
          }
          const after = new Map(streamTasks(home).map((task) => [task.path, task]));
          return {
            stream: home.stream.path,
            group,
            tasks: targets.map((task) => taskJson(home.project, after.get(task.path) ?? task)),
          };
        }),
    },
    {
      name: "layout_tasks",
      title: "Разложить доску задач",
      description:
        "Раскладывает доску задач стрима заново, как кнопка «Разложить автоматически»: колонки — по зависимостям, строки — с наименьшим числом пересечений, группы вместе. Ручная раскладка человека теряется — вызывай, когда задач и связей стало заметно больше или человек попросил.",
      inputSchema: { type: "object", properties: { stream: STREAM_ARG }, required: ["stream"] },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      run: (args) =>
        serialized(async () => {
          const home = findTaskStream(requiredString(args, "stream"));
          autoLayout(home);
          return { stream: home.stream.path, laid_out: streamTasks(home).length };
        }),
    },
    {
      name: "delete_task",
      title: "Удалить черновик",
      description:
        "Удаляет черновик — локальную задачу с флагом draft: заметка уходит в корзину Obsidian, связи других задач стрима с ней снимаются. Задачу из Jira и проработанную (без draft) удалить нельзя.",
      inputSchema: { type: "object", properties: { task: TASK_ARG }, required: ["task"] },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      run: (args) =>
        writing(async (watch) => {
          const { task, tasks } = findTask(requiredString(args, "task"));
          if (task.trackerId !== undefined) {
            throw new McpToolError(
              `${task.trackerKey ?? task.title} — задача из Jira: её агент не удаляет.`,
            );
          }
          if (!task.flags.includes("draft")) {
            throw new McpToolError(
              `«${task.title}» не черновик (нет флага draft) — удалить её может только человек.`,
            );
          }
          const siblings = tasks.filter((other) => other.path !== task.path);
          const before = await watch.snapshot(siblings.map((other) => other.path));
          const unlinked = siblings.filter((other) => other.dependsOnPaths.includes(task.path));
          await repository.deleteTask(task, tasks);
          await watch.settle(
            siblings.map((other) => other.path),
            before,
          );
          return {
            deleted: task.path,
            unlinked: unlinked.map((other) => other.path),
          };
        }),
    },
  ];
}
