import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { SchemanixVFS } from "@schemanix/core";
import { AidDriver } from "@schemanix/driver-aid";
import {
  ShellSession,
  parsePosixFlags,
  type BatchProgressEvent,
  type EditorOpenOptions,
  type KeyValuePersistence,
  type PagerAction
} from "@schemanix/shell";
import { createAidClient, loadCliEnv } from "./auth.js";
import { NodeLocalFsDriver } from "./local-fs-driver.js";

export * from "./auth.js";
export * from "./local-fs-driver.js";

export const CLI_VERSION = "0.5.0";

export interface CliRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CreateCliSessionOptions {
  token?: string;
  endpoint?: string;
  activeAdventureShortId?: string;
  localDir?: string;
  mountLocal?: boolean;
  color?: boolean;
  persistence?: KeyValuePersistence;
  onProgress?: (event: BatchProgressEvent) => void;
  confirm?: (promptText: string, signal?: AbortSignal) => Promise<boolean>;
  openEditor?: (
    filePath: string,
    initialContent: string,
    signal?: AbortSignal,
    options?: EditorOpenOptions
  ) => Promise<string | null>;
}

export function createCliFilePersistence(
  filePath = path.join(os.homedir(), ".schemanix", "storage.json")
): KeyValuePersistence {
  const memory = new Map<string, string>();
  const loadMap = (): Record<string, string> => {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "string") out[k] = v;
        }
        return out;
      }
    } catch {
      // Ignore corrupt CLI storage file
    }
    return {};
  };
  const saveMap = (data: Record<string, string>): void => {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
    } catch {
      // Ignore disk write failure
    }
  };
  return {
    getItem(key: string): string | null {
      const disk = loadMap();
      if (key in disk) return disk[key];
      return memory.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      memory.set(key, value);
      const disk = loadMap();
      disk[key] = value;
      saveMap(disk);
    },
    removeItem(key: string): void {
      memory.delete(key);
      const disk = loadMap();
      delete disk[key];
      saveMap(disk);
    }
  };
}

export function createDefaultProgressReporter(
  writeErr: (text: string) => void = (t) => process.stderr.write(t),
  isTTY = Boolean(process.stderr.isTTY)
): (event: BatchProgressEvent) => void {
  return (event: BatchProgressEvent) => {
    if (!isTTY) return;
    const prefix = `\r\x1b[2K[${event.operation}] ${event.completed}/${event.total} ${event.currentPath}`;
    writeErr(event.completed >= event.total ? `${prefix}\n` : prefix);
  };
}

export function createCliSession(options: CreateCliSessionOptions = {}): ShellSession {
  loadCliEnv();
  const client = createAidClient({
    endpoint: options.endpoint,
    token: options.token
  });

  const activeAdventureShortId =
    options.activeAdventureShortId || process.env.AID_DEFAULT_ADVENTURE_ID || undefined;

  const driver = new AidDriver({
    transport: client,
    endpoint: client.endpoint,
    activeAdventureShortId
  });

  const vfs = new SchemanixVFS();
  vfs.mount("/", driver);
  if (options.mountLocal !== false) {
    const localRoot = path.resolve(options.localDir || process.cwd());
    vfs.mount("/local", new NodeLocalFsDriver({ rootDir: localRoot }));
  }

  const persistence = options.persistence ?? createCliFilePersistence();

  return new ShellSession({
    vfs,
    user: process.env.USER || process.env.USERNAME || "schemanix",
    color: options.color ?? Boolean(process.stdout.isTTY),
    persistence,
    onProgress: options.onProgress ?? createDefaultProgressReporter(),
    getTerminalSize: () => ({
      cols: process.stdout.columns || 80,
      rows: process.stdout.rows || 24
    }),
    confirm: options.confirm,
    openEditor: options.openEditor
  });
}

function getHelpText(): string {
  return [
    `schemanix (snx) v${CLI_VERSION} — Schema-Native Virtual Operating System`,
    "",
    "Usage: snx [options] [command...]",
    "  -c, --command <cmd>     Execute command string and exit",
    "  -a, --adventure <id>    Override /adventures/active shortId",
    "  -l, --local <dir>       Mount host directory at /local (default: cwd)",
    "      --no-local          Disable /local host directory mount",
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
    "local|l=s": "",
    "no-local": false,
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
      localDir: (parsed.flags.local as string) || undefined,
      mountLocal: !parsed.flags["no-local"],
      color: useColor
    });

  if (!deps.session) {
    try {
      const rootMount = (
        session.vfs as unknown as {
          getMounts?: () => ReadonlyArray<{ mountPoint: string; driver: unknown }>;
        }
      )
        .getMounts?.()
        .find((m) => m.mountPoint === "/");
      const aidDrv = rootMount?.driver as { resolveHomeDirectory?: () => Promise<{ username: string }> } | undefined;
      if (aidDrv?.resolveHomeDirectory) {
        const { username } = await aidDrv.resolveHomeDirectory();
        session.setHomeUser(username);
      }
    } catch {
      // Keep default '/' if auth token or user query is unavailable
    }
    await session.loadStartupFiles();
  }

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

