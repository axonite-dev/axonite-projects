/**
 * The tasks screen's burndown (the header's «Burndown» toggle): the stream's story
 * points left day by day (the fact) against the plan to its `end`, burning on workdays only.
 * The plan's line spans the stream's dates or a substream's ({@link BurndownPlan}) — the
 * axis and the rest stay the stream's. Read-only; the numbers come from
 * {@link computeBurndown}.
 */

import { Menu, setIcon, setTooltip } from "obsidian";
import { isDayOff, WorkCalendar } from "@/calendar";
import { formatEstimate, StreamTask } from "@/tasks";
import {
  Burndown,
  BurndownSprintInput,
  computeBurndown,
  dayString,
  dayNumber,
  BurnLine,
  burnLineAt as lineAt,
  forecastAt,
  rulerAt,
  ForecastBasis,
  FORECAST_SPRINT_WINDOWS,
  FORECAST_WINDOW,
  idealAt,
  weekday,
} from "@/burndown";

/** A stream the plan may follow: the stream itself or one of its substreams. */
export interface BurndownPlanChoice {
  path: string;
  title: string;
  start?: string;
  end?: string;
}

/** Whose dates the plan's line spans, and how the screen picks them. */
export interface BurndownPlan {
  /** The stream first, then its substreams. */
  choices: readonly BurndownPlanChoice[];
  /** The one followed — one of `choices`. */
  current: BurndownPlanChoice;
  /** Follows another choice (the stream's own path — its own dates). */
  pick(path: string): void;
}

/** The forecast's basis, one for every stream (plugin settings); `set` stores it and redraws. */
export interface ForecastBasisStore {
  get(): ForecastBasis;
  set(basis: ForecastBasis): void;
}

/** «за …» of a sprint window: 1 → «последний спринт», 0 → «все спринты». */
function windowLabel(window: number): string {
  if (window === 0) return "все спринты";
  if (window === 1) return "последний спринт";
  const mod10 = window % 10;
  const mod100 = window % 100;
  const many = mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14);
  return `${window} ${many ? "последних спринта" : "последних спринтов"}`;
}

function round(value: number, digits: number): string {
  const scale = 10 ** digits;
  return formatEstimate(Math.round(value * scale) / scale);
}

const SVG_NS = "http://www.w3.org/2000/svg";
const PAD = { left: 44, right: 20, top: 22, bottom: 28 };
/** The least room between two labels of the date axis. */
const LABEL_SPACING = 56;
const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
/** The sprints' strip under the plot: its height and the gap above it. */
const STRIP_H = 20;
const STRIP_GAP = 4;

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

