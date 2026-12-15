import { requestUrl, type RequestUrlParam, type RequestUrlResponse } from "obsidian";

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

/** How many times a request refused for its rate (HTTP 429) is tried again. */
const RATE_LIMIT_RETRIES = 3;

/** The longest wait before such a retry, ms. */
const RATE_LIMIT_MAX_WAIT = 10_000;

/** A response header by name, whatever the case the runtime gives it in. */
export function header(headers: Record<string, string>, name: string): string | undefined {
  const key = Object.keys(headers).find((each) => each.toLowerCase() === name);
  return key === undefined ? undefined : headers[key];
}

/** A response's body as text, when it has one (a refusal that is not JSON, say). */
function responseText(response: RequestUrlResponse): string | undefined {
  try {
    return asText(response.text);
  } catch {
    return undefined;
  }
}

/**
 * Sends the request and returns its JSON body. A request refused for its rate (429) is
 * tried again after the `Retry-After` the service asks for (else 1, 2, 4 s). A failed
 * request throws an `Error` reading `<service>: HTTP <status> — <the API's own message>`;
 * a body that is not JSON reads as `undefined`.
 */
async function requestJson(service: string, params: RequestUrlParam): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    const response = await requestUrl({ ...params, throw: false });
    if (response.status === 429 && attempt < RATE_LIMIT_RETRIES) {
      const asked = Number(header(response.headers, "retry-after"));
      const wait = Number.isFinite(asked) && asked > 0 ? asked * 1000 : 1000 * 2 ** attempt;
      await new Promise((resolve) =>
        window.setTimeout(resolve, Math.min(wait, RATE_LIMIT_MAX_WAIT)),
      );
      continue;
    }
    let body: unknown;
    try {
      body = response.json;
    } catch {
      body = undefined;
    }
    if (response.status >= 400) {
      const json = asObject(body);
      const error = asObject(asArray(json?.errors)[0]);
      const detail =
        asText(json?.message) ??
        asText(json?.error) ??
        asText(asArray(json?.errorMessages)[0]) ??
        asText(error?.detail) ??
        asText(error?.title) ??
        // Jira's refusal of a field: `errors: { summary: "…" }`.
        asText(Object.values(asObject(json?.errors) ?? {})[0]) ??
        (json ? undefined : responseText(response)?.slice(0, 200));
      throw new Error(`${service}: HTTP ${response.status}${detail ? ` — ${detail}` : ""}`);
    }
    return body;
  }
}

/** GETs `url` and returns its JSON body — see {@link requestJson}. */
export function getJson(
  service: string,
  url: string,
  headers: Record<string, string>,
): Promise<unknown> {
  return requestJson(service, { url, headers });
}

/** POSTs `body` as JSON to `url` and returns the JSON answer — see {@link requestJson}. */
export function postJson(
  service: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<unknown> {
  return requestJson(service, {
    url,
    method: "POST",
    // Obsidian sends its own content type unless told in `contentType` (a header is not enough).
    contentType: "application/json",
    headers,
    body: JSON.stringify(body),
  });
}

/** PUTs `body` as JSON to `url` and returns the JSON answer (none — `undefined`) — see {@link requestJson}. */
export function putJson(
  service: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<unknown> {
  return requestJson(service, {
    url,
    method: "PUT",
    contentType: "application/json",
    headers,
    body: JSON.stringify(body),
  });
}

/** DELETEs `url` — see {@link requestJson}. */
export function deleteJson(
  service: string,
  url: string,
  headers: Record<string, string>,
): Promise<unknown> {
  return requestJson(service, { url, method: "DELETE", headers });
}

/**
 * `run` over `items` with at most `limit` calls under way at once; the results in the
 * items' order. The first failure rejects, as `Promise.all` does.
 */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
