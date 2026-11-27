import { VFSError, isJsonModeTag, joinPath, resolvePath, type VFSDirEntry, type VFSStat } from "@schemanix/core";
import { parsePosixFlags } from "./index.js";
import type { ShellCommandContext, ShellCommandHandler } from "./session.js";
import {
  BATCH_COPY_CONCURRENCY,
  batchTextDecoder,
  batchTextEncoder,
  runWithWorkerPool
} from "./utils.js";

export interface DiffOp {
  type: " " | "-" | "+";
  line: string;
}

export function computeDiffOps(aText: string, bText: string): {
  aCount: number;
  bCount: number;
  ops: DiffOp[];
} {
  const splitLines = (s: string): string[] => {
    const lines = s.split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    return lines;
  };
  const aLines = splitLines(aText);
  const bLines = splitLines(bText);

  const m = aLines.length;
  const n = bLines.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let r = m - 1; r >= 0; r--) {
    for (let c = n - 1; c >= 0; c--) {
      dp[r][c] =
        aLines[r] === bLines[c]
          ? dp[r + 1][c + 1] + 1
          : Math.max(dp[r + 1][c], dp[r][c + 1]);
    }
  }
  const ops: DiffOp[] = [];
  let r = 0;
  let c = 0;
  while (r < m && c < n) {
    if (aLines[r] === bLines[c]) {
      ops.push({ type: " ", line: aLines[r] });
      r++;
      c++;
    } else if (dp[r + 1][c] >= dp[r][c + 1]) {
      ops.push({ type: "-", line: aLines[r] });
      r++;
    } else {
      ops.push({ type: "+", line: bLines[c] });
      c++;
    }
  }
  while (r < m) ops.push({ type: "-", line: aLines[r++] });
  while (c < n) ops.push({ type: "+", line: bLines[c++] });
  return { aCount: m, bCount: n, ops };
}

function writeUnifiedDiff(
  aLabel: string,
  bLabel: string,
  aText: string,
  bText: string,
  ctx: ShellCommandContext
): boolean {
  if (aText === bText) return false;
  const { aCount, bCount, ops } = computeDiffOps(aText, bText);
  ctx.writeOut(`--- ${aLabel}\n+++ ${bLabel}\n`);
  ctx.writeOut(`@@ -1,${aCount} +1,${bCount} @@\n`);
  for (const op of ops) {
    const rendered = `${op.type}${op.line}`;
    if (ctx.useColor && op.type === "-") ctx.writeOut(`\x1b[31m${rendered}\x1b[0m\n`);
    else if (ctx.useColor && op.type === "+") ctx.writeOut(`\x1b[32m${rendered}\x1b[0m\n`);
    else ctx.writeOut(`${rendered}\n`);
  }
  return true;
}

function isDiffTreeNode(st: Pick<VFSStat, "type" | "modeTag">): boolean {
  return st.type === "directory" || isJsonModeTag(st.modeTag);
}

