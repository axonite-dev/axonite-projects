import { App, EventRef, getFrontMatterInfo, TFile } from "obsidian";
import type { McpTool } from "@/mcpServer";
import type { Project, Stream } from "@/model";
import type { ProjectsRepository } from "@/repository";
import { withPlannedSprints } from "@/sprintPlan";
import { autoLayoutPositions } from "@/taskLayout";
import {
  filterTasks,
  placeTasks,
  prunePositions,
  StreamTask,
  TASK_FLAGS,
  TaskFilter,
  TaskFlag,
  TaskPosition,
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
}

/** How to use the server, sent to the agent on `initialize`. */
export const MCP_INSTRUCTIONS = [
  "Axonite Projects — плагин Obsidian для ведения проектов: проекты → стримы (направления работ) → задачи стрима.",
  "Всё хранится заметками Markdown в волте; идентификатор стрима и задачи — путь заметки в волте (например «Projects/Pay/Streams/2026/11/Оплата/Tasks/API.md»).",
  "Декомпозиция стрима: прочитай стрим (get_stream) и его задачи (list_tasks), затем создай черновики одним вызовом create_tasks — со связями depends_on (задача ждёт перечисленные), предварительной оценкой estimate в story points (1, 2, 3, 5, 8, 13) и описанием.",
  "Новые задачи локальные и в Jira не уходят. Флаг draft — задача не проработана; снимай его (update_task, remove_flags) только когда у задачи есть понятное описание, критерии готовности и оценка. Флаг attention — вопрос к человеку: сформулируй его в описании. Флаг blocked — задача заблокирована извне.",
  "Описание — Markdown; используй заголовки ### и мельче (# и ## понижаются автоматически). Удобный шаблон: цель, что сделать, критерии готовности, открытые вопросы.",
  "Задачи из Jira (tracked: true) только читай: менять у них можно только флаги. Задачи есть только у стримов верхнего уровня (can_have_tasks: true).",
].join("\n");

/** At most this many tasks are created by one `create_tasks` call. */
const MAX_BATCH = 60;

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