async function openExternalOrInlineEditor(
  rl: readline.Interface,
  setModalBusy: (busy: boolean) => void,
  filePath: string,
  initialContent: string,
  options?: EditorOpenOptions
): Promise<string | null> {
  const externalEditor = process.env.VISUAL || process.env.EDITOR;
  if (externalEditor) {
    const baseSafe = path.basename(filePath).replace(/[^A-Za-z0-9._-]/g, "_");
    const ext =
      options?.initialFormat === "yaml" && !/\.ya?ml$/i.test(baseSafe)
        ? ".yaml"
        : options?.initialFormat === "json" && !/\.json$/i.test(baseSafe)
          ? ".json"
          : "";
    const tmpFile = path.join(os.tmpdir(), `schemanix-edit-${Date.now()}-${baseSafe}${ext}`);
    fs.writeFileSync(tmpFile, initialContent, "utf8");
    setModalBusy(true);
    rl.pause();
    try {
      const result = spawnSync(externalEditor, [tmpFile], { stdio: "inherit", shell: true });
      if (result.status !== 0) {
        return null;
      }
      return fs.readFileSync(tmpFile, "utf8");
    } finally {
      try {
        fs.unlinkSync(tmpFile);
      } catch {
        // Ignore temp cleanup failure
      }
      rl.resume();
      setModalBusy(false);
    }
  }

  // Built-in line-buffer editor fallback when no $EDITOR / $VISUAL is configured
  process.stdout.write(`\n--- Editing ${filePath} ---\n`);
  const existingLines = initialContent ? initialContent.split(/\r?\n/) : [];
  for (let i = 0; i < existingLines.length; i++) {
    process.stdout.write(`${String(i + 1).padStart(3, " ")} | ${existingLines[i]}\n`);
  }
  process.stdout.write("Enter replacement lines. Type '.' or ':wq' on its own line to save, ':q!' to cancel.\n");

  const buffer: string[] = [];
  setModalBusy(true);
  try {
    while (true) {
      const line = await new Promise<string>((resolve) => {
        rl.question("edit> ", resolve);
      });
      const trimmed = line.trim();
      if (trimmed === "." || trimmed === ":wq") {
        return buffer.join("\n") + (buffer.length > 0 ? "\n" : "");
      }
      if (trimmed === ":q!") {
        return null;
      }
      buffer.push(line);
    }
  } finally {
    setModalBusy(false);
  }
}

/**
 * Starts the interactive Node.js readline REPL with confirmation prompts,
 * inline/external editor support, Tab completion, and Ctrl+C abort handling.
 */
