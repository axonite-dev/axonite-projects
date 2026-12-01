import { setIcon, setTooltip } from "obsidian";

/**
 * A group's heading band — the Gantt's priority section heading, shared with the sprint
 * plan's board so the two read alike: a grey band with a fold chevron and the title,
 * the caption sticky at the left edge (see `.axonite-projects-gantt-group` in
 * `styles.css`). The host places the band (the Gantt in its section's grid, the plan
 * under its pinned head) and handles the click.
 */
export function renderGroupHeading(
  parent: HTMLElement,
  title: string,
  closed: boolean,
  /** An icon before the title (Lucide id) in its colour — the plan's priority. */
  icon?: { id: string; color: string },
): { header: HTMLElement; caption: HTMLElement } {
  const header = parent.createDiv({ cls: "axonite-projects-gantt-group" });
  header.toggleClass("is-collapsed", closed);
  header.setAttribute("aria-expanded", String(!closed));
  const caption = header.createDiv({ cls: "axonite-projects-gantt-group-caption" });
  // One icon in both states, turned by CSS — a chevron that rotates reads as the
  // same control rather than as two different ones.
  const chevron = caption.createSpan({ cls: "axonite-projects-gantt-group-chevron" });
  setIcon(chevron, "chevron-down");
  if (icon) {
    const glyph = caption.createSpan({ cls: "axonite-projects-gantt-group-icon" });
    setIcon(glyph, icon.id);
    glyph.style.color = icon.color;
  }
  caption.createSpan({ cls: "axonite-projects-gantt-group-title", text: title });
  setTooltip(caption, closed ? "Развернуть группу" : "Свернуть группу");
  return { header, caption };
}
