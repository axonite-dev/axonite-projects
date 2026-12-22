import type { IntegrationLogo } from "@/integrations";

/**
 * The agents the settings tab connects to the plugin's MCP server (Задача 24) by itself,
 * each in its own way: Claude Code and Codex through their command-line tools
 * (`mcp get|add|remove`), OpenCode and DeepSeek Harness — which have no such commands —
 * by editing their user-level config files. Each row shows whether the agent knows the
 * server at its current address ({@link checkAgent}) and connects, reconnects or
 * disconnects it ({@link connectAgent}, {@link disconnectAgent}).
 *
 * Obsidian started from the Dock does not have the user's `PATH`, so the tools are found
 * on the login shell's one ({@link shellPath}) and run directly, without a shell. Not on
 * Windows (another shell, other paths) — the buttons are disabled there.
 */

/** The server's name in the agents' configs. */
export const MCP_SERVER_NAME = "axonite-projects";

export const MCP_AGENT_IDS = ["claude-code", "codex", "opencode", "deepseek"] as const;

export type McpAgentId = (typeof MCP_AGENT_IDS)[number];

/**
 * Where an agent's registration points: an address, another kind of server under our
 * name (named in parentheses), or a problem said in full.
 */
type Registration = { url: string } | { other: string } | { message: string };

export interface McpAgent {
  title: string;
  /** Simple Icons' marks. */
  logo: IntegrationLogo;
  /** The button's tooltip when the agent is not found on this computer. */
  missing: string;
  /** Where the agent stands with the server at `url` (the platform already supported). */
  check(url: string): Promise<AgentStatus>;
  /** @throws {Error} with the reason when it fails. */
  connect(url: string): Promise<void>;
  /** @throws {Error} with the reason when it fails. */
  disconnect(): Promise<void>;
}

/** An agent registered through its command-line tool. */
interface CliSpec {
  title: string;
  logo: IntegrationLogo;
  /** The command-line tool. */
  binary: string;
  /** Registers the server at `url` (in the user's scope, so every folder sees it). */
  addArgs(url: string): string[];
  removeArgs: string[];
  getArgs: string[];
  /** Reads the `get` command's output. */
  readRegistration(stdout: string): Registration;
}

const CLI_SPECS: Record<"claude-code" | "codex", CliSpec> = {
  "claude-code": {
    title: "Claude Code",
    logo: {
      glyphs: [
        {
          d: "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z",
          fill: "#D97757",
        },
      ],
    },
    binary: "claude",
    addArgs: (url) => [
      "mcp",
      "add",
      "--transport",
      "http",
      "--scope",
      "user",
      MCP_SERVER_NAME,
      url,
    ],
    // Without a scope: from whichever scope holds it.
    removeArgs: ["mcp", "remove", MCP_SERVER_NAME],
    getArgs: ["mcp", "get", MCP_SERVER_NAME],
    readRegistration: (stdout) => {
      const type = /^\s*Type:\s*(\S+)/m.exec(stdout)?.[1];
      const url = /^\s*URL:\s*(\S+)/m.exec(stdout)?.[1];
      return type === "http" && url ? { url } : { other: type ?? "?" };
    },
  },
  codex: {
    title: "Codex",
    logo: {
      glyphs: [
        {
          d: "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z",
          fill: "currentColor",
        },
      ],
    },
    binary: "codex",
    addArgs: (url) => ["mcp", "add", MCP_SERVER_NAME, "--url", url],
    removeArgs: ["mcp", "remove", MCP_SERVER_NAME],
    getArgs: ["mcp", "get", MCP_SERVER_NAME, "--json"],
    readRegistration: (stdout) => {
      try {
        const transport = (JSON.parse(stdout) as { transport?: { type?: string; url?: string } })
          .transport;
        return transport?.type === "streamable_http" && transport.url
          ? { url: transport.url }
          : { other: transport?.type ?? "?" };
      } catch {
        return { other: "?" };
      }
    },
  },
};

