import type { IncomingMessage, Server, ServerResponse } from "http";

/**
 * A minimal MCP server over Streamable HTTP (Задача 24): one `POST /mcp` endpoint that
 * answers JSON-RPC with plain JSON — no SSE stream, no sessions, which the transport
 * allows. Bound to `127.0.0.1` only, so only programs of this computer reach it — and
 * those can change the vault's files anyway, so there is no token. What it does keep
 * out is the browser: a `Host` other than the loopback (DNS rebinding) and any `Origin`
 * but the loopback's — `null` too, a sandboxed page's — are refused. Knows nothing of
 * the plugin: the tools are handed in.
 */

/** Protocol revisions the server speaks; the client's is echoed when known, else the first. */
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/** The largest request body read, bytes. */
const MAX_BODY = 4 * 1024 * 1024;

/** The endpoint's path. */
export const MCP_PATH = "/mcp";

/** A tool the server offers: its description for `tools/list` and its handler. */
export interface McpTool {
  name: string;
  title?: string;
  description: string;
  /** JSON Schema of the arguments (`type: "object"`). */
  inputSchema: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
  /** Runs the tool; the value is sent back as JSON text. A thrown error becomes `isError`. */
  run(args: Record<string, unknown>): Promise<unknown>;
}

export interface McpServerOptions {
  port: number;
  name: string;
  title: string;
  version: string;
  /** How to use the server, sent to the client on `initialize`. */
  instructions: string;
  tools: readonly McpTool[];
}

interface JsonRpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

type JsonRpcId = string | number | null;

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** `true` for `localhost`, `127.0.0.1` or `[::1]`, with or without a port. */
export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
  return ["localhost", "127.0.0.1", "[::1]"].includes(name.toLowerCase());
}

export class McpHttpServer {
  private server: Server | null = null;

  constructor(private readonly options: McpServerOptions) {}

  /** Starts listening on `127.0.0.1:<port>`; rejects when the port cannot be taken. */
  start(): Promise<void> {
    // Node's `http` exists only in the desktop app; required here so mobile never loads it.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const http = require("http") as typeof import("http");
    const server = http.createServer((req, res) => void this.handle(req, res));
    this.server = server;
    return new Promise((resolve, reject) => {
      const onError = (error: Error): void => {
        this.server = null;
        reject(error);
      };
      server.once("error", onError);
      server.listen(this.options.port, "127.0.0.1", () => {
        server.off("error", onError);
        server.on("error", (error) => console.error("[axonite-projects] MCP server", error));
        resolve();
      });
    });
  }

  /** Stops listening and drops the open connections. */
  stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return Promise.resolve();
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const path = (req.url ?? "/").split("?")[0];
      if (path !== MCP_PATH) return this.sendJson(res, 404, { error: "Not found" });
      if (!isLoopbackHost(req.headers.host)) {
        return this.sendJson(res, 403, { error: "Forbidden host" });
      }
      // Agents send no `Origin`; a browser always does on a cross-site request.
      const origin = req.headers.origin;
      if (origin !== undefined && !isLoopbackHost(hostOf(origin))) {
        return this.sendJson(res, 403, { error: "Forbidden origin" });
      }
      if (req.method !== "POST") {
        res.setHeader("Allow", "POST");
        return this.sendJson(res, 405, { error: "Method not allowed" });
      }

      let body: unknown;
      try {
        body = JSON.parse(await readBody(req));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return this.sendJson(res, 400, rpcError(null, -32700, `Parse error: ${message}`));
      }

      const batch = Array.isArray(body);
      const messages = (batch ? body : [body]) as JsonRpcMessage[];
      const replies: unknown[] = [];
      for (const message of messages) {
        const reply = await this.dispatch(message);
        if (reply !== null) replies.push(reply);
      }
      if (replies.length === 0) {
        res.statusCode = 202;
        res.end();
        return;
      }
      this.sendJson(res, 200, batch ? replies : replies[0]);
    } catch (error) {
      console.error("[axonite-projects] MCP request failed", error);
      if (!res.headersSent) this.sendJson(res, 500, rpcError(null, -32603, "Internal error"));
      else res.end();
    }
  }

  /** Answers one JSON-RPC message; `null` for a notification or a response (no reply). */
  private async dispatch(message: JsonRpcMessage): Promise<unknown> {
    if (typeof message !== "object" || message === null || typeof message.method !== "string") {
      // A response from the client (we send no requests) or garbage without an id.
      return message && "id" in message && !("result" in message || "error" in message)
        ? rpcError(asId(message.id), -32600, "Invalid request")
        : null;
    }
    const isNotification = !("id" in message);
    const id = asId(message.id);
    try {
      const result = await this.call(message.method, asObject(message.params));
      return isNotification ? null : { jsonrpc: "2.0", id, result };
    } catch (error) {
      if (isNotification) return null;
      if (error instanceof RpcError) return rpcError(id, error.code, error.message);
      return rpcError(id, -32603, error instanceof Error ? error.message : String(error));
    }
  }

  private async call(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "initialize": {
        const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        return {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: {
            name: this.options.name,
            title: this.options.title,
            version: this.options.version,
          },
          instructions: this.options.instructions,
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return {
          tools: this.options.tools.map((tool) => ({
            name: tool.name,
            ...(tool.title ? { title: tool.title } : {}),
            description: tool.description,
            inputSchema: tool.inputSchema,
            ...(tool.annotations ? { annotations: tool.annotations } : {}),
          })),
        };
      case "tools/call": {
        const tool = this.options.tools.find((candidate) => candidate.name === params.name);
        if (!tool) throw new RpcError(-32602, `Unknown tool: ${String(params.name)}`);
        try {
          const value = await tool.run(asObject(params.arguments));
          return { content: [{ type: "text", text: JSON.stringify(value) }] };
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error);
          return { content: [{ type: "text", text }], isError: true };
        }
      }
      default:
        if (method.startsWith("notifications/")) return {};
        throw new RpcError(-32601, `Method not found: ${method}`);
    }
  }

  private sendJson(res: ServerResponse, status: number, value: unknown): void {
    const body = JSON.stringify(value);
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(body);
  }
}

function rpcError(id: JsonRpcId, code: number, message: string): unknown {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function asId(value: unknown): JsonRpcId {
  return typeof value === "string" || typeof value === "number" ? value : null;
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function hostOf(origin: string): string | undefined {
  try {
    return new URL(origin).host;
  } catch {
    return undefined;
  }
}

/** The request's body as text, refusing more than {@link MAX_BODY} bytes. */
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
