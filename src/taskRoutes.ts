/**
 * Routing of the tasks board's arrows through **corridors**: an arrow never crosses a
 * card — its vertical runs go along the gaps between the columns, its long horizontal
 * runs along the gaps between the rows or along a row empty over the whole span — and
 * the runs sharing a corridor get **lanes** of their own, so they do not lie on each
 * other. Pure geometry over the measured grid; the view turns the points into a path.
 *
 * An arrow leaves its predecessor's right edge and enters its dependent's left edge,
 * both square to the card. Its shape, in the order tried:
 *
 * - the same row with the cells between empty — a straight line;
 * - one bend in a gap: along the source's row to the gap before the target's column
 *   (the cells passed empty), or down the gap after the source's column and along the
 *   target's row — the straight runs at a card's height are «pinned» and two arrows of
 *   different ends never share one;
 * - otherwise (and always for a backward arrow, a conflict) out into the gap after the
 *   source's column, along a horizontal corridor, into the gap before the target's
 *   column: the corridor is the free one bending the arrow least.
 *
 * Sources that all lead to the same targets share one **bus** in the gap: every pair
 * of its ends is a link, so a single line says it all where a lane per target would
 * weave. Runs of one source share a lane (a trunk that branches), as do the final runs
 * into one target; any other runs overlapping in a corridor get lanes side by side — in a
 * column gap runs that do not overlap share a lane whatever their side, a source's
 * leaning left, a target's right.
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

export type RoutePoint = [number, number];

/** The routed arrows: their points by id, and the ids of the arrows of each bus. */
export interface LinkRoutes {
  points: Map<string, RoutePoint[]>;
  buses: Set<string>[];
}

/** Room left of the first column and right of the last for a lane. */
const SIDE_MARGIN = 24;
/** Room above the first row and below the last for a lane. */
const END_MARGIN = 12;
/** The distance between lanes, at most. */
const LANE_STEP = 8;
/** What a column gap keeps free at each side, so an arrow runs into a card straight. */
const GAP_PAD = 14;
/** A row gap's lanes keep this off the cards. */
const ROW_GAP_PAD = 2;

type Side = "s" | "t";
/** Which way a vertical run's horizontal goes from one of its ends. */
type End = "L" | "R";

interface Corridor {
  /** Middle of the corridor across its runs. */
  center: number;
  /** How far a lane may stand off the middle. */
  half: number;
  /** A column gap: lanes centred, source sides left. A row: lane 0 is the middle. */
  kind: "column" | "rowGap" | "row";
  segments: Segment[];
  /** Assigned: each net's offset from the middle. */
  offsets: Map<string, number>;
}

interface Segment {
  net: string;
  side: Side;
  lo: number;
  hi: number;
  /** A straight run at a card's height: it cannot move off the middle. */
  pinned?: boolean;
  /** A column gap's run: its ends and where the arrow goes from each. */
  ends: [number, End][];
  /**
   * A run from the source's port straight to the target's height: it may join the
   * target's bundle instead (`t:<to>`), switching the leg's net with it.
   */
  alt?: { net: string; leg: Leg };
}

/** Costs of two corridors closer than this are a tie (the first considered wins). */
const COST_TIE = 0.5;

/** A turn of a route: down a column gap's lane, or along a horizontal corridor's lane. */
type Leg = { corridor: Corridor; net: string };

/** An arrow passing a column gap from side to side: by a run of its own, or straight. */
interface Pass {
  edge: RouteEdge;
  run?: { segment: Segment; leg: Leg };
}

const cell = (slot: number, row: number): string => `${slot}:${row}`;

