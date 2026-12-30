/**
 * Routing of the task boards' arrows: pure geometry over the measured grid; the view turns
 * the points into a path. An arrow leaves its predecessor's right edge and enters its
 * dependent's left one, and never crosses a card: its lines run along **corridors** — the
 * gaps between the columns and the rows, and rows empty where it passes. On a board whose
 * cards stand on even steps (`stepGrid`) the rows are the steps, and there are no gaps.
 *
 * One rule says which arrows may lie on one line, everywhere: a reader following a line
 * from any card it comes from, to any card it leads to, must find a link there. So the
 * arrows into one card make a **bundle**, those out of one card a **trunk**, and several
 * cards all linked to the same ones share a **bus**; any other two arrows get lines apart.
 *
 * The steps, each deciding one thing:
 *
 * 1. `chooseShapes` (`taskRouteShapes.ts`) — which way each arrow goes over the grid;
 * 2. `bundle` (`taskRouteLanes.ts`) — which arrows of a corridor lie on one line;
 * 3. `arrangeAcross`, `arrangeDown` (`taskRouteLanes.ts`) — the lines' order and places in
 *    the corridor, off the borders of the groups' frames: first the lines across, then
 *    those down the gaps, which end at them;
 * 4. `routeHops` — where a line hops over another it crosses.
 *
 * `scripts/check-routes.mjs` holds the result to the rule over random boards.
 */

import { Arrow, Corridors, corridorsOf, Linked, RouteEdge, RouteGrid, Side } from "@/taskRouteGrid";
import { arrangeAcross, arrangeDown, bundle, Run, Stretch } from "@/taskRouteLanes";
import { chooseShapes, Shape } from "@/taskRouteShapes";

export { stepGrid } from "@/taskRouteGrid";
export type { RouteEdge, RouteFrame, RouteGrid, RouteSpan } from "@/taskRouteGrid";

export type RoutePoint = [number, number];

/** The routed arrows: their points by id, and the ids of the arrows of each bus. */
export interface LinkRoutes {
  points: Map<string, RoutePoint[]>;
  buses: Set<string>[];
}

export function routeLinks(grid: RouteGrid, edges: readonly RouteEdge[]): LinkRoutes {
  const points = new Map<string, RoutePoint[]>();
  const buses: Set<string>[] = [];
  if (grid.columns.length === 0 || grid.rows.length === 0) return { points, buses };
  const corridors = corridorsOf(grid);
  const { columns, across, firstRow, borders } = corridors;
  const arrows = arrowsOf(edges);
  const linked = linksOf(arrows);
  const shapes = chooseShapes(corridors, arrows);

  const bundled = (runs: readonly Run[]): Run[][] => {
    const lines = bundle(runs, linked);
    for (const [{ sources, targets }] of lines) {
      if (sources.size < 2 || targets.size < 2) continue;
      // With the arrows between them that go straight on: they meet the line too.
      const bus = arrows.filter(({ from, to }) => sources.has(from) && targets.has(to));
      buses.push(new Set(bus.map(({ id }) => id)));
    }
    return lines;
  };

  // The lines across first: those down the gaps end at them.
  const over = new Map<Arrow, Run>();
  across.forEach((corridor, track) => {
    const runs: Run[] = [];
    for (const arrow of arrows) {
      const shape = shapes.get(arrow);
      if (shape?.kind !== "around" || shape.at !== track) continue;
      const [out, into] = turnsOf(arrow, shape);
      const side = (y: number): Side => (y < corridor.center ? -1 : 1);
      const run = runOf(
        arrow,
        [columns[out].center, side(arrow.y1)],
        [columns[into].center, side(arrow.y2)],
      );
      runs.push(run);
      over.set(arrow, run);
    }
    if (runs.length === 0) return;
    const middle = track < firstRow ? [] : middleOf(corridors, track - firstRow, arrows, shapes);
    arrangeAcross(corridor, bundled(runs), middle, borders.across);
  });

  /** What each gap holds: the lines down it, and the heights of those going over it. */
  const gaps = columns.map(() => ({ runs: [] as Run[], passing: [] as number[] }));
  const down = new Map<Arrow, Run[]>();
  for (const arrow of arrows) {
    const { y1, y2 } = arrow;
    const [out, into] = gapsOf(arrow);
    const own: Run[] = [];
    down.set(arrow, own);
    const put = (gap: number, run: Run): void => {
      gaps[gap].runs.push(run);
      own.push(run);
    };
    const pass = (from: number, to: number, y: number): void => {
      for (let gap = from; gap <= to; gap++) gaps[gap].passing.push(y);
    };
    const shape = shapes.get(arrow);
    const line = over.get(arrow);
    if (line) {
      const y = line.pieces[0].strand.at;
      const ahead = into > out ? 1 : -1;
      const [leave, come] = turnsOf(arrow, shape);
      put(leave, runOf(arrow, [y1, -1], [y, ahead], { targets: line.targets }));
      put(come, runOf(arrow, [y, ahead > 0 ? -1 : 1], [y2, 1], { sources: line.sources }));
      pass(Math.min(leave, come) + 1, Math.max(leave, come) - 1, y);
      pass(out, leave - 1, y1);
      pass(come + 1, into, y2);
    } else if (shape?.kind === "bend") {
      put(shape.at, runOf(arrow, [y1, -1], [y2, 1]));
      pass(out, shape.at - 1, y1);
      pass(shape.at + 1, into, y2);
    } else pass(out, into, y1);
  }
  gaps.forEach(({ runs, passing }, gap) => {
    if (runs.length > 0) arrangeDown(columns[gap], bundled(runs), passing, borders);
  });

  for (const [arrow, runs] of down) {
    const { id, x1, y1, x2, y2 } = arrow;
    const path: RoutePoint[] = [[x1, y1]];
    for (const { back, pieces } of runs) {
      const ordered = [...pieces].sort((p, q) => (back ? q.lo - p.lo : p.lo - q.lo));
      for (const { lo, hi, strand } of ordered) {
        path.push([strand.at, back ? hi : lo], [strand.at, back ? lo : hi]);
      }
    }
    path.push([x2, y2]);
    points.set(id, cornersOf(path));
  }
  return { points, buses };
}

