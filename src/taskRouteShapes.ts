/**
 * The first step of routing the tasks boards' arrows (`taskRoutes.ts`): each arrow's
 * **shape** — its way over the grid, never across a card. Every arrow takes the cheapest
 * one among the others': the least new line, the fewest bends and crossings. A line drawn
 * already for its source or into its target costs it little, so such arrows gather on one
 * way — and a group of them moves together when all are better off elsewhere.
 */

import { Arrow, Corridors, groupBy, kin, roomIn, Side } from "@/taskRouteGrid";

/**
 * Straight along a row; with one bend — along the source's row to a gap, down it and along
 * the target's row; or around — down the gap after the source, along a corridor across, and
 * down the gap before the target. Going around, it may also stay on the source's row up to
 * a farther gap, or come onto the target's row in a nearer one: where its kin do.
 */
export interface Shape {
  kind: "straight" | "bend" | "around";
  /** The gap it bends in; the corridor across it goes by. */
  at: number;
  /** Going around: the gaps it leaves and comes by, when not those next to its cards. */
  out?: number;
  into?: number;
}

/** A line across the grid. */
interface Across {
  arrow: Arrow;
  /** The corridor's index; past them all — a row's middle line, from a port or into one. */
  track: number;
  y: number;
  lo: number;
  hi: number;
  /** The column gaps it passes from side to side. */
  first: number;
  last: number;
}

/** A line down a column gap, and the sides its ends' lines across lie on. */
interface Down {
  arrow: Arrow;
  gap: number;
  lo: number;
  hi: number;
  loSide: Side;
  hiSide: Side;
}

/** A shape an arrow could take, as lines on the grid. */
interface Draft {
  arrow: Arrow;
  shape: Shape;
  across: Across[];
  down: Down[];
  /** What it costs wherever the other arrows are. */
  own: number;
}

/** What a shape costs, in px of a new line. */
const COST = {
  /** A px of its way — and, on top of that, of a line its kin have not drawn already. */
  way: 0.25,
  ink: 0.75,
  /** A px down that is gone up again, or the other way round. */
  detour: 0.75,
  bend: 30,
  crossing: 70,
  /** Where a line across goes (see `Corridors.room`): the top is a last resort. */
  open: 0,
  tight: 10,
  top: 60,
  /** A line more than a corridor holds. */
  crowd: 150,
};

/** Costs closer than this are a tie: a fraction of a pixel must not swap a shape. */
const TIE = 0.5;
/** Rounds of the arrows trying their shapes anew among the others'. */
const ROUNDS = 4;

/** The shapes of the arrows, given in the order they are to choose in. */
export function chooseShapes(corridors: Corridors, arrows: readonly Arrow[]): Map<Arrow, Shape> {
  const board = new Board(corridors, arrows);
  const joints = jointsOf(arrows);
  const drafts = new Map(arrows.map((arrow) => [arrow, draftsOf(corridors, arrow, joints(arrow))]));
  const chosen = new Map<Arrow, Draft>();
  /** The cheapest shape of an arrow that is off the board; `current` wins a tie. */
  const cheapest = (arrow: Arrow, current?: Draft): Draft => {
    const options = drafts.get(arrow) as Draft[];
    let best = current;
    let least = current ? board.costOf(current) : Infinity;
    for (const draft of options) {
      if (draft.own >= least) break;
      if (draft === current || board.blocks(draft)) continue;
      const cost = board.costOf(draft, least);
      if (cost < least - TIE) {
        best = draft;
        least = cost;
      }
    }
    return best ?? options[0];
  };
  const settle = (arrow: Arrow): boolean => {
    const current = chosen.get(arrow);
    if (current && drafts.get(arrow)?.length === 1) return false;
    if (current) board.take(current);
    const next = cheapest(arrow, current);
    board.put(next);
    chosen.set(arrow, next);
    return next !== current;
  };
  /** Arrows on one line stay there, moved one by one: a group tries its shapes together. */
  const settleTogether = (group: readonly Arrow[]): boolean => {
    const now = group.map((arrow) => chosen.get(arrow) as Draft);
    now.forEach((draft) => board.take(draft));
    /** Lays the group out, unless that costs more than `limit`. */
    const lay = (pick: (i: number) => Draft, limit: number): { laid: Draft[]; cost: number } => {
      const laid: Draft[] = [];
      let cost = 0;
      for (let i = 0; i < group.length && cost < limit; i++) {
        const draft = pick(i);
        cost += board.costOf(draft, limit - cost);
        board.put(draft);
        laid.push(draft);
      }
      laid.forEach((draft) => board.take(draft));
      return { laid, cost };
    };
    let best = lay((i) => now[i], Infinity);
    const tried = new Set<string>();
    let moved = false;
    for (const shape of now.flatMap(({ arrow, shape: own }) => [
      own,
      ...(drafts.get(arrow) as Draft[]).slice(0, 2).map((draft) => draft.shape),
    ])) {
      const key = `${shape.kind} ${shape.at} ${shape.out} ${shape.into}`;
      if (tried.has(key)) continue;
      tried.add(key);
      const trial = lay((i) => {
        const same = drafts.get(group[i])?.find((draft) => sameShape(draft.shape, shape));
        return same && !board.blocks(same) ? same : cheapest(group[i]);
      }, best.cost - TIE);
      if (trial.cost < best.cost - TIE) {
        best = trial;
        moved = true;
      }
    }
    for (const draft of best.laid) {
      board.put(draft);
      chosen.set(draft.arrow, draft);
    }
    return moved;
  };

  const groups = [...groupBy(arrows, ({ to }) => to), ...groupBy(arrows, ({ from }) => from)];
  for (let round = 0; round < ROUNDS; round++) {
    const moved = arrows.map(settle).some(Boolean);
    if (!moved && round > 0) break;
    const together = groups.filter((group) => group.length > 1).map(settleTogether);
    if (!moved && !together.some(Boolean)) break;
  }
  return new Map([...chosen].map(([arrow, { shape }]) => [arrow, shape]));
}

