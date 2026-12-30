/**
 * Automatic layout of the tasks board — the header's «Разложить автоматически».
 * A layered (Sugiyama-style) drawing on the board's grid:
 *
 * 1. Cycles (only a hand edit makes one) are broken: the links closing them are left
 *    out of the layout and stay conflicts, as the board draws them.
 * 2. Columns: each task stands right after its farthest predecessor (as the board puts
 *    it anyway), then a task with more successors than predecessors is pulled right up
 *    to its earliest successor, so its arrows get short. Many tasks waiting for the same
 *    ones and awaited by the same ones (`twinColumns`) take several columns side by side
 *    instead of a long one, what waits for them going after the last of these.
 * 3. A link spanning several columns gets a virtual task in each column it crosses: a
 *    step of the grid is kept empty there, so the arrow runs straight — the gap between
 *    two cards will do. The links past such twins' own columns share one step.
 * 4. The order within the columns: median sweeps down and up with adjacent swaps, the
 *    order with the fewest crossings kept (`src/taskOrder.ts`).
 * 5. Rows: every link as straight as it can be (long links weigh double), the order
 *    holding. Then every task goes to the middle of the tasks waiting for it, or of those
 *    it waits for — the ones in the nearest column (`centredOn`) —, what is in the way
 *    pushed on (`balance` in `src/taskBalance.ts`): the grid's steps are finer than a card.
 *    A part with visual groups gets its rows from `src/taskBlocks.ts` instead, which lays
 *    every group out as the one rectangle it is.
 *
 * The layout is the same wherever the cards stand now, so doing it again changes nothing.
 * One thing is taken over from the present board: the order of tasks that are alike — the
 * same links, the same group —, which is anyone's to choose (`arrangeTwins`).
 *
 * Tasks connected by links or by a visual group are a part; the parts are stacked top to
 * bottom, the largest first, an empty row apart, and no other row is left empty over the
 * whole width (`emptyRows`). Tasks linked to nothing are stacked vertically — the horizontal
 * is time — right under what their column holds (from the top in an empty one), each in the
 * leftmost column of a linked task of its tracker sprint (else the first), by sprint, status
 * (done first), then `created` — a task of a visual group in the leftmost column of its
 * group's linked tasks instead. Pure logic — the view stores what {@link autoLayoutPositions}
 * returns. `scripts/check-layout.mjs`, a part of `yarn build`, holds it to all this.
 */

import {
  type StreamTask,
  type TaskPlacement,
  type TaskPosition,
  type TaskStatus,
  compareSprints,
  gatherGroups,
  GROUP_SPACE,
  groupBlocks,
  placeTasks,
  ROW_PITCH,
} from "./tasks";
import { balance, centredOn, emptyRows, type Order, type Reach, type Segment } from "./taskBalance";
import { layoutBlocks } from "./taskBlocks";
import { orderLayers } from "./taskOrder";

/** Sweeps of the row straightening step (it stops earlier once nothing moves). */
const ROW_PASSES = 40;
/** Between two connected groups of tasks, in the grid's steps: an empty row. */
const GROUP_GAP = ROW_PITCH;
/** The weight of a segment of a long link (through virtual tasks) against a plain one. */
const LONG_LINK_WEIGHT = 2;

/** The order unlinked tasks are packed in: what is over goes first. */
const STATUS_ORDER: Record<TaskStatus, number> = {
  done: 0,
  review: 1,
  in_progress: 2,
  todo: 3,
  canceled: 4,
};

interface LayoutNode {
  id: string;
  layer: number;
  /** Seed for the order: never where the task stands now, or every run would find another one. */
  seed: number;
}

/**
 * The positions laying the `tasks` (the visible ones) out anew; stored positions of
 * other tasks are kept. Every task gets a row; a slot (pin) only where its column
 * differs from the one its dependencies give it, so the rest keep following them.
 */
