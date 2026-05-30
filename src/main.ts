import { Plugin } from "obsidian";
import { AxoniteProjectsSettings, DEFAULT_SETTINGS } from "@/settings";

export default class AxoniteProjectsPlugin extends Plugin {
  settings: AxoniteProjectsSettings = { ...DEFAULT_SETTINGS };

  async onload(): Promise<void> {
    await this.loadSettings();
    // Feature registration (side-panel view, commands, ribbon) is added per docs/tasks.md.
  }

  async onunload(): Promise<void> {
    // Cleanup hooks will be added alongside the features that need them.
  }

  async loadSettings(): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS, ...(await this.loadData()) };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
