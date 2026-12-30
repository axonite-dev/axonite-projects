import { renderTaskCard, taskCardMarks, type TaskCardOptions } from "@/TaskCard";
import {
  cellKey,
  gatherPlacement,
  placeTasks,
  StreamTask,
  TaskLink,
  taskLinkKey,
  TaskPlacement,
  TaskPosition,
  wholeRowPositions,
} from "@/tasks";
import {
  type CloudGeometry,
  cloudFrames,
  cloudPads,
  drawGroupClouds,
  GROUPED_CLOUD_PAD,
  type GroupColors,
  groupClouds,
  groupColors,
  groupRowShifts,
} from "@/taskGroups";
import { roundedPath, RouteEdge, RouteGrid, routeHops, routeLinks } from "@/taskRoutes";

/**
 * A **graph of a stream's tasks** — the tasks screen's cards (`TaskCard.ts`) on its grid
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
const CARD_HEIGHT = 76;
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
  /** The groups' colours, over the whole stream; by default — over the drawn tasks. */
  groupColors?: GroupColors;
  /** Called for every card once it is drawn: marks, handlers, drag. */
  decorate?: (card: HTMLElement, task: StreamTask) => void;
  /** Called for every arrow: `true` marks it (drawn in the warning colour). */
  markLink?: (link: TaskLink) => boolean;
  /** The card's handlers (the chips' clicks, «open»), per task; none — a read-only card. */
  card?: (task: StreamTask) => Partial<TaskCardOptions>;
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

/** Where a graph's cells stand on its board, px. */
export interface GraphGeometry {
  cardWidth: number;
  cardHeight: number;
  /** The gap between two rows, where no group asks for more (`groupRowShifts`). */
  rowGap: number;
  /** The left edge of a column. */
  x: (slot: number) => number;
  /** The top edge of a row. */
  y: (row: number) => number;
  width: number;
  height: number;
}

/** Draws the graph of `tasks` into `parent`; returns the graph's scroll box. */
export function renderTaskGraph(
  parent: HTMLElement,
  tasks: readonly StreamTask[],
  options: TaskGraphOptions = {},
): HTMLElement {
  const scroll = parent.createDiv({ cls: "axonite-projects-graph" });
  if (tasks.length === 0) return scroll;
  const placement = compact(
    gatherPlacement(
      placeTasks(tasks, wholeRowPositions(options.positions ?? new Map()), 1),
      tasks,
      1,
    ),
  );
  const x = (slot: number): number => PAD_X + slot * (CARD_WIDTH + COLUMN_GAP);
  const shifts = groupRowShifts(tasks, placement);
  const y = (row: number): number => PAD_Y + row * (CARD_HEIGHT + ROW_GAP) + (shifts[row] ?? 0);
  const board = scroll.createDiv({ cls: "axonite-projects-graph-board" });
  drawTaskGraph(
    board,
    tasks,
    placement,
    {
      cardWidth: CARD_WIDTH,
      cardHeight: CARD_HEIGHT,
      rowGap: ROW_GAP,
      x,
      y,
      width: x(placement.columnCount) - COLUMN_GAP + PAD_X,
      height: y(placement.rowCount) - ROW_GAP + PAD_Y,
    },
    options,
  );
  return scroll;
}

/**
 * Draws `tasks` laid out by `placement` onto `board` (sized to `geometry`): the arrows
 * routed through the corridors between the cells, then the cards. A marked arrow
 * (`markLink`) is drawn in the warning colour instead of a conflict's red.
 */
export function drawTaskGraph(
  board: HTMLElement,
  tasks: readonly StreamTask[],
  placement: TaskPlacement,
  geometry: GraphGeometry,
  options: TaskGraphOptions = {},
): void {
  const { cardWidth, cardHeight, rowGap, x, y, width, height } = geometry;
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

  // The groups' clouds under the arrows and the cards, their names over the arrows.
  const clouds = groupClouds(tasks, placement);
  const gapX = x(1) - x(0) - cardWidth;
  const cloudGeometry: CloudGeometry = {
    box: (cell) => ({
      left: x(cell.slot),
      top: y(cell.row),
      right: x(cell.slot) + cardWidth,
      bottom: y(cell.row) + cardHeight,
    }),
    padX: Math.min(GROUPED_CLOUD_PAD, gapX / 2 - 2),
    ...cloudPads(rowGap),
    radius: 10,
  };
  let names: SVGSVGElement | undefined;
  if (clouds.length > 0) {
    const layer = document.createElementNS(svgNs, "svg");
    names = document.createElementNS(svgNs, "svg");
    for (const el of [layer, names]) {
      el.classList.add("axonite-projects-group-svg");
      el.setAttribute("width", String(width));
      el.setAttribute("height", String(height));
    }
    board.appendChild(layer);
    drawGroupClouds(layer, clouds, cloudGeometry, options.groupColors ?? groupColors(tasks), names);
  }
  board.appendChild(svg);
  if (names) board.appendChild(names);

  const grid: RouteGrid = {
    columns: Array.from({ length: placement.columnCount }, (_, slot) => ({
      start: x(slot),
      end: x(slot) + cardWidth,
    })),
    rows: Array.from({ length: placement.rowCount }, (_, row) => ({
      start: y(row),
      end: y(row) + cardHeight,
    })),
    occupied: new Set(placement.cells.keys()),
    frames: cloudFrames(clouds, cloudGeometry),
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
      x1: x(fromCell.slot) + cardWidth,
      y1: y(fromCell.row) + cardHeight / 2,
      x2: x(toCell.slot) - 1,
      y2: y(toCell.row) + cardHeight / 2,
    };
  });
  const routes = routeLinks(grid, edges);
  const hops = routeHops(routes, HOP_RADIUS, ROUTE_RADIUS + HOP_RADIUS + 1);
  const conflicts = new Set(placement.conflicts.map(taskLinkKey));
  const byPath = new Map(tasks.map((task) => [task.path, task]));
  for (const link of placement.links) {
    const key = taskLinkKey(link);
    const points = routes.points.get(key);
    if (!points) continue;
    const path = document.createElementNS(svgNs, "path");
    path.classList.add("axonite-projects-graph-link");
    path.setAttribute("marker-end", `url(#${markerId})`);
    path.setAttribute("d", roundedPath(points, ROUTE_RADIUS, hops.get(key), HOP_RADIUS));
    const pred = byPath.get(link.from);
    if (pred && (pred.status === "done" || pred.status === "canceled")) {
      path.classList.add("is-done");
    }
    if (options.markLink?.(link)) path.classList.add("is-marked");
    else if (conflicts.has(key)) path.classList.add("is-violated");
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
    if (!placement.slotOf.has(task.path)) continue;
    const slot = placement.slotOf.get(task.path) ?? 0;
    const row = placement.rowOf.get(task.path) ?? 0;
    const cell = board.createDiv({ cls: "axonite-projects-graph-cell" });
    cell.style.left = `${x(slot)}px`;
    cell.style.top = `${y(row)}px`;
    cell.style.width = `${cardWidth}px`;
    cell.style.height = `${cardHeight}px`;
    const card = renderTaskCard(cell, task, {
      personName: (path) => (path ? (options.personName?.(path) ?? null) : null),
      marks: true,
      ...options.card?.(task),
    });
    card.addEventListener("pointerenter", () => highlight(task.path, true));
    card.addEventListener("pointerleave", () => highlight(task.path, false));
    options.decorate?.(card, task);
  }
}

/** The place for a card's marks (icons after the key), as `renderTaskGraph` lays it out. */
export function taskGraphMarks(card: HTMLElement): HTMLElement {
  return taskCardMarks(card);
}