/** A note's body without its frontmatter and without the `## Логи` section. */
export function streamBody(content: string): string {
  const info = getFrontMatterInfo(content);
  const lines = content.slice(info.contentStart).split("\n");
  const start = lines.findIndex((line) => /^##\s+Логи\s*$/.test(line));
  if (start >= 0) {
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^#{1,2}\s/.test(lines[i])) {
        end = i;
        break;
      }
    }
    lines.splice(start, end - start);
  }
  return lines.join("\n").trim();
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
  return {
    ...(ref !== undefined ? { ref } : {}),
    title,
    ...(description !== undefined ? { description } : {}),
    ...(estimate !== undefined ? { estimate } : {}),
    flags: args.flags === undefined ? ["draft"] : flagList(args.flags, `${what}.flags`),
    ...(assignee !== undefined ? { assignee } : {}),
    dependsOn: stringList(args.depends_on, `${what}.depends_on`),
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

  const streamTasks = (home: StreamHome): StreamTask[] =>
    withPlannedSprints(
      repository.listStreamTasks(
        home.stream.path,
        new Set(home.project.persons.map((person) => person.path)),
      ),
      home.project.teams.flatMap((team) => team.sprints),
    );

  /** The stream a task-holding stream ref names; refuses a stream without tasks. */
  const findTaskStream = (ref: string): StreamHome => {
    const home = findStream(ref);
    if (!repository.canHaveTasks(home.stream.path)) {
      throw new McpToolError(
        `У «${home.stream.title}» задач нет: они есть только у стримов верхнего уровня.`,
      );
    }
    return home;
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

  const taskJson = (project: Project, task: StreamTask): Record<string, unknown> => ({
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
    ...(task.danglingDependsOn.length > 0 ? { dangling_depends_on: task.danglingDependsOn } : {}),
    tracked: task.trackerId !== undefined,
    ...(task.trackerKey ? { tracker_key: task.trackerKey } : {}),
    ...(task.trackerStatus ? { tracker_status: task.trackerStatus } : {}),
    ...(task.trackerSprint ? { sprint: task.trackerSprint.name } : {}),
    ...(task.localOnly ? { local_only: true } : {}),
  });

  const streamJson = (project: Project, stream: Stream): Record<string, unknown> => {
    const canHaveTasks = repository.canHaveTasks(stream.path);
    const tasks = canHaveTasks ? streamTasks({ project, stream }) : [];
    return {
      path: stream.path,
      title: stream.title,
      status: stream.status,
      priority: stream.priority,
      ...(stream.start ? { start: stream.start } : {}),
      ...(stream.end ? { end: stream.end } : {}),
      ...(stream.parentPath ? { parent: stream.parentPath } : {}),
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
  const FLAGS_SCHEMA = { type: "array", items: { type: "string", enum: [...TASK_FLAGS] } };

  return [
    {
      name: "list_projects",
      title: "Проекты",
      description: "Проекты волта: название, путь, число стримов и сотрудников.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      run: async () =>
        projects().map((project) => ({
          name: project.name,
          path: project.path,
          streams: project.streams.length,
          persons: project.persons.length,
        })),
    },
    {
      name: "list_streams",
      title: "Стримы проекта",
      description:
        "Стримы проекта: путь, название, статус, приоритет, сроки (start/end), эпик Jira, ответственный, исполнители, can_have_tasks (задачи есть только у стримов верхнего уровня) и число задач. Закрытые (done / canceled) скрыты, пока не попросишь.",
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
        "Стрим целиком: поля, текст заметки (описание, ToDo — без раздела логов), последние записи лога, подстримы и задачи кратко.",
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
        const tasks = repository.canHaveTasks(home.stream.path) ? streamTasks(home) : [];
        return {
          ...streamJson(home.project, home.stream),
          project: home.project.name,
          body: streamBody(content),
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
      description:
        "Задачи стрима: путь, название, статус (todo / in_progress / review / done / canceled), оценка в SP, исполнитель, флаги (draft — не проработана, attention — вопрос к человеку, blocked), depends_on (пути задач, которых она ждёт), tracked (из Jira) с ключом и спринтом.",
      inputSchema: {
        type: "object",
        properties: {
          stream: STREAM_ARG,
          include_closed: {
            type: "boolean",
            description: "Показать и done / canceled (по умолчанию да).",
          },
        },
        required: ["stream"],
      },
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const home = findTaskStream(requiredString(args, "stream"));
        const closed = optionalBoolean(args, "include_closed") ?? true;
        return streamTasks(home)
          .filter((task) => closed || (task.status !== "done" && task.status !== "canceled"))
          .sort((a, b) => a.created.localeCompare(b.created))
          .map((task) => taskJson(home.project, task));
      },
    },
    {
      name: "get_task",
      title: "Задача",
      description: "Задача целиком: поля как в list_tasks и описание (Markdown).",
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
      name: "create_tasks",
      title: "Создать задачи",
      description: [
        "Создаёт в стриме локальные задачи — всю декомпозицию одним вызовом. В Jira ничего не уходит.",
        'У каждой задачи: title; необязательные ref (метка для ссылок внутри вызова), description (Markdown), estimate (SP), flags (по умолчанию ["draft"]), assignee (имя или путь сотрудника проекта), depends_on — чего задача ждёт: ref задачи этого вызова, путь или точное название существующей задачи стрима.',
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
                description: { type: "string" },
                estimate: { type: "number", minimum: 0 },
                flags: FLAGS_SCHEMA,
                assignee: { type: "string" },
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
          const { links, order } = planDrafts(drafts, streamTasks(home));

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

          const tasks = streamTasks(home);
          if (layout === "auto") {
            const visible = filterTasks(tasks, host.taskFilter());
            const positions = new Map(Object.entries(host.taskPositions(home.stream.path)));
            const next = autoLayoutPositions(visible, positions, placeTasks(visible, positions));
            host.saveTaskPositions(home.stream.path, prunePositions(tasks, next));
          }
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
        "Меняет локальную задачу: title (заметка переименуется — ответ даёт новый путь), description (Markdown, заменяет описание целиком), estimate (SP; null — убрать), add_flags / remove_flags, add_depends_on / remove_depends_on (путь или точное название задачи стрима), assignee (имя или путь сотрудника; null — снять).",
        "У задачи из Jira (tracked) меняются только флаги. Статус этим инструментом не меняется.",
      ].join("\n"),
      inputSchema: {
        type: "object",
        properties: {
          task: TASK_ARG,
          title: { type: "string" },
          description: { type: "string" },
          estimate: { type: ["number", "null"], minimum: 0 },
          add_flags: FLAGS_SCHEMA,
          remove_flags: FLAGS_SCHEMA,
          add_depends_on: { type: "array", items: { type: "string" } },
          remove_depends_on: { type: "array", items: { type: "string" } },
          assignee: { type: ["string", "null"] },
        },
        required: ["task"],
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      run: (args) =>
        writing(async (watch) => {
          const home = findTask(requiredString(args, "task"));
          const { task, tasks, project } = home;
          const title = optionalString(args, "title")?.trim();
          if (title !== undefined && title.length === 0) throw new McpToolError("title пуст.");
          const description = optionalString(args, "description");
          const estimate = estimateOf(args.estimate, "estimate");
          const addFlags = flagList(args.add_flags, "add_flags");
          const removeFlags = flagList(args.remove_flags, "remove_flags");
          const addDeps = stringList(args.add_depends_on, "add_depends_on");
          const removeDeps = stringList(args.remove_depends_on, "remove_depends_on");
          const assigneeArg = args.assignee;
          if (
            assigneeArg !== undefined &&
            assigneeArg !== null &&
            typeof assigneeArg !== "string"
          ) {
            throw new McpToolError("assignee — строка или null.");
          }

          if (task.trackerId !== undefined) {
            const shared = [
              title !== undefined && "title",
              description !== undefined && "description",
              estimate !== undefined && "estimate",
              addDeps.length > 0 && "add_depends_on",
              removeDeps.length > 0 && "remove_depends_on",
              assigneeArg !== undefined && "assignee",
            ].filter(Boolean);
            if (shared.length > 0) {
              throw new McpToolError(
                `${task.trackerKey ?? task.title} — задача из Jira: у неё меняются только флаги (не ${shared.join(", ")}).`,
              );
            }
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
          }
          const assigneePath =
            assigneeArg === undefined
              ? undefined
              : assigneeArg === null || assigneeArg.trim().length === 0
                ? null
                : findPerson(project, assigneeArg);

          const before = await watch.snapshot(tasks.map((other) => other.path));
          let flags = task.flags.filter((flag) => !removeFlags.includes(flag));
          for (const flag of addFlags) if (!flags.includes(flag)) flags.push(flag);
          flags = TASK_FLAGS.filter((flag) => flags.includes(flag));
          if (flags.join() !== task.flags.join()) await repository.setTaskFlags(task.path, flags);
          if (estimate !== undefined && estimate !== (task.estimate ?? null)) {
            await repository.setTaskEstimate(task.path, estimate);
          }
          if (assigneePath !== undefined && assigneePath !== task.assigneePath) {
            await repository.setTaskAssignee(task.path, assigneePath);
          }
          if (dependsOn.join("\n") !== task.dependsOnPaths.join("\n")) {
            await repository.setTaskDependencies(task, dependsOn);
          }
          if (description !== undefined) {
            await repository.setTaskDescription(task.path, demoteHeadings(description));
          }
          let path = task.path;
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