export function routeLinks(grid: RouteGrid, edges: readonly RouteEdge[]): LinkRoutes {
  const { columns, rows, occupied } = grid;
  const n = columns.length;
  const m = rows.length;
  const routes = new Map<string, RoutePoint[]>();
  const buses: Set<string>[] = [];
  if (n === 0 || m === 0) return { points: routes, buses };

  // Column gap g lies left of column g; gap n is right of the last.
  const columnGaps: Corridor[] = [];
  for (let g = 0; g <= n; g++) {
    const lo = g === 0 ? columns[0].start - SIDE_MARGIN : columns[g - 1].end;
    const hi = g === n ? columns[n - 1].end + SIDE_MARGIN : columns[g].start;
    columnGaps.push(corridor("column", lo, hi, GAP_PAD));
  }
  // Row gap h lies above row h; gap m is below the last. Row r's own corridor runs
  // through its middle, usable only where the cells it passes are empty.
  const rowGaps: Corridor[] = [];
  for (let h = 0; h <= m; h++) {
    const lo = h === 0 ? rows[0].start - END_MARGIN : rows[h - 1].end;
    const hi = h === m ? rows[m - 1].end + END_MARGIN : rows[h].start;
    rowGaps.push(corridor("rowGap", lo, hi, ROW_GAP_PAD));
  }
  const rowTracks = rows.map((span) => corridor("row", span.start, span.end, 8));
  const gapX = (g: number): number => columnGaps[g].center;

  const rowFree = (row: number, fromSlot: number, toSlot: number): boolean => {
    for (let slot = fromSlot; slot <= toSlot; slot++) {
      if (occupied.has(cell(slot, row))) return false;
    }
    return true;
  };
  /** A pinned run along `row` from `lo` to `hi` (x) clashes with another end's. */
  const pinnedClash = (row: number, net: string, lo: number, hi: number): boolean =>
    rowTracks[row].segments.some(
      (seg) => seg.pinned && seg.net !== net && seg.lo < hi && lo < seg.hi,
    );
  const pin = (row: number, net: string, side: Side, lo: number, hi: number): void => {
    rowTracks[row].segments.push({ net, side, lo, hi, pinned: true, ends: [] });
  };

  const passes = new Map<Corridor, Pass[]>();
  const pass = (gap: number, edge: RouteEdge, run?: Pass["run"]): void => {
    const list = passes.get(columnGaps[gap]);
    if (list) list.push({ edge, run });
    else passes.set(columnGaps[gap], [{ edge, run }]);
  };

  const plans = new Map<string, Leg[] | null>();
  const deferred: {
    corridor: Corridor;
    net: string;
    side: Side;
    y: number;
    along: Leg;
    /** Where the run's horizontal goes from its port end, and from its corridor end. */
    dir: End;
    turn: End;
  }[] = [];
  // Short arrows first: they take the plain shapes, the long ones go round them.
  const ordered = [...edges].sort(
    (a, b) =>
      Math.abs(a.toCell.slot - a.fromCell.slot) - Math.abs(b.toCell.slot - b.fromCell.slot) ||
      a.id.localeCompare(b.id),
  );
  for (const edge of ordered) {
    const fc = edge.fromCell.slot;
    const fr = edge.fromCell.row;
    const tc = edge.toCell.slot;
    const tr = edge.toCell.row;
    const sNet = `s:${edge.from}`;
    const tNet = `t:${edge.to}`;
    const gapA = fc + 1;
    const gapB = tc;
    if (tc > fc) {
      // Straight along one row.
      if (fr === tr && rowFree(fr, fc + 1, tc - 1)) {
        if (tc === fc + 1) {
          pass(gapA, edge);
          plans.set(edge.id, null);
          continue;
        }
        if (!pinnedClash(fr, sNet, edge.x1, edge.x2)) {
          pin(fr, sNet, "s", edge.x1, edge.x2);
          pass(gapA, edge);
          pass(gapB, edge);
          plans.set(edge.id, null);
          continue;
        }
      }
      if (tc === fc + 1) {
        const leg = { corridor: columnGaps[gapA], net: sNet };
        const alt = { net: tNet, leg };
        const segment = addSegment(leg.corridor, sNet, "s", edge.y1, edge.y2, "L", "R", alt);
        pass(gapA, edge, { segment, leg });
        plans.set(edge.id, [leg]);
        continue;
      }
      // One bend: late (along the source's row) or early (along the target's).
      const late = gapX(gapB);
      if (rowFree(fr, fc + 1, tc - 1) && !pinnedClash(fr, sNet, edge.x1, late)) {
        pin(fr, sNet, "s", edge.x1, late);
        const leg = { corridor: columnGaps[gapB], net: tNet };
        const segment = addSegment(leg.corridor, tNet, "t", edge.y1, edge.y2, "L", "R");
        pass(gapB, edge, { segment, leg });
        plans.set(edge.id, [leg]);
        continue;
      }
      const early = gapX(gapA);
      if (rowFree(tr, fc + 1, tc - 1) && !pinnedClash(tr, tNet, early, edge.x2)) {
        pin(tr, tNet, "t", early, edge.x2);
        const leg = { corridor: columnGaps[gapA], net: sNet };
        const alt = { net: tNet, leg };
        const segment = addSegment(leg.corridor, sNet, "s", edge.y1, edge.y2, "L", "R", alt);
        pass(gapA, edge, { segment, leg });
        plans.set(edge.id, [leg]);
        continue;
      }
    }
    // Out, along a corridor, in.
    const lo = Math.min(gapA, gapB);
    const hi = Math.max(gapA, gapB);
    const track = pickCorridor(edge, lo, hi - 1);
    const xa = gapX(gapA);
    const xb = gapX(gapB);
    const first = { corridor: columnGaps[gapA], net: sNet };
    // Its own net along the corridor: a source's pinned run may share the row.
    const hNet = `h:${edge.from}`;
    const along = { corridor: track, net: hNet };
    const last = { corridor: columnGaps[gapB], net: tNet };
    addSegment(track, hNet, "s", xa, xb, "L", "R");
    // The runs down the gaps reach the corridor's lane, known once its lanes are set.
    deferred.push(
      // The corridor's end turns towards the other gap: right going forward, else left.
      {
        corridor: first.corridor,
        net: sNet,
        side: "s",
        y: edge.y1,
        along,
        dir: "L",
        turn: xb > xa ? "R" : "L",
      },
      {
        corridor: last.corridor,
        net: tNet,
        side: "t",
        y: edge.y2,
        along,
        dir: "R",
        turn: xa < xb ? "L" : "R",
      },
    );
    plans.set(edge.id, [first, along, last]);
  }

  function pickCorridor(edge: RouteEdge, fromSlot: number, toSlot: number): Corridor {
    const lo = Math.min(edge.y1, edge.y2);
    const hi = Math.max(edge.y1, edge.y2);
    const mean = (edge.y1 + edge.y2) / 2;
    let best: Corridor = rowGaps[m];
    let bestCost = Infinity;
    const consider = (track: Corridor, penalty: number): void => {
      const y = track.center;
      const detour = Math.max(0, lo - y) + Math.max(0, y - hi);
      const load = new Set(track.segments.map((seg) => seg.net)).size;
      const cost = detour * 2 + Math.abs(y - mean) * 0.1 + load * 12 + penalty;
      // A near tie keeps the first: a fraction of a pixel must not swap the corridor.
      if (cost < bestCost - COST_TIE) {
        bestCost = cost;
        best = track;
      }
    };
    // Above the first row the sprints' heads may stand: a last resort.
    rowGaps.forEach((track, h) => consider(track, h === 0 ? 60 : 8));
    rowTracks.forEach((track, r) => {
      if (rowFree(r, fromSlot, toSlot)) consider(track, 0);
    });
    return best;
  }

  // The horizontal corridors first: the vertical runs end at their lanes, so two runs
  // meeting at one lane's point — a trunk branching up and down — may share a line.
  for (const track of [...rowGaps, ...rowTracks]) assignLanes(track);
  for (const run of deferred) {
    const at = run.along.corridor.center + (run.along.corridor.offsets.get(run.along.net) ?? 0);
    addSegment(run.corridor, run.net, run.side, run.y, at, run.dir, run.turn);
  }
  for (const track of columnGaps) {
    buses.push(...joinBuses(passes.get(track) ?? []));
    joinTargetBundles(track);
    assignLanes(track);
  }

  for (const edge of edges) {
    const legs = plans.get(edge.id);
    if (legs === undefined) continue;
    if (legs === null) {
      routes.set(edge.id, [
        [edge.x1, edge.y1],
        [edge.x2, edge.y2],
      ]);
      continue;
    }
    const points: RoutePoint[] = [[edge.x1, edge.y1]];
    let x = edge.x1;
    let y = edge.y1;
    for (const leg of legs) {
      const at = leg.corridor.center + (leg.corridor.offsets.get(leg.net) ?? 0);
      if (leg.corridor.kind === "column") x = at;
      else y = at;
      points.push([x, y]);
    }
    points.push([x, edge.y2], [edge.x2, edge.y2]);
    routes.set(edge.id, dedupe(points));
  }
  return { points: routes, buses };
}

