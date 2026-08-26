import { addIcon, setIcon } from "obsidian";

/** Base icon every project icon is built on (also the ribbon icon). */
export const PROJECT_BASE_ICON = "folder-kanban";

/** Lucide icons are drawn in a 24×24 viewBox — the badge geometry below assumes it. */
const VIEWBOX = 24;

/** `addIcon` puts its content into a 0 0 100 100 viewBox, hence the scale-up. */
const CUSTOM_VIEWBOX = 100;

const SVG_NS = "http://www.w3.org/2000/svg";

/** Инициалы → id уже зарегистрированной через `addIcon` иконки. */
const registered = new Map<string, string>();

/** Внутренняя разметка базовой иконки, вытащенная из Obsidian один раз. */
let baseMarkup: string | null = null;

/**
 * Первые две буквы названия — «инициалы» проекта для бейджа. Пробелы и разделители
 * пропускаются, так что «Аэро флот» даёт «АЭ», а не «А ». Пустое имя даёт `""`,
 * и бейдж тогда не рисуется.
 */
export function projectInitials(project: string): string {
  const letters = Array.from(project).filter((char) => /[\p{L}\p{N}]/u.test(char));
  return letters.slice(0, 2).join("").toUpperCase();
}

/**
 * Бейдж с инициалами: подложка цветом фона выбивает под собой линии папки (иначе
 * штрихи читаются сквозь буквы), поверх — текст `currentColor`, так что иконка
 * наследует цвет текста и темы, как и обычные `svg-icon`. Цвет подложки задаётся
 * через `--axonite-project-icon-bg`: своего фона у иконки нет, а под ней он разный
 * (боковая панель, лента вкладок, заметка).
 */
function createBadge(initials: string): SVGGElement {
  const badge = document.createElementNS(SVG_NS, "g");
  badge.setAttribute("class", "axonite-project-icon-badge");

  // Подложка уходит за правый-нижний край viewBox — обрезается им, лишний радиус
  // скругления не виден.
  const plate = document.createElementNS(SVG_NS, "rect");
  plate.setAttribute("x", "8.5");
  plate.setAttribute("y", "12");
  plate.setAttribute("width", String(VIEWBOX - 8.5));
  plate.setAttribute("height", String(VIEWBOX - 12));
  plate.setAttribute("rx", "2");
  plate.setAttribute("fill", "var(--axonite-project-icon-bg, var(--background-primary))");
  plate.setAttribute("stroke", "none");
  badge.appendChild(plate);

  const text = document.createElementNS(SVG_NS, "text");
  text.setAttribute("x", String(VIEWBOX - 0.5));
  text.setAttribute("y", String(VIEWBOX - 1.5));
  text.setAttribute("text-anchor", "end");
  text.setAttribute("font-size", "11");
  text.setAttribute("font-weight", "700");
  text.setAttribute("letter-spacing", "-0.5");
  text.setAttribute("fill", "currentColor");
  text.setAttribute("stroke", "none");
  text.textContent = initials;
  badge.appendChild(text);

  return badge;
}

/**
 * Рисует иконку проекта в `el`: базовая иконка папки плюс бейдж с инициалами в
 * правом-нижнем углу того же SVG.
 */
export function renderProjectIcon(el: HTMLElement, project: string): void {
  setIcon(el, PROJECT_BASE_ICON);
  const svg = el.querySelector("svg");
  if (!svg) return;
  const initials = projectInitials(project);
  if (initials.length === 0) return;
  svg.appendChild(createBadge(initials));
}

/**
 * Разметка базовой иконки: Obsidian отдаёт lucide-иконки только через `setIcon`,
 * поэтому она один раз рисуется в отсоединённый элемент и оттуда считывается.
 */
function readBaseMarkup(): string {
  if (baseMarkup !== null) return baseMarkup;
  const host = document.createElement("div");
  setIcon(host, PROJECT_BASE_ICON);
  baseMarkup = host.querySelector("svg")?.innerHTML ?? "";
  return baseMarkup;
}

/**
 * Id иконки проекта для мест, где Obsidian принимает только строку, — в первую
 * очередь `ItemView.getIcon()` (иконка вкладки). Иконка регистрируется через
 * `addIcon` при первом обращении; ключ — инициалы, так что проекты с одинаковыми
 * первыми буквами делят одну регистрацию, а не плодят их по числу проектов.
 *
 * Для пустого названия (и если базовую разметку прочитать не удалось) возвращает
 * {@link PROJECT_BASE_ICON} — вкладка получит обычную папку без бейджа.
 */
export function projectIconId(project: string): string {
  const initials = projectInitials(project);
  if (initials.length === 0) return PROJECT_BASE_ICON;
  const cached = registered.get(initials);
  if (cached !== undefined) return cached;

  const base = readBaseMarkup();
  if (base.length === 0) return PROJECT_BASE_ICON;

  // Инициалы могут быть любым алфавитом — в id уходят их код-поинты, чтобы он
  // оставался ASCII-строкой.
  const suffix = Array.from(initials)
    .map((char) => char.codePointAt(0)?.toString(16) ?? "")
    .join("-");
  const id = `axonite-project-${suffix}`;
  const scale = CUSTOM_VIEWBOX / VIEWBOX;
  // Обводка задаётся на группе: у lucide она живёт на корневом `<svg>`, которого
  // здесь нет, — внутри остались только сами фигуры.
  addIcon(
    id,
    `<g transform="scale(${scale})" fill="none" stroke="currentColor" stroke-width="2"` +
      ` stroke-linecap="round" stroke-linejoin="round">${base}` +
      `${createBadge(initials).outerHTML}</g>`,
  );
  registered.set(initials, id);
  return id;
}
