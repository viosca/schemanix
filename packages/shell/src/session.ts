import {
  VFSError,
  isJsonModeTag,
  normalizePath,
  resolvePath,
  type SchemanixDriver,
  type SchemanixFileSystem
} from "@schemanix/core";
import {
  COMMAND_SPECS,
  ShellBinDriver,
  formatCommandManual,
  getCommandSpec,
  type CommandManualSpec
} from "./bin-driver.js";
import { getUnknownCommandHint } from "./feedback-tools.js";
import { createDefaultBuiltins } from "./builtins.js";
import { convertJsonYaml } from "./utils.js";
import {
  expandCommandWordsWithMeta,
  expandSingleWord,
  expandStringValue
} from "./expand.js";
import { defaultShellParser, shellQuoteName, type ShellCommand, type ShellParser } from "./index.js";
import {
  DEFAULT_USER_BASHRC,
  ShellEtcDriver,
  SingleFilePersistenceDriver,
  type KeyValuePersistence
} from "./rc-driver.js";

export type PagerAction =
  | "page"
  | "line"
  | "back"
  | "toggle-yaml"
  | "quit"
  | "next-match"
  | "prev-match"
  | { type: "search"; pattern: string };

export interface EditorOpenOptions {
  initialFormat?: "json" | "yaml" | "raw";
  canToggleYaml?: boolean;
  convertFormat?: (content: string, from: "json" | "yaml", to: "json" | "yaml") => string;
}

export interface BatchProgressEvent {
  operation: "cp" | "scp" | "export" | "import";
  completed: number;
  total: number;
  currentPath: string;
}

export interface ArchiveDownloadPayload {
  filename: string;
  content: string | Uint8Array;
  mimeType: string;
}

export interface ShellSessionOptions {
  vfs: SchemanixFileSystem;
  cwd?: string;
  user?: string;
  home?: string;
  env?: Record<string, string>;
  parser?: ShellParser;
  color?: boolean;
  mountBin?: boolean;
  mountEtc?: boolean;
  mountHomeRc?: boolean;
  persistence?: KeyValuePersistence;
  onClear?: () => void;
  onProgress?: (event: BatchProgressEvent) => void;
  onDownloadArchive?: (payload: ArchiveDownloadPayload) => void | Promise<void>;
  getTerminalSize?: () => { cols: number; rows: number };
  readPagerAction?: (promptText: string, signal?: AbortSignal) => Promise<PagerAction>;
  confirm?: (promptText: string, signal?: AbortSignal) => Promise<boolean>;
  openEditor?: (
    filePath: string,
    initialContent: string,
    signal?: AbortSignal,
    options?: EditorOpenOptions
  ) => Promise<string | null>;
}

export interface ShellExecOptions {
  signal?: AbortSignal;
  stdin?: string;
  color?: boolean;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  recordHistory?: boolean;
}

export interface ShellExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ShellCommandContext {
  session: ShellSession;
  stdin: string;
  signal?: AbortSignal;
  useColor: boolean;
  isPiped: boolean;
  columns: number;
  rows: number;
  writeOut(text: string): void;
  writeErr(text: string): void;
}

export type ShellCommandHandler = (args: string[], ctx: ShellCommandContext) => Promise<number>;

export interface TabCompletionResult {
  completions: string[];
  token: string;
}

export interface LastFailedCommandRecord {
  commandLine: string;
  commandName: string;
  exitCode: number;
  stderr: string;
  cwd: string;
}

export type ResolvedCommandTarget =
  | { kind: "builtin"; commandName: string; path: string }
  | { kind: "script"; path: string };

const textDecoder = new TextDecoder();

/**
 * Stateful POSIX-like shell session executing parsed Shell IR against a SchemanixFileSystem.
 */
const HISTORY_STORAGE_KEY = "schemanix:history";
const MAX_HISTORY_ENTRIES = 500;

export class ShellSession {
  readonly vfs: SchemanixFileSystem;
  readonly env: Record<string, string>;
  readonly history: string[] = [];
  readonly aliases = new Map<string, string>();
  readonly dirStack: string[] = [];
  readonly parser: ShellParser;
  private readonly colorDefault: boolean;
  private readonly mountHomeRc: boolean;
  private readonly persistence?: KeyValuePersistence;
  private mountedBashrcPath: string | null = null;
  private startupLoaded = false;
  private readonly onClear?: () => void;
  private readonly onProgressHook?: (event: BatchProgressEvent) => void;
  private readonly onDownloadArchiveHook?: (
    payload: ArchiveDownloadPayload
  ) => void | Promise<void>;
  private readonly getTerminalSizeHook?: () => { cols: number; rows: number };
  private readonly readPagerActionHook?: (
    promptText: string,
    signal?: AbortSignal
  ) => Promise<PagerAction>;
  private readonly confirmHook?: (promptText: string, signal?: AbortSignal) => Promise<boolean>;
  private readonly openEditorHook?: (
    filePath: string,
    initialContent: string,
    signal?: AbortSignal,
    options?: EditorOpenOptions
  ) => Promise<string | null>;
  private readonly builtins = createDefaultBuiltins();
  private scriptDepth = 0;
  private commandSubDepth = 0;

  cwd: string;
  lastExitCode = 0;
  lastFailure: LastFailedCommandRecord | null = null;

