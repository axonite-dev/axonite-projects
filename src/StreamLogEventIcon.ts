import {
  App,
  editorInfoField,
  MarkdownPostProcessor,
  MarkdownPostProcessorContext,
  setIcon,
  setTooltip,
  TFile,
} from "obsidian";
import { RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { projectGanttIcon } from "@/ganttIcon";
import {
  logSectionLineRange,
  MANUAL_LOG_MARKER,
  SCHEDULE_LOG_MARKER,
  TODO_LOG_MARKERS,
} from "@/model";
import { ProjectsRepository } from "@/repository";
import {
  STREAM_STATUS_COLORS,
  STREAM_STATUS_EMOJI,
  STREAM_STATUS_ICONS,
  STREAM_STATUS_LABELS,
  STREAM_STATUSES,
  StreamStatus,
} from "@/settings";

/**
 * What a change-log entry is, recognized by the emoji its text starts with: an
 * event the plugin logged by itself — a ToDo completion/reopen, or a stream
 * status change (the emoji of the target status), a change of the planned dates
 * made on the Gantt page (the calendar) — or an entry the user added by hand
 * through the "+"/«Добавить лог» buttons (the pencil).
 */
export type StreamLogEvent =
  | { kind: "todo"; op: keyof typeof TODO_LOG_MARKERS }
  | { kind: "status"; status: StreamStatus }
  | { kind: "schedule" }
  | { kind: "manual" };

/** Marker class on the prepended icon (also the CSS hook). */
const ICON_CLASS = "axonite-projects-streams-logs-event-icon";

/**
 * Icon, tint and label per ToDo event — the visual half of {@link TODO_LOG_MARKERS}.
 * A filled green checkbox for a completion, an empty muted one for a reopen.
 */
const TODO_EVENT_ICONS: Record<
  keyof typeof TODO_LOG_MARKERS,
  { icon: string; color: string; label: string }
> = {
  completed: {
    icon: "square-check-big",
    color: "var(--color-green)",
    label: "Задача завершена",
  },
  reopened: {
    icon: "square",
    color: "var(--text-muted)",
    label: "Задача снова открыта",
  },
};

/**
 * Icon, tint and label of a hand-added entry — the visual half of
 * `MANUAL_LOG_MARKER`. Tinted the orange-yellow of an ordinary wooden pencil.
 */
const MANUAL_EVENT_ICON = {
  icon: "pencil",
  color: "var(--color-orange)",
  label: "Запись добавлена вручную",
};

/**
 * Icon, tint and label of a planned-dates entry — the visual half of
 * `SCHEDULE_LOG_MARKER`. The Gantt page's own icon (resolved lazily: icon ids are
 * only known once Obsidian is up), in the accent color the page draws its bars in.
 */
function scheduleEventIcon(): { icon: string; color: string; label: string } {
  return {
    icon: projectGanttIcon(),
    color: "var(--interactive-accent)",
    label: "Сроки изменены на Гантте",
  };
}

/** Markers the plugin no longer writes but still recognizes in existing notes. */
const LEGACY_MARKERS: { marker: string; event: StreamLogEvent }[] = [
  // "active" was written as ⏳ before ▶️ became its canonical emoji.
  { marker: "\u23f3", event: { kind: "status", status: "active" } },
];

/**
 * Every recognized event marker, longest first so a marker that is a prefix of
 * another still matches the more specific one. Built from the canonical emoji
 * maps ({@link TODO_LOG_MARKERS}, `STREAM_STATUS_EMOJI`) — the note text and the
 * rendered icon can never drift apart — plus {@link LEGACY_MARKERS}, so entries
 * written with an earlier emoji keep their icon.
 */
const EVENT_MARKERS: { marker: string; event: StreamLogEvent }[] = [
  ...Object.keys(TODO_EVENT_ICONS).map((op) => {
    const todo = op as keyof typeof TODO_LOG_MARKERS;
    return { marker: TODO_LOG_MARKERS[todo], event: { kind: "todo", op: todo } as StreamLogEvent };
  }),
  ...STREAM_STATUSES.map((status) => ({
    marker: STREAM_STATUS_EMOJI[status],
    event: { kind: "status", status } as StreamLogEvent,
  })),
  { marker: SCHEDULE_LOG_MARKER, event: { kind: "schedule" } as StreamLogEvent },
  { marker: MANUAL_LOG_MARKER, event: { kind: "manual" } as StreamLogEvent },
  ...LEGACY_MARKERS,
].sort((a, b) => b.marker.length - a.marker.length);

/** Icon, tint and label for one event kind. */
function resolveEventIcon(event: StreamLogEvent): { icon: string; color: string; label: string } {
  switch (event.kind) {
    case "todo":
      return TODO_EVENT_ICONS[event.op];
    case "manual":
      return MANUAL_EVENT_ICON;
    case "schedule":
      return scheduleEventIcon();
    case "status":
      return {
        icon: STREAM_STATUS_ICONS[event.status],
        color: STREAM_STATUS_COLORS[event.status],
        label: `Статус: ${STREAM_STATUS_LABELS[event.status]}`,
      };
  }
}

/**
 * Recognizes the leading event emoji of a change-log entry's text, returning the
 * event together with the text stripped of that marker. `null` for an entry with
 * no marker (typed straight into the note), or one opening with an emoji the
 * plugin does not emit. The marker must be followed by whitespace or end the
 * text, so a line merely *starting* with the same emoji as part of a word is
 * left alone.
 */
export function parseStreamLogEvent(
  text: string,
): { event: StreamLogEvent; marker: string; text: string } | null {
  for (const { marker, event } of EVENT_MARKERS) {
    if (!text.startsWith(marker)) continue;
    const rest = text.slice(marker.length);
    if (rest.length > 0 && !/^\s/.test(rest)) continue;
    return { event, marker, text: rest.trimStart() };
  }
  return null;
}

/**
 * An entry's text opening with the manual entry's marker, so it gets an icon like one
 * added by the button (an agent's, through the MCP server). A text that already opens
 * with an event marker stays as it is; one opening with a Markdown block (a list, a
 * quote, a table, a code fence) gets the marker on a line of its own, to stay a block.
 */
export function withLogMarker(text: string): string {
  const body = text.trim();
  if (body.length === 0 || parseStreamLogEvent(body)) return body;
  const isBlock = /^([-*+]\s|\d+[.)]\s|>|\||```|~~~)/.test(body);
  return `${MANUAL_LOG_MARKER}${isBlock ? "\n" : " "}${body}`;
}

/**
 * Builds the icon shown in place of an entry's event emoji: the canonical status
 * icon in its status color (the same `STREAM_STATUS_ICONS` / `STREAM_STATUS_COLORS`
 * pair the streams table, the status panel and stream links use), the ToDo
 * checkbox from {@link TODO_EVENT_ICONS}, the Gantt icon of a planned-dates change,
 * or the pencil of a hand-added entry.
 */
export function createStreamLogEventIcon(event: StreamLogEvent): HTMLSpanElement {
  const { icon, color, label } = resolveEventIcon(event);

  const el = document.createElement("span");
  el.className = ICON_CLASS;
  setIcon(el, icon);
  el.style.color = color;
  setTooltip(el, label);
  el.setAttribute("aria-label", label);
  return el;
}

/**
 * Reading-view decoration: inside the `## Логи` section of a stream note, swaps
 * the leading event emoji of an entry for the matching icon. The Live Preview
 * counterpart is {@link streamLogEventIconExtension} — post-processors do not
 * reach CodeMirror-rendered text, exactly as with stream-link icons.
 */
export function streamLogEventIconProcessor(
  app: App,
  repository: ProjectsRepository,
): MarkdownPostProcessor {
  return (el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
    // `isStreamPath`, not `isStreamNote`: the latter reads the metadata cache,
    // which is empty for a beat right after the plugin writes to the note — the
    // icons would then vanish exactly when an event is logged.
    const file = app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!(file instanceof TFile) || !repository.isStreamPath(file)) return;

    // Skip only when the block is *known* to sit outside the change log: right
    // after the plugin appends an entry, Obsidian re-renders that block alone and
    // `getSectionInfo` can come back empty — dropping the icon then would leave a
    // freshly logged event rendered raw until the note is reopened.
    const section = ctx.getSectionInfo(el);
    if (section) {
      const logLines = logSectionLineRange(section.text);
      if (!logLines || section.lineStart < logLines.start || section.lineStart >= logLines.end) {
        return;
      }
    }

    // The processor is handed either the block's container or the paragraph itself.
    const paragraphs: HTMLElement[] =
      el.tagName === "P" ? [el] : Array.from(el.querySelectorAll<HTMLElement>("p"));
    paragraphs.forEach(decorateLogParagraph);
  };
}

/**
 * Swaps the leading event emoji for its icon on every line of one rendered log
 * paragraph. An entry's timestamp and text are soft-wrapped into a *single*
 * paragraph (`<br>`-separated), so the marker is looked for at the start of each
 * line — a text node that is either the paragraph's first child or follows a
 * `<br>` — not just at the start of the paragraph.
 */
function decorateLogParagraph(paragraph: HTMLElement): void {
  for (const node of Array.from(paragraph.childNodes)) {
    const previous = node.previousSibling;
    const startsLine =
      previous === null || (previous instanceof HTMLElement && previous.tagName === "BR");
    if (!startsLine || node.nodeType !== Node.TEXT_NODE) continue;

    const text = node.textContent ?? "";
    const parsed = parseStreamLogEvent(text);
    if (!parsed) continue;

    // Slice off the marker only — the space after it keeps the icon and the text
    // apart, exactly as the replaced-range widget does in Live Preview.
    node.textContent = text.slice(parsed.marker.length);
    paragraph.insertBefore(createStreamLogEventIcon(parsed.event), node);
  }
}

/** The icon shown in place of an entry's event emoji in Live Preview. */
class StreamLogEventIconWidget extends WidgetType {
  constructor(private readonly event: StreamLogEvent) {
    super();
  }

  eq(other: StreamLogEventIconWidget): boolean {
    return JSON.stringify(other.event) === JSON.stringify(this.event);
  }

  toDOM(): HTMLElement {
    return createStreamLogEventIcon(this.event);
  }
}

/**
 * Live Preview decoration: the CodeMirror counterpart to
 * {@link streamLogEventIconProcessor}. Replaces the leading event emoji of every
 * visible `## Логи` line with its icon, and steps aside (leaving the raw emoji)
 * while the cursor or selection touches that line, so the text stays editable.
 */
export function streamLogEventIconExtension(repository: ProjectsRepository) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }

      update(update: ViewUpdate): void {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          update.focusChanged
        ) {
          this.decorations = this.build(update.view);
        }
      }

      /**
       * Decorates every `## Логи` line of the whole document (notes are small, so
       * the visible-range bookkeeping buys nothing but edge cases). Never throws:
       * an exception here would make CodeMirror drop the plugin, taking *all* the
       * icons with it until the note is reopened.
       */
      private build(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        try {
          // Layout-only check: `isStreamNote` would consult the metadata cache,
          // which goes empty for a beat right after the plugin appends an entry —
          // every icon in the note would drop out just as an event is logged.
          const file = view.state.field(editorInfoField, false)?.file;
          if (!file || !repository.isStreamPath(file)) return builder.finish();

          const doc = view.state.doc;
          const logLines = logSectionLineRange(doc.toString());
          if (!logLines) return builder.finish();

          // The cursor only unfolds the emoji while the editor is actually focused:
          // an entry the plugin appends on its own (a status change, a ToDo event)
          // must not stay raw just because the cursor happens to rest on its line.
          const focused = view.hasFocus;

          // `logSectionLineRange` counts lines from 0, CodeMirror from 1.
          const first = logLines.start + 1;
          const last = Math.min(logLines.end, doc.lines);
          for (let number = first; number <= last; number++) {
            const line = doc.line(number);
            const parsed = parseStreamLogEvent(line.text);
            if (!parsed) continue;
            // Editing this line: leave the raw emoji alone.
            if (focused && this.selectionTouches(view, line.from, line.to)) continue;
            builder.add(
              line.from,
              line.from + parsed.marker.length,
              Decoration.replace({ widget: new StreamLogEventIconWidget(parsed.event) }),
            );
          }
        } catch (error) {
          console.error("Axonite Projects: не удалось отрисовать иконки событий лога", error);
          return Decoration.none;
        }
        return builder.finish();
      }

      private selectionTouches(view: EditorView, from: number, to: number): boolean {
        return view.state.selection.ranges.some((r) => r.from <= to && r.to >= from);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}
