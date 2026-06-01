import { setIcon } from "obsidian";
import {
  STREAM_PRIORITIES,
  STREAM_PRIORITY_COLORS,
  STREAM_PRIORITY_ICONS,
  STREAM_PRIORITY_LABELS,
  STREAM_STATUS_COLORS,
  STREAM_STATUS_ICONS,
  STREAM_STATUS_LABELS,
  STREAM_STATUSES,
} from "@/settings";
import { cloneStreamsFilter, EMPTY_STREAMS_FILTER, StreamsFilter } from "@/streamsView";

/** Callbacks the popup reports back to its host (the streams block). */
export interface StreamsFilterPopupHandlers {
  /** "Применить" was pressed — commit `filter` and redraw the table. */
  onApply: (filter: StreamsFilter) => void;
  /** The popup closed (applied, dismissed, or Escape) — clear the host's handle. */
  onClose: () => void;
}

/**
 * Opens the filter popup (Task 10) anchored to `anchor` (the toolbar's filter
 * button), pre-filled from `current`. Edits accumulate in a private draft;
 * "Применить" commits the draft via `handlers.onApply` and "Сбросить" commits an
 * empty filter — both close the popup (the host re-renders on apply, dismissing it).
 *
 * Returns a `close()` function the host can call to dismiss the popup; the popup
 * also self-closes on an outside click or Escape. Either way `handlers.onClose`
 * fires exactly once so the host can drop its reference.
 */
export function openStreamsFilterPopup(
  anchor: HTMLElement,
  current: StreamsFilter,
  handlers: StreamsFilterPopupHandlers,
): () => void {
  const draft = cloneStreamsFilter(current);

  const popup = document.body.createDiv({ cls: "axonite-projects-streams-filter-popup" });

  // — Status: a checkbox per status, with its colored icon and Russian label.
  const statusSection = popup.createDiv({ cls: "axonite-projects-streams-filter-section" });
  statusSection.createDiv({ cls: "axonite-projects-streams-filter-label", text: "Статус" });
  const statusList = statusSection.createDiv({ cls: "axonite-projects-streams-filter-statuses" });
  for (const status of STREAM_STATUSES) {
    const item = statusList.createEl("label", { cls: "axonite-projects-streams-filter-status" });
    const box = item.createEl("input");
    box.type = "checkbox";
    box.checked = draft.statuses.includes(status);
    const icon = item.createSpan({ cls: "axonite-projects-streams-filter-status-icon" });
    setIcon(icon, STREAM_STATUS_ICONS[status]);
    icon.style.color = STREAM_STATUS_COLORS[status];
    item.createSpan({ text: STREAM_STATUS_LABELS[status] });
    box.addEventListener("change", () => {
      draft.statuses = box.checked
        ? [...draft.statuses, status]
        : draft.statuses.filter((s) => s !== status);
    });
  }

  // — Priority: a checkbox per priority, with its colored icon and Russian label.
  const prioritySection = popup.createDiv({ cls: "axonite-projects-streams-filter-section" });
  prioritySection.createDiv({ cls: "axonite-projects-streams-filter-label", text: "Приоритет" });
  const priorityList = prioritySection.createDiv({
    cls: "axonite-projects-streams-filter-statuses",
  });
  for (const priority of STREAM_PRIORITIES) {
    const item = priorityList.createEl("label", { cls: "axonite-projects-streams-filter-status" });
    const box = item.createEl("input");
    box.type = "checkbox";
    box.checked = draft.priorities.includes(priority);
    const icon = item.createSpan({ cls: "axonite-projects-streams-filter-status-icon" });
    setIcon(icon, STREAM_PRIORITY_ICONS[priority]);
    icon.style.color = STREAM_PRIORITY_COLORS[priority];
    item.createSpan({ text: STREAM_PRIORITY_LABELS[priority] });
    box.addEventListener("change", () => {
      draft.priorities = box.checked
        ? [...draft.priorities, priority]
        : draft.priorities.filter((p) => p !== priority);
    });
  }

  /** Builds a "от … до" pair of date inputs writing into `draft` via the setters. */
  function dateRange(
    label: string,
    from: { value: string; set: (v: string) => void },
    to: { value: string; set: (v: string) => void },
  ): void {
    const section = popup.createDiv({ cls: "axonite-projects-streams-filter-section" });
    section.createDiv({ cls: "axonite-projects-streams-filter-label", text: label });
    const range = section.createDiv({ cls: "axonite-projects-streams-filter-range" });

    const fromInput = range.createEl("input", { cls: "axonite-projects-streams-filter-date" });
    fromInput.type = "date";
    fromInput.value = from.value;
    fromInput.setAttribute("aria-label", `${label}: от`);
    fromInput.addEventListener("change", () => from.set(fromInput.value));

    range.createSpan({ cls: "axonite-projects-streams-filter-range-sep", text: "—" });

    const toInput = range.createEl("input", { cls: "axonite-projects-streams-filter-date" });
    toInput.type = "date";
    toInput.value = to.value;
    toInput.setAttribute("aria-label", `${label}: до`);
    toInput.addEventListener("change", () => to.set(toInput.value));
  }

  dateRange(
    "Дата создания",
    { value: draft.createdFrom, set: (v) => (draft.createdFrom = v) },
    { value: draft.createdTo, set: (v) => (draft.createdTo = v) },
  );
  dateRange(
    "Дата редактирования",
    { value: draft.updatedFrom, set: (v) => (draft.updatedFrom = v) },
    { value: draft.updatedTo, set: (v) => (draft.updatedTo = v) },
  );

  // — Footer: Применить commits the draft; Сбросить commits an empty filter.
  // Both close the popup (the host's onApply re-renders, which dismisses us).
  const footer = popup.createDiv({ cls: "axonite-projects-streams-filter-footer" });
  const reset = footer.createEl("button", {
    cls: "axonite-projects-streams-filter-reset",
    text: "Сбросить",
  });
  reset.type = "button";
  reset.addEventListener("click", () => handlers.onApply(cloneStreamsFilter(EMPTY_STREAMS_FILTER)));

  const apply = footer.createEl("button", {
    cls: "mod-cta axonite-projects-streams-filter-apply",
    text: "Применить",
  });
  apply.type = "button";
  apply.addEventListener("click", () => handlers.onApply(cloneStreamsFilter(draft)));

  // Position under the button, flipping/clamping to stay on screen.
  const rect = anchor.getBoundingClientRect();
  popup.style.top = `${rect.bottom + 4}px`;
  popup.style.left = `${rect.left}px`;
  const box = popup.getBoundingClientRect();
  if (box.right > window.innerWidth - 8) {
    popup.style.left = `${Math.max(8, window.innerWidth - 8 - box.width)}px`;
  }
  if (box.bottom > window.innerHeight - 8) {
    popup.style.top = `${Math.max(8, rect.top - 4 - box.height)}px`;
  }

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    document.removeEventListener("mousedown", onDocMouseDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
    popup.remove();
    handlers.onClose();
  };
  // A click outside the popup (and outside the anchor — the anchor's own click
  // toggles us) dismisses without applying; Escape does the same.
  const onDocMouseDown = (event: MouseEvent): void => {
    const target = event.target as Node;
    if (popup.contains(target) || anchor.contains(target)) return;
    close();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") close();
  };
  document.addEventListener("mousedown", onDocMouseDown, true);
  document.addEventListener("keydown", onKeyDown, true);

  return close;
}
