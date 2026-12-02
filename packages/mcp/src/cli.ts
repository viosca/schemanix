import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { parsePosixFlags, type SnxOutputFormat } from "@schemanix/shell";
import {
  createNodeSchemanixMcpServer,
  type NodeMcpPoolConfig
} from "./node-site-resolver.js";
import { MCP_SERVER_VERSION, type SchemanixMcpServerHandle } from "./server.js";

export interface McpCliRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface RunMcpCliDependencies {
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  createTransport?: () => Transport;
  redirectConsoleToStderr?: boolean;
  onReady?: (handle: SchemanixMcpServerHandle) => void;
}

export function getMcpHelpText(): string {
  return [
    `schemanix-mcp v${MCP_SERVER_VERSION} — Schemanix Model Context Protocol (MCP) Stdio Server`,
    "",
    "Usage: schemanix-mcp [options]",
    "       snx-mcp [options]",
    "       snx mcp [options]",
    "",
    "Options:",
    "      --site <preset|url>     Default target site (default: aid if AID_TOKEN set, else wikipedia)",
    "      --driver <id>           Default driver ID (e.g. wikipedia/mediawiki, aid)",
    "      --format <fmt>          Default unpiped output view: json | yaml | toon | gron",
    "      --lock-site             Restrict server to the default site only (EACCES on others)",
    "  -r, --read-only             Hard-lock all writes across all drivers and /local (EROFS)",
    "      --allow-public-edit     Unlock MediaWiki public namespace edits (operator-only lock)",
    "      --allow-publish         Unlock AI Dungeon scenario publish controls (operator-only lock)",
    "  -l, --local <dir>           Mount host directory at /local (default: isolated RAM scratchpad)",
    "      --no-local              Disable /local mount completely",
    "      --local-max-bytes <n>   Max bytes for in-memory /local scratchpad (default: 33554432)",
    "      --max-output-bytes <n>  Max stdout/stderr/resource bytes per call (default: 65536)",
    "      --timeout-ms <ms>       Default command timeout in ms (default: 30000, max: 120000)",
    "      --max-sessions <n>      Max pooled site sessions (default: 8)",
    "  -a, --adventure <id>        Override active adventure shortId (aid driver)",
    "      --page <title>          Bind /pages/active to a wiki page (mediawiki driver)",
    "      --endpoint <url>        Custom API/GraphQL endpoint",
    "      --token <tok>           Explicit auth/Bearer token",
    "  -h, --help                  Display help",
    "  -v, --version               Display version"
  ].join("\n");
}

export function parseMcpCliArgs(
  argv: string[],
  env?: NodeJS.ProcessEnv
): {
  help: boolean;
  version: boolean;
  error?: string;
  config: NodeMcpPoolConfig;
} {
  const parsed = parsePosixFlags(argv, {
    "help|h": false,
    "version|v": false,
    "site=s": "",
    "driver=s": "",
    "format=s": "",
    "lock-site": false,
    "read-only|r": false,
    "allow-public-edit": false,
    "allow-publish": false,
    "local|l=s": "",
    "no-local": false,
    "local-max-bytes=i": 33_554_432,
    "max-output-bytes=i": 65_536,
    "timeout-ms=i": 30_000,
    "max-sessions=i": 8,
    "adventure|a=s": "",
    "page=s": "",
    "endpoint=s": "",
    "token=s": ""
  });

  if (parsed.errors.length > 0) {
    return { help: false, version: false, error: parsed.errors.join("\n"), config: {} };
  }

  if (parsed.operands.length > 0) {
    return {
      help: false,
      version: false,
      error: `Unexpected argument '${parsed.operands[0]}'.`,
      config: {}
    };
  }

  const localDir = String(parsed.flags.local || "").trim();
  const noLocal = Boolean(parsed.flags["no-local"]);
  if (localDir && noLocal) {
    return {
      help: false,
      version: false,
      error: "Cannot combine '--local' and '--no-local'.",
      config: {}
    };
  }

  const checkPositiveFlag = (flagName: string): string | undefined => {
    if (!parsed.isPresent(flagName)) return undefined;
    const val = parsed.flags[flagName];
    if (typeof val !== "number" || !Number.isInteger(val) || val <= 0) {
      return `Invalid --${flagName} value '${String(val)}'. Expected a positive integer.`;
    }
    return undefined;
  };

  for (const name of ["local-max-bytes", "max-output-bytes", "timeout-ms", "max-sessions"]) {
    const err = checkPositiveFlag(name);
    if (err) {
      return { help: false, version: false, error: err, config: {} };
    }
  }

  let format: SnxOutputFormat | undefined;
  if (parsed.isPresent("format")) {
    const rawFmt = String(parsed.flags.format || "").trim().toLowerCase();
    if (rawFmt !== "json" && rawFmt !== "yaml" && rawFmt !== "toon" && rawFmt !== "gron") {
      return {
        help: false,
        version: false,
        error: `Invalid --format value '${rawFmt}'. Expected json, yaml, toon, or gron.`,
        config: {}
      };
    }
    format = rawFmt;
  }

  return {
    help: Boolean(parsed.flags.help),
    version: Boolean(parsed.flags.version),
    config: {
      site: String(parsed.flags.site || "").trim() || undefined,
      driver: String(parsed.flags.driver || "").trim() || undefined,
      format,
      lockSite: Boolean(parsed.flags["lock-site"]),
      readOnly: Boolean(parsed.flags["read-only"]),
      allowPublicEdit: Boolean(parsed.flags["allow-public-edit"]),
      allowPublish: Boolean(parsed.flags["allow-publish"]),
      localDir: localDir || undefined,
      noLocal,
      localMaxBytes: parsed.isPresent("local-max-bytes")
        ? Number(parsed.flags["local-max-bytes"])
        : undefined,
      maxOutputBytes: parsed.isPresent("max-output-bytes")
        ? Number(parsed.flags["max-output-bytes"])
        : undefined,
      defaultTimeoutMs: parsed.isPresent("timeout-ms")
        ? Number(parsed.flags["timeout-ms"])
        : undefined,
      maxSessions: parsed.isPresent("max-sessions")
        ? Number(parsed.flags["max-sessions"])
        : undefined,
      activeAdventureShortId: String(parsed.flags.adventure || "").trim() || undefined,
      page: String(parsed.flags.page || "").trim() || undefined,
      endpoint: String(parsed.flags.endpoint || "").trim() || undefined,
      token: String(parsed.flags.token || "").trim() || undefined,
      env
    }
  };
}

