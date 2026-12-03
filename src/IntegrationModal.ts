import { App, ButtonComponent, Modal, Platform, SecretComponent, Setting } from "obsidian";
import type AxoniteProjectsPlugin from "@/main";
import {
  CAPABILITY_LABELS,
  capabilitiesOf,
  IntegrationId,
  INTEGRATIONS,
  TrackerStatus,
} from "@/integrations";
import { CATEGORY_COLORS, describePersonMatch, mapTrackerStatus } from "@/trackerTasks";
import { TASK_STATUS_LABELS, TASK_STATUSES } from "@/tasks";

/**
 * An integration's screen: what it is and can provide, its API key (picked from
 * Obsidian's secret storage), its region when the service has several, and a check of
 * the connection. Opened from the settings' «Интеграции» and from the duty prompt;
 * `onClose` lets the opener re-read the state.
 */
export class IntegrationModal extends Modal {
  private statusEl!: HTMLElement;
  private checkButton: ButtonComponent | null = null;
  /** Cancels the browser sign-in under way; `null` when none is. */
  private signIn: AbortController | null = null;

  constructor(
    app: App,
    private readonly plugin: AxoniteProjectsPlugin,
    private readonly id: IntegrationId,
    private readonly onDone?: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const def = INTEGRATIONS[this.id];
    const settings = this.plugin.settings.integrations[this.id];
    const { contentEl } = this;
    this.setTitle(def.title);
    contentEl.createEl("p", { text: def.description });
    const capabilities = contentEl.createDiv({ cls: "axonite-projects-integration-capabilities" });
    for (const capability of capabilitiesOf(def)) {
      capabilities.createSpan({
        cls: "axonite-projects-integration-capability",
        text: CAPABILITY_LABELS[capability],
      });
    }

    if (def.oauth && Platform.isDesktopApp) this.renderSignIn(contentEl);

    if (def.keyless && !Platform.isDesktopApp) {
      contentEl.createEl("p", {
        cls: "mod-warning",
        text: `Вход в ${def.title} есть только в настольной версии Obsidian.`,
      });
    }
    const key = def.keyless
      ? null
      : new Setting(contentEl).setName("Ключ API").setDesc(def.keyHint);
    if (!key) {
      // Signed in only through the browser: no API key to ask for.
    } else if (this.app.secretStorage === undefined) {
      key.setDesc("Нужен Obsidian 1.11.4 или новее: ключ хранится в его хранилище секретов.");
    } else {
      key.addComponent((el) =>
        new SecretComponent(this.app, el).setValue(settings.secret).onChange(async (value) => {
          settings.secret = value;
          await this.plugin.saveSettings();
          this.syncCheck();
        }),
      );
    }

    if (def.regions) {
      new Setting(contentEl)
        .setName("Регион")
        .setDesc("У EU-аккаунтов свой адрес API.")
        .addDropdown((dropdown) =>
          dropdown
            .addOption("us", "US")
            .addOption("eu", "EU")
            .setValue(settings.region ?? "us")
            .onChange(async (value) => {
              settings.region = value === "eu" ? "eu" : "us";
              await this.plugin.saveSettings();
            }),
        );
    }

    if (def.account) {
      new Setting(contentEl)
        .setName("Адрес")
        .setDesc("Адрес сайта Jira.")
        .addText((text) =>
          text
            .setPlaceholder("https://company.atlassian.net")
            .setValue(settings.site ?? "")
            .onChange(async (value) => {
              settings.site = value.trim();
              await this.plugin.saveSettings();
              this.syncCheck();
            }),
        );
      new Setting(contentEl)
        .setName("Email")
        .setDesc("Email аккаунта, которому выдан токен; для Jira Server оставьте пустым.")
        .addText((text) =>
          text
            .setPlaceholder("name@company.com")
            .setValue(settings.email ?? "")
            .onChange(async (value) => {
              settings.email = value.trim();
              await this.plugin.saveSettings();
            }),
        );
    }

    new Setting(contentEl).setName("Подключение").then((setting) => {
      this.statusEl = setting.descEl;
      setting.addButton((button) => {
        this.checkButton = button;
        button.setButtonText("Проверить").onClick(() => void this.check());
      });
    });
    this.syncCheck();
    if (INTEGRATIONS[this.id].tasks) {
      this.renderPersons(contentEl);
      this.renderProjects(contentEl);
    }
  }

