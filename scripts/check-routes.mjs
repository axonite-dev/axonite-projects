// Holds the arrows of the task boards to the rule of `src/taskRoutes.ts`. A routing that
// looks right on one board goes wrong on the next, so it is read here on hundreds of random
// ones — the same on every run — in the sizes the screens draw them in: every arrow comes
// from its card to its card, crosses no other card, and nobody following the lines from a
// card arrives at one it is not linked to. The boards in PICTURES are small copies of the
// drawings that were once wrong: add one for every new complaint.
// Run by `yarn build`; more boards: `yarn check:routes <boards of a size> <the first seed>`.
import esbuild from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const bundle = await esbuild.build({
  absWorkingDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  entryPoints: ["src/taskRoutes.ts"],
  bundle: true,
  format: "esm",
  write: false,
});
const code = Buffer.from(bundle.outputFiles[0].contents).toString("base64");
const { routeLinks, stepGrid } = await import(`data:text/javascript;base64,${code}`);

/**
 * A card and the gaps beside and below it on each screen, px; `steps` — how many steps of
 * the grid a card takes, the gap below it being one more: such cards stand between the
 * others' rows too; `apart` — how much more is left above every third row, as round the
 * visual groups; `cloud` — how far a group's cloud reaches past its cards.
 */
const SIZES = {
  "tasks screen": { card: [240, 105], gap: [72, 35], steps: 3, cloud: 16.5 },
  "sprint plan": { card: [190, 76], gap: [28, 8] },
  "sprint plan with groups": { card: [190, 76], gap: [44, 30], apart: 14, cloud: 14 },
  "eagle eye": { card: [36, 36], gap: [56, 12], steps: 3, cloud: 5 },
};

/**
 * `across` and `down` — how many lines the arrows make between the rows and the columns;
 * `groups` — the cards of each visual group.
 */
const PICTURES = [
  {
    name: "arrows into one card run between the rows as one line",
    cards: ["a b c .", "d e f x"],
    links: "a>x b>x c>x",
    across: 1,
  },
  {
    name: "arrows into different cards run there side by side",
    cards: ["a b c d e", "f g h x y"],
    links: "a>x b>y",
    across: 2,
  },
  {
    name: "a card's arrows up and down leave it by one line",
    cards: [". x", "a .", ". y"],
    links: "a>x a>y",
    down: 1,
  },
  {
    name: "cards all linked to the same ones share one line",
    cards: ["a x", "b y"],
    links: "a>x a>y b>x b>y",
    down: 1,
  },
  {
    name: "arrows crosswise change sides on their way, not at the cards",
    cards: ["a x", "b y"],
    links: "a>y b>x",
    down: 3,
  },
  {
    name: "a line into a card is no way for its neighbour at that height",
    cards: ["a .", "b x", ". y"],
    links: "a>x a>y b>y",
  },
  {
    name: "tasks of one step in several columns are passed by, not entered",
    cards: [". a d g .", "p b e h x", ". c f i ."],
    links: [..."abcdefghi"].map((id) => `p>${id} ${id}>x`).join(" "),
  },
  {
    name: "arrows from several columns join before a long way to one card",
    cards: ["a d . .", "b e . x", "c f . ."],
    links: "a>x b>x c>x d>x e>x f>x",
    down: 2,
  },
  {
    name: "arrows to several columns part after a long way from one card",
    cards: [". . a d", "x . b e", ". . c f"],
    links: "x>a x>b x>c x>d x>e x>f",
    down: 2,
  },
  {
    name: "a line over a group keeps off its border",
    cards: ["b c d x", "a g h i"],
    links: "a>x",
    groups: ["g h i"],
  },
  {
    name: "a line between two groups keeps off the borders of both",
    cards: ["g h i .", "a . . x", "k l m ."],
    links: "a>x g>x k>x a>i a>m",
    groups: ["g h i", "k l m"],
  },
  {
    name: "lines down beside groups keep off their borders",
    cards: ["a x", "b y", "c z", "d w", "e v"],
    links: "a>w b>v c>x d>y e>z",
    groups: ["a b c d e", "x y z w v"],
  },
];