/** Where an agent stands with the server. */
export type AgentStatus =
  /** Connecting from the settings does not work here (Windows). */
  | { kind: "unsupported" }
  /** The agent's tool is not on the `PATH`. */
  | { kind: "missing" }
  /** The agent does not know the server. */
  | { kind: "none" }
  /** It knows it, at the current address. */
  | { kind: "ok" }
  /** It knows something else under the server's name: another address, another transport. */
  | { kind: "stale"; message: string }
  /** Its tool failed. */
  | { kind: "error"; message: string };

/** `true` where the settings tab may run the agents' tools. */
export function agentsSupported(): boolean {
  return process.platform === "darwin" || process.platform === "linux";
}

// --- Running the tools -------------------------------------------------------------------

/** How long one run of a tool may take, ms. */
const RUN_TIMEOUT = 30_000;

/** How long reading the login shell's `PATH` may take, ms. */
const SHELL_TIMEOUT = 10_000;

/** Places the tools often live in, should the shell not say. */
const FALLBACK_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "~/.local/bin",
  "~/.bun/bin",
  "~/.opencode/bin",
];

let pathPromise: Promise<string> | null = null;

/**
 * The user's `PATH` as their interactive login shell sets it up — read once (a shell's
 * startup is slow), with the usual install places added should it fail.
 */
export function shellPath(): Promise<string> {
  pathPromise ??= readShellPath();
  return pathPromise;
}

async function readShellPath(): Promise<string> {
  const home = process.env.HOME ?? "";
  const fallback = [
    ...(process.env.PATH ?? "").split(":"),
    ...FALLBACK_DIRS.map((dir) => dir.replace(/^~/, home)),
  ];
  const marker = "__AXONITE_PATH__";
  const shell = process.env.SHELL || "/bin/zsh";
  const result = await run(shell, ["-ilc", `printf '${marker}%s${marker}' "$PATH"`], {
    timeout: SHELL_TIMEOUT,
  });
  const found = new RegExp(`${marker}(.*?)${marker}`).exec(result.stdout)?.[1];
  const dirs = [...(found ? found.split(":") : []), ...fallback].filter((dir) => dir.length > 0);
  return [...new Set(dirs)].join(":");
}

/** The full path of `binary` on the shell's `PATH`, or `null`. */
async function findBinary(binary: string): Promise<string | null> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const fs = require("fs") as typeof import("fs");
  for (const dir of (await shellPath()).split(":")) {
    const file = `${dir}/${binary}`;
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch {
      // Not here.
    }
  }
  return null;
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `file` with `args` (no shell), never rejecting: a failure is a non-zero `code`. */
function run(
  file: string,
  args: readonly string[],
  options: { timeout?: number; path?: string } = {},
): Promise<RunResult> {
  // Node's `child_process` exists only in the desktop app; required here so mobile never loads it.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { execFile } = require("child_process") as typeof import("child_process");
  return new Promise((resolve) => {
    execFile(
      file,
      [...args],
      {
        timeout: options.timeout ?? RUN_TIMEOUT,
        env: { ...process.env, ...(options.path ? { PATH: options.path } : {}) },
        maxBuffer: 4 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr || error?.message || "") });
      },
    );
  });
}

/** Runs the agent's tool; `null` when it is not installed. */
async function runAgent(agent: CliSpec, args: readonly string[]): Promise<RunResult | null> {
  const binary = await findBinary(agent.binary);
  if (binary === null) return null;
  return run(binary, args, { path: await shellPath() });
}

/** The tool's complaint in one line. */
function complaint(result: RunResult): string {
  const text = `${result.stderr}\n${result.stdout}`.trim();
  return (
    text
      .split("\n")
      .find((line) => line.trim().length > 0)
      ?.trim() ?? `код ${result.code}`
  );
}

