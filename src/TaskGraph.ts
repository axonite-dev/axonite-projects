import { setIcon, setTooltip } from "obsidian";
import {
  cellKey,
  formatEstimate,
  placeTasks,
  StreamTask,
  TASK_STATUS_COLORS,
  TASK_STATUS_ICONS,
  TASK_STATUS_LABELS,
  TaskLink,
  taskLinkKey,
  TaskPlacement,
  TaskPosition,
} from "@/tasks";
import { roundedPath, RouteEdge, RouteGrid, routeHops, routeLinks } from "@/taskRoutes";

/**
 * A read-only **graph of a stream's tasks** — compact cards on the tasks screen's grid
 * (`placeTasks`: a task right of what it waits for, the stored rows and pins kept) with
 * the `depends_on` arrows routed through the corridors between them, as on the board
 * (`routeLinks`, hops included). Reusable: the host gives the tasks and decorates each
 * card (marks, clicks, drag); the graph knows nothing of sprints or plans.
 *
 * The geometry is fixed (card size and gaps in px), so nothing is measured: the graph
 * is drawn once, in one pass, and scrolls in its own box when wider than it.
 */

/** A card's size and the gaps between the grid's cells, px. */
const CARD_WIDTH = 200;
const CARD_HEIGHT = 58;
const COLUMN_GAP = 48;
const ROW_GAP = 12;
/** Room around the grid for the router's side lanes. */
const PAD_X = 24;
const PAD_Y = 12;
const ROUTE_RADIUS = 10;
const HOP_RADIUS = 4;

export interface TaskGraphOptions {
  /** The stored positions (the tasks screen's `taskSlots` of the stream). */
  positions?: ReadonlyMap<string, TaskPosition>;
  /** A person's name by their note's path, for the assignee. */
  personName?: (path: string) => string | undefined;
  /** Called for every card once it is drawn: marks, handlers, drag. */
  decorate?: (card: HTMLElement, task: StreamTask) => void;
  /** Called for every arrow: `true` marks it (drawn in the warning colour). */
  markLink?: (link: TaskLink) => boolean;
}

let graphCount = 0;

/**
 * `placement` with the empty columns and rows squeezed out — the graph shows a subset
 * of the stream's tasks, and the stored pins and rows leave gaps where the rest stood.
 * The order is kept, so the conflicts stay what they were.
 */
function compact(placement: TaskPlacement): TaskPlacement {
  const usedSlots = [...new Set(placement.slotOf.values())].sort((a, b) => a - b);
  const usedRows = [...new Set(placement.rowOf.values())].sort((a, b) => a - b);
  const slotMap = new Map(usedSlots.map((slot, index) => [slot, index]));
  const rowMap = new Map(usedRows.map((row, index) => [row, index]));
  const slotOf = new Map<string, number>();
  const rowOf = new Map<string, number>();
  const cells = new Map<string, string>();
  for (const [path, slot] of placement.slotOf) {
    const s = slotMap.get(slot) ?? 0;
    const r = rowMap.get(placement.rowOf.get(path) ?? 0) ?? 0;
    slotOf.set(path, s);
    rowOf.set(path, r);
    cells.set(cellKey(s, r), path);
  }
  return {
    ...placement,
    slotOf,
    rowOf,
    cells,
    columnCount: usedSlots.length,
    rowCount: usedRows.length,
  };
}

