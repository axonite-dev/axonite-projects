import { App, ButtonComponent, DropdownComponent, Modal, Setting } from "obsidian";
import { STREAM_STATUS_LABELS, STREAM_STATUSES, StreamStatus } from "@/settings";

/**
 * Prompts for a new stream status, with the current one preselected, and
 * applies it via `onSubmit`. Statuses are listed in workflow order with their
 * Russian labels.
 */
export class ChangeStreamStatusModal extends Modal {
  private readonly current: StreamStatus;
  private readonly onSubmit: (status: StreamStatus) => Promise<boolean>;

  private dropdown!: DropdownComponent;
  private applyButton!: ButtonComponent;
  private submitting = false;

  constructor(
    app: App,
    current: StreamStatus,
    onSubmit: (status: StreamStatus) => Promise<boolean>,
  ) {
    super(app);
    this.current = current;
    this.onSubmit = onSubmit;
  }

  onOpen(): void {
    const { contentEl } = this;
    this.setTitle("Статус стрима");

    new Setting(contentEl).setName("Статус").addDropdown((dropdown) => {
      this.dropdown = dropdown;
      for (const status of STREAM_STATUSES) {
        dropdown.addOption(status, STREAM_STATUS_LABELS[status]);
      }
      dropdown.setValue(this.current);
    });

    new Setting(contentEl).addButton((button) => {
      this.applyButton = button;
      button
        .setButtonText("Применить")
        .setCta()
        .onClick(() => void this.submit());
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private selectedStatus(): StreamStatus {
    return this.dropdown.getValue() as StreamStatus;
  }

  private async submit(): Promise<void> {
    if (this.submitting) return;
    const status = this.selectedStatus();
    if (status === this.current) {
      this.close();
      return;
    }

    this.submitting = true;
    this.applyButton.setDisabled(true);
    try {
      if (await this.onSubmit(status)) {
        this.close();
      }
    } finally {
      this.submitting = false;
      this.applyButton.setDisabled(false);
    }
  }
}
