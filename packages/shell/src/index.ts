import { posix as ungetoptPosix, type GetoptOptions, type GetoptResult, type GetoptSpec } from "ungetopt";
import picomatch from "picomatch";
import {
  parse as unbashParse,
  type AndOr,
  type Command,
  type CommandNode,
  type Pipeline,
  type PipelineNode,
  type Redirect,
  type Redirection,
  type Word,
  type WordPart
} from "unbash";

export * from "./expand.js";
export * from "./bin-driver.js";
export * from "./rc-driver.js";
export * from "./json-tools.js";
export * from "./text-tools.js";
export * from "./live-tools.js";
export * from "./builtins.js";
export * from "./session.js";

export type ShellLogicalOp = "&&" | "||" | ";";

export type ShellRedirectKind = ">" | ">>" | "<";

export interface ShellRedirect {
  kind: ShellRedirectKind;
  target: string;
  word?: ShellWord;
  fd?: number;
}

export interface ShellWordSegment {
  value: string;
  quoted: "none" | "single" | "double";
  hasGlob: boolean;
  commandSub?: string;
}

export interface ShellWord {
  text: string;
  value: string;
  singleQuoted: boolean;
  doubleQuoted: boolean;
  hasUnquotedGlob: boolean;
  segments: ShellWordSegment[];
}

export interface ShellCommand {
  name: string;
  nameWord?: ShellWord;
  args: string[];
  words?: ShellWord[];
  redirects: ShellRedirect[];
  env?: Record<string, string>;
  envWords?: Record<string, ShellWord>;
}

export interface ShellPipeline {
  commands: ShellCommand[];
  logicalOp?: ShellLogicalOp;
}

export interface ShellStatement {
  pipelines: ShellPipeline[];
}

export interface ShellParser {
  parse(commandLine: string): ShellStatement[];
}

function mapRedirect(redir: Redirection): ShellRedirect | null {
  if (redir.type !== "Redirect") return null;
  const r: Redirect = redir;
  if (r.operator !== ">" && r.operator !== ">>" && r.operator !== "<") {
    return null;
  }
  const target = r.target?.value ?? r.target?.text ?? "";
  if (!target) return null;
  return {
    kind: r.operator,
    target,
    word: r.target ? mapWord(r.target) : undefined,
    fd: r.descriptor?.type === "FileDescriptor" ? r.descriptor.value : undefined
  };
}

