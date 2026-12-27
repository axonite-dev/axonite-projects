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
 * 4. The order within the columns: median sweeps down and up with adjacent swaps,
 *    seeded by the board's current rows, the order with the fewest crossings kept.
 * 5. Rows: every link as straight as it can be (long links weigh double), the order
 *    holding; rows are spent freely — space is cheaper than a bend. Then every
 *    task goes to the middle of the tasks waiting for it, or of those it waits for — the
 *    ones in the nearest column (`centredOn`) —, what is in the way pushed on (`balance`):
 *    the grid's steps are finer than a card.
 *
 * Connected groups of tasks are stacked top to bottom, the largest first, an empty row
 * apart. Tasks linked to nothing are stacked vertically — the horizontal is time —
 * right under what their column holds (from the top in an empty one), each in the
 * leftmost column of a linked task of its tracker sprint (else the first), by sprint,
 * status (done first), then `created` — a task of a visual group in the leftmost column
 * of its group's linked tasks instead. At the end every group's tasks are gathered into
 * one rectangle (`gatherGroups`), which grows a little when that puts a task at the middle
 * of its links (`spreadGroups`), and what that moved away from its links is balanced on
 * them again (`balanceGathered`). Pure logic — the view stores what {@link autoLayoutPositions}
 * returns.
 */

import {
  type StreamTask,
  type TaskPlacement,
  type TaskPosition,
  type TaskStatus,
  compareSprints,
  gatherGroups,
  GROUP_SLACK,
  GROUP_SPACE,
  groupBlocks,
  isGroupColumn,
  placeTasks,
  ROW_PITCH,
} from "./tasks";

/** Down + up median sweeps tried in the ordering step. */
const ORDER_SWEEPS = 24;
/** Sweeps of the row straightening step (it stops earlier once nothing moves). */
const ROW_PASSES = 40;
/** Sweeps of the balancing step (it stops earlier once nothing moves). */
const BALANCE_PASSES = 30;
/**
 * What the balancing step weighs against a step of a plain link's vertical run: half a step
 * off the middle of the nearest tasks a task is linked to on one side — enough to outweigh
 * the pull of a long link — and a bend in a link that could run
 * straight.
 */
const OFF_MIDDLE = 2;
const BEND = 2;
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
  /** The first step free in each column (below its tasks and the long links' arrows). */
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
    const cells = layoutGroup(nodes, groupEdges, twins);
    let bottom = 0;
    for (const [id, cell] of cells) {
      const row = cell.row + top;
      // A virtual task's step is kept empty for its arrow, but the column is taken there.
      const [, end] = extent(id, row);
      columnBottom.set(cell.slot, Math.max(columnBottom.get(cell.slot) ?? 0, end));
      bottom = Math.max(bottom, end - top);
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
    const row = nextRow.get(slot) ?? (taken === undefined ? 0 : taken + GROUP_GAP);
    out.set(task.path, { slot, row });
    nextRow.set(slot, row + ROW_PITCH);
  }
  const groupName = (path: string): string | undefined => byPath.get(path)?.group;
  if (!order.some((task) => task.group !== undefined)) return out;
  const gathered = spreadGroups(gatherGroups(out, groupName), groupName, acyclic);
  return balanceGathered(gatherGroups(gathered, groupName), groupName, acyclic);
}

/**
 * The gathered cells with the tasks inside each group balanced on their links one by one.
 * In a rectangle as high as its longest column that column has no room to move, so the
 * rectangle may grow, by `GROUP_SLACK` at most — only when more tasks then stand at the
 * middle of their links, and by as little as gives the most of them and, those being
 * equal, the fewest bends. Everything outside the group stands still meanwhile; what the
 * grown rectangle covers is moved out of it by the next `gatherGroups`.
 */