/**
 * The arrows in the order they are routed in, by their cells — neither the order they are
 * given in nor their ids decide anything —, the cards at their ends numbered.
 */
function arrowsOf(edges: readonly RouteEdge[]): Arrow[] {
  const length = ({ fromCell, toCell }: RouteEdge): number => Math.abs(toCell.slot - fromCell.slot);
  const ordered = [...edges].sort(
    (a, b) =>
      length(a) - length(b) ||
      a.fromCell.slot - b.fromCell.slot ||
      a.fromCell.row - b.fromCell.row ||
      a.toCell.slot - b.toCell.slot ||
      a.toCell.row - b.toCell.row,
  );
  const cards = new Map<string, number>();
  const numberOf = (id: string): number => {
    const number = cards.get(id) ?? cards.size;
    cards.set(id, number);
    return number;
  };
  return ordered.map((edge) => ({ ...edge, from: numberOf(edge.from), to: numberOf(edge.to) }));
}

function linksOf(arrows: readonly Arrow[]): Linked {
  const targets = new Map<number, Set<number>>();
  for (const { from, to } of arrows) targets.set(from, (targets.get(from) ?? new Set()).add(to));
  return (from, to) => targets.get(from)?.has(to) === true;
}

/** The column gaps after an arrow's source and before its target. */
const gapsOf = ({ fromCell, toCell }: Arrow): [number, number] => [fromCell.slot + 1, toCell.slot];

/** The gaps an arrow turns down in: the first one after its source's row, the last one. */
function turnsOf(arrow: Arrow, shape?: Shape): [number, number] {
  if (shape?.kind === "bend") return [shape.at, shape.at];
  const [out, into] = gapsOf(arrow);
  return [shape?.out ?? out, shape?.into ?? into];
}

/** An arrow's stretch along a corridor, from one place to another. */
function runOf(
  arrow: Arrow,
  [a, sideA]: [number, Side],
  [b, sideB]: [number, Side],
  { sources, targets }: Partial<Pick<Run, "sources" | "targets">> = {},
): Run {
  const [lo, hi, loSide, hiSide] = a <= b ? [a, b, sideA, sideB] : [b, a, sideB, sideA];
  return {
    arrow,
    lo,
    hi,
    loSide,
    hiSide,
    back: a > b,
    sources: sources ?? new Set([arrow.from]),
    targets: targets ?? new Set([arrow.to]),
    pieces: [],
  };
}

