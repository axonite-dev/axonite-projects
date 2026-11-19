import { App, Modal, setIcon, setTooltip } from "obsidian";
import { generateKindKey, KindDef } from "@/model";
import { KIND_COLOR_NAMES, resolveKindColor } from "@/settings";
import { KindIconDef, resolveKindIcon } from "@/kindIcons";

/** Callbacks the kinds-manager popup reports back to its host (the project panel). */
export interface KindsManagerHandlers {
  /** Persist the full current kinds list to the project note. */
  onPersist: (kinds: KindDef[]) => void;
  /** Reset to "no kind" every stream referencing one of `keys` (a deleted kind). */
  onResetStreams: (keys: string[]) => void;
  /** The popup closed (outside click / Escape) — clear the host's handle. */
  onClose: () => void;
  /**
   * The delete confirmation for `count` kinds, the first labelled `label`; by default
   * it speaks of streams (the absence kinds reuse the popup with their own wording).
   */
  deleteMessage?: (count: number, label: string) => string;
  /**
   * The icons a kind may pick from (the first being «no icon»); when given, each row
   * gets an icon slot next to its swatch. Stream kinds have none.
   */
  icons?: readonly KindIconDef[];
  /** `false` drops the colour swatch (stream types: their icon takes the bar's colour). */
  colors?: boolean;
}

/**
 * Opens the "Типы стримов" manager anchored to `anchor` (the project toolbar
 * button). Shows the project's kinds as a selectable list of [color swatch · name]
 * rows, with Add/Delete controls beneath:
 *
 * - **Add** (always enabled): appends a row with the first palette color and an
 *   empty name, then drops straight into inline name editing.
 * - **Delete** (enabled only with a selection): asks for confirmation, then removes
 *   the selected kinds and resets the `kind` of every stream that used them.
 * - **Rename** (enabled with exactly one selected), or a double-click on a name (the
 *   just-added row starts this way): edits it inline; Enter or blur commits.
 * - **Recolor**: a click on a swatch opens a palette grid; clicking a square applies.
 * - **Icon** (when `handlers.icons` is given — absence kinds): a click on the icon slot
 *   opens the icon grid; its first cell is «no icon».
 *
 * Every mutation persists immediately via `handlers.onPersist`. Returns a `close()`
 * the host can call; the popup also self-closes on an outside click or Escape, firing
 * `handlers.onClose` exactly once.
 */
