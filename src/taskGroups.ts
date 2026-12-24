import { cellKey, StreamTask, TaskCell, TaskPlacement } from "@/tasks";

/**
 * **Visual groups** of a stream's tasks (`group` frontmatter, a name only): the boards
 * keep a group's tasks together (`gatherGroups` in `tasks.ts`) and draw a cloud behind
 * them — the union of their cells, rounded — with the name at its top-left corner. The
 * cloud follows the cells, not a box round them, so it never covers a task of another
 * group. Pure geometry here; the drawing is {@link drawGroupClouds}.
 */

/** One piece of a group's cloud: cells joined side by side. */
export interface GroupCloud {
  group: string;
  /** The cells the cloud covers: the group's tasks' and the empty ones bridging them. */
  cells: TaskCell[];
  /** Where the name goes (the top-left task's cell); only on the group's largest piece. */
  label?: TaskCell;
}

/** The colours groups are told apart by (red is left to the conflicts). */
const GROUP_COLORS = [
  "var(--color-blue)",
  "var(--color-purple)",
  "var(--color-cyan)",
  "var(--color-orange)",
  "var(--color-pink)",
  "var(--color-green)",
  "var(--color-yellow)",
];

/** The colour a group's name asks for, an index into {@link GROUP_COLORS}. */
function preferredColor(group: string): number {
  // FNV-1a: close names spread over the colours.
  let hash = 0x811c9dc5;
  for (const char of group) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  return hash % GROUP_COLORS.length;
}

/** The groups' colours, by name. */
export type GroupColors = ReadonlyMap<string, string>;

/**
 * The colours of the groups the tasks are in, all different while there are enough of
 * them: a group takes the colour its name asks for, and when another one (earlier by
 * name) has it — the next least used one. Taken over **every** task of a stream, not the
 * shown ones, so a group looks the same on each board whatever its filter hides.
 */
export function groupColors(tasks: readonly StreamTask[]): GroupColors {
  const used = GROUP_COLORS.map(() => 0);
  const out = new Map<string, string>();
  const take = (name: string, index: number): void => {
    used[index]++;
    out.set(name, GROUP_COLORS[index]);
  };
  const names = groupNames(tasks);
  // First the names whose colour is free, so a clash moves as few groups as it can.
  for (const name of names) {
    const index = preferredColor(name);
    if (used[index] === 0) take(name, index);
  }
  for (const name of names) {
    if (out.has(name)) continue;
    const from = preferredColor(name);
    let best = from;
    for (let step = 1; step < GROUP_COLORS.length; step++) {
      const index = (from + step) % GROUP_COLORS.length;
      if (used[index] < used[best]) best = index;
    }
    take(name, best);
  }
  return out;
}

/** The names of the groups the tasks are in, sorted. */
export function groupNames(tasks: readonly StreamTask[]): string[] {
  return [...new Set(tasks.flatMap((task) => task.group ?? []))].sort((a, b) => a.localeCompare(b));
}

/**
 * The clouds of the groups on `placement`: per group, its tasks' cells plus the empty
 * cells between two of them in a row or a column (a gap no other task stands in), split
 * into pieces of cells joined side by side.
 */
