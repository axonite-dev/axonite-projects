import { parseStreamLogEvent } from "@/StreamLogEventIcon";

/**
 * A parent stream's change log carries a copy of every entry of its substreams: the
 * same timestamp and text, with a link to the substream inserted right after the
 * event emoji (so the copy keeps its icon) — `📅 [[Child|Title]]: Сроки изменены: …`.
 * These helpers write and recognize that form; the copying itself is
 * `ProjectsRepository.mirrorSubstreamLog`.
 */

/** The opening `[[linkpath|alias]]: ` of a copied entry's text (after the event emoji). */
const MIRROR_PREFIX = /^\[\[([^\]|]+)(?:\|[^\]]*)?\]\]: /;

/** Splits off a leading event emoji: the marker (or `null`) and the rest of the text. */
function splitMarker(text: string): { marker: string | null; rest: string } {
  const parsed = parseStreamLogEvent(text);
  return parsed ? { marker: parsed.marker, rest: parsed.text } : { marker: null, rest: text };
}

/** The text of the parent's copy of a substream entry `text`, `link` naming the substream. */
export function substreamMirrorText(link: string, text: string): string {
  const { marker, rest } = splitMarker(text.trim());
  return marker === null ? `${link}: ${rest}` : `${marker} ${link}: ${rest}`;
}

/**
 * Recognizes a copied substream entry: the linkpath of the substream it names, and
 * a key comparable with {@link substreamEntryKey} of the original. `null` for any
 * other entry.
 */
export function parseSubstreamMirror(text: string): { linkpath: string; key: string } | null {
  const { marker, rest } = splitMarker(text.trim());
  const match = MIRROR_PREFIX.exec(rest);
  if (!match) return null;
  return { linkpath: match[1], key: entryKey(marker, rest.slice(match[0].length)) };
}

/** The key of a substream's own entry `text`, matching {@link parseSubstreamMirror} of its copy. */
export function substreamEntryKey(text: string): string {
  const { marker, rest } = splitMarker(text.trim());
  return entryKey(marker, rest);
}

function entryKey(marker: string | null, rest: string): string {
  return `${marker ?? ""}\u0000${rest.trim()}`;
}
