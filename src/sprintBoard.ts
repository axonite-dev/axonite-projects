import {
  cellKey,
  gatherGroups,
  placeTasks,
  StreamTask,
  TaskCell,
  TaskPlacement,
  TaskPosition,
  wholeRowPositions,
} from "@/tasks";

/**
 * The **sprint board** of the plan screen: every stream's tasks on one grid whose
 * columns are grouped by sprint — the same projection the tasks screen draws for one
 * stream (`projectOnSprints`), stretched over all of them. Each stream is a lane laid
 * out on its own (`placeTasks` over its stored positions, brought to whole rows: a task
 * right of what it waits for); inside a sprint's group the lane keeps its own columns in their order, and the
 * group is as wide as the widest lane needs, so a sprint is one vertical across the
 * whole board. Pure: no DOM.
 */

/** A lane's input: a stream's tasks and which group each stands in. */
export interface BoardLaneInput {
  key: string;
  tasks: readonly StreamTask[];
  /** The stored positions of the stream's board (`taskSlots`). */
  positions: ReadonlyMap<string, TaskPosition>;
  /** The group key of a task (a sprint note's path); `null` — the backlog group. */
  groupOf: (task: StreamTask) => string | null;
}

/** A group of columns: one sprint, or the backlog (`key: null`). */
export interface BoardGroup {
  key: string | null;
  /** The group's first column. */
  first: number;
  /** How many columns it spans (at least one). */
  span: number;
}

export interface BoardLane {
  key: string;
  /** The lane's tasks on the board's columns, rows squeezed to the occupied ones. */
  placement: TaskPlacement;
}

export interface SprintBoardLayout {
  groups: BoardGroup[];
  lanes: BoardLane[];
  /** Columns of the whole board. */
  columnCount: number;
}

/**
 * Lays `lanes` out on the groups `keys` (left to right; a task whose group is not
 * among them goes to the `null` group, which must be there). Links whose waiting task
 * stands in its predecessor's column or left of it are the lane's conflicts.
 */
export function layoutSprintBoard(
  keys: readonly (string | null)[],
  lanes: readonly BoardLaneInput[],
): SprintBoardLayout {
  const known = new Set(keys);
  const groupKey = (lane: BoardLaneInput, task: StreamTask): string | null => {
    const key = lane.groupOf(task);
    return known.has(key) ? key : null;
  };

  // Each lane's own columns, per group: the base slots its tasks there stand in.
  const bases = lanes.map((lane) => {
    const placement = placeTasks(lane.tasks, wholeRowPositions(lane.positions), 1);
    const slots = new Map<string | null, number[]>();
    for (const task of lane.tasks) {
      const slot = placement.slotOf.get(task.path);
      if (slot === undefined) continue;
      const key = groupKey(lane, task);
      const list = slots.get(key) ?? [];
      if (!list.includes(slot)) list.push(slot);
      slots.set(key, list);
    }
    for (const list of slots.values()) list.sort((a, b) => a - b);
    return { placement, slots };
  });

  const groups: BoardGroup[] = [];
  let cursor = 0;
  for (const key of keys) {
    const span = Math.max(1, ...bases.map((base) => base.slots.get(key)?.length ?? 0));
    groups.push({ key, first: cursor, span });
    cursor += span;
  }
  const firstOf = new Map(groups.map((group) => [group.key, group.first]));

  const out = lanes.map((lane, index): BoardLane => {
    const { placement, slots } = bases[index];
    const slotOf = new Map<string, number>();
    for (const task of lane.tasks) {
      const slot = placement.slotOf.get(task.path);
      if (slot === undefined) continue;
      const key = groupKey(lane, task);
      const local = slots.get(key)?.indexOf(slot) ?? 0;
      slotOf.set(task.path, (firstOf.get(key) ?? 0) + Math.max(0, local));
    }
    // A group's tasks kept together on the board's columns (see `gatherGroups`); a
    // column holds one base slot, so the cells stay unique.
    const groupOf = new Map(lane.tasks.map((task) => [task.path, task.group]));
    const placed = new Map<string, TaskCell>();
    for (const [path, slot] of slotOf) {
      placed.set(path, { slot, row: placement.rowOf.get(path) ?? 0 });
    }
    const gathered = gatherGroups(placed, (path) => groupOf.get(path), 1);
    // Rows squeezed to the occupied ones.
    const used = [...new Set([...gathered.values()].map((cell) => cell.row))].sort((a, b) => a - b);
    const rowIndex = new Map(used.map((row, i) => [row, i]));
    const rowOf = new Map<string, number>();
    const cells = new Map<string, string>();
    for (const [path, cell] of gathered) {
      const row = rowIndex.get(cell.row) ?? 0;
      rowOf.set(path, row);
      cells.set(cellKey(cell.slot, row), path);
    }
    const links = placement.links.filter((link) => slotOf.has(link.from) && slotOf.has(link.to));
    return {
      key: lane.key,
      placement: {
        slotOf,
        rowOf,
        cells,
        columnCount: cursor,
        rowCount: used.length,
        links,
        conflicts: links.filter(
          (link) => (slotOf.get(link.to) ?? 0) <= (slotOf.get(link.from) ?? 0),
        ),
      },
    };
  });
  return { groups, lanes: out, columnCount: cursor };
}
