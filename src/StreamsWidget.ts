import { App, Component, SearchComponent, setIcon, setTooltip } from "obsidian";
import { RootFolderMissingError } from "@/repository";
import { openStreamsFilterPopup } from "@/StreamsFilterPopup";
import { highlightActiveStreamRow, renderStreamsTable } from "@/StreamsTableView";
import {
  applyStreamsFilter,
  createDefaultStreamsViewState,
  distinctProjects,
  filterByProject,
  filterBySearch,
  isStreamsFilterActive,
  StreamRow,
  StreamsViewState,
} from "@/streamsView";
import { StreamsViewStore } from "@/streamViewStore";

/** A live streams widget the plugin redraws when the vault's streams change. */
export interface StreamsRefreshTarget {
  refresh(): void;
}

/**
 * How the toolbar exposes the project axis:
 *
 * - `"filter"` — the code block's optional narrowing dropdown: shown only when the
 *   scope spans several projects, with an "Все проекты" entry, and `null` (all) is a
 *   valid selection.
 * - `"none"` — the project streams tab: its scope is one project already, so the
 *   toolbar shows no project control at all.
 */
export type ProjectSelectorMode = "filter" | "none";

/** What one render sees: the rows in scope. */
export interface StreamsScope {
  /**
   * Rows in scope, or `null` when the scope cannot be resolved — the host explains
   * how to fix that via `hints.unscoped`.
   */
  rows: StreamRow[] | null;
}

/** Host-supplied wiring — everything that differs between the block and the panel. */
export interface StreamsWidgetOptions {
  /** Element the widget owns and redraws (emptied on every render). */
  containerEl: HTMLElement;
  /** Component the widget hangs its workspace event listeners on. */
  component: Component;
  /**
   * Resolves what this render shows.
   *
   * @throws {RootFolderMissingError} when the root folder is unset/missing — the
   * widget catches it and renders the standard hint.
   */
  collectScope: () => StreamsScope;
  /**
   * Vault path the table's links resolve against, given the currently selected
   * project (`null` = no single project selected).
   */
  sourcePath: (project: string | null) => string;
  /** Key of the persisted view state in `data.json`, or `null` to skip persistence. */
  stateKey: string | null;
  store: StreamsViewStore;
  projectSelector: ProjectSelectorMode;
  /**
   * Compact toolbar for narrow hosts (the sidebar tab): tighter gaps, and the row
   * wraps instead of overflowing a ~280px leaf.
   */
  compact?: boolean;
  /** Extra classes on the widget root (state modifiers such as `is-sidebar`). */
  rootClasses?: string[];
  /** Host-specific wording of the empty states. */
  hints?: {
    /** Shown when {@link collectScope} returns `rows: null`. */
    unscoped?: string;
    /** Shown when the selected scope holds no streams. */
    noStreams?: string;
  };
}

/**
 * The streams widget: a filterable table of streams, with a toolbar carrying the
 * project selector, the filter button and a live search. It owns the view state and
 * redraws in place; the host calls {@link refresh} when the vault's streams change.
 *
 * Host-agnostic on purpose — {@link StreamsWidgetOptions} carries everything that
 * differs between its two adapters: `ProjectStreamsBlock` (an `axonite-projects-streams`
 * code block inside a note) and `ProjectStreamsView` (a project's streams tab).
 */
export class StreamsWidget implements StreamsRefreshTarget {
  private readonly state: StreamsViewState = createDefaultStreamsViewState();
  /** Rows in scope from the last render — reused for in-place content redraws. */
  private scoped: StreamRow[] = [];
  /** Rows left after the project narrowing of the last content draw — picks the empty message. */
  private inProjectCount = 0;
  /** The content container (table or "no matches" hint), redrawn on search/filter. */
  private contentEl: HTMLElement | null = null;
  /** Closes the open filter popup, or `null` when none is open. */
  private closePopup: (() => void) | null = null;

  constructor(
    private readonly app: App,
    private readonly options: StreamsWidgetOptions,
  ) {}

