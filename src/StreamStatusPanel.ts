import { editorInfoField, Menu, setIcon, setTooltip, TFile } from "obsidian";
import { EditorState, RangeSetBuilder, StateField } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { insertEmptyLogEntryIntoView } from "@/LogEntryButton";
import {
  firstStreamSectionLine,
  insertStreamSections,
  missingStreamSections,
  StreamSection,
} from "@/model";
import { ProjectsRepository } from "@/repository";
import {
  DEFAULT_STREAM_PRIORITY,
  getStreamStatusTransitions,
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

/** Character offset where the note body starts — right after the frontmatter block. */
function bodyStartOffset(doc: string): number {
  const frontmatter = /^---\n[\s\S]*?\n---[ \t]*\n?/.exec(doc);
  return frontmatter ? frontmatter[0].length : 0;
}

/**
 * In-note widget for stream notes (Task 6): a panel pinned above the body with a
 * button showing the current status (emoji + Russian label + a chevron). Clicking
 * it opens a dropdown of the allowed transitions from the current status (see
 * `STREAM_STATUS_TRANSITIONS`), each labelled with its action text; selecting one
 * reuses the Task 4 flow — `onSelect` writes the new `status`, and the status
 * watcher reconciles `updated` and appends the change-log entry.
 *
 * Implemented as a CodeMirror `StateField` rather than a `ViewPlugin`: the panel
 * is a *block* decoration (it occupies its own line above the body), and block
 * decorations may only be supplied by a state field, not a view plugin. Like the
 * log-entry button it lives only in the editor (Live Preview + source); the
 * read-only Reading view has no CodeMirror extension. The status is read straight
 * from the editor doc so the button stays in sync the instant the frontmatter
 * changes (the metadata cache lags a tick behind an edit).
 */
export function streamStatusPanelExtension(
  repository: ProjectsRepository,
  onSelect: (file: TFile, to: StreamStatus) => void,
  onSelectPriority: (file: TFile, to: StreamPriority) => void,
  onOpenProject: (path: string) => void,
) {
  const build = (state: EditorState): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    const file = state.field(editorInfoField, false)?.file ?? null;
    if (!file || !repository.isStreamPath(file)) return builder.finish();

    const doc = state.doc.toString();
    const status = readStreamStatusFromDoc(doc);
    if (!status) return builder.finish();
    const priority = readStreamPriorityFromDoc(doc);
    const project = repository.projectNoteForStream(file);

    builder.add(
      bodyStartOffset(doc),
      bodyStartOffset(doc),
      Decoration.widget({
        widget: new StreamStatusPanelWidget(
          file,
          status,
          priority,
          project,
          onSelect,
          onSelectPriority,
          onOpenProject,
        ),
        block: true,
        side: -1,
      }),
    );
    return builder.finish();
  };

  return StateField.define<DecorationSet>({
    create: (state) => build(state),
    update(value, tr) {
      // The panel depends only on the frontmatter, so rebuild on doc changes;
      // otherwise just remap the existing decoration through the edit.
      return tr.docChanged ? build(tr.state) : value.map(tr.changes);
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}

/**
 * The block rendered above a stream note's body: the status button (opens the
 * transition dropdown) plus an "Добавить лог" button beside it that inserts a
 * fresh, empty change-log entry for inline typing.
 */
class StreamStatusPanelWidget extends WidgetType {
  constructor(
    private readonly file: TFile,
    private readonly status: StreamStatus,
    private readonly priority: StreamPriority,
    private readonly project: { path: string; name: string } | null,
    private readonly onSelect: (file: TFile, to: StreamStatus) => void,
    private readonly onSelectPriority: (file: TFile, to: StreamPriority) => void,
    private readonly onOpenProject: (path: string) => void,
  ) {
    super();
  }

  eq(other: StreamStatusPanelWidget): boolean {
    return (
      other.status === this.status &&
      other.priority === this.priority &&
      other.file.path === this.file.path &&
      other.project?.path === this.project?.path &&
      other.project?.name === this.project?.name &&
      other.onSelect === this.onSelect &&
      other.onSelectPriority === this.onSelectPriority &&
      other.onOpenProject === this.onOpenProject
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const panel = document.createElement("div");
    panel.className = "axonite-projects-status-panel";

    // "Back to project" button, leftmost: a back arrow + the project name that
    // opens the parent project note. Omitted when the project can't be resolved.
    if (this.project) {
      const project = this.project;
      const backButton = panel.createEl("button", { cls: "axonite-projects-back-btn" });
      backButton.type = "button";
      const backIcon = backButton.createSpan({ cls: "axonite-projects-back-icon" });
      setIcon(backIcon, "arrow-left");
      backButton.createSpan({ text: project.name });
      setTooltip(backButton, `К проекту: ${project.name}`);
      backButton.setAttribute("aria-label", "Перейти к проекту");
      backButton.addEventListener("mousedown", (event) => event.preventDefault());
      backButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.onOpenProject(project.path);
      });
    }

    // Priority picker, left of the status button: icon-only (current priority's
    // colored icon + a dropdown chevron, no label). Its menu lists every priority
    // as a bare colored icon.
    const priorityButton = panel.createEl("button", { cls: "axonite-projects-priority-btn" });
    priorityButton.type = "button";
    setTooltip(priorityButton, `Приоритет: ${STREAM_PRIORITY_LABELS[this.priority]}`);
    priorityButton.setAttribute("aria-label", "Изменить приоритет стрима");
    const priorityIcon = priorityButton.createSpan({ cls: "axonite-projects-priority-icon" });
    setIcon(priorityIcon, STREAM_PRIORITY_ICONS[this.priority]);
    priorityIcon.style.color = STREAM_PRIORITY_COLORS[this.priority];
    const priorityChevron = priorityButton.createSpan({
      cls: "axonite-projects-priority-chevron",
    });
    setIcon(priorityChevron, "chevron-down");
    priorityButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openPriorityMenu(priorityButton);
    });

    const button = panel.createEl("button", { cls: "axonite-projects-status-btn" });
    button.type = "button";
    button.setAttribute("aria-label", "Изменить статус стрима");
    const icon = button.createSpan({ cls: "axonite-projects-status-icon" });
    setIcon(icon, STREAM_STATUS_ICONS[this.status]);
    icon.style.color = STREAM_STATUS_COLORS[this.status];
    button.createSpan({ text: STREAM_STATUS_LABELS[this.status] });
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
      insertEmptyLogEntryIntoView(view);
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
      this.openMoreMenu(more, view);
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
  private openMoreMenu(button: HTMLElement, view: EditorView): void {
    const menu = new Menu();
    // Force the DOM menu (same reasoning as the status/priority menus) so the
    // submenu renders consistently.
    menu.setUseNativeMenu(false);

    const missing = missingStreamSections(view.state.doc.toString());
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
            this.insertSections(view, missing);
          }),
      );
      submenu.addSeparator();
      for (const section of missing) {
        submenu.addItem((sub) =>
          sub.setTitle(section).onClick(() => {
            menu.hide();
            this.insertSections(view, [section]);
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
  private insertSections(view: EditorView, sections: readonly StreamSection[]): void {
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
    for (const { to, label } of getStreamStatusTransitions(this.status)) {
      menu.addItem((item) => {
        item
          .setTitle(label)
          .setIcon(STREAM_STATUS_ICONS[to])
          .onClick(() => this.onSelect(this.file, to));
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
          .onClick(() => this.onSelectPriority(this.file, priority));
        // Tint the item's icon with the priority color (see the status menu).
        const iconEl = (item as unknown as { iconEl?: HTMLElement }).iconEl;
        if (iconEl) iconEl.style.color = STREAM_PRIORITY_COLORS[priority];
      });
    }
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