/** A sprint's weight in words: «10 раб. дн.» or «54 чел.-дн.». */
function unitsText(data: Burndown): string {
  return `${round(data.sprintUnits, 1)} ${data.units === "capacity" ? "чел.-дн." : "раб. дн."}`;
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

/** The ruler's value kept by the screen (its leaf state); `onChange` is told every edit. */
export interface BurndownRuler {
  value?: number;
  onChange(value: number | undefined): void;
}

/** `d.MM`, then how it stands against the deadline: «, на 5 дней позже срока». */
function finishText(data: Burndown, finish: number): string {
  let text = shortDate(finish);
  if (data.end !== undefined) {
    const late = finish - data.end;
    text +=
      late > 0
        ? `, на ${days(late)} позже срока`
        : late < 0
          ? `, на ${days(-late)} раньше срока`
          : ", день в день";
  }
  return text;
}

/** The summary over the chart and its legend; redrawn when the ruler changes. */
function paintHead(head: HTMLElement, data: Burndown): void {
  head.empty();
  const elapsed = data.actual.length - 1;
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
  if (data.forecast) facts.push(`прогноз ${finishText(data, data.forecast.finish)}`);
  head.createSpan({ cls: "axonite-projects-burndown-facts", text: facts.join(" · ") });
  const legend = head.createDiv({ cls: "axonite-projects-burndown-legend" });
  legend.createSpan({ cls: "axonite-projects-burndown-key is-actual", text: "Факт" });
  if (data.ideal)
    legend.createSpan({ cls: "axonite-projects-burndown-key is-ideal", text: "План" });
  if (data.forecast)
    legend.createSpan({ cls: "axonite-projects-burndown-key is-forecast", text: "Прогноз" });
  if (data.ruler)
    legend.createSpan({ cls: "axonite-projects-burndown-key is-ruler", text: "Линейка" });
}

/**
 * Draws the burndown of `tasks` into `container`; returns the disposer (the chart
 * follows the container's size until then). The ruler is redrawn in place as it is
 * typed — the rest stays.
 */
export function renderBurndown(
  container: HTMLElement,
  tasks: readonly StreamTask[],
  plan: BurndownPlan,
  today: string,
  sprints: readonly BurndownSprintInput[],
  basisStore: ForecastBasisStore,
  ruler: BurndownRuler,
  calendar: WorkCalendar,
): () => void {
  const basis = basisStore.get();
  let rulerValue = ruler.value;
  const stream = plan.choices[0] ?? plan.current;
  const own = plan.current.path === stream.path;
  // A substream bounds the plan's line only: the axis, the deadline and the rest stay the stream's.
  const window = own ? undefined : { start: plan.current.start, end: plan.current.end };
  const compute = (): Burndown =>
    computeBurndown(
      tasks,
      stream.start,
      stream.end,
      today,
      sprints,
      basis,
      rulerValue,
      calendar,
      window,
    );
  let data = compute();
  const root = container.createDiv({ cls: "axonite-projects-burndown" });
  const head = root.createDiv({ cls: "axonite-projects-burndown-head" });
  paintHead(head, data);
  if (plan.choices.length > 1) renderPlanPicker(root, plan);

  const whose = own ? "стрима" : `подстрима «${plan.current.title}»`;
  const notes: string[] = [];
  if (plan.current.end === undefined)
    notes.push(`У ${whose} нет даты окончания — плановой линии нет.`);
  else if (!data.ideal && data.scope > 0)
    notes.push(`До срока ${whose} в объёме не было задач — плановой линии нет.`);
  if (data.unestimated > 0)
    notes.push(`Без оценки: ${tasksWord(data.unestimated)} — на графике не учтены.`);
  if (data.undated > 0)
    notes.push(`Закрыты без даты закрытия: ${tasksWord(data.undated)} — на графике не учтены.`);
  if (data.sprints.length > 0)
    notes.push(
      "Под графиком — спринты: у закончившихся SP, закрытые в них; у текущего и будущих — взятые в них сейчас. Клик ставит число в линейку.",
    );
  notes.push("Оценки — текущие: переоценка задачи меняет график задним числом.");

  renderBasis(root, data, basisStore);

  const hasPoints = data.actual.some((v) => v > 0) || data.scope > 0;
  if (!hasPoints) {
    root.createDiv({
      cls: "axonite-projects-burndown-empty",
      text: "Нет задач с оценкой в SP — графику не из чего строиться.",
    });
    for (const note of notes) root.createDiv({ cls: "axonite-projects-burndown-note", text: note });
    return () => root.remove();
  }

  // What it takes to make the deadline; its number puts itself into the ruler.
  const need =
    data.remaining > 0 && data.today >= data.start && data.end !== undefined
      ? root.createDiv({ cls: "axonite-projects-burndown-need" })
      : null;

  // The ruler: «Прикинуть: [ N ] SP в спринт → date».
  let setRuler: (value: number | undefined) => void = () => undefined;
  if (data.remaining > 0 && data.today >= data.start) {
    const row = root.createDiv({ cls: "axonite-projects-burndown-ruler" });
    row.createSpan({ text: "Прикинуть:" });
    const input = row.createEl("input", {
      cls: "axonite-projects-burndown-ruler-input",
      type: "number",
    });
    input.min = "0";
    input.step = "1";
    const typical =
      data.forecast?.basis.kind === "sprints" ? data.forecast.basis.perSprint : undefined;
    if (typical !== undefined) input.placeholder = round(typical, 1);
    if (rulerValue !== undefined) input.value = String(rulerValue);
    row.createSpan({ text: `SP в спринт (${unitsText(data)})` });
    if (data.units === "capacity")
      setTooltip(
        row,
        "Линейка идёт по ёмкости каждого спринта: в спринт с отпусками и праздниками — меньше",
      );
    const result = row.createSpan({ cls: "axonite-projects-burndown-ruler-result" });
    const clear = row.createEl("button", {
      cls: "axonite-projects-burndown-ruler-clear clickable-icon",
    });
    clear.type = "button";
    setIcon(clear, "x");
    setTooltip(clear, "Убрать линейку");
    const paintResult = (): void => {
      result.setText(data.ruler ? `→ ${finishText(data, data.ruler.finish)}` : "");
      clear.toggleClass("is-hidden", rulerValue === undefined);
    };
    paintResult();
    setRuler = (value) => {
      rulerValue = value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;
      data = compute();
      paintHead(head, data);
      paintResult();
      ruler.onChange(rulerValue);
      redraw();
    };
    input.addEventListener("input", () => {
      const raw = input.value.trim().replace(",", ".");
      setRuler(raw === "" ? undefined : Number(raw));
    });
    clear.addEventListener("click", () => {
      input.value = "";
      setRuler(undefined);
    });
    const pick = setRuler;
    setRuler = (value) => {
      input.value = value === undefined ? "" : formatEstimate(value);
      pick(value);
    };
  }

  if (need) renderNeed(need, data, (value) => setRuler(value));

  const chart = root.createDiv({ cls: "axonite-projects-burndown-chart" });
  for (const note of notes) root.createDiv({ cls: "axonite-projects-burndown-note", text: note });

  let width = 0;
  let height = 0;
  const redraw = (): void => draw(chart, data, width, height, (value) => setRuler(value), calendar);
  const observer = new ResizeObserver(() => {
    const w = chart.clientWidth;
    const h = chart.clientHeight;
    if (w === width && h === height) return;
    width = w;
    height = h;
    redraw();
  });
  observer.observe(chart);
  return () => {
    observer.disconnect();
    root.remove();
  };
}

/** `d.MM – d.MM` of a choice's dates, or what it lacks. */
function choiceDates(choice: BurndownPlanChoice): string {
  const start = dayNumber(choice.start);
  const end = dayNumber(choice.end);
  if (start === undefined && end === undefined) return "без сроков";
  return `${start === undefined ? "…" : shortDate(start)} – ${end === undefined ? "…" : shortDate(end)}`;
}

/**
 * «План — по срокам подстрима «Разработка» (1.12 – 19.12)»: the dotted-underlined part
 * opens a menu of the stream and its substreams, the followed one ticked.
 */
function renderPlanPicker(root: HTMLElement, plan: BurndownPlan): void {
  const line = root.createDiv({ cls: "axonite-projects-burndown-basis" });
  const own = plan.current.path === plan.choices[0]?.path;
  line.appendText("План — по срокам ");
  const pick = line.createSpan({
    cls: "axonite-projects-capacity-stat",
    text: own ? "стрима" : `подстрима «${plan.current.title}»`,
  });
  setTooltip(pick, "Выбрать, по чьим срокам строить план");
  line.appendText(` (${choiceDates(plan.current)}).`);
  pick.addEventListener("click", (event) => {
    const menu = new Menu();
    plan.choices.forEach((choice, i) => {
      menu.addItem((item) =>
        item
          .setTitle(`${i === 0 ? "Весь стрим" : choice.title} · ${choiceDates(choice)}`)
          .setChecked(choice.path === plan.current.path)
          .onClick(() => {
            if (choice.path !== plan.current.path) plan.pick(choice.path);
          }),
      );
    });
    menu.showAtMouseEvent(event);
  });
}

/**
 * «Чтобы успеть к 15.12 (26 дней, ≈ 1,9 спринта), брать по 9,2 SP в спринт — в 2 раза
 * больше текущего темпа (4,5)»; the number puts itself into the ruler, whose line then
 * ends on the deadline.
 */
function renderNeed(line: HTMLElement, data: Burndown, pick: (value: number) => void): void {
  const required = data.required;
  if (data.end === undefined) return;
  if (!required) {
    line.addClass("is-late");
    line.setText(
      data.end === data.today
        ? `Срок — сегодня, осталось ${formatEstimate(data.remaining)} SP.`
        : `Срок прошёл, осталось ${formatEstimate(data.remaining)} SP.`,
    );
    return;
  }
  line.appendText(
    `Чтобы успеть к ${shortDate(data.end)} (${days(required.days)}, ≈ ${round(required.sprints, 1)} спр.), брать по `,
  );
  const perSprint = Math.round(required.perSprint * 10) / 10;
  const value = line.createSpan({
    cls: "axonite-projects-burndown-need-value",
    text: `${formatEstimate(perSprint)} SP в спринт`,
  });
  setTooltip(value, "Поставить в линейку");
  value.addEventListener("click", () => pick(perSprint));
  const forecast = data.forecast;
  const pace =
    forecast === undefined
      ? undefined
      : forecast.basis.kind === "sprints"
        ? forecast.basis.perSprint
        : forecast.rate * data.sprintUnits;
  if (pace === undefined || pace <= 0) {
    line.appendText(data.stalled ? " — сейчас темп нулевой." : ".");
    return;
  }
  const ratio = required.perSprint / pace;
  const now = `${round(pace, 1)} SP`;
  line.appendText(
    ratio >= 1.1
      ? ` — в ${round(ratio, 1)} раза больше текущего темпа (${now}).`
      : ratio <= 0.9
        ? ` — текущего темпа (${now}) хватает с запасом.`
        : ` — примерно текущий темп (${now}).`,
  );
  if (ratio >= 1.1) line.addClass("is-late");
}

/**
 * What the forecast is read from, in words, under the summary: the statistic and the
 * sprint window are dotted-underlined switches, as in the capacity popup's velocity
 * heading (median ⇄ mean, last sprint → 2 → all).
 */
function renderBasis(root: HTMLElement, data: Burndown, store: ForecastBasisStore): void {
  if (data.remaining <= 0 || data.today < data.start) return;
  const line = root.createDiv({ cls: "axonite-projects-burndown-basis" });
  const asked = data.basisAsked;
  const ended = data.sprints.filter((sprint) => sprint.ended && sprint.active);
  const idle = data.sprints.filter((sprint) => sprint.ended && !sprint.active).length;
  const forecast = data.forecast;
  if (ended.length === 0) {
    const window = days(FORECAST_WINDOW);
    if (forecast?.basis.kind === "days") {
      line.appendText(
        `Прогноз — по темпу за последние ${window}: ${round(forecast.rate, 2)} SP в рабочий день.`,
      );
    } else line.appendText(`Прогноза нет: за последние ${window} ничего не закрыто.`);
    line.appendText(
      data.sprints.length === 0
        ? " Спринтов у задач стрима не найдено."
        : idle > 0
          ? " Закончившихся спринтов с задачами стрима пока нет."
          : " Закончившихся спринтов пока нет.",
    );
    line.appendText(" Рост объёма не учтён.");
    return;
  }
  const counted = asked.window > 0 ? ended.slice(-asked.window) : ended;
  line.appendText(forecast ? "Прогноз — по " : "Прогноза нет: по ");
  const stat = line.createSpan({
    cls: "axonite-projects-capacity-stat",
    text: asked.stat === "mean" ? "среднему" : "медиане",
  });
  setTooltip(stat, asked.stat === "mean" ? "Считать по медиане" : "Считать по среднему");
  stat.addEventListener("click", () =>
    store.set({ ...asked, stat: asked.stat === "mean" ? "median" : "mean" }),
  );
  line.appendText(" закрытого за ");
  const windows = FORECAST_SPRINT_WINDOWS as readonly number[];
  const next = windows[(windows.indexOf(asked.window) + 1) % windows.length] ?? windows[0];
  const span = line.createSpan({
    cls: "axonite-projects-capacity-stat",
    text: windowLabel(asked.window),
  });
  setTooltip(
    span,
    asked.window > ended.length
      ? `Закончившихся спринтов с задачами стрима пока ${ended.length}. Считать за ${windowLabel(next)}`
      : `Считать за ${windowLabel(next)}`,
  );
  span.addEventListener("click", () => store.set({ ...asked, window: next }));
  const perSprint = forecast?.basis.kind === "sprints" ? forecast.basis.perSprint : 0;
  const capacity = data.units === "capacity";
  line.appendText(" — ");
  const value = line.createSpan({
    cls: "axonite-projects-burndown-basis-value",
    text: capacity
      ? `${round(forecast?.rate ?? 0, 2)} SP на чел.-день`
      : `${round(perSprint, 1)} SP в спринт`,
  });
  setTooltip(
    value,
    counted
      .map((sprint) =>
        capacity && sprint.capacity
          ? `${sprint.name}: ${formatEstimate(sprint.done)} SP / ${round(sprint.capacity, 1)} чел.-дн. = ${round(sprint.done / sprint.capacity, 2)}`
          : `${sprint.name}: ${formatEstimate(sprint.done)} SP`,
      )
      .join("\n"),
  );
  if (idle > 0) {
    line.appendText(" (");
    const skipped = line.createSpan({
      text: `пропущено спринтов без задач стрима: ${idle}`,
    });
    setTooltip(
      skipped,
      "Спринты, в которых ни одна задача стрима не была в работе, в темп не входят",
    );
    line.appendText(")");
  }
  if (forecast?.basis.kind === "sprints") {
    line.appendText(
      capacity
        ? ` — ≈ ${round(perSprint, 1)} SP в спринт ёмкостью ${unitsText(data)}; дальше — по ёмкости каждого спринта.`
        : ` (${unitsText(data)}), ${round(forecast.rate, 2)} SP в рабочий день.`,
    );
  } else line.appendText(".");
  line.appendText(" Рост объёма не учтён.");
}

function draw(
  chart: HTMLElement,
  data: Burndown,
  width: number,
  height: number,
  onPickSprint: (points: number) => void,
  calendar: WorkCalendar,
): void {
  chart.empty();
  if (width < 120 || height < 80) return;
  const strip = data.sprints.length > 0 ? STRIP_H + STRIP_GAP : 0;
  const plotW = width - PAD.left - PAD.right;
  const plotH = height - PAD.top - PAD.bottom - strip;
  const maxValue = Math.max(1, data.ideal?.value ?? 0, ...data.actual);
  const step = niceStep(maxValue, Math.max(2, Math.floor(plotH / 48)));
  const top = Math.ceil(maxValue / step) * step;
  const x = (b: number): number => PAD.left + (b / data.days) * plotW;
  const y = (v: number): number => PAD.top + (1 - v / top) * plotH;

  const root = svg(chart, "svg", { width, height }, "axonite-projects-burndown-svg");

  // Days off (weekends, the project's holidays), faintly.
  const dayW = plotW / data.days;
  if (dayW >= 2) {
    for (let i = 0; i < data.days; i++) {
      if (!isDayOff(data.start + i, calendar)) continue;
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
      { x1: x(i), x2: x(i), y1: PAD.top + plotH + strip, y2: PAD.top + plotH + strip + 4 },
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

  // The sprints: what each took (a running or future one) or closed (an ended one).
  const stripY = PAD.top + plotH + STRIP_GAP;
  for (const sprint of data.sprints) {
    const from = Math.max(0, sprint.start - data.start);
    const to = Math.min(data.days, sprint.end - data.start + 1);
    if (to <= from) continue;
    const current = !sprint.ended && sprint.start <= data.today;
    const points = sprint.ended ? sprint.done : (sprint.taken ?? 0);
    const group = svg(root, "g", {}, "is-sprint");
    if (current) group.addClass("is-current");
    else if (!sprint.ended) group.addClass("is-future");
    else if (!sprint.active) group.addClass("is-idle");
    const w = Math.max(0, x(to) - x(from) - 2);
    svg(group, "rect", { x: x(from) + 1, y: stripY, width: w, height: STRIP_H, rx: 3 });
    if (w >= 16) {
      const label = svg(group, "text", { x: x(from) + 1 + w / 2, y: stripY + STRIP_H / 2 + 4 });
      label.textContent =
        !sprint.ended && w >= 72 ? `взято ${formatEstimate(points)}` : formatEstimate(points);
    }
    const dates =
      `${shortDate(sprint.start)} – ${shortDate(sprint.end)}` +
      (sprint.capacity !== undefined ? ` · ${round(sprint.capacity, 1)} чел.-дн.` : "");
    const tip = sprint.ended
      ? `${sprint.name} · ${dates}\nЗакрыто: ${formatEstimate(sprint.done)} SP` +
        (sprint.active ? "" : "\nЗадач стрима в работе не было — в прогноз не входит")
      : `${sprint.name} · ${dates}${current ? " · текущий" : ""}\nВзято: ${formatEstimate(points)} SP` +
        (current ? `\nЗакрыто: ${formatEstimate(sprint.done)} SP` : "");
    svg(group, "title", {}).textContent = `${tip}\nКлик — в линейку`;
    group.addEventListener("click", () => onPickSprint(points));
  }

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
    const { from, points } = data.ideal;
    const line = points.map((v, i) => `${x(from + i)},${y(v)}`);
    svg(root, "polyline", { points: line.join(" ") }, "is-ideal");
  }

  // A forecast-like line's vertices, cut at the axis' end: a day's boundaries, then zero.
  const burnPoints = (line: BurnLine): string => {
    const end = Math.min(line.to, data.days);
    const at = (b: number): number => lineAt(line, b) ?? 0;
    const vertices: string[] = [];
    for (let b = line.from; b < end; b++) vertices.push(`${x(b)},${y(at(b))}`);
    vertices.push(`${x(end)},${y(at(end))}`);
    return vertices.join(" ");
  };

  // The forecast: from today's point down to zero at the recent pace, day by day.
  if (data.forecast) {
    const to = Math.min(data.forecast.to, data.days);
    svg(root, "polyline", { points: burnPoints(data.forecast) }, "is-forecast");
    if (data.forecast.to <= data.days) {
      svg(root, "circle", { cx: x(to), cy: y(0), r: 3.5 }, "is-forecast-dot");
      const label = svg(root, "text", { x: x(to), y: y(0) - 8 }, "is-forecast-label");
      label.textContent = `≈ ${shortDate(data.forecast.finish)}`;
    }
  }

  // The ruler: the same kind of line at the pace asked.
  if (data.ruler) {
    const to = Math.min(data.ruler.to, data.days);
    svg(root, "polyline", { points: burnPoints(data.ruler) }, "is-ruler");
    if (data.ruler.to <= data.days) {
      svg(root, "circle", { cx: x(to), cy: y(0), r: 3.5 }, "is-ruler-dot");
      // Above the forecast's label when the two would meet.
      const near =
        data.forecast !== undefined &&
        data.forecast.to <= data.days &&
        Math.abs(x(data.forecast.to) - x(to)) < 56;
      const label = svg(root, "text", { x: x(to), y: y(0) - (near ? 22 : 8) }, "is-ruler-label");
      label.textContent = `≈ ${shortDate(data.ruler.finish)}`;
    }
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
  // The plan's own dot, under the main one (fact, else forecast, else ruler).
  const planDot = svg(root, "circle", { cx: 0, cy: 0, r: 4 }, "is-guide-dot is-ideal-dot");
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
    // Today's own point is the fact; the forecast starts after it.
    const ahead = b > now ? forecastAt(data, b) : undefined;
    const asked = b > now ? rulerAt(data, b) : undefined;
    if (left !== undefined) line(`Осталось: ${formatEstimate(left)} SP`, "is-actual");
    if (ahead !== undefined)
      line(`По прогнозу: ${formatEstimate(Math.round(ahead * 10) / 10)} SP`, "is-forecast");
    if (asked !== undefined)
      line(`По линейке: ${formatEstimate(Math.round(asked * 10) / 10)} SP`, "is-ruler");
    if (plan !== undefined)
      line(`По плану: ${formatEstimate(Math.round(plan * 10) / 10)} SP`, "is-ideal");
    if (data.burnt[i] > 0) line(`Закрыто: ${formatEstimate(data.burnt[i])} SP`);
    if (data.added[i] > 0) line(`Добавлено: ${formatEstimate(data.added[i])} SP`);
    if (data.dropped[i] > 0) line(`Отменено: ${formatEstimate(data.dropped[i])} SP`);
    if (left === undefined && plan === undefined && ahead === undefined && asked === undefined)
      line("Ещё не наступил");

    root.addClass("is-hovered");
    guide.setAttribute("x1", String(x(b)));
    guide.setAttribute("x2", String(x(b)));
    const shown = left ?? ahead ?? asked;
    planDot.toggleClass("is-hidden", plan === undefined);
    if (plan !== undefined) {
      planDot.setAttribute("cx", String(x(b)));
      planDot.setAttribute("cy", String(y(plan)));
    }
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
