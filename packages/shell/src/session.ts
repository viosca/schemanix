import { normalizePath, resolvePath, type SchemanixFileSystem } from "@schemanix/core";
import { createDefaultBuiltins } from "./builtins.js";
import { expandCommandWords, expandStringValue } from "./expand.js";
import { defaultShellParser, type ShellCommand, type ShellParser } from "./index.js";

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
  onClear?: () => void;
  onProgress?: (event: BatchProgressEvent) => void;
  onDownloadArchive?: (payload: ArchiveDownloadPayload) => void | Promise<void>;
  confirm?: (promptText: string, signal?: AbortSignal) => Promise<boolean>;
  openEditor?: (
    filePath: string,
    initialContent: string,
    signal?: AbortSignal
  ) => Promise<string | null>;
}

export interface ShellExecOptions {
  signal?: AbortSignal;
  stdin?: string;
  color?: boolean;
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
  private readonly parser: ShellParser;
  private readonly colorDefault: boolean;
  private readonly onClear?: () => void;
  private readonly onProgressHook?: (event: BatchProgressEvent) => void;
  private readonly onDownloadArchiveHook?: (
    payload: ArchiveDownloadPayload
  ) => void | Promise<void>;
  private readonly confirmHook?: (promptText: string, signal?: AbortSignal) => Promise<boolean>;
  private readonly openEditorHook?: (
    filePath: string,
    initialContent: string,
    signal?: AbortSignal
  ) => Promise<string | null>;
  private readonly builtins = createDefaultBuiltins();

  cwd: string;
  lastExitCode = 0;

  constructor(options: ShellSessionOptions) {
    this.vfs = options.vfs;
    this.parser = options.parser ?? defaultShellParser;
    this.colorDefault = options.color ?? false;
    this.onClear = options.onClear;
    this.onProgressHook = options.onProgress;
    this.onDownloadArchiveHook = options.onDownloadArchive;
    this.confirmHook = options.confirm;
    this.openEditorHook = options.openEditor;

    const home = normalizePath(options.home ?? "/");
    this.cwd = normalizePath(options.cwd ?? "/");
    this.env = {
      HOME: home,
      PWD: this.cwd,
      OLDPWD: this.cwd,
      USER: options.user ?? "schemanix",
      ...(options.env ?? {})
    };
  }

  get hasEditor(): boolean {
    return typeof this.openEditorHook === "function";
  }

  get hasDownloadArchive(): boolean {
    return typeof this.onDownloadArchiveHook === "function";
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
    signal?: AbortSignal
  ): Promise<string | null> {
    if (!this.openEditorHook) return null;
    return this.openEditorHook(filePath, initialContent, signal);
  }

  private async runCommand(
    cmd: ShellCommand,
    stdin: string,
    useColor: boolean,
    signal?: AbortSignal
  ): Promise<ShellExecResult> {
    if (signal?.aborted) {
      return { exitCode: 130, stdout: "", stderr: `${cmd.name}: aborted\n` };
    }

    const handler = this.builtins.get(cmd.name);
    if (!handler) {
      return { exitCode: 127, stdout: "", stderr: `${cmd.name}: command not found\n` };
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
      const msg = err instanceof Error ? err.message : String(err);
      return { exitCode: 1, stdout: "", stderr: `${cmd.name}: ${msg}\n` };
    }

    let stdout = "";
    let stderr = "";
    const expandedArgs = await expandCommandWords(cmd, this, signal);

    try {
      const exitCode = await handler(expandedArgs, {
        session: this,
        stdin: effectiveStdin,
        signal,
        useColor: useColor && outputRedirects.length === 0,
        writeOut: (t) => {
          stdout += t;
        },
        writeErr: (t) => {
          stderr += t;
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
        return { exitCode: 130, stdout, stderr: `${stderr}${cmd.name}: aborted\n` };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { exitCode: 1, stdout, stderr: `${stderr}${cmd.name}: ${msg}\n` };
    }
  }

  async execute(commandLine: string, options: ShellExecOptions = {}): Promise<ShellExecResult> {
    const trimmed = commandLine.trim();
    if (!trimmed) {
      return { exitCode: this.lastExitCode, stdout: "", stderr: "" };
    }

    this.history.push(trimmed);

    let statements;
    try {
      statements = this.parser.parse(commandLine);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastExitCode = 2;
      return { exitCode: 2, stdout: "", stderr: `${msg}\n` };
    }

    const colorWanted = options.color ?? this.colorDefault;
    let totalStdout = "";
    let totalStderr = "";
    let exitCode = 0;

    for (const stmt of statements) {
      for (const pipeline of stmt.pipelines) {
        if (options.signal?.aborted) {
          this.lastExitCode = 130;
          return { exitCode: 130, stdout: totalStdout, stderr: totalStderr + "Interrupted\n" };
        }

        if (pipeline.logicalOp === "&&" && exitCode !== 0) continue;
        if (pipeline.logicalOp === "||" && exitCode === 0) continue;

        let pipeInput = options.stdin ?? "";
        for (let i = 0; i < pipeline.commands.length; i++) {
          const cmd = pipeline.commands[i];
          const isFinalStage = i === pipeline.commands.length - 1;
          const res = await this.runCommand(
            cmd,
            pipeInput,
            colorWanted && isFinalStage,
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
   * Computes path completions for the trailing token of an interactive command line.
   */
  async complete(linePrefix: string, signal?: AbortSignal): Promise<TabCompletionResult> {
    const match = linePrefix.match(/(?:^|\s)([^\s]*)$/);
    const token = match ? match[1] : "";
    const slashIdx = token.lastIndexOf("/");

    let dirPrefix = "";
    let basePrefix = token;
    if (slashIdx !== -1) {
      dirPrefix = token.slice(0, slashIdx + 1);
      basePrefix = token.slice(slashIdx + 1);
    }

    const targetDir = dirPrefix
      ? resolvePath(
          this.cwd,
          dirPrefix === "/" ? "/" : dirPrefix === "~/" ? "~" : dirPrefix.slice(0, -1),
          this.env.HOME
        )
      : this.cwd;

    try {
      const entries = await this.vfs.readdir(targetDir, signal);
      const completions: string[] = [];

      for (const entry of entries) {
        if (!basePrefix.startsWith(".") && entry.name.startsWith(".")) continue;
        if (!entry.name.startsWith(basePrefix)) continue;

        let isDir = entry.type === "directory";
        if (entry.type === "symlink") {
          try {
            const st = await this.vfs.stat(`${targetDir === "/" ? "" : targetDir}/${entry.name}`, signal);
            isDir = st.type === "directory";
          } catch {
            isDir = false;
          }
        }
        completions.push(`${dirPrefix}${entry.name}${isDir ? "/" : ""}`);
      }

      completions.sort();
      return { completions, token };
    } catch {
      return { completions: [], token };
    }
  }
}
