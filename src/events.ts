import { EventRef, Events } from "obsidian";
import { LogEntry, StreamRef } from "@/model";

/** Operation kind carried by a {@link LogEntryEvent}. */
export type LogEntryOp = "add" | "update" | "delete";

/**
 * Payload of the `axonite-projects:log-entry` event (Task 8): a self-contained
 * record of a change-log mutation on a stream note. It carries enough context —
 * the stream identity and the entry itself — for a subscriber to act without
 * re-reading the note. See `docs/log-events-api.md` for the full contract.
 */
export interface LogEntryEvent {
  /** What happened to the entry. */
  op: LogEntryOp;
  /** The stream note the entry belongs to. */
  stream: StreamRef;
  /** The entry after the operation (for `delete`, the removed entry). */
  entry: LogEntry;
  /** The entry's previous value — present only for `update`. */
  previous?: LogEntry;
}

/** Name of the event fired on every change-log mutation. */
export const LOG_ENTRY_EVENT = "axonite-projects:log-entry";

/**
 * The plugin's public event bus (an Obsidian {@link Events}). Other plugins can
 * reach it via `app.plugins.getPlugin("axonite-projects")?.events` and subscribe
 * with {@link onLogEntry} (or the raw `on(LOG_ENTRY_EVENT, …)`).
 */
export class AxoniteProjectsEvents extends Events {
  /** Subscribes to change-log mutations. Returns an `EventRef` for `offref`. */
  onLogEntry(callback: (event: LogEntryEvent) => void): EventRef {
    return this.on(LOG_ENTRY_EVENT, (event) => callback(event as LogEntryEvent));
  }

  /** Fires a change-log mutation event. Used internally by the plugin. */
  emitLogEntry(event: LogEntryEvent): void {
    this.trigger(LOG_ENTRY_EVENT, event);
  }
}
