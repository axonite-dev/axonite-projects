import { App, Component, SearchComponent, setIcon, setTooltip } from "obsidian";
import { RootFolderMissingError } from "@/repository";
import { StreamsFilterButton } from "@/StreamsFilterButton";
import { highlightActiveStreamRow, renderStreamsTable } from "@/StreamsTableView";
import {
  applyStreamsFilter,
  createDefaultStreamsViewState,
  filterBySearch,
  StreamRow,
  StreamsViewState,
} from "@/streamsView";
import { StreamsViewStore } from "@/streamViewStore";

/** A live streams widget the plugin redraws when the vault's streams change. */
export interface StreamsRefreshTarget {
  refresh(): void;
}

/** What one render sees: the rows in scope. */
export interface StreamsScope {
  /**
   * Rows in scope, or `null` when the scope cannot be resolved — the host explains
   * how to fix that via `hints.unscoped`.
   */
  rows: StreamRow[] | null;
}

/** Host-supplied wiring — everything the widget needs from its host. */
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
  /** Vault path the table's links resolve against. */
  sourcePath: () => string;
  /** Key of the persisted view state in `data.json`. */
  stateKey: string;
  store: StreamsViewStore;
  /**
   * Compact toolbar for narrow hosts (the sidebar tab): tighter gaps, and the row
   * wraps instead of overflowing a ~280px leaf.
   */
  compact?: boolean;
  /** Extra classes on the widget root (state modifiers such as `is-sidebar`). */
  rootClasses?: string[];
  /**
   * Element (outside the widget's own container) hosting the toolbar's icon buttons —
   * the project tab's header row. When given, the search and filter buttons are drawn
   * there instead of in the toolbar, and the search field becomes a row the search
   * button folds out below the header. The widget empties this element on every
   * render, so it must belong to the widget alone.
   */
  controlsEl?: HTMLElement;
  /**
   * Creates a new stream in the widget's scope, when the host can — the "Добавить"
   * link of the "no streams yet" hint calls it.
   */
  onCreateStream?: () => void;
  /** Host-specific wording of the empty states. */
  hints?: {
    /** Shown when {@link collectScope} returns `rows: null`. */
    unscoped?: string;
    /** Shown when the selected scope holds no streams. */
    noStreams?: string;
  };
}

/**
 * The streams widget: a filterable table of one project's streams, with a toolbar
 * carrying the filter button and a live search. It owns the view state and redraws
 * in place; the host calls {@link refresh} when the vault's streams change.
 *
 * Host-agnostic on purpose — {@link StreamsWidgetOptions} carries everything the
 * host (`ProjectStreamsView`, a project's streams tab) supplies.
 */
