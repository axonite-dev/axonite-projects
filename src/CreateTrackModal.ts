import {
  App,
  ButtonComponent,
  debounce,
  Menu,
  Modal,
  SearchComponent,
  setIcon,
  Setting,
  TextComponent,
} from "obsidian";
import { todayDayIndex } from "@/gantt";
import { previewSprints } from "@/jiraPeriods";
import { renderIntegrationLogo } from "@/AxoniteProjectsSettingTab";
import type AxoniteProjectsPlugin from "@/main";
import { Project } from "@/model";
import {
  IntegrationId,
  IntegrationLogo,
  INTEGRATIONS,
  sprintIntegrations,
  VelocityBoard,
} from "@/integrations";
import { IntegrationModal } from "@/IntegrationModal";

/** The kinds of track: periods made by hand, or the sprints of a tracker's board. */
type TrackType = "manual" | "sprints";

/** An option of a dropdown with icons: a Lucide icon or an integration's logo, then the label. */
interface PickOption<T extends string> {
  id: T;
  label: string;
  icon?: string;
  logo?: IntegrationLogo;
}

const TRACK_TYPES: readonly PickOption<TrackType>[] = [
  { id: "manual", label: "Ручная шкала", icon: "pencil-line" },
  { id: "sprints", label: "Спринты", icon: "iteration-cw" },
];

/** How long the board search waits after the last keystroke before asking the service. */
const BOARD_SEARCH_DELAY = 300;

/** `DD.MM.YYYY` of a `YYYY-MM-DD` day. */
function formatDay(iso: string): string {
  const [year, month, day] = iso.split("-");
  return `${day}.${month}.${year}`;
}

/** An option's icon (or logo) and label, as the dropdown's button and its menu rows show it. */
function renderPickOption<T extends string>(parent: HTMLElement, option: PickOption<T>): void {
  if (option.logo) parent.append(renderIntegrationLogo(option.logo));
  else if (option.icon) {
    setIcon(parent.createSpan({ cls: "axonite-projects-pick-icon" }), option.icon);
  }
  parent.createSpan({ cls: "axonite-projects-pick-label", text: option.label });
}

/**
 * «Добавить шкалу периодов»: makes a period track of `project` (the one whose chart the
 * prompt was opened from — there is no project field). «Тип» is «Ручная шкала» (an
 * empty track, filled by «Добавить период») or «Спринты» (see `jiraPeriods.ts`). The
 * latter shows «Интеграция» — the integrations offering the `sprints` capability, with a
 * gear right of the list opening the picked one's screen — and «Доска»: a search field
 * over a list five rows high, then «Спринты доски» — a read-only sample of the picked
 * board's last sprints (`previewSprints`), to see what the track would hold. Both «Тип» and «Интеграция» are dropdowns of our own, a
 * native `<select>` having no icons: a button with the pick's icon (an integration's
 * logo) and a chevron, opening a menu of the options drawn the same way. The boards are
 * not loaded whole: the list shows one page, and typing asks the service for the boards
 * of that name (or id). The track's title starts as the picked board's name. A duty has
 * its own prompt, `CreateDutyModal`.
 */
export class CreateTrackModal extends Modal {
  private typeButton!: HTMLButtonElement;
  private integrationSetting!: Setting;
  private integrationButton!: HTMLButtonElement;
  private type: TrackType = "manual";
  private boardBlock!: HTMLElement;
  private searchInput!: SearchComponent;
  private boardList!: HTMLElement;
  private sprintList!: HTMLElement;
  /** Drops the answer of a sprint preview overtaken by a newer pick. */
  private previewSeq = 0;
  private titleInput!: TextComponent;
  private createButton!: ButtonComponent;
  private integration: IntegrationId = sprintIntegrations()[0]?.id ?? "jira";
  private boards: VelocityBoard[] = [];
  private board: VelocityBoard | null = null;
  /** Whether the boards were asked for already: the first page loads on the first need. */
  private boardsRequested = false;
  /** Drops the answer of a search overtaken by a newer one. */
  private loadSeq = 0;
  /** The title follows the picked board until the user types their own. */
  private titleTouched = false;
  private submitting = false;
  private readonly searchSoon = debounce(() => void this.loadBoards(), BOARD_SEARCH_DELAY, true);
  /** Debounced like the search: ↑ / ↓ run through boards whose sprints nobody waits for. */
  private readonly previewSoon = debounce(
    () => void this.loadSprintPreview(),
    BOARD_SEARCH_DELAY,
    true,
  );

