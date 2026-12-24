/**
 * Automatic layout of the tasks board — the header's «Разложить автоматически».
 * A layered (Sugiyama-style) drawing on the board's grid:
 *
 * 1. Cycles (only a hand edit makes one) are broken: the links closing them are left
 *    out of the layout and stay conflicts, as the board draws them.
 * 2. Columns: each task stands right after its farthest predecessor (as the board puts
 *    it anyway), then a task with more successors than predecessors is pulled right up
 *    to its earliest successor, so its arrows get short.
 * 3. A link spanning several columns gets a virtual task in each column it crosses; its
 *    cell is kept empty, so the arrow runs straight along a free row.
 * 4. The order within the columns: median sweeps down and up with adjacent swaps,
 *    seeded by the board's current rows, the order with the fewest crossings kept.
 * 5. Rows: every link as straight as it can be (long links weigh double), the order
 *    holding; rows are spent freely — space is cheaper than a bend.
 *
 * Connected groups of tasks are stacked top to bottom, the largest first, an empty row
 * apart. Tasks linked to nothing are stacked vertically — the horizontal is time —
 * right under what their column holds (from the top in an empty one), each in the
 * leftmost column of a linked task of its tracker sprint (else the first), by sprint,
 * status (done first), then `created` — a task of a visual group in the leftmost column
 * of its group's linked tasks instead. At the end every group's tasks are gathered into
 * one rectangle (`gatherGroups`), and what that moved away from its links is centred on them
 * again (`centreOnLinks`). Pure logic — the view stores what {@link autoLayoutPositions}
 * returns.
 */

import {
  type StreamTask,
  type TaskPlacement,
  type TaskPosition,
  type TaskStatus,
  compareSprints,
  gatherGroups,
  groupBlocks,
  placeTasks,
} from "./tasks";

/** Down + up median sweeps tried in the ordering step. */
const ORDER_SWEEPS = 24;
/** Sweeps of the row straightening step (it stops earlier once nothing moves). */
const ROW_PASSES = 40;
/** Sweeps centring the tasks on their links after the visual groups are gathered. */
const CENTRE_PASSES = 10;
/** Empty rows between two connected groups of tasks. */
const GROUP_GAP = 1;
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
  /** `null` for a virtual task of a long link. */
  task: StreamTask | null;
  layer: number;
  /** Seed for the order: the row it stands in now. */
  seed: number;
}

interface Segment {
  from: string;
  to: string;
  weight: number;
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
  const layer = new Map<string, number>();
  for (const path of topo) {
    const before = (pred.get(path) ?? []).map((p) => layer.get(p) ?? 0);
    layer.set(path, before.length === 0 ? 0 : Math.max(...before) + 1);
  }
  for (const path of [...topo].reverse()) {
    const after = succ.get(path) ?? [];
    if (after.length === 0 || after.length <= (pred.get(path) ?? []).length) continue;
    const limit = Math.min(...after.map((s) => layer.get(s) ?? 0)) - 1;
    if (limit > (layer.get(path) ?? 0)) layer.set(path, limit);
  }

  // Connected groups (by every link, the ones left out of the layout included).
  const groupOf = connectedGroups(order, edges);
  const groups = new Map<number, string[]>();
  for (const task of order) {
    const group = groupOf.get(task.path) ?? 0;
    const list = groups.get(group) ?? [];
    list.push(task.path);
    groups.set(group, list);
  }
  const linked = [...groups.values()].filter((group) => group.length > 1);
  const single = [...groups.values()].filter((group) => group.length === 1).map((g) => g[0]);
  const seedOf = (path: string): number =>
    current?.rowOf.get(path) ?? (index.get(path) ?? 0) * 0.001;
  linked.sort(
    (a, b) =>
      b.length - a.length ||
      Math.min(...a.map(seedOf)) - Math.min(...b.map(seedOf)) ||
      (index.get(a[0]) ?? 0) - (index.get(b[0]) ?? 0),
  );

