import AIDGetopt, { type GetoptResult, type GetoptSpec } from "aid-getopt";
import picomatch from "picomatch";
import {
  parse as unbashParse,
  type AndOr,
  type Command,
  type CommandNode,
  type Pipeline,
  type PipelineNode,
  type Redirect,
  type Redirection
} from "unbash";

export type ShellLogicalOp = "&&" | "||" | ";";

export type ShellRedirectKind = ">" | ">>" | "<";

export interface ShellRedirect {
  kind: ShellRedirectKind;
  target: string;
  fd?: number;
}

export interface ShellCommand {
  name: string;
  args: string[];
  redirects: ShellRedirect[];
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
    fd: r.descriptor?.type === "FileDescriptor" ? r.descriptor.value : undefined
  };
}

function mapCommandNode(node: CommandNode): ShellCommand | null {
  if (node.type !== "Command") return null;
  const cmd: Command = node;
  const name = cmd.name?.value ?? cmd.name?.text ?? "";
  if (!name) return null;

  const args = cmd.args.map((arg) => (arg.type === "Word" ? arg.value : arg.text));
  const redirects: ShellRedirect[] = [];
  for (const r of cmd.redirects) {
    const mapped = mapRedirect(r);
    if (mapped) redirects.push(mapped);
  }
  return { name, args, redirects };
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
 * Parses POSIX/GNU CLI flags from pre-tokenized command arguments using aid-getopt's POSIX mode.
 */
export function parsePosixFlags(args: string[], spec: GetoptSpec = {}): GetoptResult {
  return AIDGetopt.posix(args, spec);
}

/**
 * Filters candidate filenames using Bash/POSIX glob matching via picomatch.
 */
export function matchGlob(pattern: string, candidates: string[]): string[] {
  const matcher = picomatch(pattern, { dot: false });
  return candidates.filter((name) => matcher(name));
}

export type { GetoptResult, GetoptSpec };