export function autoLayoutPositions(
  tasks: readonly StreamTask[],
  positions: ReadonlyMap<string, TaskPosition>,
  current: TaskPlacement | null = null,
): Map<string, TaskPosition> {
  const cells = layoutCells(tasks, current);
  const next = new Map(positions);
  for (const task of tasks) next.set(task.path, { row: cells.get(task.path)?.row ?? 0 });
  // Pin where the board's own rule would put a task elsewhere; each pin may move the
  // unpinned tasks after it, so repeat until the board matches.
  for (let pass = 0; pass <= tasks.length; pass++) {
    const placement = placeTasks(tasks, next);
    let changed = false;
    for (const task of tasks) {
      const want = cells.get(task.path);
      if (!want || placement.slotOf.get(task.path) === want.slot) continue;
      next.set(task.path, { slot: want.slot, row: want.row });
      changed = true;
    }
    if (!changed) break;
  }
  return next;
}

/** Each task's cell (`slot`, `row`) in the new layout. */
export function layoutCells(
  tasks: readonly StreamTask[],
  current: TaskPlacement | null = null,
): Map<string, { slot: number; row: number }> {
  const byPath = new Map(tasks.map((task) => [task.path, task]));
  const order = [...tasks].sort(byCreated);
  const index = new Map(order.map((task, i) => [task.path, i]));

  // Links among the given tasks, deduplicated, `from` → `to` (`to` waits for `from`).
  const edges: Array<[string, string]> = [];
  const seen = new Set<string>();
  for (const task of order) {
    for (const pred of task.dependsOnPaths) {
      if (pred === task.path || !byPath.has(pred)) continue;
      const key = `${pred}\n${task.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([pred, task.path]);
    }
  }
  const acyclic = breakCycles(order, edges);

  const succ = new Map<string, string[]>();
  const pred = new Map<string, string[]>();
  for (const task of order) {
    succ.set(task.path, []);
    pred.set(task.path, []);
  }
  for (const [from, to] of acyclic) {
    succ.get(from)?.push(to);
    pred.get(to)?.push(from);
  }

  // Columns: the longest path from the sources, then pulled right towards successors.
  const topo = topologicalOrder(order, pred, succ);
  const twins = twinColumns(order, pred, succ, current);
  const layer = new Map<string, number>();
  for (const path of topo) {
    const before = (pred.get(path) ?? []).map((p) => layer.get(p) ?? 0);
    const first = before.length === 0 ? 0 : Math.max(...before) + 1;
    layer.set(path, first + (twins.get(path)?.column ?? 0));
  }
  for (const path of [...topo].reverse()) {
    const after = succ.get(path) ?? [];
    if (after.length === 0 || after.length <= (pred.get(path) ?? []).length) continue;
    const { column, columns } = twins.get(path) ?? { column: 0, columns: 1 };
    const limit = Math.min(...after.map((s) => layer.get(s) ?? 0)) - (columns - column);
    if (limit > (layer.get(path) ?? 0)) layer.set(path, limit);
  }

  const groupOf = (path: string): string | undefined => byPath.get(path)?.group;
  placeUnlinked(order, pred, succ, layer);

  // What is laid out together: tasks connected by links (the ones left out of the layout
  // included) or by a visual group.
  const together = [...edges];
  const firstOf = new Map<string, string>();
  for (const { path, group } of order) {
    if (group === undefined) continue;
    const first = firstOf.get(group);
    if (first === undefined) firstOf.set(group, path);
    else together.push([first, path]);
  }
  const parts = connectedParts(order, together);
  parts.sort((a, b) => b.length - a.length || (index.get(a[0]) ?? 0) - (index.get(b[0]) ?? 0));

  const out = new Map<string, { slot: number; row: number }>();
  let top = 0;
  /** The first step free in each column. */
  const columnEnd = new Map<number, number>();
  const take = (slot: number, end: number): void => {
    columnEnd.set(slot, Math.max(columnEnd.get(slot) ?? 0, end));
  };
  for (const part of parts) {
    if (part.length === 1) continue;
    const members = new Set(part);
    const links = acyclic.filter(([from]) => members.has(from));
    const nodes = part.map<LayoutNode>((path) => ({
      id: path,
      layer: layer.get(path) ?? 0,
      seed: index.get(path) ?? 0,
    }));
    const grouped = part.some((path) => groupOf(path) !== undefined);
    const cells = layoutPart(nodes, links, twins, !grouped);
    if (grouped) {
      const rows = layoutBlocks(cells, links, groupOf);
      for (const [path, cell] of cells) cell.row = rows.get(path) ?? 0;
    }
    let bottom = 0;
    for (const [path, { slot, row }] of cells) {
      out.set(path, { slot, row: top + row });
      take(slot, top + row + ROW_PITCH);
      bottom = Math.max(bottom, row + ROW_PITCH);
    }
    // A visual group takes the columns it only spans too.
    for (const { first, last, top: from, height } of groupBlocks(cells, groupOf).values()) {
      for (let slot = first; slot <= last; slot++) take(slot, top + from + height);
    }
    top += bottom + GROUP_GAP;
  }

  arrangeTwins(out, twins);

  // The tasks by themselves: right under what their column holds, an empty row apart.
  const alone = parts
    .filter((part) => part.length === 1)
    .map(([path]) => byPath.get(path))
    .filter((task): task is StreamTask => task !== undefined)
    .sort(byLooseness);
  const nextRow = new Map<number, number>();
  for (const { path, group } of alone) {
    const slot = layer.get(path) ?? 0;
    const taken = columnEnd.get(slot);
    const row = nextRow.get(slot) ?? (taken === undefined ? 0 : taken + GROUP_GAP);
    const space = group === undefined ? 0 : GROUP_SPACE;
    out.set(path, { slot, row: row + (row > 0 ? space : 0) });
    nextRow.set(slot, row + ROW_PITCH + 2 * space);
  }
  // Every group stands in its rectangle by now: this holds the layout to it.
  return gatherGroups(out, groupOf);
}

/**
 * The columns of the tasks linked to nothing (into `layer`): the horizontal is time, so each
 * goes to the leftmost column holding a linked task of its tracker sprint, else the first
 * one; a task of a visual group — to the leftmost column of the group's linked tasks, else
 * the one the group's first task takes.
 */
function placeUnlinked(
  order: readonly StreamTask[],
  pred: ReadonlyMap<string, string[]>,
  succ: ReadonlyMap<string, string[]>,
  layer: Map<string, number>,
): void {
  const sprintColumn = new Map<string, number>();
  const groupColumn = new Map<string, number>();
  const unlinked: StreamTask[] = [];
  const least = (columns: Map<string, number>, key: string | null, column: number): void => {
    if (key !== null) columns.set(key, Math.min(columns.get(key) ?? Infinity, column));
  };
  for (const task of order) {
    if ((pred.get(task.path) ?? []).length + (succ.get(task.path) ?? []).length === 0) {
      unlinked.push(task);
      continue;
    }
    const column = layer.get(task.path) ?? 0;
    least(sprintColumn, sprintKey(task), column);
    least(groupColumn, task.group ?? null, column);
  }
  for (const task of unlinked.sort(byLooseness)) {
    const key = sprintKey(task);
    const own = task.group === undefined ? undefined : groupColumn.get(task.group);
    const column = own ?? (key === null ? 0 : (sprintColumn.get(key) ?? 0));
    if (task.group !== undefined && own === undefined) groupColumn.set(task.group, column);
    layer.set(task.path, column);
  }
}

/**
 * The {@link Reach} of the segments of a connected group: of the whole link a segment is a
 * part of — the shortest one where several share it —, so a virtual task beside a card
 * counts as far as the task the link leads to.
 */
function reachOfSegments(
  segments: readonly Segment[],
  up: ReadonlyMap<string, Segment[]>,
  down: ReadonlyMap<string, Segment[]>,
): Reach {
  const left = (id: string): number =>
    isVirtual(id) ? 1 + Math.min(...(up.get(id) ?? []).map(({ from }) => left(from))) : 0;
  const right = (id: string): number =>
    isVirtual(id) ? 1 + Math.min(...(down.get(id) ?? []).map(({ to }) => right(to))) : 0;
  const spans = new Map<string, number>();
  for (const { from, to } of segments) spans.set(`${from}\n${to}`, left(from) + 1 + right(to));
  return (a, b) => spans.get(`${a}\n${b}`) ?? spans.get(`${b}\n${a}`) ?? 1;
}

/** A task's place among its twins: tasks with the very same links (see {@link twinColumns}). */
interface TwinPlace {
  /** Which twins, any key. */
  block: string;
  /** Its column among those the twins take, from 0, and how many they take. */
  column: number;
  columns: number;
  /** Its place from the first column's top to the last one's bottom. */
  index: number;
}

/** This many twins still stand in one column. */
const TWINS_IN_COLUMN = 5;

/**
 * Tasks of one visual group (or of none) that wait for the same tasks and are awaited by
 * the same ones are one step of the work, whichever goes first; more than
 * {@link TWINS_IN_COLUMN} of them are cut into columns, at most two cards higher than there
 * are columns: 6–8 tasks — two, 9–15 — three, 16–24 — four. Time goes to the right, so the
 * columns are filled by sprint, then by status (done first), and by the places the tasks
 * have now, column by column. Fewer of them keep the order they have now: it is all of a
 * present layout that a new one takes over. Tasks linked to nothing are not twins.
 */
function twinColumns(
  order: readonly StreamTask[],
  pred: ReadonlyMap<string, string[]>,
  succ: ReadonlyMap<string, string[]>,
  current: TaskPlacement | null,
): Map<string, TwinPlace> {
  const blocks = new Map<string, StreamTask[]>();
  for (const task of order) {
    const before = [...(pred.get(task.path) ?? [])].sort();
    const after = [...(succ.get(task.path) ?? [])].sort();
    if (before.length + after.length === 0) continue;
    const key = JSON.stringify([task.group ?? null, before, after]);
    blocks.set(key, [...(blocks.get(key) ?? []), task]);
  }
  const slotOf = (task: StreamTask): number => current?.slotOf.get(task.path) ?? 0;
  const rowOf = (task: StreamTask): number => current?.rowOf.get(task.path) ?? 0;
  const out = new Map<string, TwinPlace>();
  const byPlace = (a: StreamTask, b: StreamTask): number =>
    slotOf(a) - slotOf(b) || rowOf(a) - rowOf(b) || byCreated(a, b);
  for (const [block, tasks] of blocks) {
    let columns = 1;
    if (tasks.length > TWINS_IN_COLUMN) {
      while (tasks.length > columns * (columns + 2)) columns++;
      tasks.sort(
        (a, b) =>
          compareLooseSprints(a, b) ||
          STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
          byPlace(a, b),
      );
    } else tasks.sort(byPlace);
    // Only the last column may be shorter: the others' gaps are level, for the arrows past.
    const height = Math.ceil(tasks.length / columns);
    tasks.forEach((task, i) => {
      out.set(task.path, { block, column: Math.floor(i / height), columns, index: i });
    });
  }
  return out;
}

/**
 * Puts the twins of each column in their own order, in the places found for them: they have
 * the very same links, so that changes nothing else — and a layout done again stays as it is.
 */
function arrangeTwins(
  cells: Map<string, { slot: number; row: number }>,
  twins: ReadonlyMap<string, TwinPlace>,
): void {
  const columns = new Map<string, { path: string; index: number }[]>();
  for (const path of cells.keys()) {
    const twin = twins.get(path);
    if (!twin) continue;
    const key = `${twin.column}\n${twin.block}`;
    columns.set(key, [...(columns.get(key) ?? []), { path, index: twin.index }]);
  }
  for (const tasks of columns.values()) {
    const places = tasks.map(({ path }) => cells.get(path) ?? { slot: 0, row: 0 });
    places.sort((a, b) => a.row - b.row);
    tasks.sort((a, b) => a.index - b.index);
    tasks.forEach(({ path }, i) => cells.set(path, places[i]));
  }
}

/** The order of the layers for {@link balance}, whose bodies are the layers' tasks one by one. */
function ordersOf(layers: readonly (readonly string[])[]): Order[] {
  const orders: Order[] = [];
  let first = 0;
  for (const layer of layers) {
    for (let i = 1; i < layer.length; i++) {
      orders.push({ above: first + i - 1, below: first + i, apart: apart(layer[i - 1], layer[i]) });
    }
    first += layer.length;
  }
  return orders;
}

/** Virtual tasks (of long links) have ids no vault path has. */
function isVirtual(id: string): boolean {
  return id.startsWith("\0");
}

/**
 * How far below `a` the one right under it stands at least, in steps: a card and its gap
 * between two cards. A virtual task's row is that of a card its arrow would run straight
 * from, and the arrow takes the one step in the middle of that — so it fits the gap
 * between two cards.
 */
function apart(a: string, b: string): number {
  const half = (id: string): number => (isVirtual(id) ? 0 : ROW_PITCH / 2);
  return Math.max(1, half(a) + half(b));
}

/** The steps a task at `row` takes — a card and its gap, or a long link's arrow. */
function extent(id: string, row: number): [number, number] {
  if (!isVirtual(id)) return [row, row + ROW_PITCH];
  const middle = row + ROW_PITCH / 2 - 1;
  return [middle, middle + 1];
}

function sprintKey(task: StreamTask | undefined): string | null {
  const sprint = task?.trackerSprint;
  return sprint ? sprint.id || sprint.name : null;
}

/** Unlinked tasks by sprint: the earlier first, those in none last. */
function compareLooseSprints(a: StreamTask, b: StreamTask): number {
  if (a.trackerSprint && b.trackerSprint) return compareSprints(a.trackerSprint, b.trackerSprint);
  return (a.trackerSprint ? 0 : 1) - (b.trackerSprint ? 0 : 1);
}

/** The order the unlinked tasks are packed in. */
function byLooseness(a: StreamTask, b: StreamTask): number {
  return (
    compareLooseSprints(a, b) ||
    (a.group ?? "").localeCompare(b.group ?? "") ||
    STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
    byCreated(a, b)
  );
}

function byCreated(a: StreamTask, b: StreamTask): number {
  return (
    a.created.localeCompare(b.created) ||
    a.title.localeCompare(b.title) ||
    a.path.localeCompare(b.path)
  );
}

/** The links without those closing a cycle (back edges of a depth-first walk). */
function breakCycles(
  order: readonly StreamTask[],
  edges: ReadonlyArray<[string, string]>,
): Array<[string, string]> {
  const out = new Map<string, string[]>();
  for (const [from, to] of edges) {
    const list = out.get(from) ?? [];
    list.push(to);
    out.set(from, list);
  }
  const state = new Map<string, 1 | 2>(); // 1 — on the stack, 2 — done
  const back = new Set<string>();
  for (const root of order) {
    if (state.has(root.path)) continue;
    const stack: Array<{ path: string; next: number }> = [{ path: root.path, next: 0 }];
    state.set(root.path, 1);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const targets = out.get(frame.path) ?? [];
      if (frame.next >= targets.length) {
        state.set(frame.path, 2);
        stack.pop();
        continue;
      }
      const to = targets[frame.next++];
      const mark = state.get(to);
      if (mark === 1) back.add(`${frame.path}\n${to}`);
      else if (mark === undefined) {
        state.set(to, 1);
        stack.push({ path: to, next: 0 });
      }
    }
  }
  return edges.filter(([from, to]) => !back.has(`${from}\n${to}`));
}

function topologicalOrder(
  order: readonly StreamTask[],
  pred: ReadonlyMap<string, string[]>,
  succ: ReadonlyMap<string, string[]>,
): string[] {
  const indegree = new Map(order.map((task) => [task.path, pred.get(task.path)?.length ?? 0]));
  const queue = order.filter((task) => indegree.get(task.path) === 0).map((task) => task.path);
  for (let i = 0; i < queue.length; i++) {
    for (const next of succ.get(queue[i]) ?? []) {
      const left = (indegree.get(next) ?? 0) - 1;
      indegree.set(next, left);
      if (left === 0) queue.push(next);
    }
  }
  return queue;
}

/** The tasks connected by the `edges`, each part in the order given. */
function connectedParts(
  order: readonly StreamTask[],
  edges: ReadonlyArray<[string, string]>,
): string[][] {
  const parent = new Map(order.map((task) => [task.path, task.path]));
  const find = (path: string): string => {
    let root = path;
    while (parent.get(root) !== root) root = parent.get(root) ?? root;
    parent.set(path, root);
    return root;
  };
  for (const [from, to] of edges) parent.set(find(from), find(to));
  const parts = new Map<string, string[]>();
  for (const { path } of order) {
    const root = find(path);
    const part = parts.get(root);
    if (part) part.push(path);
    else parts.set(root, [path]);
  }
  return [...parts.values()];
}

/**
 * Lays one connected part out: its cells, the rows from its top. `balanced` — with every task
 * put to the middle of its links; not worth it where the rows are only an order
 * (`layoutBlocks`).
 */
function layoutPart(
  nodes: LayoutNode[],
  edges: ReadonlyArray<[string, string]>,
  twins: ReadonlyMap<string, TwinPlace>,
  balanced: boolean,
): Map<string, { slot: number; row: number }> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const all = [...nodes];
  const segments: Segment[] = [];
  // Long links get a virtual task per column crossed; those past the columns of the twins
  // at one of their ends — one for all of them: they are drawn as one line there.
  let virtual = 0;
  const shared = new Map<string, LayoutNode>();
  const joined = new Set<string>();
  const join = (from: string, to: string, weight: number): void => {
    const key = `${from}\n${to}`;
    if (joined.has(key)) return;
    joined.add(key);
    segments.push({ from, to, weight });
  };
  /** The twins whose columns a link passes in column `l`, if any. */
  const passed = (a: LayoutNode, b: LayoutNode, l: number): string | null => {
    for (const { id, layer } of [a, b]) {
      const place = twins.get(id);
      if (!place) continue;
      const first = layer - place.column;
      if (l >= first && l < first + place.columns) return place.block;
    }
    return null;
  };
  for (const [from, to] of edges) {
    const a = byId.get(from);
    const b = byId.get(to);
    if (!a || !b) continue;
    let prev = a;
    const long = b.layer - a.layer > 1;
    for (let l = a.layer + 1; l < b.layer; l++) {
      const t = (l - a.layer) / (b.layer - a.layer);
      const block = passed(a, b, l);
      const key = block === null ? null : `${l}\n${block}`;
      let node = key === null ? undefined : shared.get(key);
      if (!node) {
        node = {
          id: `\0${virtual++}`,
          layer: l,
          seed: a.seed + (b.seed - a.seed) * t,
        };
        all.push(node);
        if (key !== null) shared.set(key, node);
      }
      join(prev.id, node.id, LONG_LINK_WEIGHT);
      prev = node;
    }
    join(prev.id, b.id, long ? LONG_LINK_WEIGHT : 1);
  }

  const layerCount = Math.max(0, ...all.map((node) => node.layer)) + 1;
  const layers: string[][] = Array.from({ length: layerCount }, () => []);
  for (const node of all) layers[node.layer].push(node.id);
  const seed = new Map(all.map((node) => [node.id, node.seed]));
  for (const layer of layers) layer.sort((a, b) => (seed.get(a) ?? 0) - (seed.get(b) ?? 0));

  const up = new Map<string, Segment[]>();
  const down = new Map<string, Segment[]>();
  for (const node of all) {
    up.set(node.id, []);
    down.set(node.id, []);
  }
  for (const segment of segments) {
    down.get(segment.from)?.push(segment);
    up.get(segment.to)?.push(segment);
  }

  const ordered = orderLayers(layers, up, down);
  // The arrows past the twins' columns go through the middle of each: the columns stand level.
  for (const [key, { id, layer }] of shared) {
    const block = key.slice(key.indexOf("\n") + 1);
    const rest = ordered[layer].filter((other) => other !== id);
    const own = rest.filter((other) => twins.get(other)?.block === block);
    if (own.length === 0) continue;
    rest.splice(rest.indexOf(own[Math.floor(own.length / 2)]), 0, id);
    ordered[layer] = rest;
  }
  const rows = assignRows(ordered, up, down);

  // Steps nobody (not even a virtual task) takes are dropped.
  const taken = [...rows]
    .map(([id, row]) => ({ id, row, extent: extent(id, row) }))
    .sort((a, b) => a.extent[0] - b.extent[0]);
  let end = 0;
  let shift = 0;
  for (const { id, row, extent: own } of taken) {
    shift += Math.max(0, own[0] - end);
    end = Math.max(end, own[1]);
    rows.set(id, row - shift);
  }
  if (balanced) {
    const reach = reachOfSegments(segments, up, down);
    const skipped = (rowOf: (id: string) => number): number =>
      emptyRows(nodes.map(({ id }) => [rowOf(id), rowOf(id) + ROW_PITCH]));
    const most = skipped((id) => rows.get(id) ?? 0);
    balance(rows, segments, {
      bodies: ordered.flat().map((id) => ({ ids: [id] })),
      orders: ordersOf(ordered),
      middle: (id, others) => centredOn(id, others, () => undefined, reach),
      // Not at the price of a row left empty all over.
      allowed: (rowOf) => skipped(rowOf) <= most,
    });
  }
  // From the first card on: an arrow running above it takes no room of its own.
  const top = Math.min(...nodes.map(({ id }) => rows.get(id) ?? 0));
  return new Map(
    nodes.map(({ id, layer }) => [id, { slot: layer, row: (rows.get(id) ?? 0) - top }]),
  );
}

// --- Rows ---------------------------------------------------------------------------

/**
 * Rows for the ordered layers: strictly growing down each layer, every link as
 * straight as it can be (the weighted vertical run of the links minimal), the rows a
 * layer needs being taken freely — space is cheaper than a bend. Sweeps down and up the
 * layers; each lays one layer out against its neighbours' rows exactly (isotonic
 * regression: blocks of tasks that would cross are pooled at their weighted median),
 * so a task moves together with the ones it pushes. The best rows seen are kept.
 */
function assignRows(
  layers: string[][],
  up: ReadonlyMap<string, Segment[]>,
  down: ReadonlyMap<string, Segment[]>,
): Map<string, number> {
  const row = new Map<string, number>();
  // How far below the layer's first task each one stands at least.
  const offset = new Map<string, number>();
  for (const layer of layers) {
    let at = 0;
    layer.forEach((id, i) => {
      if (i > 0) at += apart(layer[i - 1], id);
      offset.set(id, at);
      row.set(id, at);
    });
  }
  const total = (): number => {
    let sum = 0;
    for (const segments of down.values()) {
      for (const segment of segments) {
        sum += segment.weight * Math.abs((row.get(segment.from) ?? 0) - (row.get(segment.to) ?? 0));
      }
    }
    return sum;
  };
  let best = new Map(row);
  let bestCost = total();
  const order = [...layers.map((_, l) => l), ...layers.map((_, l) => layers.length - 1 - l)];
  for (let pass = 0; pass < ROW_PASSES && bestCost > 0; pass++) {
    let moved = false;
    for (const l of order) {
      const layer = layers[l];
      const points = layer.map((id) => {
        const i = offset.get(id) ?? 0;
        // In the shifted space s = row − offset the order is just "non-decreasing".
        const near: Array<[number, number]> = [
          ...(up.get(id) ?? []).map((g): [number, number] => [
            (row.get(g.from) ?? 0) - i,
            g.weight,
          ]),
          ...(down.get(id) ?? []).map((g): [number, number] => [
            (row.get(g.to) ?? 0) - i,
            g.weight,
          ]),
        ];
        return near.length > 0 ? near : [[(row.get(id) ?? 0) - i, 1e-3] as [number, number]];
      });
      const shifted = isotonicMedians(points);
      layer.forEach((id, i) => {
        const next = Math.max(0, shifted[i]) + (offset.get(id) ?? 0);
        if (next !== row.get(id)) moved = true;
        row.set(id, next);
      });
    }
    const cost = total();
    if (cost < bestCost) {
      bestCost = cost;
      best = new Map(row);
    }
    if (!moved) break;
  }
  return best;
}

/**
 * The non-decreasing values minimising Σ wᵢ·|vᵢ − p| over each item's weighted points
 * (pool-adjacent-violators: a block's value is the weighted median of its points).
 */
function isotonicMedians(items: ReadonlyArray<ReadonlyArray<[number, number]>>): number[] {
  const blocks: Array<{ points: Array<[number, number]>; size: number; value: number }> = [];
  for (const points of items) {
    let block = { points: [...points], size: 1, value: weightedMedian(points) };
    while (blocks.length > 0 && blocks[blocks.length - 1].value > block.value) {
      const prev = blocks.pop();
      if (!prev) break;
      const merged = [...prev.points, ...block.points];
      block = { points: merged, size: prev.size + block.size, value: weightedMedian(merged) };
    }
    blocks.push(block);
  }
  return blocks.flatMap((block) => Array<number>(block.size).fill(block.value));
}

/** The lower weighted median of the points (value, weight). */
function weightedMedian(points: ReadonlyArray<[number, number]>): number {
  const sorted = [...points].sort((a, b) => a[0] - b[0]);
  const half = sorted.reduce((sum, [, w]) => sum + w, 0) / 2;
  let acc = 0;
  for (const [value, weight] of sorted) {
    acc += weight;
    if (acc >= half) return value;
  }
  return sorted.length > 0 ? sorted[sorted.length - 1][0] : 0;
}