function extractCommandSubSource(raw: string): string {
  if (raw.startsWith("$(") && raw.endsWith(")")) {
    return raw.slice(2, -1);
  }
  if (raw.startsWith("`") && raw.endsWith("`")) {
    return raw.slice(1, -1).replace(/\\([`$\\])/g, "$1");
  }
  return raw;
}

function partToSegments(part: WordPart): ShellWordSegment[] {
  switch (part.type) {
    case "Literal":
      return [{ value: part.value, quoted: "none", hasGlob: false }];
    case "Glob":
    case "ExtendedGlob":
    case "BraceExpansion":
      return [{ value: part.text, quoted: "none", hasGlob: true }];
    case "SimpleExpansion":
    case "ParameterExpansion":
      return [{ value: part.text, quoted: "none", hasGlob: false }];
    case "CommandExpansion":
      return [
        {
          value: "",
          quoted: "none",
          hasGlob: false,
          commandSub: extractCommandSubSource(part.text)
        }
      ];
    case "SingleQuoted":
      return [{ value: part.value, quoted: "single", hasGlob: false }];
    case "AnsiCQuoted":
      return [{ value: part.value, quoted: "single", hasGlob: false }];
    case "DoubleQuoted":
    case "LocaleString": {
      const segs: ShellWordSegment[] = [];
      let buf = "";
      for (const child of part.parts) {
        if (child.type === "CommandExpansion") {
          if (buf.length > 0) {
            segs.push({ value: buf, quoted: "double", hasGlob: false });
            buf = "";
          }
          segs.push({
            value: "",
            quoted: "double",
            hasGlob: false,
            commandSub: extractCommandSubSource(child.text)
          });
        } else if (child.type === "Literal") {
          buf += child.value;
        } else {
          buf += child.text;
        }
      }
      if (buf.length > 0 || segs.length === 0) {
        segs.push({ value: buf, quoted: "double", hasGlob: false });
      }
      return segs;
    }
    default:
      return [{ value: part.text, quoted: "none", hasGlob: false }];
  }
}

function mapWord(word: Word): ShellWord {
  const segments: ShellWordSegment[] = [];
  if (word.parts && word.parts.length > 0) {
    for (const part of word.parts) {
      segments.push(...partToSegments(part));
    }
  } else {
    segments.push({
      value: word.value,
      quoted: "none",
      hasGlob: false
    });
  }

  return {
    text: word.text,
    value: word.value,
    singleQuoted: segments.length > 0 && segments.every((s) => s.quoted === "single"),
    doubleQuoted: segments.length > 0 && segments.every((s) => s.quoted === "double"),
    hasUnquotedGlob: segments.some((s) => s.quoted === "none" && s.hasGlob),
    segments
  };
}

/**
 * Formats a filename using GNU shell-escape style quoting when it contains spaces,
 * shell metacharacters, or control characters (e.g. `'Hello World?!'`,
 * `'Configure '$'\n''System Modules'`).
 */
export function shellQuoteName(name: string): string {
  if (!name) return "''";
  const needsQuoting =
    name.startsWith("~") ||
    name.startsWith("#") ||
    /[\x00-\x20\x7f!"#$%&'()*;<=>?[\\\]^`{|}~]/.test(name);

  if (!needsQuoting) {
    return name;
  }

  if (!/[\x00-\x1f\x7f']/.test(name)) {
    return `'${name}'`;
  }

  let out = "";
  let i = 0;
  while (i < name.length) {
    const ch = name[i];
    if (ch === "'") {
      out += "\\'";
      i++;
      continue;
    }
    const code = name.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      let ctrl = "";
      while (i < name.length) {
        const c = name.charCodeAt(i);
        if (c >= 0x20 && c !== 0x7f) break;
        const chCtrl = name[i];
        if (chCtrl === "\n") ctrl += "\\n";
        else if (chCtrl === "\r") ctrl += "\\r";
        else if (chCtrl === "\t") ctrl += "\\t";
        else ctrl += `\\x${c.toString(16).padStart(2, "0")}`;
        i++;
      }
      out += `$'${ctrl}'`;
      continue;
    }
    let plain = "";
    while (i < name.length) {
      const c = name.charCodeAt(i);
      if (name[i] === "'" || c < 0x20 || c === 0x7f) break;
      plain += name[i];
      i++;
    }
    out += `'${plain}'`;
  }

  return out;
}

function mapCommandNode(node: CommandNode): ShellCommand | null {
  if (node.type !== "Command") return null;
  const cmd: Command = node;
  const name = cmd.name?.value ?? cmd.name?.text ?? "";
  const nameWord = cmd.name && cmd.name.type === "Word" ? mapWord(cmd.name) : undefined;
  const env: Record<string, string> = {};
  const envWords: Record<string, ShellWord> = {};
  for (const p of cmd.prefix ?? []) {
    if (p.type === "Assignment" && p.name) {
      env[p.name] = p.value && "value" in p.value ? p.value.value : "";
      if (p.value && p.value.type === "Word") {
        envWords[p.name] = mapWord(p.value);
      }
    }
  }
  const hasEnv = Object.keys(env).length > 0;
  if (!name && !hasEnv) return null;

  const words: ShellWord[] = cmd.args.map((arg) => {
    if (arg.type === "Word") {
      return mapWord(arg);
    }
    if (arg.type === "Assignment") {
      const op = arg.append ? "+=" : "=";
      if (arg.value && arg.value.type === "Word") {
        const vw = mapWord(arg.value);
        return {
          text: arg.text,
          value: `${arg.name}${op}${vw.value}`,
          singleQuoted: false,
          doubleQuoted: false,
          hasUnquotedGlob: vw.hasUnquotedGlob,
          segments: [{ value: `${arg.name}${op}`, quoted: "none", hasGlob: false }, ...vw.segments]
        };
      }
    }
    return {
      text: arg.text,
      value: arg.text,
      singleQuoted: false,
      doubleQuoted: false,
      hasUnquotedGlob: false,
      segments: [{ value: arg.text, quoted: "none", hasGlob: false }]
    };
  });
  const args = words.map((w) => w.value);
  const redirects: ShellRedirect[] = [];
  for (const r of cmd.redirects) {
    const mapped = mapRedirect(r);
    if (mapped) redirects.push(mapped);
  }
  return hasEnv
    ? { name, nameWord, args, words, redirects, env, envWords }
    : { name, nameWord, args, words, redirects };
}

function mapPipelineNode(node: PipelineNode, logicalOp?: ShellLogicalOp): ShellPipeline {
  if (node.type === "Pipeline") {
    const p: Pipeline = node;
    const commands = p.commands
      .map(mapCommandNode)
      .filter((c): c is ShellCommand => c !== null);
    return { commands, logicalOp };
  }
  const single = mapCommandNode(node);
  return {
    commands: single ? [single] : [],
    logicalOp
  };
}

/**
 * Default ShellParser adapter backed by `unbash` (0-dependency POSIX/Bash AST parser).
 */
export class UnbashParser implements ShellParser {
  parse(commandLine: string): ShellStatement[] {
    const script = unbashParse(commandLine);
    if (script.errors && script.errors.length > 0) {
      throw new Error(`Shell syntax error: ${script.errors[0].message}`);
    }

    const statements: ShellStatement[] = [];
    for (const stmt of script.commands) {
      const pipelines: ShellPipeline[] = [];
      if (stmt.command.type === "AndOr") {
        const andOr: AndOr = stmt.command;
        for (let i = 0; i < andOr.commands.length; i++) {
          const op: ShellLogicalOp | undefined = i > 0 ? andOr.operators[i - 1] : undefined;
          pipelines.push(mapPipelineNode(andOr.commands[i], op));
        }
      } else {
        pipelines.push(mapPipelineNode(stmt.command));
      }
      if (pipelines.some((p) => p.commands.length > 0)) {
        statements.push({ pipelines });
      }
    }
    return statements;
  }
}

export const defaultShellParser: ShellParser = new UnbashParser();

/**
 * Parses POSIX/GNU CLI flags from pre-tokenized command arguments using ungetopt's POSIX mode.
 */
export function parsePosixFlags(
  args: string[],
  spec: GetoptSpec = {},
  options: Omit<GetoptOptions, "mode"> = {}
): GetoptResult {
  return ungetoptPosix(args, spec, options);
}

/**
 * Filters candidate filenames using Bash/POSIX glob matching via picomatch.
 */
export function matchGlob(pattern: string, candidates: string[]): string[] {
  const matcher = picomatch(pattern, { dot: false });
  return candidates.filter((name) => matcher(name));
}

export type { GetoptOptions, GetoptResult, GetoptSpec };