/**
 * Runs the Schemanix MCP stdio server CLI.
 */
export async function runMcpCli(
  argv: string[],
  deps: RunMcpCliDependencies = {}
): Promise<McpCliRunResult> {
  const writeOut = deps.writeOut ?? ((t: string) => process.stdout.write(t));
  const writeErr = deps.writeErr ?? ((t: string) => process.stderr.write(t));
  const parsed = parseMcpCliArgs(argv, deps.env);

  if (parsed.error) {
    const stderr = `${parsed.error}\nRun 'schemanix-mcp --help' for usage.\n`;
    writeErr(stderr);
    return { exitCode: 2, stdout: "", stderr };
  }

  if (parsed.version) {
    const stdout = `schemanix-mcp v${MCP_SERVER_VERSION}\n`;
    writeOut(stdout);
    return { exitCode: 0, stdout, stderr: "" };
  }

  if (parsed.help) {
    const stdout = `${getMcpHelpText()}\n`;
    writeOut(stdout);
    return { exitCode: 0, stdout, stderr: "" };
  }

  const shouldRedirect = deps.redirectConsoleToStderr ?? !deps.createTransport;
  const origConsole = {
    log: console.log,
    info: console.info,
    debug: console.debug,
    warn: console.warn
  };
  if (shouldRedirect) {
    const toErr = (...args: unknown[]) => console.error(...args);
    console.log = toErr;
    console.info = toErr;
    console.debug = toErr;
    console.warn = toErr;
  }

  const usesStdio = !deps.createTransport;
  const handle = createNodeSchemanixMcpServer(parsed.config);
  const transport = deps.createTransport ? deps.createTransport() : new StdioServerTransport();

  try {
    await handle.mcpServer.connect(transport);
    deps.onReady?.(handle);

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      const prevOnClose = transport.onclose;
      transport.onclose = () => {
        prevOnClose?.();
        done();
      };

      const onSig = (): void => done();
      const cleanup = (): void => {
        process.removeListener("SIGINT", onSig);
        process.removeListener("SIGTERM", onSig);
        deps.signal?.removeEventListener("abort", onSig);
        if (usesStdio) {
          process.stdin.removeListener("end", onSig);
          process.stdin.removeListener("close", onSig);
        }
      };

      if (deps.signal?.aborted) {
        done();
        return;
      }

      process.on("SIGINT", onSig);
      process.on("SIGTERM", onSig);
      deps.signal?.addEventListener("abort", onSig, { once: true });
      if (usesStdio) {
        process.stdin.on("end", onSig);
        process.stdin.on("close", onSig);
      }
    });

    return { exitCode: 0, stdout: "", stderr: "" };
  } finally {
    await handle.close().catch(() => undefined);
    if (shouldRedirect) {
      console.log = origConsole.log;
      console.info = origConsole.info;
      console.debug = origConsole.debug;
      console.warn = origConsole.warn;
    }
  }
}