  constructor(options: ShellSessionOptions) {
    this.vfs = options.vfs;
    this.parser = options.parser ?? defaultShellParser;
    this.colorDefault = options.color ?? false;
    this.persistence = options.persistence;
    this.mountHomeRc = options.mountHomeRc !== false;
    this.onClear = options.onClear;
    this.onProgressHook = options.onProgress;
    this.onDownloadArchiveHook = options.onDownloadArchive;
    this.getTerminalSizeHook = options.getTerminalSize;
    this.readPagerActionHook = options.readPagerAction;
    this.confirmHook = options.confirm;
    this.openEditorHook = options.openEditor;

    if (this.persistence) {
      try {
        const rawHistory = this.persistence.getItem(HISTORY_STORAGE_KEY);
        if (rawHistory) {
          const parsed = JSON.parse(rawHistory);
          if (Array.isArray(parsed)) {
            const entries = parsed
              .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
              .slice(-MAX_HISTORY_ENTRIES);
            this.history.push(...entries);
          }
        }
      } catch {
        // Ignore malformed persisted history
      }
    }

    const home = normalizePath(options.home ?? "/");
    this.cwd = normalizePath(options.cwd ?? "/");
    this.env = {
      HOME: home,
      PWD: this.cwd,
      OLDPWD: this.cwd,
      PATH: "/bin:/local/bin",
      SNX_FORMAT: "json",
      USER: options.user ?? "schemanix",
      ...(options.env ?? {})
    };

    const mountable = options.vfs as SchemanixFileSystem & {
      mount?: (mountPoint: string, driver: SchemanixDriver) => void;
      unmount?: (mountPoint: string) => void;
      getMounts?: () => ReadonlyArray<{ mountPoint: string }>;
    };

    if (options.mountBin !== false && typeof mountable.mount === "function") {
      const alreadyMounted = mountable.getMounts?.().some((m) => m.mountPoint === "/bin");
      if (!alreadyMounted) {
        mountable.mount("/bin", new ShellBinDriver(() => this.getCommandNames()));
      }
    }

    if (options.mountEtc !== false && typeof mountable.mount === "function") {
      const alreadyMounted = mountable.getMounts?.().some((m) => m.mountPoint === "/etc");
      if (!alreadyMounted) {
        mountable.mount("/etc", new ShellEtcDriver(this.persistence));
      }
    }

    this.syncHomeRcMount();
    this.bindDriverEnvs();
  }

  private syncHomeRcMount(): void {
    if (!this.mountHomeRc) return;
    const mountable = this.vfs as SchemanixFileSystem & {
      mount?: (mountPoint: string, driver: SchemanixDriver) => void;
      unmount?: (mountPoint: string) => void;
      getMounts?: () => ReadonlyArray<{ mountPoint: string }>;
    };
    if (typeof mountable.mount !== "function") return;

    const home = this.env.HOME;
    const targetPath = home && home !== "/" ? `${home}/.bashrc` : null;

    if (this.mountedBashrcPath && this.mountedBashrcPath !== targetPath) {
      mountable.unmount?.(this.mountedBashrcPath);
      this.mountedBashrcPath = null;
    }

    if (!targetPath) return;
    if (this.mountedBashrcPath === targetPath) return;

    const alreadyMounted = mountable.getMounts?.().some((m) => m.mountPoint === targetPath);
    if (!alreadyMounted) {
      const userKey = (this.env.USER || "me").trim() || "me";
      mountable.mount(
        targetPath,
        new SingleFilePersistenceDriver({
          storageKey: `schemanix:bashrc:${userKey}`,
          defaultContent: DEFAULT_USER_BASHRC,
          owner: userKey,
          persistence: this.persistence
        })
      );
      this.mountedBashrcPath = targetPath;
    }
  }

  get hasEditor(): boolean {
    return typeof this.openEditorHook === "function";
  }

  get hasDownloadArchive(): boolean {
    return typeof this.onDownloadArchiveHook === "function";
  }

  get canPage(): boolean {
    return typeof this.readPagerActionHook === "function";
  }

  getCommandNames(): string[] {
    return Array.from(this.builtins.keys()).sort((a, b) => a.localeCompare(b));
  }

  hasCommand(name: string): boolean {
    return this.builtins.has(name);
  }

  getMountedDrivers(): SchemanixDriver[] {
    const drivers: SchemanixDriver[] = [];
    const seen = new Set<SchemanixDriver>();
    const add = (drv: unknown): void => {
      if (
        drv &&
        typeof drv === "object" &&
        "id" in drv &&
        "capabilities" in drv &&
        !seen.has(drv as SchemanixDriver)
      ) {
        seen.add(drv as SchemanixDriver);
        drivers.push(drv as SchemanixDriver);
      }
    };
    const mountable = this.vfs as SchemanixFileSystem & {
      getMounts?: () => ReadonlyArray<{ mountPoint: string; driver: SchemanixDriver }>;
    };
    if (typeof mountable.getMounts === "function") {
      for (const m of mountable.getMounts()) {
        add(m.driver);
      }
    }
    add(this.vfs);
    return drivers;
  }

  getDriverForPath(targetPath: string): SchemanixDriver | null {
    const norm = normalizePath(targetPath);
    const mountable = this.vfs as SchemanixFileSystem & {
      getDriverForPath?: (p: string) => SchemanixDriver | null;
      getMounts?: () => ReadonlyArray<{ mountPoint: string; driver: SchemanixDriver }>;
    };
    if (typeof mountable.getDriverForPath === "function") {
      return mountable.getDriverForPath(norm);
    }
    if (typeof mountable.getMounts === "function") {
      const sorted = [...mountable.getMounts()].sort(
        (a, b) => b.mountPoint.length - a.mountPoint.length
      );
      for (const m of sorted) {
        if (m.mountPoint === "/" || norm === m.mountPoint || norm.startsWith(`${m.mountPoint}/`)) {
          return m.driver;
        }
      }
    }
    if ("id" in this.vfs && "capabilities" in this.vfs) {
      return this.vfs as unknown as SchemanixDriver;
    }
    return null;
  }

  getManualTopic(name: string): CommandManualSpec | null {
    if (name in COMMAND_SPECS) {
      return COMMAND_SPECS[name];
    }
    for (const driver of this.getMountedDrivers()) {
      const match = driver.manualTopics?.find((t) => t.name === name);
      if (match) {
        return {
          name: match.name,
          summary: match.summary,
          synopsis: match.synopsis,
          options: match.options,
          notes: match.notes,
          examples: match.examples
        };
      }
    }
    return null;
  }

