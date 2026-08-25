import { sanitizeStreamsViewState, StreamsViewState } from "@/streamsView";

/**
 * Prefix marking a persisted streams-view id. Kept distinctive so the ids are
 * greppable across the vault and recognizable in `data.json` when pruning entries
 * of blocks that no longer exist.
 */
export const STREAM_VIEW_ID_PREFIX = "axp-";

/**
 * Reserved {@link StreamsViewStore} key for the left-sidebar projects panel. Unlike a
 * code block, the panel has no source text to stamp an id into, so it uses a fixed
 * key; the suffix is shorter than the 8 characters {@link generateStreamViewId}
 * always produces, so it can never collide with a block's id. A future "prune ids of
 * blocks that no longer exist" routine must keep this one.
 */
export const PANEL_STREAM_VIEW_ID = "axp-panel";

/**
 * Generates a stable id for a streams block — `{@link STREAM_VIEW_ID_PREFIX}` + 8
 * base36 chars drawn from the platform CSPRNG. The ~2.8·10¹² space makes collisions
 * implausible at vault scale, while staying short enough not to clutter the block
 * body. Written once into the block's `id:` key, then used as the `data.json` key.
 */
export function generateStreamViewId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (const byte of bytes) suffix += (byte % 36).toString(36);
  return STREAM_VIEW_ID_PREFIX + suffix;
}

/**
 * Persistence port for a block's {@link StreamsViewState}, keyed by its block id.
 * The plugin backs this with `data.json`; the block stays oblivious to storage and
 * to write batching.
 */
export interface StreamsViewStore {
  /** Returns a fresh copy of the saved state for `id`, or `null` if none is stored. */
  load(id: string): StreamsViewState | null;
  /** Persists `state` under `id`. The implementation may debounce the actual write. */
  save(id: string, state: StreamsViewState): void;
}

/**
 * Coerces the raw `streamViews` blob from `data.json` into a map of validated view
 * states — each entry is run through {@link sanitizeStreamsViewState}, so a partial
 * or hand-edited file loads cleanly instead of throwing.
 */
export function sanitizeStoredStreamViews(raw: unknown): Record<string, StreamsViewState> {
  const out: Record<string, StreamsViewState> = {};
  if (raw && typeof raw === "object") {
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      out[id] = sanitizeStreamsViewState(value);
    }
  }
  return out;
}