/** `true` when the tool says it knows no server of that name. */
function notRegistered(result: RunResult): boolean {
  return /No MCP server named/i.test(`${result.stdout}\n${result.stderr}`);
}

// --- Agents run through their tools --------------------------------------------------------

/** The status a found registration gives against the server's `url`. */
function registrationStatus(title: string, registration: Registration, url: string): AgentStatus {
  if ("message" in registration) return { kind: "stale", message: registration.message };
  if ("other" in registration) {
    return {
      kind: "stale",
      message: `Под именем «${MCP_SERVER_NAME}» у ${title} записан другой сервер (${registration.other}). Переподключите.`,
    };
  }
  if (registration.url !== url) {
    return {
      kind: "stale",
      message: `${title} обращается к ${registration.url}, а сервер работает на ${url}. Переподключите.`,
    };
  }
  return { kind: "ok" };
}

function cliAgent(spec: CliSpec): McpAgent {
  const missing = `Не найдена команда ${spec.binary}.`;
  return {
    title: spec.title,
    logo: spec.logo,
    missing: `Не найдена команда ${spec.binary}`,
    async check(url) {
      const result = await runAgent(spec, spec.getArgs);
      if (result === null) return { kind: "missing" };
      if (result.code !== 0) {
        return notRegistered(result)
          ? { kind: "none" }
          : { kind: "error", message: `${spec.binary}: ${complaint(result)}` };
      }
      return registrationStatus(spec.title, spec.readRegistration(result.stdout), url);
    },
    // Drops the earlier registration first.
    async connect(url) {
      const removed = await runAgent(spec, spec.removeArgs);
      if (removed === null) throw new Error(missing);
      if (removed.code !== 0 && !notRegistered(removed)) {
        throw new Error(`${spec.binary}: ${complaint(removed)}`);
      }
      const added = await runAgent(spec, spec.addArgs(url));
      if (added === null) throw new Error(missing);
      if (added.code !== 0) throw new Error(`${spec.binary}: ${complaint(added)}`);
    },
    async disconnect() {
      const result = await runAgent(spec, spec.removeArgs);
      if (result === null) throw new Error(missing);
      if (result.code !== 0 && !notRegistered(result)) {
        throw new Error(`${spec.binary}: ${complaint(result)}`);
      }
    },
  };
}

// --- Agents registered in their config files -----------------------------------------------