  const out = new Map<string, { slot: number; row: number }>();
  let top = 0;
  /** The lowest row taken in each column (by a task or a long link's arrow). */
  const columnBottom = new Map<number, number>();
  for (const group of linked) {
    const members = new Set(group);
    const groupEdges = acyclic.filter(([from]) => members.has(from));
    const base = Math.min(...group.map((path) => layer.get(path) ?? 0));
    const nodes = group.map<LayoutNode>((path) => ({
      id: path,
      task: byPath.get(path) ?? null,
      layer: (layer.get(path) ?? 0) - base,
      seed: seedOf(path),
    }));
    const cells = layoutGroup(nodes, groupEdges);
    let bottom = 0;
    for (const [id, cell] of cells) {
      const row = cell.row + top;
      // A virtual task's cell is kept empty for its arrow, but the column is taken there.
      columnBottom.set(cell.slot, Math.max(columnBottom.get(cell.slot) ?? -1, row));
      bottom = Math.max(bottom, cell.row + 1);
      if (!isVirtual(id)) out.set(id, { slot: cell.slot, row });
    }
    top += bottom + GROUP_GAP;
  }

  // Unlinked tasks: each in the column of its sprint — the leftmost column holding a
  // linked task of the same sprint (the horizontal is time) — stacked right under what
  // that column holds (an empty row apart), from the top in an empty column.
  const sprintColumn = new Map<string, number>();
  for (const [path, cell] of out) {
    const key = sprintKey(byPath.get(path));
    if (key === null) continue;
    sprintColumn.set(key, Math.min(sprintColumn.get(key) ?? Infinity, cell.slot));
  }
  // A visual group's unlinked tasks join its linked ones: the leftmost column of those,
  // else the column the group's first unlinked task takes.
  const groupColumn = new Map<string, number>();
  for (const [path, cell] of out) {
    const group = byPath.get(path)?.group;
    if (group === undefined) continue;
    groupColumn.set(group, Math.min(groupColumn.get(group) ?? Infinity, cell.slot));
  }
  const loose = single
    .map((path) => byPath.get(path))
    .filter((task): task is StreamTask => task !== undefined)
    .sort(
      (a, b) =>
        compareLooseSprints(a, b) ||
        (a.group ?? "").localeCompare(b.group ?? "") ||
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
        byCreated(a, b),
    );
  const nextRow = new Map<number, number>();
  for (const task of loose) {
    const key = sprintKey(task);
    const own = task.group === undefined ? undefined : groupColumn.get(task.group);
    const slot = own ?? (key === null ? 0 : (sprintColumn.get(key) ?? 0));
    if (task.group !== undefined && own === undefined) groupColumn.set(task.group, slot);
    const taken = columnBottom.get(slot);
    const row = nextRow.get(slot) ?? (taken === undefined ? 0 : taken + 1 + GROUP_GAP);
    out.set(task.path, { slot, row });
    nextRow.set(slot, row + 1);
  }
  const groupName = (path: string): string | undefined => byPath.get(path)?.group;
  if (!order.some((task) => task.group !== undefined)) return out;
  return centreOnLinks(gatherGroups(out, groupName), groupName, pred, succ);
}

/**
 * The gathered cells with every task — a visual group's tasks of one column move as one
 * run — put on the row its links are the shortest from, at their middle when several are:
 * gathering moves tasks after the rows were straightened. Nothing changes its column or
 * its order there; the groups' rectangles stay put, a run staying within its own one and
 * a task of no group out of them all.
 */
