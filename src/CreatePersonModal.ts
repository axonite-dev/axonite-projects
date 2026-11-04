import { App, ButtonComponent, DropdownComponent, Modal, Setting, TextComponent } from "obsidian";
import { Project } from "@/model";
import { isPlausibleEmail, NewPerson } from "@/persons";

/** How the prompt is opened: from the command, or from a person picker of one project. */
export interface CreatePersonOptions {
  /**
   * The project is already known (a picker of it): the project field is not shown and
   * the first project of the list is used.
   */
  fixedProject?: boolean;
  /** Teams ticked from the start (the prompt opened from a team's members list). */
  teamPaths?: readonly string[];
  /** Called once the prompt closes, created or cancelled. */
  onClosed?: () => void;
}

/**
 * Prompts for a person — first and last name, an optional email (how an on-call shift
 * finds them) and the teams of the project they join — then creates them via
 * `onSubmit`. When `preselectedFolder` matches a project, it is selected by default —
 * the project the active note belongs to.
 */
export class CreatePersonModal extends Modal {
  private firstNameInput!: TextComponent;
  private lastNameInput!: TextComponent;
  private emailInput!: TextComponent;
  private projectDropdown: DropdownComponent | null = null;
  private teamsSetting!: Setting;
  private teamsEl!: HTMLElement;
  private readonly checkedTeams = new Set<string>();
  private createButton!: ButtonComponent;
  private submitting = false;

  constructor(
    app: App,
    private readonly projects: Project[],
    private readonly preselectedFolder: string | null,
    private readonly onSubmit: (project: Project, person: NewPerson) => Promise<boolean>,
    private readonly options: CreatePersonOptions = {},
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Новый сотрудник");

    const submitOnEnter = (text: TextComponent): void => {
      text.inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          void this.submit();
        }
      });
      text.onChange(() => this.syncButton());
    };

    new Setting(contentEl).setName("Имя").addText((text) => {
      this.firstNameInput = text;
      text.setPlaceholder("Иван");
      submitOnEnter(text);
    });

    new Setting(contentEl).setName("Фамилия").addText((text) => {
      this.lastNameInput = text;
      text.setPlaceholder("Петров");
      submitOnEnter(text);
    });

    new Setting(contentEl)
      .setName("Email")
      .setDesc("Необязательно: по нему сотрудник находится в дежурствах.")
      .addText((text) => {
        this.emailInput = text;
        text.inputEl.type = "email";
        text.setPlaceholder("ivan.petrov@example.com");
        submitOnEnter(text);
      });

    if (!this.options.fixedProject) {
      new Setting(contentEl).setName("Проект").addDropdown((dropdown) => {
        this.projectDropdown = dropdown;
        this.projects.forEach((project, index) => dropdown.addOption(String(index), project.name));
        const preselected = this.projects.findIndex((p) => p.folder === this.preselectedFolder);
        dropdown.setValue(String(preselected >= 0 ? preselected : 0));
        dropdown.onChange(() => this.fillTeams());
      });
    }

    this.teamsSetting = new Setting(contentEl).setName("Команды");
    this.teamsEl = this.teamsSetting.controlEl.createDiv({
      cls: "axonite-projects-person-teams",
    });

    new Setting(contentEl).addButton((button) => {
      this.createButton = button;
      button
        .setButtonText("Создать")
        .setCta()
        .onClick(() => void this.submit());
    });

    this.fillTeams();
    this.firstNameInput.inputEl.focus();
  }

  onClose(): void {
    this.contentEl.empty();
    this.options.onClosed?.();
  }

  private selectedProject(): Project | undefined {
    return this.projects[this.projectDropdown ? Number(this.projectDropdown.getValue()) : 0];
  }

  /** Refills the team checkboxes for the selected project; hidden when it has no teams. */
  private fillTeams(): void {
    const teams = this.selectedProject()?.teams ?? [];
    this.checkedTeams.clear();
    this.teamsEl.empty();
    this.teamsSetting.settingEl.toggle(teams.length > 0);
    for (const team of teams) {
      const label = this.teamsEl.createEl("label", { cls: "axonite-projects-person-team" });
      const checkbox = label.createEl("input", { type: "checkbox" });
      if (this.options.teamPaths?.includes(team.path)) {
        checkbox.checked = true;
        this.checkedTeams.add(team.path);
      }
      label.createSpan({ text: team.title });
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) this.checkedTeams.add(team.path);
        else this.checkedTeams.delete(team.path);
      });
    }
    this.syncButton();
  }

  private person(): NewPerson {
    const email = this.emailInput.getValue().trim();
    return {
      firstName: this.firstNameInput.getValue().trim(),
      lastName: this.lastNameInput.getValue().trim(),
      email: email.length > 0 ? email : undefined,
      teamPaths: [...this.checkedTeams],
    };
  }

  private isValid(): boolean {
    const { firstName, lastName, email } = this.person();
    return (
      firstName.length > 0 &&
      lastName.length > 0 &&
      (email === undefined || isPlausibleEmail(email))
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
      if (await this.onSubmit(project, this.person())) this.close();
    } finally {
      this.submitting = false;
      this.syncButton();
    }
  }
}
