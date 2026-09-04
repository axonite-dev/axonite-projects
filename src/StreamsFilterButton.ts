import { setIcon, setTooltip } from "obsidian";
import { openStreamsFilterPopup } from "@/StreamsFilterPopup";
import { isStreamsFilterActive, StreamsFilter } from "@/streamsView";

/** What the button needs from its host: the current filter, and where to put the applied one. */
export interface StreamsFilterButtonOptions {
  /** The filter in force — read when the button renders and when the popup opens. */
  getFilter: () => StreamsFilter;
  /** «Применить» / «Сбросить» pressed — the host stores `filter` and redraws. */
  onApply: (filter: StreamsFilter) => void;
}

/**
 * The streams filter button with its popup (Task 10), shared by every host that
 * narrows streams by frontmatter — the streams widget's toolbar and header, and the
 * Gantt page's header. Obsidian's flat `clickable-icon`, no frame until hover; a set
 * filter is marked by a dot in the corner (the `is-filtered` rule in `styles.css`) —
 * deliberately **not** `is-active`, which themes style as a filled toggle. The dot is
 * purely visual, so the state is spelled out in the label too.
 *
 * The host re-renders the button on every redraw ({@link render} into a fresh
 * parent); the instance outlives the DOM only to own the body-anchored popup, which
 * the host closes through {@link close} before redrawing and on teardown.
 */
export class StreamsFilterButton {
  /** Closes the open popup, or `null` when none is open. */
  private closePopup: (() => void) | null = null;

  constructor(private readonly options: StreamsFilterButtonOptions) {}

  /** Draws the button into `parent` and returns it. */
  render(parent: HTMLElement): HTMLElement {
    const button = parent.createEl("button", {
      cls: "clickable-icon axonite-projects-streams-filter-btn",
    });
    button.type = "button";
    const active = isStreamsFilterActive(this.options.getFilter());
    const label = active ? "Фильтр (настроен)" : "Фильтр";
    setTooltip(button, label);
    button.setAttribute("aria-label", label);
    setIcon(button, "filter");
    button.toggleClass("is-filtered", active);
    button.addEventListener("click", () => this.toggle(button));
    return button;
  }

  /** Opens the popup anchored to `anchor`, or closes it if already open. */
  private toggle(anchor: HTMLElement): void {
    if (this.closePopup) {
      this.close();
      return;
    }
    this.closePopup = openStreamsFilterPopup(anchor, this.options.getFilter(), {
      onApply: (filter) => this.options.onApply(filter),
      onClose: () => {
        this.closePopup = null;
      },
    });
  }

  /** Closes the popup if open (idempotent). */
  close(): void {
    this.closePopup?.();
  }
}
