import { requestUrl } from "obsidian";
import { asArray, asObject, asText, header, Json } from "@/apiJson";

/**
 * A minimal client of a remote MCP server (Streamable HTTP), for the services whose only
 * door for a person without an API key is their MCP server (HiBob): the sign-in's token
 * is the MCP server's own, so the service's REST API does not take it, and its data is
 * read by calling the server's tools. One session per `McpSession` — `initialize`, then
 * `tools/call` with the session's id; an answer may come as JSON or as an SSE stream,
 * whose `data:` lines carry the JSON-RPC message.
 */

const PROTOCOL_VERSION = "2025-06-18";

/** How many times a call refused for its rate (HTTP 429) is tried again. */
const RATE_LIMIT_RETRIES = 3;

/** The longest wait before such a retry, ms. */
const RATE_LIMIT_MAX_WAIT = 30_000;

export class McpSession {
  private sessionId: string | undefined;
  private initialized: Promise<void> | null = null;
  private nextId = 1;

  constructor(
    /** The service's name, in errors. */
    private readonly service: string,
    private readonly url: string,
    private readonly token: () => Promise<string>,
  ) {}

  /**
   * Calls the tool `name` and returns its result's JSON: the structured content when the
   * server gives one, else its first text block read as JSON (a text that is not JSON
   * comes back as a string). A tool's own error (`isError`) throws with its text.
   */
  async callTool(name: string, args: Json): Promise<unknown> {
    await this.initialize();
    const result = asObject(await this.request("tools/call", { name, arguments: args }));
    const text = asArray(result?.content)
      .map((block) => asObject(block))
      .find((block) => block?.type === "text")?.text;
    if (result?.isError === true) {
      throw new Error(
        `${this.service}: ${asText(text)?.slice(0, 300) ?? `инструмент ${name} не сработал`}`,
      );
    }
    if (result?.structuredContent !== undefined) return result.structuredContent;
    if (typeof text !== "string") return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }

  private initialize(): Promise<void> {
    this.initialized ??= (async () => {
      await this.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "axonite-projects", version: "1" },
      });
      await this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    })().catch((error: unknown) => {
      this.initialized = null;
      throw error;
    });
    return this.initialized;
  }

  /** A JSON-RPC request; its `result`, its `error` thrown. */
  private async request(method: string, params: Json): Promise<unknown> {
    const id = this.nextId++;
    const message = await this.send({ jsonrpc: "2.0", id, method, params });
    const error = asObject(message?.error);
    if (error) {
      throw new Error(`${this.service}: ${asText(error.message) ?? `ошибка ${method}`}`);
    }
    return message?.result;
  }

  /** POSTs one message; the answer's JSON-RPC message, `undefined` for a notification's. */
  private async send(body: Json): Promise<Json | undefined> {
    for (let attempt = 0; ; attempt++) {
      const response = await requestUrl({
        url: this.url,
        method: "POST",
        contentType: "application/json",
        headers: {
          Authorization: `Bearer ${await this.token()}`,
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": PROTOCOL_VERSION,
          ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}),
        },
        body: JSON.stringify(body),
        throw: false,
      });
      if (response.status === 429 && attempt < RATE_LIMIT_RETRIES) {
        await wait(retryDelay(response.headers, attempt));
        continue;
      }
      this.sessionId = header(response.headers, "mcp-session-id") ?? this.sessionId;
      let text: string;
      try {
        text = response.text;
      } catch {
        text = "";
      }
      if (response.status >= 400) {
        let detail: string | undefined;
        try {
          const json = asObject(JSON.parse(text));
          detail = asText(json?.detail) ?? asText(json?.message) ?? asText(json?.error);
        } catch {
          detail = asText(text)?.slice(0, 200);
        }
        const signIn = response.status === 401 ? " — войдите снова" : "";
        throw new Error(
          `${this.service}: HTTP ${response.status}${detail ? ` — ${detail}` : signIn}`,
        );
      }
      if (body.id === undefined) return undefined;
      return readMessage(text, body.id);
    }
  }
}

/** The JSON-RPC answer to `id` in a JSON body or an SSE stream's `data:` lines. */
function readMessage(text: string, id: unknown): Json | undefined {
  const parse = (chunk: string): Json | undefined => {
    try {
      return asObject(JSON.parse(chunk));
    } catch {
      return undefined;
    }
  };
  const whole = parse(text);
  if (whole) return whole;
  // An SSE stream: events split by a blank line, each event's `data:` lines joined.
  let found: Json | undefined;
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    const message = data ? parse(data) : undefined;
    if (message && message.id === id) found = message;
  }
  return found;
}

/** How long to wait before retrying a 429: `Retry-After`, else `X-RateLimit-Reset` (epoch s), else 1, 2, 4 s. */
function retryDelay(headers: Record<string, string>, attempt: number): number {
  const after = Number(header(headers, "retry-after"));
  if (Number.isFinite(after) && after > 0) return Math.min(after * 1000, RATE_LIMIT_MAX_WAIT);
  const reset = Number(header(headers, "x-ratelimit-reset"));
  if (Number.isFinite(reset) && reset > 0) {
    const until = reset * 1000 - Date.now();
    if (until > 0) return Math.min(until + 500, RATE_LIMIT_MAX_WAIT);
  }
  return 1000 * 2 ** attempt;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}
