import { requestUrl } from "obsidian";

/**
 * Small helpers the integrations share to read the JSON of an external API defensively:
 * nothing in a response is trusted to have the documented shape.
 */

export type Json = Record<string, unknown>;

export function asObject(value: unknown): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asText(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * GETs `url` and returns its JSON body. A failed request throws an `Error` reading
 * `<service>: HTTP <status> — <the API's own message>`; a body that is not JSON reads
 * as `undefined`.
 */
export async function getJson(
  service: string,
  url: string,
  headers: Record<string, string>,
): Promise<unknown> {
  const response = await requestUrl({ url, headers, throw: false });
  let body: unknown;
  try {
    body = response.json;
  } catch {
    body = undefined;
  }
  if (response.status >= 400) {
    const json = asObject(body);
    const error = asObject(asArray(json?.errors)[0]);
    const detail = asText(json?.message) ?? asText(error?.detail) ?? asText(error?.title);
    throw new Error(`${service}: HTTP ${response.status}${detail ? ` — ${detail}` : ""}`);
  }
  return body;
}
