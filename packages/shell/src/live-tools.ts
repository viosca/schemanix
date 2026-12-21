import { resolvePath } from "@schemanix/core";
import { parsePosixFlags } from "./index.js";
import type { ShellCommandContext, ShellCommandHandler } from "./session.js";
import { splitWrapperLeadingFlags } from "./text-tools.js";
import { batchTextDecoder } from "./utils.js";

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(true);
    }, Math.max(1, ms));
    const onAbort = (): void => {
      clearTimeout(timer);
      cleanup();
      resolve(false);
    };
    const cleanup = (): void => {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function inferWatchTargetPaths(
  subCmd: string,
  subArgs: string[],
  ctx: ShellCommandContext
): string[] {
  const paths = new Set<string>();
  const skipFirstPositional =
    subCmd === "grep" ||
    subCmd === "sed" ||
    (subCmd === "json" &&
      subArgs.some((a) => !a.startsWith("-") && (a.startsWith(".") || a.startsWith("select(") || a.startsWith("map("))));

  let positionalIdx = 0;
  for (let i = 0; i < subArgs.length; i++) {
    const tok = subArgs[i];
    if (tok === "--") continue;
    if (tok.startsWith("-")) {
      if (
        (tok === "-n" ||
          tok === "-s" ||
          tok === "-O" ||
          tok === "-w" ||
          tok === "-L" ||
          tok === "-e" ||
          tok === "-f" ||
          tok === "-name" ||
          tok === "-iname" ||
          tok === "-maxdepth" ||
          tok === "-type") &&
        i + 1 < subArgs.length
      ) {
        i++;
      }
      continue;
    }
    if (skipFirstPositional && positionalIdx === 0) {
      positionalIdx++;
      continue;
    }
    positionalIdx++;
    if (tok === "-") continue;
    if (tok.startsWith(".") && tok !== "." && tok !== ".." && !tok.startsWith("./") && !tok.startsWith("../")) {
      continue;
    }
    paths.add(resolvePath(ctx.session.cwd, tok, ctx.session.env.HOME));
  }

  if (paths.size === 0) {
    paths.add(ctx.session.cwd);
  }
  return Array.from(paths);
}

function highlightChangedLines(prevText: string, nextText: string): string {
  const prevLines = prevText.split(/\r?\n/);
  const nextLines = nextText.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < nextLines.length; i++) {
    const line = nextLines[i];
    if (i >= prevLines.length || prevLines[i] !== line) {
      out.push(line ? `\x1b[7m${line}\x1b[0m` : "");
    } else {
      out.push(line);
    }
  }
  return out.join("\n");
}