const sameShape = (a: Shape, b: Shape): boolean =>
  a.kind === b.kind && a.at === b.at && a.out === b.out && a.into === b.into;

/** The gaps an arrow's kin turn by: they lead on from there, or up to there, as one line. */
interface Joints {
  /** Those before the other targets of its source; those after the other sources of its target. */
  out: number[];
  into: number[];
}

function jointsOf(arrows: readonly Arrow[]): (arrow: Arrow) => Joints {
  const [before, after] = [new Map<number, Set<number>>(), new Map<number, Set<number>>()];
  const add = (gaps: Map<number, Set<number>>, card: number, gap: number): void => {
    gaps.set(card, (gaps.get(card) ?? new Set()).add(gap));
  };
  for (const { from, to, fromCell, toCell } of arrows) {
    add(before, from, toCell.slot);
    add(after, to, fromCell.slot + 1);
  }
  return ({ from, to }) => ({
    out: [...(before.get(from) ?? [])],
    into: [...(after.get(to) ?? [])],
  });
}

/** The shapes an arrow could take, by their own cost. */
function draftsOf(corridors: Corridors, arrow: Arrow, joints: Joints): Draft[] {
  const { columns, across, firstRow, free, level, room } = corridors;
  const { x1, y1, x2, y2 } = arrow;
  const { slot: fromSlot, row: fromRow } = arrow.fromCell;
  const { slot: toSlot, row: toRow } = arrow.toCell;
  /** The gap after the source, and the one before the target. */
  const out = fromSlot + 1;
  const into = toSlot;
  const drafts: Draft[] = [];
  const add = (shape: Shape, ways: Omit<Across, "arrow">[], down: Down[], extra: number): void => {
    const lines = ways.map((way): Across => ({ arrow, ...way }));
    const length = [...lines, ...down].reduce((sum, { lo, hi }) => sum + hi - lo, 0);
    drafts.push({ arrow, shape, across: lines, down, own: length * COST.way + extra });
  };
  /** The middle line of a row, from a port or into one. */
  const middle = (row: number, y: number, lo: number, hi: number, first: number, last: number) => ({
    track: across.length + row,
    y,
    lo,
    hi,
    first,
    last,
  });
  const forward = toSlot > fromSlot;
  if (forward && fromRow === toRow && level(fromRow, out, into - 1)) {
    add({ kind: "straight", at: 0 }, [middle(fromRow, y1, x1, x2, out, into)], [], 0);
    return drafts;
  }
  if (forward && fromRow !== toRow) {
    for (let gap = out; gap <= into && level(fromRow, out, gap - 1); gap++) {
      if (!level(toRow, gap, into - 1)) continue;
      const x = columns[gap].center;
      const ways = [];
      if (gap > out) ways.push(middle(fromRow, y1, x1, x, out, gap - 1));
      if (gap < into) ways.push(middle(toRow, y2, x, x2, gap + 1, into));
      add({ kind: "bend", at: gap }, ways, [downLine(arrow, gap, y1, y2, -1, 1)], 2 * COST.bend);
    }
  }
  /** The arrow going around, down the gaps `leave` and `come`. */
  const around = (leave: number, come: number): void => {
    const [first, last] = forward ? [leave, come] : [come, leave];
    const ways: Omit<Across, "arrow">[] = [];
    if (leave !== out) {
      ways.push(middle(fromRow, y1, x1, columns[leave].center, out, leave - 1));
    }
    if (come !== into) ways.push(middle(toRow, y2, columns[come].center, x2, come + 1, into));
    const shape = {
      out: leave === out ? undefined : leave,
      into: come === into ? undefined : come,
    };
    across.forEach(({ center: y }, track) => {
      const row = track - firstRow;
      if (row >= 0 && (row === fromRow || row === toRow || !free(row, first, last - 1))) return;
      const detour = Math.abs(y - y1) + Math.abs(y - y2) - Math.abs(y1 - y2);
      const place = COST[room(track, first, last - 1)];
      const [lo, hi] = [columns[first].center, columns[last].center];
      add(
        { kind: "around", at: track, ...shape },
        [{ track, y, lo, hi, first: first + 1, last: last - 1 }, ...ways],
        [
          downLine(arrow, leave, y1, y, -1, forward ? 1 : -1),
          downLine(arrow, come, y, y2, forward ? -1 : 1, 1),
        ],
        4 * COST.bend + detour * COST.detour + place,
      );
    });
  };
  if (out !== into) around(out, into);
  if (forward) {
    const inside = (gap: number): boolean => out < gap && gap < into;
    const leaves = joints.out.filter((gap) => inside(gap) && level(fromRow, out, gap - 1));
    const comes = joints.into.filter((gap) => inside(gap) && level(toRow, gap, into - 1));
    for (const leave of [out, ...leaves]) {
      for (const come of [into, ...comes]) {
        if (leave < come && (leave !== out || come !== into)) around(leave, come);
      }
    }
  }
  return drafts.sort((a, b) => a.own - b.own);
}