export function createDiffHandler(): ShellCommandHandler {
  return async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "unified|u": false,
      "recursive|r": false,
      "brief|q": false
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`diff: ${parsed.errors.join("; ")}\n`);
      return 2;
    }
    if (parsed.operands.length !== 2) {
      ctx.writeErr("diff: usage: diff [-urq] <path1> <path2>\n");
      return 2;
    }

    const recursive = Boolean(parsed.flags.recursive);
    const brief = Boolean(parsed.flags.brief);
    const [aArg, bArg] = parsed.operands;

    const readStr = async (resolved: string): Promise<string> => {
      const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
      return typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
    };

    try {
      if (!recursive || aArg === "-" || bArg === "-") {
        const aText =
          aArg === "-" ? ctx.stdin : await readStr(resolvePath(ctx.session.cwd, aArg, ctx.session.env.HOME));
        const bText =
          bArg === "-" ? ctx.stdin : await readStr(resolvePath(ctx.session.cwd, bArg, ctx.session.env.HOME));
        if (aText === bText) return 0;
        if (brief) {
          ctx.writeOut(`Files ${aArg} and ${bArg} differ\n`);
          return 1;
        }
        writeUnifiedDiff(aArg, bArg, aText, bText, ctx);
        return 1;
      }

      const absA = resolvePath(ctx.session.cwd, aArg, ctx.session.env.HOME);
      const absB = resolvePath(ctx.session.cwd, bArg, ctx.session.env.HOME);
      let hasDiff = false;

      const diffNodes = async (
        dispA: string,
        pathA: string,
        dispB: string,
        pathB: string,
        depth: number
      ): Promise<void> => {
        if (ctx.signal?.aborted) throw VFSError.eintr(pathA);
        if (depth > 32) return;

        const [statA, statB] = await Promise.all([
          ctx.session.vfs.stat(pathA, ctx.signal),
          ctx.session.vfs.stat(pathB, ctx.signal)
        ]);

        const treeA = isDiffTreeNode(statA);
        const treeB = isDiffTreeNode(statB);

        if (treeA !== treeB) {
          const kindA = treeA ? "directory/json-tree" : "regular file";
          const kindB = treeB ? "directory/json-tree" : "regular file";
          ctx.writeOut(`File ${dispA} is a ${kindA} while file ${dispB} is a ${kindB}\n`);
          hasDiff = true;
          return;
        }

        if (!treeA && !treeB) {
          const [textA, textB] = await Promise.all([readStr(pathA), readStr(pathB)]);
          if (textA !== textB) {
            hasDiff = true;
            if (brief) {
              ctx.writeOut(`Files ${dispA} and ${dispB} differ\n`);
            } else {
              writeUnifiedDiff(dispA, dispB, textA, textB, ctx);
            }
          }
          return;
        }

        const [entriesA, entriesB] = await Promise.all([
          ctx.session.vfs.readdir(pathA, ctx.signal),
          ctx.session.vfs.readdir(pathB, ctx.signal)
        ]);
        const mapA = new Map<string, VFSDirEntry>();
        for (const e of entriesA) {
          if (e.type === "symlink") continue;
          mapA.set(e.name, e);
        }
        const mapB = new Map<string, VFSDirEntry>();
        for (const e of entriesB) {
          if (e.type === "symlink") continue;
          mapB.set(e.name, e);
        }

        const allNames = Array.from(new Set([...mapA.keys(), ...mapB.keys()])).sort((x, y) =>
          x.localeCompare(y)
        );
        for (const name of allNames) {
          const inA = mapA.has(name);
          const inB = mapB.has(name);
          if (!inA) {
            ctx.writeOut(`Only in ${dispB}: ${name}\n`);
            hasDiff = true;
            continue;
          }
          if (!inB) {
            ctx.writeOut(`Only in ${dispA}: ${name}\n`);
            hasDiff = true;
            continue;
          }
          const childDispA = dispA.endsWith("/") ? `${dispA}${name}` : `${dispA}/${name}`;
          const childDispB = dispB.endsWith("/") ? `${dispB}${name}` : `${dispB}/${name}`;
          await diffNodes(
            childDispA,
            joinPath(pathA, name),
            childDispB,
            joinPath(pathB, name),
            depth + 1
          );
        }
      };

      await diffNodes(aArg, absA, bArg, absB, 0);
      return hasDiff ? 1 : 0;
    } catch (err) {
      if (ctx.signal?.aborted) throw err;
      ctx.writeErr(`diff: ${err instanceof Error ? err.message : String(err)}\n`);
      return 2;
    }
  };
}

// ============================================================================
// sed (Stream Editor with rate-limited -i)
// ============================================================================

type SedAddress =
  | { kind: "line"; line: number }
  | { kind: "last" }
  | { kind: "regex"; regex: RegExp };

type SedCommand =
  | {
      kind: "sub";
      addrStart?: SedAddress;
      addrEnd?: SedAddress;
      regex: RegExp;
      replacement: string;
      global: boolean;
      printOnSub: boolean;
    }
  | {
      kind: "delete";
      addrStart?: SedAddress;
      addrEnd?: SedAddress;
    }
  | {
      kind: "print";
      addrStart?: SedAddress;
      addrEnd?: SedAddress;
    };

function parseSedAddress(src: string, pos: number): { addr?: SedAddress; nextPos: number } {
  let i = pos;
  while (i < src.length && /\s/.test(src[i])) i++;
  if (i >= src.length) return { nextPos: i };

  if (src[i] === "$") {
    return { addr: { kind: "last" }, nextPos: i + 1 };
  }
  const numMatch = src.slice(i).match(/^(\d+)/);
  if (numMatch) {
    const n = Number.parseInt(numMatch[1], 10);
    return { addr: { kind: "line", line: n }, nextPos: i + numMatch[1].length };
  }
  if (src[i] === "/") {
    let end = i + 1;
    let pat = "";
    while (end < src.length) {
      if (src[end] === "\\" && end + 1 < src.length) {
        pat += src[end] + src[end + 1];
        end += 2;
        continue;
      }
      if (src[end] === "/") break;
      pat += src[end];
      end++;
    }
    if (end >= src.length) throw new Error("sed: unterminated address regex");
    return { addr: { kind: "regex", regex: new RegExp(pat) }, nextPos: end + 1 };
  }
  return { nextPos: pos };
}

