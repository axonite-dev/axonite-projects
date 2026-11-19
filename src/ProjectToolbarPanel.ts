import { App, editorInfoField, setIcon, setTooltip, TFile } from "obsidian";
import { EditorState, StateField } from "@codemirror/state";
import { EditorView, Panel, showPanel } from "@codemirror/view";
import { KindDef } from "@/model";
import { ProjectsRepository } from "@/repository";
import { openKindsManagerPopup } from "@/KindsManagerPopup";
import {
  ABSENCE_KIND_ICONS,
  absenceKindsDeleteMessage,
  STREAM_TYPE_ICONS,
  streamTypesDeleteMessage,
} from "@/kindIcons";

/** The data the project panel needs: just the project note it sits on. */
interface ProjectPanelData {
  readonly file: TFile;
}

/** I/O the panel delegates to the host plugin (reads/writes go through the vault). */
export interface ProjectToolbarHandlers {
  /** Current kinds declared by the project note. */
  loadKinds: (file: TFile) => KindDef[];
  /** Persist the full kinds list to the project note. */
  persistKinds: (file: TFile, kinds: KindDef[]) => void;
  /** Reset to "no kind" every stream of the project referencing one of `keys`. */
  resetStreamsOfKinds: (file: TFile, keys: string[]) => void;
  /** Current absence kinds declared by the project note. */
  loadAbsenceKinds: (file: TFile) => KindDef[];
  /** Persist the full absence kinds list to the project note. */
  persistAbsenceKinds: (file: TFile, kinds: KindDef[]) => void;
  /** Reset to "no kind" every absence of the project referencing one of `keys`. */
  resetAbsencesOfKinds: (file: TFile, keys: string[]) => void;
  /** Current stream types of the project note (the defaults when it declares none). */
  loadStreamTypes: (file: TFile) => KindDef[];
  /** Persist the full stream types list to the project note. */
  persistStreamTypes: (file: TFile, types: KindDef[]) => void;
  /** Reset to "no type" every stream of the project typed one of `keys`. */
  resetStreamsOfTypes: (file: TFile, keys: string[]) => void;
  /** Prompt for a title and create a new stream under this project note. */
  createStream: (file: TFile) => void;
}

function computeProjectPanelData(
  state: EditorState,
  repository: ProjectsRepository,
): ProjectPanelData | null {
  const file = state.field(editorInfoField, false)?.file ?? null;
  if (!file || !repository.isProjectPath(file)) return null;
  return { file };
}

/**
 * Editor extension adding a top toolbar to **project** notes — the project-side
 * counterpart of the stream status panel (Task 6). It carries one action for now,
 * "Типы стримов", which opens the kinds manager (see {@link openKindsManagerPopup}).
 *
 * Like the stream panel it is a CodeMirror `showPanel` (pinned above the body, lives
 * only in the editor) gated on the note's path being a project note. The panel data
 * is just the file, so it rebuilds only when the editor switches to another note.
 */
export function projectToolbarPanelExtension(
  app: App,
  repository: ProjectsRepository,
  handlers: ProjectToolbarHandlers,
) {
  const panelDataField = StateField.define<ProjectPanelData | null>({
    create: (state) => computeProjectPanelData(state, repository),
    update(value, tr) {
      const next = computeProjectPanelData(tr.state, repository);
      if (value && next && value.file.path === next.file.path) return value;
      if (!value && !next) return value;
      return next;
    },
  });

  const panel = showPanel.compute([panelDataField], (state) => {
    const data = state.field(panelDataField);
    if (!data) return null;
    return (view: EditorView): Panel => new ProjectToolbarPanel(view, app, data, handlers);
  });

  return [panelDataField, panel];
}

/** The top panel rendered for a project note. Implements CodeMirror's {@link Panel}. */
class ProjectToolbarPanel implements Panel {
  readonly dom: HTMLElement;
  readonly top = true;
  private closePopup: (() => void) | null = null;

  constructor(
    _view: EditorView,
    private readonly app: App,
    private readonly data: ProjectPanelData,
    private readonly handlers: ProjectToolbarHandlers,
  ) {
    this.dom = this.render();
  }

