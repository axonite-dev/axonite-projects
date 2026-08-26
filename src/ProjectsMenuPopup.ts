import { setIcon, setTooltip } from "obsidian";
import { renderProjectIcon } from "@/projectIcon";
import { ProjectsRepository, RootFolderMissingError } from "@/repository";

/**
 * Opens the ribbon's projects menu: a body-anchored popup listing every project in
 * the vault, alphabetically. Picking one is reported through `onPick` (the plugin
 * opens or reveals that project's streams tab) and closes the menu, as do an
 * outside click and Escape.
 *
 * The menu is placed to the right of `anchor` — the ribbon button — rather than
 * below it, so it reads as a fly-out of the left ribbon; it flips to the left and
 * clamps vertically when the screen edge leaves no room.
 *
 * A footer under the list carries a «+» button (the same control the kinds popup
 * uses) that closes the menu and reports `onCreate` — the plugin opens the
 * "Новый проект" modal.
 *
 * Returns a `close()` function; `onClose` fires exactly once, however the menu was
 * dismissed, so the caller can drop its handle (and re-open on the next click
 * instead of stacking a second menu).
 */
export function openProjectsMenuPopup(
  anchor: HTMLElement,
  repository: ProjectsRepository,
  handlers: {
    onPick: (project: string) => void;
    onCreate: () => void;
    onClose: () => void;
  },
): () => void {
  const popup = document.body.createDiv({ cls: "axonite-projects-menu" });

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    document.removeEventListener("mousedown", onDocMouseDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
    popup.remove();
    handlers.onClose();
  };
  // A click outside the menu (and outside the anchor — the anchor's own click
  // toggles us) dismisses it; Escape does the same.
  const onDocMouseDown = (event: MouseEvent): void => {
    const target = event.target as Node;
    if (popup.contains(target) || anchor.contains(target)) return;
    close();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") close();
  };

  popup.createDiv({ cls: "axonite-projects-menu-title", text: "Проекты" });
  const list = popup.createDiv({ cls: "axonite-projects-menu-list" });

  let projects: string[];
  try {
    projects = repository.buildTree().projects.map((project) => project.name);
  } catch (error) {
    if (!(error instanceof RootFolderMissingError)) throw error;
    projects = [];
    list.createDiv({
      cls: "axonite-projects-menu-hint",
      text: `Axonite Projects: ${error.message}`,
    });
  }

  if (projects.length === 0 && list.childElementCount === 0) {
    list.createDiv({
      cls: "axonite-projects-menu-hint",
      text: "Проектов пока нет. Создайте проект командой «Создать проект».",
    });
  }

  for (const project of projects) {
    // A div, not a <button>: Obsidian's button styling (centered content, filled
    // background) would have to be undone rule by rule — the kinds popup's rows do
    // the same and read as plain menu lines.
    const item = list.createDiv({ cls: "axonite-projects-menu-item" });
    item.setAttribute("role", "button");
    item.tabIndex = 0;
    // Иконка проекта — папка с его инициалами, та же, что у вкладки и в её заголовке.
    renderProjectIcon(item.createSpan({ cls: "axonite-projects-menu-item-icon" }), project);
    item.createSpan({ cls: "axonite-projects-menu-item-name", text: project });
    const pick = (): void => {
      close();
      handlers.onPick(project);
    };
    item.addEventListener("click", pick);
    item.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        pick();
      }
    });
  }

  // Футер с «+» — визуально повторяет футер поповера типов стримов.
  const footer = popup.createDiv({ cls: "axonite-projects-menu-footer" });
  // Кнопка с подписью, а не одна иконка: в меню есть ширина под текст.
  const addBtn = footer.createEl("button", {
    cls: "axonite-projects-menu-add clickable-icon",
  });
  addBtn.type = "button";
  setIcon(addBtn.createSpan({ cls: "axonite-projects-menu-add-icon" }), "plus");
  addBtn.createSpan({ cls: "axonite-projects-menu-add-label", text: "Создать проект" });
  setTooltip(addBtn, "Создать проект");
  addBtn.setAttribute("aria-label", "Создать проект");
  addBtn.addEventListener("click", () => {
    close();
    handlers.onCreate();
  });

  // Placed to the right of the ribbon button, flipping/clamping to stay on screen.
  const rect = anchor.getBoundingClientRect();
  popup.style.left = `${rect.right + 4}px`;
  popup.style.top = `${rect.top}px`;
  const box = popup.getBoundingClientRect();
  if (box.right > window.innerWidth - 8) {
    popup.style.left = `${Math.max(8, rect.left - 4 - box.width)}px`;
  }
  if (box.bottom > window.innerHeight - 8) {
    popup.style.top = `${Math.max(8, window.innerHeight - 8 - box.height)}px`;
  }

  document.addEventListener("mousedown", onDocMouseDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  return close;
}