function parseDelimitedSegment(src: string, start: number, delim: string): { text: string; nextPos: number } {
  let i = start;
  let out = "";
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length) {
      const next = src[i + 1];
      if (next === delim) {
        out += delim;
      } else {
        out += "\\" + next;
      }
      i += 2;
      continue;
    }
    if (ch === delim) {
      return { text: out, nextPos: i + 1 };
    }
    out += ch;
    i++;
  }
  throw new Error(`sed: unterminated expression missing '${delim}'`);
}

function compileSedScripts(scripts: string[]): SedCommand[] {
  const combined = scripts.join("\n");
  const cmds: SedCommand[] = [];
  let i = 0;

  while (i < combined.length) {
    while (i < combined.length && (combined[i] === ";" || /\s/.test(combined[i]))) i++;
    if (i >= combined.length) break;

    const first = parseSedAddress(combined, i);
    let addrStart = first.addr;
    let addrEnd: SedAddress | undefined;
    i = first.nextPos;

    while (i < combined.length && /\s/.test(combined[i])) i++;
    if (addrStart && combined[i] === ",") {
      i++;
      const second = parseSedAddress(combined, i);
      if (!second.addr) throw new Error("sed: expected end address after ','");
      addrEnd = second.addr;
      i = second.nextPos;
      while (i < combined.length && /\s/.test(combined[i])) i++;
    }

    const op = combined[i];
    if (!op) throw new Error("sed: missing command after address");
    i++;

    if (op === "d") {
      cmds.push({ kind: "delete", addrStart, addrEnd });
    } else if (op === "p") {
      cmds.push({ kind: "print", addrStart, addrEnd });
    } else if (op === "s") {
      if (i >= combined.length) throw new Error("sed: missing delimiter after 's'");
      const delim = combined[i++];
      const patSeg = parseDelimitedSegment(combined, i, delim);
      const repSeg = parseDelimitedSegment(combined, patSeg.nextPos, delim);
      i = repSeg.nextPos;

      let global = false;
      let ignoreCase = false;
      let printOnSub = false;
      while (i < combined.length && /[gipI]/.test(combined[i])) {
        const fl = combined[i++];
        if (fl === "g") global = true;
        else if (fl === "i" || fl === "I") ignoreCase = true;
        else if (fl === "p") printOnSub = true;
      }

      const reFlags = `${global ? "g" : ""}${ignoreCase ? "i" : ""}`;
      cmds.push({
        kind: "sub",
        addrStart,
        addrEnd,
        regex: new RegExp(patSeg.text, reFlags),
        replacement: repSeg.text,
        global,
        printOnSub
      });
    } else {
      throw new Error(`sed: unsupported command '${op}'`);
    }
  }

  return cmds;
}

function applySedReplacement(line: string, regex: RegExp, replacement: string): { line: string; changed: boolean } {
  let changed = false;
  const evalReplace = (match: string, groups: string[]): string => {
    changed = true;
    let out = "";
    for (let i = 0; i < replacement.length; i++) {
      const ch = replacement[i];
      if (ch === "&") {
        out += match;
        continue;
      }
      if (ch === "\\" && i + 1 < replacement.length) {
        const next = replacement[++i];
        if (next >= "1" && next <= "9") {
          out += groups[Number(next) - 1] ?? "";
        } else if (next === "n") {
          out += "\n";
        } else if (next === "t") {
          out += "\t";
        } else {
          out += next;
        }
        continue;
      }
      if (ch === "$" && i + 1 < replacement.length && replacement[i + 1] >= "1" && replacement[i + 1] <= "9") {
        const idx = Number(replacement[++i]) - 1;
        out += groups[idx] ?? "";
        continue;
      }
      out += ch;
    }
    return out;
  };

  if (regex.global) {
    regex.lastIndex = 0;
    const nextLine = line.replace(regex, (...args) => {
      const match = String(args[0]);
      const groups: string[] = [];
      for (let idx = 1; idx < args.length - 2; idx++) {
        groups.push(typeof args[idx] === "string" ? args[idx] : "");
      }
      return evalReplace(match, groups);
    });
    return { line: nextLine, changed };
  }

  const nextLine = line.replace(regex, (...args) => {
    const match = String(args[0]);
    const groups: string[] = [];
    for (let idx = 1; idx < args.length - 2; idx++) {
      groups.push(typeof args[idx] === "string" ? args[idx] : "");
    }
    return evalReplace(match, groups);
  });
  return { line: nextLine, changed };
}

function matchesSedAddress(addr: SedAddress, lineText: string, lineNum: number, totalLines: number): boolean {
  if (addr.kind === "line") return lineNum === addr.line;
  if (addr.kind === "last") return lineNum === totalLines;
  addr.regex.lastIndex = 0;
  return addr.regex.test(lineText);
}

