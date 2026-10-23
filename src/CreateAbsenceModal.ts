import { App, ButtonComponent, DropdownComponent, Modal, Setting } from "obsidian";
import { Project } from "@/model";
import { NewAbsence, Person } from "@/persons";
import { isoOfDayIndex, todayDayIndex } from "@/gantt";

/** What the modal opens on: a project (and a person of it) to preselect, when known. */
export interface CreateAbsencePreselect {
  projectFolder: string | null;
  personPath?: string | null;
}

/** The person dropdown's value for «Новый сотрудник…», which prompts for one. */
const NEW_PERSON = "new";
/** The person dropdown's value while the project has nobody yet. */
const NO_PERSON = "";

/**
 * Prompts for an absence — project, person, kind and an inclusive window of days —
 * then creates it via `onSubmit`. The person and kind lists follow the selected
 * project; the person list ends with «Новый сотрудник…», which creates one through
 * `newPerson` and picks them.
 */
export class CreateAbsenceModal extends Modal {
  private projectDropdown!: DropdownComponent;
  private personDropdown!: DropdownComponent;
  private kindDropdown!: DropdownComponent;
  private startInput!: HTMLInputElement;
  private endInput!: HTMLInputElement;
  private createButton!: ButtonComponent;
  private submitting = false;
  /** The person dropdown's value before «Новый сотрудник…» was picked, restored on cancel. */
  private lastPerson = NO_PERSON;

  constructor(
    app: App,
    private readonly projects: Project[],
    private readonly preselect: CreateAbsencePreselect,
    private readonly onSubmit: (
      project: Project,
      person: Person,
      absence: NewAbsence,
    ) => Promise<boolean>,
    /** Prompts for a new person of `project`; `null` when dismissed. */
    private readonly newPerson: (project: Project) => Promise<Person | null>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Новое отсутствие");

    new Setting(contentEl).setName("Проект").addDropdown((dropdown) => {
      this.projectDropdown = dropdown;
      this.projects.forEach((project, index) => dropdown.addOption(String(index), project.name));
      const preselected = this.projects.findIndex((p) => p.folder === this.preselect.projectFolder);
      dropdown.setValue(String(preselected >= 0 ? preselected : 0));
      dropdown.onChange(() => this.fillProjectLists(null));
    });

    new Setting(contentEl).setName("Сотрудник").addDropdown((dropdown) => {
      this.personDropdown = dropdown;
      dropdown.onChange((value) => {
        if (value === NEW_PERSON) void this.pickNewPerson();
        else this.lastPerson = value;
        this.syncButton();
      });
    });

    new Setting(contentEl).setName("Тип").addDropdown((dropdown) => {
      this.kindDropdown = dropdown;
    });

    const today = isoOfDayIndex(todayDayIndex());
    new Setting(contentEl).setName("Первый день").then((setting) => {
      this.startInput = setting.controlEl.createEl("input", { type: "date", value: today });
      this.startInput.addEventListener("change", () => {
        // Moving the start past the end drags the end along: a one-day absence by default.
        if (this.endInput.value < this.startInput.value)
          this.endInput.value = this.startInput.value;
        this.syncButton();
      });
    });

    new Setting(contentEl).setName("Последний день").then((setting) => {
      this.endInput = setting.controlEl.createEl("input", { type: "date", value: today });
      this.endInput.addEventListener("change", () => this.syncButton());
    });

    new Setting(contentEl).addButton((button) => {
      this.createButton = button;
      button
        .setButtonText("Создать")
        .setCta()
        .onClick(() => void this.submit());
    });

    this.fillProjectLists(this.preselect.personPath ?? null);
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private selectedProject(): Project | undefined {
    return this.projects[Number(this.projectDropdown.getValue())];
  }

  /** Refills the person and kind lists for the selected project. */
  private fillProjectLists(personPath: string | null): void {
    const project = this.selectedProject();
    this.fillPersons(personPath);

    this.kindDropdown.selectEl.empty();
    this.kindDropdown.addOption("", "Без типа");
    for (const kind of project?.absenceKinds ?? []) {
      this.kindDropdown.addOption(kind.key, kind.label || "Без названия");
    }
    const first = project?.absenceKinds[0];
    this.kindDropdown.setValue(first ? first.key : "");
    this.syncButton();
  }

  /** Refills the person list: the project's persons, then «Новый сотрудник…». */
  private fillPersons(personPath: string | null): void {
    const persons = this.selectedProject()?.persons ?? [];
    this.personDropdown.selectEl.empty();
    if (persons.length === 0) this.personDropdown.addOption(NO_PERSON, "Пока никого");
    for (const person of persons) this.personDropdown.addOption(person.path, person.title);
    this.personDropdown.addOption(NEW_PERSON, "Новый сотрудник…");
    const preselected = persons.find((person) => person.path === personPath) ?? persons[0];
    this.lastPerson = preselected?.path ?? NO_PERSON;
    this.personDropdown.setValue(this.lastPerson);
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
    }
    this.syncButton();
  }

  private selectedPerson(): Person | undefined {
    const path = this.personDropdown.getValue();
    return this.selectedProject()?.persons.find((person) => person.path === path);
  }

  private isValid(): boolean {
    const start = this.startInput.value;
    const end = this.endInput.value;
    return this.selectedPerson() !== undefined && start !== "" && end !== "" && end >= start;
  }

  private syncButton(): void {
    this.createButton.setDisabled(this.submitting || !this.isValid());
  }

  private async submit(): Promise<void> {
    const project = this.selectedProject();
    const person = this.selectedPerson();
    if (this.submitting || !this.isValid() || !project || !person) return;
    const kind = this.kindDropdown.getValue();
    this.submitting = true;
    this.syncButton();
    try {
      const absence: NewAbsence = {
        kind: kind === "" ? null : kind,
        start: this.startInput.value,
        end: this.endInput.value,
      };
      if (await this.onSubmit(project, person, absence)) this.close();
    } finally {
      this.submitting = false;
      this.syncButton();
    }
  }
}
