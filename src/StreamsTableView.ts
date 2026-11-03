import { setIcon } from "obsidian";
import {
  STREAM_PRIORITY_COLORS,
  STREAM_PRIORITY_ICONS,
  STREAM_PRIORITY_LABELS,
  STREAM_STATUS_COLORS,
  STREAM_STATUS_ICONS,
  STREAM_STATUS_LABELS,
} from "@/settings";
import { sortStreamRows, StreamRow, streamStaleness } from "@/streamsView";

/** Interactions the table delegates back to its host (the streams widget). */
export interface StreamsTableHandlers {
  /** A row was activated — open the stream note at `path`. */
  onOpenStream: (path: string) => void;
}

/** Marks the row whose stream note is the active file; `null` clears the highlight. */
export function highlightActiveStreamRow(container: HTMLElement, activePath: string | null): void {
  for (const tr of Array.from(
    container.querySelectorAll<HTMLElement>("tr.axonite-projects-streams-row"),
  )) {
    tr.toggleClass("is-active", tr.dataset.path !== undefined && tr.dataset.path === activePath);
  }
}

/**
 * Renders the **table** representation of the streams into `container` (which the
 * caller has emptied). One column — the stream name, led by its priority and status
 * icons — so there is no header row to click: the order is fixed
 * ({@link sortStreamRows}, priority tier first) and the project filter is applied
 * by the host before the rows reach this function. A stream idle for longer than
 * its priority allows ({@link streamStaleness}) gets an `is-stale` row class,
 * which CSS renders as an accent-colored dot at the row's right edge. Row activation is delegated through
 * `handlers` — this layer holds no state of its own, so the host can re-render it
 * on every change.
 */
export function renderStreamsTable(
  container: HTMLElement,
  rows: StreamRow[],
  handlers: StreamsTableHandlers,
): void {
  const sorted = sortStreamRows(rows);
  const now = new Date();

  const table = container.createEl("table", { cls: "axonite-projects-streams-table" });

  const tbody = table.createEl("tbody");
  for (const row of sorted) {
    const tr = tbody.createEl("tr", { cls: "axonite-projects-streams-row" });
    // The path also identifies the row for the active-stream highlight, which the
    // host re-applies on every `file-open` without redrawing the table.
    tr.dataset.path = row.path;
    tr.addEventListener("click", () => handlers.onOpenStream(row.path));

    // Title cell leads with the colored priority and status icons inline before the
    // name; their Russian labels are kept as aria-labels only — the rows carry no
    // hover tooltips, which turned the list into a cloud of popups while scanning it.
    // A colored left stripe (the kind axis) is drawn as an inset
    // box-shadow on this cell — grey when the stream has no/unknown kind.
    const titleTd = tr.createEl("td", { cls: "axonite-projects-streams-title" });
    titleTd.style.boxShadow = `inset 5px 0 0 0 ${row.kindColor}`;
    const priorityIcon = titleTd.createSpan({ cls: "axonite-projects-streams-priority-icon" });
    setIcon(priorityIcon, STREAM_PRIORITY_ICONS[row.priority]);
    priorityIcon.style.color = STREAM_PRIORITY_COLORS[row.priority];
    priorityIcon.setAttribute("aria-label", `Приоритет: ${STREAM_PRIORITY_LABELS[row.priority]}`);
    const icon = titleTd.createSpan({ cls: "axonite-projects-streams-status-icon" });
    setIcon(icon, STREAM_STATUS_ICONS[row.status]);
    icon.style.color = STREAM_STATUS_COLORS[row.status];
    icon.setAttribute("aria-label", STREAM_STATUS_LABELS[row.status]);
    // The owner, when there is one, goes under the title in small grey type.
    const name = titleTd.createDiv({ cls: "axonite-projects-streams-name" });
    name.createSpan({ cls: "axonite-projects-streams-title-text", text: row.title });
    if (row.owner) name.createSpan({ cls: "axonite-projects-streams-owner", text: row.owner });

    // Stale marker: the stream has not changed for longer than its priority
    // allows. Drawn in CSS as a Mail-style dot at the row's right edge (the row
    // class is the whole hook), so the leading icon pair stays aligned across rows.
    if (streamStaleness(row, now)) tr.addClass("is-stale");
  }
}
