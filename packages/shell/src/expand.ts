import { dirname, joinPath, resolvePath } from "@schemanix/core";
import { matchGlob, type ShellCommand, type ShellWord, type ShellWordSegment } from "./index.js";
import type { ShellSession } from "./session.js";

function lookupEnv(name: string, session: ShellSession): string {
  if (name === "?") return String(session.lastExitCode);
  return session.env[name] ?? "";
}

function expandVarString(raw: string, session: ShellSession): string {
  return raw.replace(
    /\$(?:\{([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[?#@*])\}|([A-Za-z_][A-Za-z0-9_]*|[0-9]|[?#@*]))/g,
    (_m, braced, bare) => {
      const key = (braced ?? bare) as string;
      return lookupEnv(key, session);
    }
  );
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

function splitByIfs(text: string, ifsEnv: string | undefined): string[] {
  if (ifsEnv === "") {
    return text.length > 0 ? [text] : [];
  }
  // Default to newline splitting so entity names and usernames with spaces stay intact unquoted.
  const ifs = ifsEnv ?? "\n";
  if (ifs === "\n") {
    return text.split(/\r?\n/).filter((part) => part.length > 0);
  }
  const escaped = ifs.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
  const re = new RegExp(`[${escaped}]+`);
  return text.split(re).filter((part) => part.length > 0);
}

interface ExpandedCandidate {
  value: string;
  globPattern: string;
  hasGlob: boolean;
}

interface WordExpandOutcome {
  candidates: ExpandedCandidate[];
  subFailed: boolean;
  lastSubExitCode: number;
}

function isQuotedTildePrefix(segments: ShellWordSegment[]): boolean {
  if (segments.length < 2) return false;
  const first = segments[0];
  return (
    first.quoted === "none" &&
    first.commandSub === undefined &&
    first.value === "~"
  );
}

async function expandWordParts(
  word: ShellWord,
  session: ShellSession,
  signal?: AbortSignal,
  onStderr?: (chunk: string) => void
): Promise<WordExpandOutcome> {
  if (!word.segments || word.segments.length === 0) {
    const val = expandVarString(expandTildePrefix(word.value, session.env.HOME || "/"), session);
    return {
      candidates: [{ value: val, globPattern: val, hasGlob: word.hasUnquotedGlob }],
      subFailed: false,
      lastSubExitCode: 0
    };
  }

  const segments = word.segments;

  // Handle `~'Lionhearted Ricky'` and `~"Lionhearted Ricky"/scenarios`:
  // unbash parses the leading `~` as Literal("~") followed by a quoted username segment.
  if (isQuotedTildePrefix(segments)) {
    const tailSegments = segments.slice(1);
    const tailOutcome = await expandWordParts(
      {
        text: word.text.slice(1),
        value: word.value.slice(1),
        singleQuoted: false,
        doubleQuoted: false,
        hasUnquotedGlob: false,
        segments: tailSegments
      },
      session,
      signal,
      onStderr
    );
    const home = session.env.HOME || "/";
    const rewritten: ExpandedCandidate[] = tailOutcome.candidates.map((cand) => {
      const tail = cand.value;
      let resolved: string;
      if (!tail) {
        resolved = home;
      } else if (tail.startsWith("/")) {
        resolved = joinPath(home, tail.slice(1));
      } else {
        const slashIdx = tail.indexOf("/");
        if (slashIdx === -1) {
          resolved = joinPath("/home", tail);
        } else {
          resolved = joinPath("/home", tail.slice(0, slashIdx), tail.slice(slashIdx + 1));
        }
      }
      return {
        value: resolved,
        globPattern: escapeGlobLiteral(resolved),
        hasGlob: cand.hasGlob
      };
    });
    return {
      candidates: rewritten,
      subFailed: tailOutcome.subFailed,
      lastSubExitCode: tailOutcome.lastSubExitCode
    };
  }

  let candidates: ExpandedCandidate[] = [{ value: "", globPattern: "", hasGlob: false }];
  let hadExplicitToken = false;
  let subFailed = false;
  let lastSubExitCode = 0;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.commandSub !== undefined) {
      const res = await session.runCommandSubstitution(seg.commandSub, signal, onStderr);
      lastSubExitCode = res.exitCode;
      if (res.exitCode !== 0) {
        subFailed = true;
      }
      if (seg.quoted === "double") {
        hadExplicitToken = true;
        const escaped = escapeGlobLiteral(res.stdout);
        candidates = candidates.map((c) => ({
          value: c.value + res.stdout,
          globPattern: c.globPattern + escaped,
          hasGlob: c.hasGlob
        }));
      } else {
        const fields = splitByIfs(res.stdout, session.env.IFS);
        if (fields.length === 0) {
          continue;
        }
        hadExplicitToken = true;
        const next: ExpandedCandidate[] = [];
        for (const base of candidates) {
          for (const field of fields) {
            next.push({
              value: base.value + field,
              globPattern: base.globPattern + escapeGlobLiteral(field),
              hasGlob: base.hasGlob
            });
          }
        }
        candidates = next;
      }
      continue;
    }

    let text: string;
    if (seg.quoted === "single") {
      hadExplicitToken = true;
      text = seg.value;
    } else if (seg.quoted === "double") {
      hadExplicitToken = true;
      text = expandVarString(seg.value, session);
    } else {
      let raw = seg.value;
      if (i === 0) {
        raw = expandTildePrefix(raw, session.env.HOME || "/");
      }
      text = expandVarString(raw, session);
      if (text.length > 0) {
        hadExplicitToken = true;
      }
    }

    const isGlob = seg.quoted === "none" && seg.hasGlob;
    const globPart = isGlob ? text : escapeGlobLiteral(text);
    candidates = candidates.map((c) => ({
      value: c.value + text,
      globPattern: c.globPattern + globPart,
      hasGlob: c.hasGlob || isGlob
    }));
  }

  if (!hadExplicitToken) {
    return { candidates: [], subFailed, lastSubExitCode };
  }
  return { candidates, subFailed, lastSubExitCode };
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

export interface CommandWordExpansionResult {
  args: string[];
  subFailed: boolean;
  lastSubExitCode: number;
}

/**
 * Expands command substitutions, variables, tilde prefixes, and unquoted globs,
 * also returning substitution exit metadata for callers like `runCommand`.
 */
export async function expandCommandWordsWithMeta(
  cmd: ShellCommand,
  session: ShellSession,
  signal?: AbortSignal,
  onStderr?: (chunk: string) => void
): Promise<CommandWordExpansionResult> {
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
    return { args: out, subFailed: false, lastSubExitCode: 0 };
  }

  const expanded: string[] = [];
  let subFailed = false;
  let lastSubExitCode = 0;

  for (const word of cmd.words) {
    const outcome = await expandWordParts(word, session, signal, onStderr);
    if (outcome.subFailed) {
      subFailed = true;
      lastSubExitCode = outcome.lastSubExitCode;
    }
    for (const cand of outcome.candidates) {
      if (cand.hasGlob && /[*?[\]{}]/.test(cand.globPattern)) {
        expanded.push(...(await expandGlobPattern(cand.globPattern, cand.value, session, signal)));
      } else {
        expanded.push(cand.value);
      }
    }
  }
  return { args: expanded, subFailed, lastSubExitCode };
}

/**
 * Expands variables, tilde prefixes, command substitutions, and unquoted globs for a ShellCommand's arguments.
 */
export async function expandCommandWords(
  cmd: ShellCommand,
  session: ShellSession,
  signal?: AbortSignal
): Promise<string[]> {
  const { args } = await expandCommandWordsWithMeta(cmd, session, signal);
  return args;
}

export async function expandSingleWord(
  word: ShellWord | undefined,
  rawFallback: string,
  session: ShellSession,
  signal?: AbortSignal,
  onStderr?: (chunk: string) => void
): Promise<{ value: string; exitCode: number }> {
  if (!word) {
    return { value: expandStringValue(rawFallback, session), exitCode: 0 };
  }
  const outcome = await expandWordParts(word, session, signal, onStderr);
  return {
    value: outcome.candidates.map((c) => c.value).join(" "),
    exitCode: outcome.lastSubExitCode
  };
}

export function expandStringValue(raw: string, session: ShellSession): string {
  const text = expandTildePrefix(raw, session.env.HOME || "/");
  return expandVarString(text, session);
}