  async resolveCommandTarget(
    name: string,
    signal?: AbortSignal
  ): Promise<ResolvedCommandTarget | null> {
    if (!name) return null;

    if (name.includes("/")) {
      const targetPath = resolvePath(this.cwd, name, this.env.HOME);
      if (targetPath.startsWith("/bin/")) {
        const base = targetPath.slice(5);
        if (base && !base.includes("/") && this.builtins.has(base)) {
          return { kind: "builtin", commandName: base, path: `/bin/${base}` };
        }
      }
      try {
        const st = await this.vfs.stat(targetPath, signal);
        if (st.type === "file") {
          return { kind: "script", path: targetPath };
        }
      } catch {
        return null;
      }
      return null;
    }

    const pathEnv = this.env.PATH ?? "/bin:/local/bin";
    const pathDirs = pathEnv
      .split(":")
      .map((s) => s.trim())
      .filter(Boolean);

    for (const rawDir of pathDirs) {
      const dir = resolvePath(this.cwd, rawDir, this.env.HOME);
      if (dir === "/bin") {
        if (this.builtins.has(name)) {
          return { kind: "builtin", commandName: name, path: `/bin/${name}` };
        }
        continue;
      }
      const candidate = resolvePath(dir, name, this.env.HOME);
      try {
        const st = await this.vfs.stat(candidate, signal);
        if (st.type === "file") {
          return { kind: "script", path: candidate };
        }
      } catch {
        // Continue scanning next $PATH directory
      }
    }

    return null;
  }

  private formatHelpIfRequested(cmdName: string, args: string[]): string | null {
    if (cmdName === "echo") return null;
    const preDash: string[] = [];
    for (const arg of args) {
      if (arg === "--") break;
      preDash.push(arg);
    }
    if (!preDash.includes("-h") && !preDash.includes("--help")) {
      return null;
    }
    const spec = getCommandSpec(cmdName, this.getCommandNames());
    if (preDash.includes("-j") || preDash.includes("--json")) {
      return `${JSON.stringify(spec, null, 2)}\n`;
    }
    if (preDash.includes("-y") || preDash.includes("--yaml")) {
      return convertJsonYaml(JSON.stringify(spec), "json", "yaml");
    }
    return formatCommandManual(spec);
  }

  private async invokeTarget(
    target: ResolvedCommandTarget,
    args: string[],
    ctx: ShellCommandContext
  ): Promise<number> {
    if (target.kind === "builtin") {
      const helpText = this.formatHelpIfRequested(target.commandName, args);
      if (helpText !== null) {
        ctx.writeOut(helpText);
        return 0;
      }
      const handler = this.builtins.get(target.commandName);
      if (!handler) {
        ctx.writeErr(`${target.commandName}: command not found\n`);
        return 127;
      }
      return handler(args, ctx);
    }

    return this.executeScriptFile(target.path, args, ctx);
  }

  private async executeScriptFile(
    scriptPath: string,
    args: string[],
    ctx: ShellCommandContext
  ): Promise<number> {
    if (this.scriptDepth >= 16) {
      ctx.writeErr(`${scriptPath}: script recursion limit exceeded (16)\n`);
      return 1;
    }

    const raw = await this.vfs.readFile(scriptPath, "utf-8", ctx.signal);
    const content = typeof raw === "string" ? raw : textDecoder.decode(raw);
    const activeLines = content
      .split(/\r?\n/)
      .filter((line) => {
        const t = line.trim();
        return t.length > 0 && !t.startsWith("#");
      })
      .join("\n");

    if (!activeLines.trim()) {
      return 0;
    }

    const positionalKeys = new Set<string>(["0", "#", "@", "*"]);
    for (let i = 1; i <= args.length; i++) positionalKeys.add(String(i));
    for (const k of Object.keys(this.env)) {
      if (/^[0-9]+$/.test(k)) positionalKeys.add(k);
    }

    const savedPositional = new Map<string, string | undefined>();
    for (const key of positionalKeys) {
      savedPositional.set(key, key in this.env ? this.env[key] : undefined);
      if (/^[0-9]+$/.test(key)) {
        delete this.env[key];
      }
    }

    this.env["0"] = scriptPath;
    this.env["#"] = String(args.length);
    this.env["@"] = args.join(" ");
    this.env["*"] = args.join(" ");
    for (let i = 0; i < args.length; i++) {
      this.env[String(i + 1)] = args[i];
    }

    this.scriptDepth += 1;
    try {
      const result = await this.execute(activeLines, {
        signal: ctx.signal,
        stdin: ctx.stdin,
        color: ctx.useColor,
        onStdout: (chunk) => ctx.writeOut(chunk),
        onStderr: (chunk) => ctx.writeErr(chunk),
        recordHistory: false
      });
      return result.exitCode;
    } finally {
      this.scriptDepth -= 1;
      for (const [key, prev] of savedPositional.entries()) {
        if (prev === undefined) {
          delete this.env[key];
        } else {
          this.env[key] = prev;
        }
      }
    }
  }

  async pageStep(promptText: string, signal?: AbortSignal): Promise<PagerAction | null> {
    if (!this.readPagerActionHook) return null;
    return this.readPagerActionHook(promptText, signal);
  }

  setHomeUser(username: string): void {
    const clean = username.trim() || "me";
    const nextHome = `/home/${clean}`;
    this.env.USER = clean;
    this.env.HOME = nextHome;
    if (this.cwd === "/" || this.cwd === "/home") {
      this.cwd = nextHome;
      this.env.PWD = nextHome;
      this.env.OLDPWD = nextHome;
    }
    this.syncHomeRcMount();
    this.bindDriverEnvs();
  }

  private bindDriverEnvs(): void {
    const getter = (key: string): string | undefined => this.env[key];
    for (const driver of this.getMountedDrivers()) {
      driver.bindEnv?.(getter);
    }
  }

  formatPromptPath(): string {
    const home = this.env.HOME;
    if (!home || home === "/") return this.cwd;
    if (this.cwd === home) return "~";
    if (this.cwd.startsWith(`${home}/`)) {
      return `~${this.cwd.slice(home.length)}`;
    }
    return this.cwd;
  }

