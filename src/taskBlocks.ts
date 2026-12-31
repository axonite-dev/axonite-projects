/**
 * The rows of the automatic layout (`src/taskLayout.ts`) on a board with visual groups. A
 * group is one rectangle there, so it is laid out as one — a **block**, a task of no group
 * being a block of one card:
 *
 * 1. Every group's tasks are ordered by the links among themselves (`orderInside`) and
 *    fitted to them within the rectangle (`shape`), the shorter columns in its middle.
 * 2. The blocks are stacked, each as high as it can stand, in the order that makes the
 *    links between them short and cross little, and the board low (`stack`).
 * 3. The tasks inside the groups are turned towards what they are linked to outside
 *    (`turn`), and the blocks stacked again, until nothing changes.
 * 4. The blocks move within their order to the middle of their links (`settle`) — a
 *    rectangle only when that is worth the row left empty above it.
 *
 * The columns are given. Pure.
 */

import {
  balance,
  type Body,
  centredOn,
  emptyRows,
  type Order,
  reachAmong,
  type Segment,
} from "./taskBalance";
import { orderLayers } from "./taskOrder";
import { GROUP_SLACK, GROUP_SPACE, isGroupColumn, ROW_PITCH, type TaskCell } from "./tasks";

/** What two links crossing each other weigh against a step of a link's vertical run. */
const CROSSING = 6;
/** What a step of the board's height weighs against that. */
const HEIGHT = 2;
/** What a task off the middle of its links weighs, and a bent link that could be straight. */
const OFF_MIDDLE = 8;
const BEND = 4;
/** What a step down costs a group's rectangle by itself. */
const BLOCK_STEP = 1;
/** What a link leading out of a group weighs against those inside it when it is shaped. */
const LINK_OUT = 0.25;
/** How many times the insides and the stack are fitted to each other at most. */
const ROUNDS = 5;
/**
 * The shuffled orders the blocks are stacked from at first, for one block: a search takes
 * their number squared as long.
 */
const SHUFFLES = 8000;
/** How many of the orders found from those are searched on with the crossings counted. */
const POLISHED = 3;
/** Sweeps of a search at most (each stops once nothing gets better). */
const SWEEPS = 12;

/** Tasks standing as one rectangle; tasks are numbers here, links too. */
interface Block {
  /** The tasks by column, left to right, each column top to bottom. */
  columns: number[][];
  /** Whether it is a visual group's rectangle, else a task by itself. */
  group: boolean;
  first: number;
  last: number;
  top: number;
  height: number;
}

/** The links of the board, and where its tasks stand. */
interface Board {
  ids: readonly string[];
  slot: Int32Array;
  /** Changed as the layout goes. */
  row: Int32Array;
  from: Int32Array;
  to: Int32Array;
  /** The links of each task. */
  linksOf: number[][];
  /** The block of each task. */
  blockOf: Int32Array;
  pairs: LinkPairs;
  middle: (id: string, others: readonly string[]) => readonly string[];
}

/** The pairs of links that may cross: with some columns in common and no task. */
interface LinkPairs {
  /** The two links of each pair, one after another. */
  links: Int32Array;
  /**
   * How far along each of the two is at the first and at the last of those columns, a share
   * of the whole link: four numbers a pair.
   */
  shares: Float64Array;
  /** The pairs each link is in. */
  of: number[][];
}

/**
 * The rows of the tasks standing at `cells`: their columns are kept, their rows are only
 * the order to begin with.
 */