export function groupClouds(
  tasks: readonly StreamTask[],
  placement: Pick<TaskPlacement, "slotOf" | "rowOf" | "cells">,
): GroupCloud[] {
  const members = new Map<string, TaskCell[]>();
  for (const task of tasks) {
    if (task.group === undefined) continue;
    const slot = placement.slotOf.get(task.path);
    if (slot === undefined) continue;
    const list = members.get(task.group) ?? [];
    list.push({ slot, row: placement.rowOf.get(task.path) ?? 0 });
    members.set(task.group, list);
  }
  const out: GroupCloud[] = [];
  for (const [group, cells] of [...members].sort(([a], [b]) => a.localeCompare(b))) {
    const own = new Set(cells.map((cell) => cellKey(cell.slot, cell.row)));
    const covered = new Map(cells.map((cell) => [cellKey(cell.slot, cell.row), cell]));
    const bridge = (line: TaskCell[], along: "slot" | "row"): void => {
      line.sort((a, b) => a[along] - b[along]);
      for (let i = 0; i + 1 < line.length; i++) {
        const gap: TaskCell[] = [];
        for (let at = line[i][along] + 1; at < line[i + 1][along]; at++) {
          gap.push(
            along === "slot" ? { slot: at, row: line[i].row } : { slot: line[i].slot, row: at },
          );
        }
        if (gap.some((cell) => placement.cells.has(cellKey(cell.slot, cell.row)))) continue;
        for (const cell of gap) covered.set(cellKey(cell.slot, cell.row), cell);
      }
    };
    const byRow = new Map<number, TaskCell[]>();
    const bySlot = new Map<number, TaskCell[]>();
    for (const cell of cells) {
      byRow.set(cell.row, [...(byRow.get(cell.row) ?? []), cell]);
      bySlot.set(cell.slot, [...(bySlot.get(cell.slot) ?? []), cell]);
    }
    for (const line of byRow.values()) bridge(line, "slot");
    for (const line of bySlot.values()) bridge(line, "row");

    // Pieces: cells joined side by side.
    const pieces: TaskCell[][] = [];
    const seen = new Set<string>();
    for (const [key, start] of covered) {
      if (seen.has(key)) continue;
      seen.add(key);
      const piece: TaskCell[] = [];
      const stack = [start];
      while (stack.length > 0) {
        const cell = stack.pop() as TaskCell;
        piece.push(cell);
        for (const [ds, dr] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const next = cellKey(cell.slot + ds, cell.row + dr);
          const neighbour = covered.get(next);
          if (neighbour && !seen.has(next)) {
            seen.add(next);
            stack.push(neighbour);
          }
        }
      }
      pieces.push(piece);
    }
    const tasksIn = (piece: TaskCell[]): TaskCell[] =>
      piece.filter((cell) => own.has(cellKey(cell.slot, cell.row)));
    const largest = pieces.reduce((best, piece) =>
      tasksIn(piece).length > tasksIn(best).length ? piece : best,
    );
    for (const piece of pieces) {
      const cloud: GroupCloud = { group, cells: piece };
      if (piece === largest) {
        cloud.label = tasksIn(piece).sort((a, b) => a.row - b.row || a.slot - b.slot)[0];
      }
      out.push(cloud);
    }
  }
  return out;
}

/** Where a cell stands, in the drawing's units. */
export interface CloudBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CloudGeometry {
  /** A cell's box. */
  box: (cell: TaskCell) => CloudBox;
  /** How far the cloud reaches past a cell's sides (under half the columns' gap). */
  padX: number;
  /** How far it reaches above a cell — the room for the name — and below it. */
  padTop: number;
  padBottom: number;
  /** The corners' radius. */
  radius: number;
  /** The name's size, px; 0 — no name. */
  labelSize: number;
}

/**
 * The vertical padding of a cloud and its name's size for a gap of `gapY` between two
 * rows: the same above and below the cards — half the gap, a hairline left between two
 * clouds of neighbouring rows — the name standing in the top one. No name in a gap too
 * tight for one.
 */
export function cloudPads(gapY: number): Pick<CloudGeometry, "padTop" | "padBottom" | "labelSize"> {
  const pad = Math.max(1, (gapY - 2) / 2);
  return { padTop: pad, padBottom: pad, labelSize: pad >= 12 ? Math.min(10, pad - 4) : 0 };
}

/**
 * The gap a board leaves between its rows while it has groups: a cloud's padding above
 * and below its cards — {@link GROUPED_CLOUD_PAD}, the name's room above — twice, and a
 * hairline.
 */
export const GROUPED_ROW_GAP = 30;

/** A cloud's padding on every side on a board with groups (see {@link cloudPads}). */
export const GROUPED_CLOUD_PAD = (GROUPED_ROW_GAP - 2) / 2;

type Point = [number, number];

/**
 * The outline of a cloud's cells as closed loops of corners (clockwise on screen; a hole
 * the other way round): the union of the cells' boxes grown by the padding, of the
 * gaps between two neighbouring cells — at the padded size, so the shape has no waist —
 * and of the crossing of the gaps inside a 2 × 2 block. Straight runs carry no corners.
 */