  reportProgress(event: BatchProgressEvent): void {
    this.onProgressHook?.(event);
  }

  async triggerDownloadArchive(payload: ArchiveDownloadPayload): Promise<boolean> {
    if (!this.onDownloadArchiveHook) return false;
    await this.onDownloadArchiveHook(payload);
    return true;
  }

  registerCommand(name: string, handler: ShellCommandHandler): void {
    this.builtins.set(name, handler);
  }

  setCwd(nextPath: string): void {
    const norm = normalizePath(nextPath);
    this.env.OLDPWD = this.cwd;
    this.cwd = norm;
    this.env.PWD = norm;
  }

  /**
   * Re-syncs `$PWD` (and `OLDPWD` if affected) when the current directory or an ancestor is renamed.
   */
  syncMovedCwd(oldPath: string, newPath: string): void {
    const normOld = normalizePath(oldPath);
    const normNew = normalizePath(newPath);
    const oldPrefix = normOld === "/" ? "/" : `${normOld}/`;

    const rewriteIfMoved = (p: string): string | null => {
      const normP = normalizePath(p);
      if (normP === normOld) return normNew;
      if (normP.startsWith(oldPrefix)) {
        return `${normNew}${normP.slice(normOld.length)}`;
      }
      return null;
    };

    const nextCwd = rewriteIfMoved(this.cwd);
    if (nextCwd !== null) {
      this.cwd = nextCwd;
      this.env.PWD = nextCwd;
    }
    if (this.env.OLDPWD) {
      const nextOldPwd = rewriteIfMoved(this.env.OLDPWD);
      if (nextOldPwd !== null) {
        this.env.OLDPWD = nextOldPwd;
      }
    }
  }

  /**
   * Executes a single command directly with pre-expanded arguments (used by `xargs`, `watch`, etc.).
   */
  async executeCommand(
    name: string,
    args: string[],
    options: ShellExecOptions = {}
  ): Promise<ShellExecResult> {
    if (options.signal?.aborted) {
      const msg = `${name}: aborted\n`;
      options.onStderr?.(msg);
      return { exitCode: 130, stdout: "", stderr: msg };
    }

    let targetName = name;
    let combinedArgs = [...args];
    const seen = new Set<string>();

    while (this.aliases.has(targetName) && !seen.has(targetName)) {
      seen.add(targetName);
      const rawAlias = this.aliases.get(targetName);
      if (!rawAlias) break;
      try {
        const parsed = this.parser.parse(rawAlias);
        if (parsed.length !== 1 || parsed[0].pipelines.length !== 1) break;
        const cmds = parsed[0].pipelines[0].commands;
        if (cmds.length !== 1 || !cmds[0].name) break;
        targetName = cmds[0].name;
        combinedArgs = [...cmds[0].args, ...combinedArgs];
      } catch {
        break;
      }
    }

    const target = await this.resolveCommandTarget(targetName, options.signal) ??
      (!targetName.includes("/") && this.builtins.has(targetName)
        ? ({ kind: "builtin", commandName: targetName, path: `/bin/${targetName}` } as const)
        : null);
    if (!target) {
      const msg = `${targetName}: command not found\n`;
      options.onStderr?.(msg);
      return { exitCode: 127, stdout: "", stderr: msg };
    }

    let stdout = "";
    let stderr = "";
    const colorWanted = options.color ?? this.colorDefault;
    const size = this.getTerminalSizeHook?.() ?? { cols: 80, rows: 24 };

    try {
      const exitCode = await this.invokeTarget(target, combinedArgs, {
        session: this,
        stdin: options.stdin ?? "",
        signal: options.signal,
        useColor: colorWanted,
        isPiped: false,
        columns: Math.max(20, size.cols || 80),
        rows: Math.max(5, size.rows || 24),
        writeOut: (t) => {
          stdout += t;
          options.onStdout?.(t);
        },
        writeErr: (t) => {
          stderr += t;
          options.onStderr?.(t);
        }
      });
      if (exitCode !== 0 && targetName !== "feedback") {
        this.lastFailure = {
          commandLine: combinedArgs.length > 0 ? `${targetName} ${combinedArgs.join(" ")}` : targetName,
          commandName: targetName,
          exitCode,
          stderr: stderr.slice(0, 240),
          cwd: this.cwd
        };
      }

      return { exitCode, stdout, stderr };
    } catch (err) {
      if (options.signal?.aborted) {
        const msg = `${targetName}: aborted\n`;
        options.onStderr?.(msg);
        return { exitCode: 130, stdout, stderr: `${stderr}${msg}` };
      }
      const msg = err instanceof Error ? err.message : String(err);
      const errOut = `${targetName}: ${msg}\n`;
      options.onStderr?.(errOut);
      return { exitCode: 1, stdout, stderr: `${stderr}${errOut}` };
    }
  }

  clearScreen(): boolean {
    if (this.onClear) {
      this.onClear();
      return true;
    }
    return false;
  }

  async confirmAction(promptText: string, signal?: AbortSignal): Promise<boolean | null> {
    if (!this.confirmHook) return null;
    return this.confirmHook(promptText, signal);
  }

  async editFile(
    filePath: string,
    initialContent: string,
    signal?: AbortSignal,
    options?: EditorOpenOptions
  ): Promise<string | null> {
    if (!this.openEditorHook) return null;
    return this.openEditorHook(filePath, initialContent, signal, options);
  }

  async runCommandSubstitution(
    commandLine: string,
    signal?: AbortSignal,
    onStderr?: (chunk: string) => void
  ): Promise<{ stdout: string; exitCode: number }> {
    if (this.commandSubDepth >= 16) {
      const msg = "command substitution recursion limit exceeded (16)\n";
      onStderr?.(msg);
      return { stdout: "", exitCode: 1 };
    }
    const prevExit = this.lastExitCode;
    this.commandSubDepth += 1;
    try {
      const res = await this.execute(commandLine, {
        signal,
        color: false,
        recordHistory: false,
        onStderr
      });
      return {
        stdout: res.stdout.replace(/(?:\r?\n)+$/, ""),
        exitCode: res.exitCode
      };
    } finally {
      this.commandSubDepth -= 1;
      this.lastExitCode = prevExit;
    }
  }

