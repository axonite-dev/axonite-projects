import { App, SuggestModal } from "obsidian";
import type { IntegrationAuth, TasksProvider, TrackerContainer } from "@/integrations";

/** Pause (ms) after a keystroke before the epics are searched. */
const SEARCH_DELAY = 300;

/**
 * «Привязать эпик Jira»: a search over the tracker's epics — by key or summary as
 * typed, the recently updated open ones for an empty query — whose pick links the
 * stream to that epic. Each keystroke asks the tracker anew (after a short pause); a
 * failed request is written in the list itself.
 */
export class EpicPickerModal extends SuggestModal<TrackerContainer> {
  /** Numbers the searches, so a slow answer to an older query is dropped. */
  private seq = 0;
  private last: TrackerContainer[] = [];

  constructor(
    app: App,
    private readonly provider: TasksProvider,
    private readonly auth: IntegrationAuth,
    private readonly onPick: (epic: TrackerContainer) => void,
  ) {
    super(app);
    this.setPlaceholder("Ключ или название эпика");
    this.emptyStateText = "Эпиков не найдено.";
    this.setInstructions([
      { command: "↑↓", purpose: "выбрать" },
      { command: "↵", purpose: "привязать к стриму" },
      { command: "esc", purpose: "закрыть" },
    ]);
  }

  async getSuggestions(query: string): Promise<TrackerContainer[]> {
    const seq = ++this.seq;
    await new Promise((resolve) => window.setTimeout(resolve, SEARCH_DELAY));
    if (seq !== this.seq) return this.last;
    try {
      const epics = await this.provider.searchContainers(this.auth, query);
      if (seq === this.seq) {
        this.last = epics;
        this.emptyStateText = "Эпиков не найдено.";
      }
      return epics;
    } catch (error) {
      if (seq === this.seq) {
        this.last = [];
        this.emptyStateText = error instanceof Error ? error.message : String(error);
      }
      return [];
    }
  }

  renderSuggestion(epic: TrackerContainer, el: HTMLElement): void {
    el.addClass("axonite-projects-epic-suggestion");
    el.createSpan({ cls: "axonite-projects-epic-key", text: epic.key });
    el.createSpan({ cls: "axonite-projects-epic-title", text: epic.title });
  }

  onChooseSuggestion(epic: TrackerContainer): void {
    this.onPick(epic);
  }
}