  /** Adopts the persisted view state (if any) and draws. Call once, from the host's load. */
  mount(): void {
    this.restoreState();
    // Keeping the active-stream highlight in sync needs no redraw — only a class
    // swap on the already-rendered rows.
    this.options.component.registerEvent(
      this.app.workspace.on("file-open", () => this.highlightActiveStream()),
    );
    this.render();
  }

  /** Recomputes the rows from the vault and redraws, preserving the view state. */
  refresh(): void {
    this.render();
  }

  /** Releases what outlives the container (the body-anchored popup). Idempotent. */
  destroy(): void {
    this.closeFilterPopup();
  }

  /** Adopts the saved view state for this host's key, if any (no-op without one). */
  private restoreState(): void {
    const key = this.options.stateKey;
    if (!key) return;
    const saved = this.options.store.load(key);
    if (saved) Object.assign(this.state, saved);
  }

  /** Writes the current view state to the store, keyed by this host's key (no-op without one). */
  private persist(): void {
    const key = this.options.stateKey;
    if (key) this.options.store.save(key, this.state);
  }

  private render(): void {
    const el = this.options.containerEl;
    this.closeFilterPopup();
    this.contentEl = null;
    el.empty();
    el.addClass("axonite-projects-streams");
    if (this.options.compact) el.addClass("is-compact");
    for (const cls of this.options.rootClasses ?? []) el.addClass(cls);

    let scope: StreamsScope;
    try {
      scope = this.options.collectScope();
    } catch (error) {
      if (error instanceof RootFolderMissingError) {
        this.renderHint(`Axonite Projects: ${error.message}`);
      } else {
        console.error("Axonite Projects: не удалось собрать стримы", error);
        this.renderHint("Axonite Projects: не удалось собрать стримы. Подробности в консоли.");
      }
      return;
    }

    const projects = distinctProjects(scope.rows ?? []);
    // A single-project host has no project axis: drop any value a stale state carries.
    if (this.options.projectSelector === "none") this.state.projectFilter = null;

    if (scope.rows === null) {
      this.renderHint(
        this.options.hints?.unscoped ?? "Не удалось определить, какие стримы показать.",
      );
      return;
    }

    if (scope.rows.length === 0) {
      this.renderHint(this.options.hints?.noStreams ?? "Стримов пока нет.");
      return;
    }

    this.scoped = scope.rows;
    this.renderToolbar(el, projects);
    this.contentEl = el.createDiv({ cls: "axonite-projects-streams-content" });
    this.renderContent();
  }

  /**
   * Redraws just the content (table or "no matches" hint) from {@link scoped},
   * applying the project selection, the toolbar search, and the popup filter. Kept
   * separate from {@link render} so search keystrokes and sort clicks redraw the
   * table without rebuilding the toolbar (which would steal the input's focus).
   */
  private renderContent(): void {
    const content = this.contentEl;
    if (!content) return;
    content.empty();

    const inProject = filterByProject(this.scoped, this.state.projectFilter);
    this.inProjectCount = inProject.length;
    const filtered = applyStreamsFilter(
      filterBySearch(inProject, this.state.search),
      this.state.filter,
    );

    if (filtered.length === 0) {
      this.renderNoMatches(content);
      return;
    }
    renderStreamsTable(content, filtered, {
      onOpenStream: (path) => this.openStream(path),
    });
    this.highlightActiveStream();
  }

  /** Re-applies the active-stream highlight to the currently rendered table, if any. */
  private highlightActiveStream(): void {
    if (this.contentEl) {
      highlightActiveStreamRow(this.contentEl, this.app.workspace.getActiveFile()?.path ?? null);
    }
  }

  /**
   * The empty-content placeholder: "no streams at all" when the selected project has
   * none, else "nothing matches the filter".
   */
  private renderNoMatches(content: HTMLElement): void {
    content.createDiv({
      cls: "axonite-projects-streams-hint",
      text:
        this.inProjectCount === 0
          ? (this.options.hints?.noStreams ?? "Стримов пока нет.")
          : "Нет стримов, удовлетворяющих условиям.",
    });
  }

