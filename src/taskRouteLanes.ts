/**
 * The second step of routing the tasks boards' arrows (`taskRoutes.ts`): the lines of one
 * corridor. `bundle` decides which arrows lie on one line — only those every source of
 * which is linked to every target — and `arrangeAcross` / `arrangeDown` put the lines on
 * **lanes** side by side, in the order that crosses least and never lets the ends of two
 * lines run into one.
 */

import { Arrow, Border, Corridor, Corridors, groupBy, Linked, roomIn, Side } from "@/taskRouteGrid";

/** A stretch of a line along a corridor, and the sides the lines at its ends lie on. */
export interface Stretch {
  lo: number;
  hi: number;
  loSide: Side;
  hiSide: Side;
}

/** An arrow's stretch along a corridor. */
export interface Run extends Stretch {
  arrow: Arrow;
  /** It goes from `hi` to `lo`. */
  back: boolean;
  /** The cards a reader may come onto it from, and those its line leads to. */
  sources: ReadonlySet<number>;
  targets: ReadonlySet<number>;
  /** Where it lies, once arranged: one piece, or several with jogs between. */
  pieces: Piece[];
}

/** A run, or a part of it, on its strand; without a run — a line that lies there already. */
export interface Piece extends Stretch {
  run?: Run;
  strand: Strand;
}

/** A line along a corridor without a break, on a lane of its own while others run beside. */
export interface Strand {
  pieces: Piece[];
  lo: number;
  hi: number;
  turns: Turn[];
  /** Its lane, from the left (from the top), and where that is. */
  lane: number;
  at: number;
}

/** A place some arrows of a strand turn off at, and the side they turn to. */
interface Turn {
  at: number;
  side: Side;
  /** They turn to the strand beside it, where their line goes on: a **jog**. */
  jog: boolean;
}

// ---------- What lies on one line ----------

/** Sharing a line must save this much ink, px. */
const WORTH = 1;
/** Savings closer than this are a tie. */
const TIE = 0.5;
/** Sets of targets tried for a bus, at most: a guard for a corridor of very many arrows. */
const BUSES_MAX = 64;

/**
 * Puts the arrows of a corridor on shared lines: first those into one card, or from
 * several into several, then what is left of one card's — the group saving the most ink
 * before the others. Returns the arrows of each line.
 */
export function bundle(runs: readonly Run[], linked: Linked): Run[][] {
  const lines: Run[][] = [];
  let left = [...runs];
  for (const groupsOf of [intoTargets, fromSources]) {
    for (;;) {
      let best: Run[] = [];
      let most = WORTH;
      for (const group of groupsOf(left, linked).flatMap((each) => connected(each, -0.5))) {
        const line = honest(group, linked);
        const saved = savedInk(line);
        if (saved > most + TIE) {
          most = saved;
          best = line;
        }
      }
      if (best.length === 0) break;
      lines.push(best);
      left = left.filter((run) => !best.includes(run));
    }
  }
  lines.push(...left.map((run) => [run]));
  // Lines that meet may still be one: a card's trunk and a bus leading where it does, the
  // branches of a trunk up and down.
  const parts = (line: readonly Run[]): number => connected(line, 0.5).length;
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const both = [...lines[i], ...lines[j]];
      if (parts(both) === parts(lines[i]) + parts(lines[j])) continue;
      if (honest(both, linked).length < both.length) continue;
      lines[i] = both;
      lines.splice(j, 1);
      // The longer line may meet others by now.
      j = i;
    }
  }
  for (const line of lines) {
    const sources = new Set(line.flatMap((run) => [...run.sources]));
    const targets = new Set(line.flatMap((run) => [...run.targets]));
    for (const run of line) Object.assign(run, { sources, targets });
  }
  return lines;
}

/** The runs in groups that lie end to end, or nearer: `reach` — the gap still bridged. */
function connected(runs: readonly Run[], reach: number): Run[][] {
  const groups: Run[][] = [];
  let end = -Infinity;
  for (const run of [...runs].sort((p, q) => p.lo - q.lo || p.hi - q.hi)) {
    if (run.lo < end + reach) groups[groups.length - 1].push(run);
    else groups.push([run]);
    end = Math.max(end, run.hi);
  }
  return groups;
}