export function cloudOutline(cells: readonly TaskCell[], geometry: CloudGeometry): Point[][] {
  if (cells.length === 0) return [];
  const keys = new Set(cells.map((cell) => cellKey(cell.slot, cell.row)));
  const has = (slot: number, row: number): boolean => keys.has(cellKey(slot, row));
  const slot0 = Math.min(...cells.map((cell) => cell.slot));
  const row0 = Math.min(...cells.map((cell) => cell.row));
  const slots = Math.max(...cells.map((cell) => cell.slot)) - slot0 + 1;
  const rows = Math.max(...cells.map((cell) => cell.row)) - row0 + 1;
  // The fine grid's lines: each column's padded sides (a gap between them), each row's.
  const lines = (
    count: number,
    span: (i: number) => [number, number],
    before: number,
    after: number,
  ): number[] => {
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      const [start, end] = span(i);
      out.push(start - before, end + after);
    }
    // Padding wider than half a gap would cross it: both sides meet in its middle.
    for (let i = 1; i + 1 < out.length; i += 2) {
      if (out[i] > out[i + 1]) out[i] = out[i + 1] = (out[i] + out[i + 1]) / 2;
    }
    return out;
  };
  const fx = lines(
    slots,
    (i) => {
      const box = geometry.box({ slot: slot0 + i, row: row0 });
      return [box.left, box.right];
    },
    geometry.padX,
    geometry.padX,
  );
  const fy = lines(
    rows,
    (i) => {
      const box = geometry.box({ slot: slot0, row: row0 + i });
      return [box.top, box.bottom];
    },
    geometry.padTop,
    geometry.padBottom,
  );
  // A fine cell (i, j): a task's cell at even indices, a gap at odd ones.
  const covered = (i: number, j: number): boolean => {
    if (i < 0 || j < 0 || i > 2 * slots - 2 || j > 2 * rows - 2) return false;
    const c = slot0 + Math.floor(i / 2);
    const r = row0 + Math.floor(j / 2);
    const gapX = i % 2 === 1;
    const gapY = j % 2 === 1;
    if (!gapX && !gapY) return has(c, r);
    if (gapX && !gapY) return has(c, r) && has(c + 1, r);
    if (!gapX && gapY) return has(c, r) && has(c, r + 1);
    return has(c, r) && has(c + 1, r) && has(c, r + 1) && has(c + 1, r + 1);
  };
  // The boundary's edges between lattice points, clockwise round each covered fine cell.
  const edges = new Map<string, Point[]>();
  const edge = (a: Point, b: Point): void => {
    const key = `${a[0]},${a[1]}`;
    edges.set(key, [...(edges.get(key) ?? []), b]);
  };
  for (let i = 0; i <= 2 * slots - 2; i++) {
    for (let j = 0; j <= 2 * rows - 2; j++) {
      if (!covered(i, j)) continue;
      if (!covered(i, j - 1)) edge([i, j], [i + 1, j]);
      if (!covered(i + 1, j)) edge([i + 1, j], [i + 1, j + 1]);
      if (!covered(i, j + 1)) edge([i + 1, j + 1], [i, j + 1]);
      if (!covered(i - 1, j)) edge([i, j + 1], [i, j]);
    }
  }
  const loops: Point[][] = [];
  for (const startKey of [...edges.keys()]) {
    while ((edges.get(startKey)?.length ?? 0) > 0) {
      const lattice: Point[] = [];
      let at = startKey.split(",").map(Number) as Point;
      for (;;) {
        const key = `${at[0]},${at[1]}`;
        const next = edges.get(key)?.shift();
        if (!next) break;
        lattice.push(at);
        at = next;
      }
      // Lattice points → coordinates; points on a straight run (or a zero-wide gap) dropped.
      const points: Point[] = [];
      for (const [i, j] of lattice) {
        const point: Point = [fx[i], fy[j]];
        const last = points[points.length - 1];
        if (!last || last[0] !== point[0] || last[1] !== point[1]) points.push(point);
      }
      let changed = true;
      while (changed && points.length > 2) {
        changed = false;
        for (let k = 0; k < points.length; k++) {
          const a = points[(k + points.length - 1) % points.length];
          const b = points[k];
          const c = points[(k + 1) % points.length];
          const straight = (a[0] === b[0] && b[0] === c[0]) || (a[1] === b[1] && b[1] === c[1]);
          const same = a[0] === b[0] && a[1] === b[1];
          if (straight || same) {
            points.splice(k, 1);
            changed = true;
            break;
          }
        }
      }
      if (points.length >= 4) loops.push(points);
    }
  }
  return loops;
}

