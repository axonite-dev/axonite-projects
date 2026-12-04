/**
 * The team statistics' chart (over the table of `TeamStatsView`, as wide as it): what
 * each person closed per sprint, a line per person. The sprints stand evenly along the
 * x axis, labelled with their numbers; the chart is redrawn whenever the table or the
 * tab resizes. A person's colour is their place in the table (`seriesClass`), the swatch
 * before the name in the table being the legend. People are lit — their lines over the
 * faded rest — while pinned (a click on the name or the line, `onPin`) or hovered
 * (`onHover` tells the table, which lights the row); a lone lit person also gets their
 * norm for each sprint as a dashed staircase and, under each sprint's label, their
 * days in it (the sprint plan's row of days, through the host's `days`). Hovering the plot names the nearest sprint's
 * numbers and lights its column in the table.
 */

import { formatAmount } from "@/capacity";

const SVG_NS = "http://www.w3.org/2000/svg";
/** The chart's height; the room above the plot, under it (the sprints' labels) and left of it. */
const CHART_H = 220;
const PAD_TOP = 14;
/** The row of a lit person's days under the sprints' labels (`renderSprintDays`). */
const DAYS_H = 18;
const PAD_BOTTOM = 26 + DAYS_H;
const PAD_LEFT = 32;
/** The series' colours in order — the theme's own, picked to stay apart for colour-blind eyes. */
const SERIES_COUNT = 8;

/** The class giving a person's colour (`--axonite-series`); past the palette — grey. */
export function seriesClass(index: number): string {
  return index < SERIES_COUNT ? `is-series-${index}` : "is-series-other";
}

/** A sprint of the chart. */
export interface ChartColumn {
  /** The table's cells of the sprint's column, lit while the sprint is hovered. */
  cells: HTMLElement[];
  /** The axis' label (the sprint's number). */
  label: string;
  title: string;
  excluded: boolean;
  hasData: boolean;
}

/** A person's line: the SP closed in each column, `undefined` where not in the sprint. */
export interface ChartSeries {
  key: string;
  title: string;
  index: number;
  values: (number | undefined)[];
  /**
   * The norm in each column — what the person was expected to close there, given their
   * free days — drawn as a staircase while they are lit; `undefined` where none.
   */
  norms: (number | undefined)[];
}

export interface TeamStatsChart {
  /** Lights these people (the rest faded); none — all as they are. */
  focus(keys: ReadonlySet<string>): void;
  destroy(): void;
}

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

/** A tick step of 1, 2 or 5 × 10ⁿ giving about `count` ticks up to `max`. */
function niceStep(max: number, count: number): number {
  const rough = Math.max(max / count, 1e-9);
  const power = 10 ** Math.floor(Math.log10(rough));
  const unit = rough / power;
  const step = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10;
  return Math.max(1, step * power);
}