function runSedProgram(input: string, cmds: SedCommand[], quiet: boolean): string {
  if (input === "") return "";
  const hadTrailingNewline = input.endsWith("\n");
  const lines = input.split(/\r?\n/);
  if (hadTrailingNewline && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const rangeStates = cmds.map(() => false);
  const outLines: string[] = [];
  const totalLines = lines.length;

  for (let idx = 0; idx < lines.length; idx++) {
    let line = lines[idx];
    const lineNum = idx + 1;
    let deleted = false;

    for (let cIdx = 0; cIdx < cmds.length; cIdx++) {
      const cmd = cmds[cIdx];
      let active = false;
      if (!cmd.addrStart) {
        active = true;
      } else if (!cmd.addrEnd) {
        active = matchesSedAddress(cmd.addrStart, line, lineNum, totalLines);
      } else {
        if (!rangeStates[cIdx]) {
          if (matchesSedAddress(cmd.addrStart, line, lineNum, totalLines)) {
            rangeStates[cIdx] = true;
            active = true;
            if (matchesSedAddress(cmd.addrEnd, line, lineNum, totalLines) && cmd.addrEnd.kind !== "line") {
              rangeStates[cIdx] = false;
            }
          }
        } else {
          active = true;
          if (matchesSedAddress(cmd.addrEnd, line, lineNum, totalLines)) {
            rangeStates[cIdx] = false;
          }
        }
      }

      if (!active) continue;
      if (cmd.kind === "delete") {
        deleted = true;
        break;
      }
      if (cmd.kind === "print") {
        outLines.push(line);
        continue;
      }
      if (cmd.kind === "sub") {
        const res = applySedReplacement(line, cmd.regex, cmd.replacement);
        line = res.line;
        if (res.changed && cmd.printOnSub) {
          outLines.push(line);
        }
      }
    }

    if (!deleted && !quiet) {
      outLines.push(line);
    }
  }

  if (outLines.length === 0) return "";
  return outLines.join("\n") + (hadTrailingNewline ? "\n" : "");
}

export function createSedHandler(): ShellCommandHandler {
  return async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "in-place|i": false,
      "quiet|n": false,
      "silent": false,
      "regexp-extended|E": false,
      "r": false,
      expression: {
        type: "string",
        short: "e",
        aliases: ["expression"],
        accumulate: "array",
        default: []
      }
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`sed: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const inPlace = Boolean(parsed.flags["in-place"]);
    const quiet = Boolean(parsed.flags.quiet || parsed.flags.silent);
    const exprList = Array.isArray(parsed.flags.expression)
      ? (parsed.flags.expression as string[])
      : parsed.flags.expression
        ? [String(parsed.flags.expression)]
        : [];

    let fileArgs = [...parsed.operands];
    if (exprList.length === 0) {
      if (fileArgs.length === 0) {
        ctx.writeErr("sed: missing script\n");
        return 2;
      }
      exprList.push(fileArgs[0]);
      fileArgs = fileArgs.slice(1);
    }

    let cmds: SedCommand[];
    try {
      cmds = compileSedScripts(exprList);
    } catch (err) {
      ctx.writeErr(`${err instanceof Error ? err.message : String(err)}\n`);
      return 2;
    }

    if (inPlace && (fileArgs.length === 0 || fileArgs.includes("-"))) {
      ctx.writeErr("sed: -i requires one or more file operands\n");
      return 2;
    }

    const targets = fileArgs.length > 0 ? fileArgs : ["-"];
    let exitCode = 0;

    if (inPlace) {
      await runWithWorkerPool(
        targets,
        BATCH_COPY_CONCURRENCY,
        async (target) => {
          const resolved = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
          try {
            const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
            const original = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
            const nextText = runSedProgram(original, cmds, quiet);
            if (nextText !== original) {
              await ctx.session.vfs.writeFile(resolved, nextText, ctx.signal);
            }
          } catch (err) {
            if (ctx.signal?.aborted) throw err;
            ctx.writeErr(`sed: ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
            exitCode = 1;
          }
        },
        ctx.signal
      );
      return exitCode;
    }

    for (const target of targets) {
      if (ctx.signal?.aborted) throw VFSError.eintr(target);
      if (target === "-") {
        ctx.writeOut(runSedProgram(ctx.stdin, cmds, quiet));
        continue;
      }
      try {
        const resolved = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
        const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
        const text = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
        ctx.writeOut(runSedProgram(text, cmds, quiet));
      } catch (err) {
        if (ctx.signal?.aborted) throw err;
        ctx.writeErr(`sed: ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }

    return exitCode;
  };
}

// ============================================================================
// xargs (with concurrency control & AbortSignal)
// ============================================================================

function unescapeDelimiter(raw: string): string {
  return raw
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\0/g, "\0");
}

function tokenizeXargsWhitespace(input: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < input.length) {
    while (i < input.length && /\s/.test(input[i])) i++;
    if (i >= input.length) break;
    let tok = "";
    let quote: "'" | '"' | null = null;
    while (i < input.length) {
      const ch = input[i];
      if (quote) {
        if (ch === "\\" && quote === '"' && i + 1 < input.length) {
          tok += input[++i];
        } else if (ch === quote) {
          quote = null;
        } else {
          tok += ch;
        }
        i++;
        continue;
      }
      if (/\s/.test(ch)) break;
      if (ch === "'" || ch === '"') {
        quote = ch;
        i++;
        continue;
      }
      if (ch === "\\" && i + 1 < input.length) {
        tok += input[++i];
        i++;
        continue;
      }
      tok += ch;
      i++;
    }
    tokens.push(tok);
  }
  return tokens;
}

export function splitWrapperLeadingFlags(
  args: string[],
  valueFlags: Set<string>
): { flagArgs: string[]; restArgs: string[] } {
  const flagArgs: string[] = [];
  let i = 0;
  while (i < args.length) {
    const tok = args[i];
    if (tok === "--") {
      i++;
      break;
    }
    if (!tok.startsWith("-") || tok === "-") {
      break;
    }
    flagArgs.push(tok);
    if (tok.startsWith("--")) {
      if (!tok.includes("=") && valueFlags.has(tok) && i + 1 < args.length) {
        flagArgs.push(args[++i]);
      }
    } else if (tok.length === 2 && valueFlags.has(tok) && i + 1 < args.length) {
      flagArgs.push(args[++i]);
    }
    i++;
  }
  return { flagArgs, restArgs: args.slice(i) };
}

export function createXargsHandler(): ShellCommandHandler {
  return async (args, ctx) => {
    const { flagArgs, restArgs } = splitWrapperLeadingFlags(
      args,
      new Set(["-I", "--replace", "-n", "--max-args", "-d", "--delimiter", "-P", "--max-procs"])
    );
    const parsed = parsePosixFlags(flagArgs, {
      "replace|I=s": "",
      "max-args|n=s": "",
      "delimiter|d=s": "",
      "null|0": false,
      "max-procs|P=s": "1",
      "verbose|t": false,
      "no-run-if-empty|r": false
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`xargs: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const replaceStr = String(parsed.flags.replace || "");
    const maxArgsRaw = String(parsed.flags["max-args"] || "");
    const delimRaw = String(parsed.flags.delimiter || "");
    const useNull = Boolean(parsed.flags.null);
    const maxProcsRaw = String(parsed.flags["max-procs"] || "1");
    const verbose = Boolean(parsed.flags.verbose);

    const maxArgs = maxArgsRaw ? Number.parseInt(maxArgsRaw, 10) : 0;
    if (maxArgsRaw && (!Number.isFinite(maxArgs) || maxArgs < 1)) {
      ctx.writeErr(`xargs: invalid max-args '${maxArgsRaw}'\n`);
      return 2;
    }
    const maxProcs = Math.min(8, Math.max(1, Number.parseInt(maxProcsRaw, 10) || 1));

    const cmdName = restArgs[0] || "echo";
    const cmdTemplateArgs = restArgs.length > 0 ? restArgs.slice(1) : [];

    let items: string[];
    if (useNull) {
      items = ctx.stdin.split("\0").filter((s) => s.length > 0);
    } else if (delimRaw) {
      const delim = unescapeDelimiter(delimRaw);
      items = ctx.stdin.split(delim);
      if (items.length > 0 && items[items.length - 1] === "") items.pop();
      items = items.filter((s) => s.length > 0);
    } else if (replaceStr) {
      items = ctx.stdin
        .split(/\r?\n/)
        .filter((s) => s.length > 0);
    } else {
      items = tokenizeXargsWhitespace(ctx.stdin);
    }

    if (items.length === 0) {
      return 0;
    }

    const invocations: string[][] = [];
    if (replaceStr) {
      for (const item of items) {
        const replaced = cmdTemplateArgs.map((arg) => arg.split(replaceStr).join(item));
        invocations.push(replaced);
      }
    } else if (maxArgs > 0) {
      for (let idx = 0; idx < items.length; idx += maxArgs) {
        invocations.push([...cmdTemplateArgs, ...items.slice(idx, idx + maxArgs)]);
      }
    } else {
      invocations.push([...cmdTemplateArgs, ...items]);
    }

    let finalExit = 0;
    const runInvocation = async (invArgs: string[]) => {
      if (ctx.signal?.aborted) throw VFSError.eintr(cmdName);
      if (verbose) {
        ctx.writeErr(`${cmdName} ${invArgs.join(" ")}\n`);
      }
      const res = await ctx.session.executeCommand(cmdName, invArgs, {
        signal: ctx.signal,
        color: ctx.useColor,
        onStdout: (chunk) => ctx.writeOut(chunk),
        onStderr: (chunk) => ctx.writeErr(chunk)
      });
      if (res.exitCode === 127) {
        finalExit = 127;
      } else if (res.exitCode !== 0 && finalExit === 0) {
        finalExit = 123;
      }
    };

    if (maxProcs > 1) {
      await runWithWorkerPool(invocations, maxProcs, runInvocation, ctx.signal);
    } else {
      for (const invArgs of invocations) {
        await runInvocation(invArgs);
      }
    }

    return finalExit;
  };
}

// ============================================================================
// Unicode / Zero-Width / Variation-Selector Inspector (zw & hd -u)
// ============================================================================

const NAMED_INVISIBLE_CHARS: Record<number, { tag: string; name: string }> = {
  0x00ad: { tag: "SHY", name: "SOFT HYPHEN" },
  0x034f: { tag: "CGJ", name: "COMBINING GRAPHEME JOINER" },
  0x180e: { tag: "MVS", name: "MONGOLIAN VOWEL SEPARATOR" },
  0x200b: { tag: "ZWSP", name: "ZERO WIDTH SPACE" },
  0x200c: { tag: "ZWNJ", name: "ZERO WIDTH NON-JOINER" },
  0x200d: { tag: "ZWJ", name: "ZERO WIDTH JOINER" },
  0x200e: { tag: "LRM", name: "LEFT-TO-RIGHT MARK" },
  0x200f: { tag: "RLM", name: "RIGHT-TO-LEFT MARK" },
  0x202a: { tag: "LRE", name: "LEFT-TO-RIGHT EMBEDDING" },
  0x202b: { tag: "RLE", name: "RIGHT-TO-LEFT EMBEDDING" },
  0x202c: { tag: "PDF", name: "POP DIRECTIONAL FORMATTING" },
  0x202d: { tag: "LRO", name: "LEFT-TO-RIGHT OVERRIDE" },
  0x202e: { tag: "RLO", name: "RIGHT-TO-LEFT OVERRIDE" },
  0x2060: { tag: "WJ", name: "WORD JOINER" },
  0x2061: { tag: "FA", name: "FUNCTION APPLICATION" },
  0x2062: { tag: "IT", name: "INVISIBLE TIMES" },
  0x2063: { tag: "IS", name: "INVISIBLE SEPARATOR" },
  0x2064: { tag: "IP", name: "INVISIBLE PLUS" },
  0x2066: { tag: "LRI", name: "LEFT-TO-RIGHT ISOLATE" },
  0x2067: { tag: "RLI", name: "RIGHT-TO-LEFT ISOLATE" },
  0x2068: { tag: "FSI", name: "FIRST STRONG ISOLATE" },
  0x2069: { tag: "PDI", name: "POP DIRECTIONAL ISOLATE" },
  0xfeff: { tag: "BOM", name: "ZERO WIDTH NO-BREAK SPACE" }
};

interface UnicodeCodePointInfo {
  cp: number;
  char: string;
  byteOffset: number;
  utf8Hex: string;
  codeHex: string;
  isCarrier: boolean;
  vsIndex: number | null;
  category: "vs" | "zw" | "tag" | "ctrl" | "text";
  tag: string;
  name: string;
}

function classifyCodePoint(cp: number, ch: string, byteOffset: number): UnicodeCodePointInfo {
  const bytes = batchTextEncoder.encode(ch);
  const utf8Hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");
  const codeHex = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;

  if (cp >= 0xfe00 && cp <= 0xfe0f) {
    const idx = cp - 0xfe00;
    return {
      cp,
      char: ch,
      byteOffset,
      utf8Hex,
      codeHex,
      isCarrier: true,
      vsIndex: idx,
      category: "vs",
      tag: `VS${idx + 1}`,
      name: `VARIATION SELECTOR-${idx + 1}`
    };
  }
  if (cp >= 0xe0100 && cp <= 0xe01ef) {
    const idx = cp - 0xe0100 + 16;
    return {
      cp,
      char: ch,
      byteOffset,
      utf8Hex,
      codeHex,
      isCarrier: true,
      vsIndex: idx,
      category: "vs",
      tag: `VS${idx + 1}`,
      name: `VARIATION SELECTOR-${idx + 1}`
    };
  }
  if (cp >= 0xe0000 && cp <= 0xe007f) {
    const tagAscii = cp >= 0xe0020 && cp <= 0xe007e ? ` '${String.fromCharCode(cp - 0xe0000)}'` : "";
    return {
      cp,
      char: ch,
      byteOffset,
      utf8Hex,
      codeHex,
      isCarrier: true,
      vsIndex: null,
      category: "tag",
      tag: "TAG",
      name: `TAG CHARACTER${tagAscii}`
    };
  }
  if (cp in NAMED_INVISIBLE_CHARS) {
    const info = NAMED_INVISIBLE_CHARS[cp];
    return {
      cp,
      char: ch,
      byteOffset,
      utf8Hex,
      codeHex,
      isCarrier: true,
      vsIndex: null,
      category: "zw",
      tag: info.tag,
      name: info.name
    };
  }
  if ((cp < 0x20 && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d) || cp === 0x7f || (cp >= 0x80 && cp <= 0x9f)) {
    return {
      cp,
      char: ch,
      byteOffset,
      utf8Hex,
      codeHex,
      isCarrier: true,
      vsIndex: null,
      category: "ctrl",
      tag: "CTRL",
      name: `CONTROL-0x${cp.toString(16).toUpperCase().padStart(2, "0")}`
    };
  }
  const printable =
    cp === 0x0a
      ? "'\\n'"
      : cp === 0x0d
        ? "'\\r'"
        : cp === 0x09
          ? "'\\t'"
          : `'${ch}'`;
  return {
    cp,
    char: ch,
    byteOffset,
    utf8Hex,
    codeHex,
    isCarrier: false,
    vsIndex: null,
    category: "text",
    tag: printable,
    name: printable
  };
}

function scanUnicodeCodePoints(text: string): UnicodeCodePointInfo[] {
  const out: UnicodeCodePointInfo[] = [];
  let byteOffset = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const info = classifyCodePoint(cp, ch, byteOffset);
    out.push(info);
    byteOffset += batchTextEncoder.encode(ch).byteLength;
  }
  return out;
}

