import { parsePosixFlags } from "@schemanix/shell";

export const CLI_VERSION = "0.1.0";

export interface CliRunResult {
  exitCode: number;
  output: string;
}

/**
 * Parses top-level Schemanix CLI arguments using POSIX option rules.
 */
export function runCliArgs(argv: string[]): CliRunResult {
  const parsed = parsePosixFlags(argv, {
    "version|v": false,
    "help|h": false
  });

  if (parsed.errors.length > 0) {
    return {
      exitCode: 2,
      output: `${parsed.errors.join("\n")}\nRun 'snx --help' for usage.`
    };
  }

  if (parsed.flags.version) {
    return {
      exitCode: 0,
      output: `schemanix v${CLI_VERSION}`
    };
  }

  if (parsed.flags.help || parsed.operands.length === 0) {
    return {
      exitCode: 0,
      output: [
        `schemanix (snx) v${CLI_VERSION} — Schema-Native Virtual Operating System`,
        "Usage: snx [options] [command...]",
        "  -h, --help      Display help",
        "  -v, --version   Display version"
      ].join("\n")
    };
  }

  return {
    exitCode: 0,
    output: `Schemanix CLI ready (Session 1 REPL pending): ${parsed.operands.join(" ")}`
  };
}