  private expandCommandAlias(cmd: ShellCommand): ShellCommand {
    let current = cmd;
    const seen = new Set<string>();

    while (
      current.name &&
      !current.nameWord?.segments.some((s) => s.commandSub !== undefined) &&
      this.aliases.has(current.name) &&
      !seen.has(current.name)
    ) {
      seen.add(current.name);
      const rawAlias = this.aliases.get(current.name);
      if (!rawAlias) break;

      let parsedStatements;
      try {
        parsedStatements = this.parser.parse(rawAlias);
      } catch {
        break;
      }
      if (parsedStatements.length !== 1 || parsedStatements[0].pipelines.length !== 1) {
        break;
      }
      const cmds = parsedStatements[0].pipelines[0].commands;
      if (cmds.length !== 1) break;

      const ac = cmds[0];
      const acWords =
        ac.words && ac.words.length > 0
          ? ac.words
          : ac.args.map((a) => ({
              text: a,
              value: a,
              singleQuoted: false,
              doubleQuoted: false,
              hasUnquotedGlob: /[*?[\]]/.test(a),
              segments: [{ value: a, quoted: "none" as const, hasGlob: /[*?[\]]/.test(a) }]
            }));
      const curWords =
        current.words && current.words.length > 0
          ? current.words
          : current.args.map((a) => ({
              text: a,
              value: a,
              singleQuoted: false,
              doubleQuoted: false,
              hasUnquotedGlob: /[*?[\]]/.test(a),
              segments: [{ value: a, quoted: "none" as const, hasGlob: /[*?[\]]/.test(a) }]
            }));

      current = {
        name: ac.name,
        nameWord: ac.nameWord,
        args: [...ac.args, ...current.args],
        words: [...acWords, ...curWords],
        redirects: [...ac.redirects, ...current.redirects],
        ...(current.env ? { env: current.env, envWords: current.envWords } : {})
      };
    }

    return current;
  }

