/**
 * The order of the tasks within the columns of the automatic layout (`src/taskLayout.ts`):
 * few links crossing between the columns next to each other. Pure.
 */

import type { Segment } from "./taskBalance";

/** Down + up median sweeps tried. */
const ORDER_SWEEPS = 24;

/**
 * How many of the links from the `upper` ids to the `lower` ones cross: `next` — where each
 * of the upper ones is linked to.
 */
function crossingsBetween(
  upper: readonly string[],
  lower: readonly string[],
  next: (id: string) => readonly string[],
): number {
  const position = new Map(lower.map((id, i) => [id, i]));
  // How many links seen so far end at each place or before it (a Fenwick tree).
  const ends = new Int32Array(lower.length + 1);
  let links = 0;
  let count = 0;
  for (const id of upper) {
    const own = next(id)
      .map((other) => position.get(other))
      .filter((place): place is number => place !== undefined);
    for (const place of own) {
      count += links;
      for (let i = place + 1; i > 0; i -= i & -i) count -= ends[i];
    }
    for (const place of own) {
      for (let i = place + 1; i <= lower.length; i += i & -i) ends[i]++;
    }
    links += own.length;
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
  neighbours: (id: string) => readonly string[],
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

/** How many pairs of a value of `a` and a smaller one of `b` there are; both ascending. */
function inversions(a: readonly number[], b: readonly number[]): number {
  let count = 0;
  let below = 0;
  for (const value of a) {
    while (below < b.length && b[below] < value) below++;
    count += below;
  }
  return count;
}

/** Swaps neighbours of a layer while that lowers the crossings with both adjacent layers. */
function transpose(
  layers: string[][],
  above: (id: string) => readonly string[],
  below: (id: string) => readonly string[],
): void {
  const position = new Map<string, number>();
  for (const layer of layers) layer.forEach((id, i) => position.set(id, i));
  const placesOf = (ids: readonly string[]): number[] =>
    ids.map((id) => position.get(id) ?? 0).sort((a, b) => a - b);
  let improved = true;
  for (let guard = 0; improved && guard < 20; guard++) {
    improved = false;
    for (const layer of layers) {
      // The adjacent layers stand still meanwhile.
      const near = layer.map((id) => [placesOf(above(id)), placesOf(below(id))]);
      for (let i = 0; i + 1 < layer.length; i++) {
        const [a, b] = [near[i], near[i + 1]];
        const now = inversions(a[0], b[0]) + inversions(a[1], b[1]);
        if (now === 0 || inversions(b[0], a[0]) + inversions(b[1], a[1]) >= now) continue;
        [layer[i], layer[i + 1]] = [layer[i + 1], layer[i]];
        [near[i], near[i + 1]] = [b, a];
        improved = true;
      }
      layer.forEach((id, i) => position.set(id, i));
    }
  }
}

/**
 * The layers (top to bottom) reordered so that few of the links between them cross: median
 * sweeps down and up with adjacent swaps, starting from the order given.
 */
export function orderLayers(
  layers: string[][],
  up: ReadonlyMap<string, Segment[]>,
  down: ReadonlyMap<string, Segment[]>,
): string[][] {
  const linked = (
    segments: ReadonlyMap<string, Segment[]>,
    end: "from" | "to",
  ): ((id: string) => readonly string[]) => {
    const ends = new Map([...segments].map(([id, own]) => [id, own.map((link) => link[end])]));
    return (id) => ends.get(id) ?? [];
  };
  const above = linked(up, "from");
  const below = linked(down, "to");
  const crossings = (order: readonly string[][]): number =>
    order.slice(1).reduce((sum, layer, l) => sum + crossingsBetween(order[l], layer, below), 0);
  let current = layers.map((layer) => [...layer]);
  let best = current.map((layer) => [...layer]);
  let bestCount = crossings(best);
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
    transpose(current, above, below);
    const count = crossings(current);
    if (count < bestCount) {
      bestCount = count;
      best = current.map((layer) => [...layer]);
    } else {
      current = best.map((layer) => [...layer]);
    }
  }
  return best;
}
