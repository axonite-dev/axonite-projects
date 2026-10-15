import { getIconIds } from "obsidian";

/** An icon an absence kind may carry: a Lucide id and what it suggests. */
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

/** Older Lucide names of the offered icons, for an Obsidian bundling an older Lucide. */
const LEGACY_ICON_IDS: Record<string, string> = {
  "tree-palm": "palmtree",
  house: "home",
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