export function createHexdumpHandler(): ShellCommandHandler {
  return async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "canonical|C": false,
      "unicode|u": false,
      "length|n=s": "",
      "skip|s=s": ""
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`hexdump: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const parseNum = (raw: string): number | null => {
      if (!raw) return null;
      const n =
        raw.startsWith("0x") || raw.startsWith("0X")
          ? Number.parseInt(raw.slice(2), 16)
          : Number.parseInt(raw, 10);
      return Number.isFinite(n) && n >= 0 ? n : Number.NaN;
    };

    const skipParsed = parseNum(String(parsed.flags.skip || ""));
    const lenParsed = parseNum(String(parsed.flags.length || ""));
    if (Number.isNaN(skipParsed) || Number.isNaN(lenParsed)) {
      ctx.writeErr("hexdump: invalid offset or length\n");
      return 2;
    }

    const skip = skipParsed ?? 0;
    const maxLen = lenParsed ?? Infinity;
    const unicodeMode = Boolean(parsed.flags.unicode);
    const targets = parsed.operands.length > 0 ? parsed.operands : ["-"];
    const chunks: Uint8Array[] = [];

    for (const target of targets) {
      if (target === "-") {
        chunks.push(batchTextEncoder.encode(ctx.stdin));
        continue;
      }
      try {
        const resolved = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
        const raw = await ctx.session.vfs.readFile(resolved, "binary", ctx.signal);
        chunks.push(typeof raw === "string" ? batchTextEncoder.encode(raw) : raw);
      } catch (err) {
        ctx.writeErr(`hexdump: ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
        return 1;
      }
    }

    const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
    const combined = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      combined.set(c, offset);
      offset += c.byteLength;
    }

    const start = Math.min(skip, combined.byteLength);
    const end = maxLen === Infinity ? combined.byteLength : Math.min(combined.byteLength, start + maxLen);

    if (unicodeMode) {
      const slicedText = batchTextDecoder.decode(combined.subarray(start, end));
      const cps = scanUnicodeCodePoints(slicedText);
      for (const item of cps) {
        const addr = (start + item.byteOffset).toString(16).padStart(8, "0");
        const desc = item.isCarrier ? `[${item.tag}] ${item.name}` : item.tag;
        ctx.writeOut(
          `${addr}  ${item.utf8Hex.padEnd(11, " ")}  ${item.codeHex.padEnd(8, " ")}  ${desc}\n`
        );
      }
      ctx.writeOut(`${end.toString(16).padStart(8, "0")}\n`);
      return 0;
    }

    for (let pos = start; pos < end; pos += 16) {
      const rowEnd = Math.min(pos + 16, end);
      const addr = pos.toString(16).padStart(8, "0");
      const hexLeft: string[] = [];
      const hexRight: string[] = [];
      let ascii = "";

      for (let j = 0; j < 16; j++) {
        const idx = pos + j;
        if (idx < rowEnd) {
          const byte = combined[idx];
          const hex = byte.toString(16).padStart(2, "0");
          if (j < 8) hexLeft.push(hex);
          else hexRight.push(hex);
          ascii += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ".";
        } else {
          if (j < 8) hexLeft.push("  ");
          else hexRight.push("  ");
        }
      }

      ctx.writeOut(`${addr}  ${hexLeft.join(" ")}  ${hexRight.join(" ")}  |${ascii}|\n`);
    }

    ctx.writeOut(`${end.toString(16).padStart(8, "0")}\n`);
    return 0;
  };
}

