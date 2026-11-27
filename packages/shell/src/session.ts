import {
  VFSError,
  isJsonModeTag,
  normalizePath,
  resolvePath,
  type SchemanixDriver,
  type SchemanixFileSystem
} from "@schemanix/core";
import { ShellBinDriver } from "./bin-driver.js";
import { createDefaultBuiltins } from "./builtins.js";
import { expandCommandWords, expandStringValue } from "./expand.js";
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

const textDecoder = new TextDecoder();

/**
 * Stateful POSIX-like shell session executing parsed Shell IR against a SchemanixFileSystem.
 */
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

  cwd: string;
  lastExitCode = 0;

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

    const home = normalizePath(options.home ?? "/");
    this.cwd = normalizePath(options.cwd ?? "/");
    this.env = {
      HOME: home,
      PWD: this.cwd,
      OLDPWD: this.cwd,
      PATH: "/bin",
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

    const handler = this.builtins.get(targetName);
    if (!handler) {
      const msg = `${targetName}: command not found\n`;
      options.onStderr?.(msg);
      return { exitCode: 127, stdout: "", stderr: msg };
    }

    let stdout = "";
    let stderr = "";
    const colorWanted = options.color ?? this.colorDefault;
    const size = this.getTerminalSizeHook?.() ?? { cols: 80, rows: 24 };

    try {
      const exitCode = await handler(combinedArgs, {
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

  private expandCommandAlias(cmd: ShellCommand): ShellCommand {
    let current = cmd;
    const seen = new Set<string>();

    while (this.aliases.has(current.name) && !seen.has(current.name)) {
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
        args: [...ac.args, ...current.args],
        words: [...acWords, ...curWords],
        redirects: [...ac.redirects, ...current.redirects]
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

    // Bare variable assignments (e.g. FOO=bar) without a command name set session env
    if (!cmd.name && cmd.env) {
      for (const [k, v] of Object.entries(cmd.env)) {
        this.env[k] = expandStringValue(v, this);
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    }

    const savedEnvEntries: Array<[string, string | undefined]> = [];
    if (cmd.env) {
      for (const [k, v] of Object.entries(cmd.env)) {
        savedEnvEntries.push([k, k in this.env ? this.env[k] : undefined]);
        this.env[k] = expandStringValue(v, this);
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

    const handler = this.builtins.get(cmd.name);
    if (!handler) {
      restoreCommandEnv();
      const msg = `${cmd.name}: command not found\n`;
      onStderr?.(msg);
      return { exitCode: 127, stdout: "", stderr: msg };
    }

    let effectiveStdin = stdin;
    const outputRedirects: Array<{ kind: ">" | ">>"; targetPath: string }> = [];

    try {
      for (const redir of cmd.redirects) {
        const expandedTarget = expandStringValue(redir.target, this);
        const targetPath = resolvePath(this.cwd, expandedTarget, this.env.HOME);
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
      const errOut = `${cmd.name}: ${msg}\n`;
      onStderr?.(errOut);
      return { exitCode: 1, stdout: "", stderr: errOut };
    }

    let stdout = "";
    let stderr = "";
    const expandedArgs = await expandCommandWords(cmd, this, signal);

    const size = this.getTerminalSizeHook?.() ?? { cols: 80, rows: 24 };
    const streamStdout = isFinalStage && outputRedirects.length === 0 ? onStdout : undefined;

    try {
      const exitCode = await handler(expandedArgs, {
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

      return { exitCode, stdout, stderr };
    } catch (err) {
      if (signal?.aborted) {
        const msg = `${cmd.name}: aborted\n`;
        onStderr?.(msg);
        return { exitCode: 130, stdout, stderr: `${stderr}${msg}` };
      }
      const msg = err instanceof Error ? err.message : String(err);
      const errOut = `${cmd.name}: ${msg}\n`;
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
    await this.sourceFile("/etc/bashrc", signal, true).catch(() => undefined);
    if (this.env.HOME && this.env.HOME !== "/") {
      await this.sourceFile(`${this.env.HOME}/.bashrc`, signal, true).catch(() => undefined);
    }
  }

  async execute(commandLine: string, options: ShellExecOptions = {}): Promise<ShellExecResult> {
    const trimmed = commandLine.trim();
    if (!trimmed) {
      return { exitCode: this.lastExitCode, stdout: "", stderr: "" };
    }

    if (options.recordHistory !== false) {
      this.history.push(trimmed);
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
      const entries = await this.vfs.readdir(targetDir, signal);
      const completions: string[] = [];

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
        completions.push(
          formatCompletedToken(rawDirPrefix, logicalDirPrefix, entry.name, suffix, quoteMode)
        );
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