export function layoutBlocks(
  cells: ReadonlyMap<string, TaskCell>,
  edges: ReadonlyArray<[string, string]>,
  groupOf: (id: string) => string | undefined,
): Map<string, number> {
  const ids = [...cells.keys()];
  const index = new Map(ids.map((id, i) => [id, i]));
  const links = edges.filter(([from, to]) => cells.has(from) && cells.has(to));
  const end = (side: 0 | 1): Int32Array =>
    Int32Array.from(links, (link) => index.get(link[side]) ?? 0);
  const [from, to] = [end(0), end(1)];
  const slot = Int32Array.from(ids, (id) => cells.get(id)?.slot ?? 0);
  const linksOf: number[][] = ids.map(() => []);
  links.forEach((_, link) => {
    linksOf[from[link]].push(link);
    linksOf[to[link]].push(link);
  });
  const reach = reachAmong(cells);
  const board: Board = {
    ids,
    slot,
    row: Int32Array.from(ids, (id) => cells.get(id)?.row ?? 0),
    from,
    to,
    linksOf,
    blockOf: new Int32Array(ids.length),
    pairs: pairsOf(from, to, slot),
    middle: (id, others) => centredOn(id, others, groupOf, reach),
  };
  const blocks = blocksOf(board, groupOf);
  const groups = blocks.filter(({ group }) => group);

  // They stand in their order, one step apart, until they are stacked.
  for (const { columns, top } of blocks) board.row[columns[0][0]] = top;
  for (const block of groups) {
    orderInside(board, block);
    shape(board, block, 0, 0);
  }
  stack(board, blocks, Math.round(SHUFFLES / blocks.length ** 2));
  for (let round = 0; round < ROUNDS; round++) {
    const before = board.row.join();
    for (const block of groups) turn(board, block.columns);
    for (const block of groups) shape(board, block, LINK_OUT, 0);
    stack(board, blocks, 0);
    if (board.row.join() === before) break;
  }
  for (const block of groups) shape(board, block, LINK_OUT, GROUP_SLACK);
  stack(board, blocks, 0);
  settle(board, blocks);
  // Only now it shows which of the tasks of no group are better the other way round.
  let cost = drawingCost(board);
  for (let round = 0; round < ROUNDS; round++) {
    const rows = board.row.slice();
    if (!turn(board, looseRuns(blocks))) break;
    for (const block of blocks) if (!block.group) block.top = board.row[block.columns[0][0]];
    settle(board, blocks);
    const turned = drawingCost(board);
    if (turned >= cost) {
      board.row.set(rows);
      break;
    }
    cost = turned;
  }
  return new Map(ids.map((id, i) => [id, board.row[i]]));
}

function pairsOf(from: Int32Array, to: Int32Array, slot: Int32Array): LinkPairs {
  const links: number[] = [];
  const shares: number[] = [];
  const of: number[][] = Array.from(from, () => []);
  const share = (link: number, at: number): number =>
    (at - slot[from[link]]) / (slot[to[link]] - slot[from[link]]);
  for (let a = 0; a < from.length; a++) {
    for (let b = a + 1; b < from.length; b++) {
      if (from[a] === from[b] || to[a] === to[b]) continue;
      const lo = Math.max(slot[from[a]], slot[from[b]]);
      const hi = Math.min(slot[to[a]], slot[to[b]]);
      if (lo >= hi) continue;
      of[a].push(links.length / 2);
      of[b].push(links.length / 2);
      links.push(a, b);
      shares.push(share(a, lo), share(a, hi), share(b, lo), share(b, hi));
    }
  }
  return { links: Int32Array.from(links), shares: Float64Array.from(shares), of };
}

/** Whether the two links of a pair cross, drawn as straight lines between their cards. */
function crossed(board: Board, pair: number): boolean {
  const { from, to, row } = board;
  const { links, shares } = board.pairs;
  const a = links[2 * pair];
  const b = links[2 * pair + 1];
  const apart = row[from[a]] - row[from[b]];
  const runA = row[to[a]] - row[from[a]];
  const runB = row[to[b]] - row[from[b]];
  const at = 4 * pair;
  const first = apart + runA * shares[at] - runB * shares[at + 2];
  const last = apart + runA * shares[at + 1] - runB * shares[at + 3];
  return first * last < 0;
}

