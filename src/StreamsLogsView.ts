import { setIcon, setTooltip } from "obsidian";
import { formatLogTimestampLine, LogEntry } from "@/model";
import { createStreamLogEventIcon, parseStreamLogEvent } from "@/StreamLogEventIcon";
import {
  STREAM_PRIORITY_COLORS,
  STREAM_PRIORITY_ICONS,
  STREAM_PRIORITY_LABELS,
  STREAM_STATUS_COLORS,
  STREAM_STATUS_ICONS,
  STREAM_STATUS_LABELS,
} from "@/settings";
import { sortStreamRows, StreamRow } from "@/streamsView";

/** A stream paired with its change-log entries, in file (chronological) order. */
export interface StreamLogGroup {
  row: StreamRow;
  entries: LogEntry[];
}

/** Interactions the logs view delegates back to its host (the project report page). */
export interface StreamsLogsHandlers {
  /** A stream heading was activated — open the stream note at `path`. */
  onOpenStream: (path: string) => void;
  /**
   * Renders `markdown` (an entry's body) into `el` — the host wires this to
   * Obsidian's `MarkdownRenderer` so links, lists, and formatting display the
   * same as in the note. Keeps this view free of an `App`/`Component` dependency
   * (the disk reads it needs live in `streamLogs.ts` for the same reason).
   */
  renderMarkdown: (el: HTMLElement, markdown: string) => void;
}

/**
 * Orders `groups` to match the table: the rows are put through
 * {@link sortStreamRows}, then the groups are reordered to that ranking.
 * {@link sortStreamRows} preserves row references, so keying the rank map by
 * reference is safe.
 */
function sortLogGroups(groups: StreamLogGroup[]): StreamLogGroup[] {
  const ranked = sortStreamRows(groups.map((group) => group.row));
  const rank = new Map(ranked.map((row, index) => [row, index]));
  return [...groups].sort((a, b) => (rank.get(a.row) ?? 0) - (rank.get(b.row) ?? 0));
}

/**
 * Renders the **logs** representation of the streams into `container` (which the
 * caller has emptied): each stream is an `h2` heading (the `##` of the
 * Markdown form) followed by its change-log entries. Streams with no log entries
 * are omitted entirely — only streams that actually have logs appear. Ordering
 * mirrors the table via {@link sortLogGroups}; heading
 * clicks open the stream through `handlers`.
 */
export function renderStreamsLogs(
  container: HTMLElement,
  groups: StreamLogGroup[],
  handlers: StreamsLogsHandlers,
): void {
  const withLogs = sortLogGroups(groups).filter((group) => group.entries.length > 0);
  if (withLogs.length === 0) {
    container.createDiv({
      cls: "axonite-projects-streams-hint",
      text: "Ни у одного стрима в выборке нет логов.",
    });
    return;
  }

  const list = container.createDiv({ cls: "axonite-projects-streams-logs" });

  for (const group of withLogs) {
    const { row } = group;
    const heading = list.createEl("h2", { cls: "axonite-projects-streams-logs-heading" });
    heading.addEventListener("click", () => handlers.onOpenStream(row.path));

    const priorityIcon = heading.createSpan({ cls: "axonite-projects-streams-priority-icon" });
    setIcon(priorityIcon, STREAM_PRIORITY_ICONS[row.priority]);
    priorityIcon.style.color = STREAM_PRIORITY_COLORS[row.priority];
    setTooltip(priorityIcon, `Приоритет: ${STREAM_PRIORITY_LABELS[row.priority]}`);
    priorityIcon.setAttribute("aria-label", `Приоритет: ${STREAM_PRIORITY_LABELS[row.priority]}`);
    const statusIcon = heading.createSpan({ cls: "axonite-projects-streams-status-icon" });
    setIcon(statusIcon, STREAM_STATUS_ICONS[row.status]);
    statusIcon.style.color = STREAM_STATUS_COLORS[row.status];
    setTooltip(statusIcon, STREAM_STATUS_LABELS[row.status]);
    statusIcon.setAttribute("aria-label", STREAM_STATUS_LABELS[row.status]);
    heading.createSpan({ text: row.title });

    const entries = list.createDiv({ cls: "axonite-projects-streams-logs-entries" });
    for (const entry of group.entries) {
      const item = entries.createDiv({ cls: "axonite-projects-streams-logs-entry" });
      const timestamp = item.createDiv({ cls: "axonite-projects-streams-logs-timestamp" });
      setIcon(
        timestamp.createSpan({ cls: "axonite-projects-streams-logs-timestamp-icon" }),
        "calendar-clock",
      );
      timestamp.createSpan({ text: formatLogTimestampLine(entry) });
      if (entry.text.length > 0) {
        // A plugin-written entry starts with its event emoji; swap that marker for
        // the matching icon (status icon / checkbox) and render the rest as usual.
        const event = parseStreamLogEvent(entry.text);
        const body = item.createDiv({ cls: "axonite-projects-streams-logs-body" });
        if (event) body.appendChild(createStreamLogEventIcon(event.event));
        const text = body.createDiv({ cls: "axonite-projects-streams-logs-text" });
        handlers.renderMarkdown(text, event ? event.text : entry.text);
      }
    }
  }
}

/** Tweaks to the clipboard serialization (see {@link streamLogsToMarkdown}). */
export interface StreamLogsMarkdownOptions {
  /**
   * Text of a group's heading line, `row.title` by default. The report page passes
   * a linker here so a copied report carries links to the stream notes instead of
   * bare titles; the heading level (`##`) stays either way.
   */
  heading?: (row: StreamRow) => string;
}

/**
 * Renders `groups` as Markdown for the clipboard: each stream as a `## <title>`
 * heading followed by its entries (a timestamp line and its text, blank line
 * between entries), groups separated by a blank line. Mirrors what the logs view
 * shows, including the priority grouping/sort order and the omission of streams
 * with no log entries, so a copy matches the on-screen list.
 */
export function streamLogsToMarkdown(
  groups: StreamLogGroup[],
  options: StreamLogsMarkdownOptions = {},
): string {
  const heading = options.heading ?? ((row: StreamRow) => row.title);
  return sortLogGroups(groups)
    .filter((group) => group.entries.length > 0)
    .map((group) => {
      const body = group.entries
        .map((entry) =>
          entry.text.length > 0
            ? `${formatLogTimestampLine(entry)}\n${entry.text}`
            : formatLogTimestampLine(entry),
        )
        .join("\n\n");
      return `## ${heading(group.row)}\n\n${body}`;
    })
    .join("\n\n");
}