function centreOnLinks(
  cells: ReadonlyMap<string, { slot: number; row: number }>,
  groupOf: (path: string) => string | undefined,
  pred: ReadonlyMap<string, string[]>,
  succ: ReadonlyMap<string, string[]>,
): Map<string, { slot: number; row: number }> {
  const row = new Map([...cells].map(([path, cell]) => [path, cell.row]));
  const rowOf = (path: string): number => row.get(path) ?? 0;
  const blocks = groupBlocks(cells, groupOf);

  const columns = new Map<number, { group?: string; paths: string[] }[]>();
  for (const path of [...cells.keys()].sort((a, b) => rowOf(a) - rowOf(b))) {
    const slot = cells.get(path)?.slot ?? 0;
    const column = columns.get(slot) ?? [];
    columns.set(slot, column);
    const group = groupOf(path);
    const last = column[column.length - 1];
    if (group !== undefined && last?.group === group) last.paths.push(path);
    else column.push({ group, paths: [path] });
  }

  for (let pass = 0; pass < CENTRE_PASSES; pass++) {
    let moved = false;
    for (const [slot, column] of columns) {
      const walls = [...blocks.values()].filter((b) => b.first <= slot && slot <= b.last);
      column.forEach(({ group, paths }, i) => {
        // Where the run's first task would stand for each link to be straight.
        const wants = paths.flatMap((path, at) =>
          [...(pred.get(path) ?? []), ...(succ.get(path) ?? [])].map((other) => rowOf(other) - at),
        );
        if (wants.length === 0) return;
        const at = rowOf(paths[0]);
        let from = 0;
        let to = Infinity;
        const block = group === undefined ? undefined : blocks.get(group);
        if (block) {
          from = block.top;
          to = block.top + block.height - paths.length;
        } else {
          const above = column[i - 1]?.paths;
          const below = column[i + 1]?.paths;
          if (above) from = rowOf(above[above.length - 1]) + 1;
          if (below) to = rowOf(below[0]) - 1;
          for (const wall of walls) {
            if (wall.top > at) to = Math.min(to, wall.top - 1);
            else from = Math.max(from, wall.top + wall.height);
          }
        }
        if (from > to) return;
        // The links' length is the same anywhere between the two middle ones.
        wants.sort((a, b) => a - b);
        const low = wants[Math.floor((wants.length - 1) / 2)];
        const high = wants[Math.floor(wants.length / 2)];
        const mean = Math.round(wants.reduce((sum, want) => sum + want, 0) / wants.length);
        const best = Math.min(Math.max(mean, low), high);
        const start = Math.min(Math.max(best, from), to);
        if (start === at) return;
        paths.forEach((path, offset) => row.set(path, start + offset));
        moved = true;
      });
    }
    if (!moved) break;
  }
  return new Map([...cells].map(([path, cell]) => [path, { ...cell, row: rowOf(path) }]));
}

