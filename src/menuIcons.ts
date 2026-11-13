import { MenuItem } from "obsidian";

/**
 * Tints a menu item's icon — a status or a priority in its colour. Obsidian keeps the
 * icon element on the item (`iconEl`), missing from the public typings.
 */
export function tintMenuIcon(item: MenuItem, color: string): void {
  const iconEl = (item as unknown as { iconEl?: HTMLElement }).iconEl;
  if (iconEl) iconEl.style.color = color;
}
