import { getIconIds } from "obsidian";

/** An icon a kind may carry (an absence kind, a stream type): a Lucide id and what it suggests. */
export interface KindIconDef {
  /** Lucide icon id stored in the kind's `icon`; `""` is «no icon». */
  id: string;
  /** Tooltip in the picker. */
  label: string;
}

/**
 * The icons offered for absence kinds, in picker order; the first one, «no icon», is
 * the default. The ids are stored verbatim in the project note's `absence_kinds`.
 */
export const ABSENCE_KIND_ICONS: readonly KindIconDef[] = [
  { id: "", label: "Без иконки" },
  { id: "tree-palm", label: "Отпуск" },
  { id: "thermometer", label: "Больничный" },
  { id: "plane", label: "Командировка" },
  { id: "graduation-cap", label: "Обучение" },
  { id: "baby", label: "Декрет" },
  { id: "house", label: "Отгул" },
  { id: "heart-pulse", label: "Медицина" },
  { id: "party-popper", label: "Праздник" },
];

/**
 * The icons offered for stream types (the kind of work a stream or a substream is —
 * Разработка, Тестирование, Запуск, …), in picker order; the first one is «no icon».
 */
export const STREAM_TYPE_ICONS: readonly KindIconDef[] = [
  { id: "", label: "Без иконки" },
  { id: "search", label: "Дискавери" },
  { id: "brain", label: "Исследование" },
  { id: "clipboard-list", label: "Аналитика" },
  { id: "pen-tool", label: "Дизайн" },
  { id: "code", label: "Разработка" },
  { id: "flask-conical", label: "Тестирование" },
  { id: "bug", label: "Исправление ошибок" },
  { id: "git-pull-request", label: "Ревью" },
  { id: "rocket", label: "Запуск" },
  { id: "chart-line", label: "Мониторинг" },
  { id: "file-text", label: "Документация" },
  { id: "server", label: "Инфраструктура" },
  { id: "database", label: "Данные" },
  { id: "shield-check", label: "Безопасность" },
  { id: "handshake", label: "Согласование" },
  { id: "megaphone", label: "Коммуникация" },
  { id: "wrench", label: "Поддержка" },
  { id: "flag", label: "Веха" },
];

/** Older Lucide names of the offered icons, for an Obsidian bundling an older Lucide. */
const LEGACY_ICON_IDS: Record<string, string> = {
  "tree-palm": "palmtree",
  house: "home",
  "chart-line": "line-chart",
};

let knownIds: Set<string> | null = null;

/**
 * The id to hand `setIcon` for a stored kind icon: the id itself when Obsidian knows
 * it, else its older Lucide name; `null` for «no icon» or an id known under neither.
 */
export function resolveKindIcon(id: string | undefined): string | null {
  if (!id) return null;
  knownIds ??= new Set(getIconIds().map((known) => known.replace(/^lucide-/, "")));
  if (knownIds.has(id)) return id;
  const legacy = LEGACY_ICON_IDS[id];
  return legacy !== undefined && knownIds.has(legacy) ? legacy : null;
}

/** The delete confirmation of the absence kinds manager (see `KindsManagerHandlers.deleteMessage`). */
export function absenceKindsDeleteMessage(count: number, label: string): string {
  return count === 1
    ? `Удалить тип «${label}»? У отсутствий этого типа тип будет сброшен.`
    : `Удалить выбранные типы (${count})? У отсутствий этих типов тип будет сброшен.`;
}

/** The delete confirmation of the stream types manager (see `KindsManagerHandlers.deleteMessage`). */
export function streamTypesDeleteMessage(count: number, label: string): string {
  return count === 1
    ? `Удалить тип «${label}»? У стримов этого типа тип будет сброшен.`
    : `Удалить выбранные типы (${count})? У стримов этих типов тип будет сброшен.`;
}
