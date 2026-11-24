import readline from "node:readline";
import { FetchGraphQLTransport, SchemanixVFS } from "@schemanix/core";
import { AID_DEFAULT_ENDPOINT, AidDriver } from "@schemanix/driver-aid";
import { ShellSession, parsePosixFlags } from "@schemanix/shell";
import { loadCliEnv, resolveAidAuthHeader } from "./auth.js";

export * from "./auth.js";

export const CLI_VERSION = "0.1.0";

export interface CliRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CreateCliSessionOptions {
  token?: string;
  endpoint?: string;
  activeAdventureShortId?: string;
  color?: boolean;
}

export function createCliSession(options: CreateCliSessionOptions = {}): ShellSession {
  const env = loadCliEnv();
  const endpoint = options.endpoint || env.AID_GRAPHQL_ENDPOINT || AID_DEFAULT_ENDPOINT;
  const activeAdventureShortId =
    options.activeAdventureShortId || env.AID_DEFAULT_ADVENTURE_ID || undefined;

  const transport = new FetchGraphQLTransport({
    endpoint,
    headers: {
      "User-Agent": `schemanix-cli/${CLI_VERSION}`
    },
    getAuthHeader: () =>
      resolveAidAuthHeader({
        explicitToken: options.token,
        env
      })
  });

  const driver = new AidDriver({
    transport,
    endpoint,
    activeAdventureShortId
  });

  const vfs = new SchemanixVFS();
  vfs.mount("/", driver);

  return new ShellSession({
    vfs,
    user: env.USER || env.USERNAME || "schemanix",
    color: options.color ?? Boolean(process.stdout.isTTY)
  });
}

function getHelpText(): string {
  return [
    `schemanix (snx) v${CLI_VERSION} — Schema-Native Virtual Operating System`,
    "",
    "Usage: snx [options] [command...]",
    "  -c, --command <cmd>     Execute command string and exit",
    "  -a, --adventure <id>    Override /adventures/active shortId",
    "      --endpoint <url>    Custom GraphQL endpoint",
    "      --token <jwt>       Explicit Firebase/Bearer token",
    "      --no-color          Disable ANSI color output",
    "  -h, --help              Display help",
    "  -v, --version           Display version"
  ].join("\n");
}

export interface RunCliDependencies {
  session?: ShellSession;
  startRepl?: (session: ShellSession) => Promise<number>;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
}

/**
 * Parses CLI flags and runs either a one-shot command or the interactive REPL.
 */
export async function runCli(
  argv: string[],
  deps: RunCliDependencies = {}
): Promise<CliRunResult> {
  const parsed = parsePosixFlags(argv, {
    "version|v": false,
    "help|h": false,
    "command|c=s": "",
    "adventure|a=s": "",
    "endpoint=s": "",
    "token=s": "",
    "no-color": false
  });

  const writeOut = deps.writeOut ?? ((t: string) => process.stdout.write(t));
  const writeErr = deps.writeErr ?? ((t: string) => process.stderr.write(t));

  if (parsed.errors.length > 0) {
    const stderr = `${parsed.errors.join("\n")}\nRun 'snx --help' for usage.\n`;
    writeErr(stderr);
    return { exitCode: 2, stdout: "", stderr };
  }

  if (parsed.flags.version) {
    const stdout = `schemanix v${CLI_VERSION}\n`;
    writeOut(stdout);
    return { exitCode: 0, stdout, stderr: "" };
  }

  if (parsed.flags.help) {
    const stdout = `${getHelpText()}\n`;
    writeOut(stdout);
    return { exitCode: 0, stdout, stderr: "" };
  }

  const useColor = !parsed.flags["no-color"] && Boolean(process.stdout.isTTY);
  const session =
    deps.session ??
    createCliSession({
      token: (parsed.flags.token as string) || undefined,
      endpoint: (parsed.flags.endpoint as string) || undefined,
      activeAdventureShortId: (parsed.flags.adventure as string) || undefined,
      color: useColor
    });

  const oneShot =
    (parsed.flags.command as string) ||
    (parsed.operands.length > 0 ? parsed.operands.join(" ") : "");

  if (oneShot) {
    const res = await session.execute(oneShot, { color: useColor });
    if (res.stdout) writeOut(res.stdout);
    if (res.stderr) writeErr(res.stderr);
    return res;
  }

  const replRunner = deps.startRepl ?? startInteractiveRepl;
  const exitCode = await replRunner(session);
  return { exitCode, stdout: "", stderr: "" };
}

/**
 * Starts the interactive Node.js readline REPL with async VFS Tab completion and Ctrl+C handling.
 */
export async function startInteractiveRepl(session: ShellSession): Promise<number> {
  return new Promise<number>((resolve) => {
    let activeController: AbortController | null = null;
    let isRunningCommand = false;

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      prompt: `schemanix:${session.cwd}$ `,
      completer: (line: string, callback: (err: null, result: [string[], string]) => void) => {
        session
          .complete(line)
          .then(({ completions, token }) => callback(null, [completions, token]))
          .catch(() => callback(null, [[], ""]));
      }
    });

    rl.on("SIGINT", () => {
      if (isRunningCommand && activeController) {
        activeController.abort();
        process.stdout.write("^C\n");
        return;
      }
      process.stdout.write("^C\n");
      rl.setPrompt(`schemanix:${session.cwd}$ `);
      rl.prompt();
    });

    rl.on("line", async (line) => {
      const trimmed = line.trim();
      if (trimmed === "exit" || trimmed === "quit") {
        rl.close();
        return;
      }

      if (trimmed.length > 0) {
        isRunningCommand = true;
        activeController = new AbortController();
        try {
          const res = await session.execute(trimmed, { signal: activeController.signal });
          if (res.stdout) process.stdout.write(res.stdout);
          if (res.stderr) process.stderr.write(res.stderr);
        } finally {
          isRunningCommand = false;
          activeController = null;
        }
      }

      rl.setPrompt(`schemanix:${session.cwd}$ `);
      rl.prompt();
    });

    rl.on("close", () => {
      resolve(session.lastExitCode);
    });

    rl.prompt();
  });
}
