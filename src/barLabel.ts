import { setIcon } from "obsidian";

/** Letters a shortened title keeps before its ellipsis; with fewer the title goes, the icon stays. */
const MIN_TITLE_CHARS = 4;

/**
 * The label of a Gantt bar — a stream's or an absence's alike: an optional icon (the
 * stream's type, the absence's kind) in the bar's colour, then the title. The host
 * keeps it centred in the bar's visible part ({@link fitBarLabel}); as that part
 * narrows the title ellipsizes, then goes, the icon stays to the last and goes too
 * when even it does not fit.
 */
export interface BarLabel {
  /** The centred box (`.axonite-projects-gantt-bar-label`) holding the icon and the title. */
  el: HTMLElement;
  icon: HTMLElement | null;
  text: HTMLElement;
  /** The title as written (for tooltips). */
  title: string;
  /** Measured once, on the first fit: the box with the full title, a shortened one, the icon alone. */
  widths?: { full: number; readable: number; icon: number };
}

/** Builds a bar's label inside `bar`: the icon (Lucide id, `null` — none) and the title. */
export function createBarLabel(bar: HTMLElement, title: string, iconId: string | null): BarLabel {
  const el = bar.createSpan({ cls: "axonite-projects-gantt-bar-label" });
  let icon: HTMLElement | null = null;
  if (iconId) {
    icon = el.createSpan({ cls: "axonite-projects-gantt-bar-icon" });
    setIcon(icon, iconId);
  }
  const text = el.createSpan({ cls: "axonite-projects-gantt-bar-title", text: title });
  return { el, icon, text, title };
}

/** Measures the label's three forms; `false` when it is not laid out (a folded section). */
function measure(label: BarLabel): boolean {
  const { el, text, icon, title } = label;
  // Unconstrained: the stylesheet caps the box at the bar's width, and the centring
  // `left` would leave it only half of that.
  el.removeClass("is-hidden");
  el.style.maxWidth = "none";
  el.style.left = "0";
  text.removeClass("is-hidden");
  const full = el.offsetWidth;
  if (full === 0) return false;
  const short = title.length > MIN_TITLE_CHARS ? `${title.slice(0, MIN_TITLE_CHARS)}…` : title;
  text.setText(short);
  const readable = Math.min(el.offsetWidth, full);
  text.setText(title);
  let iconOnly = Infinity;
  if (icon) {
    text.addClass("is-hidden");
    iconOnly = el.offsetWidth;
    text.removeClass("is-hidden");
  }
  label.widths = { full, readable, icon: iconOnly };
  return true;
}

/**
 * Fits the label into `visible` px of its bar: the icon and the title (ellipsized down
 * to a few letters), else the icon alone, else nothing. Returns whether anything shows.
 */
export function fitBarLabel(label: BarLabel, visible: number): boolean {
  if (!label.widths && !measure(label)) return true;
  const widths = label.widths;
  if (!widths) return true;
  const { el, text } = label;
  if (visible >= widths.readable) {
    el.removeClass("is-hidden");
    text.removeClass("is-hidden");
    el.style.maxWidth = visible < widths.full ? `${visible}px` : "";
    return true;
  }
  if (visible >= widths.icon) {
    el.removeClass("is-hidden");
    text.addClass("is-hidden");
    el.style.maxWidth = "";
    return true;
  }
  el.addClass("is-hidden");
  return false;
}
