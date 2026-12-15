/**
 * A stream's health — on track or not — read off its burndown and its tasks, for the
 * Gantt's mark and forecast tail. Pure: the caller computes the burndown
 * ({@link computeBurndown}) over every task of the stream.
 */
import type { Burndown } from "@/burndown";
import { dayString } from "@/burndown";
import type { StreamStatus } from "@/settings";
import { withPlannedEstimate, formatEstimate, inStreamScope, type StreamTask } from "@/tasks";

/** `late` — the deadline will be missed, `risk` — it may be, `ok` — on track. */
export type StreamHealthLevel = "late" | "risk" | "ok";

export interface StreamHealth {
  level: StreamHealthLevel;
  /** Why the level is not `ok`, worst first; empty for `ok`. */
  reasons: string[];
  /** One line on where the stream stands: the forecast against the deadline. */
  summary: string;
  /**
   * The forecast's finish (a day number, the day the rest burns out) when it falls
   * after the deadline — the Gantt's tail runs to it.
   */
  lateFinish?: number;
}

/** Less margin than this share of a sprint between the forecast and the deadline is a risk. */
const MARGIN_SPRINTS = 0.5;
/** More open tasks than this share without an estimate make the forecast unreliable. */
const UNESTIMATED_SHARE = 0.25;

const OPEN = (task: StreamTask): boolean => task.status !== "done" && task.status !== "canceled";

/** «5 дней» agreeing with `count`. */
function daysWord(count: number): string {
  const tens = count % 100;
  const ones = count % 10;
  if (tens < 11 || tens > 14) {
    if (ones === 1) return `${count} день`;
    if (ones >= 2 && ones <= 4) return `${count} дня`;
  }
  return `${count} дней`;
}

/** «5 задач» agreeing with `count`. */
function tasksWord(count: number): string {
  const tens = count % 100;
  const ones = count % 10;
  if (tens < 11 || tens > 14) {
    if (ones === 1) return `${count} задача`;
    if (ones >= 2 && ones <= 4) return `${count} задачи`;
  }
  return `${count} задач`;
}

function sp(value: number): string {
  return formatEstimate(Math.round(value * 10) / 10);
}

/** A day number as «15.01». */
function shortDay(day: number): string {
  const iso = dayString(day);
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
}

/**
 * The health of a stream with status `status`, its burndown `burndown` and its tasks
 * `tasks` (every one, whatever a board's filter); `null` when there is nothing to judge
 * — the stream is closed, has no deadline or no estimated scope.
 */
export function streamHealth(
  status: StreamStatus,
  burndown: Burndown,
  tasks: readonly StreamTask[],
): StreamHealth | null {
  if (status === "done" || status === "canceled") return null;
  const { end, today, remaining, forecast } = burndown;
  if (end === undefined || burndown.scope <= 0) return null;
  if (remaining <= 0) return { level: "ok", reasons: [], summary: "Все задачи закрыты" };

  const late: string[] = [];
  const risk: string[] = [];
  let lateFinish: number | undefined;
  const started = today >= burndown.start;

  if (end < today) {
    late.push(
      `Срок прошёл ${shortDay(end)} (${daysWord(today - end)} назад), осталось ${sp(remaining)} SP`,
    );
  }
  if (forecast) {
    const pace = `${sp(forecast.basis.kind === "sprints" ? forecast.basis.perSprint : forecast.rate * burndown.sprintUnits)} SP/спринт`;
    if (forecast.finish > end) {
      lateFinish = forecast.finish;
      if (end >= today) {
        const need = burndown.required
          ? `, нужно ${sp(burndown.required.perSprint)} SP/спринт`
          : "";
        late.push(
          `Прогноз финиша ~${shortDay(forecast.finish)} — позже срока на ${daysWord(forecast.finish - end)} (темп ${pace}${need})`,
        );
      } else {
        late.push(`В нынешнем темпе (${pace}) остаток закроется ~${shortDay(forecast.finish)}`);
      }
    } else {
      const margin = end - forecast.finish;
      if (margin < burndown.sprintDays * MARGIN_SPRINTS) {
        risk.push(
          `Запас до срока ${daysWord(margin)} — меньше полуспринта (прогноз ~${shortDay(forecast.finish)})`,
        );
      }
    }
  } else if (burndown.stalled && started) {
    (status === "active" ? late : risk).push(
      `Работа встала: за последнее время ничего не закрыто, осталось ${sp(remaining)} SP`,
    );
  }

  const open = tasks.filter((task) => OPEN(task) && inStreamScope(task)).map(withPlannedEstimate);
  const blocked = open.filter((task) => task.flags.includes("blocked"));
  if (blocked.length > 0) {
    const points = blocked.reduce((sum, task) => sum + (task.estimate ?? 0), 0);
    risk.push(
      `Заблокировано: ${tasksWord(blocked.length)}${points > 0 ? ` (${sp(points)} SP)` : ""}`,
    );
  }
  const unestimated = open.filter((task) => task.estimate === undefined).length;
  if (open.length > 0 && unestimated / open.length > UNESTIMATED_SHARE) {
    risk.push(`Без оценки ${unestimated} из ${tasksWord(open.length)} — прогноз занижает остаток`);
  }

  const summary = forecast
    ? `Прогноз финиша ~${shortDay(forecast.finish)}, срок ${shortDay(end)}; осталось ${sp(remaining)} из ${sp(burndown.scope)} SP`
    : `Срок ${shortDay(end)}; осталось ${sp(remaining)} из ${sp(burndown.scope)} SP${started ? "" : ", стрим ещё не начат"}`;
  const level: StreamHealthLevel = late.length > 0 ? "late" : risk.length > 0 ? "risk" : "ok";
  return { level, reasons: [...late, ...risk], summary, lateFinish };
}