function spreadGroups(
  cells: ReadonlyMap<string, { slot: number; row: number }>,
  groupOf: (path: string) => string | undefined,
  edges: ReadonlyArray<[string, string]>,
): Map<string, { slot: number; row: number }> {
  let rows = new Map([...cells].map(([path, cell]) => [path, cell.row]));
  const segments = linksAmong(cells, edges);
  const reach = reachAmong(cells);
  const blocks = [...groupBlocks(cells, groupOf)].sort(([, a], [, b]) => a.top - b.top);
  for (const [group, block] of blocks) {
    const bySlot = new Map<number, string[]>();
    for (const [path, { slot }] of cells) {
      if (groupOf(path) === group) bySlot.set(slot, [...(bySlot.get(slot) ?? []), path]);
    }
    const layers = [...bySlot]
      .sort(([a], [b]) => a - b)
      .map(([, layer]) => layer.sort((a, b) => (rows.get(a) ?? 0) - (rows.get(b) ?? 0)));
    const tight = Math.max(...layers.map((layer) => layer.length)) * ROW_PITCH;
    /** The rows with the rectangle at most `growth` higher than its longest column. */
    const spread = (growth: number): Map<string, number> => {
      const out = new Map(rows);
      const rowOf = (path: string): number => out.get(path) ?? 0;
      balance(out, layers, segments, {
        room: () => [0, Infinity],
        together: (path) => [path],
        groupOf,
        reach,
        allowed: () => {
          if (!layers.every((layer) => isGroupColumn(layer.map(rowOf)))) return false;
          // Over the rectangle it had: growing is meant, not sliding over what stands beside.
          const top = Math.min(block.top, ...layers.map((layer) => rowOf(layer[0])));
          const end = Math.max(
            block.top + block.height,
            ...layers.map((layer) => rowOf(layer[layer.length - 1]) + ROW_PITCH),
          );
          return end - top <= tight + growth;
        },
      });
      return out;
    };
    const least = Math.max(0, block.height - tight);
    let best = spread(least);
    let score = flaws(best, segments, groupOf, reach);
    const ungrown = score.offMiddle;
    for (let growth = least + 1; growth <= GROUP_SLACK; growth++) {
      const next = spread(growth);
      const { offMiddle, bends } = flaws(next, segments, groupOf, reach);
      if (offMiddle >= ungrown) continue;
      const better =
        offMiddle < score.offMiddle || (offMiddle === score.offMiddle && bends < score.bends);
      if (better) [best, score] = [next, { offMiddle, bends }];
    }
    rows = best;
  }
  return new Map([...cells].map(([path, cell]) => [path, { ...cell, row: rows.get(path) ?? 0 }]));
}

/** How many columns the link between two tasks spans. */
type Reach = (a: string, b: string) => number;

/**
 * Which of the tasks `others`, linked to `id` on one side, it stands at the middle of: those
 * in the nearest column — the eye takes a card for centred by the cards beside it, a link
 * leading farther only goes off somewhere. A task of a visual group — of those in its group,
 * when there are any, so a link leading out does not pull it off them.
 */
function centredOn(
  id: string,
  others: readonly string[],
  groupOf: (path: string) => string | undefined,
  reach: Reach,
): readonly string[] {
  const group = groupOf(id);
  const own = group === undefined ? [] : others.filter((other) => groupOf(other) === group);
  const among = own.length > 0 ? own : others;
  const nearest = Math.min(...among.map((other) => reach(id, other)));
  return among.filter((other) => reach(id, other) === nearest);
}

