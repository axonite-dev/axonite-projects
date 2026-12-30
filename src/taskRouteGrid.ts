/**
 * What the router of the tasks boards' arrows (`taskRoutes.ts`) works on: the board's grid
 * of cards, the arrows between them, and the **corridors** between the cards the arrows'
 * lines run along.
 */

/** A stretch of one axis: a column's x or a row's y, in the board's units. */
export interface RouteSpan {
  start: number;
  end: number;
}

export interface RouteGrid {
  /** The columns' x spans, left to right. */
  columns: RouteSpan[];
  /** The rows' y spans, top to bottom. */
  rows: RouteSpan[];
  /** The cells holding a card (or standing in for one), by `slot:row`. */
  occupied: Set<string>;
  /**
   * The rows are even steps, edge to edge, and a card stands in several of them (see
   * {@link stepGrid}): the arrows run along the steps alone, there being no gaps between.
   */
  steps?: boolean;
  /** The frames drawn behind the cards — the groups' clouds: no line runs along their borders. */
  frames?: readonly RouteFrame[];
}

/** A rectangle drawn on the board, in its units. */
export interface RouteFrame {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The grid of a board whose cards stand on even steps (`CARD_STEPS` in `tasks.ts`): `steps`
 * — the steps' spans, `cards` — each card's column and first step, `height` — how many
 * steps it takes, an odd number. There is one more step above the first and one below the
 * last for the arrows; `port` gives the row a card's arrows begin and end in — its middle.
 */
export function stepGrid(
  columns: RouteSpan[],
  steps: readonly RouteSpan[],
  cards: Iterable<{ slot: number; row: number }>,
  height: number,
): { grid: RouteGrid; port: (row: number) => number } {
  const occupied = new Set<string>();
  for (const { slot, row } of cards) {
    for (let step = 1; step <= height; step++) occupied.add(`${slot}:${row + step}`);
  }
  const rows = [...steps];
  if (rows.length > 0) {
    const [first, last] = [rows[0], rows[rows.length - 1]];
    const size = first.end - first.start;
    rows.unshift({ start: first.start - size, end: first.start });
    rows.push({ start: last.end, end: last.end + size });
  }
  return {
    grid: { columns, rows, occupied, steps: true },
    port: (row) => row + 1 + (height - 1) / 2,
  };
}

export interface RouteEdge {
  id: string;
  from: string;
  to: string;
  fromCell: { slot: number; row: number };
  toCell: { slot: number; row: number };
  /** The predecessor's port (its right edge, mid-height). */
  x1: number;
  y1: number;
  /** The dependent's port (its left edge, mid-height). */
  x2: number;
  y2: number;
}

/** An arrow as the router sees it: the cards at its ends are numbers, quick to compare. */
export interface Arrow extends Omit<RouteEdge, "from" | "to"> {
  from: number;
  to: number;
}

/** Arrows of one source or into one target. */
export const kin = (a: Arrow, b: Arrow): boolean => a.from === b.from || a.to === b.to;

/** Whether a link leads from one card to another. */
export type Linked = (from: number, to: number) => boolean;

/** A side of a line: left of it or right — above or below, when it runs across. */
export type Side = -1 | 1;

/** A side of a frame: its place across the lines beside it, and its stretch along them. */
export interface Border {
  at: number;
  lo: number;
  hi: number;
}

/** Room for lines side by side: between two columns or rows, or along an empty row. */
export interface Corridor {
  /** The middle of the room. */
  center: number;
  /** How far off the middle a line stands, to look well; and may stand, when they are many. */
  half: number;
  most: number;
}

/** How many lines fit a corridor, this far apart. */
export const roomIn = ({ most }: Corridor, apart: number): number =>
  Math.floor((2 * most) / apart) + 1;

export interface Corridors {
  /** Gap g lies left of column g; the last one right of the last column. */
  columns: Corridor[];
  /**
   * Gap h lies above row h, the last one below the last row; then the rows themselves —
   * these alone on a grid of steps.
   */
  across: Corridor[];
  /** The index of the first row in `across`. */
  firstRow: number;
  /** Whether the cells of a row from one column to another hold no card. */
  free: (row: number, fromSlot: number, toSlot: number) => boolean;
  /**
   * Whether an arrow may go through them at its card's height too: that line has no room
   * to give way, so no border of a frame may lie by it.
   */
  level: (row: number, fromSlot: number, toSlot: number) => boolean;
  /** The frames' borders: those across — their tops and bottoms — and those down. */
  borders: { across: Border[]; down: Border[] };
  /**
   * How a line stands along a corridor across from one column to another: `top` — above the
   * first row, where the sprints' heads may stand; `tight` — right between two cards;
   * `open` — with an empty row's room.
   */
  room: (track: number, fromSlot: number, toSlot: number) => "top" | "tight" | "open";
}

/** Room left of the first column and right of the last. */
const SIDE_MARGIN = 24;
/** Room above the first row and below the last. */
const END_MARGIN = 12;
/** A line at a card's height this near a border runs along it, px. */
const BORDER_NEAR = 4;

export function corridorsOf({ columns, rows, occupied, steps, frames = [] }: RouteGrid): Corridors {
  const corridor = (lo: number, hi: number, more: number): Corridor => {
    const half = Math.max(0, (hi - lo) / 2);
    return { center: (lo + hi) / 2, half, most: half + Math.max(0, more) };
  };
  const gaps: Corridor[] = [];
  for (let g = 0; g <= columns.length; g++) {
    const lo = g === 0 ? columns[0].start - SIDE_MARGIN : columns[g - 1].end;
    const hi = g === columns.length ? columns[g - 1].end + SIDE_MARGIN : columns[g].start;
    // A line keeps off the cards: off the right one by the arrow's head and its bend.
    const left = Math.min(14, (hi - lo) * 0.22);
    const right = Math.min(14, (hi - lo) * 0.36);
    gaps.push(corridor(lo + left, hi - right, Math.min(left - 4, right - 8)));
  }
  const across: Corridor[] = [];
  for (let h = 0; h <= rows.length && !steps; h++) {
    const lo = h === 0 ? rows[0].start - END_MARGIN : rows[h - 1].end;
    const hi = h === rows.length ? rows[h - 1].end + END_MARGIN : rows[h].start;
    across.push(corridor(lo + 3, hi - 3, 1));
  }
  const firstRow = across.length;
  for (const { start, end } of rows) {
    across.push(steps ? corridor(start + 3, end - 3, 1) : corridor(start + 8, end - 8, 0));
  }
  const free = (row: number, fromSlot: number, toSlot: number): boolean => {
    for (let slot = fromSlot; slot <= toSlot; slot++) {
      if (occupied.has(`${slot}:${row}`)) return false;
    }
    return true;
  };
  const borders: Corridors["borders"] = { across: [], down: [] };
  for (const { left, top, right, bottom } of frames) {
    for (const at of [top, bottom]) borders.across.push({ at, lo: left, hi: right });
    for (const at of [left, right]) borders.down.push({ at, lo: top, hi: bottom });
  }
  const level: Corridors["level"] = (row, fromSlot, toSlot) => {
    if (fromSlot > toSlot) return true;
    const { center } = across[firstRow + row];
    const [lo, hi] = [columns[fromSlot].start, columns[toSlot].end];
    return (
      free(row, fromSlot, toSlot) &&
      !borders.across.some(
        (border) => Math.abs(border.at - center) < BORDER_NEAR && border.lo < hi && lo < border.hi,
      )
    );
  };
  const room: Corridors["room"] = (track, fromSlot, toSlot) => {
    if (track === 0) return "top";
    if (!steps) return track < firstRow ? "tight" : "open";
    return free(track - 1, fromSlot, toSlot) && free(track + 1, fromSlot, toSlot)
      ? "open"
      : "tight";
  };
  return { columns: gaps, across, firstRow, free, level, borders, room };
}

export function groupBy<T, K>(items: readonly T[], key: (item: T) => K): T[][] {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return [...groups.values()];
}