/** What stands on the middle line of a row: the arrows along it and the ports beside it. */
function middleOf(
  { columns }: Corridors,
  row: number,
  arrows: readonly Arrow[],
  shapes: ReadonlyMap<Arrow, Shape>,
): Stretch[] {
  const out: Stretch[] = [];
  for (const arrow of arrows) {
    const { fromCell, toCell, x1, y1, x2, y2 } = arrow;
    const shape = shapes.get(arrow);
    if (shape?.kind === "straight") {
      if (fromCell.row === row) out.push({ lo: x1, hi: x2, loSide: 1, hiSide: 1 });
      continue;
    }
    const [leave, come] = turnsOf(arrow, shape);
    if (fromCell.row === row) {
      const x = columns[leave].center;
      out.push({ lo: x1, hi: x, loSide: 1, hiSide: y2 < y1 ? -1 : 1 });
    }
    if (toCell.row === row) {
      const x = columns[come].center;
      out.push({ lo: x, hi: x2, loSide: y1 < y2 ? -1 : 1, hiSide: 1 });
    }
  }
  return out;
}

/** Drops repeated points (a leg of no length), so the corners round properly. */
function cornersOf(points: RoutePoint[]): RoutePoint[] {
  const out: RoutePoint[] = [];
  for (const point of points) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev[0] - point[0]) < 0.5 && Math.abs(prev[1] - point[1]) < 0.5) continue;
    out.push(point);
  }
  // A middle point on a straight line is no corner.
  return out.filter((point, i) => {
    if (i === 0 || i === out.length - 1) return true;
    const [px, py] = out[i - 1];
    const [nx, ny] = out[i + 1];
    return !(
      (Math.abs(px - point[0]) < 0.5 && Math.abs(nx - point[0]) < 0.5) ||
      (Math.abs(py - point[1]) < 0.5 && Math.abs(ny - point[1]) < 0.5)
    );
  });
}

/** Stretches of a run (along its axis) where it hops over a crossing run, in its direction. */
export type RouteHops = Map<number, [number, number][]>;

/**
 * Where routed arrows cross: the horizontal run hops over the vertical one — a
 * half-circle of `radius` drawn by the path — so the lines read one over the other;
 * when the crossing is within `margin` of the horizontal run's end (a corner, a port)
 * the vertical run hops instead, and near an end of both the one with room enough, its
 * corner drawn sharper — none, when neither has. Arrows on one line hop together. Runs
 * only touching (a trunk's branching) do not cross, and the arrows of a bus meeting are
 * its junction; hops closer than their width merge into one. Keyed by the route's id,
 * then by the index of its run (from point i to i + 1).
 */