function corridor(kind: Corridor["kind"], lo: number, hi: number, pad: number): Corridor {
  return {
    kind,
    center: (lo + hi) / 2,
    half: Math.max(0, (hi - lo) / 2 - pad),
    segments: [],
    offsets: new Map(),
  };
}

function addSegment(
  track: Corridor,
  net: string,
  side: Side,
  a: number,
  b: number,
  dirA: End,
  dirB: End,
  alt?: Segment["alt"],
): Segment {
  const segment: Segment = {
    net,
    side,
    lo: Math.min(a, b),
    hi: Math.max(a, b),
    ends: [
      [a, dirA],
      [b, dirB],
    ],
    alt,
  };
  track.segments.push(segment);
  return segment;
}

/** Sets of targets tried for a bus, at most: a guard for a gap of very many arrows. */
const BUS_CANDIDATES_MAX = 256;

/**
 * Puts the arrows of a column gap that link each of several sources with each of
 * several targets on one lane, the bus covering the most arrows first; the arrows left
 * over keep their lanes. Returns the ids of every bus's arrows.
 */
function joinBuses(passes: readonly Pass[]): Set<string>[] {
  const buses: Set<string>[] = [];
  let left = [...passes];
  for (;;) {
    const targetsOf = new Map<string, Set<string>>();
    for (const { edge } of left) {
      const targets = targetsOf.get(edge.from);
      if (targets) targets.add(edge.to);
      else targetsOf.set(edge.from, new Set([edge.to]));
    }
    const best = largestBus(targetsOf);
    if (!best) return buses;
    const inBus = ({ edge }: Pass): boolean =>
      best.sources.has(edge.from) && best.targets.has(edge.to);
    const joined = left.filter(inBus);
    left = left.filter((each) => !inBus(each));
    const net = `b:${buses.length}`;
    for (const { run } of joined) {
      if (!run) continue;
      run.segment.net = net;
      run.segment.side = "s";
      run.segment.alt = undefined;
      run.leg.net = net;
    }
    buses.push(new Set(joined.map(({ edge }) => edge.id)));
  }
}