function downLine(arrow: Arrow, gap: number, a: number, b: number, sideA: Side, sideB: Side): Down {
  return a <= b
    ? { arrow, gap, lo: a, hi: b, loSide: sideA, hiSide: sideB }
    : { arrow, gap, lo: b, hi: a, loSide: sideB, hiSide: sideA };
}

/** The lines of the shapes chosen so far, and what one more shape costs among them. */
class Board {
  /** The lines across: by track, and by the gaps they pass — there by track again. */
  private readonly across: Across[][];
  private readonly passing: Map<number, Across[]>[];
  /** The lines down, by gap. */
  private readonly down: Down[][];
  private readonly tally: Tally;

  constructor(
    private readonly corridors: Corridors,
    arrows: readonly Arrow[],
  ) {
    const { columns, across, firstRow } = corridors;
    this.across = Array.from({ length: 2 * across.length - firstRow }, () => []);
    this.passing = columns.map(() => new Map());
    this.down = columns.map(() => []);
    this.tally = new Tally(arrows);
  }

  put(draft: Draft): void {
    for (const line of draft.across) {
      this.across[line.track].push(line);
      for (let gap = line.first; gap <= line.last; gap++) {
        const lines = this.passing[gap].get(line.track);
        if (lines) lines.push(line);
        else this.passing[gap].set(line.track, [line]);
      }
    }
    for (const line of draft.down) this.down[line.gap].push(line);
  }

  take(draft: Draft): void {
    const drop = <T>(list: T[], item: T): void => {
      list.splice(list.indexOf(item), 1);
    };
    for (const line of draft.across) {
      drop(this.across[line.track], line);
      for (let gap = line.first; gap <= line.last; gap++) {
        drop(this.passing[gap].get(line.track) as Across[], line);
      }
    }
    for (const line of draft.down) drop(this.down[line.gap], line);
  }

  /** Whether a shape would run along a row's middle line over an arrow that is no kin. */
  blocks(draft: Draft): boolean {
    return draft.across.some(
      (line) =>
        line.track >= this.corridors.across.length &&
        this.across[line.track].some(
          (other) =>
            other.lo < line.hi - 1 && line.lo < other.hi - 1 && !kin(line.arrow, other.arrow),
        ),
    );
  }

  /** What a shape costs — or, past `limit`, no less than that. */
  costOf(draft: Draft, limit = Infinity): number {
    let cost = draft.own;
    for (const line of draft.across) if (cost < limit) cost += this.costAcross(line);
    for (const line of draft.down) if (cost < limit) cost += this.costDown(line);
    return cost;
  }

  private costAcross(line: Across): number {
    const { columns, across } = this.corridors;
    const { tally } = this;
    const fresh = uncovered(line, this.across[line.track]);
    let cost = lengthOf(fresh) * COST.ink;
    if (fresh.length > 0) {
      for (let gap = line.first; gap <= line.last; gap++) {
        const x = columns[gap].center;
        if (!fresh.some(([lo, hi]) => lo <= x && x <= hi)) continue;
        tally.begin(line.arrow);
        for (const other of this.down[gap]) {
          if (other.lo + 1 < line.y && line.y < other.hi - 1) tally.add(other.arrow);
        }
        cost += tally.lines * COST.crossing;
      }
    }
    const beside = this.across[line.track];
    if (line.track >= across.length || beside.length === 0) return cost;
    const room = roomIn(across[line.track], 4);
    let most = 0;
    for (let gap = line.first; gap <= line.last + 1; gap++) {
      const x = (columns[gap - 1].center + columns[gap].center) / 2;
      tally.begin(line.arrow);
      for (const other of beside) if (other.lo < x && x < other.hi) tally.add(other.arrow);
      most = Math.max(most, tally.lines);
    }
    return cost + COST.crowd * Math.max(0, most + 1 - room);
  }