/** The runs of a group, taken one by one, that may share a line: all its ends are linked. */
function honest(group: readonly Run[], linked: Linked): Run[] {
  const sources = new Set<number>();
  const targets = new Set<number>();
  return group.filter((run) => {
    const from = [...run.sources].filter((source) => !sources.has(source));
    const to = [...run.targets].filter((target) => !targets.has(target));
    const fits =
      from.every((source) => [...targets, ...to].every((target) => linked(source, target))) &&
      to.every((target) => [...sources].every((source) => linked(source, target)));
    if (!fits) return false;
    from.forEach((source) => sources.add(source));
    to.forEach((target) => targets.add(target));
    return true;
  });
}

const fromSources = (runs: readonly Run[]): Run[][] => groupBy(runs, ({ arrow }) => arrow.from);

/** The arrows into each target, and those of all the sources linked to several targets. */
function intoTargets(runs: readonly Run[], linked: Linked): Run[][] {
  const groups = groupBy(runs, ({ arrow }) => arrow.to);
  const targets = groups.map(([{ arrow }]) => arrow.to);
  const sources = [...new Set(runs.map(({ arrow }) => arrow.from))];
  // The sets of targets worth trying are the sources' own and their intersections.
  const sets: number[][] = [];
  const seen = new Set<string>();
  const consider = (set: number[]): void => {
    const key = set.join();
    if (set.length < 2 || sets.length >= BUSES_MAX || seen.has(key)) return;
    seen.add(key);
    sets.push(set);
  };
  const own = sources.map((source) => targets.filter((target) => linked(source, target)));
  own.forEach(consider);
  // Grows while it is walked, up to the guard.
  for (const set of sets) for (const other of own) consider(set.filter((t) => other.includes(t)));
  for (const set of sets) {
    const from = sources.filter((source) => set.every((target) => linked(source, target)));
    if (from.length < 2) continue;
    groups.push(runs.filter(({ arrow }) => from.includes(arrow.from) && set.includes(arrow.to)));
  }
  return groups;
}

/** The length of line the runs save by lying on one. */
const savedInk = (runs: readonly Run[]): number =>
  connected(runs, 0).reduce((saved, group) => {
    const total = group.reduce((sum, { lo, hi }) => sum + hi - lo, 0);
    return saved + total - (Math.max(...group.map(({ hi }) => hi)) - group[0].lo);
  }, 0);

// ---------- The strands ----------

/** Turns this close lie on one line. */
const SAME_PLACE = 3;

function strandOf(stretches: readonly Omit<Piece, "strand">[]): Strand {
  const strand: Strand = { pieces: [], lo: Infinity, hi: -Infinity, turns: [], lane: 0, at: 0 };
  const turn = (at: number, side: Side, run?: Run): void => {
    if (strand.turns.some((each) => each.side === side && Math.abs(each.at - at) < 0.5)) return;
    strand.turns.push({ at, side, jog: run !== undefined && at !== run.lo && at !== run.hi });
  };
  for (const stretch of stretches) {
    strand.pieces.push({ ...stretch, strand });
    strand.lo = Math.min(strand.lo, stretch.lo);
    strand.hi = Math.max(strand.hi, stretch.hi);
    turn(stretch.lo, stretch.loSide, stretch.run);
    turn(stretch.hi, stretch.hiSide, stretch.run);
  }
  return strand;
}

/** The strands of a line's arrows: one for each stretch of it without a break. */
const strandsOf = (line: readonly Run[]): Strand[] =>
  connected(line, 0.5).map((runs) =>
    strandOf(
      runs.map((run) => ({ run, lo: run.lo, hi: run.hi, loSide: run.loSide, hiSide: run.hiSide })),
    ),
  );

/** Hands the runs their pieces, once the strands stand. */
function settle(strands: readonly Strand[]): void {
  for (const { pieces } of strands) for (const piece of pieces) piece.run?.pieces.push(piece);
}

/** Whether some arrow of the strand passes a place on its way, rather than turning there. */
const flows = (strand: Strand, at: number): boolean =>
  strand.pieces.some((piece) => piece.lo + 0.5 < at && at < piece.hi - 0.5);

/** The turns of `a` and of `b` towards each other at one place, while `a` stands before `b`. */
const meetings = (a: Strand, b: Strand): Turn[] =>
  a.turns.filter(
    (p) => p.side > 0 && b.turns.some((q) => q.side < 0 && Math.abs(p.at - q.at) < SAME_PLACE),
  );

/** Whether two strands may not share a lane. */
const interact = (a: Strand, b: Strand): boolean =>
  Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) > 0.5 ||
  meetings(a, b).length > 0 ||
  meetings(b, a).length > 0;

