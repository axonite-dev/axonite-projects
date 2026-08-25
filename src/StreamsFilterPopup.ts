import { setIcon, setTooltip } from "obsidian";
import {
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

  /**
   * Opens a labelled section. The header carries the `label` and a flat
   * `clickable-icon` reset control on the right that clears just this criterion:
   * clicking it runs `onReset` (which clears the relevant `draft` field(s) and the
   * section's own controls), so the reset is visible immediately but only commits
   * on "Применить" (like every other edit in the draft).
   *
   * Returns the body element to fill plus `setActive`, which shows the reset
   * control only while the criterion is non-empty — callers must call it on build
   * and whenever the criterion changes.
   */
  function section(
    label: string,
    onReset: () => void,
  ): { body: HTMLElement; setActive: (active: boolean) => void } {
    const body = popup.createDiv({ cls: "axonite-projects-streams-filter-section" });
    const header = body.createDiv({ cls: "axonite-projects-streams-filter-label" });
    header.createSpan({ text: label });
    const clear = header.createEl("div", {
      cls: "axonite-projects-streams-filter-clear clickable-icon",
    });
    setIcon(clear, "undo");
    setTooltip(clear, "Сбросить критерий");
    clear.setAttribute("aria-label", `Сбросить: ${label}`);
    clear.addEventListener("click", onReset);
    return { body, setActive: (active) => clear.toggle(active) };
  }

  /**
   * A checkbox group (status or priority): a box per `value` with its colored icon
   * and label. `get`/`set` read and replace the backing `draft` array; the reset
   * control empties it and unchecks every box, and is shown only while a box is set.
   */
  function checkboxGroup<T extends string>(
    label: string,
    values: readonly T[],
    icons: Record<T, string>,
    colors: Record<T, string>,
    labels: Record<T, string>,
    get: () => T[],
    set: (values: T[]) => void,
  ): void {
    const boxes = new Map<T, HTMLInputElement>();
    const refresh = (): void => setActive(get().length > 0);
    const { body, setActive } = section(label, () => {
      set([]);
      boxes.forEach((box) => (box.checked = false));
      refresh();
    });
    const list = body.createDiv({ cls: "axonite-projects-streams-filter-statuses" });
    for (const value of values) {
      const item = list.createEl("label", { cls: "axonite-projects-streams-filter-status" });
      const box = item.createEl("input");
      box.type = "checkbox";
      box.checked = get().includes(value);
      boxes.set(value, box);
      const icon = item.createSpan({ cls: "axonite-projects-streams-filter-status-icon" });
      setIcon(icon, icons[value]);
      icon.style.color = colors[value];
      item.createSpan({ text: labels[value] });
      box.addEventListener("change", () => {
        set(box.checked ? [...get(), value] : get().filter((v) => v !== value));
        refresh();
      });
    }
    refresh();
  }

  /**
   * A "от … до" pair of date inputs writing into `draft` via the setters; the reset
   * control clears both bounds and empties the inputs, and is shown only while
   * either bound is set.
   */
  function dateRange(
    label: string,
    from: { value: string; set: (v: string) => void },
    to: { value: string; set: (v: string) => void },
    options?: { quickYesterday?: boolean },
  ): void {
    const refresh = (): void => setActive(fromInput.value.length > 0 || toInput.value.length > 0);
    const { body, setActive } = section(label, () => {
      from.set("");
      to.set("");
      fromInput.value = "";
      toInput.value = "";
      refresh();
    });
    const range = body.createDiv({ cls: "axonite-projects-streams-filter-range" });

    const fromInput = range.createEl("input", { cls: "axonite-projects-streams-filter-date" });
    fromInput.type = "date";
    fromInput.value = from.value;
    fromInput.setAttribute("aria-label", `${label}: от`);
    fromInput.addEventListener("change", () => {
      from.set(fromInput.value);
      refresh();
    });

    range.createSpan({ cls: "axonite-projects-streams-filter-range-sep", text: "—" });

    const toInput = range.createEl("input", { cls: "axonite-projects-streams-filter-date" });
    toInput.type = "date";
    toInput.value = to.value;
    toInput.setAttribute("aria-label", `${label}: до`);
    toInput.addEventListener("change", () => {
      to.set(toInput.value);
      refresh();
    });

    // Quick "Вчера" shortcut: a dotted, small-print link below the inputs that
    // sets both bounds to yesterday's local date.
    if (options?.quickYesterday) {
      const link = body.createEl("a", {
        cls: "axonite-projects-streams-filter-quick",
        text: "Вчера",
      });
      link.setAttribute("role", "button");
      link.addEventListener("click", (event) => {
        event.preventDefault();
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);
        const iso = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, "0")}-${String(yesterday.getDate()).padStart(2, "0")}`;
        from.set(iso);
        to.set(iso);
        fromInput.value = iso;
        toInput.value = iso;
        refresh();
      });
    }

    refresh();
  }

  checkboxGroup<StreamStatus>(
    "Статус",
    STREAM_STATUSES,
    STREAM_STATUS_ICONS,
    STREAM_STATUS_COLORS,
    STREAM_STATUS_LABELS,
    () => draft.statuses,
    (values) => (draft.statuses = values),
  );
  checkboxGroup<StreamPriority>(
    "Приоритет",
    STREAM_PRIORITIES,
    STREAM_PRIORITY_ICONS,
    STREAM_PRIORITY_COLORS,
    STREAM_PRIORITY_LABELS,
    () => draft.priorities,
    (values) => (draft.priorities = values),
  );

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
  dateRange(
    "Период логов",
    { value: draft.logFrom, set: (v) => (draft.logFrom = v) },
    { value: draft.logTo, set: (v) => (draft.logTo = v) },
    { quickYesterday: true },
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