  /**
   * Renders the common toolbar. Layout, left to right: the project filter (filter mode
   * only), then — pushed to the far right by the search field's `margin-left: auto`
   * (so the gap sits in the middle) — the search field and the filter button.
   */
  private renderToolbar(el: HTMLElement, projects: string[]): void {
    const toolbar = el.createDiv({ cls: "axonite-projects-streams-toolbar" });

    if (this.options.projectSelector === "filter") this.renderProjectFilter(toolbar, projects);
    this.renderSearch(toolbar);
    this.renderFilterButton(toolbar);
  }

  /** Multi-project scope only: a dropdown to narrow the table to one project. */
  private renderProjectFilter(toolbar: HTMLElement, projects: string[]): void {
    if (projects.length <= 1) {
      // Single project in scope: the filter is meaningless — drop any stale value.
      this.state.projectFilter = null;
      return;
    }
    if (this.state.projectFilter && !projects.includes(this.state.projectFilter)) {
      this.state.projectFilter = null;
    }

    const select = toolbar.createEl("select", { cls: "dropdown axonite-projects-streams-filter" });
    select.createEl("option", { text: "Все проекты", value: "" });
    for (const project of projects) {
      select.createEl("option", { text: project, value: project });
    }
    select.value = this.state.projectFilter ?? "";
    select.addEventListener("change", () => {
      this.state.projectFilter = select.value.length > 0 ? select.value : null;
      this.persist();
      this.renderContent();
    });
  }

  /** Toolbar search field: filters by title substring live, as the user types. */
  private renderSearch(toolbar: HTMLElement): void {
    // Obsidian's own search control: `search-input-container` + the clear button,
    // styled (pill, magnifier, hover, focus ring, «×») by the app and the user's
    // theme, so the field looks exactly like the search fields of the core panes.
    const search = new SearchComponent(toolbar);
    search.inputEl.parentElement?.addClass("axonite-projects-streams-search");

    search.setPlaceholder("Поиск");
    search.setValue(this.state.search);
    search.onChange((value) => {
      this.state.search = value;
      this.persist();
      this.renderContent();
    });
  }

  /**
   * Filter button, rightmost in the toolbar: toggles the popup. Obsidian's flat
   * `clickable-icon` — no frame until hover, so the toolbar stays quiet. A set filter
   * is marked by a dot in the corner (the `is-filtered` rule in `styles.css`); the
   * state class is deliberately **not** `is-active`, which themes style as a filled
   * toggle. The dot is purely visual, so the state is spelled out in the label too.
   */
  private renderFilterButton(toolbar: HTMLElement): void {
    const button = toolbar.createEl("button", {
      cls: "clickable-icon axonite-projects-streams-filter-btn",
    });
    button.type = "button";
    const active = isStreamsFilterActive(this.state.filter);
    const label = active ? "Фильтр (настроен)" : "Фильтр";
    setTooltip(button, label);
    button.setAttribute("aria-label", label);
    setIcon(button, "filter");
    button.toggleClass("is-filtered", active);
    button.addEventListener("click", () => this.toggleFilterPopup(button));
  }

  /** Opens the filter popup anchored to `anchor`, or closes it if already open. */
  private toggleFilterPopup(anchor: HTMLElement): void {
    if (this.closePopup) {
      this.closeFilterPopup();
      return;
    }
    this.closePopup = openStreamsFilterPopup(anchor, this.state.filter, {
      onApply: (filter) => {
        this.state.filter = filter;
        this.persist();
        this.render();
      },
      onClose: () => {
        this.closePopup = null;
      },
    });
  }

  /** Closes the filter popup if open (idempotent). */
  private closeFilterPopup(): void {
    this.closePopup?.();
  }

  private openStream(path: string): void {
    void this.app.workspace.openLinkText(
      path,
      this.options.sourcePath(this.state.projectFilter),
      false,
    );
  }

  private renderHint(text: string): void {
    this.options.containerEl.createDiv({ cls: "axonite-projects-streams-hint", text });
  }
}