/** The {@link Reach} between the tasks of `cells`. */
function reachAmong(cells: ReadonlyMap<string, { slot: number }>): Reach {
  const slotOf = (path: string): number => cells.get(path)?.slot ?? 0;
  return (a, b) => Math.abs(slotOf(a) - slotOf(b));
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

/**
 * How many times a task stands off the middle of the nearest tasks it is linked to on one
 * side ({@link centredOn}), and how many links that are the only ones at both their ends
 * are bent.
 */
function flaws(
  rows: ReadonlyMap<string, number>,
  segments: readonly Segment[],
  groupOf: (path: string) => string | undefined,
  reach: Reach,
): { offMiddle: number; bends: number } {
  const after = new Map<string, string[]>();
  const before = new Map<string, string[]>();
  for (const { from, to } of segments) {
    after.set(from, [...(after.get(from) ?? []), to]);
    before.set(to, [...(before.get(to) ?? []), from]);
  }
  let offMiddle = 0;
  for (const side of [after, before]) {
    for (const [id, others] of side) {
      if (others.length < 2) continue;
      const ends = centredOn(id, others, groupOf, reach).map((other) => rows.get(other) ?? 0);
      if (2 * (rows.get(id) ?? 0) !== Math.min(...ends) + Math.max(...ends)) offMiddle++;
    }
  }
  const bends = segments.filter(
    ({ from, to }) =>
      after.get(from)?.length === 1 &&
      before.get(to)?.length === 1 &&
      rows.get(from) !== rows.get(to),
  ).length;
  return { offMiddle, bends };
}

/** The links between the tasks of `cells`. */
function linksAmong(
  cells: ReadonlyMap<string, unknown>,
  edges: ReadonlyArray<[string, string]>,
): Segment[] {
  return edges
    .filter(([from, to]) => cells.has(from) && cells.has(to))
    .map(([from, to]) => ({ from, to, weight: 1 }));
}

/**
 * The gathered cells with every task — a visual group's tasks of one column move as one
 * run — balanced on its links again: gathering moves tasks after the rows were laid out.
 * Nothing changes its column or its order there; the groups' rectangles stay put, a run
 * staying within its own one and a task of no group out of them all, `GROUP_SPACE` off.
 */
function balanceGathered(
  cells: ReadonlyMap<string, { slot: number; row: number }>,
  groupOf: (path: string) => string | undefined,
  edges: ReadonlyArray<[string, string]>,
): Map<string, { slot: number; row: number }> {
  const rows = new Map([...cells].map(([path, cell]) => [path, cell.row]));
  const rowOf = (path: string): number => rows.get(path) ?? 0;
  const blocks = groupBlocks(cells, groupOf);
  const layers: string[][] = [];
  const runs = new Map<string, string[]>();
  for (const path of [...cells.keys()].sort((a, b) => rowOf(a) - rowOf(b))) {
    const slot = cells.get(path)?.slot ?? 0;
    while (layers.length <= slot) layers.push([]);
    layers[slot].push(path);
    const group = groupOf(path);
    const run = (group !== undefined && runs.get(`${slot}\n${group}`)) || [];
    run.push(path);
    runs.set(group === undefined ? path : `${slot}\n${group}`, run);
  }
  const runOf = new Map([...runs.values()].flatMap((run) => run.map((path) => [path, run])));
  const room = new Map<string, [number, number]>();
  for (const [path, { slot, row }] of cells) {
    const run = runOf.get(path) ?? [path];
    const block = blocks.get(groupOf(path) ?? "");
    let [from, to] = [0, Infinity];
    if (block) {
      from = block.top + row - rowOf(run[0]);
      to = block.top + block.height - ROW_PITCH - (rowOf(run[run.length - 1]) - row);
    } else {
      for (const wall of blocks.values()) {
        if (slot < wall.first || slot > wall.last) continue;
        if (wall.top > row) to = Math.min(to, wall.top - ROW_PITCH - GROUP_SPACE);
        else from = Math.max(from, wall.top + wall.height + GROUP_SPACE);
      }
    }
    room.set(path, [from, to]);
  }
  balance(rows, layers, linksAmong(cells, edges), {
    room: (path) => room.get(path) ?? [0, Infinity],
    together: (path) => runOf.get(path) ?? [path],
    groupOf,
    reach: reachAmong(cells),
  });
  return new Map([...cells].map(([path, cell]) => [path, { ...cell, row: rowOf(path) }]));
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
 * have now, column by column. Tasks linked to nothing are not twins.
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
  for (const [block, tasks] of blocks) {
    if (tasks.length <= TWINS_IN_COLUMN) continue;
    let columns = 2;
    while (tasks.length > columns * (columns + 2)) columns++;
    tasks.sort(
      (a, b) =>
        compareLooseSprints(a, b) ||
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
        slotOf(a) - slotOf(b) ||
        rowOf(a) - rowOf(b) ||
        byCreated(a, b),
    );
    // Only the last column may be shorter: the others' gaps are level, for the arrows past.
    const height = Math.ceil(tasks.length / columns);
    tasks.forEach((task, i) => {
      out.set(task.path, { block, column: Math.floor(i / height), columns, index: i });
    });
  }
  return out;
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
  twins: ReadonlyMap<string, TwinPlace>,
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
          task: null,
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
  // Twins stand in their own order, in the places the ordering has given them.
  for (const layer of ordered) {
    const own = new Map<string, string[]>();
    for (const id of layer) {
      const block = twins.get(id)?.block;
      if (block !== undefined) own.set(block, [...(own.get(block) ?? []), id]);
    }
    for (const ids of own.values()) {
      const places = ids.map((id) => layer.indexOf(id));
      ids.sort((a, b) => (twins.get(a)?.index ?? 0) - (twins.get(b)?.index ?? 0));
      ids.forEach((id, i) => (layer[places[i]] = id));
    }
  }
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
  balance(rows, ordered, segments, {
    room: () => [-Infinity, Infinity],
    together: (id) => [id],
    reach: reachOfSegments(segments, up, down),
  });
  const top = Math.min(...all.map(({ id }) => extent(id, rows.get(id) ?? 0)[0]));
  return new Map(
    all.map((node) => [node.id, { slot: node.layer, row: (rows.get(node.id) ?? 0) - top }]),
  );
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

// --- Balance ------------------------------------------------------------------------

/** What holds the tasks in {@link balance} besides the order of their layers. */
interface Holds {
  /** The rows a task may stand in, both ends included. */
  room: (id: string) => [number, number];
  /** The tasks moving only together with this one, itself included. */
  together: (id: string) => readonly string[];
  /** A task's visual group: whose tasks it is put at the middle of ({@link centredOn}). */
  groupOf?: (id: string) => string | undefined;
  /** How far the tasks linked to each other stand. */
  reach: Reach;
  /** Whether the rows, as they are now, may stand so. */
  allowed?: () => boolean;
}

/**
 * Moves the tasks (`rows`, changed in place) to the middle of their links: a task several
 * others wait for — or that waits for several — stands halfway between the outer two of
 * those in the nearest column, even when the links get longer for it; a link that is the only one at both its
 * ends stays straight. The straightening leaves such a task anywhere
 * between them. A task moves alone or with those it is linked to straight, so a chain
 * leading to it comes along, and what stands in the way is pushed on when that is worth
 * it; the order within the layers (`layers`, top to bottom) and the room between the
 * cards hold. Tasks of `rows` in none of the layers stand still.
 */
function balance(
  rows: Map<string, number>,
  layers: readonly (readonly string[])[],
  segments: readonly Segment[],
  { room, together, groupOf = () => undefined, reach, allowed = () => true }: Holds,
): void {
  const rowOf = (id: string): number => rows.get(id) ?? 0;
  const after = new Map<string, Segment[]>();
  const before = new Map<string, Segment[]>();
  const above = new Map<string, string>();
  const below = new Map<string, string>();
  for (const id of rows.keys()) {
    after.set(id, []);
    before.set(id, []);
  }
  const movable = new Set(layers.flat());
  for (const layer of layers) {
    layer.forEach((id, i) => {
      if (i > 0) above.set(id, layer[i - 1]);
      if (i + 1 < layer.length) below.set(id, layer[i + 1]);
    });
  }
  for (const segment of segments) {
    after.get(segment.from)?.push(segment);
    before.get(segment.to)?.push(segment);
  }
  const linksOf = (id: string): Segment[] => [...(after.get(id) ?? []), ...(before.get(id) ?? [])];
  const across = (id: string, { from, to }: Segment): string => (from === id ? to : from);

  /** How much the middles and the bends count beside the links' length. */
  let firmness = 0;
  /** How long the links are, how far off the middles the tasks stand, and the bends. */
  const costOf = (moved: Iterable<string>): number => {
    const links = new Set<Segment>();
    const tasks = new Set<string>();
    for (const id of moved) {
      tasks.add(id);
      for (const link of linksOf(id)) links.add(link);
    }
    let cost = 0;
    for (const { from, to, weight } of links) {
      tasks.add(from).add(to);
      const run = Math.abs(rowOf(from) - rowOf(to));
      cost += weight * run;
      if (run > 0 && after.get(from)?.length === 1 && before.get(to)?.length === 1)
        cost += firmness * BEND;
    }
    for (const id of tasks) {
      for (const side of [after.get(id) ?? [], before.get(id) ?? []]) {
        if (side.length < 2) continue;
        const others = side.map((link) => across(id, link));
        const ends = centredOn(id, others, groupOf, reach).map(rowOf);
        const off = Math.abs(2 * rowOf(id) - Math.min(...ends) - Math.max(...ends));
        cost += firmness * OFF_MIDDLE * off;
      }
    }
    return cost;
  };
  /** `id` and the tasks reached from it by straight links, those in `cut` left out. */
  const straightFrom = (id: string, cut: readonly Segment[]): Set<string> => {
    const out = new Set([id]);
    // The set grows while it is walked.
    for (const each of out) {
      for (const other of together(each)) out.add(other);
      for (const link of linksOf(each)) {
        const other = across(each, link);
        if (!movable.has(other) || cut.includes(link)) continue;
        if (rowOf(other) === rowOf(each)) out.add(other);
      }
    }
    return out;
  };
  /**
   * `set` and the tasks it pushes on when moved by `step` — `straight`: with those they are
   * linked to straight; `null` when one of them has no room to go.
   */
  const pushed = (
    set: ReadonlySet<string>,
    step: number,
    straight: boolean,
  ): Set<string> | null => {
    const out = new Set(set);
    // The set grows while it is walked.
    for (const id of out) {
      const row = rowOf(id) + step;
      const [from, to] = room(id);
      if (row < from || row > to) return null;
      const next = (step < 0 ? above : below).get(id);
      if (next === undefined || out.has(next)) continue;
      const between = step < 0 ? row - rowOf(next) : rowOf(next) - row;
      if (between >= apart(next, id)) continue;
      for (const each of straight ? straightFrom(next, []) : together(next)) out.add(each);
    }
    return out;
  };
  /** Moves the tasks of `set` to where the cost is the least; `false` when they stand there. */
  const settle = (set: ReadonlySet<string>): boolean => {
    const steps = new Set<number>();
    for (let step = 1; step <= ROW_PITCH; step++) steps.add(step).add(-step);
    for (const id of set) {
      for (const link of linksOf(id)) steps.add(rowOf(across(id, link)) - rowOf(id));
    }
    steps.delete(0);
    let gain = 0;
    let best: { tasks: Set<string>; step: number } | null = null;
    for (const step of steps) {
      for (const straight of [false, true]) {
        const tasks = pushed(set, step, straight);
        if (!tasks) continue;
        const before = costOf(tasks);
        for (const id of tasks) rows.set(id, rowOf(id) + step);
        const won = allowed() ? before - costOf(tasks) : 0;
        for (const id of tasks) rows.set(id, rowOf(id) - step);
        if (won > gain + 1e-6) [gain, best] = [won, { tasks, step }];
        if (tasks.size === set.size) break;
      }
    }
    if (!best) return false;
    for (const id of best.tasks) rows.set(id, rowOf(id) + best.step);
    return true;
  };

  const index = new Map([...after.keys()].map((id, i) => [id, i]));
  // First only where the links get no longer: that keeps the drawing compact.
  for (firmness of [0.01, 1]) {
    const tried = new Set<string>();
    for (let pass = 0; pass < BALANCE_PASSES; pass++) {
      let moved = false;
      for (const layer of layers) {
        for (const id of layer) {
          const cuts = [linksOf(id), [], after.get(id) ?? [], before.get(id) ?? []];
          if (linksOf(id).length > 2) cuts.push(...linksOf(id).map((link) => [link]));
          for (const cut of cuts) {
            const set = straightFrom(id, cut);
            // The tasks of a chain make the same set each: once until something moves.
            const key = [...set]
              .map((each) => index.get(each) ?? 0)
              .sort((a, b) => a - b)
              .join();
            if (tried.has(key)) continue;
            tried.add(key);
            if (!settle(set)) continue;
            moved = true;
            tried.clear();
          }
        }
      }
      if (!moved) break;
    }
  }
}
