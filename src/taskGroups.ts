import { StreamTask, TaskCell, TaskPlacement } from "@/tasks";

/**
 * **Visual groups** of a stream's tasks (`group` frontmatter, a name only): the boards
 * keep a group's tasks in one rectangle of cells nothing else stands in (`gatherGroups`
 * in `tasks.ts`) and draw a cloud behind it — the rectangle, its corners rounded — with
 * the name at its top-left corner. Pure geometry here; the drawing is
 * {@link drawGroupClouds}.
 */

/** A group's cloud: the rectangle of cells from `from` (top left) to `to` (bottom right). */
export interface GroupCloud {
  group: string;
  from: TaskCell;
  to: TaskCell;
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

/** The clouds of the groups on `placement`: per group, the rectangle round its tasks' cells. */
export function groupClouds(
  tasks: readonly StreamTask[],
  placement: Pick<TaskPlacement, "slotOf" | "rowOf">,
): GroupCloud[] {
  const clouds = new Map<string, GroupCloud>();
  for (const task of tasks) {
    if (task.group === undefined) continue;
    const slot = placement.slotOf.get(task.path);
    if (slot === undefined) continue;
    const row = placement.rowOf.get(task.path) ?? 0;
    const cloud = clouds.get(task.group);
    if (!cloud) {
      clouds.set(task.group, { group: task.group, from: { slot, row }, to: { slot, row } });
      continue;
    }
    cloud.from = { slot: Math.min(cloud.from.slot, slot), row: Math.min(cloud.from.row, row) };
    cloud.to = { slot: Math.max(cloud.to.slot, slot), row: Math.max(cloud.to.row, row) };
  }
  return [...clouds.values()].sort((a, b) => a.group.localeCompare(b.group));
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

/**
 * The room more a board of whole rows leaves between a group and what stands right above,
 * below or beside it, px, so the clouds never touch each other or other cards.
 */
export const GROUP_SPACE_PX = GROUPED_CLOUD_PAD;

/** The gap between the columns of a board with groups: as between two groups' rows. */
export const GROUPED_COLUMN_GAP = GROUPED_ROW_GAP + GROUP_SPACE_PX;

/**
 * How far down each row of a board of whole rows is shifted (the last number — the board's
 * end) for the groups to stand off: `space` more above every row that begins right under a
 * group, or begins a group right under something else.
 */
export function groupRowShifts(
  tasks: readonly StreamTask[],
  placement: Pick<TaskPlacement, "slotOf" | "rowOf" | "rowCount">,
  space = GROUP_SPACE_PX,
): number[] {
  const clouds = groupClouds(tasks, placement);
  const boxes: Pick<GroupCloud, "from" | "to">[] = [...clouds];
  for (const task of tasks) {
    const slot = placement.slotOf.get(task.path);
    if (task.group !== undefined || slot === undefined) continue;
    const cell = { slot, row: placement.rowOf.get(task.path) ?? 0 };
    boxes.push({ from: cell, to: cell });
  }
  const apart = new Set<number>();
  for (const { from, to } of clouds) {
    for (const box of boxes) {
      if (box.from.slot > to.slot || box.to.slot < from.slot) continue;
      if (box.from.row === to.row + 1) apart.add(box.from.row);
      if (box.to.row === from.row - 1) apart.add(from.row);
    }
  }
  const shifts: number[] = [];
  let shift = 0;
  for (let row = 0; row <= placement.rowCount; row++) {
    if (apart.has(row)) shift += space;
    shifts.push(shift);
  }
  return shifts;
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

/** The clouds' rectangles: the cells' boxes grown by the padding. */
export function cloudFrames(
  clouds: readonly GroupCloud[],
  { box, padX, padTop, padBottom }: Omit<CloudGeometry, "radius" | "labelSize">,
): CloudBox[] {
  return clouds.map(({ from, to }) => {
    const [first, last] = [box(from), box(to)];
    return {
      left: first.left - padX,
      top: first.top - padTop,
      right: last.right + padX,
      bottom: last.bottom + padBottom,
    };
  });
}

/**
 * Draws `clouds` into `svg` (a layer under the cards): per group, its rectangle grown by
 * the padding, with rounded corners, filled faintly in the group's colour (`colors`, see
 * {@link groupColors}); and the group's name inside the top padding at the left corner —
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

  const frames = cloudFrames(clouds, geometry);
  clouds.forEach((cloud, i) => {
    const { left, top, right, bottom } = frames[i];
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.classList.add("axonite-projects-group-cloud");
    rect.setAttribute("x", String(left));
    rect.setAttribute("y", String(top));
    rect.setAttribute("width", String(right - left));
    rect.setAttribute("height", String(bottom - top));
    rect.setAttribute("rx", String(geometry.radius));
    rect.style.setProperty("--axonite-group-color", colorOf(cloud.group));
    layer.appendChild(rect);
  });
  const size = geometry.labelSize;
  if (size <= 0) return;
  let names = layer;
  if (labels) {
    names = document.createElementNS(SVG_NS, "g");
    names.classList.add("axonite-projects-group-layer");
    labels.appendChild(names);
  }
  for (const cloud of clouds) {
    const box = geometry.box(cloud.from);
    const text = document.createElementNS(SVG_NS, "text");
    text.classList.add("axonite-projects-group-label");
    text.style.setProperty("--axonite-group-color", colorOf(cloud.group));
    text.style.fontSize = `${size}px`;
    // In the padding above the first row, from the first column's left side.
    text.setAttribute("x", String(box.left + 2));
    text.setAttribute("y", String(box.top - geometry.padTop / 2));
    text.textContent = cloud.group;
    names.appendChild(text);
  }
}
