import { setTooltip } from "obsidian";
import {
  cellKey,
  formatEstimate,
  SprintGroup,
  StreamTask,
  TASK_STATUS_COLORS,
  TASK_STATUS_LABELS,
  taskLinkKey,
  TaskPlacement,
} from "@/tasks";
import { drawGroupClouds, type GroupColors, groupClouds } from "@/taskGroups";
import { roundedPath, RouteEdge, RouteGrid, RouteHops, routeHops, routeLinks } from "@/taskRoutes";

/**
 * The tasks screen's **eagle eye** (Задача 18): the sprints' projection (`projectOnSprints`)
 * with no details — every task a square in its status' colour, the `depends_on` arrows
 * routed between them (`routeLinks`, as on the board), the sprints' bands and heads behind —
 * scaled to fit the screen whole, never scrolled. Read-only: a hover lights the task's
 * links and names it, a click opens its note.
 *
 * The geometry is laid out once in fixed units (a square, the gaps) and routed there, then
 * scaled by the one factor that fits it into the box (at most 1), and drawn anew whenever
 * the box changes its size.
 */

/** A square's side and the gaps between the grid's cells, in the layout's units. */
const SQUARE = 32;
const COLUMN_GAP = 56;
const ROW_GAP = 12;
/** Room around the grid for the router's side lanes. */
const PAD_X = 32;
const PAD_Y = 16;
/** The sprints' heads above the grid, px (not scaled). */
const HEAD_HEIGHT = 40;
/** Room between the box's edges and the drawing, px (not scaled). */
const BOX_PAD_X = 16;
const BOX_PAD_Y = 12;
/** The bends' and hops' radii, in the layout's units. */
const ROUTE_RADIUS = 10;
const HOP_RADIUS = 4;
/** How far a group's cloud reaches past its squares on every side (under half the rows' gap), and its corners' radius, in the layout's units. */
const CLOUD_PAD = ROW_GAP / 2 - 1;
const CLOUD_RADIUS = 8;
/** The largest scale: a short stream is not blown up. */
const MAX_SCALE = 1;

/** A sprint's dates for its head: «3.11 – 16.11»; empty without a start. */
export function sprintDates(start: string | undefined, end: string | undefined): string {
  const short = (day: string): string => {
    const [, month, date] = day.split("-");
    return `${Number(date)}.${month}`;
  };
  if (start === undefined) return "";
  return end === undefined ? `с ${short(start)}` : `${short(start)} – ${short(end)}`;
}

/** Whether the sprint runs on `today`, ended before it, or is the future's group. */
export function sprintTense(
  sprint: SprintGroup["sprint"],
  today: string,
): "current" | "past" | "future" | null {
  if (!sprint) return "future";
  if (sprint.start !== undefined && sprint.start <= today) {
    if (sprint.end === undefined || today <= sprint.end) return "current";
  }
  return sprint.end !== undefined && sprint.end < today ? "past" : null;
}

/** `placement` with the rows no task stands in squeezed out, their order kept. */
function compactRows(placement: TaskPlacement): TaskPlacement {
  const used = [...new Set(placement.rowOf.values())].sort((a, b) => a - b);
  const map = new Map(used.map((row, index) => [row, index]));
  const rowOf = new Map<string, number>();
  const cells = new Map<string, string>();
  for (const [path, slot] of placement.slotOf) {
    const row = map.get(placement.rowOf.get(path) ?? 0) ?? 0;
    rowOf.set(path, row);
    cells.set(cellKey(slot, row), path);
  }
  return { ...placement, rowOf, cells, rowCount: used.length };
}

export interface TaskOverviewOptions {
  /** Today, `YYYY-MM-DD`: the current sprint is accented. */
  today: string;
  /** The groups' colours, over the whole stream (see `groupColors`). */
  groupColors: GroupColors;
  /** A click on a square. */
  open: (task: StreamTask) => void;
}

/**
 * Draws the eagle eye of `tasks` (placed by the sprints' `projection`) into `parent`;
 * returns what stops it following its box's size.
 */