// ---------- The order of the lanes ----------

/** What it costs that one strand stands before (left of, above) another. */
type Weigh = (a: Strand, b: Strand) => number;

const crossings: Weigh = (a, b) =>
  a.turns.filter(({ at, side }) => side > 0 && flows(b, at)).length +
  b.turns.filter(({ at, side }) => side < 0 && flows(a, at)).length;

interface Order {
  strands: Strand[];
  cost: number;
}

/** An order of strands none of them is better off elsewhere in. */
function bestOrder(strands: readonly Strand[], weigh: Weigh): Order {
  const cost = strands.map((a) => strands.map((b) => (a === b ? 0 : weigh(a, b))));
  const order = strands.map((_, index) => index);
  for (let round = 0; round < 20; round++) {
    let moved = false;
    for (let i = 0; i < order.length; i++) {
      const item = order[i];
      let to = i;
      let least = 0;
      // Walking the item away from its place, the cost changes neighbour by neighbour.
      for (const step of [1, -1]) {
        let change = 0;
        for (let j = i + step; j >= 0 && j < order.length; j += step) {
          const other = order[j];
          change += step * (cost[other][item] - cost[item][other]);
          if (change < least) {
            least = change;
            to = j;
          }
        }
      }
      if (to === i) continue;
      order.splice(i, 1);
      order.splice(to, 0, item);
      moved = true;
    }
    if (!moved) break;
  }
  let total = 0;
  order.forEach((a, i) => order.slice(i + 1).forEach((b) => (total += cost[a][b])));
  return { strands: order.map((index) => strands[index]), cost: total };
}

const costOf = (order: readonly Strand[], weigh: Weigh): number =>
  order.reduce((sum, a, i) => order.slice(i + 1).reduce((more, b) => more + weigh(a, b), sum), 0);

/** The strands in groups that care for each other's lanes, directly or through others. */
function components(strands: readonly Strand[]): Strand[][] {
  const left = [...strands].sort((a, b) => a.lo - b.lo || a.hi - b.hi);
  const out: Strand[][] = [];
  while (left.length > 0) {
    const group = left.splice(0, 1);
    for (const strand of group) {
      for (let i = left.length - 1; i >= 0; i--) {
        if (interact(strand, left[i])) group.push(...left.splice(i, 1));
      }
    }
    out.push(group.sort((a, b) => a.lo - b.lo || a.hi - b.hi));
  }
  return out;
}

/** Crossings let go of, at most, to fit the lanes into their room. */
const SLACK_MAX = 3;

/**
 * Numbers the lanes of ordered strands from 0, as few as it can: a strand goes past those
 * it is cheaper to stand after, and off the lanes of those it may not share one with. When
 * the corridor has no `room` for so many, an order worth a crossing or two is given up.
 * `separate` — whether two strands may not share a lane.
 * Returns how many lanes there are.
 */
function pack(
  strands: readonly Strand[],
  weigh: Weigh,
  room: number,
  separate: (a: Strand, b: Strand) => boolean = interact,
): number {
  const apart = strands.map((a) => strands.map((b) => a !== b && separate(a, b)));
  /** What it saves that a strand stands before a later one. */
  const gain = strands.map((a, i) =>
    strands.map((b, j) => (i < j && apart[i][j] ? weigh(b, a) - weigh(a, b) : 0)),
  );
  let count = 0;
  for (let slack = 0; slack <= SLACK_MAX && (slack === 0 || count > room); slack++) {
    /** The longest chain of strands each of which must stand after the one before. */
    const chain = strands.map(() => 1);
    for (let i = strands.length - 1; i >= 0; i--) {
      gain[i].forEach((saves, j) => {
        if (saves > slack) chain[i] = Math.max(chain[i], 1 + chain[j]);
      });
    }
    let left = strands.map((_, i) => i).sort((i, j) => chain[j] - chain[i] || i - j);
    for (count = 0; left.length > 0; count++) {
      const lane: number[] = [];
      for (const j of left) {
        if (left.some((i) => gain[i][j] > slack)) continue;
        if (lane.every((i) => !apart[i][j])) lane.push(j);
      }
      for (const i of lane) strands[i].lane = count;
      left = left.filter((i) => !lane.includes(i));
    }
  }
  return count;
}

/** The distance between lanes, at most; and at least, while the corridor has room for it. */
const LANE_STEP = 8;
const LANE_NEAR = 6;

