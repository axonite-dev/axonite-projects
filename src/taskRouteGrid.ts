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
  /** Gap h lies above row h, the last one below the last row; then the rows themselves. */
  across: Corridor[];
  /** The index of the first row in `across`. */
  firstRow: number;
  /** Whether the cells of a row from one column to another hold no card. */
  free: (row: number, fromSlot: number, toSlot: number) => boolean;
}

/** Room left of the first column and right of the last. */
const SIDE_MARGIN = 24;
/** Room above the first row and below the last. */
const END_MARGIN = 12;

export function corridorsOf({ columns, rows, occupied }: RouteGrid): Corridors {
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
  for (let h = 0; h <= rows.length; h++) {
    const lo = h === 0 ? rows[0].start - END_MARGIN : rows[h - 1].end;
    const hi = h === rows.length ? rows[h - 1].end + END_MARGIN : rows[h].start;
    across.push(corridor(lo + 3, hi - 3, 1));
  }
  for (const { start, end } of rows) across.push(corridor(start + 8, end - 8, 0));
  const free = (row: number, fromSlot: number, toSlot: number): boolean => {
    for (let slot = fromSlot; slot <= toSlot; slot++) {
      if (occupied.has(`${slot}:${row}`)) return false;
    }
    return true;
  };
  return { columns: gaps, across, firstRow: rows.length + 1, free };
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