  constructor(
    app: App,
    private readonly plugin: AxoniteProjectsPlugin,
    private readonly project: Project,
    /** Creates the track; `board` is the Jira board it is fed from, when it is. */
    private readonly onSubmit: (title: string, board?: string) => Promise<boolean>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle(`Новая шкала периодов · ${this.project.name}`);

    this.typeButton = this.addPick(
      new Setting(contentEl).setName("Тип"),
      () => TRACK_TYPES,
      () => this.type,
      (id) => {
        this.type = id;
        this.syncSource();
      },
    );

    this.integrationSetting = new Setting(contentEl).setName("Интеграция");
    this.integrationButton = this.addPick(
      this.integrationSetting,
      () => this.integrationOptions(),
      () => this.integration,
      (id) => {
        this.integration = id;
        this.syncSource();
        void this.loadBoards();
      },
    );
    this.integrationSetting.addExtraButton((button) =>
      button
        .setIcon("settings")
        .setTooltip("Настроить")
        .onClick(() =>
          new IntegrationModal(
            this.app,
            this.plugin,
            this.integration,
            () => void this.loadBoards(),
          ).open(),
        ),
    );

    // Not a `Setting`: the search field and both lists span the whole width under the name.
    this.boardBlock = contentEl.createDiv({ cls: "axonite-projects-board-block" });
    this.boardBlock.createDiv({ cls: "setting-item-name", text: "Доска" });
    this.searchInput = new SearchComponent(this.boardBlock)
      .setPlaceholder("Поиск по названию или номеру")
      .onChange(() => this.searchSoon());
    this.searchInput.inputEl.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        this.stepBoard(event.key === "ArrowDown" ? 1 : -1);
      }
    });
    this.boardList = this.boardBlock.createDiv({ cls: "axonite-projects-board-list" });
    this.boardBlock.createDiv({ cls: "axonite-projects-board-caption", text: "Спринты доски" });
    this.sprintList = this.boardBlock.createDiv({
      cls: "axonite-projects-board-list is-readonly",
    });
    this.showSprintNote("Выберите доску, чтобы увидеть её спринты.", false);

    new Setting(contentEl).setName("Название").addText((text) => {
      this.titleInput = text;
      text.setPlaceholder("Например: Суперспринты").onChange(() => {
        this.titleTouched = true;
        this.syncButton();
      });
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter") void this.submit();
      });
    });

    new Setting(contentEl).addButton((button) => {
      this.createButton = button;
      button
        .setButtonText("Создать")
        .setCta()
        .onClick(() => void this.submit());
    });

    this.syncSource();
    this.titleInput.inputEl.focus();
  }

  onClose(): void {
    this.loadSeq++;
    this.previewSeq++;
    this.contentEl.empty();
  }

  private isSprints(): boolean {
    return this.type === "sprints";
  }

  private integrationOptions(): PickOption<IntegrationId>[] {
    return sprintIntegrations().map((def) => ({ id: def.id, label: def.title, logo: def.logo }));
  }

  /**
   * Adds a dropdown with icons to `setting`: a button that opens a menu of `options`,
   * each drawn with its icon and the current one ticked; picking another calls `onPick`.
   * The button itself is painted by {@link paintPick}.
   */
  private addPick<T extends string>(
    setting: Setting,
    options: () => readonly PickOption<T>[],
    picked: () => T,
    onPick: (id: T) => void,
  ): HTMLButtonElement {
    const button = setting.controlEl.createEl("button", { cls: "axonite-projects-pick" });
    button.type = "button";
    button.addEventListener("click", () => {
      const menu = new Menu();
      // Force the DOM menu: the native macOS menu can't render the icons and logos.
      menu.setUseNativeMenu(false);
      for (const option of options()) {
        menu.addItem((item) => {
          const title = createFragment();
          renderPickOption(title.createSpan({ cls: "axonite-projects-pick-option" }), option);
          item
            .setTitle(title)
            .setChecked(option.id === picked())
            .onClick(() => {
              if (option.id !== picked()) onPick(option.id);
            });
        });
      }
      const rect = button.getBoundingClientRect();
      menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
    });
    return button;
  }

  /** Paints a dropdown's button: the picked option and a chevron. */
  private paintPick<T extends string>(
    button: HTMLButtonElement,
    options: readonly PickOption<T>[],
    picked: T,
  ): void {
    button.empty();
    const option = options.find((candidate) => candidate.id === picked);
    if (option) renderPickOption(button, option);
    setIcon(button.createSpan({ cls: "axonite-projects-pick-chevron" }), "chevron-down");
  }

  /**
   * Repaints both dropdowns and shows the integration and the board only for «Спринты»,
   * loading the boards on its first pick.
   */
  private syncSource(): void {
    const sprints = this.isSprints();
    this.paintPick(this.typeButton, TRACK_TYPES, this.type);
    this.paintPick(this.integrationButton, this.integrationOptions(), this.integration);
    this.integrationSetting.settingEl.toggle(sprints);
    this.boardBlock.toggle(sprints);
    if (sprints) {
      if (!this.boardsRequested) void this.loadBoards();
      this.searchInput.inputEl.focus();
    }
    this.syncButton();
  }

  /**
   * Asks the integration for the boards matching the search field (the first page for
   * an empty one) and lists them. An integration without a key says how to set it up
   * instead; a failed request shows the service's error in the list.
   */
  private async loadBoards(): Promise<void> {
    const seq = ++this.loadSeq;
    this.boardsRequested = true;
    const def = INTEGRATIONS[this.integration];
    const auth = this.plugin.integrationAuth(this.integration);
    if (!auth) {
      this.boards = [];
      this.pickBoard(null);
      this.showBoardNote(
        this.plugin.integrationDisabled(this.integration)
          ? `${def.title} отключена в настройках плагина (Интеграции).`
          : `${def.title} ещё не настроена — нажмите на шестерёнку.`,
        true,
      );
      return;
    }
    if (this.boards.length === 0) this.showBoardNote("Загружаю доски…", false);
    try {
      const boards = await def.sprints?.searchBoards(auth, this.searchInput.getValue());
      if (seq !== this.loadSeq) return;
      this.boards = boards ?? [];
    } catch (error) {
      if (seq !== this.loadSeq) return;
      this.boards = [];
      this.pickBoard(null);
      this.showBoardNote(error instanceof Error ? error.message : String(error), true);
      return;
    }
    // A pick that the new results no longer hold would be invisible: drop it.
    if (this.board && !this.boards.some((board) => board.id === this.board?.id)) {
      this.pickBoard(null);
    }
    this.renderBoards();
  }

  /** The list's rows: the board's name, its type and number; the picked one highlighted. */
  private renderBoards(): void {
    this.boardList.empty();
    if (this.boards.length === 0) {
      this.showBoardNote("Ничего не найдено.", false);
      return;
    }
    for (const board of this.boards) {
      const row = this.boardList.createDiv({ cls: "axonite-projects-board-row" });
      row.toggleClass("is-selected", board.id === this.board?.id);
      row.createSpan({ cls: "axonite-projects-board-name", text: board.name });
      row.createSpan({
        cls: "axonite-projects-board-meta",
        text: board.type ? `${board.type} · ${board.id}` : board.id,
      });
      row.addEventListener("click", () => {
        this.pickBoard(board);
        this.renderBoards();
      });
    }
    this.boardList.querySelector(".is-selected")?.scrollIntoView({ block: "nearest" });
  }

  /** A message in place of the rows: loading, nothing found, an error. */
  private showBoardNote(text: string, warning: boolean): void {
    this.boardList.empty();
    const note = this.boardList.createDiv({ cls: "axonite-projects-board-note", text });
    note.toggleClass("mod-warning", warning);
  }

  /**
   * Picks `board`; the title follows it until the user has typed their own, and the
   * sprint preview is loaded anew when the pick changes.
   */
  private pickBoard(board: VelocityBoard | null): void {
    const changed = board?.id !== this.board?.id;
    this.board = board;
    if (changed) {
      this.previewSeq++;
      if (board) {
        this.showSprintNote("Загружаю спринты…", false);
        this.previewSoon();
      } else {
        this.showSprintNote("Выберите доску, чтобы увидеть её спринты.", false);
      }
    }
    if (!this.titleTouched) this.titleInput.setValue(board?.name ?? "");
    this.syncButton();
  }

  /**
   * Lists a sample of the picked board's sprints — its last few, the current one
   * marked (`previewSprints`) — read from the tail of the board's list, not all of it.
   * Read-only: it only shows what the track would be filled with.
   */
  private async loadSprintPreview(): Promise<void> {
    const seq = ++this.previewSeq;
    const board = this.board;
    const def = INTEGRATIONS[this.integration];
    const auth = this.plugin.integrationAuth(this.integration);
    if (!board || !auth || !def.sprints) return;
    let sprints;
    try {
      sprints = previewSprints(
        await def.sprints.fetchRecentSprints(board.id, auth),
        todayDayIndex(),
      );
    } catch (error) {
      if (seq !== this.previewSeq) return;
      this.showSprintNote(error instanceof Error ? error.message : String(error), true);
      return;
    }
    if (seq !== this.previewSeq) return;
    if (sprints.length === 0) {
      this.showSprintNote("У доски нет спринтов с датами.", false);
      return;
    }
    this.sprintList.empty();
    for (const sprint of sprints) {
      const row = this.sprintList.createDiv({ cls: "axonite-projects-board-row" });
      row.toggleClass("is-current", sprint.current);
      row.createSpan({
        cls: "axonite-projects-board-name",
        text: sprint.current ? `${sprint.title} (текущий)` : sprint.title,
      });
      row.createSpan({
        cls: "axonite-projects-board-meta",
        text: `${formatDay(sprint.start)} – ${formatDay(sprint.end)}`,
      });
    }
  }

  /** A message in place of the sprint rows. */
  private showSprintNote(text: string, warning: boolean): void {
    this.sprintList.empty();
    const note = this.sprintList.createDiv({ cls: "axonite-projects-board-note", text });
    note.toggleClass("mod-warning", warning);
  }

  /** ↑ / ↓ in the search field: moves the pick through the list. */
  private stepBoard(delta: number): void {
    if (this.boards.length === 0) return;
    const index = this.boards.findIndex((board) => board.id === this.board?.id);
    const next = Math.min(Math.max(index + delta, 0), this.boards.length - 1);
    this.pickBoard(this.boards[next]);
    this.renderBoards();
  }

  private isValid(): boolean {
    return this.titleInput.getValue().trim() !== "" && (!this.isSprints() || this.board !== null);
  }

  private syncButton(): void {
    this.createButton.setDisabled(this.submitting || !this.isValid());
  }

  private async submit(): Promise<void> {
    if (this.submitting || !this.isValid()) return;
    this.submitting = true;
    this.syncButton();
    try {
      const board = this.isSprints() ? this.board?.id : undefined;
      if (await this.onSubmit(this.titleInput.getValue().trim(), board)) this.close();
    } finally {
      this.submitting = false;
      this.syncButton();
    }
  }
}