/** The visual groups' blocks and the other tasks', by the mean of their rows. */
function blocksOf(board: Board, groupOf: (id: string) => string | undefined): Block[] {
  const { ids, slot, row, blockOf } = board;
  const members = new Map<string, number[]>();
  ids.forEach((id, task) => {
    const group = groupOf(id);
    const key = group === undefined ? `task\n${id}` : `group\n${group}`;
    members.set(key, [...(members.get(key) ?? []), task]);
  });
  const mean = (tasks: readonly number[]): number =>
    tasks.reduce((sum, task) => sum + row[task], 0) / tasks.length;
  return [...members.values()]
    .map((tasks) => ({ tasks, mean: mean(tasks) }))
    .sort((a, b) => a.mean - b.mean)
    .map<Block>(({ tasks }, i) => {
      const columns = new Map<number, number[]>();
      for (const task of tasks) {
        blockOf[task] = i;
        columns.set(slot[task], [...(columns.get(slot[task]) ?? []), task]);
      }
      const slots = [...columns.keys()].sort((a, b) => a - b);
      return {
        columns: slots.map((at) => (columns.get(at) ?? []).sort((a, b) => row[a] - row[b])),
        group: groupOf(ids[tasks[0]]) !== undefined,
        first: slots[0],
        last: slots[slots.length - 1],
        top: i,
        height: ROW_PITCH,
      };
    });
}

/** Orders a group's tasks by the links inside it, its columns stacked from its top. */
function orderInside(board: Board, block: Block): void {
  const { ids, slot, row, from, to, linksOf, blockOf } = board;
  const { columns } = block;
  const slots = columns.map(([task]) => slot[task]);
  const layers = columns.map((tasks) => tasks.map((task) => ids[task]));
  const up = new Map<string, Segment[]>();
  const down = new Map<string, Segment[]>();
  const join = (a: string, b: string): void => {
    const segment = { from: a, to: b, weight: 1 };
    down.set(a, [...(down.get(a) ?? []), segment]);
    up.set(b, [...(up.get(b) ?? []), segment]);
  };
  // A link past some of the group's columns takes a place in each.
  let passing = 0;
  for (const link of columns.flat().flatMap((task) => linksOf[task])) {
    const [a, b] = [from[link], to[link]];
    if (blockOf[a] !== blockOf[b] || down.get(ids[a])?.some((own) => own.to === ids[b])) continue;
    let last = ids[a];
    for (let l = slots.indexOf(slot[a]) + 1; slots[l] < slot[b]; l++) {
      const id = `\0${passing++}`;
      layers[l].push(id);
      join(last, id);
      last = id;
    }
    join(last, ids[b]);
  }
  const taskOf = new Map(columns.flat().map((task) => [ids[task], task]));
  block.columns = orderLayers(layers, up, down).map((layer) => {
    const tasks = layer
      .map((id) => taskOf.get(id))
      .filter((task): task is number => task !== undefined);
    tasks.forEach((task, i) => (row[task] = block.top + i * ROW_PITCH));
    return tasks;
  });
}

/**
 * Fits a group's columns to their links, the block's top kept: each column as a run within
 * the rectangle, then the tasks one by one. A column of several tasks shorter than the
 * rectangle stands tight in its middle, whatever its links ask for, and the others are fitted
 * to it — unless that bends a link inside the group which could be straight; a task alone in
 * its column stands there only when its links get no worse for it. In a rectangle
 * as high as its longest column that column has no room to move, so it may grow, by `slack`
 * at most — only when more tasks then stand at the middle of their links, no column leaving
 * the rectangle's, and by as little as gives the most of them and, those being equal, the
 * fewest bends. `out` — what the links leading out of the group weigh; 0 — they do not count.
 */
