import { App, ButtonComponent, DropdownComponent, Modal, Setting, TextComponent } from "obsidian";
import { Project } from "@/model";
import { DEFAULT_PERIOD_DAYS, NewPeriod } from "@/periods";
import { dayIndexOf, isoOfDayIndex, todayDayIndex } from "@/gantt";

/** The track dropdown's value for «a new track», whose name is typed in below. */
const NEW_TRACK = "";

/**
 * Prompts for a period — project, track (one of the project's or a new one), title and
 * an inclusive window of days — then creates it via `onSubmit`. The end is prefilled
 * about a quarter after the start: a period's end is often not known yet and is moved
 * on the Gantt later.
 */
export class CreatePeriodModal extends Modal {
  private projectDropdown!: DropdownComponent;
  private trackDropdown!: DropdownComponent;
  private trackSetting!: Setting;
  private trackInput!: TextComponent;
  private titleInput!: TextComponent;
  private startInput!: HTMLInputElement;
  private endInput!: HTMLInputElement;
  private createButton!: ButtonComponent;
  private submitting = false;

  constructor(
    app: App,
    private readonly projects: Project[],
    private readonly projectFolder: string | null,
    private readonly onSubmit: (
      project: Project,
      trackTitle: string,
      period: NewPeriod,
    ) => Promise<boolean>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Новый период");

    new Setting(contentEl).setName("Проект").addDropdown((dropdown) => {
      this.projectDropdown = dropdown;
      this.projects.forEach((project, index) => dropdown.addOption(String(index), project.name));
      const preselected = this.projects.findIndex((p) => p.folder === this.projectFolder);
      dropdown.setValue(String(preselected >= 0 ? preselected : 0));
      dropdown.onChange(() => this.fillTracks());
    });

    new Setting(contentEl).setName("Шкала").addDropdown((dropdown) => {
      this.trackDropdown = dropdown;
      dropdown.onChange(() => this.syncTrackInput());
    });

    this.trackSetting = new Setting(contentEl).setName("Название шкалы").addText((text) => {
      this.trackInput = text;
      text.setPlaceholder("Например: Суперспринты").onChange(() => this.syncButton());
    });

    new Setting(contentEl).setName("Название").addText((text) => {
      this.titleInput = text;
      text.setPlaceholder("Например: Зимний суперспринт").onChange(() => this.syncButton());
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter") void this.submit();
      });
    });

    const today = todayDayIndex();
    new Setting(contentEl).setName("Первый день").then((setting) => {
      this.startInput = setting.controlEl.createEl("input", {
        type: "date",
        value: isoOfDayIndex(today),
      });
      this.startInput.addEventListener("change", () => {
        // Moving the start past the end drags the end along, a default length after it.
        if (this.startInput.value !== "" && this.endInput.value < this.startInput.value) {
          this.endInput.value = isoOfDayIndex(
            dayIndexOf(this.startInput.value) + DEFAULT_PERIOD_DAYS - 1,
          );
        }
        this.syncButton();
      });
    });

    new Setting(contentEl).setName("Последний день").then((setting) => {
      this.endInput = setting.controlEl.createEl("input", {
        type: "date",
        value: isoOfDayIndex(today + DEFAULT_PERIOD_DAYS - 1),
      });
      this.endInput.addEventListener("change", () => this.syncButton());
    });

    new Setting(contentEl).addButton((button) => {
      this.createButton = button;
      button
        .setButtonText("Создать")
        .setCta()
        .onClick(() => void this.submit());
    });

    this.fillTracks();
    this.titleInput.inputEl.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private selectedProject(): Project | undefined {
    return this.projects[Number(this.projectDropdown.getValue())];
  }

  /** Refills the track list for the selected project: its tracks, then «Новая шкала…». */
  private fillTracks(): void {
    const tracks = this.selectedProject()?.periodTracks ?? [];
    this.trackDropdown.selectEl.empty();
    for (const track of tracks) this.trackDropdown.addOption(track.title, track.title);
    this.trackDropdown.addOption(NEW_TRACK, "Новая шкала…");
    this.trackDropdown.setValue(tracks[0]?.title ?? NEW_TRACK);
    this.syncTrackInput();
  }

  /** Shows the new track's name field only while «Новая шкала…» is picked. */
  private syncTrackInput(): void {
    this.trackSetting.settingEl.toggle(this.trackDropdown.getValue() === NEW_TRACK);
    this.syncButton();
  }

  private trackTitle(): string {
    const picked = this.trackDropdown.getValue();
    return (picked === NEW_TRACK ? this.trackInput.getValue() : picked).trim();
  }

  private isValid(): boolean {
    const start = this.startInput.value;
    const end = this.endInput.value;
    return (
      this.selectedProject() !== undefined &&
      this.trackTitle() !== "" &&
      this.titleInput.getValue().trim() !== "" &&
      start !== "" &&
      end !== "" &&
      end >= start
    );
  }

  private syncButton(): void {
    this.createButton.setDisabled(this.submitting || !this.isValid());
  }

  private async submit(): Promise<void> {
    const project = this.selectedProject();
    if (this.submitting || !this.isValid() || !project) return;
    this.submitting = true;
    this.syncButton();
    try {
      const period: NewPeriod = {
        title: this.titleInput.getValue().trim(),
        start: this.startInput.value,
        end: this.endInput.value,
      };
      if (await this.onSubmit(project, this.trackTitle(), period)) this.close();
    } finally {
      this.submitting = false;
      this.syncButton();
    }
  }
}