/** The distance between `count` lanes of a corridor. */
function laneStep({ half, most }: Corridor, count: number): number {
  if (count < 2) return 0;
  const near = Math.min(LANE_NEAR, (2 * most) / (count - 1));
  return Math.min(LANE_STEP, Math.max(near, (2 * half) / (count - 1)));
}

/** A line keeps this off a border it runs beside, px, while the corridor has room for it. */
const BORDER_CLEAR = 8;
/** Where it has not, it is content with a part of that; and with lanes nearer each other. */
const CLEARS = [1, 0.6, 0.4];
const STEPS = [1, 0.85, 0.75, 0.6];
const STEP_MIN = 3;
/** The places tried for the first lane stand this far apart, px. */
const PLACE_STEP = 0.5;

/** Whether a strand runs beside a border for some of its way. */
const passes = (strand: Strand, { lo, hi }: Border): boolean =>
  Math.min(strand.hi, hi) - Math.max(strand.lo, lo) > 1;

/**
 * Sets the places of the lanes, `step` apart round the corridor's middle — or, where a lane
 * would run along a border, the nearest places off it. `axis` — the lane that is on the
 * middle and stays there.
 */
function placeLanes(
  { center, most }: Corridor,
  lanes: readonly (readonly Strand[])[],
  step: number,
  borders: readonly Border[],
  axis?: number,
): void {
  const wanted = lanes.map((_, i) => center + (i - (axis ?? (lanes.length - 1) / 2)) * step);
  /** The borders the lines of each lane pass by. */
  const beside = lanes.map((strands, i) =>
    borders
      .filter((border) => strands.some((strand) => passes(strand, border)))
      .flatMap(({ at }) => (i === axis ? [] : [at])),
  );
  const full = Math.min(BORDER_CLEAR, most * 0.75);
  /** The place nearest to `at` in a direction that is `clear` of the lane's borders. */
  const past = (lane: number, at: number, ahead: Side, clear: number): number => {
    for (;;) {
      const border = beside[lane].find((each) => Math.abs(each - at) < clear - 0.01);
      if (border === undefined) return at;
      at = border + ahead * clear;
    }
  };
  const lay = (first: number, apart: number, clear: number): number[] => {
    const places: number[] = [];
    const from = axis ?? 0;
    places[from] = past(from, first, 1, clear);
    for (let i = from + 1; i < lanes.length; i++) {
      places[i] = past(i, places[i - 1] + apart, 1, clear);
    }
    for (let i = from - 1; i >= 0; i--) places[i] = past(i, places[i + 1] - apart, -1, clear);
    return places;
  };
  let best = wanted;
  if (wanted.some((at, i) => past(i, at, 1, full) !== at)) {
    const firsts = axis === undefined ? [] : [center];
    for (let at = center - most; axis === undefined && at <= center + most; at += PLACE_STEP) {
      firsts.push(at);
    }
    let least = Infinity;
    for (const clear of CLEARS.map((part) => part * full)) {
      for (const apart of STEPS.map((part) => part * step)) {
        if (apart < Math.min(step, STEP_MIN)) continue;
        for (const first of firsts) {
          const places = lay(first, apart, clear);
          if (places[0] < center - most - 0.01) continue;
          if (places[places.length - 1] > center + most + 0.01) continue;
          const given = full - clear + step - apart;
          const cost = places.reduce((sum, at, i) => sum + Math.abs(at - wanted[i]) + given, 0);
          if (cost >= least - 1e-6) continue;
          least = cost;
          best = places;
        }
      }
    }
  }
  lanes.forEach((strands, i) => strands.forEach((strand) => (strand.at = best[i])));
}

// ---------- The lines across ----------

/**
 * Sets the places of the lines along a corridor across. `middle` — what stands on the
 * middle line of a row already: the arrows straight along it and the cards' ports.
 */