export async function startInteractiveRepl(session: ShellSession): Promise<number> {
  return new Promise<number>((resolve) => {
    let activeController: AbortController | null = null;
    let isRunningCommand = false;
    let isModalBusy = false;

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      prompt: `schemanix:${session.cwd}$ `,
      completer: (line: string, callback: (err: null, result: [string[], string]) => void) => {
        if (isModalBusy) {
          callback(null, [[], ""]);
          return;
        }
        session
          .complete(line)
          .then(({ completions, token }) => callback(null, [completions, token]))
          .catch(() => callback(null, [[], ""]));
      }
    });

    const readCliPagerAction = (promptText: string, signal?: AbortSignal): Promise<PagerAction> => {
      if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function" || signal?.aborted) {
        return Promise.resolve("page");
      }
      return new Promise<PagerAction>((resolveAction) => {
        isModalBusy = true;
        const wasRaw = Boolean(process.stdin.isRaw);
        rl.pause();
        process.stdin.setRawMode(true);
        process.stdout.write(`\x1b[7m${promptText}\x1b[0m`);

        const cleanup = () => {
          process.stdin.removeListener("data", onData);
          if (signal) signal.removeEventListener("abort", onAbort);
          process.stdin.setRawMode(wasRaw);
          process.stdout.write("\r\x1b[2K");
          rl.resume();
          isModalBusy = false;
        };

        const finish = (action: PagerAction) => {
          cleanup();
          resolveAction(action);
        };

        const onAbort = () => finish("quit");

        let searching = false;
        let searchQuery = "";

        const onData = (buf: Buffer) => {
          const s = buf.toString("utf8");
          if (searching) {
            for (let i = 0; i < s.length; i++) {
              const ch = s[i];
              if (ch === "\r" || ch === "\n") {
                searching = false;
                finish({ type: "search", pattern: searchQuery });
                return;
              }
              if (ch === "\x03") {
                searching = false;
                finish("quit");
                return;
              }
              if (ch === "\x07" || (ch === "\x1b" && i === s.length - 1)) {
                searching = false;
                searchQuery = "";
                process.stdout.write(`\r\x1b[2K\x1b[7m${promptText}\x1b[0m`);
                return;
              }
              if (ch === "\x7f" || ch === "\b") {
                if (searchQuery.length > 0) {
                  searchQuery = searchQuery.slice(0, -1);
                  process.stdout.write(`\r\x1b[2K/${searchQuery}`);
                } else {
                  searching = false;
                  process.stdout.write(`\r\x1b[2K\x1b[7m${promptText}\x1b[0m`);
                }
                continue;
              }
              if (ch >= " " && ch !== "\x7f") {
                searchQuery += ch;
                process.stdout.write(`\r\x1b[2K/${searchQuery}`);
              }
            }
            return;
          }

          if (s === "/") {
            searching = true;
            searchQuery = "";
            process.stdout.write("\r\x1b[2K/");
          } else if (s === "n") {
            finish("next-match");
          } else if (s === "N") {
            finish("prev-match");
          } else if (s === "\r" || s === "\n" || s === "j" || s === "J") {
            finish("line");
          } else if (s === " " || s === "f" || s === "F") {
            finish("page");
          } else if (s === "b" || s === "B" || s === "k" || s === "K") {
            finish("back");
          } else if (s === "y" || s === "Y") {
            finish("toggle-yaml");
          } else if (s === "q" || s === "Q" || s.includes("\x03")) {
            finish("quit");
          }
        };

        if (signal) {
          signal.addEventListener("abort", onAbort, { once: true });
        }
        process.stdin.on("data", onData);
      });
    };

    const interactiveSession = new ShellSession({
      vfs: session.vfs,
      cwd: session.cwd,
      user: session.env.USER,
      home: session.env.HOME,
      env: session.env,
      color: Boolean(process.stdout.isTTY),
      onProgress: createDefaultProgressReporter(),
      getTerminalSize: () => ({
        cols: process.stdout.columns || 80,
        rows: process.stdout.rows || 24
      }),
      readPagerAction: process.stdin.isTTY ? readCliPagerAction : undefined,
      confirm: (promptText: string) =>
        new Promise<boolean>((resolveConfirm) => {
          isModalBusy = true;
          rl.question(promptText, (answer) => {
            isModalBusy = false;
            resolveConfirm(/^y(es)?$/i.test(answer.trim()));
          });
        }),
      openEditor: (
        filePath: string,
        initialContent: string,
        _signal?: AbortSignal,
        options?: EditorOpenOptions
      ) =>
        openExternalOrInlineEditor(
          rl,
          (busy) => {
            isModalBusy = busy;
          },
          filePath,
          initialContent,
          options
        )
    });

    for (const [k, v] of session.aliases.entries()) {
      interactiveSession.aliases.set(k, v);
    }

    rl.on("SIGINT", () => {
      if (isRunningCommand && activeController) {
        activeController.abort();
        process.stdout.write("^C\n");
        return;
      }
      process.stdout.write("^C\n");
      rl.setPrompt(`schemanix:${interactiveSession.formatPromptPath()}$ `);
      rl.prompt();
    });

    rl.on("line", async (line) => {
      if (isModalBusy) return;

      const trimmed = line.trim();
      if (trimmed === "exit" || trimmed === "quit") {
        rl.close();
        return;
      }

      if (trimmed.length > 0) {
        isRunningCommand = true;
        activeController = new AbortController();
        try {
          await interactiveSession.execute(trimmed, {
            signal: activeController.signal,
            onStdout: (chunk) => process.stdout.write(chunk),
            onStderr: (chunk) => process.stderr.write(chunk)
          });
        } finally {
          isRunningCommand = false;
          activeController = null;
        }
      }

      rl.setPrompt(`schemanix:${interactiveSession.formatPromptPath()}$ `);
      rl.prompt();
    });

    rl.on("close", () => {
      resolve(interactiveSession.lastExitCode);
    });

    rl.prompt();
  });
}
