import {
  VFSError,
  basename,
  dirname,
  joinPath,
  normalizePath,
  resolvePath,
  splitPath,
  type SchemanixFileSystem,
  type VFSDirEntry
} from "@schemanix/core";
import { parsePosixFlags } from "./index.js";
import type { BatchProgressEvent, ShellCommandContext, ShellCommandHandler } from "./session.js";

function formatSize(bytes: number, human: boolean): string {
  if (!human) return String(bytes);
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatDate(date?: Date): string {
  const d = date && !Number.isNaN(date.getTime()) ? date : new Date(0);
  const mon = MONTHS[d.getUTCMonth()];
  const day = String(d.getUTCDate()).padStart(2, " ");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${mon} ${day} ${hh}:${mm}`;
}

function colorizeName(entry: VFSDirEntry, useColor: boolean): string {
  if (!useColor) return entry.name;
  if (entry.type === "directory") return `\x1b[1;34m${entry.name}\x1b[0m`;
  if (entry.type === "symlink") return `\x1b[36m${entry.name}\x1b[0m`;
  return entry.name;
}

function formatMode(type: VFSDirEntry["type"]): string {
  if (type === "directory") return "drwxr-xr-x";
  if (type === "symlink") return "lrwxrwxrwx";
  return "-rw-r--r--";
}

function formatLongEntries(entries: VFSDirEntry[], user: string, human: boolean, useColor: boolean): string {
  const sizes = entries.map((e) => formatSize(e.size ?? 0, human));
  const maxSizeWidth = Math.max(1, ...sizes.map((s) => s.length));
  const lines = entries.map((entry, idx) => {
    const mode = formatMode(entry.type);
    const sizeStr = sizes[idx].padStart(maxSizeWidth, " ");
    const dateStr = formatDate(entry.mtime);
    const display = colorizeName(entry, useColor);
    const linkSuffix = entry.type === "symlink" && entry.target ? ` -> ${entry.target}` : "";
    return `${mode}  1 ${user}  ${sizeStr}  ${dateStr}  ${display}${linkSuffix}`;
  });
  return lines.length > 0 ? lines.join("\n") + "\n" : "";
}

async function listTarget(
  targetArg: string | undefined,
  flags: Record<string, unknown>,
  ctx: ShellCommandContext,
  showHeader: boolean
): Promise<string> {
  const { session, signal } = ctx;
  const resolved = resolvePath(session.cwd, targetArg ?? ".", session.env.HOME);
  const linkStat = await session.vfs.lstat(resolved, signal);
  let targetStat = linkStat;
  if (linkStat.type === "symlink") {
    try {
      targetStat = await session.vfs.stat(resolved, signal);
    } catch {
      targetStat = linkStat;
    }
  }

  const user = session.env.USER || "schemanix";
  const useColor = ctx.useColor;
  const long = Boolean(flags.long);
  const showAll = Boolean(flags.all);
  const human = Boolean(flags["human-readable"]);
  const onePerLine = Boolean(flags.one);

  if (targetStat.type !== "directory") {
    const entry: VFSDirEntry = {
      name: targetArg ?? resolved,
      type: linkStat.type,
      size: linkStat.size,
      mtime: linkStat.mtime,
      target: linkStat.target
    };
    if (long) {
      return formatLongEntries([entry], user, human, useColor);
    }
    return `${colorizeName(entry, useColor)}\n`;
  }

  const rawEntries = await session.vfs.readdir(resolved, signal);
  const visible = rawEntries
    .filter((e) => showAll || !e.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));

  const entries: VFSDirEntry[] = showAll
    ? [
        { name: ".", type: "directory", size: 0, mtime: targetStat.mtime },
        { name: "..", type: "directory", size: 0, mtime: targetStat.mtime },
        ...visible
      ]
    : visible;

  const prefix = showHeader ? `${targetArg}:\n` : "";
  if (entries.length === 0) return prefix;

  if (long) {
    return prefix + formatLongEntries(entries, user, human, useColor);
  }
  if (onePerLine) {
    return prefix + entries.map((e) => colorizeName(e, useColor)).join("\n") + "\n";
  }
  return prefix + entries.map((e) => colorizeName(e, useColor)).join("  ") + "\n";
}

function formatGrepError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Registers the standard Session 1 read-only & navigation POSIX builtins.
 */
export function createDefaultBuiltins(): Map<string, ShellCommandHandler> {
  const map = new Map<string, ShellCommandHandler>();

  map.set("pwd", async (_args, ctx) => {
    ctx.writeOut(`${ctx.session.cwd}\n`);
    return 0;
  });

  map.set("cd", async (args, ctx) => {
    if (args.length > 1) {
      ctx.writeErr("cd: too many arguments\n");
      return 1;
    }

    const arg = args[0];
    let target: string;
    let printTarget = false;

    if (!arg) {
      target = normalizePath(ctx.session.env.HOME || "/");
    } else if (arg === "-") {
      target = ctx.session.env.OLDPWD || ctx.session.cwd;
      printTarget = true;
    } else {
      target = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
    }

    const st = await ctx.session.vfs.stat(target, ctx.signal);
    if (st.type !== "directory") {
      throw VFSError.enotdir(arg ?? target);
    }

    ctx.session.setCwd(target);
    if (printTarget) {
      ctx.writeOut(`${target}\n`);
    }
    return 0;
  });

  map.set("ls", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "long|l": false,
      "all|a": false,
      "one|1": false,
      "human-readable|h": false
    });

    if (parsed.errors.length > 0) {
      ctx.writeErr(`ls: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const targets = parsed.operands.length > 0 ? parsed.operands : [undefined];
    const multi = targets.length > 1;
    let exitCode = 0;

    for (let i = 0; i < targets.length; i++) {
      try {
        const out = await listTarget(targets[i], parsed.flags, ctx, multi);
        ctx.writeOut(out);
        if (multi && i < targets.length - 1 && out) {
          ctx.writeOut("\n");
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.writeErr(`ls: ${msg}\n`);
        exitCode = 1;
      }
    }

    return exitCode;
  });

  map.set("cat", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "number|n": false
    });

    if (parsed.errors.length > 0) {
      ctx.writeErr(`cat: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const numberLines = Boolean(parsed.flags.number);
    let lineCounter = 1;

    const emitText = (text: string) => {
      if (!numberLines) {
        ctx.writeOut(text);
        return;
      }
      const lines = text.split("\n");
      const out: string[] = [];
      for (let i = 0; i < lines.length; i++) {
        if (i === lines.length - 1 && lines[i] === "") {
          out.push("");
        } else {
          out.push(`${String(lineCounter++).padStart(6, " ")}\t${lines[i]}`);
        }
      }
      ctx.writeOut(out.join("\n"));
    };

    const targets = parsed.operands.length > 0 ? parsed.operands : ["-"];
    let exitCode = 0;

    for (const target of targets) {
      if (target === "-") {
        emitText(ctx.stdin);
        continue;
      }
      try {
        const resolved = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
        const content = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
        const str = typeof content === "string" ? content : new TextDecoder().decode(content);
        emitText(str);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.writeErr(`cat: ${msg}\n`);
        exitCode = 1;
      }
    }

    return exitCode;
  });

  map.set("grep", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "ignore-case|i": false,
      "line-number|n": false,
      "recursive|r": false,
      "dereference-recursive|R": false,
      "invert-match|v": false,
      "files-with-matches|l": false,
      "count|c": false
    });

    if (parsed.errors.length > 0) {
      ctx.writeErr(`grep: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    if (parsed.operands.length === 0) {
      ctx.writeErr("grep: missing search pattern\n");
      return 2;
    }

    const pattern = parsed.operands[0];
    const fileArgs = parsed.operands.slice(1);
    const ignoreCase = Boolean(parsed.flags["ignore-case"]);
    const showLineNum = Boolean(parsed.flags["line-number"]);
    const recursive = Boolean(parsed.flags.recursive);
    const derefRecursive = Boolean(parsed.flags["dereference-recursive"]);
    const invert = Boolean(parsed.flags["invert-match"]);
    const filesOnly = Boolean(parsed.flags["files-with-matches"]);
    const countOnly = Boolean(parsed.flags.count);

    let regex: RegExp;
    try {
      regex = new RegExp(pattern, ignoreCase ? "i" : "");
    } catch (err) {
      ctx.writeErr(`grep: invalid regex '${pattern}': ${formatGrepError(err)}\n`);
      return 2;
    }

    let matchedAny = false;
    let hadError = false;

    const searchContent = (label: string | null, content: string) => {
      const lines = content.split(/\r?\n/);
      if (lines.length > 0 && lines[lines.length - 1] === "") {
        lines.pop();
      }
      let count = 0;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const isMatch = regex.test(line) !== invert;
        if (!isMatch) continue;
        count++;
        matchedAny = true;

        if (filesOnly) {
          if (label) ctx.writeOut(`${label}\n`);
          return;
        }
        if (!countOnly) {
          const prefixParts: string[] = [];
          if (label) prefixParts.push(label);
          if (showLineNum) prefixParts.push(String(i + 1));
          const prefix = prefixParts.length > 0 ? `${prefixParts.join(":")}:` : "";
          ctx.writeOut(`${prefix}${line}\n`);
        }
      }

      if (countOnly) {
        ctx.writeOut(label ? `${label}:${count}\n` : `${count}\n`);
      }
    };

    if (fileArgs.length === 0) {
      searchContent(null, ctx.stdin);
      return matchedAny ? 0 : 1;
    }

    const isRecursive = recursive || derefRecursive;
    const filesToSearch: Array<{ display: string; absPath: string }> = [];
    const visitedDirs = new Set<string>();

    const walk = async (display: string, absPath: string, isRootArg: boolean) => {
      const st = derefRecursive
        ? await ctx.session.vfs.stat(absPath, ctx.signal)
        : await ctx.session.vfs.lstat(absPath, ctx.signal);

      if (st.type === "symlink") {
        if (!derefRecursive && !isRootArg) return;
        const targetStat = await ctx.session.vfs.stat(absPath, ctx.signal);
        if (targetStat.type === "directory") {
          if (!isRecursive) {
            ctx.writeErr(`grep: ${display}: Is a directory\n`);
            hadError = true;
            return;
          }
          if (visitedDirs.has(absPath)) return;
          visitedDirs.add(absPath);
          const entries = await ctx.session.vfs.readdir(absPath, ctx.signal);
          for (const e of entries) {
            await walk(joinPath(display, e.name), joinPath(absPath, e.name), false);
          }
          return;
        }
        filesToSearch.push({ display, absPath });
        return;
      }

      if (st.type === "directory") {
        if (!isRecursive) {
          ctx.writeErr(`grep: ${display}: Is a directory\n`);
          hadError = true;
          return;
        }
        if (visitedDirs.has(absPath)) return;
        visitedDirs.add(absPath);
        const entries = await ctx.session.vfs.readdir(absPath, ctx.signal);
        for (const e of entries) {
          const childDisplay = display.endsWith("/") ? `${display}${e.name}` : `${display}/${e.name}`;
          await walk(childDisplay, joinPath(absPath, e.name), false);
        }
        return;
      }

      filesToSearch.push({ display, absPath });
    };

    for (const arg of fileArgs) {
      if (arg === "-") {
        filesToSearch.push({ display: "(standard input)", absPath: "-" });
        continue;
      }
      try {
        const abs = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
        await walk(arg, abs, true);
      } catch (err) {
        ctx.writeErr(`grep: ${arg}: ${formatGrepError(err)}\n`);
        hadError = true;
      }
    }

    const showFilename = fileArgs.length > 1 || isRecursive;
    for (const file of filesToSearch) {
      if (ctx.signal?.aborted) {
        throw new Error("Aborted");
      }
      if (file.absPath === "-") {
        searchContent(showFilename ? file.display : null, ctx.stdin);
        continue;
      }
      try {
        const raw = await ctx.session.vfs.readFile(file.absPath, "utf-8", ctx.signal);
        const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
        searchContent(showFilename ? file.display : null, text);
      } catch (err) {
        ctx.writeErr(`grep: ${file.display}: ${formatGrepError(err)}\n`);
        hadError = true;
      }
    }

    if (hadError && !matchedAny) return 2;
    return matchedAny ? 0 : 1;
  });

  map.set("echo", async (args, ctx) => {
    const parsed = parsePosixFlags(args, { "n": false }, { unknownFlags: "operand" });
    const text = parsed.operands.join(" ");
    ctx.writeOut(parsed.flags.n ? text : `${text}\n`);
    return 0;
  });

  map.set("clear", async (_args, ctx) => {
    if (ctx.session.clearScreen()) {
      return 0;
    }
    ctx.writeOut("\x1b[2J\x1b[H");
    return 0;
  });

  map.set("history", async (_args, ctx) => {
    const lines = ctx.session.history.map((cmd, idx) => `${String(idx + 1).padStart(5, " ")}  ${cmd}`);
    if (lines.length > 0) {
      ctx.writeOut(lines.join("\n") + "\n");
    }
    return 0;
  });

  map.set("env", async (_args, ctx) => {
    const lines = Object.keys(ctx.session.env)
      .sort()
      .map((k) => `${k}=${ctx.session.env[k]}`);
    if (lines.length > 0) {
      ctx.writeOut(lines.join("\n") + "\n");
    }
    return 0;
  });

  map.set("export", async (args, ctx) => {
    if (args.length === 0) {
      const lines = Object.keys(ctx.session.env)
        .sort()
        .map((k) => `export ${k}=${ctx.session.env[k]}`);
      if (lines.length > 0) ctx.writeOut(lines.join("\n") + "\n");
      return 0;
    }

    const isAllEnvAssignments = args.every((arg) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg));
    if (isAllEnvAssignments) {
      for (const arg of args) {
        const eq = arg.indexOf("=");
        const key = arg.slice(0, eq);
        const val = arg.slice(eq + 1);
        ctx.session.env[key] = val;
      }
      return 0;
    }

    const parsed = parsePosixFlags(args, {
      "format|f=s": ""
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`export: ${parsed.errors.join("; ")}\n`);
      return 2;
    }
    if (parsed.operands.length < 1 || parsed.operands.length > 2) {
      ctx.writeErr("export: usage: export [-f json] <src> [dest]\n");
      return 1;
    }

    const srcArg = parsed.operands[0];
    const destArg = parsed.operands[1] ? normalizeScpTarget(parsed.operands[1]) : undefined;
    const resolvedSrc = resolvePath(ctx.session.cwd, normalizeScpTarget(srcArg), ctx.session.env.HOME);
    const resolvedDest = destArg ? resolvePath(ctx.session.cwd, destArg, ctx.session.env.HOME) : undefined;
    const formatFlag = String(parsed.flags.format || "").toLowerCase();
    const wantsJson =
      formatFlag === "json" ||
      !resolvedDest ||
      resolvedDest.toLowerCase().endsWith(".json");

    if (formatFlag && formatFlag !== "json" && formatFlag !== "dir") {
      ctx.writeErr(`export: unsupported format '${formatFlag}' (expected 'json' or 'dir')\n`);
      return 2;
    }

    try {
      const files = await collectExportFiles(ctx.session.vfs, resolvedSrc, ctx.signal);
      if (!wantsJson && resolvedDest) {
        await ensureDirRecursive(ctx.session.vfs, resolvedDest, ctx.signal);
        const dirs = new Set<string>();
        const jobs: BatchFileJob[] = files.map((f) => {
          const dstPath = joinPath(resolvedDest, f.relPath);
          dirs.add(dirname(dstPath));
          return {
            srcPath: f.absPath,
            dstPath,
            relLabel: f.relPath
          };
        });
        for (const d of dirs) {
          await ensureDirRecursive(ctx.session.vfs, d, ctx.signal);
        }
        await runBatchFileJobs(jobs, "export", ctx);
        ctx.writeOut(`[+] Exported ${files.length} file${files.length === 1 ? "" : "s"} to ${destArg}.\n`);
        return 0;
      }

      const exportedEntries: Array<{ path: string; content: string }> = [];
      for (let i = 0; i < files.length; i++) {
        if (ctx.signal?.aborted) throw VFSError.eintr(resolvedSrc);
        const f = files[i];
        const raw = await ctx.session.vfs.readFile(f.absPath, "utf-8", ctx.signal);
        const content = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
        exportedEntries.push({ path: f.relPath, content });
        ctx.session.reportProgress({
          operation: "export",
          completed: i + 1,
          total: files.length,
          currentPath: f.absPath
        });
      }

      const archiveText =
        JSON.stringify(
          {
            schemanixArchive: 1,
            format: "json",
            exportedAt: new Date().toISOString(),
            root: resolvedSrc,
            files: exportedEntries
          },
          null,
          2
        ) + "\n";

      if (resolvedDest) {
        await ensureDirRecursive(ctx.session.vfs, dirname(resolvedDest), ctx.signal);
        await ctx.session.vfs.writeFile(resolvedDest, archiveText, ctx.signal);
        ctx.writeOut(
          `[+] Exported ${exportedEntries.length} file${exportedEntries.length === 1 ? "" : "s"} to ${destArg}.\n`
        );
        return 0;
      }

      const fileName = `${basename(resolvedSrc) || "schemanix-export"}.json`;
      if (
        await ctx.session.triggerDownloadArchive({
          filename: fileName,
          content: archiveText,
          mimeType: "application/json"
        })
      ) {
        ctx.writeOut(
          `[+] Prepared download '${fileName}' (${exportedEntries.length} file${exportedEntries.length === 1 ? "" : "s"}).\n`
        );
        return 0;
      }

      ctx.writeOut(archiveText);
      return 0;
    } catch (err) {
      ctx.writeErr(`export: ${srcArg}: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  });

  map.set("import", async (args, ctx) => {
    if (args.length < 1 || args.length > 2) {
      ctx.writeErr("import: usage: import <src> [dest]\n");
      return 1;
    }

    const srcArg = args[0];
    const destArg = args[1] ? normalizeScpTarget(args[1]) : ctx.session.cwd;
    const resolvedSrc = resolvePath(ctx.session.cwd, normalizeScpTarget(srcArg), ctx.session.env.HOME);
    const resolvedDest = resolvePath(ctx.session.cwd, destArg, ctx.session.env.HOME);

    try {
      const st = await ctx.session.vfs.stat(resolvedSrc, ctx.signal);
      if (st.type === "directory") {
        const files = await collectExportFiles(ctx.session.vfs, resolvedSrc, ctx.signal);
        const jobs: BatchFileJob[] = files.map((f) => ({
          srcPath: f.absPath,
          dstPath: joinPath(resolvedDest, f.relPath),
          relLabel: f.relPath
        }));
        const dirs = new Set<string>();
        for (const job of jobs) {
          dirs.add(dirname(job.dstPath));
        }
        for (const d of dirs) {
          await ensureDirRecursive(ctx.session.vfs, d, ctx.signal);
        }
        await runBatchFileJobs(jobs, "import", ctx);
        ctx.writeOut(`[+] Imported ${jobs.length} file${jobs.length === 1 ? "" : "s"} into ${destArg}.\n`);
        return 0;
      }

      const raw = await ctx.session.vfs.readFile(resolvedSrc, "utf-8", ctx.signal);
      const text = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);

      let parsedArchive: { schemanixArchive?: unknown; files?: Array<{ path?: unknown; content?: unknown }> } | null =
        null;
      if (resolvedSrc.toLowerCase().endsWith(".json") || text.trimStart().startsWith("{")) {
        try {
          const candidate = JSON.parse(text) as {
            schemanixArchive?: unknown;
            files?: Array<{ path?: unknown; content?: unknown }>;
          };
          if (candidate && candidate.schemanixArchive === 1 && Array.isArray(candidate.files)) {
            parsedArchive = candidate;
          }
        } catch {
          parsedArchive = null;
        }
      }

      if (parsedArchive && parsedArchive.files) {
        const writeJobs: Array<{ dstPath: string; content: string }> = [];
        for (const item of parsedArchive.files) {
          if (typeof item?.path !== "string" || typeof item?.content !== "string") {
            throw VFSError.einval(resolvedSrc, "EINVAL: invalid archive entry");
          }
          const cleanRel = sanitizeArchiveRelativePath(item.path);
          writeJobs.push({
            dstPath: joinPath(resolvedDest, cleanRel),
            content: item.content
          });
        }

        const dirs = new Set<string>();
        for (const j of writeJobs) dirs.add(dirname(j.dstPath));
        for (const d of dirs) await ensureDirRecursive(ctx.session.vfs, d, ctx.signal);

        await runBatchWriteJobs(writeJobs, "import", ctx);
        ctx.writeOut(
          `[+] Imported ${writeJobs.length} file${writeJobs.length === 1 ? "" : "s"} from ${srcArg}.\n`
        );
        return 0;
      }

      let targetFile = resolvedDest;
      try {
        const dstStat = await ctx.session.vfs.stat(resolvedDest, ctx.signal);
        if (dstStat.type === "directory") {
          targetFile = joinPath(resolvedDest, basename(resolvedSrc));
        }
      } catch {
        await ensureDirRecursive(ctx.session.vfs, dirname(resolvedDest), ctx.signal);
      }

      await ctx.session.vfs.writeFile(targetFile, text, ctx.signal);
      ctx.session.reportProgress({
        operation: "import",
        completed: 1,
        total: 1,
        currentPath: targetFile
      });
      ctx.writeOut(`[+] Imported 1 file into ${destArg}.\n`);
      return 0;
    } catch (err) {
      ctx.writeErr(`import: ${srcArg}: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  });

  map.set("mkdir", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "parents|p": false
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`mkdir: ${parsed.errors.join("; ")}\n`);
      return 2;
    }
    if (parsed.operands.length === 0) {
      ctx.writeErr("mkdir: missing operand\n");
      return 1;
    }

    const parents = Boolean(parsed.flags.parents);
    let exitCode = 0;

    for (const arg of parsed.operands) {
      const resolved = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
      try {
        if (parents) {
          await ensureDirRecursive(ctx.session.vfs, resolved, ctx.signal);
        } else {
          await ctx.session.vfs.mkdir(resolved, ctx.signal);
        }
      } catch (err) {
        ctx.writeErr(`mkdir: cannot create directory '${arg}': ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }

    return exitCode;
  });

  map.set("rmdir", async (args, ctx) => {
    if (args.length === 0) {
      ctx.writeErr("rmdir: missing operand\n");
      return 1;
    }
    let exitCode = 0;
    for (const arg of args) {
      const resolved = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
      try {
        await ctx.session.vfs.rmdir(resolved, ctx.signal);
      } catch (err) {
        ctx.writeErr(`rmdir: failed to remove '${arg}': ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }
    return exitCode;
  });

  map.set("touch", async (args, ctx) => {
    if (args.length === 0) {
      ctx.writeErr("touch: missing file operand\n");
      return 1;
    }
    let exitCode = 0;
    for (const arg of args) {
      const resolved = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
      try {
        await ctx.session.vfs.stat(resolved, ctx.signal);
      } catch (err) {
        if (err instanceof VFSError && err.code === "ENOENT") {
          await ctx.session.vfs.writeFile(resolved, "", ctx.signal);
        } else {
          ctx.writeErr(`touch: ${arg}: ${err instanceof Error ? err.message : String(err)}\n`);
          exitCode = 1;
        }
      }
    }
    return exitCode;
  });

  map.set("rm", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "force|f": false,
      "interactive|i": false,
      "recursive|r": false,
      "dereference-recursive|R": false
    });

    if (parsed.errors.length > 0) {
      ctx.writeErr(`rm: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    if (parsed.operands.length === 0) {
      if (parsed.flags.force) return 0;
      ctx.writeErr("rm: missing operand\n");
      return 1;
    }

    const force = Boolean(parsed.flags.force);
    const interactive = Boolean(parsed.flags.interactive);
    const recursive = Boolean(parsed.flags.recursive || parsed.flags["dereference-recursive"]);
    const requireConfirm = interactive || !force;
    let exitCode = 0;

    for (const arg of parsed.operands) {
      const resolved = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
      try {
        const st = await ctx.session.vfs.lstat(resolved, ctx.signal);
        if (st.type === "directory" && !recursive) {
          ctx.writeErr(`rm: cannot remove '${arg}': Is a directory\n`);
          exitCode = 1;
          continue;
        }

        if (requireConfirm) {
          const confirmed = await ctx.session.confirmAction(`rm: remove '${arg}'? [y/N] `, ctx.signal);
          if (confirmed === null) {
            ctx.writeErr(
              `rm: refusing to remove '${arg}' without confirmation in non-interactive mode (pass -f to force)\n`
            );
            exitCode = 1;
            continue;
          }
          if (!confirmed) {
            continue;
          }
        }

        if (st.type === "directory") {
          await ctx.session.vfs.rmdir(resolved, ctx.signal);
        } else {
          await ctx.session.vfs.unlink(resolved, ctx.signal);
        }
      } catch (err) {
        if (force && err instanceof VFSError && err.code === "ENOENT") {
          continue;
        }
        ctx.writeErr(`rm: cannot remove '${arg}': ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }

    return exitCode;
  });

  map.set("mv", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "force|f": false,
      "interactive|i": false
    });

    if (parsed.errors.length > 0) {
      ctx.writeErr(`mv: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    if (parsed.operands.length < 2) {
      ctx.writeErr("mv: missing destination file operand\n");
      return 1;
    }

    const srcs = parsed.operands.slice(0, -1);
    const destArg = parsed.operands[parsed.operands.length - 1];
    const resolvedDest = resolvePath(ctx.session.cwd, destArg, ctx.session.env.HOME);

    let destIsDir = false;
    try {
      const destStat = await ctx.session.vfs.stat(resolvedDest, ctx.signal);
      destIsDir = destStat.type === "directory";
    } catch {
      destIsDir = false;
    }

    if (srcs.length > 1 && !destIsDir) {
      ctx.writeErr(`mv: target '${destArg}' is not a directory\n`);
      return 1;
    }

    let exitCode = 0;
    for (const srcArg of srcs) {
      const resolvedSrc = resolvePath(ctx.session.cwd, srcArg, ctx.session.env.HOME);
      const targetPath = destIsDir ? joinPath(resolvedDest, basename(resolvedSrc)) : resolvedSrc === resolvedDest ? resolvedDest : resolvedDest;
      try {
        await ctx.session.vfs.rename(resolvedSrc, targetPath, ctx.signal);
      } catch (err) {
        if (
          err instanceof VFSError &&
          err.code === "ENOTSUP" &&
          /cross-(mount|container)/i.test(err.message)
        ) {
          const data = await ctx.session.vfs.readFile(resolvedSrc, "binary", ctx.signal);
          await ctx.session.vfs.writeFile(targetPath, data, ctx.signal);
          await ctx.session.vfs.unlink(resolvedSrc, ctx.signal);
        } else {
          ctx.writeErr(`mv: ${srcArg}: ${err instanceof Error ? err.message : String(err)}\n`);
          exitCode = 1;
        }
      }
    }

    return exitCode;
  });

const BATCH_COPY_CONCURRENCY = 4;
const batchTextDecoder = new TextDecoder();

interface BatchFileJob {
  srcPath: string;
  dstPath: string;
  relLabel?: string;
}

interface ExportFileEntry {
  absPath: string;
  relPath: string;
}

function normalizeScpTarget(raw: string): string {
  const match = raw.match(/^(?:[A-Za-z0-9_.-]+@)?local:(.*)$/i);
  if (!match) return raw;
  const sub = match[1].replace(/^\/+/, "");
  return sub ? `/local/${sub}` : "/local";
}

function sanitizeArchiveRelativePath(rel: string): string {
  const cleaned = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length === 0 || parts.some((seg) => seg === "." || seg === "..")) {
    throw VFSError.eacces(rel, `EACCES: unsafe archive entry path '${rel}'`);
  }
  return parts.join("/");
}

async function ensureDirRecursive(
  vfs: SchemanixFileSystem,
  targetDir: string,
  signal?: AbortSignal
): Promise<void> {
  const norm = normalizePath(targetDir);
  if (norm === "/") return;
  const segments = splitPath(norm);
  let cur = "/";
  for (const seg of segments) {
    if (signal?.aborted) throw VFSError.eintr(cur);
    cur = joinPath(cur, seg);
    try {
      const st = await vfs.stat(cur, signal);
      if (st.type !== "directory") {
        throw VFSError.enotdir(cur);
      }
    } catch (err) {
      if (err instanceof VFSError && err.code === "ENOENT") {
        try {
          await vfs.mkdir(cur, signal);
        } catch (mkdirErr) {
          if (!(mkdirErr instanceof VFSError && (mkdirErr.code === "EEXIST" || mkdirErr.code === "ENOTSUP"))) {
            throw mkdirErr;
          }
        }
      } else {
        throw err;
      }
    }
  }
}

async function collectExportFiles(
  vfs: SchemanixFileSystem,
  srcPath: string,
  signal?: AbortSignal
): Promise<ExportFileEntry[]> {
  const st = await vfs.stat(srcPath, signal);
  if (st.type !== "directory") {
    return [{ absPath: srcPath, relPath: basename(srcPath) }];
  }

  const out: ExportFileEntry[] = [];
  const walk = async (dirPath: string, relPrefix: string): Promise<void> => {
    if (signal?.aborted) throw VFSError.eintr(dirPath);
    const entries = await vfs.readdir(dirPath, signal);
    for (const e of entries) {
      if (e.type === "symlink") continue;
      const childAbs = joinPath(dirPath, e.name);
      const childRel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      if (e.type === "directory") {
        await walk(childAbs, childRel);
      } else {
        out.push({ absPath: childAbs, relPath: childRel });
      }
    }
  };
  await walk(srcPath, "");
  return out;
}

async function runWithWorkerPool<T>(
  items: ReadonlyArray<T>,
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  if (items.length === 0) return;
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  const runners = Array.from({ length: workerCount }, async () => {
    while (true) {
      if (signal?.aborted) {
        throw VFSError.eintr("", "EINTR: operation aborted");
      }
      const current = nextIdx++;
      if (current >= items.length) return;
      await worker(items[current], current);
    }
  });

  await Promise.all(runners);
}

async function runBatchFileJobs(
  jobs: ReadonlyArray<BatchFileJob>,
  operation: BatchProgressEvent["operation"],
  ctx: ShellCommandContext
): Promise<void> {
  let completed = 0;
  const total = jobs.length;
  await runWithWorkerPool(
    jobs,
    BATCH_COPY_CONCURRENCY,
    async (job) => {
      const data = await ctx.session.vfs.readFile(job.srcPath, "binary", ctx.signal);
      await ctx.session.vfs.writeFile(job.dstPath, data, ctx.signal);
      completed++;
      ctx.session.reportProgress({
        operation,
        completed,
        total,
        currentPath: job.dstPath
      });
    },
    ctx.signal
  );
}

async function runBatchWriteJobs(
  jobs: ReadonlyArray<{ dstPath: string; content: string }>,
  operation: BatchProgressEvent["operation"],
  ctx: ShellCommandContext
): Promise<void> {
  let completed = 0;
  const total = jobs.length;
  await runWithWorkerPool(
    jobs,
    BATCH_COPY_CONCURRENCY,
    async (job) => {
      await ctx.session.vfs.writeFile(job.dstPath, job.content, ctx.signal);
      completed++;
      ctx.session.reportProgress({
        operation,
        completed,
        total,
        currentPath: job.dstPath
      });
    },
    ctx.signal
  );
}

async function executeCopyCommand(
  cmdName: "cp" | "scp",
  args: string[],
  ctx: ShellCommandContext
): Promise<number> {
  const parsed = parsePosixFlags(args, {
    "recursive|r": false,
    "dereference-recursive|R": false
  });

  if (parsed.errors.length > 0) {
    ctx.writeErr(`${cmdName}: ${parsed.errors.join("; ")}\n`);
    return 2;
  }

  if (parsed.operands.length < 2) {
    ctx.writeErr(`${cmdName}: missing destination file operand\n`);
    return 1;
  }

  const recursive = Boolean(parsed.flags.recursive);
  const derefRecursive = Boolean(parsed.flags["dereference-recursive"]);
  const allowDir = recursive || derefRecursive;
  const normalizeArg = (raw: string): string => (cmdName === "scp" ? normalizeScpTarget(raw) : raw);

  const srcs = parsed.operands.slice(0, -1);
  const rawDestArg = parsed.operands[parsed.operands.length - 1];
  const normalizedDestArg = normalizeArg(rawDestArg);
  const resolvedDest = resolvePath(ctx.session.cwd, normalizedDestArg, ctx.session.env.HOME);

  let destIsDir = rawDestArg.endsWith("/");
  try {
    const destStat = await ctx.session.vfs.stat(resolvedDest, ctx.signal);
    destIsDir = destStat.type === "directory";
  } catch {
    if (srcs.length > 1 || rawDestArg.endsWith("/")) {
      if (cmdName === "scp" || resolvedDest.startsWith("/local/")) {
        destIsDir = true;
      }
    }
  }

  if (srcs.length > 1 && !destIsDir) {
    ctx.writeErr(`${cmdName}: target '${rawDestArg}' is not a directory\n`);
    return 1;
  }

  const dirsToCreate = new Set<string>();
  const jobs: BatchFileJob[] = [];
  let exitCode = 0;

  const collectEntry = async (srcPath: string, dstPath: string, isRootArg: boolean): Promise<void> => {
    if (ctx.signal?.aborted) throw VFSError.eintr(srcPath);
    const st = derefRecursive
      ? await ctx.session.vfs.stat(srcPath, ctx.signal)
      : await ctx.session.vfs.lstat(srcPath, ctx.signal);

    if (st.type === "symlink") {
      if (!derefRecursive && !isRootArg) return;
      const targetStat = await ctx.session.vfs.stat(srcPath, ctx.signal);
      if (targetStat.type === "directory") {
        if (!allowDir) throw VFSError.eisdir(srcPath);
        dirsToCreate.add(dstPath);
        const entries = await ctx.session.vfs.readdir(srcPath, ctx.signal);
        for (const e of entries) {
          await collectEntry(joinPath(srcPath, e.name), joinPath(dstPath, e.name), false);
        }
        return;
      }
      dirsToCreate.add(dirname(dstPath));
      jobs.push({ srcPath, dstPath });
      return;
    }

    if (st.type === "directory") {
      if (!allowDir) throw VFSError.eisdir(srcPath);
      dirsToCreate.add(dstPath);
      const entries = await ctx.session.vfs.readdir(srcPath, ctx.signal);
      for (const e of entries) {
        await collectEntry(joinPath(srcPath, e.name), joinPath(dstPath, e.name), false);
      }
      return;
    }

    dirsToCreate.add(dirname(dstPath));
    jobs.push({ srcPath, dstPath });
  };

  for (const srcArg of srcs) {
    const resolvedSrc = resolvePath(ctx.session.cwd, normalizeArg(srcArg), ctx.session.env.HOME);
    const targetPath = destIsDir ? joinPath(resolvedDest, basename(resolvedSrc)) : resolvedDest;
    try {
      await collectEntry(resolvedSrc, targetPath, true);
    } catch (err) {
      ctx.writeErr(`${cmdName}: ${srcArg}: ${err instanceof Error ? err.message : String(err)}\n`);
      exitCode = 1;
    }
  }

  for (const dir of dirsToCreate) {
    if (dir === "/") continue;
    try {
      if (allowDir || dir.startsWith("/local")) {
        await ensureDirRecursive(ctx.session.vfs, dir, ctx.signal);
      }
    } catch (err) {
      ctx.writeErr(`${cmdName}: cannot create directory '${dir}': ${err instanceof Error ? err.message : String(err)}\n`);
      exitCode = 1;
    }
  }

  if (jobs.length > 0) {
    try {
      await runBatchFileJobs(jobs, cmdName, ctx);
    } catch (err) {
      if (ctx.signal?.aborted) throw err;
      ctx.writeErr(`${cmdName}: ${err instanceof Error ? err.message : String(err)}\n`);
      exitCode = 1;
    }
  }

  if (jobs.length > 0 && exitCode === 0) {
    ctx.writeOut(`[+] Copied ${jobs.length} file${jobs.length === 1 ? "" : "s"}.\n`);
  }
  return exitCode;
}

  map.set("cp", (args, ctx) => executeCopyCommand("cp", args, ctx));
  map.set("scp", (args, ctx) => executeCopyCommand("scp", args, ctx));

  const editHandler: ShellCommandHandler = async (args, ctx) => {
    if (args.length !== 1) {
      ctx.writeErr("edit: expected a single file operand\n");
      return 1;
    }
    if (!ctx.session.hasEditor) {
      ctx.writeErr("edit: interactive editor requires a terminal UI session\n");
      return 1;
    }

    const arg = args[0];
    const resolved = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
    let initial = "";
    try {
      const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
      initial = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    } catch (err) {
      if (!(err instanceof VFSError && err.code === "ENOENT")) {
        ctx.writeErr(`edit: ${arg}: ${err instanceof Error ? err.message : String(err)}\n`);
        return 1;
      }
    }

    const updated = await ctx.session.editFile(resolved, initial, ctx.signal);
    if (updated === null) {
      ctx.writeOut("Edit cancelled.\n");
      return 0;
    }

    await ctx.session.vfs.writeFile(resolved, updated, ctx.signal);
    ctx.writeOut(`[+] Saved ${arg}\n`);
    return 0;
  };

  map.set("edit", editHandler);
  map.set("nano", editHandler);

  map.set("help", async (_args, ctx) => {
    const lines = [
      "Schemanix Builtin Commands:",
      "  pwd                      Print current working directory",
      "  cd [dir | - | ~]         Change working directory",
      "  ls [-la1h] [path...]     List directory entries",
      "  cat [-n] [file...]       Print file contents or stdin",
      "  grep [-inrRvlc] pat [p]  Search patterns across files or stdin",
      "  touch <file...>          Create empty file(s) if missing",
      "  mkdir [-p] <dir...>      Create directories (e.g. inside /local)",
      "  rmdir <dir...>           Remove empty directories",
      "  cp [-rR] <src...> <dst>  Copy files or directories concurrently",
      "  scp [-rR] <src...> <dst> Copy across VFS and local:/path mounts",
      "  mv <src...> <dst>        Rename or move files (atomic when on same mount)",
      "  rm [-fi] [-rR] <target>  Delete files/cards (prompts unless -f is passed)",
      "  edit / nano <file>       Edit a file interactively",
      "  echo [-n] [text...]      Print arguments (supports > and >> redirection)",
      "  export [-f json] <s> [d] Set env vars (K=V) or export files/JSON bundle",
      "  import <src> [dest]      Import a JSON bundle, directory, or file",
      "  env                      Inspect environment variables",
      "  history                  Show command history",
      "  clear                    Clear terminal screen",
      "  help                     Display this help reference"
    ];
    ctx.writeOut(lines.join("\n") + "\n");
    return 0;
  });

  return map;
}
