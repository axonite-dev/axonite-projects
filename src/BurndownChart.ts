/**
 * The tasks screen's burndown (the header's «Burndown» toggle): the stream's story
 * points left day by day (the fact) against the straight line to its `end` (the plan).
 * Read-only; the numbers come from {@link computeBurndown}.
 */

import type { Stream } from "@/model";
import { formatEstimate, StreamTask } from "@/tasks";
import { Burndown, computeBurndown, dayString, idealAt, weekday } from "@/burndown";

const SVG_NS = "http://www.w3.org/2000/svg";
const PAD = { left: 44, right: 20, top: 22, bottom: 28 };
/** The least room between two labels of the date axis. */
const LABEL_SPACING = 56;
const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];

function svg<K extends keyof SVGElementTagNameMap>(
  parent: Element,
  tag: K,
  attrs: Record<string, string | number>,
  cls?: string,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  if (cls) el.setAttribute("class", cls);
  parent.appendChild(el);
  return el;
}

/** `d.MM` of a day number. */
function shortDate(day: number): string {
  const [, month, date] = dayString(day).split("-");
  return `${Number(date)}.${month}`;
}

/** A tick step of 1, 2 or 5 × 10ⁿ giving about `count` ticks up to `max`. */
function niceStep(max: number, count: number): number {
  const rough = Math.max(max / count, 1e-9);
  const power = 10 ** Math.floor(Math.log10(rough));
  const unit = rough / power;
  const step = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10;
  return Math.max(1, step * power);
}

function days(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  const word =
    mod10 === 1 && mod100 !== 11
      ? "день"
      : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)
        ? "дня"
        : "дней";
  return `${n} ${word}`;
}

function tasksWord(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} задача`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} задачи`;
  return `${n} задач`;
}

/**
 * Draws the burndown of `tasks` into `container`; returns the disposer (the chart
 * follows the container's size until then).
 */
export function renderBurndown(
  container: HTMLElement,
  tasks: readonly StreamTask[],
  stream: Stream,
  today: string,
): () => void {
  const data = computeBurndown(tasks, stream.start, stream.end, today);
  const root = container.createDiv({ cls: "axonite-projects-burndown" });

  const elapsed = data.actual.length - 1;
  const head = root.createDiv({ cls: "axonite-projects-burndown-head" });
  const facts: string[] = [
    `Осталось ${formatEstimate(data.remaining)} из ${formatEstimate(data.scope)} SP`,
  ];
  const planNow = idealAt(data, elapsed);
  if (planNow !== undefined && elapsed > 0 && data.actual.length > 0) {
    const delta = data.actual[elapsed] - planNow;
    const rounded = Math.round(delta * 10) / 10;
    facts.push(
      Math.abs(rounded) < 0.5
        ? "идём по плану"
        : rounded > 0
          ? `отставание ${formatEstimate(rounded)} SP от плана`
          : `опережение ${formatEstimate(-rounded)} SP`,
    );
  }
  if (data.end !== undefined) {
    const left = data.end - data.today;
    facts.push(
      left > 0
        ? `срок ${shortDate(data.end)}, через ${days(left)}`
        : left === 0
          ? `срок ${shortDate(data.end)} — сегодня`
          : `срок ${shortDate(data.end)} прошёл ${days(-left)} назад`,
    );
  }
  head.createSpan({ cls: "axonite-projects-burndown-facts", text: facts.join(" · ") });
  const legend = head.createDiv({ cls: "axonite-projects-burndown-legend" });
  legend.createSpan({ cls: "axonite-projects-burndown-key is-actual", text: "Факт" });
  if (data.ideal)
    legend.createSpan({ cls: "axonite-projects-burndown-key is-ideal", text: "План" });

  const notes: string[] = [];
  if (data.end === undefined) notes.push("У стрима нет даты окончания — плановой прямой нет.");
  else if (!data.ideal && data.scope > 0)
    notes.push("До срока стрима в объёме не было задач — плановой прямой нет.");
  if (data.unestimated > 0)
    notes.push(`Без оценки: ${tasksWord(data.unestimated)} — на графике не учтены.`);
  if (data.undated > 0)
    notes.push(`Закрыты без даты закрытия: ${tasksWord(data.undated)} — на графике не учтены.`);
  notes.push("Оценки — текущие: переоценка задачи меняет график задним числом.");

  const hasPoints = data.actual.some((v) => v > 0) || data.scope > 0;
  if (!hasPoints) {
    root.createDiv({
      cls: "axonite-projects-burndown-empty",
      text: "Нет задач с оценкой в SP — графику не из чего строиться.",
    });
    for (const note of notes) root.createDiv({ cls: "axonite-projects-burndown-note", text: note });
    return () => root.remove();
  }

  const chart = root.createDiv({ cls: "axonite-projects-burndown-chart" });
  for (const note of notes) root.createDiv({ cls: "axonite-projects-burndown-note", text: note });

  let width = 0;
  let height = 0;
  const observer = new ResizeObserver(() => {
    const w = chart.clientWidth;
    const h = chart.clientHeight;
    if (w === width && h === height) return;
    width = w;
    height = h;
    draw(chart, data, w, h);
  });
  observer.observe(chart);
  return () => {
    observer.disconnect();
    root.remove();
  };
}