function shape(board: Board, block: Block, out: number, slack: number): void {
  const { ids, row, from, to, linksOf, blockOf, middle } = board;
  const { columns, top } = block;
  const tasks = columns.flat();
  const tight = Math.max(...columns.map((column) => column.length)) * ROW_PITCH;
  const links = [...new Set(tasks.flatMap((task) => linksOf[task]))].flatMap<Segment>((link) => {
    const [a, b] = [from[link], to[link]];
    const weight = blockOf[a] === blockOf[b] ? 1 : out;
    return weight > 0 ? [{ from: ids[a], to: ids[b], weight }] : [];
  });

  const inside = links.filter(({ weight }) => weight === 1);

  const seed = new Map(tasks.map((task) => [ids[task], row[task]]));
  if (out > 0) {
    for (const link of tasks.flatMap((task) => linksOf[task])) {
      seed.set(ids[from[link]], row[from[link]]).set(ids[to[link]], row[to[link]]);
    }
  }
  const orders: Order[] = [];
  let bodies = 0;
  for (const column of columns) {
    for (let i = 1; i < column.length; i++) {
      orders.push({ above: bodies + i - 1, below: bodies + i, apart: ROW_PITCH });
    }
    bodies += column.length;
  }

  const spare = (column: readonly number[]): number => tight - column.length * ROW_PITCH;
  /** The rows with the columns `centred` held in the middle, the rectangle `growth` higher. */
  const fit = (centred: ReadonlySet<number[]>, growth: number): Map<string, number> => {
    const rows = new Map(seed);
    const runs = columns.map<Body>((column) => {
      const middleTop = top + spare(column) / 2;
      return {
        ids: column.map((task) => ids[task]),
        room: centred.has(column) ? [middleTop, middleTop] : [top, top + spare(column)],
      };
    });
    for (const { ids: run, room = [top, top] } of runs) {
      const first = Math.min(Math.max(rows.get(run[0]) ?? 0, room[0]), room[1]);
      run.forEach((id, i) => rows.set(id, first + i * ROW_PITCH));
    }
    balance(rows, links, { bodies: runs, orders: [], middle });
    // What stands in the middle stays there only while the rectangle does: it grows both ways.
    const grown = Math.floor(growth / 2);
    const within = [top - grown, top + tight - ROW_PITCH + grown] as const;
    balance(rows, links, {
      bodies: columns.flatMap((column) =>
        column.map<Body>((task) => {
          const at = rows.get(ids[task]) ?? 0;
          if (centred.has(column)) return { ids: [ids[task]], room: [at, at] };
          return { ids: [ids[task]], room: centred.size > 0 ? within : undefined };
        }),
      ),
      orders,
      middle,
      allowed: (rowOf) => {
        let [lo, hi] = [Infinity, -Infinity];
        for (const { ids: run } of runs) {
          lo = Math.min(lo, rowOf(run[0]));
          hi = Math.max(hi, rowOf(run[run.length - 1]) + ROW_PITCH);
        }
        return hi - lo <= tight + growth && runs.every((run) => isGroupColumn(run.ids.map(rowOf)));
      },
    });
    return rows;
  };
  const flawsOf = (rows: ReadonlyMap<string, number>): Flaws & { bendsInside: number } => ({
    ...flaws(rows, links, middle, seed.keys()),
    bendsInside: flaws(rows, inside, middle, []).bends,
  });
  /** Whether the columns still stand in the middle of the rectangle the rows make. */
  const inMiddle = (centred: ReadonlySet<number[]>, rows: ReadonlyMap<string, number>): boolean => {
    const taken = tasks.map((task) => rows.get(ids[task]) ?? 0);
    const ends = Math.min(...taken) + Math.max(...taken);
    return [...centred].every((column) => {
      const first = rows.get(ids[column[0]]) ?? 0;
      return first + (rows.get(ids[column[column.length - 1]]) ?? 0) === ends;
    });
  };

  // The columns are put in the middle one after another, the longest first.
  let centred: ReadonlySet<number[]> = new Set();
  let best = fit(centred, 0);
  let score = flawsOf(best);
  const short = columns.filter((column) => spare(column) > 0);
  for (const column of short.sort((a, b) => b.length - a.length)) {
    const next = new Set([...centred, column]);
    const rows = fit(next, 0);
    const found = flawsOf(rows);
    const fine =
      found.bendsInside <= score.bendsInside &&
      (column.length > 1 || (found.bends <= score.bends && found.offMiddle <= score.offMiddle));
    if (fine) [centred, best, score] = [next, rows, found];
  }
  const ungrown = score.offMiddle;
  for (let growth = 1; growth <= slack && score.offMiddle > 0; growth++) {
    const next = fit(centred, growth);
    const found = flawsOf(next);
    if (found.offMiddle >= ungrown || !inMiddle(centred, next)) continue;
    const better =
      found.offMiddle < score.offMiddle ||
      (found.offMiddle === score.offMiddle && found.bends < score.bends);
    if (better) [best, score] = [next, found];
  }

  const rows = tasks.map((task) => best.get(ids[task]) ?? 0);
  const first = Math.min(...rows);
  block.height = Math.max(...rows) + ROW_PITCH - first;
  tasks.forEach((task, i) => (row[task] = rows[i] - first + top));
}