  /**
   * «Вход через <service>»: signing in with one's own account in the browser — for those
   * who cannot make an API key. The button signs in, cancels the sign-in under way, or
   * signs out.
   */
  private renderSignIn(contentEl: HTMLElement): void {
    const { title } = INTEGRATIONS[this.id];
    const setting = new Setting(contentEl).setName(`Вход через ${title}`);
    let button: ButtonComponent;
    const paint = (note?: string, error = false): void => {
      const signedIn = this.plugin.integrationSignedIn(this.id);
      setting.setDesc(
        note ??
          (signedIn
            ? INTEGRATIONS[this.id].keyless
              ? "Вход выполнен — запросы идут от вашего аккаунта, с вашими правами."
              : "Вход выполнен — запросы идут от вашего аккаунта, ключ API не нужен."
            : INTEGRATIONS[this.id].keyless
              ? `Войдите своим аккаунтом ${title} в браузере.`
              : `Войдите своим аккаунтом ${title} в браузере — тогда ключ API не нужен.`),
      );
      setting.descEl.toggleClass("mod-warning", error);
      button.setButtonText(this.signIn ? "Отменить" : signedIn ? "Выйти" : "Войти");
      if (this.signIn || signedIn) button.removeCta();
      else button.setCta();
    };
    setting.addButton((component) => {
      button = component;
      component.onClick(async () => {
        if (this.signIn) {
          this.signIn.abort();
          return;
        }
        if (this.plugin.integrationSignedIn(this.id)) {
          await this.plugin.signOutIntegration(this.id);
          paint();
          this.syncCheck();
          return;
        }
        const controller = new AbortController();
        this.signIn = controller;
        paint("Подтвердите вход в открывшемся браузере…");
        try {
          await this.plugin.signInIntegration(this.id, controller.signal);
          this.signIn = null;
          paint();
          this.syncCheck();
          if (this.statusEl.isConnected) void this.check();
        } catch (error) {
          this.signIn = null;
          paint(error instanceof Error ? error.message : String(error), !controller.signal.aborted);
        }
      });
    });
    paint();
  }

  /** «Сотрудники»: the one-off lookup of every person's `jira_account` by their email. */
  private renderPersons(contentEl: HTMLElement): void {
    new Setting(contentEl).setName("Сотрудники").setHeading();
    new Setting(contentEl)
      .setName("Сопоставить с Jira")
      .setDesc(
        "Найти в Jira сотрудников всех проектов, у которых есть email и нет jira_account, " +
          "и записать им аккаунт. Заполненный jira_account не перезаписывается.",
      )
      .then((setting) =>
        setting.addButton((button) =>
          button.setButtonText("Сопоставить").onClick(async () => {
            button.setDisabled(true);
            setting.setDesc("Ищу в Jira…");
            try {
              const report = await this.plugin.matchPersonsWithJira();
              const text = report
                ? describePersonMatch(report)
                : "интеграция не настроена или нет папки проектов.";
              setting.setDesc(text.charAt(0).toUpperCase() + text.slice(1));
            } catch (error) {
              setting.setDesc(error instanceof Error ? error.message : String(error));
            } finally {
              button.setDisabled(false);
            }
          }),
        ),
      );
  }

  /**
   * «Проекты»: the Jira projects the streams' epics are in; each unfolds into its
   * statuses, every one with a dropdown of the task's statuses — the category's by
   * default. The first change stores the project's whole map, so a status Jira adds
   * later shows as «не сопоставлен».
   */
  private renderProjects(contentEl: HTMLElement): void {
    new Setting(contentEl)
      .setName("Проекты")
      .setDesc(
        "Как статусы проектов Jira читаются статусами задач. По умолчанию — по категории статуса " +
          "(To Do → Новая, In Progress → В работе, Done → Завершена); здесь их можно уточнить.",
      )
      .setHeading();
    const keys = this.plugin.jiraProjectKeys();
    if (keys.length === 0) {
      contentEl.createDiv({
        cls: "setting-item-description",
        text: "Пока ни один стрим не привязан к эпику Jira.",
      });
      return;
    }
    for (const key of keys) {
      const list = createDiv({ cls: "axonite-projects-status-map" });
      let open = false;
      new Setting(contentEl).setName(key).then((setting) =>
        setting.addExtraButton((button) => {
          button.setIcon("chevron-right").setTooltip("Статусы проекта");
          button.onClick(() => {
            open = !open;
            button.setIcon(open ? "chevron-down" : "chevron-right");
            list.toggle(open);
            if (open && list.childElementCount === 0) void this.loadStatuses(key, list);
          });
        }),
      );
      list.hide();
      contentEl.appendChild(list);
    }
  }