function draw(chart: HTMLElement, data: Burndown, width: number, height: number): void {
  chart.empty();
  if (width < 120 || height < 80) return;
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom;
  const maxValue = Math.max(1, data.ideal?.value ?? 0, ...data.actual);
  const step = niceStep(maxValue, Math.max(2, Math.floor(plotH / 48)));
  const top = Math.ceil(maxValue / step) * step;
  const x = (b: number): number => PAD.left + (b / data.days) * plotW;
  const y = (v: number): number => PAD.top + (1 - v / top) * plotH;

  const root = svg(chart, "svg", { width, height }, "axonite-projects-burndown-svg");

  // Weekends, faintly.
  const dayW = plotW / data.days;
  if (dayW >= 2) {
    for (let i = 0; i < data.days; i++) {
      const wd = weekday(data.start + i);
      if (wd !== 0 && wd !== 6) continue;
      svg(root, "rect", { x: x(i), y: PAD.top, width: dayW, height: plotH }, "is-weekend");
    }
  }

  // The value axis: grid lines and labels.
  for (let v = 0; v <= top + 1e-9; v += step) {
    svg(root, "line", { x1: PAD.left, x2: PAD.left + plotW, y1: y(v), y2: y(v) }, "is-grid");
    const label = svg(root, "text", { x: PAD.left - 6, y: y(v) + 4 }, "is-axis is-value");
    label.textContent = formatEstimate(v);
  }

  // The date axis: a label under the day it names, spaced to fit; weekly ones on Mondays.
  const stride = Math.max(1, Math.ceil(LABEL_SPACING / dayW));
  const weekly = stride > 1 ? Math.ceil(stride / 7) * 7 : 1;
  for (let i = 0; i < data.days; i++) {
    const day = data.start + i;
    const show = stride === 1 ? true : (day - 4) % weekly === 0; // day 4 (1970-01-05) is a Monday
    if (!show) continue;
    svg(
      root,
      "line",
      { x1: x(i), x2: x(i), y1: PAD.top + plotH, y2: PAD.top + plotH + 4 },
      "is-tick",
    );
    const label = svg(root, "text", { x: x(i + 0.5), y: height - 8 }, "is-axis is-date");
    label.textContent = shortDate(day);
  }
  svg(
    root,
    "line",
    { x1: PAD.left, x2: PAD.left + plotW, y1: PAD.top + plotH, y2: PAD.top + plotH },
    "is-baseline",
  );

  // The deadline and today.
  const marker = (b: number, text: string, cls: string): void => {
    if (b < 0 || b > data.days) return;
    svg(root, "line", { x1: x(b), x2: x(b), y1: PAD.top - 6, y2: PAD.top + plotH }, cls);
    const label = svg(root, "text", { x: x(b), y: PAD.top - 9 }, `${cls} is-marker-label`);
    label.textContent = text;
  };
  if (data.end !== undefined) marker(data.end - data.start + 1, "срок", "is-deadline");
  const now = data.actual.length - 1;
  if (data.today >= data.start && data.today - data.start < data.days)
    marker(now, "сегодня", "is-today");

  // The plan.
  if (data.ideal) {
    const { from, value, to } = data.ideal;
    svg(root, "line", { x1: x(from), y1: y(value), x2: x(to), y2: y(0) }, "is-ideal");
  }

  // The fact: an area and its line.
  if (data.actual.length > 1) {
    const points = data.actual.map((v, b) => `${x(b)},${y(v)}`);
    svg(
      root,
      "polygon",
      { points: [`${x(0)},${y(0)}`, ...points, `${x(now)},${y(0)}`].join(" ") },
      "is-actual-area",
    );
    svg(root, "polyline", { points: points.join(" ") }, "is-actual");
  }
  if (data.actual.length > 0)
    svg(root, "circle", { cx: x(now), cy: y(data.actual[now]), r: 3.5 }, "is-actual-dot");

  // Hover: a guide at the nearest day's end and the day's numbers.
  const guide = svg(root, "line", { x1: 0, x2: 0, y1: PAD.top, y2: PAD.top + plotH }, "is-guide");
  const dot = svg(root, "circle", { cx: 0, cy: 0, r: 4 }, "is-guide-dot");
  const tip = chart.createDiv({ cls: "axonite-projects-burndown-tip" });
  const hit = svg(
    root,
    "rect",
    { x: PAD.left, y: 0, width: plotW, height: PAD.top + plotH },
    "is-hit",
  );
  const hide = (): void => {
    root.removeClass("is-hovered");
    tip.removeClass("is-shown");
  };
  hit.addEventListener("pointerleave", hide);
  hit.addEventListener("pointermove", (event) => {
    const box = chart.getBoundingClientRect();
    const px = event.clientX - box.left;
    const b = Math.min(data.days, Math.max(1, Math.round(((px - PAD.left) / plotW) * data.days)));
    const day = data.start + b - 1;
    const i = b - 1;
    tip.empty();
    tip.createDiv({
      cls: "axonite-projects-burndown-tip-day",
      text: `${WEEKDAYS[weekday(day)]}, ${shortDate(day)}`,
    });
    const line = (text: string, cls = ""): void => {
      tip.createDiv({ cls: `axonite-projects-burndown-tip-line ${cls}`.trim(), text });
    };
    const left = b < data.actual.length ? data.actual[b] : undefined;
    const plan = idealAt(data, b);
    if (left !== undefined) line(`Осталось: ${formatEstimate(left)} SP`, "is-actual");
    if (plan !== undefined)
      line(`По плану: ${formatEstimate(Math.round(plan * 10) / 10)} SP`, "is-ideal");
    if (data.burnt[i] > 0) line(`Закрыто: ${formatEstimate(data.burnt[i])} SP`);
    if (data.added[i] > 0) line(`Добавлено: ${formatEstimate(data.added[i])} SP`);
    if (data.dropped[i] > 0) line(`Отменено: ${formatEstimate(data.dropped[i])} SP`);
    if (left === undefined && plan === undefined) line("Ещё не наступил");

    root.addClass("is-hovered");
    guide.setAttribute("x1", String(x(b)));
    guide.setAttribute("x2", String(x(b)));
    const shown = left ?? plan;
    dot.toggleClass("is-hidden", shown === undefined);
    if (shown !== undefined) {
      dot.setAttribute("cx", String(x(b)));
      dot.setAttribute("cy", String(y(shown)));
    }
    tip.addClass("is-shown");
    const tipW = tip.offsetWidth;
    const flip = x(b) + 12 + tipW > width;
    tip.style.left = `${flip ? x(b) - 12 - tipW : x(b) + 12}px`;
    tip.style.top = `${PAD.top}px`;
  });
}