interface Flaws {
  offMiddle: number;
  bends: number;
}

/**
 * How many times one of the tasks `of` stands off the middle of several it is linked to on
 * one side, and how many links that are the only ones at both ends are bent.
 */
function flaws(
  rows: ReadonlyMap<string, number>,
  links: readonly Segment[],
  middle: Board["middle"],
  of: Iterable<string>,
): Flaws {
  const after = new Map<string, string[]>();
  const before = new Map<string, string[]>();
  for (const { from, to } of links) {
    after.set(from, [...(after.get(from) ?? []), to]);
    before.set(to, [...(before.get(to) ?? []), from]);
  }
  let offMiddle = 0;
  for (const id of of) {
    for (const side of [after, before]) {
      const others = side.get(id) ?? [];
      const near = others.length < 2 ? [] : middle(id, others);
      if (near.length < 2) continue;
      const ends = near.map((other) => rows.get(other) ?? 0);
      if (2 * (rows.get(id) ?? 0) !== Math.min(...ends) + Math.max(...ends)) offMiddle++;
    }
  }
  const bends = links.filter(
    ({ from, to }) =>
      after.get(from)?.length === 1 &&
      before.get(to)?.length === 1 &&
      rows.get(from) !== rows.get(to),
  ).length;
  return { offMiddle, bends };
}

/** What the drawing costs as it stands: its links' length, crossings and flaws, its height. */
function drawingCost(board: Board): number {
  const { ids, row, from, to, pairs, middle } = board;
  let cost = HEIGHT * Math.max(...row);
  for (let link = 0; link < from.length; link++) cost += Math.abs(row[from[link]] - row[to[link]]);
  for (let pair = 0; 2 * pair < pairs.links.length; pair++) {
    if (crossed(board, pair)) cost += CROSSING;
  }
  const rows = new Map(ids.map((id, task) => [id, row[task]]));
  const { offMiddle, bends } = flaws(rows, linksFrom(board), middle, ids);
  return cost + OFF_MIDDLE * offMiddle + BEND * bends;
}

/** The board's links for {@link balance}. */
function linksFrom({ ids, from, to }: Board): Segment[] {
  return Array.from(from, (task, link) => ({ from: ids[task], to: ids[to[link]], weight: 1 }));
}

/**
 * Turns the tasks of each column — each list, top to bottom — towards what they are linked
 * to: two one under another change places while that makes their links shorter and cross
 * less. Whether any did.
 */
function turn(board: Board, columns: readonly number[][]): boolean {
  const { row, from, to, linksOf, pairs } = board;
  const costOf = (a: number, b: number): number => {
    let cost = 0;
    for (const task of [a, b]) {
      for (const link of linksOf[task]) {
        cost += Math.abs(row[from[link]] - row[to[link]]);
        for (const pair of pairs.of[link]) if (crossed(board, pair)) cost += CROSSING;
      }
    }
    return cost;
  };
  let turned = false;
  for (let sweep = 0, moved = true; moved && sweep < SWEEPS; sweep++) {
    moved = false;
    for (const column of columns) {
      for (let i = 0; i + 1 < column.length; i++) {
        const [a, b] = [column[i], column[i + 1]];
        const before = costOf(a, b);
        [row[a], row[b]] = [row[b], row[a]];
        if (costOf(a, b) < before - 1e-6) {
          [column[i], column[i + 1]] = [b, a];
          moved = turned = true;
        } else [row[a], row[b]] = [row[b], row[a]];
      }
    }
  }
  return turned;
}

/** The runs of tasks of no group standing one right after another in a column. */
function looseRuns(blocks: readonly Block[]): number[][] {
  const runs: number[][] = [];
  for (let slot = 0; slot <= Math.max(...blocks.map(({ last }) => last)); slot++) {
    let run: number[] = [];
    runs.push(run);
    for (const { columns, group } of blocks
      .filter(({ first, last }) => first <= slot && slot <= last)
      .sort((a, b) => a.top - b.top)) {
      if (group) runs.push((run = []));
      else run.push(columns[0][0]);
    }
  }
  return runs.filter((run) => run.length > 1);
}