  private async runCommand(
    rawCmd: ShellCommand,
    stdin: string,
    useColor: boolean,
    isPiped: boolean,
    isFinalStage: boolean,
    onStdout?: (chunk: string) => void,
    onStderr?: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<ShellExecResult> {
    const cmd = this.expandCommandAlias(rawCmd);
    if (signal?.aborted) {
      const msg = `${cmd.name || "shell"}: aborted\n`;
      onStderr?.(msg);
      return { exitCode: 130, stdout: "", stderr: msg };
    }

    let stderr = "";
    const onSubStderr = (chunk: string) => {
      stderr += chunk;
      onStderr?.(chunk);
    };

    // Bare variable assignments (e.g. FOO=bar or X=$(idof)) without a command name set session env
    if (!cmd.name && cmd.env) {
      let lastSubExitCode = 0;
      for (const [k, v] of Object.entries(cmd.env)) {
        const res = await expandSingleWord(cmd.envWords?.[k], v, this, signal, onSubStderr);
        this.env[k] = res.value;
        if (res.exitCode !== 0) {
          lastSubExitCode = res.exitCode;
        }
      }
      this.lastExitCode = lastSubExitCode;
      return { exitCode: lastSubExitCode, stdout: "", stderr };
    }

    const savedEnvEntries: Array<[string, string | undefined]> = [];
    if (cmd.env) {
      for (const [k, v] of Object.entries(cmd.env)) {
        savedEnvEntries.push([k, k in this.env ? this.env[k] : undefined]);
        const res = await expandSingleWord(cmd.envWords?.[k], v, this, signal, onSubStderr);
        this.env[k] = res.value;
      }
    }

    const restoreCommandEnv = () => {
      for (let idx = savedEnvEntries.length - 1; idx >= 0; idx--) {
        const [k, prev] = savedEnvEntries[idx];
        if (prev === undefined) {
          delete this.env[k];
        } else {
          this.env[k] = prev;
        }
      }
    };

    let effectiveCmdName = cmd.name;
    if (cmd.nameWord?.segments.some((s) => s.commandSub !== undefined || s.value.includes("$"))) {
      const nameRes = await expandSingleWord(cmd.nameWord, cmd.name, this, signal, onSubStderr);
      effectiveCmdName = nameRes.value;
    }

    const resolvedTarget =
      (await this.resolveCommandTarget(effectiveCmdName, signal)) ??
      (!effectiveCmdName.includes("/") && this.builtins.has(effectiveCmdName)
        ? ({ kind: "builtin", commandName: effectiveCmdName, path: `/bin/${effectiveCmdName}` } as const)
        : null);
    if (!resolvedTarget) {
      restoreCommandEnv();
      const nameForMsg = effectiveCmdName || cmd.name;
      const hint = getUnknownCommandHint(nameForMsg);
      const msg = hint
        ? `${nameForMsg}: command not found (tip: ${hint})\n`
        : `${nameForMsg}: command not found\n`;
      this.lastFailure = {
        commandLine: cmd.args.length > 0 ? `${nameForMsg} ${cmd.args.join(" ")}` : nameForMsg,
        commandName: nameForMsg,
        exitCode: 127,
        stderr: msg.slice(0, 240),
        cwd: this.cwd
      };
      onStderr?.(msg);
      return { exitCode: 127, stdout: "", stderr: `${stderr}${msg}` };
    }

    let effectiveStdin = stdin;
    const outputRedirects: Array<{ kind: ">" | ">>"; targetPath: string }> = [];

    try {
      for (const redir of cmd.redirects) {
        const redirRes = await expandSingleWord(
          redir.word,
          redir.target,
          this,
          signal,
          onSubStderr
        );
        const targetPath = resolvePath(this.cwd, redirRes.value, this.env.HOME);
        if (redir.kind === "<") {
          const content = await this.vfs.readFile(targetPath, "utf-8", signal);
          effectiveStdin = typeof content === "string" ? content : textDecoder.decode(content);
        } else if (redir.kind === ">" || redir.kind === ">>") {
          outputRedirects.push({ kind: redir.kind, targetPath });
        }
      }
    } catch (err) {
      restoreCommandEnv();
      const msg = err instanceof Error ? err.message : String(err);
      const errOut = `${effectiveCmdName}: ${msg}\n`;
      onStderr?.(errOut);
      return { exitCode: 1, stdout: "", stderr: `${stderr}${errOut}` };
    }

    let stdout = "";
    const {
      args: expandedArgs,
      subFailed,
      lastSubExitCode
    } = await expandCommandWordsWithMeta(cmd, this, signal, onSubStderr);

    if (
      effectiveCmdName === "cd" &&
      (cmd.words?.length ?? 0) > 0 &&
      expandedArgs.length === 0 &&
      subFailed
    ) {
      restoreCommandEnv();
      return { exitCode: lastSubExitCode || 1, stdout: "", stderr };
    }

    const size = this.getTerminalSizeHook?.() ?? { cols: 80, rows: 24 };
    const streamStdout = isFinalStage && outputRedirects.length === 0 ? onStdout : undefined;

    try {
      const exitCode = await this.invokeTarget(resolvedTarget, expandedArgs, {
        session: this,
        stdin: effectiveStdin,
        signal,
        useColor: useColor && outputRedirects.length === 0,
        isPiped: isPiped || outputRedirects.length > 0,
        columns: Math.max(20, size.cols || 80),
        rows: Math.max(5, size.rows || 24),
        writeOut: (t) => {
          stdout += t;
          streamStdout?.(t);
        },
        writeErr: (t) => {
          stderr += t;
          onStderr?.(t);
        }
      });

      if (exitCode === 0 && outputRedirects.length > 0) {
        for (const redir of outputRedirects) {
          if (redir.kind === ">") {
            await this.vfs.writeFile(redir.targetPath, stdout, signal);
          } else {
            let existing = "";
            try {
              const raw = await this.vfs.readFile(redir.targetPath, "utf-8", signal);
              existing = typeof raw === "string" ? raw : textDecoder.decode(raw);
            } catch {
              existing = "";
            }
            await this.vfs.writeFile(redir.targetPath, existing + stdout, signal);
          }
        }
        stdout = "";
      }

      if (exitCode !== 0 && effectiveCmdName !== "feedback") {
        this.lastFailure = {
          commandLine:
            expandedArgs.length > 0 ? `${effectiveCmdName} ${expandedArgs.join(" ")}` : effectiveCmdName,
          commandName: effectiveCmdName,
          exitCode,
          stderr: stderr.slice(0, 240),
          cwd: this.cwd
        };
      }

      return { exitCode, stdout, stderr };
    } catch (err) {
      if (signal?.aborted) {
        const msg = `${effectiveCmdName}: aborted\n`;
        onStderr?.(msg);
        return { exitCode: 130, stdout, stderr: `${stderr}${msg}` };
      }
      const msg = err instanceof Error ? err.message : String(err);
      const errOut = `${effectiveCmdName}: ${msg}\n`;
      onStderr?.(errOut);
      return { exitCode: 1, stdout, stderr: `${stderr}${errOut}` };
    } finally {
      restoreCommandEnv();
    }
  }

  async sourceFile(
    virtualPath: string,
    signal?: AbortSignal,
    silentIfMissing = false
  ): Promise<ShellExecResult> {
    const resolved = resolvePath(this.cwd, virtualPath, this.env.HOME);
    let raw: string | Uint8Array;
    try {
      raw = await this.vfs.readFile(resolved, "utf-8", signal);
    } catch (err) {
      if (silentIfMissing && err instanceof VFSError && err.code === "ENOENT") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      throw err;
    }

    const content = typeof raw === "string" ? raw : textDecoder.decode(raw);
    const activeLines = content
      .split(/\r?\n/)
      .filter((line) => {
        const t = line.trim();
        return t.length > 0 && !t.startsWith("#");
      })
      .join("\n");

    if (!activeLines.trim()) {
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    return this.execute(activeLines, { signal, recordHistory: false });
  }

  async loadStartupFiles(signal?: AbortSignal, force = false): Promise<void> {
    if (this.startupLoaded && !force) return;
    this.startupLoaded = true;
    if (this.env.HOME && this.env.HOME !== "/") {
      try {
        const raw = await this.vfs.readFile(`${this.env.HOME}/settings`, "utf-8", signal);
        const text = typeof raw === "string" ? raw : textDecoder.decode(raw);
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const schemanixBlock = (parsed as Record<string, unknown>).schemanix;
          if (schemanixBlock && typeof schemanixBlock === "object" && !Array.isArray(schemanixBlock)) {
            const vars = (schemanixBlock as Record<string, unknown>).env;
            if (vars && typeof vars === "object" && !Array.isArray(vars)) {
              for (const [k, v] of Object.entries(vars as Record<string, unknown>)) {
                if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === "string") {
                  this.env[k] = v;
                }
              }
            }
          }
        }
      } catch {
        // Ignore missing or unreadable ~/settings
      }
    }
    await this.sourceFile("/etc/bashrc", signal, true).catch(() => undefined);
    if (this.env.HOME && this.env.HOME !== "/") {
      await this.sourceFile(`${this.env.HOME}/.bashrc`, signal, true).catch(() => undefined);
    }
  }

