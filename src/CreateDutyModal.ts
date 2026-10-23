import { App, ButtonComponent, DropdownComponent, Modal, Setting, TextComponent } from "obsidian";
import type AxoniteProjectsPlugin from "@/main";
import { Project } from "@/model";
import { DutySchedule, dutyIntegrations, IntegrationId, INTEGRATIONS } from "@/integrations";
import { IntegrationModal } from "@/IntegrationModal";

/**
 * «Добавить дежурство»: connects a schedule of an integration offering duties to a
 * project as a duty track. The source's schedules are loaded from the service, so
 * nothing is copied by hand; a source not set up yet offers «Настроить» (its screen,
 * `IntegrationModal`), and the schedules are loaded again once it closes. The track's
 * title starts as the schedule's name.
 */
export class CreateDutyModal extends Modal {
  private projectDropdown!: DropdownComponent;
  private sourceDropdown!: DropdownComponent;
  private sourceSetting!: Setting;
  private scheduleDropdown!: DropdownComponent;
  private scheduleSetting!: Setting;
  private titleInput!: TextComponent;
  private createButton!: ButtonComponent;
  private schedules: DutySchedule[] = [];
  /** The title follows the picked schedule until the user types their own. */
  private titleTouched = false;
  /** Drops the answer of a load overtaken by a newer one (the source changed meanwhile). */
  private loadSeq = 0;
  private submitting = false;

  constructor(
    app: App,
    private readonly plugin: AxoniteProjectsPlugin,
    private readonly projects: Project[],
    private readonly projectFolder: string | null,
    private readonly onSubmit: (
      project: Project,
      title: string,
      source: IntegrationId,
      schedule: string,
    ) => Promise<boolean>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Новое дежурство");

    new Setting(contentEl).setName("Проект").addDropdown((dropdown) => {
      this.projectDropdown = dropdown;
      this.projects.forEach((project, index) => dropdown.addOption(String(index), project.name));
      const preselected = this.projects.findIndex((p) => p.folder === this.projectFolder);
      dropdown.setValue(String(preselected >= 0 ? preselected : 0));
    });

    this.sourceSetting = new Setting(contentEl).setName("Источник").addDropdown((dropdown) => {
      this.sourceDropdown = dropdown;
      for (const def of dutyIntegrations()) dropdown.addOption(def.id, def.title);
      dropdown.onChange(() => void this.loadSchedules());
    });
    this.sourceSetting.addButton((button) =>
      button
        .setButtonText("Настроить")
        .onClick(() =>
          new IntegrationModal(
            this.app,
            this.plugin,
            this.source(),
            () => void this.loadSchedules(),
          ).open(),
        ),
    );

    this.scheduleSetting = new Setting(contentEl).setName("Расписание").addDropdown((dropdown) => {
      this.scheduleDropdown = dropdown;
      dropdown.onChange(() => this.syncTitle());
    });

    new Setting(contentEl).setName("Название").addText((text) => {
      this.titleInput = text;
      text.onChange(() => {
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
        .setButtonText("Подключить")
        .setCta()
        .onClick(() => void this.submit());
    });

    void this.loadSchedules();
  }

  onClose(): void {
    this.loadSeq++;
    this.contentEl.empty();
  }

  private source(): IntegrationId {
    return this.sourceDropdown.getValue() as IntegrationId;
  }

  private selectedSchedule(): DutySchedule | undefined {
    return this.schedules.find((schedule) => schedule.id === this.scheduleDropdown.getValue());
  }

  /**
   * Fills the schedule list from the picked source. A source without a key says how to
   * set it up instead; a failed request shows the service's error under the field.
   */
  private async loadSchedules(): Promise<void> {
    const seq = ++this.loadSeq;
    const source = this.source();
    const auth = this.plugin.integrationAuth(source);
    this.schedules = [];
    this.scheduleDropdown.selectEl.empty();
    this.scheduleDropdown.setDisabled(true);
    this.setScheduleHint("", false);
    this.syncButton();
    if (!auth) {
      this.setScheduleHint(
        `${INTEGRATIONS[source].title} ещё не настроен — нажмите «Настроить».`,
        true,
      );
      return;
    }
    this.setScheduleHint("Загружаю расписания…", false);
    try {
      const schedules = await INTEGRATIONS[source].duties?.listSchedules(auth);
      if (seq !== this.loadSeq) return;
      this.schedules = (schedules ?? []).sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      if (seq !== this.loadSeq) return;
      this.setScheduleHint(error instanceof Error ? error.message : String(error), true);
      return;
    }
    if (this.schedules.length === 0) {
      this.setScheduleHint("Ключ не видит ни одного расписания.", true);
      return;
    }
    // Same-named schedules of different teams are told apart by the team.
    const counts = new Map<string, number>();
    for (const { name } of this.schedules) counts.set(name, (counts.get(name) ?? 0) + 1);
    for (const schedule of this.schedules) {
      const twin = (counts.get(schedule.name) ?? 0) > 1 && schedule.team;
      this.scheduleDropdown.addOption(
        schedule.id,
        twin ? `${schedule.name} (${schedule.team})` : schedule.name,
      );
    }
    this.scheduleDropdown.setDisabled(false);
    this.scheduleDropdown.setValue(this.schedules[0].id);
    this.setScheduleHint("", false);
    this.syncTitle();
  }

  private setScheduleHint(text: string, warning: boolean): void {
    this.scheduleSetting.setDesc(text);
    this.scheduleSetting.descEl.toggleClass("mod-warning", warning);
  }

  private syncTitle(): void {
    if (!this.titleTouched) this.titleInput.setValue(this.selectedSchedule()?.name ?? "");
    this.syncButton();
  }

  private isValid(): boolean {
    return (
      this.projects[Number(this.projectDropdown.getValue())] !== undefined &&
      this.selectedSchedule() !== undefined &&
      this.titleInput.getValue().trim() !== ""
    );
  }

  private syncButton(): void {
    this.createButton?.setDisabled(this.submitting || !this.isValid());
  }

  private async submit(): Promise<void> {
    const project = this.projects[Number(this.projectDropdown.getValue())];
    const schedule = this.selectedSchedule();
    if (this.submitting || !this.isValid() || !project || !schedule) return;
    this.submitting = true;
    this.syncButton();
    try {
      const title = this.titleInput.getValue().trim();
      if (await this.onSubmit(project, title, this.source(), schedule.id)) this.close();
    } finally {
      this.submitting = false;
      this.syncButton();
    }
  }
}