/**
 * Stacks the blocks, each as high as it can stand under those before it in the columns it
 * takes: starting from an order, one at a time goes to the place in it that makes the links
 * between the blocks the shortest, with the fewest crossings, and the board the least high.
 * It starts from the order they stand in; `starts` — how many shuffled ones are tried too,
 * by the links' length alone, the best few then as thoroughly as the first.
 */
function stack(board: Board, blocks: readonly Block[], starts: number): void {
  const { row, from, to, blockOf, pairs } = board;
  const inBlock = Int32Array.from(row, (at, task) => at - blocks[blockOf[task]].top);
  const outside = [...from.keys()].filter((link) => blockOf[from[link]] !== blockOf[to[link]]);
  const fromBlock = Int32Array.from(outside, (link) => blockOf[from[link]]);
  const toBlock = Int32Array.from(outside, (link) => blockOf[to[link]]);
  const run = Int32Array.from(outside, (link) => inBlock[to[link]] - inBlock[from[link]]);
  // A rectangle moves as a whole: the crossings inside it are the same anywhere. The rest
  // side by side, as this is walked through for every order tried: the four tasks, the
  // four shares.
  const ends: number[] = [];
  const shares: number[] = [];
  for (let pair = 0; 2 * pair < pairs.links.length; pair++) {
    const [a, b] = [pairs.links[2 * pair], pairs.links[2 * pair + 1]];
    const tasks = [from[a], to[a], from[b], to[b]];
    if (tasks.every((task) => blockOf[task] === blockOf[tasks[0]])) continue;
    ends.push(...tasks);
    shares.push(...pairs.shares.subarray(4 * pair, 4 * pair + 4));
  }
  const crossing = { ends: Int32Array.from(ends), shares: Float64Array.from(shares) };
  const slots = Math.max(...blocks.map(({ last }) => last)) + 1;
  const free = new Int32Array(slots);
  const wall = new Uint8Array(slots);
  const tops = new Int32Array(blocks.length);
  /** Stacks the blocks in this order (`tops`); how long the links are and how high the board. */
  const lengthOf = (order: readonly number[]): number => {
    free.fill(0);
    let end = 0;
    for (const i of order) {
      const { first, last, height, group } = blocks[i];
      let top = 0;
      for (let slot = first; slot <= last; slot++) {
        const space = free[slot] > 0 && (group || wall[slot] === 1) ? GROUP_SPACE : 0;
        if (free[slot] + space > top) top = free[slot] + space;
      }
      tops[i] = top;
      for (let slot = first; slot <= last; slot++) {
        free[slot] = top + height;
        wall[slot] = group ? 1 : 0;
      }
      if (top + height > end) end = top + height;
    }
    let cost = HEIGHT * end;
    for (let i = 0; i < run.length; i++) {
      cost += Math.abs(tops[toBlock[i]] - tops[fromBlock[i]] + run[i]);
    }
    return cost;
  };
  /** That with the crossings, `row` telling where the tasks stand; no further than `most`. */
  const costOf = (order: readonly number[], most = Infinity): number => {
    let cost = lengthOf(order);
    if (cost >= most) return cost;
    for (let task = 0; task < row.length; task++) row[task] = tops[blockOf[task]] + inBlock[task];
    const { ends, shares } = crossing;
    for (let i = 0; i < ends.length && cost < most; i += 4) {
      const a = row[ends[i]];
      const b = row[ends[i + 2]];
      const runA = row[ends[i + 1]] - a;
      const runB = row[ends[i + 3]] - b;
      const first = a - b + runA * shares[i] - runB * shares[i + 2];
      const last = a - b + runA * shares[i + 1] - runB * shares[i + 3];
      if (first * last < 0) cost += CROSSING;
    }
    return cost;
  };
  const search = (start: readonly number[], cost: typeof costOf): Stacked => {
    let order = [...start];
    let best = cost(order);
    for (let sweep = 0, moved = true; moved && sweep < SWEEPS; sweep++) {
      moved = false;
      for (const block of blocks.keys()) {
        // Down through the order from its top, a place at a time.
        const tried = [block, ...order.filter((other) => other !== block)];
        let next: number[] | null = null;
        for (let at = 0; at < tried.length; at++) {
          if (at > 0) {
            const passed = blocks[tried[at]];
            [tried[at - 1], tried[at]] = [tried[at], block];
            // With no column in common the two stand where they stood.
            if (passed.first > blocks[block].last || passed.last < blocks[block].first) continue;
          }
          const found = cost(tried, best);
          if (found < best - 1e-6) [best, next] = [found, [...tried]];
        }
        if (next) [order, moved] = [next, true];
      }
    }
    return { order, cost: best };
  };

  const standing = [...blocks.keys()].sort((a, b) => blocks[a].top - blocks[b].top || a - b);
  let best = search(standing, costOf);
  const others = new Map<number, Stacked>();
  const random = randomOf(blocks.length);
  for (let start = 0; start < starts; start++) {
    const shuffled = [...standing];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const found = search(shuffled, lengthOf);
    if (!others.has(found.cost)) others.set(found.cost, found);
  }
  for (const { order } of [...others.values()].sort((a, b) => a.cost - b.cost).slice(0, POLISHED)) {
    const found = search(order, costOf);
    if (found.cost < best.cost - 1e-6) best = found;
  }
  costOf(best.order);
  blocks.forEach((block, i) => (block.top = tops[i]));
}

