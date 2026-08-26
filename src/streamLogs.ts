import { App, TFile } from "obsidian";
import { ProjectsRepository } from "@/repository";
import { StreamLogGroup } from "@/StreamsLogsView";
import { filterLogEntriesByPeriod, StreamRow } from "@/streamsView";

/**
 * Pairs each row with its stream note's change-log entries, keeping only the
 * entries inside the inclusive `[from, to]` log period (empty bound = open) — the
 * authoritative "logs made in this window" selection.
 *
 * Lives apart from {@link StreamsLogsView} on purpose: that module is a pure
 * renderer with no `App` dependency, while the entries are read from disk (they
 * are not in the metadata cache). Shared by the streams widget and the project
 * report view.
 */
export async function collectStreamLogGroups(
  app: App,
  repository: ProjectsRepository,
  rows: StreamRow[],
  from: string,
  to: string,
): Promise<StreamLogGroup[]> {
  const groups: StreamLogGroup[] = [];
  for (const row of rows) {
    const file = app.vault.getAbstractFileByPath(row.path);
    const entries = file instanceof TFile ? await repository.readLogEntries(file) : [];
    groups.push({ row, entries: filterLogEntriesByPeriod(entries, from, to) });
  }
  return groups;
}