  private render(): HTMLElement {
    const panel = document.createElement("div");
    panel.className = "axonite-projects-status-panel axonite-projects-project-panel";

    const addButton = panel.createEl("button", { cls: "axonite-projects-kinds-btn" });
    addButton.type = "button";
    const addIcon = addButton.createSpan({ cls: "axonite-projects-kinds-btn-icon" });
    setIcon(addIcon, "plus");
    addButton.createSpan({ text: "Добавить стрим" });
    setTooltip(addButton, "Создать новый стрим в проекте");
    addButton.setAttribute("aria-label", "Создать новый стрим в проекте");
    addButton.addEventListener("mousedown", (event) => event.preventDefault());
    addButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.handlers.createStream(this.data.file);
    });

    const button = panel.createEl("button", { cls: "axonite-projects-kinds-btn" });
    button.type = "button";
    const icon = button.createSpan({ cls: "axonite-projects-kinds-btn-icon" });
    setIcon(icon, "palette");
    button.createSpan({ text: "Типы стримов" });
    setTooltip(button, "Управление типами стримов проекта");
    button.setAttribute("aria-label", "Управление типами стримов проекта");
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggleKindsPopup(button);
    });

    const typesButton = panel.createEl("button", { cls: "axonite-projects-kinds-btn" });
    typesButton.type = "button";
    const typesIcon = typesButton.createSpan({ cls: "axonite-projects-kinds-btn-icon" });
    setIcon(typesIcon, "shapes");
    typesButton.createSpan({ text: "Типы подстримов" });
    setTooltip(typesButton, "Управление типами подстримов проекта (Разработка, Тестирование, …)");
    typesButton.setAttribute("aria-label", "Управление типами подстримов проекта");
    typesButton.addEventListener("mousedown", (event) => event.preventDefault());
    typesButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggleStreamTypesPopup(typesButton);
    });

    const absenceButton = panel.createEl("button", { cls: "axonite-projects-kinds-btn" });
    absenceButton.type = "button";
    const absenceIcon = absenceButton.createSpan({ cls: "axonite-projects-kinds-btn-icon" });
    setIcon(absenceIcon, "calendar-off");
    absenceButton.createSpan({ text: "Типы отсутствий" });
    setTooltip(absenceButton, "Управление типами отсутствий сотрудников проекта");
    absenceButton.setAttribute("aria-label", "Управление типами отсутствий сотрудников проекта");
    absenceButton.addEventListener("mousedown", (event) => event.preventDefault());
    absenceButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggleAbsenceKindsPopup(absenceButton);
    });

    panel.createSpan({ cls: "axonite-projects-panel-spacer" });
    return panel;
  }

  private toggleKindsPopup(anchor: HTMLElement): void {
    if (this.closePopup) {
      this.closePopup();
      return;
    }
    const file = this.data.file;
    this.closePopup = openKindsManagerPopup(anchor, this.app, this.handlers.loadKinds(file), {
      onPersist: (kinds) => this.handlers.persistKinds(file, kinds),
      onResetStreams: (keys) => this.handlers.resetStreamsOfKinds(file, keys),
      onClose: () => {
        this.closePopup = null;
      },
    });
  }

  private toggleStreamTypesPopup(anchor: HTMLElement): void {
    if (this.closePopup) {
      this.closePopup();
      return;
    }
    const file = this.data.file;
    this.closePopup = openKindsManagerPopup(anchor, this.app, this.handlers.loadStreamTypes(file), {
      onPersist: (types) => this.handlers.persistStreamTypes(file, types),
      onResetStreams: (keys) => this.handlers.resetStreamsOfTypes(file, keys),
      onClose: () => {
        this.closePopup = null;
      },
      icons: STREAM_TYPE_ICONS,
      colors: false,
      deleteMessage: streamTypesDeleteMessage,
    });
  }

  private toggleAbsenceKindsPopup(anchor: HTMLElement): void {
    if (this.closePopup) {
      this.closePopup();
      return;
    }
    const file = this.data.file;
    this.closePopup = openKindsManagerPopup(
      anchor,
      this.app,
      this.handlers.loadAbsenceKinds(file),
      {
        onPersist: (kinds) => this.handlers.persistAbsenceKinds(file, kinds),
        onResetStreams: (keys) => this.handlers.resetAbsencesOfKinds(file, keys),
        onClose: () => {
          this.closePopup = null;
        },
        icons: ABSENCE_KIND_ICONS,
        deleteMessage: absenceKindsDeleteMessage,
      },
    );
  }

  destroy(): void {
    this.closePopup?.();
  }
}
