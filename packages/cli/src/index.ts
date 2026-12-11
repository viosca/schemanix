import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { SchemanixVFS, type SchemanixDriver } from "@schemanix/core";
import {
  ShellSession,
  parsePosixFlags,
  type BatchProgressEvent,
  type EditorOpenOptions,
  type KeyValuePersistence,
  type PagerAction
} from "@schemanix/shell";
import { loadCliEnv } from "./env.js";
import { resolveCliDriver } from "./driver-registry.js";
import { NodeLocalFsDriver } from "./local-fs-driver.js";
import {
  SchemanixWebDavServer,
  mountWithRclone,
  resolveMountVolumeName,
  type JsonProjectionMode,
  type RcloneDetectionResult,
  type RecordsProjectionMode,
  type SpawnedMountProcess
} from "./webdav/index.js";

export * from "./aid-auth.js";
export * from "./env.js";
export * from "./driver-registry.js";
export * from "./image-cache.js";
export * from "./local-fs-driver.js";
export * from "./webdav/index.js";

export const CLI_VERSION = "0.6.5";

export interface CliRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CreateCliSessionOptions {
  driver?: SchemanixDriver | string;
  site?: string;
  token?: string;
  endpoint?: string;
  activeAdventureShortId?: string;
  page?: string;
  allowPublicEdit?: boolean;
  allowPublish?: boolean;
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
  const driver: SchemanixDriver =
    options.driver && typeof options.driver !== "string"
      ? options.driver
      : resolveCliDriver({
          driver: typeof options.driver === "string" ? options.driver : undefined,
          site: options.site,
          endpoint: options.endpoint,
          token: options.token,
          activeAdventureShortId: options.activeAdventureShortId,
          page: options.page,
          allowPublicEdit: options.allowPublicEdit,
          allowPublish: options.allowPublish
        }).driver;

  const vfs = new SchemanixVFS();
  vfs.mount("/", driver);
  if (options.mountLocal !== false) {
    const localRoot = path.resolve(options.localDir || process.cwd());
    vfs.mount("/local", new NodeLocalFsDriver({ rootDir: localRoot }));
  }

  const persistence = options.persistence ?? createCliFilePersistence();
  const snxFormat = process.env.SNX_FORMAT?.trim();

