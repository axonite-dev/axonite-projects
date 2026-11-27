import type { IntegrationLogo } from "@/integrations";

/**
 * The agents the settings tab connects to the plugin's MCP server (Задача 24) by itself,
 * running their own command-line tools: Claude Code and Codex. Each row shows whether
 * the agent knows the server at its current address ({@link checkAgent}) and connects,
 * reconnects or disconnects it ({@link connectAgent}, {@link disconnectAgent}).
 *
 * Obsidian started from the Dock does not have the user's `PATH`, so the tools are found
 * on the login shell's one ({@link shellPath}) and run directly, without a shell. Not on
 * Windows (another shell, other paths) — the buttons are disabled there.
 */

/** The server's name in the agents' configs. */
export const MCP_SERVER_NAME = "axonite-projects";

export const MCP_AGENT_IDS = ["claude-code", "codex"] as const;

export type McpAgentId = (typeof MCP_AGENT_IDS)[number];

/** Where an agent's registration points, as its `get` command prints it. */
type Registration = { url: string } | { other: string };

export interface McpAgent {
  title: string;
  /** Simple Icons' marks. */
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

export const MCP_AGENTS: Record<McpAgentId, McpAgent> = {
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
const FALLBACK_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "~/.local/bin", "~/.bun/bin"];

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
async function runAgent(agent: McpAgent, args: readonly string[]): Promise<RunResult | null> {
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

// --- Checking and connecting ---------------------------------------------------------------

/** Where the agent stands with the server at `url`. */
export async function checkAgent(id: McpAgentId, url: string): Promise<AgentStatus> {
  if (!agentsSupported()) return { kind: "unsupported" };
  const agent = MCP_AGENTS[id];
  const result = await runAgent(agent, agent.getArgs);
  if (result === null) return { kind: "missing" };
  if (result.code !== 0) {
    return notRegistered(result)
      ? { kind: "none" }
      : { kind: "error", message: `${agent.binary}: ${complaint(result)}` };
  }
  const registration = agent.readRegistration(result.stdout);
  if ("other" in registration) {
    return {
      kind: "stale",
      message: `Под именем «${MCP_SERVER_NAME}» у ${agent.title} записан другой сервер (${registration.other}). Переподключите.`,
    };
  }
  if (registration.url !== url) {
    return {
      kind: "stale",
      message: `${agent.title} обращается к ${registration.url}, а сервер работает на ${url}. Переподключите.`,
    };
  }
  return { kind: "ok" };
}

/**
 * Registers the server at `url` with the agent, dropping its earlier registration first.
 *
 * @throws {Error} with the tool's complaint when it fails.
 */
export async function connectAgent(id: McpAgentId, url: string): Promise<void> {
  const agent = MCP_AGENTS[id];
  const removed = await runAgent(agent, agent.removeArgs);
  if (removed === null) throw new Error(`Не найдена команда ${agent.binary}.`);
  if (removed.code !== 0 && !notRegistered(removed)) {
    throw new Error(`${agent.binary}: ${complaint(removed)}`);
  }
  const added = await runAgent(agent, agent.addArgs(url));
  if (added === null) throw new Error(`Не найдена команда ${agent.binary}.`);
  if (added.code !== 0) throw new Error(`${agent.binary}: ${complaint(added)}`);
}

/**
 * Drops the server from the agent's config.
 *
 * @throws {Error} with the tool's complaint when it fails.
 */
export async function disconnectAgent(id: McpAgentId): Promise<void> {
  const agent = MCP_AGENTS[id];
  const result = await runAgent(agent, agent.removeArgs);
  if (result === null) throw new Error(`Не найдена команда ${agent.binary}.`);
  if (result.code !== 0 && !notRegistered(result)) {
    throw new Error(`${agent.binary}: ${complaint(result)}`);
  }
}