export function routeHops(
  { points: routes, buses }: LinkRoutes,
  radius: number,
  margin: number,
): Map<string, RouteHops> {
  type Run = { id: string; index: number; a: number; b: number; at: number; last: boolean };
  const horizontal: Run[] = [];
  const vertical: Run[] = [];
  for (const [id, points] of routes) {
    for (let i = 0; i < points.length - 1; i++) {
      const [x1, y1] = points[i];
      const [x2, y2] = points[i + 1];
      const last = i === points.length - 2;
      if (Math.abs(y1 - y2) < 0.5 && Math.abs(x1 - x2) >= 0.5) {
        horizontal.push({ id, index: i, a: x1, b: x2, at: y1, last });
      } else if (Math.abs(x1 - x2) < 0.5 && Math.abs(y1 - y2) >= 0.5) {
        vertical.push({ id, index: i, a: y1, b: y2, at: x1, last });
      }
    }
  }
  const inside = (value: number, run: Run, room: number): boolean =>
    value > Math.min(run.a, run.b) + room && value < Math.max(run.a, run.b) - room;
  // Arrows sharing a line hop together, so the crossings are taken place by place.
  const places = new Map<
    string,
    { x: number; y: number; across: Set<Run>; down: Set<Run>; junction: boolean }
  >();
  for (const h of horizontal) {
    for (const v of vertical) {
      if (v.id === h.id || !inside(v.at, h, 0.5) || !inside(h.at, v, 0.5)) continue;
      const key = `${Math.round(v.at * 2)}:${Math.round(h.at * 2)}`;
      let place = places.get(key);
      if (!place) {
        place = { x: v.at, y: h.at, across: new Set(), down: new Set(), junction: true };
        places.set(key, place);
      }
      place.across.add(h);
      place.down.add(v);
      place.junction &&= buses.some((bus) => bus.has(h.id) && bus.has(v.id));
    }
  }
  const centres = new Map<Run, number[]>();
  const add = (run: Run, value: number): void => {
    const list = centres.get(run);
    if (list) list.push(value);
    else centres.set(run, [value]);
  };
  // Beside a corner with no room for both, the corner gives way: `roundedPath` bends sharper.
  const tight = (value: number, run: Run): boolean =>
    inside(value, run, radius + 3) && (!run.last || Math.abs(run.b - value) > radius + 8);
  for (const { x, y, across, down, junction } of places.values()) {
    if (junction) continue;
    const ways: [Set<Run>, number][] = [
      [across, x],
      [down, y],
    ];
    const way =
      ways.find(([runs, at]) => [...runs].every((run) => inside(at, run, margin))) ??
      ways.find(([runs, at]) => [...runs].every((run) => tight(at, run)));
    if (way) for (const run of way[0]) add(run, way[1]);
  }
  const out = new Map<string, RouteHops>();
  for (const [run, values] of centres) {
    values.sort((p, q) => p - q);
    const spans: [number, number][] = [];
    for (const value of values) {
      const last = spans[spans.length - 1];
      if (last && value - radius <= last[1] + 1) last[1] = Math.max(last[1], value + radius);
      else spans.push([value - radius, value + radius]);
    }
    if (run.b < run.a) spans.reverse();
    let hops = out.get(run.id);
    if (!hops) {
      hops = new Map();
      out.set(run.id, hops);
    }
    hops.set(run.index, spans);
  }
  return out;
}

/**
 * The polyline `points` as an SVG path with its corners rounded into circular arcs of
 * up to `radius` — each arc takes at most half of either run it joins, so the runs
 * stay straight at both ends.
 */
export function roundedPath(
  points: readonly [number, number][],
  radius: number,
  hops?: RouteHops,
  hopRadius = 4,
): string {
  const [x0, y0] = points[0];
  let d = `M${x0},${y0}`;
  // The hops of the run from point i: half-circles over the arrows it crosses — up
  // from a horizontal run, right from a vertical one.
  const hop = (i: number): void => {
    const spans = hops?.get(i);
    if (!spans) return;
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    const across = Math.abs(ay - by) < 0.5;
    const forward = across ? bx > ax : by > ay;
    for (const [a, b] of spans) {
      const [from, to] = forward ? [a, b] : [b, a];
      const sweep = forward ? 1 : 0;
      d += across
        ? ` L${from},${ay} A${(b - a) / 2},${hopRadius} 0 0 ${sweep} ${to},${ay}`
        : ` L${ax},${from} A${hopRadius},${(b - a) / 2} 0 0 ${sweep} ${ax},${to}`;
    }
  };
  /** How far the hops of the run from point i keep off its end at a corner. */
  const clear = (i: number, cx: number, cy: number): number => {
    const across = Math.abs(points[i][1] - points[i + 1][1]) < 0.5;
    const corner = across ? cx : cy;
    return Math.min(Infinity, ...(hops?.get(i) ?? []).flat().map((end) => Math.abs(end - corner)));
  };
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i - 1];
    const [cx, cy] = points[i];
    const [nx, ny] = points[i + 1];
    hop(i - 1);
    const inLen = Math.hypot(cx - px, cy - py);
    const outLen = Math.hypot(nx - cx, ny - cy);
    const r = Math.min(radius, inLen / 2, outLen / 2, clear(i - 1, cx, cy), clear(i, cx, cy));
    if (r < 0.5) {
      d += ` L${cx},${cy}`;
      continue;
    }
    const ix = (cx - px) / inLen;
    const iy = (cy - py) / inLen;
    const ox = (nx - cx) / outLen;
    const oy = (ny - cy) / outLen;
    const sweep = ix * oy - iy * ox > 0 ? 1 : 0;
    d += ` L${cx - ix * r},${cy - iy * r} A${r},${r} 0 0 ${sweep} ${cx + ox * r},${cy + oy * r}`;
  }
  hop(points.length - 2);
  const [xn, yn] = points[points.length - 1];
  return `${d} L${xn},${yn}`;
}