/**
 * The sources (two at least) all linked to the same targets (two at least) with the most
 * links between them, or `null`. The sets of targets worth trying are the sources' own
 * and their intersections.
 */
function largestBus(
  targetsOf: Map<string, Set<string>>,
): { sources: Set<string>; targets: Set<string> } | null {
  const candidates: Set<string>[] = [];
  const seen = new Set<string>();
  const consider = (targets: Set<string>): void => {
    if (targets.size < 2 || candidates.length >= BUS_CANDIDATES_MAX) return;
    const key = JSON.stringify([...targets].sort());
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(targets);
  };
  for (const targets of targetsOf.values()) consider(targets);
  // Grows while it is walked, up to the guard.
  for (const candidate of candidates) {
    for (const targets of targetsOf.values()) {
      consider(new Set([...candidate].filter((target) => targets.has(target))));
    }
  }
  let best: { sources: Set<string>; targets: Set<string> } | null = null;
  for (const targets of candidates) {
    const sources = new Set<string>();
    for (const [source, own] of targetsOf) {
      if ([...targets].every((target) => own.has(target))) sources.add(source);
    }
    if (sources.size < 2) continue;
    if (!best || sources.size * targets.size > best.sources.size * best.targets.size) {
      best = { sources, targets };
    }
  }
  return best;
}

/**
 * A run from port to port joins the bundle into its target whenever another arrow into
 * that target runs down the corridor too — so the arrows into one card meet in one
 * line; a source's branches to different targets alone keep their trunk.
 */
function joinTargetBundles(track: Corridor): void {
  const into = new Map<string, number>();
  for (const seg of track.segments) {
    const target = seg.alt?.net ?? (seg.side === "t" ? seg.net : null);
    if (target) into.set(target, (into.get(target) ?? 0) + 1);
  }
  for (const seg of track.segments) {
    if (!seg.alt || (into.get(seg.alt.net) ?? 0) < 2) continue;
    seg.net = seg.alt.net;
    seg.side = "t";
    seg.alt.leg.net = seg.alt.net;
  }
}

/**
 * Gives every net of a corridor a lane: a net's runs are merged into one stretch, and
 * stretches overlapping go to different lanes (first fit, by start). A column gap
 * centres its lanes, sources leaning left and targets right; a row corridor keeps the
 * middle for its pinned runs and spreads the rest off it both ways.
 */