  async persistEnvVars(
    entries: Record<string, string>,
    signal?: AbortSignal
  ): Promise<{ targetPath: string }> {
    const keys = Object.keys(entries);
    if (this.env.HOME && this.env.HOME !== "/") {
      const settingsPath = `${this.env.HOME}/settings`;
      try {
        const raw = await this.vfs.readFile(settingsPath, "utf-8", signal);
        const text = typeof raw === "string" ? raw : textDecoder.decode(raw);
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const root = { ...(parsed as Record<string, unknown>) };
          const prevSchemanix =
            root.schemanix && typeof root.schemanix === "object" && !Array.isArray(root.schemanix)
              ? { ...(root.schemanix as Record<string, unknown>) }
              : {};
          const prevEnv =
            prevSchemanix.env && typeof prevSchemanix.env === "object" && !Array.isArray(prevSchemanix.env)
              ? { ...(prevSchemanix.env as Record<string, unknown>) }
              : {};
          for (const k of keys) {
            prevEnv[k] = entries[k];
          }
          prevSchemanix.env = prevEnv;
          root.schemanix = prevSchemanix;
          await this.vfs.writeFile(settingsPath, `${JSON.stringify(root, null, 2)}\n`, signal);
          return { targetPath: settingsPath };
        }
      } catch {
        // Fall back to ~/.bashrc if ~/settings is absent or read-only
      }
    }

    const rcPath =
      this.env.HOME && this.env.HOME !== "/" ? `${this.env.HOME}/.bashrc` : "/etc/bashrc";
    let existing = "";
    try {
      const raw = await this.vfs.readFile(rcPath, "utf-8", signal);
      existing = typeof raw === "string" ? raw : textDecoder.decode(raw);
    } catch {
      existing = "";
    }

