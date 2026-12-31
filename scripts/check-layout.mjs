// Holds the automatic layout of the tasks board (`src/taskLayout.ts`) to its promises on
// random boards — the same on every run: done once it is done, wherever the cards stood
// before; the board shows it as it was laid out — no two cards in one place, every visual
// group in a rectangle of its own, its shorter columns tight in the middle; and no rows are
// left empty, at the top or between the cards. Run by `yarn build`; more boards: `yarn check:layout <boards> <the first seed>`.
import esbuild from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bundle = await esbuild.build({
  absWorkingDir: root,
  stdin: {
    contents: 'export * from "./src/taskLayout"; export * from "./src/tasks";',
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  write: false,
  // The tasks' model names Obsidian's classes, the layout uses none.
  plugins: [
    {
      name: "no-obsidian",
      setup(build) {
        build.onResolve({ filter: /^obsidian$/ }, (args) => ({ path: args.path, namespace: "no" }));
        build.onLoad({ filter: /.*/, namespace: "no" }, () => ({
          contents: "module.exports = new Proxy({}, { get: () => class {} });",
        }));
      },
    },
  ],
});
const code = Buffer.from(bundle.outputFiles[0].contents).toString("base64");
const { autoLayoutPositions, gatherPlacement, placeTasks, CARD_STEPS, ROW_PITCH, GROUP_SPACE } =
  await import(`data:text/javascript;base64,${code}`);

/** The most steps left empty over the whole width: an empty row and the gap under a card. */
const MOST_EMPTY = ROW_PITCH + 1;

function randomOf(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Tasks waiting for earlier ones, some of them in groups, some alike, some by themselves. */
function randomTasks(random) {
  const count = 3 + Math.floor(random() * 45);
  const groups = random() < 0.3 ? 0 : 1 + Math.floor(random() * 8);
  const inGroups = random();
  const links = random() * 2;
  const tasks = [];
  while (tasks.length < count) {
    const before = new Set();
    for (let left = random() * links * 2; left > 0.5 && tasks.length > 0; left--) {
      const near = random() < 0.7 ? Math.min(12, tasks.length) : tasks.length;
      before.add(tasks[tasks.length - 1 - Math.floor(random() * near)].path);
    }
    const group =
      groups > 0 && random() < inGroups ? `g${Math.floor(random() * groups)}` : undefined;
    // Now and then several tasks of one step of the work.
    for (let twins = random() < 0.08 ? 2 + random() * 9 : 1; twins >= 1; twins--) {
      const id = String(tasks.length).padStart(3, "0");
      const status = ["todo", "in_progress", "done", "canceled"][Math.floor(random() * 4)];
      tasks.push({
        path: id,
        title: id,
        created: id,
        status,
        group,
        dependsOnPaths: [...before],
      });
    }
  }
  return tasks;
}

/** What the board shows for the stored positions. */
const shown = (tasks, positions) => gatherPlacement(placeTasks(tasks, positions), tasks);
const cellsOf = (tasks, { slotOf, rowOf }) =>
  tasks.map(({ path: id }) => `${id} ${slotOf.get(id)}:${rowOf.get(id)}`);

/**
 * The columns of several tasks standing loose or off the middle of their group's rectangle,
 * in the groups with no link that is the only one inside at both its ends: such a link may
 * keep a column where it runs straight. `every` — in those groups too.
 */
function offCentre(tasks, { slotOf, rowOf }, every = false) {
  const problems = [];
  for (const group of new Set(tasks.flatMap(({ group }) => group ?? []))) {
    const own = tasks.filter((task) => task.group === group);
    const paths = new Set(own.map(({ path: id }) => id));
    const before = new Map(
      own.map((task) => [task.path, task.dependsOnPaths.filter((id) => paths.has(id))]),
    );
    const after = (id) => own.filter((task) => before.get(task.path).includes(id)).length;
    const lone = own.some(({ path: id }) => {
      const [only, ...rest] = before.get(id);
      return only !== undefined && rest.length === 0 && after(only) === 1;
    });
    if (lone && !every) continue;
    const columns = new Map();
    for (const { path: id } of own) {
      columns.set(slotOf.get(id), [...(columns.get(slotOf.get(id)) ?? []), rowOf.get(id)]);
    }
    const all = [...columns.values()].flat();
    const ends = Math.min(...all) + Math.max(...all);
    const most = Math.max(...[...columns.values()].map((rows) => rows.length));
    for (const [slot, rows] of columns) {
      if (rows.length === 1 || rows.length === most) continue;
      const [first, last] = [Math.min(...rows), Math.max(...rows)];
      if (last - first !== (rows.length - 1) * ROW_PITCH || first + last !== ends) {
        problems.push(`column ${slot} of ${group} is off its middle`);
      }
    }
  }
  return problems;
}

function problemsOf(tasks, random) {
  const problems = [];
  const anywhere = new Map(
    tasks.map(({ path: id }) => [
      id,
      { slot: Math.floor(random() * 6), row: Math.floor(random() * 80) },
    ]),
  );
  const positions = autoLayoutPositions(tasks, anywhere, shown(tasks, anywhere));
  const board = shown(tasks, positions);
  const cells = cellsOf(tasks, board);
  const moved = tasks.filter(({ path: id }) => positions.get(id).row !== board.rowOf.get(id));
  if (moved.length > 0) problems.push(`the board moves ${moved.length} cards of it`);
  if (board.conflicts.length > 0) problems.push(`${board.conflicts.length} links are broken`);

  const again = shown(tasks, autoLayoutPositions(tasks, positions, board));
  const changed = cellsOf(tasks, again).filter((cell, i) => cell !== cells[i]);
  if (changed.length > 0) problems.push(`done again it moves ${changed.length} cards`);

  problems.push(...offCentre(tasks, board));

  const rows = new Set();
  for (const row of board.rowOf.values()) {
    for (let step = 0; step < CARD_STEPS; step++) rows.add(row + step);
  }
  let empty = 0;
  for (let row = 0; row < board.rowCount; row++) {
    empty = rows.has(row) ? 0 : empty + 1;
    if (row === 0 && empty > 0) problems.push("the first row is empty");
    if (empty > MOST_EMPTY + GROUP_SPACE) {
      problems.push(`${empty} steps are empty at ${row}`);
      break;
    }
  }
  return problems;
}

/** Boards that were once laid out wrong: the whole of them slid down, the top left empty. */
const ONCE_WRONG = [5004, 11446, 13196];

/**
 * A group once laid out wrong: the four tasks waiting for `sample` stood apart, pulled up and
 * down by the links of the outer ones, and off the middle of the group.
 */
function pulledApart() {
  const links = {
    far: [],
    base: [],
    things: [],
    fences: ["base"],
    smoke: ["base"],
    roads: ["base"],
    shadows: ["base"],
    piers: ["base"],
    models: ["things", "base"],
    sample: ["smoke", "roads", "shadows"],
    wind: ["sample", "far"],
    yards: ["sample", "fences"],
    animals: ["sample"],
    placed: ["sample", "models"],
    rest: ["placed"],
  };
  return Object.entries(links).map(([id, dependsOnPaths]) => ({
    path: id,
    title: id,
    created: id,
    status: "todo",
    group: id === "far" || id === "base" ? undefined : "valley",
    dependsOnPaths,
  }));
}

const [random = 150, firstSeed = 1] = process.argv.slice(2).map(Number);
const seeds = [...ONCE_WRONG, ...Array.from({ length: random }, (_, i) => firstSeed + i)];
const boards = seeds.length + 1;
const failures = [];
for (const seed of seeds) {
  const random = randomOf(seed);
  const tasks = randomTasks(random);
  const problems = problemsOf(tasks, random);
  if (problems.length > 0) failures.push(`board ${seed} (${tasks.length}): ${problems.join("; ")}`);
}
{
  const tasks = pulledApart();
  const board = shown(tasks, autoLayoutPositions(tasks, new Map(), null));
  const problems = offCentre(tasks, board, true);
  if (problems.length > 0) failures.push(`the group pulled apart: ${problems.join("; ")}`);
}
if (failures.length > 0) {
  console.error(`check-layout: ${failures.length} of ${boards} boards are laid out wrong.`);
  for (const failure of failures.slice(0, 20)) console.error(`  ${failure}`);
  process.exit(1);
}
console.log(`check-layout: ${boards} boards are laid out right`);
