import { App, TFile } from "obsidian";
import { ProjectsRepository } from "@/repository";
import { StreamLogGroup } from "@/StreamsLogsView";
import { filterLogEntriesByPeriod, StreamRow } from "@/streamsView";
import { parseSubstreamMirror } from "@/substreamLog";

/**
 * Pairs each row with its stream note's change-log entries, keeping only the
 * entries inside the inclusive `[from, to]` log period (empty bound = open) — the
 * authoritative "logs made in this window" selection.
 *
 * Lives apart from {@link StreamsLogsView} on purpose: that module is a pure
 * renderer with no `App` dependency, while the entries are read from disk (they
 * are not in the metadata cache). Shared by the streams widget and the project
 * report view.
 *
 * A parent's copies of its substreams' entries (see `substreamLog.ts`) are left out
 * when that substream is among `rows`: its own group already lists them.
 */
export async function collectStreamLogGroups(
  app: App,
  repository: ProjectsRepository,
  rows: StreamRow[],
  from: string,
  to: string,
): Promise<StreamLogGroup[]> {
  const groups: StreamLogGroup[] = [];
  const parentOf = new Map(rows.map((row) => [row.path, row.parent]));
  const isListedCopy = (text: string, row: StreamRow): boolean => {
    const copy = parseSubstreamMirror(text);
    if (!copy) return false;
    const child = app.metadataCache.getFirstLinkpathDest(copy.linkpath, row.path);
    return child !== null && parentOf.get(child.path) === row.path;
  };
  for (const row of rows) {
    const file = app.vault.getAbstractFileByPath(row.path);
    const entries = file instanceof TFile ? await repository.readLogEntries(file) : [];
    const own = entries.filter((entry) => !isListedCopy(entry.text, row));
    groups.push({ row, entries: filterLogEntriesByPeriod(own, from, to) });
  }
  return groups;
}