/** The router's input for cards (id → its cell) and links between them. */
function boardOf({ card, gap, steps, apart = 0, cloud }, cards, links, groups = []) {
  const cells = [...cards.values()];
  const spans = (axis, count) =>
    Array.from({ length: count }, (_, i) => {
      const more = axis === 1 ? Math.floor(i / 3) * apart : 0;
      const start = 24 + i * (card[axis] + gap[axis]) + more;
      return { start, end: start + card[axis] };
    });
  const columns = spans(0, Math.max(...cells.map(({ slot }) => slot)) + 2);
  const count = Math.ceil(Math.max(...cells.map(({ row }) => row))) + 2;
  let grid = {
    columns,
    rows: spans(1, count),
    occupied: new Set(cells.map(({ slot, row }) => `${slot}:${row}`)),
  };
  let port = (row) => row;
  if (steps) {
    const size = gap[1];
    const lines = Array.from({ length: count * (steps + 1) }, (_, i) => ({
      start: 24 + i * size,
      end: 24 + (i + 1) * size,
    }));
    const stepOf = (row) => Math.round(row * (steps + 1));
    const on = cells.map(({ slot, row }) => ({ slot, row: stepOf(row) }));
    const fine = stepGrid(columns, lines, on, steps);
    grid = fine.grid;
    port = (row) => fine.port(stepOf(row));
  }
  const middle = ({ start, end }) => (start + end) / 2;
  const edges = links.map(([from, to]) => {
    const [fromCell, toCell] = [cards.get(from), cards.get(to)].map(({ slot, row }) => ({
      slot,
      row: port(row),
    }));
    return {
      id: `${from}>${to}`,
      from,
      to,
      fromCell,
      toCell,
      x1: grid.columns[fromCell.slot].end,
      y1: middle(grid.rows[fromCell.row]),
      x2: grid.columns[toCell.slot].start - 1,
      y2: middle(grid.rows[toCell.row]),
    };
  });
  if (cloud) {
    grid.frames = groups.map((ids) => {
      const boxes = ids.map((id) => {
        const { slot, row } = cards.get(id);
        const top = steps ? 24 + Math.round(row * (steps + 1)) * gap[1] : grid.rows[row].start;
        return { ...columns[slot], top, bottom: top + card[1] };
      });
      return {
        left: Math.min(...boxes.map(({ start }) => start)) - cloud,
        top: Math.min(...boxes.map(({ top }) => top)) - cloud,
        right: Math.max(...boxes.map(({ end }) => end)) + cloud,
        bottom: Math.max(...boxes.map(({ bottom }) => bottom)) + cloud,
      };
    });
  }
  return { grid, edges };
}

/**
 * Cards here and there and links between them, most of them to the next columns; with
 * `steps`, half of the cards lower than their row by some of its steps.
 */
function randomBoard(seed, steps) {
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const pick = (list) => list[Math.floor(random() * list.length)];
  const [slots, rows, filled] = [3 + random() * 6, 3 + random() * 9, 0.3 + random() * 0.5];
  const cards = new Map();
  for (let slot = 0; slot < slots; slot++) {
    let shift = 0;
    for (let row = 0; row < rows; row++) {
      if (random() >= filled) continue;
      if (steps && random() < 0.5) shift += Math.floor(random() * (steps + 1)) / (steps + 1);
      cards.set(`${slot}:${row}`, { slot, row: row + shift });
    }
  }
  const links = new Map();
  const add = (from, to) => {
    if (from === to || links.has(`${to}>${from}`)) return;
    links.set(`${from}>${to}`, [from, to]);
  };
  // On every other board some rectangles of cards are groups: nothing else stands in one,
  // nor right by it.
  const groups = [];
  for (let left = seed % 2 === 0 ? 4 : 0; left > 0 && cards.size > 0; left--) {
    const first = cards.get(pick([...cards.keys()]));
    const [wide, high] = [Math.floor(random() * 3), Math.floor(random() * 3)];
    const within = ({ slot, row }, more) =>
      first.slot <= slot &&
      slot <= first.slot + wide &&
      first.row - more <= row &&
      row <= first.row + high + more;
    const inside = [...cards.keys()].filter((id) => within(cards.get(id), 0));
    if (groups.some((ids) => ids.some((id) => within(cards.get(id), 1.5)))) continue;
    for (const [id, cell] of cards) if (within(cell, 1.5) && !within(cell, 0)) cards.delete(id);
    groups.push(inside);
  }
  const ids = [...cards.keys()];
  const backwards = random() < 0.25 ? 0.1 : 0;
  for (let left = ids.length * (0.5 + random() * 1.3); left > 0; left--) {
    const from = pick(ids);
    const { slot } = cards.get(from);
    const ahead = ids.filter((id) => cards.get(id).slot > slot);
    const near = ahead.filter((id) => cards.get(id).slot <= slot + 2);
    const to = pick(random() < backwards ? ids : random() < 0.75 ? near : ahead);
    if (!to) continue;
    add(from, to);
    // Now and then its neighbours are linked to the same cards.
    if (random() > 0.1) continue;
    const beside = ids.filter((id) => cards.get(id).slot === slot).slice(0, 3);
    for (const other of [from, ...beside]) for (const id of near.slice(0, 3)) add(other, id);
  }
  return { cards, links: [...links.values()], groups };
}

