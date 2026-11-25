import { dirname, joinPath, resolvePath } from "@schemanix/core";
import { matchGlob, type ShellCommand, type ShellWord, type ShellWordSegment } from "./index.js";
import type { ShellSession } from "./session.js";

function lookupEnv(name: string, session: ShellSession): string {
  if (name === "?") return String(session.lastExitCode);
  return session.env[name] ?? "";
}

function expandVarString(raw: string, session: ShellSession): string {
  return raw.replace(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*|\?)\}|([A-Za-z_][A-Za-z0-9_]*|\?))/g, (_m, braced, bare) => {
    const key = (braced ?? bare) as string;
    return lookupEnv(key, session);
  });
}

function expandSegment(seg: ShellWordSegment, isFirstSegment: boolean, session: ShellSession): string {
  if (seg.quoted === "single") {
    return seg.value;
  }
  if (seg.quoted === "double") {
    return expandVarString(seg.value, session);
  }
  let text = seg.value;
  if (isFirstSegment) {
    const home = session.env.HOME || "/";
    if (text === "~") {
      text = home;
    } else if (text.startsWith("~/")) {
      text = joinPath(home, text.slice(2));
    }
  }
  return expandVarString(text, session);
}

function buildExpandedWord(word: ShellWord, session: ShellSession): { value: string; hasUnquotedGlob: boolean } {
  if (!word.segments || word.segments.length === 0) {
    return { value: word.value, hasUnquotedGlob: word.hasUnquotedGlob };
  }
  let out = "";
  let hasGlob = false;
  for (let i = 0; i < word.segments.length; i++) {
    const seg = word.segments[i];
    out += expandSegment(seg, i === 0, session);
    if (seg.quoted === "none" && seg.hasGlob) {
      hasGlob = true;
    }
  }
  return { value: out, hasUnquotedGlob: hasGlob };
}

async function expandGlobPattern(
  pattern: string,
  session: ShellSession,
  signal?: AbortSignal
): Promise<string[]> {
  const slashIdx = pattern.lastIndexOf("/");
  let dirToken = "";
  let filePattern = pattern;

  if (slashIdx !== -1) {
    dirToken = pattern.slice(0, slashIdx + 1); // keep trailing slash
    filePattern = pattern.slice(slashIdx + 1);
  }

  const targetDir = dirToken
    ? resolvePath(session.cwd, dirToken === "/" ? "/" : dirToken.slice(0, -1), session.env.HOME)
    : session.cwd;

  try {
    const entries = await session.vfs.readdir(targetDir, signal);
    const names = entries.map((e) => e.name);
    const matched = matchGlob(filePattern, names).sort();
    if (matched.length === 0) {
      return [pattern];
    }
    return matched.map((name) => `${dirToken}${name}`);
  } catch {
    return [pattern];
  }
}

/**
 * Expands variables, tilde prefixes, and unquoted globs for a ShellCommand's arguments.
 */
export async function expandCommandWords(
  cmd: ShellCommand,
  session: ShellSession,
  signal?: AbortSignal
): Promise<string[]> {
  if (!cmd.words || cmd.words.length === 0) {
    const out: string[] = [];
    for (const arg of cmd.args) {
      const home = session.env.HOME || "/";
      let val = arg;
      if (val === "~") val = home;
      else if (val.startsWith("~/")) val = joinPath(home, val.slice(2));
      val = expandVarString(val, session);
      if (/[*?[\]]/.test(val)) {
        out.push(...(await expandGlobPattern(val, session, signal)));
      } else {
        out.push(val);
      }
    }
    return out;
  }

  const expanded: string[] = [];
  for (const word of cmd.words) {
    const { value, hasUnquotedGlob } = buildExpandedWord(word, session);
    if (hasUnquotedGlob && /[*?[\]{}]/.test(value)) {
      expanded.push(...(await expandGlobPattern(value, session, signal)));
    } else {
      expanded.push(value);
    }
  }
  return expanded;
}

export function expandStringValue(raw: string, session: ShellSession): string {
  const home = session.env.HOME || "/";
  let text = raw;
  if (text === "~") {
    text = home;
  } else if (text.startsWith("~/")) {
    text = joinPath(home, text.slice(2));
  }
  return expandVarString(text, session);
}

export { dirname };
