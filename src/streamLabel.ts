import {
  STREAM_PRIORITY_COLORS,
  STREAM_PRIORITY_ICONS,
  STREAM_PRIORITY_LABELS,
  STREAM_STATUS_COLORS,
  STREAM_STATUS_ICONS,
  STREAM_STATUS_LABELS,
  type StreamPriority,
  type StreamStatus,
} from "@/settings";
import { setIcon } from "obsidian";

/**
 * The pieces of a stream's name cell on the Gantt (`ProjectGanttView.renderRow`),
 * shared with the sprint plan's lane heads so a stream reads the same on both: the
 * priority and status icons, then the title with the owner under it. The host adds
 * the kind stripe, the chevron and whatever else goes around them.
 */

/** The priority icon (a top-level stream's only) and the status icon, in that order. */
export function renderStreamIcons(
  parent: HTMLElement,
  priority: StreamPriority | null,
  status: StreamStatus,
): { priorityIcon: HTMLElement | null; statusIcon: HTMLElement } {
  let priorityIcon: HTMLElement | null = null;
  if (priority) {
    priorityIcon = parent.createSpan({ cls: "axonite-projects-streams-priority-icon" });
    setIcon(priorityIcon, STREAM_PRIORITY_ICONS[priority]);
    priorityIcon.style.color = STREAM_PRIORITY_COLORS[priority];
    priorityIcon.setAttribute("aria-label", `Приоритет: ${STREAM_PRIORITY_LABELS[priority]}`);
  }
  const statusIcon = parent.createSpan({ cls: "axonite-projects-streams-status-icon" });
  setIcon(statusIcon, STREAM_STATUS_ICONS[status]);
  statusIcon.style.color = STREAM_STATUS_COLORS[status];
  statusIcon.setAttribute("aria-label", STREAM_STATUS_LABELS[status]);
  return { priorityIcon, statusIcon };
}

/**
 * The title with the owner, when there is one, under it in small grey type — or, with
 * `inline` (a row too low for two lines), in parentheses after it.
 */
export function renderStreamName(
  parent: HTMLElement,
  title: string,
  owner: string | null | undefined,
  inline = false,
): { name: HTMLElement; title: HTMLElement } {
  const name = parent.createDiv({ cls: "axonite-projects-streams-name" });
  const titleEl = name.createSpan({ cls: "axonite-projects-streams-title-text", text: title });
  if (owner) {
    name.createSpan({
      cls: "axonite-projects-streams-owner",
      text: inline ? `(${owner})` : owner,
    });
  }
  return { name, title: titleEl };
}