  return new ShellSession({
    vfs,
    user: process.env.USER || process.env.USERNAME || "schemanix",
    env: snxFormat ? { SNX_FORMAT: snxFormat.toLowerCase() } : undefined,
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
    "       snx serve [options]       Start loopback WebDAV server (127.0.0.1)",
    "       snx mount [S:] [options]  Mount Schemanix VFS as a drive via rclone + WinFsp",
    "       snx mcp [options]         Start Model Context Protocol (MCP) stdio server",
    "",
    "Options:",
    "  -c, --command <cmd>     Execute command string and exit",
    "      --driver <id>       Select schema driver (default: aid or SNX_DRIVER)",
    "      --site <preset|url> Target site preset or URL (e.g. wikipedia, aid)",
    "  -a, --adventure <id>    Override active adventure shortId (aid driver)",
    "      --page <title>      Bind /pages/active to a wiki page (mediawiki driver)",
    "      --allow-public-edit Unlock edits outside ~/sandbox (mediawiki driver)",
    "      --allow-publish     Unlock scenario publish/visibility controls (aid driver)",
    "  -l, --local <dir>       Mount host directory at /local (default: cwd)",
    "      --no-local          Disable /local host directory mount",
    "      --endpoint <url>    Custom API/GraphQL endpoint",
    "      --token <tok>       Explicit auth/Bearer token",
    "      --no-color          Disable ANSI color output",
    "  -h, --help              Display help",
    "  -v, --version           Display version"
  ].join("\n");
}

function getServeHelpText(): string {
  return [
    `schemanix (snx) serve v${CLI_VERSION} — Loopback WebDAV Server`,
    "",
    "Usage: snx serve [options]",
    "  -p, --port <port>       TCP port on 127.0.0.1 (default: 8765)",
    "  -r, --read-only         Mount WebDAV server in read-only mode",
    "      --os-extensions     Project .json/.js/.txt extensions (default: enabled)",
    "      --no-os-extensions  Keep raw extensionless VFS names",
    "      --records-as <mode> Project record nodes as 'files' (default) or 'dirs'",
    "      --json-as <mode>    Project all j:* JSON nodes as 'files' (default) or 'dirs'",
    "      --show-fields       List virtual .fields/ directories in Explorer/rclone",
    "      --driver <id>       Select schema driver (default: aid or SNX_DRIVER)",
    "      --site <preset|url> Target site preset or URL",
    "  -a, --adventure <id>    Override active adventure shortId (aid driver)",
    "      --page <title>      Bind /pages/active to a wiki page (mediawiki driver)",
    "      --allow-public-edit Unlock edits outside ~/sandbox (mediawiki driver)",
    "      --allow-publish     Unlock scenario publish/visibility controls (aid driver)",
    "  -l, --local <dir>       Mount host directory at /local (default: cwd)",
    "      --no-local          Disable /local host directory mount",
    "      --endpoint <url>    Custom API/GraphQL endpoint",
    "      --token <tok>       Explicit auth/Bearer token",
    "  -h, --help              Display serve help"
  ].join("\n");
}

function getMountHelpText(): string {
  return [
    `schemanix (snx) mount v${CLI_VERSION} — Mount VFS via rclone / WinFsp`,
    "",
    "Usage: snx mount [drive:|mountpoint] [options]",
    "  drive:                  Target Windows drive letter (default: S:) or POSIX path",
    "  -p, --port <port>       Loopback WebDAV port (default: 8765)",
    "  -r, --read-only         Mount filesystem in read-only mode",
    "      --os-extensions     Project .json/.js/.txt extensions (default: enabled)",
    "      --no-os-extensions  Keep raw extensionless VFS names",
    "      --records-as <mode> Project record nodes as 'files' (default) or 'dirs'",
    "      --json-as <mode>    Project all j:* JSON nodes as 'files' (default) or 'dirs'",
    "      --show-fields       List virtual .fields/ directories in Explorer/rclone",
    "      --rclone-bin <path> Custom path to rclone binary",
    "      --driver <id>       Select schema driver (default: aid or SNX_DRIVER)",
    "      --site <preset|url> Target site preset or URL",
    "  -a, --adventure <id>    Override active adventure shortId (aid driver)",
    "      --page <title>      Bind /pages/active to a wiki page (mediawiki driver)",
    "      --allow-public-edit Unlock edits outside ~/sandbox (mediawiki driver)",
    "      --allow-publish     Unlock scenario publish/visibility controls (aid driver)",
    "  -l, --local <dir>       Mount host directory at /local (default: cwd)",
    "      --no-local          Disable /local host directory mount",
    "      --endpoint <url>    Custom API/GraphQL endpoint",
    "      --token <tok>       Explicit auth/Bearer token",
    "  -h, --help              Display mount help"
  ].join("\n");
}

export interface RunCliDependencies {
  session?: ShellSession;
  startRepl?: (session: ShellSession) => Promise<number>;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  signal?: AbortSignal;
  onWebDavReady?: (info: {
    host: string;
    port: number;
    url: string;
    server: SchemanixWebDavServer;
  }) => void;
  onMounted?: (info: { target: string; serverUrl: string; port: number }) => void;
  detectRcloneImpl?: (bin: string) => RcloneDetectionResult;
  spawnMountImpl?: (command: string, args: string[]) => SpawnedMountProcess;
  platform?: NodeJS.Platform;
}

const VALUE_TAKING_FLAGS = new Set([
  "-c",
  "--command",
  "--driver",
  "--site",
  "-a",
  "--adventure",
  "--page",
  "-l",
  "--local",
  "--endpoint",
  "--token",
  "-p",
  "--port",
  "--records-as",
  "--json-as",
  "--rclone-bin",
  "--format",
  "--local-max-bytes",
  "--max-output-bytes",
  "--timeout-ms",
  "--max-sessions"
]);

function extractSubcommand(
  argv: string[]
): { subcommand: "serve" | "mount" | "mcp" | null; subArgv: string[] } {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") break;
    if (arg.startsWith("-")) {
      if (VALUE_TAKING_FLAGS.has(arg) && i + 1 < argv.length) {
        i++;
      }
      continue;
    }
    if (arg === "serve" || arg === "mount" || arg === "mcp") {
      return {
        subcommand: arg,
        subArgv: [...argv.slice(0, i), ...argv.slice(i + 1)]
      };
    }
    break;
  }
  return { subcommand: null, subArgv: argv };
}