/** The straight lines of the arrows, each with the one its arrow goes on by. */
function linesOf(edges, points) {
  const lines = [];
  for (const edge of edges) {
    let last;
    const way = points.get(edge.id);
    for (let i = 1; i < way.length; i++) {
      const across = way[i - 1][1] === way[i][1];
      const [from, to] = across ? [way[i - 1][0], way[i][0]] : [way[i - 1][1], way[i][1]];
      const line = { edge, across, at: way[i][across ? 1 : 0], from, to, index: lines.length };
      line.lo = Math.min(from, to);
      line.hi = Math.max(from, to);
      line.ahead = to > from;
      if (last) last.next = line;
      else line.first = true;
      lines.push(line);
      last = line;
    }
  }
  return lines;
}

/** Lines closer than this, or beside each other for less, are one to the eye, or none, px. */
const EYE = 1;

/** The cards a reader comes to from each card: straight on, turning only as an arrow does. */
function readingsOf(lines) {
  const beside = lines.map((line) =>
    lines.filter(
      (other) =>
        other !== line &&
        other.across === line.across &&
        Math.abs(other.at - line.at) < EYE &&
        Math.min(other.hi, line.hi) - Math.max(other.lo, line.lo) > EYE,
    ),
  );
  const readings = new Map();
  for (const { edge } of lines.filter(({ first }) => first)) readings.set(edge.from, new Set());
  for (const [card, reached] of readings) {
    /** The lines walked, each way, from the farthest place back. */
    const walked = new Map();
    const queue = lines.filter(({ first, edge }) => first && edge.from === card);
    const steps = queue.map((line) => [line, line.ahead, line.from]);
    while (steps.length > 0) {
      const [line, ahead, at] = steps.pop();
      const key = line.index * 2 + (ahead ? 1 : 0);
      const before = walked.get(key);
      if (before !== undefined && (ahead ? before <= at : before >= at)) continue;
      walked.set(key, at);
      for (const other of beside[line.index]) {
        // Which way an arrow goes shows on a line across: to the right, or all of it red.
        if (other.across && other.ahead !== ahead) continue;
        const start = ahead ? Math.max(at, other.lo) : Math.min(at, other.hi);
        const end = ahead ? Math.min(line.hi, other.hi) : Math.max(line.lo, other.lo);
        if ((ahead ? end - start : start - end) > EYE) steps.push([other, ahead, start]);
      }
      if (line.ahead !== ahead) continue;
      if (line.next) steps.push([line.next, line.next.ahead, line.next.from]);
      else reached.add(line.edge.to);
    }
  }
  return readings;
}

/** Nearer than this a line runs along a group's border; a line shorter than that does not, px. */
const OFF_BORDER = 1.5;
const JOG = 20;