/** Virtual tasks (of long links) have ids no vault path has. */
function isVirtual(id: string): boolean {
  return id.startsWith("\0");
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

function byCreated(a: StreamTask, b: StreamTask): number {
  return a.created.localeCompare(b.created) || a.title.localeCompare(b.title);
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

function connectedGroups(
  order: readonly StreamTask[],
  edges: ReadonlyArray<[string, string]>,
): Map<string, number> {
  const parent = new Map(order.map((task) => [task.path, task.path]));
  const find = (path: string): string => {
    let root = path;
    while (parent.get(root) !== root) root = parent.get(root) ?? root;
    parent.set(path, root);
    return root;
  };
  for (const [from, to] of edges) parent.set(find(from), find(to));
  const ids = new Map<string, number>();
  const out = new Map<string, number>();
  for (const task of order) {
    const root = find(task.path);
    if (!ids.has(root)) ids.set(root, ids.size);
    out.set(task.path, ids.get(root) ?? 0);
  }
  return out;
}

/** Lays one connected group out: cells relative to its top-left corner. */
function layoutGroup(
  nodes: LayoutNode[],
  edges: ReadonlyArray<[string, string]>,
): Map<string, { slot: number; row: number }> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const all = [...nodes];
  const segments: Segment[] = [];
  // Long links get a virtual task per column crossed.
  let virtual = 0;
  for (const [from, to] of edges) {
    const a = byId.get(from);
    const b = byId.get(to);
    if (!a || !b) continue;
    let prev = a;
    const long = b.layer - a.layer > 1;
    for (let l = a.layer + 1; l < b.layer; l++) {
      const t = (l - a.layer) / (b.layer - a.layer);
      const node: LayoutNode = {
        id: `\0${virtual++}`,
        task: null,
        layer: l,
        seed: a.seed + (b.seed - a.seed) * t,
      };
      all.push(node);
      segments.push({ from: prev.id, to: node.id, weight: LONG_LINK_WEIGHT });
      prev = node;
    }
    segments.push({ from: prev.id, to: b.id, weight: long ? LONG_LINK_WEIGHT : 1 });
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
  const rows = assignRows(ordered, up, down);

  const out = new Map<string, { slot: number; row: number }>();
  const shift = Math.min(0, ...[...rows.values()]);
  for (const node of all) {
    out.set(node.id, { slot: node.layer, row: (rows.get(node.id) ?? 0) - shift });
  }
  // Rows nobody (not even a virtual task) stands in are dropped.
  const used = [...new Set([...rows.values()].map((row) => row - shift))].sort((a, b) => a - b);
  const compact = new Map(used.map((row, i) => [row, i]));
  for (const cell of out.values()) cell.row = compact.get(cell.row) ?? cell.row;
  return out;
}

// --- Ordering -----------------------------------------------------------------------

function crossingsBetween(
  upper: readonly string[],
  lower: readonly string[],
  down: ReadonlyMap<string, Segment[]>,
): number {
  const position = new Map(lower.map((id, i) => [id, i]));
  const pairs: Array<[number, number]> = [];
  upper.forEach((id, i) => {
    for (const segment of down.get(id) ?? []) {
      const j = position.get(segment.to);
      if (j !== undefined) pairs.push([i, j]);
    }
  });
  let count = 0;
  for (let a = 0; a < pairs.length; a++) {
    for (let b = a + 1; b < pairs.length; b++) {
      const [i1, j1] = pairs[a];
      const [i2, j2] = pairs[b];
      if ((i1 - i2) * (j1 - j2) < 0) count++;
    }
  }
  return count;
}

function totalCrossings(layers: string[][], down: ReadonlyMap<string, Segment[]>): number {
  let count = 0;
  for (let l = 0; l + 1 < layers.length; l++) {
    count += crossingsBetween(layers[l], layers[l + 1], down);
  }
  return count;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Reorders `layer` by the median position of each node's neighbours in `fixed`. */
function sortByMedian(
  layer: string[],
  fixed: readonly string[],
  neighbours: (id: string) => string[],
): string[] {
  const position = new Map(fixed.map((id, i) => [id, i]));
  const keyed = layer.map((id, i) => {
    const near = neighbours(id)
      .map((other) => position.get(other))
      .filter((value): value is number => value !== undefined);
    return { id, i, key: near.length === 0 ? null : median(near) };
  });
  // Nodes without neighbours keep their place; the rest are sorted among the gaps.
  const movable = keyed.filter((entry) => entry.key !== null);
  movable.sort((a, b) => (a.key ?? 0) - (b.key ?? 0) || a.i - b.i);
  let next = 0;
  return keyed.map((entry) => (entry.key === null ? entry.id : movable[next++].id));
}

/** Swaps neighbours of a layer while that lowers the crossings with both adjacent layers. */
function transpose(layers: string[][], down: ReadonlyMap<string, Segment[]>): void {
  let improved = true;
  for (let guard = 0; improved && guard < 20; guard++) {
    improved = false;
    for (let l = 0; l < layers.length; l++) {
      const layer = layers[l];
      for (let i = 0; i + 1 < layer.length; i++) {
        const local = (): number =>
          (l > 0 ? crossingsBetween(layers[l - 1], layer, down) : 0) +
          (l + 1 < layers.length ? crossingsBetween(layer, layers[l + 1], down) : 0);
        const before = local();
        [layer[i], layer[i + 1]] = [layer[i + 1], layer[i]];
        if (local() < before) improved = true;
        else [layer[i], layer[i + 1]] = [layer[i + 1], layer[i]];
      }
    }
  }
}

function orderLayers(
  layers: string[][],
  up: ReadonlyMap<string, Segment[]>,
  down: ReadonlyMap<string, Segment[]>,
): string[][] {
  const above = (id: string): string[] => (up.get(id) ?? []).map((segment) => segment.from);
  const below = (id: string): string[] => (down.get(id) ?? []).map((segment) => segment.to);
  let current = layers.map((layer) => [...layer]);
  let best = current.map((layer) => [...layer]);
  let bestCount = totalCrossings(best, down);
  for (let sweep = 0; sweep < ORDER_SWEEPS && bestCount > 0; sweep++) {
    if (sweep % 2 === 0) {
      for (let l = 1; l < current.length; l++) {
        current[l] = sortByMedian(current[l], current[l - 1], above);
      }
    } else {
      for (let l = current.length - 2; l >= 0; l--) {
        current[l] = sortByMedian(current[l], current[l + 1], below);
      }
    }
    transpose(current, down);
    const count = totalCrossings(current, down);
    if (count < bestCount) {
      bestCount = count;
      best = current.map((layer) => [...layer]);
    } else {
      current = best.map((layer) => [...layer]);
    }
  }
  return best;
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
  for (const layer of layers) layer.forEach((id, i) => row.set(id, i));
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
      const points = layer.map((id, i) => {
        // In the shifted space s = row − index the order is just "non-decreasing".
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
        const next = Math.max(0, shifted[i]) + i;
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
