/**
 * The rows of the automatic layout (`src/taskLayout.ts`) balanced: tasks moved up and down
 * to the middle of their links, whole chains and what stands in the way along with them.
 * Pure, and written on arrays: this is where the layout spends its time.
 */

import { ROW_PITCH } from "./tasks";

/** A link between two tasks, or a part of a long one. */
export interface Segment {
  from: string;
  to: string;
  weight: number;
}

/**
 * What the balancing weighs against a step of a plain link's vertical run: half a step off
 * the middle of the nearest tasks a task is linked to on one side — enough to outweigh the
 * pull of a long link — and a bend in a link that could run straight.
 */
const OFF_MIDDLE = 2;
const BEND = 2;
/** How many times over the tasks are walked at most (it stops once nothing moves). */
const PASSES = 30;
/** The steps tried up and down, besides those that put a link straight. */
const NEAR_STEPS = 4;

/**
 * How many whole rows are left empty between the first and the last of the cards (or
 * rectangles of them), over the whole width of the board: each a top and an end, the gap
 * under it included. Less than a row does not count — a card stands there between two rows.
 */
export function emptyRows(spans: readonly (readonly [number, number])[]): number {
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  let end = sorted.length > 0 ? sorted[0][0] : 0;
  let count = 0;
  for (const [from, to] of sorted) {
    if (from > end) count += Math.floor((from - end) / ROW_PITCH);
    end = Math.max(end, to);
  }
  return count;
}

/** What moves as one: a task, a visual group's column or its whole rectangle. */
export interface Body {
  ids: readonly string[];
  /** The rows its first task may stand in, both ends included. */
  room?: readonly [number, number];
  /** What a step down costs by itself: keeps the drawing compact. */
  weight?: number;
}

/** The first task of the body `below` stands `apart` rows below that of `above` at least. */
export interface Order {
  above: number;
  below: number;
  apart: number;
}

export interface Balance {
  /** What may move, in the order it is tried in; other tasks stand still. */
  bodies: readonly Body[];
  /** Which bodies stand under which ones, by their places in `bodies`. */
  orders: readonly Order[];
  /**
   * Which of the tasks linked to a task on one side it stands at the middle of (see
   * {@link centredOn}).
   */
  middle: (id: string, others: readonly string[]) => readonly string[];
  /** Whether the rows, as they are now, may stand so. */
  allowed?: (rowOf: (id: string) => number) => boolean;
}

/** How many columns the link between two tasks spans. */
export type Reach = (a: string, b: string) => number;

/**
 * Which of the tasks `others`, linked to `id` on one side, it stands at the middle of: those
 * in the nearest column — the eye takes a card for centred by the cards beside it, a link
 * leading farther only goes off somewhere. A task of a visual group — of those in its group,
 * when there are any, so a link leading out does not pull it off them.
 */
