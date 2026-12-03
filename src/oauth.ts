import { requestUrl } from "obsidian";
import type { IncomingMessage, Server, ServerResponse } from "http";
import { asObject, asText } from "@/apiJson";

/**
 * Signing in to a service through OAuth 2.1 in the browser, for the people who cannot
 * make an API key (Rootly: the same sign-in its MCP server uses). A public client — no
 * secret — registered on the fly (RFC 7591) for a loopback redirect on a free port
 * (RFC 8252), the code exchanged with PKCE (S256). Desktop only: the redirect is caught
 * by a one-shot HTTP server on `127.0.0.1`.
 */

/** A service's OAuth endpoints and what to ask for. */
export interface OAuthServer {
  /** The service's name, in errors. */
  service: string;
  registerUrl: string;
  authorizeUrl: string;
  tokenUrl: string;
  /** Space-separated scopes. */
  scope: string;
  /**
   * The resource the token is for (RFC 8707), sent with the authorization and token
   * requests — an MCP server's address, for an authorization server that asks for it.
   */
  resource?: string;
}

/** The tokens of a signed-in account, as the secret storage keeps them (as JSON). */
export interface OAuthTokens {
  accessToken: string;
  refreshToken?: string;
  /** When the access token expires, epoch ms; absent when the service did not say. */
  expiresAt?: number;
}

/** What a sign-in yields: the client it registered and the account's tokens. */
export interface OAuthGrant {
  clientId: string;
  tokens: OAuthTokens;
}

/** How long the browser's answer is waited for, ms. */
const SIGN_IN_TIMEOUT = 5 * 60_000;

/** The path the browser is sent back to. */
const CALLBACK_PATH = "/callback";

/** How long before its expiry an access token counts as expired, ms. */
const EXPIRY_MARGIN = 60_000;

function base64Url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function codeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/** POSTs a form (or JSON) to the service and reads its JSON, an OAuth error as `Error`. */
async function post(
  server: OAuthServer,
  url: string,
  body: Record<string, string> | Record<string, unknown>,
  json: boolean,
): Promise<Record<string, unknown>> {
  const response = await requestUrl({
    url,
    method: "POST",
    contentType: json ? "application/json" : "application/x-www-form-urlencoded",
    headers: { Accept: "application/json" },
    body: json
      ? JSON.stringify(body)
      : new URLSearchParams(body as Record<string, string>).toString(),
    throw: false,
  });
  let answer: Record<string, unknown> | undefined;
  try {
    answer = asObject(response.json);
  } catch {
    answer = undefined;
  }
  if (response.status >= 400 || !answer) {
    const detail = asText(answer?.error_description) ?? asText(answer?.error);
    throw new Error(`${server.service}: HTTP ${response.status}${detail ? ` — ${detail}` : ""}`);
  }
  return answer;
}

/** The tokens of a token endpoint's answer; the old refresh token kept when none is sent. */
function readTokens(
  server: OAuthServer,
  answer: Record<string, unknown>,
  refresh?: string,
): OAuthTokens {
  const accessToken = asText(answer.access_token);
  if (!accessToken) throw new Error(`${server.service}: в ответе нет токена`);
  const expiresIn = Number(answer.expires_in);
  return {
    accessToken,
    refreshToken: asText(answer.refresh_token) ?? refresh,
    expiresAt:
      Number.isFinite(expiresIn) && expiresIn > 0 ? Date.now() + expiresIn * 1000 : undefined,
  };
}

/** The page the browser shows once it is sent back; `text` may carry the service's error, so it is escaped. */
function callbackPage(res: ServerResponse, status: number, text: string): void {
  const escaped = text.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(
    `<!doctype html><meta charset="utf-8"><title>Axonite Projects</title>` +
      `<body style="font:16px system-ui;margin:3em;text-align:center">${escaped}</body>`,
  );
}

/** Starts the one-shot server on a free loopback port. */
function listen(handle: (req: IncomingMessage, res: ServerResponse) => void): Promise<Server> {
  // Node's `http` exists only in the desktop app; required here so mobile never loads it.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const http = require("http") as typeof import("http");
  const server = http.createServer(handle);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}