export function arrangeAcross(
  corridor: Corridor,
  lines: readonly Run[][],
  middle: readonly Stretch[],
  borders: readonly Border[],
): void {
  const { center } = corridor;
  const room = roomIn(corridor, 4);
  const strands = lines.flatMap(strandsOf);
  const axis = middle.length > 0 ? strandOf(middle) : null;
  // The middle's lane stays where it is, so a line that must give way to a border there
  // takes another one.
  const givesWay = (strand: Strand): boolean =>
    borders.some((border) => Math.abs(border.at - center) < BORDER_CLEAR && passes(strand, border));
  const separate = (a: Strand, b: Strand): boolean =>
    interact(a, b) || (a === axis && givesWay(b)) || (b === axis && givesWay(a));
  for (const group of components(axis ? [...strands, axis] : strands)) {
    const count = pack(bestOrder(group, crossings).strands, crossings, room, separate);
    const lanes: Strand[][] = Array.from({ length: count }, () => []);
    for (const strand of group) lanes[strand.lane].push(strand);
    if (axis && group.includes(axis)) {
      const reach = Math.max(1, axis.lane, count - 1 - axis.lane);
      placeLanes(corridor, lanes, Math.min(10, corridor.most / reach), borders, axis.lane);
    } else placeLanes(corridor, lanes, laneStep(corridor, count), borders);
  }
  settle(strands);
}

// ---------- The lines down ----------

/** A false link costs more than any number of crossings. */
const FALSE_LINK = 1000;
/** A trunk whose branches up and down stand apart; a line changing its lane on its way. */
const FORK = 0.9;
const JOG = 0.5;
/** Cuts made in one knot of strands, at most. */
const CUTS_MAX = 12;
/** The heights tried for a jog on either side of the place it is made for. */
const JOG_PLACES = 4;
/** A jog keeps this off every other line across the gap. */
const JOG_CLEAR = 5;

/**
 * Sets the places of the lines down a gap between columns. A strand turning right at a
 * height another turns left at must stand right of it — else their ends lie on one line and
 * read as a link between the cards at its two sides. Where the ends ask for opposite
 * orders, a strand makes a jog: it changes its lane at a free height between them.
 * `passing` — the heights other lines go over the gap at. A jog keeps off the borders across
 * as it does off them.
 */
export function arrangeDown(
  corridor: Corridor,
  lines: readonly Run[][],
  passing: readonly number[],
  borders: Corridors["borders"],
): void {
  const { center } = corridor;
  const over = borders.across.filter(({ lo, hi }) => lo < center && center < hi);
  const taken = [...passing, ...over.map(({ at }) => at)];
  const room = roomIn(corridor, 5);
  const arranged: { strands: Strand[]; count: number }[] = [];
  const knots = components(lines.flatMap(strandsOf));
  for (let knot = knots.pop(); knot; knot = knots.pop()) {
    const { strands } = untangle(knot, taken);
    const looser = loosen(knot, strands);
    if (looser) knots.push(...components(looser));
    else arranged.push({ strands, count: pack(strands, tangles, room) });
  }
  const most = Math.max(...arranged.map(({ count }) => count));
  const lanes: Strand[][] = Array.from({ length: most }, () => []);
  for (const { strands, count } of arranged) {
    const shift = Math.floor((most - count) / 2);
    for (const strand of strands) lanes[strand.lane + shift].push(strand);
    settle(strands);
  }
  placeLanes(corridor, lanes, laneStep(corridor, most), borders.down);
}

const tangles: Weigh = (a, b) => {
  // The two parts of a line that jogs stand as it turns.
  if (meetings(b, a).some(({ jog }) => jog)) return 10 * FALSE_LINK;
  return crossings(a, b) + FALSE_LINK * meetings(a, b).filter(({ jog }) => !jog).length;
};

/** The best order of a knot of strands, some of them cut where that helps. */
function untangle(knot: readonly Strand[], passing: readonly number[]): Order {
  let best = bestOrder(knot, tangles);
  for (let i = 0; i < CUTS_MAX; i++) {
    const next = bestCut(best, passing);
    if (!next || next.cost >= best.cost - 1e-9) break;
    best = next;
  }
  return best;
}

/**
 * The cut that helps an order of strands the most: a trunk's branches up and down go apart,
 * or, where the ends of two strands make a false link, one of them makes a jog.
 */