/** Draws the graph of `tasks` into `parent`; returns the graph's scroll box. */
export function renderTaskGraph(
  parent: HTMLElement,
  tasks: readonly StreamTask[],
  options: TaskGraphOptions = {},
): HTMLElement {
  const scroll = parent.createDiv({ cls: "axonite-projects-graph" });
  if (tasks.length === 0) return scroll;
  const placement = compact(placeTasks(tasks, options.positions ?? new Map()));
  const x = (slot: number): number => PAD_X + slot * (CARD_WIDTH + COLUMN_GAP);
  const y = (row: number): number => PAD_Y + row * (CARD_HEIGHT + ROW_GAP);
  const width = x(placement.columnCount) - COLUMN_GAP + PAD_X;
  const height = y(placement.rowCount) - ROW_GAP + PAD_Y;
  const board = scroll.createDiv({ cls: "axonite-projects-graph-board" });
  board.style.width = `${width}px`;
  board.style.height = `${height}px`;

  // The arrows under the cards.
  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.classList.add("axonite-projects-graph-links");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const markerId = `axonite-graph-arrow-${++graphCount}`;
  const defs = document.createElementNS(svgNs, "defs");
  const marker = document.createElementNS(svgNs, "marker");
  marker.id = markerId;
  marker.setAttribute("viewBox", "0 0 8 8");
  marker.setAttribute("refX", "7");
  marker.setAttribute("refY", "4");
  marker.setAttribute("markerWidth", "7");
  marker.setAttribute("markerHeight", "7");
  marker.setAttribute("markerUnits", "userSpaceOnUse");
  marker.setAttribute("orient", "auto");
  const head = document.createElementNS(svgNs, "path");
  head.setAttribute("d", "M0,0.5 L7.5,4 L0,7.5 Z");
  marker.appendChild(head);
  defs.appendChild(marker);
  svg.appendChild(defs);
  board.appendChild(svg);

  const grid: RouteGrid = {
    columns: Array.from({ length: placement.columnCount }, (_, slot) => ({
      start: x(slot),
      end: x(slot) + CARD_WIDTH,
    })),
    rows: Array.from({ length: placement.rowCount }, (_, row) => ({
      start: y(row),
      end: y(row) + CARD_HEIGHT,
    })),
    occupied: new Set(placement.cells.keys()),
  };
  const edges: RouteEdge[] = placement.links.map((link) => {
    const fromCell = {
      slot: placement.slotOf.get(link.from) ?? 0,
      row: placement.rowOf.get(link.from) ?? 0,
    };
    const toCell = {
      slot: placement.slotOf.get(link.to) ?? 0,
      row: placement.rowOf.get(link.to) ?? 0,
    };
    return {
      id: taskLinkKey(link),
      from: link.from,
      to: link.to,
      fromCell,
      toCell,
      x1: x(fromCell.slot) + CARD_WIDTH,
      y1: y(fromCell.row) + CARD_HEIGHT / 2,
      x2: x(toCell.slot) - 1,
      y2: y(toCell.row) + CARD_HEIGHT / 2,
    };
  });
  const routes = edges.length > 0 ? routeLinks(grid, edges) : new Map();
  const hops = routeHops(routes, HOP_RADIUS, ROUTE_RADIUS + HOP_RADIUS + 1);
  const conflicts = new Set(placement.conflicts.map(taskLinkKey));
  const byPath = new Map(tasks.map((task) => [task.path, task]));
  for (const link of placement.links) {
    const key = taskLinkKey(link);
    const points = routes.get(key);
    if (!points) continue;
    const path = document.createElementNS(svgNs, "path");
    path.classList.add("axonite-projects-graph-link");
    path.setAttribute("marker-end", `url(#${markerId})`);
    path.setAttribute("d", roundedPath(points, ROUTE_RADIUS, hops.get(key), HOP_RADIUS));
    const pred = byPath.get(link.from);
    if (pred && (pred.status === "done" || pred.status === "canceled")) {
      path.classList.add("is-done");
    }
    if (conflicts.has(key)) path.classList.add("is-violated");
    if (options.markLink?.(link)) path.classList.add("is-marked");
    path.dataset.from = link.from;
    path.dataset.to = link.to;
    svg.appendChild(path);
  }

  const highlight = (taskPath: string, on: boolean): void => {
    for (const line of Array.from(svg.querySelectorAll("path.axonite-projects-graph-link"))) {
      const el = line as SVGPathElement;
      if (el.dataset.from !== taskPath && el.dataset.to !== taskPath) continue;
      el.classList.toggle("is-highlighted", on);
      if (on) svg.appendChild(el);
    }
  };

  for (const task of tasks) {
    const slot = placement.slotOf.get(task.path) ?? 0;
    const row = placement.rowOf.get(task.path) ?? 0;
    const card = board.createDiv({ cls: "axonite-projects-graph-card" });
    card.style.left = `${x(slot)}px`;
    card.style.top = `${y(row)}px`;
    card.style.width = `${CARD_WIDTH}px`;
    card.style.height = `${CARD_HEIGHT}px`;
    card.style.setProperty("--axonite-task-status-color", TASK_STATUS_COLORS[task.status]);
    card.addClass(`is-status-${task.status}`);
    card.dataset.path = task.path;

    const top = card.createDiv({ cls: "axonite-projects-graph-card-top" });
    const status = top.createSpan({ cls: "axonite-projects-graph-card-status" });
    setIcon(status, TASK_STATUS_ICONS[task.status]);
    status.style.color = TASK_STATUS_COLORS[task.status];
    setTooltip(status, TASK_STATUS_LABELS[task.status]);
    if (task.trackerKey) {
      top.createSpan({ cls: "axonite-projects-graph-card-key", text: task.trackerKey });
    }
    top.createSpan({ cls: "axonite-projects-graph-card-marks" });
    const estimate = top.createSpan({ cls: "axonite-projects-graph-card-estimate" });
    estimate.setText(task.estimate !== undefined ? formatEstimate(task.estimate) : "—");
    estimate.toggleClass("is-missing", task.estimate === undefined);
    const title = card.createDiv({ cls: "axonite-projects-graph-card-title", text: task.title });
    const assignee = task.assigneePath ? options.personName?.(task.assigneePath) : undefined;
    setTooltip(title, assignee ? `${task.title}\n${assignee}` : task.title, { delay: 400 });
    if (assignee) {
      card.createDiv({ cls: "axonite-projects-graph-card-assignee", text: assignee });
    }
    if (conflicts.size > 0 && placement.conflicts.some((l) => l.to === task.path)) {
      card.addClass("is-conflict");
    }
    card.addEventListener("pointerenter", () => highlight(task.path, true));
    card.addEventListener("pointerleave", () => highlight(task.path, false));
    options.decorate?.(card, task);
  }
  return scroll;
}

/** The place for a card's marks (icons after the key), as `renderTaskGraph` lays it out. */
export function taskGraphMarks(card: HTMLElement): HTMLElement {
  return card.querySelector<HTMLElement>(".axonite-projects-graph-card-marks") ?? card;
}