/** A closed path through `loops` with every corner rounded to `radius` (less on a short side). */
export function roundedOutline(loops: readonly Point[][], radius: number): string {
  const k = 0.5523; // a cubic's handle for a quarter circle
  return loops
    .map((points) => {
      const n = points.length;
      const corners = points.map((b, index) => {
        const a = points[(index + n - 1) % n];
        const c = points[(index + 1) % n];
        const r = Math.min(
          radius,
          Math.hypot(b[0] - a[0], b[1] - a[1]) / 2,
          Math.hypot(c[0] - b[0], c[1] - b[1]) / 2,
        );
        const toward = (from: Point, to: Point, d: number): Point => {
          const len = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
          return [from[0] + ((to[0] - from[0]) / len) * d, from[1] + ((to[1] - from[1]) / len) * d];
        };
        return {
          enter: toward(b, a, r),
          leave: toward(b, c, r),
          h1: toward(b, a, r * (1 - k)),
          h2: toward(b, c, r * (1 - k)),
        };
      });
      const f = (p: Point): string =>
        `${Math.round(p[0] * 100) / 100},${Math.round(p[1] * 100) / 100}`;
      let d = `M${f(corners[0].leave)}`;
      for (let index = 1; index <= n; index++) {
        const corner = corners[index % n];
        d += ` L${f(corner.enter)} C${f(corner.h1)} ${f(corner.h2)} ${f(corner.leave)}`;
      }
      return `${d} Z`;
    })
    .join(" ");
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** Removes what {@link drawGroupClouds} drew into `svg` (and its names' layer). */
export function clearGroupClouds(svg: SVGSVGElement, labels?: SVGSVGElement): void {
  for (const root of [svg, labels]) {
    if (!root) continue;
    for (const old of Array.from(root.querySelectorAll(":scope > .axonite-projects-group-layer"))) {
      old.remove();
    }
  }
}

/**
 * Draws `clouds` into `svg` (a layer under the cards): per piece, the outline of its
 * cells (see {@link cloudOutline}) with rounded corners, filled faintly in the group's
 * colour (`colors`, see {@link groupColors}); and the group's name inside the cloud's top padding over the top-left task —
 * into `labels` when given (a layer over the arrows, so none crosses a name), each with a
 * halo of the cloud's tint. Replaces what an earlier call drew.
 */
export function drawGroupClouds(
  svg: SVGSVGElement,
  clouds: readonly GroupCloud[],
  geometry: CloudGeometry,
  colors: GroupColors,
  labels?: SVGSVGElement,
): void {
  clearGroupClouds(svg, labels);
  if (clouds.length === 0) return;
  const colorOf = (group: string): string => colors.get(group) ?? GROUP_COLORS[0];
  const layer = document.createElementNS(SVG_NS, "g");
  layer.classList.add("axonite-projects-group-layer");
  svg.prepend(layer);

  for (const cloud of clouds) {
    const loops = cloudOutline(cloud.cells, geometry);
    if (loops.length === 0) continue;
    const path = document.createElementNS(SVG_NS, "path");
    path.classList.add("axonite-projects-group-cloud");
    path.setAttribute("d", roundedOutline(loops, geometry.radius));
    path.setAttribute("fill-rule", "evenodd");
    path.style.setProperty("--axonite-group-color", colorOf(cloud.group));
    layer.appendChild(path);
  }
  const size = geometry.labelSize;
  if (size <= 0) return;
  let names = layer;
  if (labels) {
    names = document.createElementNS(SVG_NS, "g");
    names.classList.add("axonite-projects-group-layer");
    labels.appendChild(names);
  }
  for (const cloud of clouds) {
    if (!cloud.label) continue;
    const box = geometry.box(cloud.label);
    const text = document.createElementNS(SVG_NS, "text");
    text.classList.add("axonite-projects-group-label");
    text.style.setProperty("--axonite-group-color", colorOf(cloud.group));
    text.style.fontSize = `${size}px`;
    // In the padding above the card, from its left side.
    text.setAttribute("x", String(box.left + 2));
    text.setAttribute("y", String(box.top - geometry.padTop / 2));
    text.textContent = cloud.group;
    names.appendChild(text);
  }
}
