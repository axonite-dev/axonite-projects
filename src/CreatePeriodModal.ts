import { App, ButtonComponent, DropdownComponent, Modal, Setting, TextComponent } from "obsidian";
import { Project } from "@/model";
import { DEFAULT_PERIOD_DAYS, NewPeriod } from "@/periods";
import { Person } from "@/persons";
import { dayIndexOf, isoOfDayIndex, todayDayIndex } from "@/gantt";

/** The track dropdown's value for «a new track», whose name is typed in below. */
const NEW_TRACK = "";
/** The person dropdown's value for «nobody»: an ordinary period. */
const NO_PERSON = "";
/** The person dropdown's value for «Новый сотрудник…», which prompts for one. */
const NEW_PERSON = "new";

/**
 * Prompts for a period — project, track (one of the project's or a new one), title and
 * an inclusive window of days — then creates it via `onSubmit`. The end is prefilled
 * about a quarter after the start: a period's end is often not known yet and is moved
 * on the Gantt later. Picking a person makes the period that person's turn (a hand-kept
 * on-call rota); the title then defaults to the person's name. The person list ends with
 * «Новый сотрудник…», which creates one through `newPerson` and picks them.
 */
export class CreatePeriodModal extends Modal {
  private projectDropdown!: DropdownComponent;
  private trackDropdown!: DropdownComponent;
  private trackSetting!: Setting;
  private trackInput!: TextComponent;
  private personDropdown!: DropdownComponent;
  private titleInput!: TextComponent;
  private startInput!: HTMLInputElement;
  private endInput!: HTMLInputElement;
  private createButton!: ButtonComponent;
  private submitting = false;
  /** The person dropdown's value before «Новый сотрудник…» was picked, restored on cancel. */
  private lastPerson = NO_PERSON;

  constructor(
    app: App,
    private readonly projects: Project[],
    private readonly projectFolder: string | null,
    private readonly onSubmit: (
      project: Project,
      trackTitle: string,
      period: NewPeriod,
    ) => Promise<boolean>,
    /** Prompts for a new person of `project`; `null` when dismissed. */
    private readonly newPerson: (project: Project) => Promise<Person | null>,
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
      dropdown.onChange(() => {
        this.fillTracks();
        this.fillPersons();
      });
    });

    new Setting(contentEl).setName("Шкала").addDropdown((dropdown) => {
      this.trackDropdown = dropdown;
      dropdown.onChange(() => this.syncTrackInput());
    });

    this.trackSetting = new Setting(contentEl).setName("Название шкалы").addText((text) => {
      this.trackInput = text;
      text.setPlaceholder("Например: Суперспринты").onChange(() => this.syncButton());
    });

    new Setting(contentEl)
      .setName("Сотрудник")
      .setDesc("Необязательно: чья это очередь, например дежурство.")
      .addDropdown((dropdown) => {
        this.personDropdown = dropdown;
        dropdown.onChange((value) => {
          if (value === NEW_PERSON) void this.pickNewPerson();
          else this.lastPerson = value;
          this.syncTitlePlaceholder();
        });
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
    this.fillPersons();
    this.titleInput.inputEl.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private selectedProject(): Project | undefined {
    return this.projects[Number(this.projectDropdown.getValue())];
  }

  /**
   * Refills the track list for the selected project: its tracks, then «Новая шкала…».
   * Only the tracks kept by hand are offered: one fed from a scheduler does not draw
   * its period notes, and one fed from a Jira board has its periods made by Jira.
   */
  private fillTracks(): void {
    const tracks = (this.selectedProject()?.periodTracks ?? []).filter(
      (track) => !track.source && !track.jiraBoard,
    );
    this.trackDropdown.selectEl.empty();
    for (const track of tracks) this.trackDropdown.addOption(track.title, track.title);
    this.trackDropdown.addOption(NEW_TRACK, "Новая шкала…");
    this.trackDropdown.setValue(tracks[0]?.title ?? NEW_TRACK);
    this.syncTrackInput();
  }

  /**
   * Refills the person list for the selected project: nobody, its persons, then
   * «Новый сотрудник…»; `selected` is picked (nobody by default).
   */
  private fillPersons(selected: string = NO_PERSON): void {
    this.personDropdown.selectEl.empty();
    this.personDropdown.addOption(NO_PERSON, "—");
    for (const person of this.selectedProject()?.persons ?? []) {
      this.personDropdown.addOption(person.path, person.title);
    }
    this.personDropdown.addOption(NEW_PERSON, "Новый сотрудник…");
    this.lastPerson = selected;
    this.personDropdown.setValue(selected);
    this.syncTitlePlaceholder();
  }

  /** «Новый сотрудник…»: creates the person and picks them, or puts the old pick back. */
  private async pickNewPerson(): Promise<void> {
    const project = this.selectedProject();
    const person = project ? await this.newPerson(project) : null;
    if (project && person) {
      // The modal's copy of the tree goes on without a rebuild: the person joins it here.
      project.persons.push(person);
      project.persons.sort((a, b) => a.title.localeCompare(b.title));
      this.fillPersons(person.path);
    } else {
      this.personDropdown.setValue(this.lastPerson);
      this.syncTitlePlaceholder();
    }
  }

  private selectedPerson(): Person | undefined {
    const path = this.personDropdown.getValue();
    return this.selectedProject()?.persons.find((person) => person.path === path);
  }

  /** With a person picked the title may stay empty: it is then the person's name. */
  private syncTitlePlaceholder(): void {
    this.titleInput.setPlaceholder(this.selectedPerson()?.title ?? "Например: Зимний суперспринт");
    this.syncButton();
  }

  private periodTitle(): string {
    return this.titleInput.getValue().trim() || (this.selectedPerson()?.title ?? "");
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
      this.periodTitle() !== "" &&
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
        title: this.periodTitle(),
        start: this.startInput.value,
        end: this.endInput.value,
        personPath: this.selectedPerson()?.path,
      };
      if (await this.onSubmit(project, this.trackTitle(), period)) this.close();
    } finally {
      this.submitting = false;
      this.syncButton();
    }
  }
}
