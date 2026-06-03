import { setIcon, setTooltip } from "obsidian";
import { displayDateTime } from "@/datetime";
import {
  STREAM_PRIORITY_COLORS,
  STREAM_PRIORITY_ICONS,
  STREAM_PRIORITY_LABELS,
  STREAM_STATUS_COLORS,
  STREAM_STATUS_ICONS,
  STREAM_STATUS_LABELS,
} from "@/settings";
import { sortStreamRows, StreamRow, StreamSortField, StreamsViewState } from "@/streamsView";

/** Interactions the table delegates back to its host (the streams block). */
export interface StreamsTableHandlers {
  /** A column header was clicked — toggle/flip the sort on that field. */
  onSortToggle: (field: StreamSortField) => void;
  /** A row was activated — open the stream note at `path`. */
  onOpenStream: (path: string) => void;
}

/**
 * Columns left to right with their Russian header labels. `sort` names the field
 * a column sorts by; columns without it (the status column) are not sortable.
 */
const COLUMNS: { label: string; sort?: StreamSortField; cls?: string }[] = [
  { label: "Название", sort: "title" },
  { label: "Создан", sort: "created" },
];

/**
 * Renders the **table** representation of the streams into `container` (which the
 * caller has emptied). Rows are sorted here per `state`; the project filter is
 * applied by the host before the rows reach this function. Header clicks and row
 * activation are delegated through `handlers` — this layer holds no state of its
 * own, so the host can re-render it on every change.
 */
export function renderStreamsTable(
  container: HTMLElement,
  rows: StreamRow[],
  state: StreamsViewState,
  handlers: StreamsTableHandlers,
): void {
  const sorted = sortStreamRows(rows, state.sortBy, state.sortDir, state.groupByPriority);

  const table = container.createEl("table", { cls: "axonite-projects-streams-table" });

  const headRow = table.createEl("thead").createEl("tr");
  for (const column of COLUMNS) {
    const th = headRow.createEl("th", { cls: "axonite-projects-streams-th" });
    th.setAttribute("scope", "col");
    if (column.cls) th.addClass(column.cls);

    const field = column.sort;
    if (!field) {
      // Non-sortable column (status): a bare header cell, no click/indicator.
      if (column.label) th.setText(column.label);
      continue;
    }

    const active = state.sortBy === field;
    th.addClass("axonite-projects-streams-th-sortable");
    th.setAttribute(
      "aria-sort",
      active ? (state.sortDir === "asc" ? "ascending" : "descending") : "none",
    );
    if (active) th.addClass("is-sorted");

    th.createSpan({ text: column.label });
    const indicator = th.createSpan({ cls: "axonite-projects-streams-sort" });
    if (active) setIcon(indicator, state.sortDir === "asc" ? "chevron-up" : "chevron-down");

    th.addEventListener("click", () => handlers.onSortToggle(field));
  }

  const tbody = table.createEl("tbody");
  for (const row of sorted) {
    const tr = tbody.createEl("tr", { cls: "axonite-projects-streams-row" });
    tr.addEventListener("click", () => handlers.onOpenStream(row.path));

    // Title cell leads with the colored priority and status icons inline before the
    // name; their Russian labels are kept as tooltips / aria-labels so the meaning
    // stays accessible. A colored left stripe (the kind axis) is drawn as an inset
    // box-shadow on this first cell — grey when the stream has no/unknown kind.
    const titleTd = tr.createEl("td", { cls: "axonite-projects-streams-title" });
    titleTd.style.boxShadow = `inset 5px 0 0 0 ${row.kindColor}`;
    if (row.kindLabel) setTooltip(titleTd, `Тип: ${row.kindLabel}`);
    const priorityIcon = titleTd.createSpan({ cls: "axonite-projects-streams-priority-icon" });
    setIcon(priorityIcon, STREAM_PRIORITY_ICONS[row.priority]);
    priorityIcon.style.color = STREAM_PRIORITY_COLORS[row.priority];
    setTooltip(priorityIcon, `Приоритет: ${STREAM_PRIORITY_LABELS[row.priority]}`);
    priorityIcon.setAttribute("aria-label", `Приоритет: ${STREAM_PRIORITY_LABELS[row.priority]}`);
    const icon = titleTd.createSpan({ cls: "axonite-projects-streams-status-icon" });
    setIcon(icon, STREAM_STATUS_ICONS[row.status]);
    icon.style.color = STREAM_STATUS_COLORS[row.status];
    setTooltip(icon, STREAM_STATUS_LABELS[row.status]);
    icon.setAttribute("aria-label", STREAM_STATUS_LABELS[row.status]);
    titleTd.createSpan({ text: row.title });
    tr.createEl("td", { text: displayDateTime(row.created), cls: "axonite-projects-streams-date" });
  }
}