async function resolveSessionHomeUser(session: ShellSession): Promise<void> {
  try {
    if (typeof session.vfs.resolveHomeDirectory === "function") {
      const resolved = await session.vfs.resolveHomeDirectory();
      if (resolved?.username) {
        session.setHomeUser(resolved.username);
      }
      return;
    }
    const rootMount = (
      session.vfs as unknown as {
        getMounts?: () => ReadonlyArray<{ mountPoint: string; driver: unknown }>;
      }
    )
      .getMounts?.()
      .find((m) => m.mountPoint === "/");
    const rootDrv = rootMount?.driver as
      | { resolveHomeDirectory?: () => Promise<{ username: string } | null> }
      | undefined;
    if (rootDrv?.resolveHomeDirectory) {
      const resolved = await rootDrv.resolveHomeDirectory();
      if (resolved?.username) {
        session.setHomeUser(resolved.username);
      }
    }
  } catch {
    // Keep default '/' if auth token or user query is unavailable
  }
}

function parseWebDavSubcommandFlags(argv: string[], extraSpec: Record<string, unknown> = {}) {
  return parsePosixFlags(argv, {
    "help|h": false,
    "port|p=i": 8765,
    "read-only|r": false,
    "os-extensions": true,
    "no-os-extensions": false,
    "records-as=s": "files",
    "json-as=s": "files",
    "show-fields": false,
    "driver=s": "",
    "site=s": "",
    "adventure|a=s": "",
    "page=s": "",
    "allow-public-edit": false,
    "allow-publish": false,
    "local|l=s": "",
    "no-local": false,
    "endpoint=s": "",
    "token=s": "",
    ...extraSpec
  });
}

function validateWebDavSubcommandFlags(
  parsed: ReturnType<typeof parseWebDavSubcommandFlags>
): {
  error?: string;
  port: number;
  readOnly: boolean;
  osExtensions: boolean;
  recordsAs: RecordsProjectionMode;
  jsonAs: JsonProjectionMode;
  showFields: boolean;
} {
  if (parsed.errors.length > 0) {
    return {
      error: parsed.errors.join("\n"),
      port: 8765,
      readOnly: false,
      osExtensions: true,
      recordsAs: "files",
      jsonAs: "files",
      showFields: false
    };
  }
  const rawPort = parsed.flags.port;
  if (typeof rawPort !== "number" || !Number.isInteger(rawPort) || rawPort < 0 || rawPort > 65535) {
    return {
      error: `Invalid port '${String(rawPort)}'. Expected an integer between 0 and 65535.`,
      port: 8765,
      readOnly: false,
      osExtensions: true,
      recordsAs: "files",
      jsonAs: "files",
      showFields: false
    };
  }
  const recordsAsRaw = String(parsed.flags["records-as"] ?? "files").toLowerCase();
  if (recordsAsRaw !== "files" && recordsAsRaw !== "dirs") {
    return {
      error: `Invalid --records-as value '${recordsAsRaw}'. Expected 'files' or 'dirs'.`,
      port: rawPort,
      readOnly: false,
      osExtensions: true,
      recordsAs: "files",
      jsonAs: "files",
      showFields: false
    };
  }
  const jsonAsRaw = String(parsed.flags["json-as"] ?? "files").toLowerCase();
  if (jsonAsRaw !== "files" && jsonAsRaw !== "dirs") {
    return {
      error: `Invalid --json-as value '${jsonAsRaw}'. Expected 'files' or 'dirs'.`,
      port: rawPort,
      readOnly: false,
      osExtensions: true,
      recordsAs: recordsAsRaw as RecordsProjectionMode,
      jsonAs: "files",
      showFields: false
    };
  }
  const osExtensions = parsed.flags["no-os-extensions"]
    ? false
    : Boolean(parsed.flags["os-extensions"] ?? true);
  return {
    port: rawPort,
    readOnly: Boolean(parsed.flags["read-only"]),
    osExtensions,
    recordsAs: recordsAsRaw as RecordsProjectionMode,
    jsonAs: jsonAsRaw as JsonProjectionMode,
    showFields: Boolean(parsed.flags["show-fields"])
  };
}