  private costDown(line: Down): number {
    const { tally } = this;
    const beside = this.down[line.gap];
    const fresh = uncovered(line, beside);
    let cost = lengthOf(fresh) * COST.ink;
    for (const lines of this.passing[line.gap].values()) {
      if (lines.length === 0) continue;
      const { y } = lines[0];
      if (!fresh.some(([lo, hi]) => lo + 1 < y && y < hi - 1)) continue;
      tally.begin(line.arrow);
      for (const other of lines) tally.add(other.arrow);
      cost += tally.lines * COST.crossing;
    }
    tally.begin(line.arrow);
    for (const other of beside) {
      if (!kin(other.arrow, line.arrow) && tangled(line, other)) tally.add(other.arrow);
    }
    return cost + tally.lines * COST.crossing;
  }
}

/**
 * Counts the lines some arrows make at a place, about: those of one source or into one
 * target share theirs. The kin of the arrow they are counted for count half — crossing a
 * line of theirs says nothing false.
 */
class Tally {
  /** The last count each card was seen in: as a source, a target; the same of the kin. */
  private readonly seen: Int32Array[];
  private readonly counts = [0, 0, 0, 0];
  private count = 0;
  private arrow: Arrow | null = null;

  constructor(arrows: readonly Arrow[]) {
    const cards = 1 + Math.max(0, ...arrows.map(({ from, to }) => Math.max(from, to)));
    this.seen = this.counts.map(() => new Int32Array(cards));
  }

  begin(arrow: Arrow): void {
    this.arrow = arrow;
    this.count++;
    this.counts.fill(0);
  }

  add(arrow: Arrow): void {
    const own = this.arrow && kin(arrow, this.arrow) ? 2 : 0;
    this.mark(own, arrow.from);
    this.mark(own + 1, arrow.to);
  }

  get lines(): number {
    const [from, to, ownFrom, ownTo] = this.counts;
    return Math.min(from, to) + 0.5 * Math.min(ownFrom, ownTo);
  }

  private mark(kind: number, card: number): void {
    if (this.seen[kind][card] === this.count) return;
    this.seen[kind][card] = this.count;
    this.counts[kind]++;
  }
}

type Stretch = [lo: number, hi: number];

const lengthOf = (stretches: readonly Stretch[]): number =>
  stretches.reduce((sum, [lo, hi]) => sum + hi - lo, 0);

/** The parts of a line none of its arrow's kin runs along. */
function uncovered(
  line: { arrow: Arrow; lo: number; hi: number },
  others: readonly { arrow: Arrow; lo: number; hi: number }[],
): Stretch[] {
  let rest: Stretch[] = [[line.lo, line.hi]];
  for (const other of others) {
    if (other.hi <= line.lo || line.hi <= other.lo || !kin(other.arrow, line.arrow)) continue;
    rest = rest.flatMap(([lo, hi]): Stretch[] => {
      if (other.hi <= lo || hi <= other.lo) return [[lo, hi]];
      const out: Stretch[] = [];
      if (other.lo - lo > 0.5) out.push([lo, other.lo]);
      if (hi - other.hi > 0.5) out.push([other.hi, hi]);
      return out;
    });
    if (rest.length === 0) break;
  }
  return rest;
}

/** Whether two lines down one gap must cross, whichever stands left. */
function tangled(a: Down, b: Down): boolean {
  if (a.hi < b.lo - 1 || b.hi < a.lo - 1) return false;
  return crosses(a, b) && crosses(b, a);
}

/** Whether an end of either line runs into the other while `left` stands left of `right`. */
function crosses(left: Down, right: Down): boolean {
  const into = (y: number, line: Down): boolean => line.lo + 1 < y && y < line.hi - 1;
  if (left.loSide > 0 && into(left.lo, right)) return true;
  if (left.hiSide > 0 && into(left.hi, right)) return true;
  if (right.loSide < 0 && into(right.lo, left)) return true;
  if (right.hiSide < 0 && into(right.hi, left)) return true;
  // Ends at one height, the left's going right and the right's going left: one line.
  for (const [y, side] of [
    [left.lo, left.loSide],
    [left.hi, left.hiSide],
  ]) {
    if (side < 0) continue;
    if (right.loSide < 0 && Math.abs(y - right.lo) < 1) return true;
    if (right.hiSide < 0 && Math.abs(y - right.hi) < 1) return true;
  }
  return false;
}