export class StreamsWidget implements StreamsRefreshTarget {
  private readonly state: StreamsViewState = createDefaultStreamsViewState();
  /** Rows in scope from the last render — reused for in-place content redraws. */
  private scoped: StreamRow[] = [];
  /** The content container (table or "no matches" hint), redrawn on search/filter. */
  private contentEl: HTMLElement | null = null;
  /** The toolbar row of the last render — folded/unfolded by the search toggle. */
  private toolbarEl: HTMLElement | null = null;
  /** The search toggle button, when the host hosts one (see `controlsEl`). */
  private searchButtonEl: HTMLElement | null = null;
  /** The search field of the last render — focused when the row folds out. */
  private searchInputEl: HTMLInputElement | null = null;
  /** The filter button with its popup — shared with the Gantt page (see {@link StreamsFilterButton}). */
  private readonly filterButton = new StreamsFilterButton({
    getFilter: () => this.state.filter,
    onApply: (filter) => {
      this.state.filter = filter;
      this.persist();
      this.render();
    },
  });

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
    this.filterButton.close();
  }

  /** Adopts the saved view state for this host's key, if any. */
  private restoreState(): void {
    const saved = this.options.store.load(this.options.stateKey);
    if (saved) Object.assign(this.state, saved);
  }

  /** Writes the current view state to the store, keyed by this host's key. */
  private persist(): void {
    this.options.store.save(this.options.stateKey, this.state);
  }

  private render(): void {
    const el = this.options.containerEl;
    this.filterButton.close();
    this.contentEl = null;
    this.toolbarEl = null;
    this.searchButtonEl = null;
    this.searchInputEl = null;
    // The header's button strip is ours to redraw: the hint paths below return
    // without a toolbar, and then it correctly stays empty.
    this.options.controlsEl?.empty();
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

    if (scope.rows === null) {
      this.renderHint(
        this.options.hints?.unscoped ?? "Не удалось определить, какие стримы показать.",
      );
      return;
    }

    if (scope.rows.length === 0) {
      this.renderNoStreamsHint(el);
      return;
    }

    this.scoped = scope.rows;
    this.renderToolbar(el);
    this.contentEl = el.createDiv({ cls: "axonite-projects-streams-content" });
    this.renderContent();
  }

  /**
   * Redraws just the content (table or "no matches" hint) from {@link scoped},
   * applying the toolbar search and the popup filter. Kept
   * separate from {@link render} so search keystrokes and sort clicks redraw the
   * table without rebuilding the toolbar (which would steal the input's focus).
   */
  private renderContent(): void {
    const content = this.contentEl;
    if (!content) return;
    content.empty();

    const filtered = applyStreamsFilter(
      filterBySearch(this.scoped, this.state.search),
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

  /** The empty-content placeholder: nothing matches the search / filter. */
  private renderNoMatches(content: HTMLElement): void {
    content.createDiv({
      cls: "axonite-projects-streams-hint",
      text: "Нет стримов, удовлетворяющих условиям.",
    });
  }

  /**
   * The "no streams at all" hint. When the host can create one ({@link
   * StreamsWidgetOptions.onCreateStream}) the text ends with a "Добавить" link — the
   * empty list is exactly where the action is wanted, and the panel's "⋯" menu is
   * not an obvious place to look for it.
   */
  private renderNoStreamsHint(parent: HTMLElement): void {
    const hint = parent.createDiv({ cls: "axonite-projects-streams-hint" });
    hint.createSpan({ text: this.options.hints?.noStreams ?? "Стримов пока нет." });
    const create = this.options.onCreateStream;
    if (!create) return;
    hint.appendText(" ");
    const link = hint.createEl("a", {
      cls: "axonite-projects-streams-hint-action",
      text: "Добавить",
      href: "#",
    });
    link.addEventListener("click", (event) => {
      event.preventDefault();
      create();
    });
  }

  /**
   * Renders the common toolbar. Without a host `controlsEl` the row carries
   * everything, left to right: the project filter (filter mode only), then — pushed
   * to the far right by the search field's `margin-left: auto` (so the gap sits in the
   * middle) — the search field and the filter button.
   *
   * With a `controlsEl` (the project streams tab) the search and filter buttons move
   * up into the host's header and the toolbar becomes a fold-out row holding just the
   * search field: `is-collapsible` collapses it to nothing, `is-open` unfolds it, and
   * the CSS transition between the two is the slide-down.
   */
  private renderToolbar(el: HTMLElement): void {
    const toolbar = el.createDiv({ cls: "axonite-projects-streams-toolbar" });
    this.toolbarEl = toolbar;

    this.renderSearch(toolbar);

    const controls = this.options.controlsEl;
    if (!controls) {
      this.renderFilterButton(toolbar);
      return;
    }
    toolbar.addClass("is-collapsible");
    toolbar.toggleClass("is-open", this.state.searchOpen);
    this.renderSearchButton(controls);
    this.renderFilterButton(controls);
  }

  /** Toolbar search field: filters by title substring live, as the user types. */
  private renderSearch(toolbar: HTMLElement): void {
    // Obsidian's own search control: `search-input-container` + the clear button,
    // styled (pill, magnifier, hover, focus ring, «×») by the app and the user's
    // theme, so the field looks exactly like the search fields of the core panes.
    const search = new SearchComponent(toolbar);
    search.inputEl.parentElement?.addClass("axonite-projects-streams-search");
    this.searchInputEl = search.inputEl;

    search.setPlaceholder("Поиск");
    search.setValue(this.state.search);
    search.onChange((value) => {
      this.state.search = value;
      this.persist();
      // A non-empty query keeps the toggle marked even when the row is folded away,
      // so a filtered list is never silently narrowed by an invisible field.
      this.updateSearchButton();
      this.renderContent();
    });
  }

  /**
   * Search toggle, left of the filter button in the host header: folds the search row
   * out and back. Like the filter button it is a flat `clickable-icon` marked with the
   * corner dot (`is-filtered`) — here while the row is open or a query is set.
   */
  private renderSearchButton(controls: HTMLElement): void {
    const button = controls.createEl("button", {
      cls: "clickable-icon axonite-projects-streams-filter-btn",
    });
    button.type = "button";
    setIcon(button, "search");
    this.searchButtonEl = button;
    this.updateSearchButton();
    button.addEventListener("click", () => this.toggleSearch());
  }

  /** Re-applies the toggle's marker and label from the current search state. */
  private updateSearchButton(): void {
    const button = this.searchButtonEl;
    if (!button) return;
    const marked = this.state.searchOpen || this.state.search.length > 0;
    button.toggleClass("is-filtered", marked);
    const label = this.state.searchOpen ? "Скрыть поиск" : "Поиск";
    setTooltip(button, label);
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-expanded", String(this.state.searchOpen));
  }

  /**
   * Folds the search row out or away. Only classes change — the field itself stays
   * mounted, so its value survives the fold and the animation has something to run on.
   */
  private toggleSearch(): void {
    this.state.searchOpen = !this.state.searchOpen;
    this.persist();
    this.toolbarEl?.toggleClass("is-open", this.state.searchOpen);
    this.updateSearchButton();
    if (this.state.searchOpen) this.searchInputEl?.focus();
  }

  /**
   * Filter button — rightmost in the toolbar, or in the host header just left of its
   * "⋯" menu. The button and its popup are the shared {@link StreamsFilterButton};
   * applying a filter stores it in the view state, persists, and redraws.
   */
  private renderFilterButton(parent: HTMLElement): void {
    this.filterButton.render(parent);
  }

  private openStream(path: string): void {
    void this.app.workspace.openLinkText(path, this.options.sourcePath(), false);
  }

  private renderHint(text: string): void {
    this.options.containerEl.createDiv({ cls: "axonite-projects-streams-hint", text });
  }
}
