import { editorInfoField, Menu, setIcon, setTooltip, TFile } from "obsidian";
import { EditorState, StateField } from "@codemirror/state";
import { EditorView, Panel, showPanel } from "@codemirror/view";
import { insertEmptyLogEntryIntoView, insertEmptyTodoTaskIntoView } from "@/LogEntryButton";
import {
  firstStreamSectionLine,
  insertStreamSections,
  KindDef,
  missingStreamSections,
  StreamSection,
} from "@/model";
import { projectGanttIcon } from "@/ganttIcon";
import { STREAM_TASKS_ICON } from "@/StreamTasksView";
import { renderIntegrationLogo } from "@/AxoniteProjectsSettingTab";
import { INTEGRATIONS } from "@/integrations";
import { ProjectsRepository } from "@/repository";
import {
  DEFAULT_STREAM_PRIORITY,
  getStreamStatusTransitions,
  resolveKindColor,
  STREAM_PRIORITIES,
  STREAM_PRIORITY_COLORS,
  STREAM_PRIORITY_ICONS,
  STREAM_PRIORITY_LABELS,
  STREAM_STATUS_COLORS,
  STREAM_STATUS_ICONS,
  STREAM_STATUS_LABELS,
  STREAM_STATUSES,
  StreamPriority,
  StreamStatus,
} from "@/settings";