function assignLanes(track: Corridor): void {
  const nets = new Map<string, { side: Side; lo: number; hi: number; pinned: boolean }>();
  for (const seg of track.segments) {
    const known = nets.get(seg.net);
    if (known) {
      known.lo = Math.min(known.lo, seg.lo);
      known.hi = Math.max(known.hi, seg.hi);
      known.pinned ||= seg.pinned === true;
    } else {
      nets.set(seg.net, { side: seg.side, lo: seg.lo, hi: seg.hi, pinned: seg.pinned === true });
    }
  }
  if (nets.size === 0) return;
  const color = (
    group: [string, { lo: number; hi: number }][],
    lanes: { lo: number; hi: number }[][],
  ): Map<string, number> => {
    const out = new Map<string, number>();
    group.sort((a, b) => a[1].lo - b[1].lo || a[1].hi - b[1].hi || a[0].localeCompare(b[0]));
    for (const [net, span] of group) {
      let lane = lanes.findIndex((taken) =>
        taken.every((other) => other.hi + 1 < span.lo || span.hi + 1 < other.lo),
      );
      if (lane < 0) {
        lane = lanes.length;
        lanes.push([]);
      }
      lanes[lane].push(span);
      out.set(net, lane);
    }
    return out;
  };

  if (track.kind === "column") {
    // One set of lanes for both sides, so runs that do not overlap share a line: a
    // source's run takes the leftmost free lane (a new one at the left edge), a
    // target's the rightmost (a new one at the right edge), the sides apart as far
    // as the lanes allow.
    const lanes: { spans: { lo: number; hi: number }[]; nets: string[] }[] = [];
    const fits = (lane: (typeof lanes)[number], span: { lo: number; hi: number }): boolean =>
      lane.spans.every((other) => other.hi <= span.lo + 0.5 || span.hi <= other.lo + 0.5);
    const ordered = [...nets].sort(
      (a, b) => a[1].lo - b[1].lo || a[1].hi - b[1].hi || a[0].localeCompare(b[0]),
    );
    for (const [net, span] of ordered) {
      const left = span.side === "s";
      let lane = left
        ? lanes.find((each) => fits(each, span))
        : [...lanes].reverse().find((each) => fits(each, span));
      if (!lane) {
        lane = { spans: [], nets: [] };
        if (left) lanes.unshift(lane);
        else lanes.push(lane);
      }
      lane.spans.push(span);
      lane.nets.push(net);
    }
    const order = orderLanes(
      lanes.map((lane) => track.segments.filter((seg) => lane.nets.includes(seg.net))),
    );
    const count = lanes.length;
    const step = count > 1 ? Math.min(LANE_STEP, (2 * track.half) / (count - 1)) : 0;
    order.forEach((laneIndex, index) => {
      const lane = lanes[laneIndex];
      for (const net of lane.nets) track.offsets.set(net, (index - (count - 1) / 2) * step);
    });
    return;
  }

  if (track.kind === "rowGap") {
    const lanes: { lo: number; hi: number }[][] = [];
    const all = color([...nets], lanes);
    const count = lanes.length;
    const step = count > 1 ? Math.min(4, (2 * track.half) / (count - 1)) : 0;
    for (const [net, lane] of all) track.offsets.set(net, (lane - (count - 1) / 2) * step);
    return;
  }

  // A row's lane 0 is its middle, held by the pinned runs; the rest alternate below and
  // above it.
  const lanes: { lo: number; hi: number }[][] = [];
  const pinned = [...nets].filter(([, net]) => net.pinned);
  if (pinned.length > 0) lanes.push(pinned.map(([, net]) => net));
  for (const [net] of pinned) track.offsets.set(net, 0);
  const free = color(
    [...nets].filter(([, net]) => !net.pinned),
    lanes,
  );
  const reach = Math.ceil((lanes.length - 1) / 2);
  const step = reach > 0 ? Math.min(10, track.half / reach) : 0;
  for (const [net, lane] of free) {
    track.offsets.set(net, (lane % 2 === 1 ? 1 : -1) * Math.ceil(lane / 2) * step);
  }
}