  private async loadStatuses(key: string, list: HTMLElement): Promise<void> {
    const auth = this.plugin.integrationCredentials(this.id);
    const provider = INTEGRATIONS[this.id].tasks;
    const note = list.createDiv({ cls: "setting-item-description", text: "Загружаю статусы…" });
    if (!auth || !provider) {
      note.setText("Интеграция не настроена.");
      return;
    }
    let statuses: TrackerStatus[];
    try {
      statuses = await provider.projectStatuses(auth, key);
    } catch (error) {
      note.setText(error instanceof Error ? error.message : String(error));
      note.addClass("mod-warning");
      return;
    }
    note.remove();
    if (statuses.length === 0) {
      list.createDiv({ cls: "setting-item-description", text: "У проекта нет статусов." });
      return;
    }
    const settings = this.plugin.settings.integrations[this.id];
    const current = (status: TrackerStatus): string =>
      mapTrackerStatus(status, settings.statusMaps?.[key]).status;
    for (const status of statuses) {
      const row = new Setting(list).setName(status.name);
      const dot = createSpan({ cls: "axonite-projects-status-map-dot" });
      dot.style.backgroundColor = CATEGORY_COLORS[status.category];
      row.nameEl.prepend(dot);
      if (settings.statusMaps?.[key] && !(status.id in settings.statusMaps[key])) {
        row.setDesc("Не сопоставлен — пока по категории");
      }
      row.addDropdown((dropdown) => {
        for (const value of TASK_STATUSES) dropdown.addOption(value, TASK_STATUS_LABELS[value]);
        dropdown.setValue(current(status)).onChange(async (value) => {
          const maps = (settings.statusMaps ??= {});
          if (!maps[key]) {
            // Stored whole: every status as it reads now, then the one changed.
            maps[key] = Object.fromEntries(statuses.map((item) => [item.id, current(item)]));
          }
          maps[key][status.id] = value;
          row.setDesc("");
          await this.plugin.saveSettings();
        });
      });
    }
  }

  onClose(): void {
    this.signIn?.abort();
    this.contentEl.empty();
    // A code host just set up: the tasks' reviews are read now, not at the next pull.
    if (INTEGRATIONS[this.id].reviews && this.plugin.integrationAuth(this.id)) {
      void this.plugin.syncStreamTasks();
    }
    // The persons' time off, right after signing in rather than within the hour.
    if (INTEGRATIONS[this.id].absences && this.plugin.integrationAuth(this.id)) {
      void this.plugin.syncHibobAbsences();
    }
    this.onDone?.();
  }

  /** Offers the check only once a key (and, for a site-hosted service, the site) is set. */
  private syncCheck(): void {
    if (!this.checkButton) return;
    const ready = this.plugin.integrationCredentials(this.id) !== null;
    this.checkButton.setDisabled(!ready);
    const def = INTEGRATIONS[this.id];
    const missing = def.account
      ? "Ключ или адрес не заданы."
      : def.keyless
        ? "Вход не выполнен."
        : def.oauth && Platform.isDesktopApp
          ? "Вход не выполнен, ключ не задан."
          : "Ключ не задан.";
    const set = this.plugin.integrationSignedIn(this.id) ? "Вход выполнен." : "Ключ задан.";
    const off = this.plugin.integrationDisabled(this.id)
      ? " Интеграция отключена в настройках — данные не обновляются."
      : "";
    this.setStatus((ready ? set : missing) + off, false);
  }

  private setStatus(text: string, error: boolean): void {
    this.statusEl.setText(text);
    this.statusEl.toggleClass("mod-warning", error);
  }

  /** Asks the service for what the integration provides, so a wrong key shows here. */
  private async check(): Promise<void> {
    const auth = this.plugin.integrationCredentials(this.id);
    const { duties, velocity, reviews, absences } = INTEGRATIONS[this.id];
    if (!auth || (!duties && !velocity && !reviews && !absences)) return;
    this.checkButton?.setDisabled(true);
    this.setStatus("Проверяю…", false);
    try {
      if (duties) {
        const schedules = await duties.listSchedules(auth);
        this.setStatus(`Подключено. Расписаний дежурств: ${schedules.length}.`, false);
      } else if (velocity) {
        const boards = await velocity.listBoards(auth);
        const scrum = boards.filter((board) => board.type === "scrum").length;
        this.setStatus(`Подключено. Досок: ${boards.length}, из них scrum: ${scrum}.`, false);
      } else if (reviews) {
        const login = await reviews.whoAmI(auth);
        this.setStatus(`Подключено как ${login}.`, false);
      } else if (absences) {
        const name = await absences.whoAmI(auth);
        this.setStatus(`Подключено как ${name}.`, false);
      }
    } catch (error) {
      this.setStatus(error instanceof Error ? error.message : String(error), true);
    } finally {
      this.checkButton?.setDisabled(false);
    }
  }
}