/** Draws the chart into `host` (as wide as `table`, right above it). */
export function renderTeamStatsChart(
  host: HTMLElement,
  table: HTMLTableElement,
  columns: readonly ChartColumn[],
  series: readonly ChartSeries[],
  onHover: (key: string | null) => void,
  onPin: (key: string) => void,
  /** Draws a person's days in a sprint into `parent`; nothing where none are known. */
  days?: (parent: HTMLElement, key: string, column: number) => void,
): TeamStatsChart {
  host.addClass("axonite-projects-team-stats-chart");
  host.style.height = `${CHART_H}px`;
  const tip = host.createDiv({ cls: "axonite-projects-team-stats-chart-tip" });
  let focused: ReadonlySet<string> = new Set();
  let root: SVGSVGElement | null = null;
  const daysLayer = host.createDiv({ cls: "axonite-projects-team-stats-chart-days" });
  let daysCells: HTMLElement[] = [];
  let daysOf: string | null = null;

  const applyFocus = (): void => {
    if (!root) return;
    root.toggleClass("has-focus", focused.size > 0);
    // A norm is drawn for a lone lit person only: several levels would be a tangle.
    root.toggleClass("is-single", focused.size === 1);
    for (const group of Array.from(root.querySelectorAll("[data-key]"))) {
      group.toggleClass("is-focused", focused.has(group.getAttribute("data-key") ?? ""));
    }
    // The days of a lone lit person under the sprints, drawn anew only when they change.
    const single = focused.size === 1 ? [...focused][0] : null;
    if (single === daysOf) return;
    daysOf = single;
    daysCells.forEach((cell, i) => {
      cell.empty();
      if (single !== null && days) days(cell, single, i);
    });
  };

  const draw = (): void => {
    root?.remove();
    const width = host.clientWidth;
    if (width === 0 || columns.length === 0) return;
    const slot = (width - PAD_LEFT) / columns.length;
    const x = (i: number): number => PAD_LEFT + slot * (i + 0.5);
    const values = series.flatMap((line) => [
      ...line.values.filter((v): v is number => v !== undefined),
      ...line.norms.filter((v): v is number => v !== undefined),
    ]);
    const step = niceStep(Math.max(1, ...values), 4);
    const top = Math.ceil(Math.max(1, ...values) / step) * step;
    const plotH = CHART_H - PAD_TOP - PAD_BOTTOM;
    const y = (value: number): number => PAD_TOP + plotH * (1 - value / top);

    root = svg(host, "svg", { width, height: CHART_H }, "axonite-projects-team-stats-svg");
    host.appendChild(daysLayer);
    daysLayer.empty();
    daysLayer.style.top = `${CHART_H - DAYS_H + 2}px`;
    daysCells = columns.map((_, i) => {
      const cell = daysLayer.createDiv({ cls: "axonite-projects-team-stats-chart-day-row" });
      const cellW = Math.max(0, Math.min(slot - 12, 140));
      cell.style.left = `${x(i) - cellW / 2}px`;
      cell.style.width = `${cellW}px`;
      return cell;
    });
    daysOf = null;
    // Excluded sprints: a band behind their slot.
    columns.forEach((column, i) => {
      if (!column.excluded) return;
      const band = { x: PAD_LEFT + slot * i, y: PAD_TOP, width: slot, height: plotH };
      svg(root as SVGSVGElement, "rect", band, "is-excluded");
    });
    for (let value = 0; value <= top; value += step) {
      const level = { x1: PAD_LEFT, x2: width, y1: y(value), y2: y(value) };
      svg(root, "line", level, value === 0 ? "is-baseline" : "is-grid");
      const label = svg(root, "text", { x: PAD_LEFT - 8, y: y(value) + 4 }, "is-value");
      label.textContent = String(value);
    }
    const unit = svg(root, "text", { x: PAD_LEFT - 8, y: PAD_TOP - 4 }, "is-value");
    unit.textContent = "SP";
    columns.forEach((column, i) => {
      const cls = column.excluded ? "is-sprint is-excluded-label" : "is-sprint";
      const label = svg(root as SVGSVGElement, "text", { x: x(i), y: CHART_H - DAYS_H - 8 }, cls);
      label.textContent = column.label;
    });
    // The plot's background catches the pointer; the lines over it catch it for a person.
    svg(root, "rect", { x: PAD_LEFT, y: 0, width: width - PAD_LEFT, height: CHART_H }, "is-hit");

    for (const line of series) {
      const group = svg(
        root,
        "g",
        { "data-key": line.key },
        `is-series ${seriesClass(line.index)}`,
      );
      // The norm per sprint: a step over each sprint's slot, the steps of neighbouring
      // sprints joined, shown while the person is lit.
      let steps: string[] = [];
      let last: { x: number; y: number } | undefined;
      const flushSteps = (): void => {
        if (steps.length > 0) svg(group, "path", { d: steps.join(" ") }, "is-norm");
        steps = [];
      };
      line.norms.forEach((value, i) => {
        if (value === undefined) return flushSteps();
        const left = PAD_LEFT + slot * i;
        steps.push(`${steps.length === 0 ? "M" : "L"}${left},${y(value)} H${left + slot}`);
        last = { x: left + slot, y: y(value) };
      });
      flushSteps();
      if (last) {
        const label = svg(group, "text", { x: last.x - 4, y: last.y - 5 }, "is-norm-label");
        label.textContent = "норма";
      }
      let run: string[] = [];
      const flush = (): void => {
        if (run.length > 1) {
          const points = run.join(" ");
          svg(group, "polyline", { points }, "is-line-hit");
          svg(group, "polyline", { points }, "is-line");
        }
        run = [];
      };
      line.values.forEach((value, i) => {
        if (value === undefined || !columns[i].hasData) return flush();
        run.push(`${x(i)},${y(value)}`);
      });
      flush();
      line.values.forEach((value, i) => {
        if (value === undefined || !columns[i].hasData) return;
        const cls = columns[i].excluded ? "is-dot is-hollow" : "is-dot";
        svg(group, "circle", { cx: x(i), cy: y(value), r: 4 }, cls);
      });
      group.addEventListener("pointerenter", () => onHover(line.key));
      group.addEventListener("pointerleave", () => onHover(null));
      group.addEventListener("click", () => onPin(line.key));
    }
    applyFocus();

    // Hover: the nearest sprint's guide, its column in the table and its numbers.
    const guide = svg(root, "line", { x1: 0, x2: 0, y1: PAD_TOP, y2: PAD_TOP + plotH }, "is-guide");
    let hovered = -1;
    const light = (index: number): void => {
      if (index === hovered) return;
      columns[hovered]?.cells.forEach((cell) => cell.removeClass("is-hovered"));
      columns[index]?.cells.forEach((cell) => cell.addClass("is-hovered"));
      hovered = index;
    };
    root.addEventListener("pointerleave", () => {
      root?.removeClass("is-hovered");
      tip.removeClass("is-shown");
      light(-1);
    });
    root.addEventListener("pointermove", (event) => {
      const px = event.clientX - host.getBoundingClientRect().left;
      if (px < PAD_LEFT) {
        root?.removeClass("is-hovered");
        tip.removeClass("is-shown");
        return light(-1);
      }
      const i = Math.min(columns.length - 1, Math.max(0, Math.floor((px - PAD_LEFT) / slot)));
      const column = columns[i];
      light(i);
      root?.addClass("is-hovered");
      guide.setAttribute("x1", String(x(i)));
      guide.setAttribute("x2", String(x(i)));
      tip.empty();
      tip.createDiv({
        cls: "axonite-projects-team-stats-chart-tip-title",
        text: column.excluded ? `${column.title} — исключён` : column.title,
      });
      if (!column.hasData) {
        tip.createDiv({ text: "Нет данных — обновите из Jira" });
      } else {
        const rows = series
          .filter((line) => line.values[i] !== undefined)
          .sort((a, b) => (b.values[i] as number) - (a.values[i] as number));
        for (const line of rows) {
          const row = tip.createDiv({
            cls: `axonite-projects-team-stats-chart-tip-row ${seriesClass(line.index)}`,
          });
          row.toggleClass("is-focused", focused.has(line.key));
          row.createSpan({ cls: "axonite-projects-team-stats-swatch" });
          row.createSpan({ cls: "axonite-projects-team-stats-chart-tip-name", text: line.title });
          const norm = line.norms[i];
          if (norm !== undefined) {
            row.createSpan({
              cls: "axonite-projects-team-stats-chart-tip-norm",
              text: `норма ~${formatAmount(norm)}`,
            });
          }
          row.createSpan({ text: formatAmount(line.values[i] as number) });
        }
        if (rows.length === 0) tip.createDiv({ text: "Никто не закрыл" });
      }
      tip.addClass("is-shown");
      const tipW = tip.offsetWidth;
      const flip = x(i) + 12 + tipW > width;
      tip.style.left = `${flip ? x(i) - 12 - tipW : x(i) + 12}px`;
      tip.style.top = `${PAD_TOP}px`;
    });
  };

  let hostWidth = -1;
  const observer = new ResizeObserver(() => {
    const w = host.clientWidth;
    if (w === hostWidth) return;
    hostWidth = w;
    draw();
  });
  observer.observe(host);
  observer.observe(table);

  return {
    focus(keys) {
      focused = keys;
      applyFocus();
    },
    destroy() {
      observer.disconnect();
    },
  };
}
