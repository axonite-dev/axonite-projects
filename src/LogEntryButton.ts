import { Editor, editorInfoField, setIcon, setTooltip } from "obsidian";
import { RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { formatDateTime, formatLogTimestamp } from "@/datetime";
import { insertEmptyLogEntry, insertEmptyTodoTask } from "@/model";
import { ProjectsRepository } from "@/repository";

/** The `## Логи` change-log heading (the only allowed spelling). */
const LOG_HEADING = /^##\s+Логи\s*$/;

/** The `## ToDo` task-list heading (the only allowed spelling). */
const TODO_HEADING = /^##\s+ToDo\s*$/;

/**
 * Drops a fresh change-log entry (today's timestamp with a body line holding the
 * manual-entry pencil) into `view`'s `## Логи` section and parks the cursor
 * right after that emoji, scrolled into view, so the entry is typed inline.
 * Shared by the "+" button and the "Добавить запись" command so both behave
 * identically.
 */
export function insertEmptyLogEntryIntoView(view: EditorView): void {
  const now = new Date();
  const { content, cursorLine, cursorCh } = insertEmptyLogEntry(
    view.state.doc.toString(),
    formatLogTimestamp(now),
    formatDateTime(now),
  );
  replaceDocAndPlaceCursor(view, content, cursorLine, cursorCh);
}

/**
 * Drops a fresh, empty ToDo task (`- [ ] `) into `view`'s `## ToDo` section and
 * parks the cursor right after the checkbox, scrolled into view, so the task name
 * is typed inline — the ToDo twin of {@link insertEmptyLogEntryIntoView}. Shared
 * by the "+" button at the heading, the «Добавить ToDo» button of the status
 * panel and the "Добавить задачу" command so all three behave identically.
 */
export function insertEmptyTodoTaskIntoView(view: EditorView): void {
  const { content, cursorLine, cursorCh } = insertEmptyTodoTask(view.state.doc.toString());
  replaceDocAndPlaceCursor(view, content, cursorLine, cursorCh);
}

/** Replaces the whole doc with `content`, puts the cursor at `line:ch`, scrolls to it and focuses. */
function replaceDocAndPlaceCursor(
  view: EditorView,
  content: string,
  cursorLine: number,
  cursorCh: number,
): void {
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: content },
    selection: { anchor: lineStartOffset(content, cursorLine) + cursorCh },
    scrollIntoView: true,
  });
  view.focus();
}

/**
 * Command entry point mirroring the "+" button: inserts an empty log entry into
 * the markdown `editor`'s underlying CodeMirror view. Returns `false` when the
 * editor exposes no CodeMirror view (e.g. it is not a live markdown editor).
 */
export function insertEmptyLogEntryViaCommand(editor: Editor): boolean {
  const view = editorView(editor);
  if (!view) return false;
  insertEmptyLogEntryIntoView(view);
  return true;
}

/**
 * Command entry point mirroring the "+" button at `## ToDo`: inserts an empty task
 * into the markdown `editor`'s underlying CodeMirror view. Returns `false` when the
 * editor exposes no CodeMirror view (e.g. it is not a live markdown editor).
 */
export function insertEmptyTodoTaskViaCommand(editor: Editor): boolean {
  const view = editorView(editor);
  if (!view) return false;
  insertEmptyTodoTaskIntoView(view);
  return true;
}

/** The CodeMirror view behind an Obsidian `Editor`, or `null` when it has none. */
function editorView(editor: Editor): EditorView | null {
  return (editor as unknown as { cm?: EditorView }).cm ?? null;
}

/**
 * What the "+" button at a section heading does and how it is described — one
 * per heading it decorates (`## Логи`, `## ToDo`).
 */
interface SectionAddButton {
  /** Extra CSS class naming the section (styling hooks; both share the base look). */
  readonly cls: string;
  /** Tooltip and accessible label of the button. */
  readonly label: string;
  /** Action performed on click. */
  readonly onClick: (view: EditorView) => void;
}

const LOG_ADD_BUTTON: SectionAddButton = {
  cls: "axonite-projects-log-add-btn",
  label: "Добавить запись в журнал",
  onClick: insertEmptyLogEntryIntoView,
};

const TODO_ADD_BUTTON: SectionAddButton = {
  cls: "axonite-projects-todo-add-btn",
  label: "Добавить задачу",
  onClick: insertEmptyTodoTaskIntoView,
};

/**
 * In-note widget for the `## Логи` and `## ToDo` headings of stream notes (Task 5):
 * a small round "+" button rendered at the end of the heading line. Instead of
 * opening a modal, a click drops a fresh, empty change-log entry / ToDo task into
 * the section and parks the cursor on it for inline typing (see
 * {@link insertEmptyLogEntryIntoView} and {@link insertEmptyTodoTaskIntoView}).
 *
 * Implemented as a CodeMirror editor extension (decoration) rather than a Markdown
 * post-processor: post-processors don't run for headings in Live Preview, which
 * is exactly the editing mode this inline-typing flow targets. The extension thus
 * covers Live Preview and source mode; the read-only Reading view has no cursor
 * to move, so the button is intentionally editor-only.
 */
export function logEntryButtonExtension(repository: ProjectsRepository) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }

      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged) {
          this.decorations = this.build(update.view);
        }
      }

      private build(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        const file = view.state.field(editorInfoField, false)?.file ?? null;
        // Gate on the path (layout) rather than `isStreamNote`: the latter reads the
        // metadata cache, which briefly lags behind a status change and would make
        // the button vanish mid-edit without coming back (no cache event rebuilds CM).
        if (!file || !repository.isStreamPath(file)) return builder.finish();

        for (const { from, to } of view.visibleRanges) {
          let pos = from;
          while (pos <= to) {
            const line = view.state.doc.lineAt(pos);
            const button = LOG_HEADING.test(line.text)
              ? LOG_ADD_BUTTON
              : TODO_HEADING.test(line.text)
                ? TODO_ADD_BUTTON
                : null;
            if (button) {
              builder.add(
                line.to,
                line.to,
                Decoration.widget({ widget: new SectionAddButtonWidget(button), side: 1 }),
              );
            }
            pos = line.to + 1;
          }
        }
        return builder.finish();
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

/** The "+" button decoration appended to a `## Логи` / `## ToDo` heading line. */
class SectionAddButtonWidget extends WidgetType {
  constructor(private readonly config: SectionAddButton) {
    super();
  }

  eq(other: SectionAddButtonWidget): boolean {
    return other.config === this.config;
  }

  toDOM(view: EditorView): HTMLElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `axonite-projects-section-add-btn ${this.config.cls}`;
    setIcon(button, "plus");
    setTooltip(button, this.config.label);
    button.setAttribute("aria-label", this.config.label);
    // Keep editor focus/selection from shifting on press; act on the click.
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.config.onClick(view);
    });
    return button;
  }
}

/** Character offset of the start of `lineIndex` (0-based) within `text`. */
function lineStartOffset(text: string, lineIndex: number): number {
  let offset = 0;
  for (let i = 0; i < lineIndex; i++) {
    const nl = text.indexOf("\n", offset);
    if (nl === -1) return text.length;
    offset = nl + 1;
  }
  return offset;
}
