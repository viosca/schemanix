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

function expandTildePrefix(text: string, home: string): string {
  if (text === "~") return home;
  if (text.startsWith("~/")) return joinPath(home, text.slice(2));
  const userMatch = text.match(/^~([A-Za-z0-9_.-]+)(\/.*)?$/);
  if (userMatch) {
    return joinPath("/home", userMatch[1], userMatch[2] ?? "");
  }
  return text;
}

function escapeGlobLiteral(text: string): string {
  return text.replace(/[\\*?[\]{}()!]/g, "\\$&");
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
    text = expandTildePrefix(text, session.env.HOME || "/");
  }
  return expandVarString(text, session);
}

function buildExpandedWord(
  word: ShellWord,
  session: ShellSession
): { value: string; globPattern: string; hasUnquotedGlob: boolean } {
  if (!word.segments || word.segments.length === 0) {
    return { value: word.value, globPattern: word.value, hasUnquotedGlob: word.hasUnquotedGlob };
  }
  let out = "";
  let globPat = "";
  let hasGlob = false;
  for (let i = 0; i < word.segments.length; i++) {
    const seg = word.segments[i];
    const expanded = expandSegment(seg, i === 0, session);
    out += expanded;
    if (seg.quoted === "none" && seg.hasGlob) {
      hasGlob = true;
      globPat += expanded;
    } else {
      globPat += escapeGlobLiteral(expanded);
    }
  }
  return { value: out, globPattern: globPat, hasUnquotedGlob: hasGlob };
}

function splitDirAndPattern(pattern: string): { dirToken: string; filePattern: string } {
  let slashIdx = -1;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === "\\" && i + 1 < pattern.length) {
      i++;
      continue;
    }
    if (pattern[i] === "/") {
      slashIdx = i;
    }
  }
  if (slashIdx === -1) {
    return { dirToken: "", filePattern: pattern };
  }
  return {
    dirToken: pattern.slice(0, slashIdx + 1),
    filePattern: pattern.slice(slashIdx + 1)
  };
}

function unescapeGlobSlashPrefix(rawDirToken: string): string {
  return rawDirToken.replace(/\\([\\*?[\]{}()!])/g, "$1");
}

async function expandGlobPattern(
  globPattern: string,
  literalFallback: string,
  session: ShellSession,
  signal?: AbortSignal
): Promise<string[]> {
  const { dirToken: rawDirToken, filePattern } = splitDirAndPattern(globPattern);
  const dirToken = unescapeGlobSlashPrefix(rawDirToken);

  const targetDir = dirToken
    ? resolvePath(session.cwd, dirToken === "/" ? "/" : dirToken.slice(0, -1), session.env.HOME)
    : session.cwd;

  try {
    const entries = await session.vfs.readdir(targetDir, signal);
    const names = entries.map((e) => e.name);
    const matched = matchGlob(filePattern, names).sort();
    if (matched.length === 0) {
      return [literalFallback];
    }
    return matched.map((name) => `${dirToken}${name}`);
  } catch {
    return [literalFallback];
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
      let val = expandTildePrefix(arg, session.env.HOME || "/");
      val = expandVarString(val, session);
      if (/[*?[\]]/.test(val)) {
        out.push(...(await expandGlobPattern(val, val, session, signal)));
      } else {
        out.push(val);
      }
    }
    return out;
  }

  const expanded: string[] = [];
  for (const word of cmd.words) {
    const { value, globPattern, hasUnquotedGlob } = buildExpandedWord(word, session);
    if (hasUnquotedGlob && /[*?[\]{}]/.test(globPattern)) {
      expanded.push(...(await expandGlobPattern(globPattern, value, session, signal)));
    } else {
      expanded.push(value);
    }
  }
  return expanded;
}

export function expandStringValue(raw: string, session: ShellSession): string {
  const text = expandTildePrefix(raw, session.env.HOME || "/");
  return expandVarString(text, session);
}

export { dirname };