export function openKindsManagerPopup(
  anchor: HTMLElement,
  app: App,
  initial: KindDef[],
  handlers: KindsManagerHandlers,
): () => void {
  // Working copy — mutated in place, persisted after each change.
  const kinds: KindDef[] = initial.map((kind) => ({ ...kind }));
  const selected = new Set<string>();
  let anchorKey: string | null = null; // for shift-range selection
  let editingKey: string | null = null; // row whose name is being edited inline
  // While a child overlay (confirm modal or color grid) is open, an outside click
  // lands on it, not the popup — suppress the popup's self-close in that window.
  let suppressClose = false;
  let closeGrid: (() => void) | null = null;

  const popup = document.body.createDiv({ cls: "axonite-projects-kinds-popup" });

  const listEl = popup.createDiv({ cls: "axonite-projects-kinds-list" });
  const footer = popup.createDiv({ cls: "axonite-projects-kinds-footer" });

  const addBtn = footer.createEl("button", { cls: "axonite-projects-kinds-add clickable-icon" });
  setIcon(addBtn, "plus");
  setTooltip(addBtn, "Добавить тип");
  addBtn.setAttribute("aria-label", "Добавить тип");
  addBtn.addEventListener("click", () => addKind());

  const renameBtn = footer.createEl("button", {
    cls: "axonite-projects-kinds-rename clickable-icon",
  });
  setIcon(renameBtn, "pencil");
  setTooltip(renameBtn, "Переименовать выбранный тип");
  renameBtn.setAttribute("aria-label", "Переименовать выбранный тип");
  renameBtn.addEventListener("click", () => {
    if (selected.size === 1) render([...selected][0]);
  });

  const deleteBtn = footer.createEl("button", {
    cls: "axonite-projects-kinds-delete clickable-icon",
  });
  setIcon(deleteBtn, "trash-2");
  setTooltip(deleteBtn, "Удалить выбранные типы");
  deleteBtn.setAttribute("aria-label", "Удалить выбранные типы");
  deleteBtn.addEventListener("click", () => deleteSelected());

  const persist = (): void => handlers.onPersist(kinds.map((kind) => ({ ...kind })));

  function refreshDeleteState(): void {
    deleteBtn.toggleClass("is-disabled", selected.size === 0);
    deleteBtn.disabled = selected.size === 0;
    renameBtn.toggleClass("is-disabled", selected.size !== 1);
    renameBtn.disabled = selected.size !== 1;
  }

  /** Rebuilds the list. When `editKey` is given, that row renders an inline input. */
  function render(editKey: string | null = null): void {
    editingKey = editKey;
    listEl.empty();

    if (kinds.length === 0) {
      listEl.createDiv({
        cls: "axonite-projects-kinds-empty",
        text: "Типов пока нет. Нажмите + чтобы добавить.",
      });
    }

    kinds.forEach((kind) => {
      const row = listEl.createDiv({ cls: "axonite-projects-kinds-row" });
      row.toggleClass("is-selected", selected.has(kind.key));

      if (handlers.colors !== false) {
        const swatch = row.createSpan({ cls: "axonite-projects-kinds-swatch" });
        const swatchColor = resolveKindColor(kind.color);
        swatch.style.backgroundColor = swatchColor;
        swatch.style.borderColor = `color-mix(in srgb, ${swatchColor}, black 30%)`;
        setTooltip(swatch, "Выбрать цвет");
        // A click of its own, kept from the row's selection handler (whose re-render
        // would detach the swatch the grid is anchored to).
        swatch.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          openColorGrid(swatch, kind.key);
        });
      }

      if (handlers.icons) {
        const slot = row.createSpan({ cls: "axonite-projects-kinds-icon" });
        const iconId = resolveKindIcon(kind.icon);
        if (iconId) setIcon(slot, iconId);
        else slot.addClass("is-empty");
        setTooltip(slot, "Выбрать иконку");
        slot.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          openIconGrid(slot, kind.key);
        });
      }

      if (editingKey === kind.key) {
        const input = row.createEl("input", { cls: "axonite-projects-kinds-name-input" });
        input.type = "text";
        input.value = kind.label;
        input.placeholder = "Название типа";
        // Commit once: Enter and blur both fire, so guard against a double commit.
        let committed = false;
        const commit = (): void => {
          if (committed) return;
          committed = true;
          kind.label = input.value.trim();
          persist();
          render();
        };
        input.addEventListener("keydown", (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            committed = true; // keep whatever was there; just leave edit mode
            render();
          }
        });
        input.addEventListener("blur", commit);
        // Focus after the row is in the DOM.
        window.setTimeout(() => {
          input.focus();
          input.select();
        }, 0);
      } else {
        const name = row.createSpan({ cls: "axonite-projects-kinds-name" });
        if (kind.label) {
          name.setText(kind.label);
        } else {
          name.addClass("is-empty");
          name.setText("Без названия");
        }
        name.addEventListener("dblclick", (event) => {
          event.preventDefault();
          event.stopPropagation();
          render(kind.key);
        });
        row.addEventListener("click", (event) => applySelection(kind.key, event));
      }
    });

    refreshDeleteState();
  }

  /** Classic list selection: plain click replaces, Ctrl/Cmd toggles, Shift ranges. */
  function applySelection(key: string, event: MouseEvent): void {
    const index = kinds.findIndex((kind) => kind.key === key);
    if (event.shiftKey && anchorKey !== null) {
      const from = kinds.findIndex((kind) => kind.key === anchorKey);
      if (from !== -1) {
        selected.clear();
        const [lo, hi] = from < index ? [from, index] : [index, from];
        for (let i = lo; i <= hi; i++) selected.add(kinds[i].key);
      }
    } else if (event.ctrlKey || event.metaKey) {
      if (selected.has(key)) selected.delete(key);
      else selected.add(key);
      anchorKey = key;
    } else {
      selected.clear();
      selected.add(key);
      anchorKey = key;
    }
    render();
  }

  function addKind(): void {
    const kind: KindDef = {
      key: generateKindKey(kinds.map((existing) => existing.key)),
      label: "",
      color: handlers.colors === false ? "" : KIND_COLOR_NAMES[0],
    };
    kinds.push(kind);
    selected.clear();
    persist();
    render(kind.key); // straight into inline name editing
  }

  function deleteSelected(): void {
    if (selected.size === 0) return;
    const keys = [...selected];
    const labels = kinds
      .filter((kind) => selected.has(kind.key))
      .map((kind) => kind.label || "Без названия");
    const message = handlers.deleteMessage
      ? handlers.deleteMessage(keys.length, labels[0])
      : keys.length === 1
        ? `Удалить тип «${labels[0]}»? У стримов этого типа тип будет сброшен.`
        : `Удалить выбранные типы (${keys.length})? У стримов этих типов тип будет сброшен.`;

    suppressClose = true;
    new ConfirmModal(app, message, "Удалить", () => {
      const keySet = new Set(keys);
      const remaining = kinds.filter((kind) => !keySet.has(kind.key));
      kinds.length = 0;
      kinds.push(...remaining);
      selected.clear();
      anchorKey = null;
      persist();
      handlers.onResetStreams(keys);
      render();
    })
      .onDismiss(() => {
        suppressClose = false;
      })
      .open();
  }

  /** Opens the palette grid anchored to `swatch`; a click applies and closes it. */
  function openColorGrid(swatch: HTMLElement, key: string): void {
    closeGrid?.();
    const kind = kinds.find((existing) => existing.key === key);
    if (!kind) return;

    const grid = document.body.createDiv({ cls: "axonite-projects-kinds-color-grid" });
    for (const name of KIND_COLOR_NAMES) {
      const cell = grid.createSpan({ cls: "axonite-projects-kinds-color-cell" });
      const cellColor = resolveKindColor(name);
      cell.style.backgroundColor = cellColor;
      cell.style.borderColor = `color-mix(in srgb, ${cellColor}, black 30%)`;
      cell.toggleClass("is-current", name === kind.color);
      setTooltip(cell, name);
      cell.addEventListener("click", (event) => {
        event.stopPropagation();
        kind.color = name;
        persist();
        closeGrid?.();
        render();
      });
    }
    showGrid(grid, swatch);
  }

  /** Opens the icon grid anchored to `slot`; a click applies and closes it. */
  function openIconGrid(slot: HTMLElement, key: string): void {
    closeGrid?.();
    const kind = kinds.find((existing) => existing.key === key);
    if (!kind || !handlers.icons) return;

    const grid = document.body.createDiv({
      cls: "axonite-projects-kinds-color-grid axonite-projects-kinds-icon-grid",
    });
    for (const option of handlers.icons) {
      const cell = grid.createSpan({ cls: "axonite-projects-kinds-icon-cell" });
      const iconId = resolveKindIcon(option.id);
      if (iconId) setIcon(cell, iconId);
      else cell.addClass("is-empty");
      cell.toggleClass("is-current", option.id === (kind.icon ?? ""));
      setTooltip(cell, option.label);
      cell.addEventListener("click", (event) => {
        event.stopPropagation();
        if (option.id === "") delete kind.icon;
        else kind.icon = option.id;
        persist();
        closeGrid?.();
        render();
      });
    }
    showGrid(grid, slot);
  }

  /** Places a picker grid under `anchor` and wires its dismissal. */
  function showGrid(grid: HTMLElement, anchor: HTMLElement): void {
    suppressClose = true;
    const rect = anchor.getBoundingClientRect();
    grid.style.top = `${rect.bottom + 4}px`;
    grid.style.left = `${rect.left}px`;
    const box = grid.getBoundingClientRect();
    if (box.right > window.innerWidth - 8) {
      grid.style.left = `${Math.max(8, window.innerWidth - 8 - box.width)}px`;
    }

    const onGridMouseDown = (event: MouseEvent): void => {
      if (grid.contains(event.target as Node)) return;
      closeGrid?.();
    };
    closeGrid = (): void => {
      document.removeEventListener("mousedown", onGridMouseDown, true);
      grid.remove();
      closeGrid = null;
      suppressClose = false;
    };
    // Defer so the opening click doesn't immediately dismiss it.
    window.setTimeout(() => document.addEventListener("mousedown", onGridMouseDown, true), 0);
  }

  render();

  // Position under the anchor, clamping to stay on screen (mirrors the filter popup).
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
    closeGrid?.();
    document.removeEventListener("mousedown", onDocMouseDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
    popup.remove();
    handlers.onClose();
  };
  const onDocMouseDown = (event: MouseEvent): void => {
    if (suppressClose) return;
    const target = event.target as HTMLElement;
    if (popup.contains(target) || anchor.contains(target)) return;
    // Clicks landing on the confirm modal must not dismiss the popup behind it.
    if (target.closest(".modal-container")) return;
    close();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    // Let Escape close an open color grid first, then defer to any child overlay
    // (the confirm modal handles its own Escape), the inline editor, then the popup.
    if (event.key !== "Escape") return;
    if (closeGrid) {
      closeGrid();
      return;
    }
    if (suppressClose) return; // confirm modal open — it handles Escape itself
    if (editingKey !== null) return; // the input's own handler exits edit mode
    close();
  };
  document.addEventListener("mousedown", onDocMouseDown, true);
  document.addEventListener("keydown", onKeyDown, true);

  return close;
}

/** A minimal yes/no confirmation dialog with a destructive primary action. */
class ConfirmModal extends Modal {
  private dismissHandler: (() => void) | null = null;

  constructor(
    app: App,
    private readonly message: string,
    private readonly confirmLabel: string,
    private readonly onConfirm: () => void,
  ) {
    super(app);
  }

  /** Registers a callback fired once when the modal closes (confirmed or not). */
  onDismiss(handler: () => void): this {
    this.dismissHandler = handler;
    return this;
  }

  onOpen(): void {
    this.contentEl.createEl("p", { text: this.message });
    const buttons = this.contentEl.createDiv({ cls: "modal-button-container" });
    const cancel = buttons.createEl("button", { text: "Отмена" });
    cancel.addEventListener("click", () => this.close());
    const confirm = buttons.createEl("button", { cls: "mod-warning", text: this.confirmLabel });
    confirm.addEventListener("click", () => {
      this.close();
      this.onConfirm();
    });
  }

  onClose(): void {
    this.contentEl.empty();
    this.dismissHandler?.();
  }
}
