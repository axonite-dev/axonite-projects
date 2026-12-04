import type { IntegrationId } from "@/integrations";

/**
 * Дежурства — on-call duties pulled from an integration offering them. A period track
 * whose note says `source: <integration>` and `schedule: <id>` is drawn from the shifts of that
 * schedule instead of its period notes, read-only (the shifts are edited where they
 * live). The shifts are fetched by the plugin and cached in `data.json` (see
 * {@link DutyCacheEntry}), so the chart draws offline from the last sync.
 */

/** A duty's source is an integration offering `duties` (see `integrations.ts`). */
export type DutySource = IntegrationId;

/** One on-call shift, as every source boils down to. */
export interface DutyShift {
  /** Start, an ISO date-time. */
  start: string;
  /** End, exclusive, an ISO date-time. */
  end: string;
  /** The on-call user's email, when the source tells it — matched against `email` of a person. */
  email?: string;
  /** What to show when no person matches: the user's name, email or id. */
  name: string;
  /** An override wins over a regular shift at the same moment. */
  override: boolean;
}

/** A schedule's cached shifts, as the last sync left them. */
export interface DutyCacheEntry {
  /** When the shifts were fetched, an ISO date-time. */
  fetchedAt: string;
  shifts: DutyShift[];
  /** Why the last sync failed, when it did; the shifts are then the previous ones. */
  error?: string;
}

/** The cache key of a track's schedule. */
export function dutyCacheKey(source: DutySource, schedule: string): string {
  return `${source}:${schedule}`;
}

/**
 * A schedule a duty track was fed from before its source changed (`previous_sources`
 * of the track note): it covers the days before `until` (`YYYY-MM-DD`, exclusive) and
 * after the previous entry's `until`. Its shifts stay drawn from the cache, frozen —
 * the old service may be gone.
 */
export interface DutyEra {
  source: DutySource;
  schedule: string;
  until: string;
}

/** Epoch milliseconds of the local midnight a `YYYY-MM-DD` day starts at. */
function localMidnight(iso: string): number {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year, month - 1, day).getTime();
}

/** The shifts cut to `[from, to)` (epoch ms; `undefined` — open), those left empty dropped. */
function clipShifts(shifts: readonly DutyShift[], from?: number, to?: number): DutyShift[] {
  const clipped: DutyShift[] = [];
  for (const shift of shifts) {
    const start = Date.parse(shift.start);
    const end = Date.parse(shift.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const a = from !== undefined && start < from ? from : start;
    const b = to !== undefined && end > to ? to : end;
    if (b <= a) continue;
    clipped.push({
      ...shift,
      start: a === start ? shift.start : new Date(a).toISOString(),
      end: b === end ? shift.end : new Date(b).toISOString(),
    });
  }
  return clipped;
}

/**
 * A schedule's shifts after a sync of the window starting at `from` (epoch ms): the
 * fetched ones from `from` on, the cached ones before it — so the history outlives the
 * sync's window instead of being cut to its last {@link DUTY_SYNC_PAST_DAYS}.
 */
export function mergeDutyHistory(
  cached: readonly DutyShift[],
  fetched: readonly DutyShift[],
  from: number,
): DutyShift[] {
  return [...clipShifts(cached, undefined, from), ...clipShifts(fetched, from)];
}

/**
 * The shifts a duty track draws: each previous source's within its era (see
 * {@link DutyEra}), the current one's from the last era's end on. `shiftsOf` reads a
 * schedule's cached shifts.
 */
export function dutyTrackShifts(
  track: { source?: DutySource; schedule?: string; previousSources?: readonly DutyEra[] },
  shiftsOf: (source: DutySource, schedule: string) => readonly DutyShift[] | undefined,
): DutyShift[] {
  if (!track.source || !track.schedule) return [];
  const shifts: DutyShift[] = [];
  let since: number | undefined;
  for (const era of track.previousSources ?? []) {
    const until = localMidnight(era.until);
    shifts.push(...clipShifts(shiftsOf(era.source, era.schedule) ?? [], since, until));
    since = until;
  }
  shifts.push(...clipShifts(shiftsOf(track.source, track.schedule) ?? [], since));
  return shifts;
}

/** Days before today a sync fetches, so the recent past stays drawn. */
export const DUTY_SYNC_PAST_DAYS = 30;
/** Days after today a sync fetches. */
export const DUTY_SYNC_FUTURE_DAYS = 120;

/** Epoch milliseconds of the local noon of a day index (the chart's UTC-based day numbers). */
export function localNoonOfDay(day: number): number {
  const date = new Date(day * 86_400_000);
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 12).getTime();
}

/** A run of days with the same people on duty — one cell of a duty track. */
export interface DutyRun {
  /** First day, a day index. */
  start: number;
  /** Last day, inclusive, a day index. */
  end: number;
  /** The shifts on duty on these days (one per person), in the order they started. */
  shifts: DutyShift[];
}

/**
 * Cuts shifts into whole days: a day belongs to whoever is on duty at its noon (local
 * time) — a handover at 10:00 hands the day to the incoming one. An override at noon
 * hides the regular shifts then; several people at once (parallel rotations) share the
 * day. Consecutive days with the same people make one run; `noonOfDay` maps a day
 * index to its local noon in epoch milliseconds.
 */
export function dutyRuns(
  shifts: DutyShift[],
  firstDay: number,
  lastDay: number,
  noonOfDay: (day: number) => number = localNoonOfDay,
): DutyRun[] {
  const parsed = shifts
    .map((shift) => ({ shift, from: Date.parse(shift.start), to: Date.parse(shift.end) }))
    .filter((item) => Number.isFinite(item.from) && Number.isFinite(item.to) && item.to > item.from)
    .sort((a, b) => a.from - b.from);
  const runs: DutyRun[] = [];
  let open: (DutyRun & { key: string }) | null = null;
  for (let day = firstDay; day <= lastDay; day++) {
    const noon = noonOfDay(day);
    let onDuty = parsed.filter((item) => item.from <= noon && noon < item.to);
    if (onDuty.some((item) => item.shift.override)) {
      onDuty = onDuty.filter((item) => item.shift.override);
    }
    const byPerson = new Map<string, DutyShift>();
    for (const { shift } of onDuty) {
      const who = (shift.email ?? shift.name).toLowerCase();
      if (!byPerson.has(who)) byPerson.set(who, shift);
    }
    const key = [...byPerson.keys()].join("\n");
    if (open && open.key === key) {
      open.end = day;
      continue;
    }
    if (open && open.key !== "")
      runs.push({ start: open.start, end: open.end, shifts: open.shifts });
    open = { start: day, end: day, shifts: [...byPerson.values()], key };
  }
  if (open && open.key !== "") runs.push({ start: open.start, end: open.end, shifts: open.shifts });
  return runs;
}