export function renderTaskOverview(
  parent: HTMLElement,
  tasks: readonly StreamTask[],
  projection: { placement: TaskPlacement; groups: SprintGroup[] },
  options: TaskOverviewOptions,
): () => void {
  const box = parent.createDiv({ cls: "axonite-projects-overview" });
  if (tasks.length === 0) {
    box.createDiv({ cls: "axonite-projects-tasks-empty", text: "Задач нет." });
    return () => undefined;
  }
  const placement = compactRows(projection.placement);
  const columns = Math.max(placement.columnCount, 1);
  const rows = Math.max(placement.rowCount, 1);

  // The layout, in its own units.
  const x = (slot: number): number => PAD_X + slot * (SQUARE + COLUMN_GAP);
  const y = (row: number): number => PAD_Y + row * (SQUARE + ROW_GAP);
  const width = x(columns) - COLUMN_GAP + PAD_X;
  const height = y(rows) - ROW_GAP + PAD_Y;
  const grid: RouteGrid = {
    columns: Array.from({ length: columns }, (_, slot) => ({
      start: x(slot),
      end: x(slot) + SQUARE,
    })),
    rows: Array.from({ length: rows }, (_, row) => ({ start: y(row), end: y(row) + SQUARE })),
    occupied: new Set(placement.cells.keys()),
  };
  const cellOf = (path: string): { slot: number; row: number } => ({
    slot: placement.slotOf.get(path) ?? 0,
    row: placement.rowOf.get(path) ?? 0,
  });
  const edges: RouteEdge[] = placement.links.map((link) => {
    const fromCell = cellOf(link.from);
    const toCell = cellOf(link.to);
    return {
      id: taskLinkKey(link),
      from: link.from,
      to: link.to,
      fromCell,
      toCell,
      x1: x(fromCell.slot) + SQUARE,
      y1: y(fromCell.row) + SQUARE / 2,
      x2: x(toCell.slot) - 1,
      y2: y(toCell.row) + SQUARE / 2,
    };
  });
  const routes = routeLinks(grid, edges);
  const hops = routeHops(routes, HOP_RADIUS, ROUTE_RADIUS + HOP_RADIUS + 1);
  const conflicts = new Set(placement.conflicts.map(taskLinkKey));
  const byPath = new Map(tasks.map((task) => [task.path, task]));

  const draw = (): void => {
    box.empty();
    const available = {
      width: box.clientWidth - 2 * BOX_PAD_X,
      height: box.clientHeight - 2 * BOX_PAD_Y - HEAD_HEIGHT,
    };
    if (available.width <= 0 || available.height <= 0) return;
    const scale = Math.min(MAX_SCALE, available.width / width, available.height / height);
    const canvas = box.createDiv({ cls: "axonite-projects-overview-canvas" });
    canvas.style.width = `${width * scale}px`;
    canvas.style.height = `${height * scale + HEAD_HEIGHT}px`;
    canvas.style.setProperty("--axonite-overview-head", `${HEAD_HEIGHT}px`);
    canvas.style.marginTop = `${BOX_PAD_Y}px`;
    const px = (value: number): string => `${value * scale}px`;

    // The sprints: a band behind each group's columns, from gap middle to gap middle, and
    // its head on top.
    projection.groups.forEach((group, index) => {
      const left = group.first === 0 ? 0 : x(group.first) - COLUMN_GAP / 2;
      const last = group.first + group.span;
      const right = last >= columns ? width : x(last) - COLUMN_GAP / 2;
      const tense = sprintTense(group.sprint, options.today);
      const band = canvas.createDiv({ cls: "axonite-projects-overview-band" });
      band.style.left = px(left);
      band.style.width = px(right - left);
      if (index % 2 === 1) band.addClass("is-odd");
      if (tense) band.addClass(`is-${tense}`);
      const head = band.createDiv({ cls: "axonite-projects-overview-head" });
      const sprint = group.sprint;
      const name = sprint ? sprint.name : "Будущее";
      const dates = sprint ? sprintDates(sprint.start, sprint.end) : "вне спринтов";
      head.createDiv({ cls: "axonite-projects-overview-head-name", text: name });
      if (dates) head.createDiv({ cls: "axonite-projects-overview-head-dates", text: dates });
      setTooltip(
        head,
        `${name}${dates ? ` · ${dates}` : ""}${tense === "current" ? " · текущий" : ""} · задач: ${group.count}`,
      );
    });

    // The arrows under the squares, scaled point by point so the strokes keep their width.
    const svgNs = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNs, "svg");
    svg.classList.add("axonite-projects-overview-links");
    svg.setAttribute("width", String(width * scale));
    svg.setAttribute("height", String(height * scale));
    const markerId = `axonite-overview-arrow-${Math.random().toString(36).slice(2)}`;
    const marker = document.createElementNS(svgNs, "marker");
    marker.id = markerId;
    marker.setAttribute("viewBox", "0 0 8 8");
    marker.setAttribute("refX", "7");
    marker.setAttribute("refY", "4");
    const headSize = String(Math.max(3, Math.min(7, 7 * scale * 1.5)));
    marker.setAttribute("markerWidth", headSize);
    marker.setAttribute("markerHeight", headSize);
    marker.setAttribute("markerUnits", "userSpaceOnUse");
    marker.setAttribute("orient", "auto");
    const arrowHead = document.createElementNS(svgNs, "path");
    arrowHead.setAttribute("d", "M0,0.5 L7.5,4 L0,7.5 Z");
    marker.appendChild(arrowHead);
    const defs = document.createElementNS(svgNs, "defs");
    defs.appendChild(marker);
    svg.appendChild(defs);
    // The squares and their arrows, under the heads.
    const field = canvas.createDiv({ cls: "axonite-projects-overview-field" });
    // The groups' clouds under the arrows and the squares — no names: the overview is
    // too small for them.
    const clouds = groupClouds(tasks, placement);
    if (clouds.length > 0) {
      const layer = document.createElementNS(svgNs, "svg");
      layer.classList.add("axonite-projects-group-svg");
      layer.setAttribute("width", String(width * scale));
      layer.setAttribute("height", String(height * scale));
      field.appendChild(layer);
      drawGroupClouds(
        layer,
        clouds,
        {
          box: (cell) => ({
            left: x(cell.slot) * scale,
            top: y(cell.row) * scale,
            right: (x(cell.slot) + SQUARE) * scale,
            bottom: (y(cell.row) + SQUARE) * scale,
          }),
          padX: CLOUD_PAD * scale,
          padTop: CLOUD_PAD * scale,
          padBottom: CLOUD_PAD * scale,
          radius: CLOUD_RADIUS * scale,
          labelSize: 0,
        },
        options.groupColors,
      );
    }
    field.appendChild(svg);
    const lines = new Map<string, SVGPathElement[]>();
    const note = (path: string, line: SVGPathElement): void => {
      const list = lines.get(path);
      if (list) list.push(line);
      else lines.set(path, [line]);
    };
    for (const link of placement.links) {
      const key = taskLinkKey(link);
      const points = routes.points.get(key);
      if (!points) continue;
      const line = document.createElementNS(svgNs, "path");
      line.classList.add("axonite-projects-overview-link");
      line.setAttribute("marker-end", `url(#${markerId})`);
      line.setAttribute(
        "d",
        roundedPath(
          points.map(([px1, py1]) => [px1 * scale, py1 * scale]),
          ROUTE_RADIUS * scale,
          scaleHops(hops.get(key), scale),
          HOP_RADIUS * scale,
        ),
      );
      const pred = byPath.get(link.from);
      if (pred && (pred.status === "done" || pred.status === "canceled"))
        line.classList.add("is-done");
      if (conflicts.has(key)) line.classList.add("is-violated");
      svg.appendChild(line);
      note(link.from, line);
      note(link.to, line);
    }
    // A hovered square lights its arrows and the squares at their other ends, as on the board.
    const squares = new Map<string, HTMLElement>();
    const highlight = (path: string, on: boolean): void => {
      for (const line of lines.get(path) ?? []) {
        line.classList.toggle("is-highlighted", on);
        if (on) svg.appendChild(line);
      }
      for (const link of placement.links) {
        const other = link.from === path ? link.to : link.to === path ? link.from : null;
        if (other !== null) squares.get(other)?.toggleClass("is-related", on);
      }
    };
    // The card's status stripe, thinner on a small square.
    canvas.style.setProperty(
      "--axonite-overview-stripe",
      `${Math.max(1, Math.min(3, SQUARE * scale * 0.15))}px`,
    );

    for (const task of tasks) {
      const { slot, row } = cellOf(task.path);
      const square = field.createDiv({ cls: "axonite-projects-overview-task" });
      square.style.left = px(x(slot));
      square.style.top = px(y(row));
      square.style.width = px(SQUARE);
      square.style.height = px(SQUARE);
      square.style.setProperty("--axonite-task-status-color", TASK_STATUS_COLORS[task.status]);
      square.addClass(`is-status-${task.status}`);
      for (const flag of task.flags) square.addClass(`is-${flag}`);
      squares.set(task.path, square);
      const tip = [task.trackerKey ? `${task.trackerKey} · ${task.title}` : task.title];
      const facts = [TASK_STATUS_LABELS[task.status]];
      if (task.estimate !== undefined) facts.push(`${formatEstimate(task.estimate)} SP`);
      tip.push(facts.join(" · "));
      setTooltip(square, tip.join("\n"), { delay: 200 });
      square.addEventListener("pointerenter", () => highlight(task.path, true));
      square.addEventListener("pointerleave", () => highlight(task.path, false));
      square.addEventListener("click", () => options.open(task));
    }
  };

  // Drawn anew at every size: the scale is the box's.
  let frame = 0;
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(draw);
  });
  observer.observe(box);
  draw();
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
  };
}

/** A route's hops (stretches along its runs) at `scale`. */
function scaleHops(hops: RouteHops | undefined, scale: number): RouteHops | undefined {
  if (!hops) return undefined;
  const out: RouteHops = new Map();
  for (const [index, spans] of hops) {
    out.set(
      index,
      spans.map(([a, b]) => [a * scale, b * scale]),
    );
  }
  return out;
}
