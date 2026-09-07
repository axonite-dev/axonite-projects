import { getIconIds } from "obsidian";

/**
 * Icon of the Gantt page — also the icon of a change-log entry about a stream's
 * planned dates (see `StreamLogEventIcon`). Lucide renamed `gantt-chart` to
 * `chart-gantt` in 2024 and Obsidian ships whichever its bundled Lucide has, so the
 * first name the runtime knows wins; the calendar is the fallback for a build with
 * neither. Lives apart from `ProjectGanttView` so the log-icon module does not pull
 * in the whole page.
 */
export function projectGanttIcon(): string {
  const ids = new Set(getIconIds());
  const candidates = ["chart-gantt", "gantt-chart", "calendar-range"];
  return candidates.find((id) => ids.has(id) || ids.has(`lucide-${id}`)) ?? "calendar-range";
}