/**
 * Signs in in the browser: registers a client for this run's redirect, opens the
 * service's consent page and waits for the browser to come back with the code (at most
 * `SIGN_IN_TIMEOUT`, or until `signal` aborts), then exchanges it for the tokens.
 */
export async function signInWithBrowser(
  server: OAuthServer,
  signal?: AbortSignal,
): Promise<OAuthGrant> {
  const state = randomToken();
  const verifier = randomToken();
  let settle: (result: { code?: string; error?: string }) => void = () => undefined;
  const answered = new Promise<{ code?: string; error?: string }>((resolve) => (settle = resolve));

  const http = await listen((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "GET" || url.pathname !== CALLBACK_PATH) {
      res.writeHead(404).end();
      return;
    }
    if (url.searchParams.get("state") !== state) {
      callbackPage(res, 400, "Ответ не от этого входа. Начните вход в Obsidian заново.");
      return;
    }
    const code = url.searchParams.get("code") ?? undefined;
    const error =
      url.searchParams.get("error_description") ?? url.searchParams.get("error") ?? undefined;
    callbackPage(
      res,
      code ? 200 : 400,
      code
        ? "Вход выполнен — вкладку можно закрыть и вернуться в Obsidian."
        : `Вход не выполнен: ${error ?? "нет кода"}.`,
    );
    settle({ code, error: code ? undefined : (error ?? "нет кода") });
  });

  const timer = window.setTimeout(
    () => settle({ error: "браузер не ответил вовремя" }),
    SIGN_IN_TIMEOUT,
  );
  const onAbort = (): void => settle({ error: "вход отменён" });
  signal?.addEventListener("abort", onAbort);
  try {
    const address = http.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
    const client = await post(
      server,
      server.registerUrl,
      {
        client_name: "Axonite Projects (Obsidian)",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: server.scope,
      },
      true,
    );
    const clientId = asText(client.client_id);
    if (!clientId) throw new Error(`${server.service}: регистрация клиента не вернула client_id`);

    const authorize = new URL(server.authorizeUrl);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: server.scope,
      state,
      code_challenge: await codeChallenge(verifier),
      code_challenge_method: "S256",
      ...(server.resource ? { resource: server.resource } : {}),
    }).toString();
    if (signal?.aborted) throw new Error("вход отменён");
    window.open(authorize.toString());

    const { code, error } = await answered;
    if (!code) throw new Error(`${server.service}: ${error ?? "вход не выполнен"}`);
    const tokens = readTokens(
      server,
      await post(
        server,
        server.tokenUrl,
        {
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: verifier,
          ...(server.resource ? { resource: server.resource } : {}),
        },
        false,
      ),
    );
    return { clientId, tokens };
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    http.close();
    http.closeAllConnections?.();
  }
}

/** Whether the access token is (about to be) expired. */
export function tokensExpired(tokens: OAuthTokens): boolean {
  return tokens.expiresAt !== undefined && tokens.expiresAt - EXPIRY_MARGIN <= Date.now();
}

/** A fresh access token for the refresh token; throws when the service refuses it. */
export async function refreshTokens(
  server: OAuthServer,
  clientId: string,
  tokens: OAuthTokens,
): Promise<OAuthTokens> {
  if (!tokens.refreshToken) throw new Error(`${server.service}: сессия истекла — войдите снова`);
  const answer = await post(
    server,
    server.tokenUrl,
    {
      grant_type: "refresh_token",
      refresh_token: tokens.refreshToken,
      client_id: clientId,
      ...(server.resource ? { resource: server.resource } : {}),
    },
    false,
  );
  return readTokens(server, answer, tokens.refreshToken);
}

/** The tokens kept as JSON in the secret storage; `null` for anything else. */
export function parseTokens(raw: string | null): OAuthTokens | null {
  if (!raw) return null;
  try {
    const value = asObject(JSON.parse(raw));
    const accessToken = asText(value?.accessToken);
    if (!value || !accessToken) return null;
    return {
      accessToken,
      refreshToken: asText(value.refreshToken),
      expiresAt: typeof value.expiresAt === "number" ? value.expiresAt : undefined,
    };
  } catch {
    return null;
  }
}