function bestCut({ strands, cost }: Order, passing: readonly number[]): Order | null {
  /** What the cuts made before cost, on top of the order. */
  const paid = cost - costOf(strands, tangles);
  let best: Order | null = null;
  const consider = (strand: Strand, parts: readonly Strand[], price: number): void => {
    const others = strands.filter((each) => each !== strand);
    const order = bestOrder([...others, ...parts], tangles);
    order.cost += paid + price;
    if (!best || order.cost < best.cost - 1e-9) best = order;
  };
  for (const strand of strands) {
    for (const at of new Set(strand.pieces.map(({ hi }) => hi))) {
      if (at > strand.hi - 1 || flows(strand, at)) continue;
      const parts = [
        strandOf(strand.pieces.filter(({ hi }) => hi <= at + 0.5)),
        strandOf(strand.pieces.filter(({ hi }) => hi > at + 0.5)),
      ];
      consider(strand, parts, FORK);
    }
  }
  const clash = clashOf(strands);
  if (!clash) return best;
  const taken = strands.flatMap(({ turns }) => turns.map(({ at }) => at));
  const places = freeHeights([...passing, ...taken]);
  for (const strand of [clash.first, clash.second]) {
    /** A jog, less the crossings counted twice: a strand passing it lies between or not. */
    const price = (at: number): number =>
      JOG - strands.filter((each) => each !== strand && flows(each, at)).length;
    const inside = places.filter((y) => strand.lo + JOG_CLEAR < y && y < strand.hi - JOG_CLEAR);
    const above = inside.filter((y) => y < clash.at).slice(-JOG_PLACES);
    const below = inside.filter((y) => y > clash.at).slice(0, JOG_PLACES);
    for (const side of [-1, 1] as const) {
      for (const at of [...above, ...below]) {
        consider(strand, jogged(strand, at, side), price(at));
      }
      // Aside for the place alone, and back.
      for (const from of above.slice(-1)) {
        for (const to of below.slice(0, 1)) {
          const [upper, rest] = jogged(strand, from, side);
          const parts = [upper, ...jogged(rest, to, -side as Side)];
          consider(strand, parts, price(from) + price(to));
        }
      }
    }
  }
  return best;
}

/** Halfway between the heights taken, where a jog has room. */
function freeHeights(taken: readonly number[]): number[] {
  const sorted = [...taken].sort((a, b) => a - b);
  return sorted.flatMap((lo, i) => {
    const hi = sorted[i + 1] ?? lo;
    return hi - lo > 2 * JOG_CLEAR ? [(lo + hi) / 2] : [];
  });
}

/** The first two strands of an order whose ends make a false link, and its height. */
function clashOf(strands: readonly Strand[]): { first: Strand; second: Strand; at: number } | null {
  for (let i = 0; i < strands.length; i++) {
    for (let j = i + 1; j < strands.length; j++) {
      const [first, second] = [strands[i], strands[j]];
      const end = meetings(first, second).find(({ jog }) => !jog);
      if (end) return { first, second, at: end.at };
    }
  }
  return null;
}

/**
 * A strand cut at a height it passes, its upper part first: they stand on lanes of their
 * own, joined by a jog. `side` — which way the lower part stands from the upper one.
 */
function jogged(strand: Strand, at: number, side: Side): Strand[] {
  const back = -side as Side;
  const upper: Omit<Piece, "strand">[] = [];
  const lower: Omit<Piece, "strand">[] = [];
  for (const { run, lo, hi, loSide, hiSide } of strand.pieces) {
    const passes = lo < at && at < hi;
    if (lo < at) {
      upper.push({ run, lo, hi: Math.min(hi, at), loSide, hiSide: passes ? side : hiSide });
    }
    if (hi > at) {
      lower.push({ run, lo: Math.max(lo, at), hi, loSide: passes ? back : loSide, hiSide });
    }
  }
  return [strandOf(upper), strandOf(lower)];
}

/**
 * Where no jog undid a false link in the order a knot got — two lines both come from one
 * card and lead into the card next to it — one of the lines lets the arrows with an end
 * there go on their own. Returns the strands to order anew.
 */
function loosen(knot: readonly Strand[], order: readonly Strand[]): Strand[] | null {
  const clash = clashOf(order);
  if (!clash) return null;
  const { first, second, at } = clash;
  for (const [strand, side] of [
    [first, 1],
    [second, -1],
  ] as const) {
    const ends = strand.pieces.filter(
      ({ lo, hi, loSide, hiSide }) =>
        (loSide === side && Math.abs(lo - at) < SAME_PLACE) ||
        (hiSide === side && Math.abs(hi - at) < SAME_PLACE),
    );
    const loose = new Set(ends.map(({ run }) => run));
    const whole = knot.find(({ pieces }) => pieces.some(({ run }) => loose.has(run)));
    const runs = (whole?.pieces ?? []).flatMap(({ run }) => run ?? []);
    const rest = runs.filter((run) => !loose.has(run));
    if (rest.length === 0) continue;
    return [
      ...knot.filter((each) => each !== whole),
      ...strandsOf(runs.filter((run) => loose.has(run))),
      ...strandsOf(rest),
    ];
  }
  return null;
}