/** An agent registered by editing its user-level config file. */
interface FileSpec {
  title: string;
  logo: IntegrationLogo;
  missing: string;
  /** The config file, or `null` when the agent is not installed here. */
  locate(): Promise<string | null>;
  /** Our registration in the file's text, `null` when there is none. @throws on a broken file. */
  read(text: string): Registration | null;
  /**
   * The file's new text (`text` — the current one, `null` when there is no file) with the
   * server at `url`, or without it for `null`; `null` — the file is to go.
   *
   * @throws {Error} when the file cannot be changed safely.
   */
  write(text: string | null, url: string | null): string | null;
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const nodeFs = (): typeof import("fs") => require("fs") as typeof import("fs");

function homeDir(): string {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return process.env.HOME || (require("os") as typeof import("os")).homedir();
}

function exists(path: string): boolean {
  return nodeFs().existsSync(path);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The file's text, `null` when there is none. */
async function readText(path: string): Promise<string | null> {
  try {
    return await nodeFs().promises.readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Writes the file whole through a temporary one, so the agent never reads half of it; `null` deletes it. */
async function writeText(path: string, text: string | null): Promise<void> {
  const fs = nodeFs().promises;
  if (text === null) {
    await fs.rm(path, { force: true });
    return;
  }
  await fs.mkdir(path.replace(/\/[^/]*$/, ""), { recursive: true });
  const temporary = `${path}.axonite-${process.pid}.tmp`;
  await fs.writeFile(temporary, text, "utf8");
  await fs.rename(temporary, path);
}

function fileAgent(spec: FileSpec): McpAgent {
  const located = async (): Promise<string> => {
    const file = await spec.locate();
    if (file === null) throw new Error(spec.missing);
    return file;
  };
  const rewrite = async (url: string | null): Promise<void> => {
    const file = await located();
    const text = await readText(file);
    if (text === null && url === null) return;
    const next = spec.write(text, url);
    if (next !== text) await writeText(file, next);
  };
  return {
    title: spec.title,
    logo: spec.logo,
    missing: spec.missing,
    async check(url) {
      const file = await spec.locate();
      if (file === null) return { kind: "missing" };
      try {
        const text = await readText(file);
        const registration = text === null ? null : spec.read(text);
        return registration === null
          ? { kind: "none" }
          : registrationStatus(spec.title, registration, url);
      } catch (error) {
        return { kind: "error", message: `${file}: ${errorMessage(error)}` };
      }
    },
    connect: (url) => rewrite(url),
    disconnect: () => rewrite(null),
  };
}

// OpenCode: `~/.config/opencode/opencode.json` (or `.jsonc`), the server under `mcp` —
// `mcp.<name>` in V1, `mcp.servers.<name>` in V2. Its `mcp add` asks questions and it has
// no `mcp remove`, so the file is edited.

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** JSONC → JSON: comments and trailing commas dropped, strings left alone. */
function stripJsonc(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      out += text.slice(start, i + 1);
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else {
      out += char;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

/** The config, and whether it is plain JSON (a JSONC one is read, never rewritten). */
function parseOpencode(text: string): { config: Json; plain: boolean } {
  let config: unknown;
  let plain = true;
  try {
    config = JSON.parse(text);
  } catch {
    plain = false;
    try {
      config = JSON.parse(stripJsonc(text));
    } catch {
      throw new Error("не читается как JSON");
    }
  }
  if (!isObject(config)) throw new Error("не объект JSON");
  return { config, plain };
}

/** Where the config keeps its servers: V2's `mcp.servers`, else `mcp` itself (V1). */
function opencodeServers(config: Json): { table: Json | null; v2: boolean } {
  const mcp = config.mcp;
  if (!isObject(mcp)) return { table: null, v2: false };
  const servers = mcp.servers;
  if (isObject(servers) && !("type" in servers)) return { table: servers, v2: true };
  return { table: mcp, v2: false };
}

const OPENCODE: FileSpec = {
  title: "OpenCode",
  logo: { glyphs: [{ d: "M22 24H2V0h20zM17 4.8H7v14.4h10z", fill: "currentColor" }] },
  missing: "OpenCode не найден: нет ни команды opencode, ни папки ~/.config/opencode",
  async locate() {
    const dir = `${process.env.XDG_CONFIG_HOME || `${homeDir()}/.config`}/opencode`;
    for (const name of ["opencode.json", "opencode.jsonc"]) {
      if (exists(`${dir}/${name}`)) return `${dir}/${name}`;
    }
    return exists(dir) || (await findBinary("opencode")) ? `${dir}/opencode.json` : null;
  },
  read(text) {
    const entry = opencodeServers(parseOpencode(text).config).table?.[MCP_SERVER_NAME];
    if (!isObject(entry)) return null;
    if (entry.type !== "remote" || typeof entry.url !== "string") {
      return { other: typeof entry.type === "string" ? entry.type : "?" };
    }
    if (entry.enabled === false || entry.disabled === true) {
      return { message: `В OpenCode сервер «${MCP_SERVER_NAME}» выключен. Переподключите.` };
    }
    return { url: entry.url };
  },
  write(text, url) {
    const { config, plain } =
      text === null || text.trim() === ""
        ? { config: { $schema: "https://opencode.ai/config.json" } as Json, plain: true }
        : parseOpencode(text);
    if (!plain) {
      throw new Error(
        `в конфиге OpenCode есть комментарии — плагин его не переписывает. Добавьте в «mcp» сервер «${MCP_SERVER_NAME}»: type remote, url ${url ?? "…"}.`,
      );
    }
    const found = opencodeServers(config);
    const v2 = found.v2;
    let table = found.table;
    if (url === null) {
      if (!table || !(MCP_SERVER_NAME in table)) return text;
      delete table[MCP_SERVER_NAME];
    } else {
      if (!table) table = config.mcp = {};
      table[MCP_SERVER_NAME] = v2
        ? { type: "remote", url, oauth: false }
        : { type: "remote", url, enabled: true, oauth: false };
    }
    return `${JSON.stringify(config, null, 2)}\n`;
  },
};

// DeepSeek Harness: a Cordis patch in `$DSH_HOME/cordis.patch.yml` (every profile; DSH_HOME
// defaults to `~/.dsh`) inserting a `@deepseek-ai/dsh-mcp-client` row. The YAML is not
// parsed (it may hold `!!js` tags): our row stands between two marker comments and only it
// is rewritten.

const DSH_BEGIN = `# >>> ${MCP_SERVER_NAME} — written by Axonite Projects (Obsidian)`;
const DSH_END = `# <<< ${MCP_SERVER_NAME}`;

function dshBlock(url: string): string {
  return [
    DSH_BEGIN,
    "- insert:",
    `    - id: ${MCP_SERVER_NAME}-mcp`,
    "      name: '@deepseek-ai/dsh-mcp-client'",
    "      config:",
    `        serverName: ${MCP_SERVER_NAME}`,
    "        transport: streamable-http",
    `        url: '${url.replace(/'/g, "''")}'`,
    DSH_END,
  ].join("\n");
}

/** The file split around our block (`block` — `null` when there is none). */
function splitDsh(text: string): { rest: string; block: string | null } {
  const lines = text.split("\n");
  const begin = lines.findIndex((line) => line.trim() === DSH_BEGIN);
  const end = begin < 0 ? -1 : lines.findIndex((line, i) => i > begin && line.trim() === DSH_END);
  if (begin < 0 || end < 0) return { rest: text, block: null };
  const before = lines.slice(0, begin).join("\n").replace(/\s+$/, "");
  const after = lines
    .slice(end + 1)
    .join("\n")
    .replace(/^\s+/, "");
  const rest = before && after ? `${before}\n\n${after}` : before || after;
  return { rest, block: lines.slice(begin, end + 1).join("\n") };
}

/** `true` when a row of our server's name stands outside our block. */
function foreignDshRow(rest: string): boolean {
  return new RegExp(`^\\s*serverName:\\s*['"]?${MCP_SERVER_NAME}['"]?\\s*$`, "m").test(rest);
}

const DSH_FOREIGN = `в cordis.patch.yml уже есть сервер «${MCP_SERVER_NAME}», добавленный не из плагина. Уберите его вручную.`;

const DEEPSEEK: FileSpec = {
  title: "DeepSeek Harness",
  logo: {
    glyphs: [
      {
        d: "M23.748 4.651c-.254-.124-.364.113-.512.233-.051.04-.094.09-.137.137-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.155-.708-.311-.955-.65-.172-.24-.219-.509-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.094.172.187.129.323-.082.28-.18.553-.266.833-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836.27-.098.094-.433-.778-.428-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136 9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653 1.857 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.132-.284 4.994-1.86.47.234.962.328 1.78.398.629.058 1.235-.031 1.705-.129.735-.155.684-.836.418-.961-2.155-1.004-1.682-.595-2.112-.926 1.095-1.295 2.768-3.598 3.284-6.733.05-.346.115-.834.108-1.114-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517.02-.23-.004-.467-.247-.588M11.58 18.168c-2.088-1.642-3.101-2.183-3.52-2.16-.39.024-.32.472-.234.763.09.288.207.487.371.74.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.168-1.361-.801-2.5-1.86-3.301-3.306-.775-1.393-1.225-2.888-1.299-4.482-.02-.385.094-.522.477-.592a4.7 4.7 0 0 1 1.53-.038c2.131.311 3.946 1.264 5.467 2.774.868.86 1.525 1.887 2.202 2.89.72 1.066 1.494 2.082 2.48 2.915.348.291.626.513.892.677-.802.09-2.14.109-3.055-.615zm1.001-6.44a.306.306 0 0 1 .415-.287.3.3 0 0 1 .113.074.3.3 0 0 1 .086.214c0 .17-.136.307-.308.307a.303.303 0 0 1-.306-.307m3.11 1.596c-.2.081-.4.151-.591.16a1.25 1.25 0 0 1-.798-.254c-.274-.23-.47-.358-.551-.758a1.7 1.7 0 0 1 .015-.588c.07-.327-.007-.537-.238-.727-.188-.156-.426-.199-.689-.199a.6.6 0 0 1-.254-.078.253.253 0 0 1-.114-.358 1 1 0 0 1 .192-.21c.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.392.451.462.576.685.915.176.264.336.536.446.848.066.194-.02.353-.25.45",
        fill: "#4D6BFE",
      },
    ],
  },
  missing: "DeepSeek Harness не найден: нет ни команды dsh, ни папки ~/.dsh",
  async locate() {
    const home = process.env.DSH_HOME || `${homeDir()}/.dsh`;
    return exists(home) || (await findBinary("dsh")) ? `${home}/cordis.patch.yml` : null;
  },
  read(text) {
    const { rest, block } = splitDsh(text);
    if (block === null)
      return foreignDshRow(rest) ? { message: `У DeepSeek Harness ${DSH_FOREIGN}` } : null;
    const transport = /^\s*transport:\s*['"]?([\w-]+)/m.exec(block)?.[1];
    const url = /^\s*url:\s*['"]?([^'"\s]+)/m.exec(block)?.[1];
    return transport === "streamable-http" && url ? { url } : { other: transport ?? "?" };
  },
  write(text, url) {
    const { rest, block } = splitDsh(text ?? "");
    if (foreignDshRow(rest)) throw new Error(DSH_FOREIGN);
    if (url === null && block === null) return text;
    if (url === null) return rest.trim() === "" ? null : `${rest.replace(/\s+$/, "")}\n`;
    // A patch file is a list of patches: our row can only be added to one.
    const first = rest
      .split("\n")
      .find((line) => line.trim() !== "" && !line.trim().startsWith("#"));
    if (first !== undefined && first.trim() !== "---" && !first.startsWith("-")) {
      throw new Error(
        "cordis.patch.yml — не список патчей, плагин не может дописать в него строку.",
      );
    }
    const head = rest.replace(/\s+$/, "");
    return `${head ? `${head}\n\n` : ""}${dshBlock(url)}\n`;
  },
};

// --- The agents ----------------------------------------------------------------------------

export const MCP_AGENTS: Record<McpAgentId, McpAgent> = {
  "claude-code": cliAgent(CLI_SPECS["claude-code"]),
  codex: cliAgent(CLI_SPECS.codex),
  opencode: fileAgent(OPENCODE),
  deepseek: fileAgent(DEEPSEEK),
};

/** Where the agent stands with the server at `url`. */
export async function checkAgent(id: McpAgentId, url: string): Promise<AgentStatus> {
  if (!agentsSupported()) return { kind: "unsupported" };
  return MCP_AGENTS[id].check(url);
}

/**
 * Registers the server at `url` with the agent, replacing its earlier registration.
 *
 * @throws {Error} with the reason when it fails.
 */
export function connectAgent(id: McpAgentId, url: string): Promise<void> {
  return MCP_AGENTS[id].connect(url);
}

/**
 * Drops the server from the agent's config.
 *
 * @throws {Error} with the reason when it fails.
 */
export function disconnectAgent(id: McpAgentId): Promise<void> {
  return MCP_AGENTS[id].disconnect();
}