export function centredOn(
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
export function reachAmong(cells: ReadonlyMap<string, { slot: number }>): Reach {
  const slotOf = (path: string): number => cells.get(path)?.slot ?? 0;
  return (a, b) => Math.abs(slotOf(a) - slotOf(b));
}

/**
 * The tasks each task stands at the middle of — those after it, then those before —, `null`
 * where it has none: with one link on that side, and where the only one near it has several
 * tasks near itself — it is one of a fan, whose middle is not its own.
 */
function middlesOf(
  ids: readonly string[],
  after: readonly (readonly number[])[],
  before: readonly (readonly number[])[],
  from: Int32Array,
  to: Int32Array,
  middle: Balance["middle"],
): (Int32Array | null)[] {
  const index = new Map(ids.map((id, i) => [id, i]));
  const near = ids.flatMap((id, task) =>
    [after[task].map((l) => to[l]), before[task].map((l) => from[l])].map((side) =>
      side.length < 2
        ? Int32Array.from(side)
        : Int32Array.from(
            middle(
              id,
              side.map((other) => ids[other]),
            ),
            (other) => index.get(other) ?? 0,
          ),
    ),
  );
  return near.map((side, key) => {
    const task = key >> 1;
    if ((key % 2 === 0 ? after : before)[task].length < 2) return null;
    if (side.length > 1) return side;
    const back = near[side[0] * 2 + 1 - (key % 2)];
    return back.length === 1 && back[0] === task ? side : null;
  });
}

/**
 * Moves the tasks (`rows`, changed in place) to the middle of their links: a task several
 * others wait for — or that waits for several — stands halfway between the outer two of
 * those in the nearest column ({@link centredOn}), even when the links get longer for it; a link that is the only
 * one at both its ends stays straight. A body moves alone or with those it is linked to
 * straight, so a chain leading to it comes along, and what stands in the way is pushed on
 * when that is worth it; the bodies' order and the room between them hold.
 */
export function balance(
  rows: Map<string, number>,
  segments: readonly Segment[],
  { bodies, orders, middle, allowed }: Balance,
): void {
  const ids = [...rows.keys()];
  const index = new Map(ids.map((id, i) => [id, i]));
  const row = Float64Array.from(ids, (id) => rows.get(id) ?? 0);
  const at = (id: string): number => index.get(id) ?? 0;

  // The links: their ends, and each task's own ones — those down (after) first.
  const links = segments.filter(({ from, to }) => index.has(from) && index.has(to));
  const from = Int32Array.from(links, (link) => at(link.from));
  const to = Int32Array.from(links, (link) => at(link.to));
  const after: number[][] = ids.map(() => []);
  const before: number[][] = ids.map(() => []);
  links.forEach((_, link) => {
    after[from[link]].push(link);
    before[to[link]].push(link);
  });
  const linksOf = ids.map((_, task) => [...after[task], ...before[task]]);
  /** The links that are the only ones at both their ends: straight, if they can be. */
  const lone = links.map((_, l) => after[from[l]].length === 1 && before[to[l]].length === 1);
  const middles = middlesOf(ids, after, before, from, to, middle);

  const bodyOf = new Int32Array(ids.length).fill(-1);
  const tasksOf = bodies.map((body) => body.ids.map(at));
  tasksOf.forEach((tasks, body) => {
    for (const task of tasks) bodyOf[task] = body;
  });
  const above: Order[][] = bodies.map(() => []);
  const below: Order[][] = bodies.map(() => []);
  for (const order of orders) {
    above[order.below].push(order);
    below[order.above].push(order);
  }

  // The set of bodies being weighed: a list, and a mark on each body in it.
  const mark = new Int32Array(bodies.length);
  let stamp = 0;
  /** `link` is not walked while a set of tasks linked straight is gathered. */
  const cut = new Uint8Array(links.length);
  const add = (set: number[], body: number): void => {
    if (mark[body] === stamp) return;
    mark[body] = stamp;
    set.push(body);
  };
  /** Adds to `set` the bodies reached by straight links from those in it, from `first` on. */
  const addStraight = (set: number[], first: number): void => {
    // The set grows while it is walked.
    for (let i = first; i < set.length; i++) {
      for (const task of tasksOf[set[i]]) {
        for (const link of linksOf[task]) {
          const other = from[link] === task ? to[link] : from[link];
          if (cut[link] || row[other] !== row[task] || bodyOf[other] < 0) continue;
          add(set, bodyOf[other]);
        }
      }
    }
  };

  /** How much the middles and the bends count beside the links' length. */
  let firmness = 0;
  const seen = new Int32Array(ids.length * 2);
  let look = 0;
  /** How much farther off its middle on one side the task gets when the marked bodies move. */
  const offMiddle = (task: number, side: 0 | 1, step: number): number => {
    const key = task * 2 + side;
    if (seen[key] === look) return 0;
    seen[key] = look;
    const middle = middles[key];
    if (!middle) return 0;
    let [lo, hi, nextLo, nextHi] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < middle.length; i++) {
      const other = middle[i];
      const now = row[other];
      const next = bodyOf[other] >= 0 && mark[bodyOf[other]] === stamp ? now + step : now;
      if (now < lo) lo = now;
      if (now > hi) hi = now;
      if (next < nextLo) nextLo = next;
      if (next > nextHi) nextHi = next;
    }
    const own = row[task];
    const next = bodyOf[task] >= 0 && mark[bodyOf[task]] === stamp ? own + step : own;
    return Math.abs(2 * next - nextLo - nextHi) - Math.abs(2 * own - lo - hi);
  };
  /** What moving the marked bodies — `set` — by `step` costs. */
  const costOf = (set: readonly number[], step: number): number => {
    let cost = 0;
    let firm = 0;
    look++;
    for (const body of set) {
      cost += step * (bodies[body].weight ?? 0);
      for (const task of tasksOf[body]) {
        for (const link of linksOf[task]) {
          const out = from[link] === task;
          const other = out ? to[link] : from[link];
          if (bodyOf[other] >= 0 && mark[bodyOf[other]] === stamp) continue;
          const now = Math.abs(row[task] - row[other]);
          const next = Math.abs(row[task] + step - row[other]);
          cost += links[link].weight * (next - now);
          if (lone[link]) firm += BEND * ((next > 0 ? 1 : 0) - (now > 0 ? 1 : 0));
          firm += OFF_MIDDLE * offMiddle(other, out ? 1 : 0, step);
        }
        firm += OFF_MIDDLE * (offMiddle(task, 0, step) + offMiddle(task, 1, step));
      }
    }
    return cost + firmness * firm;
  };
  /**
   * The bodies of `set` and those they push on when moved by `step`, marked — `straight`:
   * with those they are linked to straight; `null` when one of them has no room to go.
   */
  const pushed = (set: readonly number[], step: number, straight: boolean): number[] | null => {
    stamp++;
    const out: number[] = [];
    for (const body of set) add(out, body);
    // The set grows while it is walked.
    for (let i = 0; i < out.length; i++) {
      const body = out[i];
      const next = row[tasksOf[body][0]] + step;
      const { room } = bodies[body];
      if (room && (next < room[0] || next > room[1])) return null;
      for (const order of (step < 0 ? above : below)[body]) {
        const other = step < 0 ? order.above : order.below;
        if (mark[other] === stamp) continue;
        const stands = row[tasksOf[other][0]];
        if ((step < 0 ? next - stands : stands - next) >= order.apart) continue;
        const first = out.length;
        add(out, other);
        if (straight) addStraight(out, first);
      }
    }
    return out;
  };
  const shift = (set: readonly number[], step: number): void => {
    for (const body of set) for (const task of tasksOf[body]) row[task] += step;
  };
  const isAllowed = (set: readonly number[], step: number): boolean => {
    if (!allowed) return true;
    shift(set, step);
    const fine = allowed((id) => row[at(id)]);
    shift(set, -step);
    return fine;
  };
  /** Moves the bodies of `set` to where the cost is the least; what moved, if anything did. */
  const settle = (set: readonly number[]): number[] | null => {
    const steps = new Set<number>();
    for (let step = 1; step <= NEAR_STEPS; step++) steps.add(step).add(-step);
    for (const body of set) {
      for (const task of tasksOf[body]) {
        for (const link of linksOf[task]) {
          steps.add(row[from[link] === task ? to[link] : from[link]] - row[task]);
        }
      }
    }
    steps.delete(0);
    let gain = 0;
    let best: { set: number[]; step: number } | null = null;
    for (const step of steps) {
      for (const straight of [false, true]) {
        const all = pushed(set, step, straight);
        if (!all) continue;
        const won = -costOf(all, step);
        if (won > gain + 1e-6 && isAllowed(all, step)) [gain, best] = [won, { set: all, step }];
        if (all.length === set.length) break;
      }
    }
    if (!best) return null;
    shift(best.set, best.step);
    return best.set;
  };

  // The sets that would not move, by a hash of their bodies, and when they were tried; a
  // set is worth trying again once something near one of its bodies has moved since.
  const hashes = bodies.map((_, i) => [Math.imul(i + 1, 0x9e3779b1), Math.imul(i + 7, 0x85ebca6b)]);
  const stir = (value: number): number => {
    const mixed = Math.imul(value ^ (value >>> 15), 0x2c1b3c6d);
    return (mixed ^ (mixed >>> 13)) & 0x3ffffff;
  };
  const keys = hashes.map(([a, b]) => [stir(a), stir(b)]);
  const keyOf = (set: readonly number[]): number => {
    let [high, low] = [0, 0];
    for (const body of set) {
      high ^= keys[body][0];
      low ^= keys[body][1];
    }
    return high * 0x4000000 + low;
  };
  const stirred = new Int32Array(bodies.length);
  let time = 1;
  const stirAround = (moved: readonly number[]): void => {
    time++;
    for (const body of moved) {
      stirred[body] = time;
      for (const order of above[body]) stirred[order.above] = time;
      for (const order of below[body]) stirred[order.below] = time;
      for (const task of tasksOf[body]) {
        for (const link of linksOf[task]) {
          const other = from[link] === task ? to[link] : from[link];
          if (bodyOf[other] >= 0) stirred[bodyOf[other]] = time;
          // A middle is shared by all the tasks it is taken of.
          for (const next of linksOf[other]) {
            const far = bodyOf[from[next] === other ? to[next] : from[next]];
            if (far >= 0) stirred[far] = time;
          }
        }
      }
    }
  };

  const order = tasksOf.flat();
  // First only where the links get no longer: that keeps the drawing compact.
  for (firmness of [0.01, 1]) {
    const tried = new Map<number, number>();
    for (let pass = 0, sure = true; pass < PASSES; pass++) {
      let moved = false;
      for (const task of order) {
        const own = linksOf[task];
        const cuts: (readonly number[])[] = [own, [], after[task], before[task]];
        if (own.length > 2) for (const link of own) cuts.push([link]);
        for (const without of cuts) {
          for (const link of without) cut[link] = 1;
          stamp++;
          const set: number[] = [];
          add(set, bodyOf[task]);
          addStraight(set, 0);
          for (const link of without) cut[link] = 0;
          // The tasks of a chain make the same set each: once until something moves.
          const key = keyOf(set);
          const last = tried.get(key);
          if (last !== undefined && set.every((body) => stirred[body] <= last)) continue;
          tried.set(key, time);
          const settled = settle(set);
          if (!settled) continue;
          moved = true;
          stirAround(settled);
        }
      }
      // What is far from anything moved was taken for settled: once more over all of it.
      if (!moved && sure) break;
      sure = !moved;
      if (sure) tried.clear();
    }
  }
  ids.forEach((id, i) => rows.set(id, row[i]));
}
