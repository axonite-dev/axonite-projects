import { setIcon, setTooltip } from "obsidian";
import { attachFilterPopup } from "@/StreamsFilterPopup";
import {
  cloneTaskFilter,
  DEFAULT_TASK_FILTER,
  isDefaultTaskFilter,
  TASK_STATUS_COLORS,
  TASK_STATUS_ICONS,
  TASK_STATUS_LABELS,
  TASK_STATUSES,
  TaskFilter,
} from "@/tasks";

/** What the tasks filter button needs from the tasks screen. */
export interface TaskFilterButtonOptions {
  /** The filter in force (shared by every tasks screen). */
  getFilter: () => TaskFilter;
  /** «Применить» / «Сбросить» pressed — store `filter` and redraw. */
  onApply: (filter: TaskFilter) => void;
}

/**
 * The tasks screen's filter button with its popup — the streams filter's look
 * (`StreamsFilterButton`): a flat `clickable-icon`, the `is-filtered` dot while the
 * filter differs from the default (canceled tasks hidden). Re-rendered on every
 * redraw; the instance owns the body-anchored popup, closed through {@link close}.
 */
export class TaskFilterButton {
  private closePopup: (() => void) | null = null;

  constructor(private readonly options: TaskFilterButtonOptions) {}

  render(parent: HTMLElement): HTMLElement {
    const button = parent.createEl("button", {
      cls: "clickable-icon axonite-projects-streams-filter-btn",
    });
    button.type = "button";
    const changed = !isDefaultTaskFilter(this.options.getFilter());
    const label = changed ? "Фильтр (настроен)" : "Фильтр";
    setTooltip(button, label);
    button.setAttribute("aria-label", label);
    setIcon(button, "filter");
    button.toggleClass("is-filtered", changed);
    button.addEventListener("click", () => this.toggle(button));
    return button;
  }

  private toggle(anchor: HTMLElement): void {
    if (this.closePopup) {
      this.close();
      return;
    }
    this.closePopup = openTaskFilterPopup(anchor, this.options.getFilter(), {
      onApply: (filter) => this.options.onApply(filter),
      onClose: () => {
        this.closePopup = null;
      },
    });
  }

  close(): void {
    this.closePopup?.();
  }
}

/**
 * The popup: the task statuses as checkboxes, a ticked one shown. Edits go to a
 * draft; «Применить» commits it, «Сбросить» commits the default. The section's undo
 * returns it to the default and shows only while it differs.
 */
function openTaskFilterPopup(
  anchor: HTMLElement,
  current: TaskFilter,
  handlers: { onApply: (filter: TaskFilter) => void; onClose: () => void },
): () => void {
  const draft = cloneTaskFilter(current);
  const popup = document.body.createDiv({ cls: "axonite-projects-streams-filter-popup" });

  const body = popup.createDiv({ cls: "axonite-projects-streams-filter-section" });
  const header = body.createDiv({ cls: "axonite-projects-streams-filter-label" });
  header.createSpan({ text: "Статус" });
  const clear = header.createEl("div", {
    cls: "axonite-projects-streams-filter-clear clickable-icon",
  });
  setIcon(clear, "undo");
  setTooltip(clear, "Вернуть по умолчанию");
  clear.setAttribute("aria-label", "Вернуть по умолчанию: Статус");
  const refresh = (): void => {
    clear.toggle(!isDefaultTaskFilter(draft));
  };

  const boxes = new Map<string, HTMLInputElement>();
  const list = body.createDiv({ cls: "axonite-projects-streams-filter-statuses" });
  for (const status of TASK_STATUSES) {
    const item = list.createEl("label", { cls: "axonite-projects-streams-filter-status" });
    const box = item.createEl("input");
    box.type = "checkbox";
    box.checked = !draft.hiddenStatuses.includes(status);
    boxes.set(status, box);
    const icon = item.createSpan({ cls: "axonite-projects-streams-filter-status-icon" });
    setIcon(icon, TASK_STATUS_ICONS[status]);
    icon.style.color = TASK_STATUS_COLORS[status];
    item.createSpan({ text: TASK_STATUS_LABELS[status] });
    box.addEventListener("change", () => {
      const hidden = draft.hiddenStatuses.filter((value) => value !== status);
      draft.hiddenStatuses = box.checked ? hidden : [...hidden, status];
      refresh();
    });
  }
  clear.addEventListener("click", () => {
    draft.hiddenStatuses = [...DEFAULT_TASK_FILTER.hiddenStatuses];
    for (const [status, box] of boxes) {
      box.checked = !draft.hiddenStatuses.some((value) => value === status);
    }
    refresh();
  });
  refresh();

  const footer = popup.createDiv({ cls: "axonite-projects-streams-filter-footer" });
  const reset = footer.createEl("button", {
    cls: "axonite-projects-streams-filter-reset",
    text: "Сбросить",
  });
  reset.type = "button";
  reset.addEventListener("click", () => handlers.onApply(cloneTaskFilter(DEFAULT_TASK_FILTER)));
  const apply = footer.createEl("button", {
    cls: "mod-cta axonite-projects-streams-filter-apply",
    text: "Применить",
  });
  apply.type = "button";
  apply.addEventListener("click", () => handlers.onApply(cloneTaskFilter(draft)));

  return attachFilterPopup(popup, anchor, handlers.onClose);
}