export function createZwHandler(): ShellCommandHandler {
  return async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "dump|d": false,
      "all|a": false,
      "strip|s": false,
      "check|c": false,
      "quiet|q": false,
      "vs-bytes|x": false
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`zw: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const dumpAll = Boolean(parsed.flags.dump || parsed.flags.all);
    const stripMode = Boolean(parsed.flags.strip);
    const quietCheck = Boolean(parsed.flags.check || parsed.flags.quiet);
    const showVsBytes = Boolean(parsed.flags["vs-bytes"]);

    const targets = parsed.operands.length > 0 ? parsed.operands : ["-"];
    let anyCarrier = false;
    let exitCode = 0;

    for (let tIdx = 0; tIdx < targets.length; tIdx++) {
      const target = targets[tIdx];
      let text: string;
      if (target === "-") {
        text = ctx.stdin;
      } else {
        try {
          const resolved = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
          const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
          text = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
        } catch (err) {
          ctx.writeErr(`zw: ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
          exitCode = 2;
          continue;
        }
      }

      const cps = scanUnicodeCodePoints(text);
      const carriers = cps.filter((c) => c.isCarrier);
      if (carriers.length > 0) anyCarrier = true;

      if (quietCheck) continue;

      if (stripMode) {
        ctx.writeOut(cps.filter((c) => !c.isCarrier).map((c) => c.char).join(""));
        continue;
      }

      if (targets.length > 1) {
        ctx.writeOut(`${tIdx > 0 ? "\n" : ""}==> ${target} <==\n`);
      }

      if (dumpAll) {
        for (const c of carriers) {
          const addr = c.byteOffset.toString(16).padStart(8, "0");
          ctx.writeOut(
            `${addr}  ${c.utf8Hex.padEnd(11, " ")}  ${c.codeHex.padEnd(8, " ")}  [${c.tag}] ${c.name}\n`
          );
        }
      }

      const vsCount = carriers.filter((c) => c.category === "vs").length;
      const zwCount = carriers.filter((c) => c.category === "zw").length;
      const tagCount = carriers.filter((c) => c.category === "tag").length;
      const ctrlCount = carriers.filter((c) => c.category === "ctrl").length;
      const totalBytes = batchTextEncoder.encode(text).byteLength;

      let annotated = "";
      for (const c of cps) {
        if (c.isCarrier) {
          const badge = `<${c.tag}:${c.codeHex}>`;
          annotated += ctx.useColor ? `\x1b[33m${badge}\x1b[0m` : badge;
        } else {
          annotated += c.char;
        }
      }

      ctx.writeOut(
        `Summary: ${cps.length} codepoints (${totalBytes}B), ${carriers.length} invisible/carrier` +
          ` (VS:${vsCount}, ZW:${zwCount}, TAG:${tagCount}, CTRL:${ctrlCount})\n`
      );
      ctx.writeOut(`Annotated: ${annotated}\n`);

      // Group contiguous carrier runs
      const runs: UnicodeCodePointInfo[][] = [];
      let currentRun: UnicodeCodePointInfo[] = [];
      for (const c of cps) {
        if (c.isCarrier) {
          currentRun.push(c);
        } else if (currentRun.length > 0) {
          runs.push(currentRun);
          currentRun = [];
        }
      }
      if (currentRun.length > 0) runs.push(currentRun);

      if (runs.length > 0) {
        ctx.writeOut("Carrier Runs:\n");
        for (let rIdx = 0; rIdx < runs.length; rIdx++) {
          const run = runs[rIdx];
          const startOff = run[0].byteOffset;
          const tags = run.map((c) => `${c.tag}(${c.codeHex})`).join(" ");
          ctx.writeOut(`  #${rIdx + 1} @byte ${startOff} [len=${run.length}]: ${tags}\n`);
          if (showVsBytes) {
            const vsIndices = run
              .map((c) => c.vsIndex)
              .filter((v): v is number => v !== null);
            if (vsIndices.length > 0) {
              const hexVals = vsIndices.map((v) => v.toString(16).padStart(2, "0")).join(" ");
              ctx.writeOut(`     VS indices (hex): ${hexVals}\n`);
            }
          }
        }
      }
    }

    if (quietCheck) {
      return exitCode !== 0 ? exitCode : anyCarrier ? 0 : 1;
    }
    return exitCode;
  };
}