/** What is wrong with a drawing. */
function problemsOf({ grid, edges }) {
  const { points } = routeLinks(grid, edges);
  const problems = [];
  for (const { id, x1, y1, x2, y2 } of edges) {
    const way = points.get(id) ?? [];
    const straight = way.every(
      ([x, y], i) => i === 0 || x === way[i - 1][0] || y === way[i - 1][1],
    );
    const arrives = `${way.at(0)} ${way.at(-1)}` === `${[x1, y1]} ${[x2, y2]}`;
    if (!straight || !arrives) return [`${id} goes astray`];
  }
  const lines = linesOf(edges, points);
  for (const cell of grid.occupied) {
    const [slot, row] = cell.split(":").map(Number);
    const [x, y] = [grid.columns[slot], grid.rows[row]];
    for (const { edge, across, at, lo, hi } of lines) {
      const [along, side] = across ? [x, y] : [y, x];
      if (side.start < at && at < side.end && lo < along.end - EYE && along.start + EYE < hi) {
        problems.push(`${edge.id} crosses the card ${cell}`);
      }
    }
  }
  for (const { left, top, right, bottom } of grid.frames ?? []) {
    // A jog is too short to be taken for a border.
    for (const { edge, across, at, lo, hi } of lines) {
      const [from, to, sides] = across
        ? [left, right, [top, bottom]]
        : [top, bottom, [left, right]];
      if (Math.min(hi, to) - Math.max(lo, from) < JOG) continue;
      if (sides.some((side) => Math.abs(side - at) < OFF_BORDER)) {
        problems.push(`${edge.id} runs along the border of a group`);
      }
    }
  }
  const links = new Set(edges.map(({ id }) => id));
  for (const [from, reached] of readingsOf(lines)) {
    for (const to of reached) {
      if (from !== to && !links.has(`${from}>${to}`)) problems.push(`reads as ${from}>${to}`);
    }
  }
  const again = routeLinks(grid, [...edges].reverse()).points;
  if (edges.some(({ id }) => JSON.stringify(points.get(id)) !== JSON.stringify(again.get(id)))) {
    problems.push("depends on the order of the links");
  }
  return problems;
}

const failures = [];
const report = (board, problems) => {
  if (problems.length > 0) failures.push(`${board}: ${problems.slice(0, 3).join("; ")}`);
};

for (const { name, cards: rows, links, groups = [], ...expected } of PICTURES) {
  const pairs = links.split(" ").map((link) => link.split(">"));
  const cards = new Map();
  rows.forEach((ids, row) =>
    ids.split(" ").forEach((id, slot) => {
      if (id !== ".") cards.set(id, { slot, row });
    }),
  );
  for (const [size, sizes] of Object.entries(SIZES)) {
    const parts = groups.map((ids) => ids.split(" "));
    const board = boardOf(sizes, cards, pairs, parts);
    const problems = problemsOf(board);
    const lines = linesOf(board.edges, routeLinks(board.grid, board.edges).points);
    // At a card's height an arrow only leaves or enters it.
    const between = { across: lines.filter(({ first, next }) => !first && next), down: lines };
    for (const [way, count] of Object.entries(expected)) {
      const places = new Set(
        between[way].filter(({ across }) => across === (way === "across")).map(({ at }) => at),
      );
      if (places.size !== count) problems.push(`${places.size} lines ${way}, not ${count}`);
    }
    report(`«${name}» (${size})`, problems);
  }
}

const [boards = 60, firstSeed = 1] = process.argv.slice(2).map(Number);
for (const [size, sizes] of Object.entries(SIZES)) {
  for (let seed = firstSeed; seed < firstSeed + boards; seed++) {
    const { cards, links, groups } = randomBoard(seed, sizes.steps);
    if (links.length > 0)
      report(`${size}, board ${seed}`, problemsOf(boardOf(sizes, cards, links, groups)));
  }
}

if (failures.length > 0) {
  console.error(`check-routes: ${failures.length} boards are drawn wrong.`);
  for (const failure of failures.slice(0, 20)) console.error(`  ${failure}`);
  process.exit(1);
}
const count = boards * Object.keys(SIZES).length;
console.log(`check-routes: ${count} random boards and ${PICTURES.length} pictures are drawn right`);