    const remainingLines = existing
      .split(/\r?\n/)
      .filter((line) => {
        const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/);
        return !(match && match[1] in entries);
      });
    while (remainingLines.length > 0 && remainingLines[remainingLines.length - 1] === "") {
      remainingLines.pop();
    }
    for (const k of keys) {
      remainingLines.push(`export ${k}=${shellQuoteName(entries[k])}`);
    }
    await this.vfs.writeFile(rcPath, `${remainingLines.join("\n")}\n`, signal);
    return { targetPath: rcPath };
  }

  clearHistory(): void {
    this.history.length = 0;
    if (this.persistence) {
      try {
        this.persistence.removeItem?.(HISTORY_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    }
  }

  async execute(commandLine: string, options: ShellExecOptions = {}): Promise<ShellExecResult> {
    const trimmed = commandLine.trim();
    if (!trimmed) {
      return { exitCode: this.lastExitCode, stdout: "", stderr: "" };
    }

    if (options.recordHistory !== false) {
      this.history.push(trimmed);
      if (this.history.length > MAX_HISTORY_ENTRIES) {
        this.history.splice(0, this.history.length - MAX_HISTORY_ENTRIES);
      }
      if (this.persistence) {
        try {
          this.persistence.setItem(HISTORY_STORAGE_KEY, JSON.stringify(this.history));
        } catch {
          // Ignore storage quota/serialization errors
        }
      }
    }

    let statements;
    try {
      statements = this.parser.parse(commandLine);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const errOut = `${msg}\n`;
      options.onStderr?.(errOut);
      this.lastExitCode = 2;
      return { exitCode: 2, stdout: "", stderr: errOut };
    }

    if (statements.length === 0) {
      return { exitCode: 0, stdout: "", stderr: "" };
    }

    const colorWanted = options.color ?? this.colorDefault;
    let totalStdout = "";
    let totalStderr = "";
    let exitCode = 0;

    for (let sIdx = 0; sIdx < statements.length; sIdx++) {
      const stmt = statements[sIdx];
      for (let pIdx = 0; pIdx < stmt.pipelines.length; pIdx++) {
        const pipeline = stmt.pipelines[pIdx];
        if (options.signal?.aborted) {
          const msg = "Interrupted\n";
          options.onStderr?.(msg);
          this.lastExitCode = 130;
          return { exitCode: 130, stdout: totalStdout, stderr: totalStderr + msg };
        }

        if (pipeline.logicalOp === "&&" && exitCode !== 0) continue;
        if (pipeline.logicalOp === "||" && exitCode === 0) continue;

        let pipeInput = sIdx === 0 && pIdx === 0 ? options.stdin ?? "" : "";
        for (let i = 0; i < pipeline.commands.length; i++) {
          const cmd = pipeline.commands[i];
          const isFinalStage = i === pipeline.commands.length - 1;
          const res = await this.runCommand(
            cmd,
            pipeInput,
            colorWanted && isFinalStage,
            !isFinalStage,
            isFinalStage,
            options.onStdout,
            options.onStderr,
            options.signal
          );
          totalStderr += res.stderr;
          exitCode = res.exitCode;
          pipeInput = res.stdout;
        }
        totalStdout += pipeInput;
      }
    }

    this.lastExitCode = exitCode;
    return { exitCode, stdout: totalStdout, stderr: totalStderr };
  }

  /**
   * Computes quote- and escape-aware path completions for the trailing token of an interactive command line.
   */
  async complete(linePrefix: string, signal?: AbortSignal): Promise<TabCompletionResult> {
    const parsedToken = extractCompletionToken(linePrefix);
    const { token, quoteMode, cmdName } = parsedToken;
    const unescapedToken = unescapeCompletionToken(token, quoteMode);
    const slashIdx = unescapedToken.lastIndexOf("/");

    if (slashIdx === -1 && unescapedToken.startsWith("~") && unescapedToken !== "~" && quoteMode === "none") {
      try {
        const homeEntries = await this.vfs.readdir("/home", signal);
        const prefix = unescapedToken.slice(1);
        const completions = homeEntries
          .filter((e) => e.type === "directory" && e.name.startsWith(prefix))
          .map((e) => `~${escapeBackslashSegment(e.name)}/`)
          .sort();
        return { completions, token };
      } catch {
        return { completions: [], token };
      }
    }

    let logicalDirPrefix = "";
    let logicalBasePrefix = unescapedToken;
    if (slashIdx !== -1) {
      logicalDirPrefix = unescapedToken.slice(0, slashIdx + 1);
      logicalBasePrefix = unescapedToken.slice(slashIdx + 1);
    }

    const rawDirPrefix = sliceRawDirPrefix(token, quoteMode);
    const targetDir = logicalDirPrefix
      ? resolvePath(
          this.cwd,
          logicalDirPrefix === "/"
            ? "/"
            : logicalDirPrefix === "~/"
              ? "~"
              : logicalDirPrefix.slice(0, -1),
          this.env.HOME
        )
      : this.cwd;

    try {
      let entries: Awaited<ReturnType<SchemanixFileSystem["readdir"]>> = [];
      try {
        entries = await this.vfs.readdir(targetDir, signal);
      } catch (err) {
        if (
          !(
            err instanceof VFSError &&
            err.code === "E2BIG" &&
            typeof this.vfs.completePath === "function"
          )
        ) {
          throw err;
        }
      }

      const completions: string[] = [];
      const seenNames = new Set<string>();

      for (const entry of entries) {
        if (!logicalBasePrefix.startsWith(".") && entry.name.startsWith(".")) continue;
        if (!entry.name.startsWith(logicalBasePrefix)) continue;

        let isNavigable =
          entry.type === "directory" || (cmdName === "cd" && isJsonModeTag(entry.modeTag));
        if (entry.type === "symlink") {
          try {
            const st = await this.vfs.stat(
              `${targetDir === "/" ? "" : targetDir}/${entry.name}`,
              signal
            );
            isNavigable =
              st.type === "directory" || (cmdName === "cd" && isJsonModeTag(st.modeTag));
          } catch {
            isNavigable = false;
          }
        }
        const suffix = isNavigable ? "/" : "";
        seenNames.add(entry.name);
        completions.push(
          formatCompletedToken(rawDirPrefix, logicalDirPrefix, entry.name, suffix, quoteMode)
        );
      }

      if (logicalBasePrefix.length > 0 && typeof this.vfs.completePath === "function") {
        try {
          const dynamic = await this.vfs.completePath(targetDir, logicalBasePrefix, signal);
          if (Array.isArray(dynamic)) {
            for (const item of dynamic) {
              const isDir = item.endsWith("/");
              const entryName = isDir ? item.slice(0, -1) : item;
              if (!entryName || seenNames.has(entryName)) continue;
              if (!logicalBasePrefix.startsWith(".") && entryName.startsWith(".")) continue;
              seenNames.add(entryName);
              completions.push(
                formatCompletedToken(
                  rawDirPrefix,
                  logicalDirPrefix,
                  entryName,
                  isDir ? "/" : "",
                  quoteMode
                )
              );
            }
          }
        } catch {
          // Ignore driver completion errors and return static matches
        }
      }

      completions.sort();
      return { completions, token };
    } catch {
      return { completions: [], token };
    }
  }
}

function extractCompletionToken(linePrefix: string): {
  token: string;
  quoteMode: "none" | "single" | "double";
  cmdName: string;
} {
  let tokenStart = 0;
  let quoteMode: "none" | "single" | "double" = "none";
  let inSpace = true;
  let firstTokenEnd = -1;

  for (let i = 0; i < linePrefix.length; i++) {
    const ch = linePrefix[i];
    if (quoteMode === "single") {
      if (ch === "'") quoteMode = "none";
      continue;
    }
    if (quoteMode === "double") {
      if (ch === "\\" && i + 1 < linePrefix.length) {
        i++;
        continue;
      }
      if (ch === '"') quoteMode = "none";
      continue;
    }
    if (ch === "\\" && i + 1 < linePrefix.length) {
      if (inSpace) {
        tokenStart = i;
        inSpace = false;
      }
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      if (inSpace) {
        tokenStart = i;
        inSpace = false;
      }
      quoteMode = ch === "'" ? "single" : "double";
      continue;
    }
    if (/\s/.test(ch)) {
      if (!inSpace && firstTokenEnd === -1) {
        firstTokenEnd = i;
      }
      inSpace = true;
      tokenStart = i + 1;
      continue;
    }
    if (inSpace) {
      tokenStart = i;
      inSpace = false;
    }
  }

  const token = inSpace ? "" : linePrefix.slice(tokenStart);
  const firstWordRaw =
    firstTokenEnd === -1 ? linePrefix.trim() : linePrefix.slice(0, firstTokenEnd).trim();
  const cmdName = firstWordRaw.replace(/^['"]|['"]$/g, "");
  return { token, quoteMode, cmdName };
}

function unescapeCompletionToken(token: string, quoteMode: "none" | "single" | "double"): string {
  if (quoteMode === "single") {
    return token.startsWith("'") ? token.slice(1) : token;
  }
  if (quoteMode === "double") {
    const body = token.startsWith('"') ? token.slice(1) : token;
    return body.replace(/\\(["$`\\])/g, "$1");
  }
  let out = "";
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      else out += ch;
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < token.length) {
        out += token[++i];
      } else if (ch === '"') {
        inDouble = false;
      } else {
        out += ch;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === "\\" && i + 1 < token.length) {
      out += token[++i];
    } else {
      out += ch;
    }
  }
  return out;
}

function sliceRawDirPrefix(token: string, quoteMode: "none" | "single" | "double"): string {
  if (quoteMode !== "none") return "";
  let lastSlash = -1;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < token.length) i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === "/") lastSlash = i;
  }
  return lastSlash === -1 ? "" : token.slice(0, lastSlash + 1);
}

function escapeBackslashSegment(name: string): string {
  if (/[\x00-\x1f\x7f]/.test(name)) {
    return shellQuoteName(name);
  }
  return name.replace(/[ \t!"#$%&'()*;<=>?[\\\]^`{|}~]/g, "\\$&");
}

function formatCompletedToken(
  rawDirPrefix: string,
  logicalDirPrefix: string,
  entryName: string,
  suffix: string,
  quoteMode: "none" | "single" | "double"
): string {
  if (quoteMode === "single") {
    const full = `${logicalDirPrefix}${entryName}`;
    return `'${full.replace(/'/g, "'\\''")}'${suffix}`;
  }
  if (quoteMode === "double") {
    const full = `${logicalDirPrefix}${entryName}`;
    return `"${full.replace(/(["$`\\])/g, "\\$1")}"${suffix}`;
  }
  return `${rawDirPrefix}${escapeBackslashSegment(entryName)}${suffix}`;
}