export function createWatchHandler(): ShellCommandHandler {
  return async (args, ctx) => {
    const { flagArgs, restArgs } = splitWrapperLeadingFlags(
      args,
      new Set(["-n", "--interval", "-p", "--path", "-c", "--count"])
    );
    const parsed = parsePosixFlags(flagArgs, {
      "interval|n=s": "3",
      "no-title|t": false,
      "differences|d": false,
      "count|c=s": "",
      path: {
        type: "string",
        short: "p",
        aliases: ["path"],
        accumulate: "array",
        default: []
      }
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`watch: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const intervalSec = Number.parseFloat(String(parsed.flags.interval || "3"));
    if (!Number.isFinite(intervalSec) || intervalSec <= 0) {
      ctx.writeErr(`watch: invalid interval '${String(parsed.flags.interval)}'\n`);
      return 2;
    }
    const intervalMs = Math.max(10, Math.round(intervalSec * 1000));
    const noTitle = Boolean(parsed.flags["no-title"]);
    const differences = Boolean(parsed.flags.differences);
    const countRaw = String(parsed.flags.count || "");
    const maxCount = countRaw ? Number.parseInt(countRaw, 10) : Infinity;
    if (countRaw && (!Number.isFinite(maxCount) || maxCount < 1)) {
      ctx.writeErr(`watch: invalid count '${countRaw}'\n`);
      return 2;
    }

    if (restArgs.length === 0) {
      ctx.writeErr("watch: usage: watch [-n sec] [-t] [-d] [-p path] <command...>\n");
      return 2;
    }

    const explicitPaths = (
      Array.isArray(parsed.flags.path)
        ? (parsed.flags.path as string[])
        : parsed.flags.path
          ? [String(parsed.flags.path)]
          : []
    ).map((p) => resolvePath(ctx.session.cwd, p, ctx.session.env.HOME));

    const isCompoundString =
      restArgs.length === 1 &&
      !ctx.session.hasCommand(restArgs[0]) &&
      (/[\s|;&<>]/.test(restArgs[0]) || ctx.session.aliases.has(restArgs[0].split(/\s+/)[0]));

    let targetPaths = explicitPaths;
    if (targetPaths.length === 0) {
      if (isCompoundString) {
        const inferred = new Set<string>();
        try {
          const stmts = ctx.session.parser.parse(restArgs[0]);
          for (const stmt of stmts) {
            for (const pipe of stmt.pipelines) {
              for (const cmd of pipe.commands) {
                for (const p of inferWatchTargetPaths(cmd.name, cmd.args, ctx)) {
                  inferred.add(p);
                }
              }
            }
          }
        } catch {
          // Ignore parse errors during path inference
        }
        targetPaths = inferred.size > 0 ? Array.from(inferred) : [ctx.session.cwd];
      } else {
        targetPaths = inferWatchTargetPaths(restArgs[0], restArgs.slice(1), ctx);
      }
    }

    const cmdLabel = restArgs.join(" ");
    let prevOutput: string | null = null;
    let tick = 0;

    while (!ctx.signal?.aborted && tick < maxCount) {
      for (const targetPath of targetPaths) {
        ctx.session.vfs.invalidatePath?.(targetPath);
      }

      const res = isCompoundString
        ? await ctx.session.execute(restArgs[0], {
            signal: ctx.signal,
            recordHistory: false,
            color: ctx.useColor
          })
        : await ctx.session.executeCommand(restArgs[0], restArgs.slice(1), {
            signal: ctx.signal,
            color: ctx.useColor
          });

      if (ctx.signal?.aborted) {
        return 130;
      }

      if (tick > 0) {
        if (!ctx.session.clearScreen() && ctx.useColor && !ctx.isPiped) {
          ctx.writeOut("\x1b[2J\x1b[H");
        }
      } else if (ctx.useColor && !ctx.isPiped) {
        ctx.session.clearScreen();
      }

      const rawBody = res.stdout + (res.stderr ? res.stderr : "");
      const body =
        differences && prevOutput !== null && ctx.useColor
          ? highlightChangedLines(prevOutput, rawBody)
          : rawBody;
      prevOutput = rawBody;

      if (!noTitle) {
        const stamp = new Date().toISOString().slice(11, 19);
        ctx.writeOut(`Every ${intervalSec}s: ${cmdLabel}    [${stamp}]\n\n`);
      }
      if (body) {
        ctx.writeOut(body.endsWith("\n") ? body : `${body}\n`);
      }

      tick++;
      if (tick >= maxCount) break;
      const keptRunning = await sleepWithAbort(intervalMs, ctx.signal);
      if (!keptRunning) return 130;
    }

    return ctx.signal?.aborted ? 130 : 0;
  };
}

function tryParseJsonArray(text: string): unknown[] | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("[")) return null;
  try {
    const val = JSON.parse(trimmed);
    return Array.isArray(val) ? val : null;
  } catch {
    return null;
  }
}

function computeJsonArrayTailDelta(prevArr: unknown[], nextArr: unknown[]): string | null {
  const prevKeys = prevArr.map((item) => JSON.stringify(item));
  const nextKeys = nextArr.map((item) => JSON.stringify(item));

  if (
    prevKeys.length === nextKeys.length &&
    prevKeys.every((k, idx) => k === nextKeys[idx])
  ) {
    return "";
  }

  // Find longest suffix of prevKeys matching a prefix/subsequence inside nextKeys (handles sliding windows like actionWindow)
  let matchEndInNext = 0;
  for (let startInPrev = 0; startInPrev < prevKeys.length; startInPrev++) {
    const suffixLen = prevKeys.length - startInPrev;
    if (suffixLen > nextKeys.length) continue;
    let allMatch = true;
    for (let k = 0; k < suffixLen; k++) {
      if (prevKeys[startInPrev + k] !== nextKeys[k]) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      matchEndInNext = suffixLen;
      break;
    }
  }

  if (matchEndInNext > 0 || prevArr.length === 0) {
    const added = nextArr.slice(matchEndInNext);
    if (added.length === 0) return "";
    return added.map((item) => JSON.stringify(item, null, 2) + "\n").join("");
  }

  return null;
}

export function createTailHandler(isHead: boolean): ShellCommandHandler {
  return async (args, ctx) => {
    const cmdName = isHead ? "head" : "tail";
    const normalizedArgs = args.flatMap((a) => (/^-\d+$/.test(a) ? ["-n", a.slice(1)] : [a]));
    const parsed = parsePosixFlags(
      normalizedArgs,
      isHead
        ? { "lines|n=s": "10", "bytes|c=s": "" }
        : { "lines|n=s": "10", "bytes|c=s": "", "follow|f": false, "sleep-interval|s=s": "3" }
    );
    if (parsed.errors.length > 0) {
      ctx.writeErr(`${cmdName}: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const useBytes = parsed.isPresent("bytes");
    let byteCount = 0;
    let fromStartByteOffset = false;
    if (useBytes) {
      const rawBytes = String(parsed.flags.bytes || "").trim();
      fromStartByteOffset = !isHead && rawBytes.startsWith("+");
      byteCount = Number.parseInt(fromStartByteOffset ? rawBytes.slice(1) : rawBytes, 10);
      if (!Number.isFinite(byteCount) || byteCount < 0) {
        ctx.writeErr(`${cmdName}: invalid number of bytes: '${rawBytes}'\n`);
        return 2;
      }
    }

    const lineCount = Number.parseInt(String(parsed.flags.lines || "10"), 10);
    if (!Number.isFinite(lineCount) || lineCount < 0) {
      ctx.writeErr(`${cmdName}: invalid line count\n`);
      return 2;
    }

    const follow = !isHead && Boolean(parsed.flags.follow);
    const sleepSec = !isHead ? Number.parseFloat(String(parsed.flags["sleep-interval"] || "3")) : 3;
    if (follow && (!Number.isFinite(sleepSec) || sleepSec <= 0)) {
      ctx.writeErr(`tail: invalid sleep interval '${String(parsed.flags["sleep-interval"])}'\n`);
      return 2;
    }

    const encoder = new TextEncoder();
    const sliceText = (text: string): string => {
      if (useBytes) {
        const bytes = encoder.encode(text);
        if (isHead) {
          return batchTextDecoder.decode(bytes.slice(0, byteCount));
        }
        if (fromStartByteOffset) {
          const start = Math.max(0, byteCount - 1);
          return batchTextDecoder.decode(bytes.slice(start));
        }
        if (byteCount === 0) return "";
        return batchTextDecoder.decode(bytes.slice(-byteCount));
      }
      if (lineCount === 0) return "";
      const hasTrailing = text.endsWith("\n");
      const lines = text.split(/\r?\n/);
      if (hasTrailing && lines[lines.length - 1] === "") lines.pop();
      const picked = isHead ? lines.slice(0, lineCount) : lines.slice(-lineCount);
      if (picked.length === 0) return "";
      return picked.join("\n") + (hasTrailing || picked.length < lines.length ? "\n" : "");
    };

    const targets = parsed.operands.length > 0 ? parsed.operands : ["-"];
    if (follow && targets.includes("-")) {
      ctx.writeErr("tail: -f requires one or more file operands\n");
      return 2;
    }

    const tracked: Array<{ label: string; resolved: string; prevText: string }> = [];
    let exitCode = 0;

    for (let idx = 0; idx < targets.length; idx++) {
      const target = targets[idx];
      if (targets.length > 1) {
        ctx.writeOut(`${idx > 0 ? "\n" : ""}==> ${target} <==\n`);
      }
      if (target === "-") {
        ctx.writeOut(sliceText(ctx.stdin));
        continue;
      }
      try {
        const resolved = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
        const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
        const str = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
        ctx.writeOut(sliceText(str));
        if (follow) {
          tracked.push({ label: target, resolved, prevText: str });
        }
      } catch (err) {
        ctx.writeErr(`${cmdName}: ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }

    if (!follow || tracked.length === 0) {
      return exitCode;
    }

    const sleepMs = Math.max(10, Math.round(sleepSec * 1000));
    let lastPrintedLabel = tracked.length > 1 ? tracked[tracked.length - 1].label : "";

    while (!ctx.signal?.aborted) {
      const keptRunning = await sleepWithAbort(sleepMs, ctx.signal);
      if (!keptRunning) return 130;

      for (const item of tracked) {
        if (ctx.signal?.aborted) return 130;
        ctx.session.vfs.invalidatePath?.(item.resolved);
        let nextText: string;
        try {
          const raw = await ctx.session.vfs.readFile(item.resolved, "utf-8", ctx.signal);
          nextText = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
        } catch (err) {
          if (ctx.signal?.aborted) return 130;
          ctx.writeErr(`tail: ${item.label}: ${err instanceof Error ? err.message : String(err)}\n`);
          continue;
        }

        if (nextText === item.prevText) continue;

        let delta: string;
        if (nextText.startsWith(item.prevText) && nextText.length > item.prevText.length) {
          delta = nextText.slice(item.prevText.length);
        } else {
          const prevArr = tryParseJsonArray(item.prevText);
          const nextArr = tryParseJsonArray(nextText);
          if (prevArr && nextArr) {
            const arrayDelta = computeJsonArrayTailDelta(prevArr, nextArr);
            delta = arrayDelta !== null ? arrayDelta : sliceText(nextText);
          } else {
            delta = sliceText(nextText);
          }
        }

        item.prevText = nextText;
        if (delta) {
          if (tracked.length > 1 && lastPrintedLabel !== item.label) {
            ctx.writeOut(`\n==> ${item.label} <==\n`);
            lastPrintedLabel = item.label;
          }
          ctx.writeOut(delta);
        }
      }
    }

    return 130;
  };
}