async function initSubcommandSession(
  parsed: ReturnType<typeof parseWebDavSubcommandFlags>,
  deps: RunCliDependencies
): Promise<ShellSession> {
  const session =
    deps.session ??
    createCliSession({
      driver: (parsed.flags.driver as string) || undefined,
      site: (parsed.flags.site as string) || undefined,
      token: (parsed.flags.token as string) || undefined,
      endpoint: (parsed.flags.endpoint as string) || undefined,
      activeAdventureShortId: (parsed.flags.adventure as string) || undefined,
      page: (parsed.flags.page as string) || undefined,
      allowPublicEdit: Boolean(parsed.flags["allow-public-edit"]),
      allowPublish: Boolean(parsed.flags["allow-publish"]),
      localDir: (parsed.flags.local as string) || undefined,
      mountLocal: !parsed.flags["no-local"],
      color: false
    });
  if (!deps.session) {
    await resolveSessionHomeUser(session);
  }
  return session;
}

/**
 * Executes `snx serve` to expose `SchemanixVFS` over loopback WebDAV (`127.0.0.1`).
 */
export async function runServeCommand(
  argv: string[],
  deps: RunCliDependencies = {}
): Promise<CliRunResult> {
  const writeOut = deps.writeOut ?? ((t: string) => process.stdout.write(t));
  const writeErr = deps.writeErr ?? ((t: string) => process.stderr.write(t));
  const parsed = parseWebDavSubcommandFlags(argv);

  if (parsed.flags.help) {
    const stdout = `${getServeHelpText()}\n`;
    writeOut(stdout);
    return { exitCode: 0, stdout, stderr: "" };
  }

  const validated = validateWebDavSubcommandFlags(parsed);
  if (validated.error) {
    const stderr = `${validated.error}\nRun 'snx serve --help' for usage.\n`;
    writeErr(stderr);
    return { exitCode: 2, stdout: "", stderr };
  }

  let session: ShellSession;
  try {
    session = await initSubcommandSession(parsed, deps);
  } catch (err) {
    const stderr = `${err instanceof Error ? err.message : String(err)}\n`;
    writeErr(stderr);
    return { exitCode: 2, stdout: "", stderr };
  }

  const server = new SchemanixWebDavServer({
    vfs: session.vfs,
    port: validated.port,
    readOnly: validated.readOnly,
    osExtensions: validated.osExtensions,
    recordsAs: validated.recordsAs,
    jsonAs: validated.jsonAs,
    showFields: validated.showFields
  });

  const info = await server.start();
  const banner = [
    `Schemanix WebDAV server listening on ${info.url}`,
    `Mode: ${validated.readOnly ? "read-only" : "read-write"} | OS extensions: ${validated.osExtensions ? "on" : "off"} | Records: ${validated.recordsAs} | JSON: ${validated.jsonAs}${validated.showFields ? " | .fields: shown" : ""}`,
    "Press Ctrl+C to stop."
  ].join("\n") + "\n";
  writeOut(banner);

  deps.onWebDavReady?.({ ...info, server });

  try {
    await new Promise<void>((resolve) => {
      const cleanup = () => {
        process.removeListener("SIGINT", onStop);
        process.removeListener("SIGTERM", onStop);
        deps.signal?.removeEventListener("abort", onStop);
      };
      const onStop = () => {
        cleanup();
        resolve();
      };
      if (deps.signal?.aborted) {
        cleanup();
        resolve();
        return;
      }
      process.on("SIGINT", onStop);
      process.on("SIGTERM", onStop);
      deps.signal?.addEventListener("abort", onStop, { once: true });
    });
  } finally {
    await server.stop();
  }

  return { exitCode: 0, stdout: banner, stderr: "" };
}

/**
 * Executes `snx mount [drive:]` to serve WebDAV locally and mount via `rclone` + WinFsp.
 */