/** Drops repeated points (a leg of no length), so the corners round properly. */
function dedupe(points: RoutePoint[]): RoutePoint[] {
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
 * the vertical run hops instead, and when it is near the vertical's end too there is
 * no hop. Runs only touching (a trunk's branching) do not cross, and arrows of one bus
 * meeting are its junction; hops closer than
 * their width merge into one. Keyed by the route's id, then by the index of its run
 * (from point i to i + 1).
 */
export function routeHops(
  { points: routes, buses }: LinkRoutes,
  radius: number,
  margin: number,
): Map<string, RouteHops> {
  type Run = { id: string; index: number; a: number; b: number; at: number };
  const horizontal: Run[] = [];
  const vertical: Run[] = [];
  for (const [id, points] of routes) {
    for (let i = 0; i < points.length - 1; i++) {
      const [x1, y1] = points[i];
      const [x2, y2] = points[i + 1];
      if (Math.abs(y1 - y2) < 0.5 && Math.abs(x1 - x2) >= 0.5) {
        horizontal.push({ id, index: i, a: x1, b: x2, at: y1 });
      } else if (Math.abs(x1 - x2) < 0.5 && Math.abs(y1 - y2) >= 0.5) {
        vertical.push({ id, index: i, a: y1, b: y2, at: x1 });
      }
    }
  }
  const inside = (value: number, run: Run, room: number): boolean =>
    value > Math.min(run.a, run.b) + room && value < Math.max(run.a, run.b) - room;
  const centres = new Map<Run, number[]>();
  const add = (run: Run, value: number): void => {
    const list = centres.get(run);
    if (list) list.push(value);
    else centres.set(run, [value]);
  };
  for (const h of horizontal) {
    for (const v of vertical) {
      if (v.id === h.id || !inside(v.at, h, 0.5) || !inside(h.at, v, 0.5)) continue;
      if (buses.some((bus) => bus.has(h.id) && bus.has(v.id))) continue;
      if (inside(v.at, h, margin)) add(h, v.at);
      else if (inside(h.at, v, margin)) add(v, h.at);
    }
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

/** Lanes of a column gap tried in every order up to this many; more keep theirs. */
const ORDER_LANES_MAX = 7;

/**
 * The left-to-right order of a column gap's lanes (given as their runs) that crosses
 * the fewest arrows, the given order winning a tie. A run in a lane left of another
 * crosses it where its horizontal goes right at a height inside the other's run, and
 * the other's crosses it where it goes left at a height inside this one's.
 */
function orderLanes(lanes: Segment[][]): number[] {
  const count = lanes.length;
  const identity = lanes.map((_, index) => index);
  if (count < 2 || count > ORDER_LANES_MAX) return identity;
  const within = (y: number, runs: Segment[]): boolean =>
    runs.some((run) => y > run.lo + 0.5 && y < run.hi - 0.5);
  const ends = (runs: Segment[], dir: End): number[] =>
    runs.flatMap((run) => run.ends.filter(([, end]) => end === dir).map(([y]) => y));
  // cost[a][b]: the crossings with lane a left of lane b.
  const cost = lanes.map((left) =>
    lanes.map(
      (right) =>
        ends(left, "R").filter((y) => within(y, right)).length +
        ends(right, "L").filter((y) => within(y, left)).length,
    ),
  );
  const total = (order: number[]): number => {
    let sum = 0;
    for (let i = 0; i < order.length; i++) {
      for (let j = i + 1; j < order.length; j++) sum += cost[order[i]][order[j]];
    }
    return sum;
  };
  let best = identity;
  let bestCost = total(identity);
  const permute = (prefix: number[], rest: number[]): void => {
    if (bestCost === 0) return;
    if (rest.length === 0) {
      const value = total(prefix);
      if (value < bestCost) {
        bestCost = value;
        best = prefix;
      }
      return;
    }
    rest.forEach((lane, index) =>
      permute([...prefix, lane], [...rest.slice(0, index), ...rest.slice(index + 1)]),
    );
  };
  permute([], identity);
  return best;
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
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i - 1];
    const [cx, cy] = points[i];
    const [nx, ny] = points[i + 1];
    hop(i - 1);
    const inLen = Math.hypot(cx - px, cy - py);
    const outLen = Math.hypot(nx - cx, ny - cy);
    const r = Math.min(radius, inLen / 2, outLen / 2);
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