/** Picks the `status` value out of a note's leading YAML frontmatter, if valid. */
function readStreamStatusFromDoc(doc: string): StreamStatus | null {
  const frontmatter = /^---\n([\s\S]*?)\n---/.exec(doc);
  if (!frontmatter) return null;
  const statusLine = /^status:\s*(.+)$/m.exec(frontmatter[1]);
  if (!statusLine) return null;
  const value = statusLine[1].trim().replace(/^["']|["']$/g, "");
  return (STREAM_STATUSES as readonly string[]).includes(value) ? (value as StreamStatus) : null;
}

/**
 * Picks the `priority` value out of a note's leading YAML frontmatter, falling
 * back to {@link DEFAULT_STREAM_PRIORITY} when the field is absent or unknown
 * (legacy notes have no `priority`). Read from the doc, like the status, so the
 * button stays in sync the instant the frontmatter changes.
 */
function readStreamPriorityFromDoc(doc: string): StreamPriority {
  const frontmatter = /^---\n([\s\S]*?)\n---/.exec(doc);
  if (!frontmatter) return DEFAULT_STREAM_PRIORITY;
  const priorityLine = /^priority:\s*(.+)$/m.exec(frontmatter[1]);
  if (!priorityLine) return DEFAULT_STREAM_PRIORITY;
  const value = priorityLine[1].trim().replace(/^["']|["']$/g, "");
  return (STREAM_PRIORITIES as readonly string[]).includes(value)
    ? (value as StreamPriority)
    : DEFAULT_STREAM_PRIORITY;
}

/** Picks the `kind` key out of a note's leading YAML frontmatter, or `null` when absent. */
function readStreamKindFromDoc(doc: string): string | null {
  const frontmatter = /^---\n([\s\S]*?)\n---/.exec(doc);
  if (!frontmatter) return null;
  const kindLine = /^kind:\s*(.+)$/m.exec(frontmatter[1]);
  if (!kindLine) return null;
  const value = kindLine[1].trim().replace(/^["']|["']$/g, "");
  return value.length > 0 ? value : null;
}

/** Picks the `tracker_parent` (the Jira epic's key) out of a note's frontmatter, or `null`. */
function readTrackerParentFromDoc(doc: string): string | null {
  const frontmatter = /^---\n([\s\S]*?)\n---/.exec(doc);
  if (!frontmatter) return null;
  const line = /^tracker_parent:\s*(.+)$/m.exec(frontmatter[1]);
  if (!line) return null;
  const value = line[1].trim().replace(/^["']|["']$/g, "");
  return value.length > 0 ? value : null;
}

/** The frontmatter-derived data the panel renders; `null` when the note isn't a stream. */
interface StreamPanelData {
  readonly file: TFile;
  readonly status: StreamStatus;
  readonly priority: StreamPriority;
  readonly project: { path: string; name: string } | null;
  /** Current kind key (frontmatter `kind`), or `null` when the stream has none. */
  readonly kind: string | null;
  /** Kinds the parent project offers (for the picker dropdown). */
  readonly kinds: KindDef[];
  /** The stream has a tasks board — a top-level stream, or a substream of one. */
  readonly hasTasks: boolean;
  /** The stream is a top-level one with a folder of its own — it may be linked to an epic. */
  readonly canLinkEpic: boolean;
  /** The Jira epic the stream's tasks come from (`tracker_parent`), or `null`. */
  readonly epic: string | null;
}

function computeStreamPanelData(
  state: EditorState,
  repository: ProjectsRepository,
): StreamPanelData | null {
  const file = state.field(editorInfoField, false)?.file ?? null;
  if (!file || !repository.isStreamPath(file)) return null;

  const doc = state.doc.toString();
  const status = readStreamStatusFromDoc(doc);
  if (!status) return null;
  const priority = readStreamPriorityFromDoc(doc);
  const project = repository.projectNoteForStream(file);
  const kind = readStreamKindFromDoc(doc);
  const kinds = repository.projectKindsForStream(file);
  const hasTasks = repository.hasTaskBoard(file.path);
  const canLinkEpic = repository.canHaveTasks(file.path);
  const epic = canLinkEpic ? readTrackerParentFromDoc(doc) : null;
  return { file, status, priority, project, kind, kinds, hasTasks, canLinkEpic, epic };
}

/** A cheap content signature of a kinds list, for {@link streamPanelDataEqual}. */
function kindsSignature(kinds: KindDef[]): string {
  return kinds.map((kind) => `${kind.key}:${kind.label}:${kind.color}`).join("|");
}

/** Whether two panel datas would render identically (so the panel can be reused). */
function streamPanelDataEqual(a: StreamPanelData | null, b: StreamPanelData | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.status === b.status &&
    a.priority === b.priority &&
    a.file.path === b.file.path &&
    a.project?.path === b.project?.path &&
    a.project?.name === b.project?.name &&
    a.kind === b.kind &&
    a.hasTasks === b.hasTasks &&
    a.canLinkEpic === b.canLinkEpic &&
    a.epic === b.epic &&
    kindsSignature(a.kinds) === kindsSignature(b.kinds)
  );
}

/**
 * In-note widget for stream notes (Task 6): a panel above the body with a button
 * showing the current status (emoji + Russian label + a chevron). Clicking it opens
 * a dropdown of the allowed transitions from the current status (see
 * `STREAM_STATUS_TRANSITIONS`), each labelled with its action text; selecting one
 * reuses the Task 4 flow — `onSelect` writes the new `status`, and the status
 * watcher reconciles `updated` and appends the change-log entry.
 *
 * Implemented as a CodeMirror **panel** (`showPanel`) rather than a block decoration:
 * panels live in `.cm-panels-top`, outside the scroller, so the bar stays pinned to
 * the top of the editor while scrolling a long note. A block decoration would scroll
 * with the body and — because CodeMirror only renders the visible viewport — get
 * unmounted entirely once the top of the doc scrolls far enough out of view. Like the
 * log-entry button it lives only in the editor (Live Preview + source); the read-only
 * Reading view has no CodeMirror extension.
 *
 * The frontmatter-derived data is funnelled through {@link panelDataField}, a state
 * field that re-reads the doc but keeps the same value reference unless the rendered
 * status/priority/file/project actually change. `showPanel` depends only on that
 * field, so typing in the note body never churns the panel — it rebuilds only when
 * the displayed data changes.
 */
export function streamStatusPanelExtension(
  repository: ProjectsRepository,
  onSelect: (file: TFile, to: StreamStatus) => void,
  onSelectPriority: (file: TFile, to: StreamPriority) => void,
  onSelectKind: (file: TFile, to: string | null) => void,
  onOpenGantt: (file: TFile) => void,
  onOpenTasks: (file: TFile) => void,
  onEpic: (file: TFile, event: MouseEvent) => void,
) {
  const panelDataField = StateField.define<StreamPanelData | null>({
    create: (state) => computeStreamPanelData(state, repository),
    update(value, tr) {
      if (!tr.docChanged) return value;
      const next = computeStreamPanelData(tr.state, repository);
      return streamPanelDataEqual(value, next) ? value : next;
    },
  });

  const panel = showPanel.compute([panelDataField], (state) => {
    const data = state.field(panelDataField);
    if (!data) return null;
    return (view: EditorView): Panel =>
      new StreamStatusPanel(
        view,
        data,
        onSelect,
        onSelectPriority,
        onSelectKind,
        onOpenGantt,
        onOpenTasks,
        onEpic,
      );
  });

  return [panelDataField, panel];
}

/**
 * The top panel rendered for a stream note: the «Показать на Ганте» jump (see
 * `openProjectGanttTab`), the priority picker, the status button (opens the transition dropdown), the «Добавить лог» and
 * «Добавить ToDo» buttons, and a "⋯" menu of secondary actions. Implements
 * CodeMirror's {@link Panel} interface.
 */
class StreamStatusPanel implements Panel {
  readonly dom: HTMLElement;
  readonly top = true;

  constructor(
    private readonly view: EditorView,
    private readonly data: StreamPanelData,
    private readonly onSelect: (file: TFile, to: StreamStatus) => void,
    private readonly onSelectPriority: (file: TFile, to: StreamPriority) => void,
    private readonly onSelectKind: (file: TFile, to: string | null) => void,
    /** Jumps to the project's Gantt page with this stream scrolled to and flashed; the plugin owns the leaves. */
    private readonly onOpenGantt: (file: TFile) => void,
    /** Opens (or reveals) the stream's tasks screen. */
    private readonly onOpenTasks: (file: TFile) => void,
    /** The stream's Jira epic: the picker for a stream with none, else its menu. */
    private readonly onEpic: (file: TFile, event: MouseEvent) => void,
  ) {
    this.dom = this.render();
  }

  private render(): HTMLElement {
    const panel = document.createElement("div");
    panel.className = "axonite-projects-status-panel";

    // «Показать на Ганте», leftmost: icon-only. Closes this note and lands on the
    // project's Gantt page with the stream's row scrolled to and flashed. Omitted
    // when the project can't be resolved.
    if (this.data.project) {
      const ganttButton = panel.createEl("button", { cls: "axonite-projects-gantt-btn" });
      ganttButton.type = "button";
      const ganttIcon = ganttButton.createSpan({ cls: "axonite-projects-gantt-btn-icon" });
      setIcon(ganttIcon, projectGanttIcon());
      setTooltip(ganttButton, "Показать на Ганте");
      ganttButton.setAttribute("aria-label", "Показать на Ганте");
      ganttButton.addEventListener("mousedown", (event) => event.preventDefault());
      ganttButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.onOpenGantt(this.data.file);
      });
    }

    // «Задачи», next to the Gantt jump: icon-only, opens the stream's tasks screen in a
    // tab of its own (the note stays). A top-level stream and its substreams have tasks;
    // only a top-level one is linked to an epic.
    if (this.data.hasTasks) {
      const tasksButton = panel.createEl("button", { cls: "axonite-projects-gantt-btn" });
      tasksButton.type = "button";
      const tasksIcon = tasksButton.createSpan({ cls: "axonite-projects-gantt-btn-icon" });
      setIcon(tasksIcon, STREAM_TASKS_ICON);
      setTooltip(tasksButton, "Задачи стрима");
      tasksButton.setAttribute("aria-label", "Задачи стрима");
      tasksButton.addEventListener("mousedown", (event) => event.preventDefault());
      tasksButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.onOpenTasks(this.data.file);
      });
    }
    if (this.data.canLinkEpic) {
      // The Jira epic the tasks come from: its mark and key, or the faint mark alone.
      const epicButton = panel.createEl("button", { cls: "axonite-projects-epic-btn" });
      epicButton.type = "button";
      epicButton.appendChild(renderIntegrationLogo(INTEGRATIONS.jira.logo));
      if (this.data.epic) epicButton.createSpan({ text: this.data.epic });
      else epicButton.addClass("is-empty");
      const epicTip = this.data.epic ? `Эпик Jira: ${this.data.epic}` : "Привязать эпик Jira";
      setTooltip(epicButton, epicTip);
      epicButton.setAttribute("aria-label", epicTip);
      epicButton.addEventListener("mousedown", (event) => event.preventDefault());
      epicButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.onEpic(this.data.file, event);
      });
    }

    // Priority picker, left of the status button: icon-only (current priority's
    // colored icon + a dropdown chevron, no label). Its menu lists every priority
    // as a bare colored icon.
    const priorityButton = panel.createEl("button", { cls: "axonite-projects-priority-btn" });
    priorityButton.type = "button";
    setTooltip(priorityButton, `Приоритет: ${STREAM_PRIORITY_LABELS[this.data.priority]}`);
    priorityButton.setAttribute("aria-label", "Изменить приоритет стрима");
    const priorityIcon = priorityButton.createSpan({ cls: "axonite-projects-priority-icon" });
    setIcon(priorityIcon, STREAM_PRIORITY_ICONS[this.data.priority]);
    priorityIcon.style.color = STREAM_PRIORITY_COLORS[this.data.priority];
    const priorityChevron = priorityButton.createSpan({
      cls: "axonite-projects-priority-chevron",
    });
    setIcon(priorityChevron, "chevron-down");
    priorityButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openPriorityMenu(priorityButton);
    });

    // Kind picker, between priority and status: a colored swatch of the current kind
    // (faint when none) + a dropdown chevron. Shown only when the parent project
    // declares kinds (or the stream already has one to clear) — there is nothing to
    // pick otherwise. Its menu lists each project kind plus a "Без типа" clear item.
    const current = this.data.kind
      ? this.data.kinds.find((kind) => kind.key === this.data.kind)
      : undefined;
    if (this.data.kinds.length > 0 || this.data.kind) {
      const kindButton = panel.createEl("button", { cls: "axonite-projects-kind-btn" });
      kindButton.type = "button";
      const label = current?.label || (this.data.kind ? this.data.kind : "Без типа");
      setTooltip(kindButton, `Тип: ${label}`);
      kindButton.setAttribute("aria-label", "Изменить тип стрима");
      const swatch = kindButton.createSpan({ cls: "axonite-projects-kind-swatch" });
      const color = resolveKindColor(current?.color);
      swatch.style.backgroundColor = color;
      swatch.style.borderColor = `color-mix(in srgb, ${color}, black 30%)`;
      const kindChevron = kindButton.createSpan({ cls: "axonite-projects-kind-chevron" });
      setIcon(kindChevron, "chevron-down");
      kindButton.addEventListener("mousedown", (event) => event.preventDefault());
      kindButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.openKindMenu(kindButton);
      });
    }

    const button = panel.createEl("button", { cls: "axonite-projects-status-btn" });
    button.type = "button";
    button.setAttribute("aria-label", "Изменить статус стрима");
    const icon = button.createSpan({ cls: "axonite-projects-status-icon" });
    setIcon(icon, STREAM_STATUS_ICONS[this.data.status]);
    icon.style.color = STREAM_STATUS_COLORS[this.data.status];
    button.createSpan({ text: STREAM_STATUS_LABELS[this.data.status] });
    const chevron = button.createSpan({ cls: "axonite-projects-status-chevron" });
    setIcon(chevron, "chevron-down");

    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openMenu(button);
    });

    // "Add log" button beside the status button: drops a fresh, empty change-log
    // entry and parks the cursor on it — the same inline flow as the "+" button at
    // the `## Логи` heading (see `insertEmptyLogEntryIntoView`).
    const addLog = panel.createEl("button", { cls: "axonite-projects-add-log-btn" });
    addLog.type = "button";
    const addLogIcon = addLog.createSpan({ cls: "axonite-projects-add-log-icon" });
    setIcon(addLogIcon, "plus");
    addLog.createSpan({ text: "Добавить лог" });
    setTooltip(addLog, "Добавить запись в журнал");
    addLog.setAttribute("aria-label", "Добавить запись в журнал");
    // Keep editor focus/selection from shifting on press; act on the click.
    addLog.addEventListener("mousedown", (event) => event.preventDefault());
    addLog.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      insertEmptyLogEntryIntoView(this.view);
    });

    // "Add ToDo" button next to it: drops a fresh, empty task into `## ToDo` and
    // parks the cursor after the checkbox — the same inline flow as the "+" button
    // at the `## ToDo` heading (see `insertEmptyTodoTaskIntoView`).
    const addTodo = panel.createEl("button", { cls: "axonite-projects-add-todo-btn" });
    addTodo.type = "button";
    const addTodoIcon = addTodo.createSpan({ cls: "axonite-projects-add-log-icon" });
    setIcon(addTodoIcon, "plus");
    addTodo.createSpan({ text: "Добавить ToDo" });
    setTooltip(addTodo, "Добавить задачу в ToDo");
    addTodo.setAttribute("aria-label", "Добавить задачу в ToDo");
    addTodo.addEventListener("mousedown", (event) => event.preventDefault());
    addTodo.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      insertEmptyTodoTaskIntoView(this.view);
    });

    // An empty separator stretches to fill the row, pushing the "more" button to
    // the far right of the panel.
    panel.createSpan({ cls: "axonite-projects-panel-spacer" });

    // "More" button, rightmost: a "⋯" that opens a menu of secondary, lower-
    // priority actions (e.g. adding the stream's template sections).
    const more = panel.createEl("button", { cls: "axonite-projects-more-btn" });
    more.type = "button";
    const moreIcon = more.createSpan({ cls: "axonite-projects-more-icon" });
    setIcon(moreIcon, "more-horizontal");
    setTooltip(more, "Дополнительные действия");
    more.setAttribute("aria-label", "Дополнительные действия");
    more.addEventListener("mousedown", (event) => event.preventDefault());
    more.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openMoreMenu(more);
    });
    return panel;
  }

  /**
   * Opens the secondary-actions menu anchored under the "⋯" button. Its first
   * item, "Добавить пункты", opens a submenu of the stream's template sections
   * (see `STREAM_SECTIONS`) that aren't yet present as headings: "Все пункты"
   * adds every missing one, a separator, then one item per individual missing
   * section. When all sections are already present the item stays visible but
   * is disabled and offers no submenu.
   */
  private openMoreMenu(button: HTMLElement): void {
    const menu = new Menu();
    // Force the DOM menu (same reasoning as the status/priority menus) so the
    // submenu renders consistently.
    menu.setUseNativeMenu(false);

    const missing = missingStreamSections(this.view.state.doc.toString());
    menu.addItem((item) => {
      item.setTitle("Добавить пункты").setIcon("list-plus");
      if (missing.length === 0) {
        item.setDisabled(true);
        return;
      }
      // `setSubmenu` is available at runtime (Obsidian ≥ 1.4) but isn't in the
      // public typings yet, so reach for it through a cast. Force the DOM menu
      // here too (same reasoning as the status/priority menus) so the submenu
      // matches the custom status dropdown rather than the native macOS menu.
      const submenu = (item as unknown as { setSubmenu: () => Menu }).setSubmenu();
      submenu.setUseNativeMenu(false);
      submenu.addItem((all) =>
        all
          .setTitle("Все пункты")
          .setIcon("list-checks")
          .onClick(() => {
            // Selecting a submenu item leaves the menu chain open otherwise —
            // close it explicitly before mutating the doc.
            menu.hide();
            this.insertSections(missing);
          }),
      );
      submenu.addSeparator();
      for (const section of missing) {
        submenu.addItem((sub) =>
          sub.setTitle(section).onClick(() => {
            menu.hide();
            this.insertSections([section]);
          }),
        );
      }
    });

    const rect = button.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom });
  }

  /**
   * Inserts the given template sections as bare `## <name>` headings at their
   * canonical positions (no blank lines or body) by replacing the whole doc with
   * the rewritten content — see {@link insertStreamSections} — then parks the
   * cursor at the end of the first inserted heading line for immediate typing.
   */
  private insertSections(sections: readonly StreamSection[]): void {
    const view = this.view;
    const content = insertStreamSections(view.state.doc.toString(), sections);
    if (content === view.state.doc.toString()) return;
    const line = firstStreamSectionLine(content, sections);
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: content },
      selection: line !== -1 ? { anchor: lineEndOffset(content, line) } : undefined,
      scrollIntoView: true,
    });
    view.focus();
  }

  /** Opens the transition dropdown anchored under the button. */
  private openMenu(button: HTMLElement): void {
    const menu = new Menu();
    // Force the DOM menu: the native macOS menu (default there) can't render
    // custom Lucide icons, so item icons would silently not show.
    menu.setUseNativeMenu(false);
    for (const { to, label } of getStreamStatusTransitions(this.data.status)) {
      menu.addItem((item) => {
        item
          .setTitle(label)
          .setIcon(STREAM_STATUS_ICONS[to])
          .onClick(() => this.onSelect(this.data.file, to));
        // Tint the menu item's icon with the target status color. `iconEl` is set
        // by `setIcon` but isn't in the public typings, so reach for it defensively
        // — the icon still renders (just uncolored) if it ever goes away.
        const iconEl = (item as unknown as { iconEl?: HTMLElement }).iconEl;
        if (iconEl) iconEl.style.color = STREAM_STATUS_COLORS[to];
      });
    }
    const rect = button.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom });
  }

  /**
   * Opens the priority dropdown anchored under the button: one item per priority,
   * rendered as a bare colored icon (no label, per design) with the priority name
   * kept as a hover tooltip for discoverability.
   */
  private openPriorityMenu(button: HTMLElement): void {
    const menu = new Menu();
    // Force the DOM menu: the native macOS menu can't render custom Lucide icons,
    // so item icons would silently not show (same as the status menu).
    menu.setUseNativeMenu(false);
    for (const priority of STREAM_PRIORITIES) {
      menu.addItem((item) => {
        item
          .setTitle(STREAM_PRIORITY_LABELS[priority])
          .setIcon(STREAM_PRIORITY_ICONS[priority])
          .onClick(() => this.onSelectPriority(this.data.file, priority));
        // Tint the item's icon with the priority color (see the status menu).
        const iconEl = (item as unknown as { iconEl?: HTMLElement }).iconEl;
        if (iconEl) iconEl.style.color = STREAM_PRIORITY_COLORS[priority];
      });
    }
    const rect = button.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom });
  }

  /**
   * Opens the kind dropdown anchored under the button: one item per project kind —
   * a filled colored square (its palette color) plus the kind's label — then a
   * separator and a "Без типа" item that clears the kind. Selecting an item writes
   * the new `kind` (or removes it) via {@link onSelectKind}.
   */
  private openKindMenu(button: HTMLElement): void {
    const menu = new Menu();
    // Force the DOM menu so the colored square icons render (see the status menu).
    menu.setUseNativeMenu(false);
    for (const kind of this.data.kinds) {
      menu.addItem((item) => {
        item
          .setTitle(kind.label || "Без названия")
          .setIcon("square")
          .onClick(() => this.onSelectKind(this.data.file, kind.key));
        // Fill the square with the kind's color (stroke + fill), turning the
        // outline glyph into a solid swatch. `iconEl` is undocumented — guard it.
        const iconEl = (item as unknown as { iconEl?: HTMLElement }).iconEl;
        if (iconEl) {
          const color = resolveKindColor(kind.color);
          iconEl.style.color = color;
          const svg = iconEl.querySelector("svg");
          if (svg) (svg as SVGElement).style.fill = color;
        }
      });
    }
    if (this.data.kinds.length > 0) menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle("Без типа")
        .setIcon("x")
        .onClick(() => this.onSelectKind(this.data.file, null)),
    );
    const rect = button.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom });
  }
}

/** Character offset of the end of `lineIndex` (0-based) within `text` — before its newline. */
function lineEndOffset(text: string, lineIndex: number): number {
  let start = 0;
  for (let i = 0; i < lineIndex; i++) {
    const nl = text.indexOf("\n", start);
    if (nl === -1) return text.length;
    start = nl + 1;
  }
  const nl = text.indexOf("\n", start);
  return nl === -1 ? text.length : nl;
}