export async function runMountCommand(
  argv: string[],
  deps: RunCliDependencies = {}
): Promise<CliRunResult> {
  const writeOut = deps.writeOut ?? ((t: string) => process.stdout.write(t));
  const writeErr = deps.writeErr ?? ((t: string) => process.stderr.write(t));
  const parsed = parseWebDavSubcommandFlags(argv, { "rclone-bin=s": "" });

  if (parsed.flags.help) {
    const stdout = `${getMountHelpText()}\n`;
    writeOut(stdout);
    return { exitCode: 0, stdout, stderr: "" };
  }

  const validated = validateWebDavSubcommandFlags(parsed);
  if (validated.error) {
    const stderr = `${validated.error}\nRun 'snx mount --help' for usage.\n`;
    writeErr(stderr);
    return { exitCode: 2, stdout: "", stderr };
  }

  let session: ShellSession;
  try {
    session = await initSubcommandSession(parsed, deps);
  } catch (err) {
    const stderr = `${err instanceof Error ? err.message : String(err)}\n`;
    writeErr(stderr);
    return { exitCode: 2, stdout: "", stderr };
  }

  let stdout = "";
  let stderr = "";
  const rootDriverId = (
    session.vfs as unknown as {
      getMounts?: () => ReadonlyArray<{ mountPoint: string; driver?: { id?: string } }>;
    }
  )
    .getMounts?.()
    .find((m) => m.mountPoint === "/")?.driver?.id;
  const site = (parsed.flags.site as string) || process.env.SNX_SITE || undefined;
  const exitCode = await mountWithRclone({
    vfs: session.vfs,
    target: parsed.operands[0],
    port: parsed.isPresent("port") ? validated.port : undefined,
    readOnly: validated.readOnly,
    osExtensions: validated.osExtensions,
    recordsAs: validated.recordsAs,
    jsonAs: validated.jsonAs,
    showFields: validated.showFields,
    volname: resolveMountVolumeName({ driverId: rootDriverId, site }),
    rcloneBin: (parsed.flags["rclone-bin"] as string) || undefined,
    platform: deps.platform,
    signal: deps.signal,
    writeOut: (t) => {
      stdout += t;
      writeOut(t);
    },
    writeErr: (t) => {
      stderr += t;
      writeErr(t);
    },
    detectRcloneImpl: deps.detectRcloneImpl,
    spawnImpl: deps.spawnMountImpl,
    onMounted: deps.onMounted
  });

  return { exitCode, stdout, stderr };
}

/**
 * Executes `snx mcp` by dynamically loading `@schemanix/mcp` (preserving an acyclic build DAG).
 */
export async function runMcpCommand(
  argv: string[],
  deps: RunCliDependencies = {}
): Promise<CliRunResult> {
  const writeErr = deps.writeErr ?? ((t: string) => process.stderr.write(t));
  try {
    const mcpSpecifier = "@schemanix/mcp";
    const mcpMod = (await import(mcpSpecifier)) as {
      runMcpCli: (
        args: string[],
        options?: {
          writeOut?: (text: string) => void;
          writeErr?: (text: string) => void;
          signal?: AbortSignal;
        }
      ) => Promise<CliRunResult>;
    };
    return await mcpMod.runMcpCli(argv, {
      writeOut: deps.writeOut,
      writeErr: deps.writeErr,
      signal: deps.signal
    });
  } catch (err) {
    const stderr = `Failed to start '@schemanix/mcp': ${err instanceof Error ? err.message : String(err)}\n`;
    writeErr(stderr);
    return { exitCode: 1, stdout: "", stderr };
  }
}

/**
 * Parses CLI flags and runs a subcommand (`serve`, `mount`, `mcp`), one-shot command, or interactive REPL.
 */
export async function runCli(
  argv: string[],
  deps: RunCliDependencies = {}
): Promise<CliRunResult> {
  const { subcommand, subArgv } = extractSubcommand(argv);
  if (subcommand === "serve") {
    return runServeCommand(subArgv, deps);
  }
  if (subcommand === "mount") {
    return runMountCommand(subArgv, deps);
  }
  if (subcommand === "mcp") {
    return runMcpCommand(subArgv, deps);
  }

  const parsed = parsePosixFlags(argv, {
    "version|v": false,
    "help|h": false,
    "command|c=s": "",
    "driver=s": "",
    "site=s": "",
    "adventure|a=s": "",
    "page=s": "",
    "allow-public-edit": false,
    "allow-publish": false,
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
  let session: ShellSession;
  try {
    session =
      deps.session ??
      createCliSession({
        driver: (parsed.flags.driver as string) || undefined,
        site: (parsed.flags.site as string) || undefined,
        token: (parsed.flags.token as string) || undefined,
        endpoint: (parsed.flags.endpoint as string) || undefined,
        activeAdventureShortId: (parsed.flags.adventure as string) || undefined,
        page: (parsed.flags.page as string) || undefined,
        allowPublicEdit: Boolean(parsed.flags["allow-public-edit"]),
        allowPublish: Boolean(parsed.flags["allow-publish"]),
        localDir: (parsed.flags.local as string) || undefined,
        mountLocal: !parsed.flags["no-local"],
        color: useColor
      });
  } catch (err) {
    const stderr = `${err instanceof Error ? err.message : String(err)}\n`;
    writeErr(stderr);
    return { exitCode: 2, stdout: "", stderr };
  }

  if (!deps.session) {
    await resolveSessionHomeUser(session);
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
