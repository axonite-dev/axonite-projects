import { Notice } from "obsidian";
import { asNumber } from "@/model";

/**
 * A number edited in place — the one way to do it, so a table never jumps. The element
 * showing the value turns into a field of the same size: no border or padding, the
 * font and line height inherited, the frame drawn as a shadow (taking no room), the
 * field as wide as its digits. The table cell around it keeps the width it had while the
 * field is open, and the cell's other content (an arrow, a second number) stays where it
 * is. Enter and leaving the field accept, Esc keeps the value; the field closes either
 * way. The pattern of the capacity popup's share field, without its «%» and slider. A
 * button is not emptied but hidden behind a field of its size.
 */

export interface InlineNumberOptions {
  /** The element showing the value; its content is swapped for the field while it is open. */
  target: HTMLElement;
  /** The value the field opens with; `undefined` — empty. */
  value: number | undefined;
  /** Shown in an empty field. */
  placeholder?: string;
  /** An emptied field is accepted as `null` (the value removed); else it is refused. */
  allowEmpty?: boolean;
  /** The lowest value accepted (default 0). */
  min?: number;
  /** How the value is written into the field (default: a decimal comma, at most one decimal). */
  format?: (value: number) => string;
  /** Called with the accepted value when it differs from `value`. */
  onSave: (value: number | null) => Promise<void> | void;
  /** Called once the field is closed, after `onSave` — the host redraws here. */
  onClose?: () => void;
}

const INLINE_CLASS = "axonite-projects-inline-number";

function defaultFormat(value: number): string {
  return String(Math.round(value * 10) / 10).replace(".", ",");
}

/** Opens the field over `target`. Returns a function that closes it, accepting or not. */
export function editNumberInPlace(options: InlineNumberOptions): (accept: boolean) => void {
  const { target, value, allowEmpty = false, min = 0 } = options;
  const format = options.format ?? defaultFormat;
  // The cell keeps its width, as a border box whatever the theme's `box-sizing`.
  const cell = target.closest<HTMLElement>("td, th");
  const pinned = cell?.style.cssText;
  if (cell) {
    const width = cell.getBoundingClientRect().width;
    cell.style.boxSizing = "border-box";
    cell.style.width = cell.style.minWidth = cell.style.maxWidth = `${width}px`;
  }
  // A button (a card's chip) keeps its content and is hidden behind a field of its size
  // put beside it — a field inside a button would not take the keys.
  const beside = target.tagName === "BUTTON";
  const shown = beside ? [] : Array.from(target.childNodes);
  let box: HTMLSpanElement;
  if (beside) {
    box = createSpan({ cls: [INLINE_CLASS, "is-beside"] });
    box.style.minWidth = `${target.offsetWidth}px`;
    box.style.height = `${target.offsetHeight}px`;
    box.style.fontSize = getComputedStyle(target).fontSize;
    target.after(box);
    target.hide();
  } else {
    target.empty();
    target.addClass("is-editing");
    box = target.createSpan({ cls: INLINE_CLASS });
  }
  const input = box.createEl("input", {
    type: "text",
    value: value === undefined ? "" : format(value),
    attr: options.placeholder ? { placeholder: options.placeholder } : {},
  });
  input.inputMode = "decimal";
  const fit = (): void => {
    const length = Math.max(input.value.length, input.value ? 0 : (options.placeholder?.length ?? 1));
    input.style.width = `${Math.max(1, length)}ch`;
  };
  input.addEventListener("input", fit);
  fit();
  // The field's own clicks stay inside it: the host's click opened it.
  input.addEventListener("click", (event) => event.stopPropagation());

  let done = false;
  const close = (accept: boolean): void => {
    if (done) return;
    done = true;
    const text = input.value.trim();
    const parsed = text.length === 0 ? (allowEmpty ? null : undefined) : asNumber(text);
    const valid = parsed !== undefined && (parsed === null || parsed >= min);
    if (input.ownerDocument.activeElement === input) input.blur();
    if (beside) {
      box.remove();
      target.show();
    } else {
      target.removeClass("is-editing");
      target.empty();
      for (const node of shown) target.appendChild(node);
    }
    if (cell) cell.style.cssText = pinned ?? "";
    const finish = (): void => options.onClose?.();
    if (!accept) return finish();
    if (!valid) {
      new Notice(`Не понял число «${input.value}».`);
      return finish();
    }
    if (parsed === (value ?? null)) return finish();
    void Promise.resolve(options.onSave(parsed))
      .catch((error: unknown) => {
        console.error(error);
        new Notice(error instanceof Error ? error.message : "Не удалось сохранить.");
      })
      .finally(finish);
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      close(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(false);
    }
  });
  input.addEventListener("blur", () => close(true));
  input.focus();
  input.select();
  return close;
}