interface Stacked {
  order: number[];
  cost: number;
}

/** Numbers in 0…1, the same on every run: the same board is always laid out the same. */
function randomOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/**
 * Moves the stacked blocks up and down within their order, to the middle of their links
 * where that is worth it: the tasks of no group freely, the groups' rectangles only for
 * more than the row left empty above them costs.
 */
function settle(board: Board, blocks: readonly Block[]): void {
  const { ids, row, middle } = board;
  const tasks = blocks.map(({ columns }) => columns.flat());
  // Where its first task stands in each.
  const inside = blocks.map(({ top }, i) => row[tasks[i][0]] - top);
  const orders: Order[] = [];
  for (let slot = 0; slot <= Math.max(...blocks.map(({ last }) => last)); slot++) {
    const column = [...blocks.keys()]
      .filter((i) => blocks[i].first <= slot && slot <= blocks[i].last)
      .sort((a, b) => blocks[a].top - blocks[b].top);
    for (let i = 1; i < column.length; i++) {
      const [above, below] = [column[i - 1], column[i]];
      const space = blocks[above].group || blocks[below].group ? GROUP_SPACE : 0;
      const apart = blocks[above].height + space + inside[below] - inside[above];
      orders.push({ above, below, apart });
    }
  }
  const rows = new Map(ids.map((id, task) => [id, row[task]]));
  const firsts = tasks.map(([task]) => ids[task]);
  // A rectangle keeps the room round it too.
  const skipped = (rowOf: (id: string) => number): number =>
    emptyRows(
      blocks.map(({ height, group }, i) => {
        const top = rowOf(firsts[i]) - inside[i];
        return [top, top + height + (group ? GROUP_SPACE : 0)];
      }),
    );
  const most = skipped((id) => rows.get(id) ?? 0);
  balance(rows, linksFrom(board), {
    bodies: blocks.map<Body>(({ group }, i) => ({
      ids: tasks[i].map((task) => ids[task]),
      room: [inside[i], Infinity],
      weight: group ? BLOCK_STEP : 0,
    })),
    orders,
    middle,
    // Not at the price of a row left empty all over.
    allowed: (rowOf) => skipped(rowOf) <= most,
  });
  // They may have gone down all together: the first of them stands at the top.
  const top = Math.min(...blocks.map((_, i) => (rows.get(firsts[i]) ?? 0) - inside[i]));
  ids.forEach((id, task) => (row[task] = (rows.get(id) ?? 0) - top));
  blocks.forEach((block, i) => (block.top = row[tasks[i][0]] - inside[i]));
}
