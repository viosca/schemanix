import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { registerSchemanixMcpPrompts } from "./prompts.js";
import { registerSchemanixMcpResources } from "./resources.js";
import type { McpSessionPool } from "./session-pool.js";

export const MCP_SERVER_VERSION = "0.6.1";

export interface McpDriverMetadata {
  id: string;
  aliases: string[];
  description: string;
}

export interface CreateSchemanixMcpServerOptions {
  pool: McpSessionPool;
  name?: string;
  version?: string;
  drivers?: ReadonlyArray<McpDriverMetadata>;
}

export interface SchemanixMcpServerHandle {
  readonly mcpServer: McpServer;
  readonly pool: McpSessionPool;
  close(): Promise<void>;
}

function buildExecToolDescription(
  pool: McpSessionPool,
  drivers?: ReadonlyArray<McpDriverMetadata>
): string {
  const scopeMode = pool.lockSite
    ? `locked to '${pool.defaultSite}'`
    : `multi-site (default: '${pool.defaultSite}')`;
  const writeMode = pool.readOnly
    ? "strict read-only (EROFS on all writes)"
    : pool.allowPublicEdit
      ? "read-write (public edits unlocked by operator)"
      : "Rule-7 safe defaults (drafts & ~/sandbox writable; public namespaces locked)";
  const localInfo =
    pool.localMode === "disabled"
      ? "disabled"
      : pool.localMode === "host"
        ? "mounted host directory at /local"
        : "shared in-memory scratchpad at /local";

  const lines = [
    "Execute a POSIX / JSON-tree shell command or pipeline inside Schemanix VFS.",
    `Session mode: ${scopeMode}; writes: ${writeMode}; /local: ${localInfo}.`,
    "Key idioms: ls -l, cat [-t], grep, head, tail, json [-t] '<query>' <path>, json -i -s .key=val <path>, yaml, toon, gron [-bu], diff -r, patch, cp, mv, rm -f, ln -s, originof, pathof, man <topic>.",
    "Nodes tagged j:ro / j:rw act as both JSON files (cat/json/toon/gron/patch) and directories (cd/ls/cat field). Use /local to stage or transfer files across sites."
  ];

  if (drivers && drivers.length > 0) {
    lines.push(
      `Registered drivers: ${drivers.map((d) => `${d.id}${d.aliases.length ? ` (${d.aliases.join(", ")})` : ""}`).join("; ")}.`
    );
  }

  return lines.join(" ");
}

/**
 * Creates a transport-neutral Schemanix `McpServer` exposing `snx_exec` and `snx_sites`
 * backed by a stateful `McpSessionPool` (zero `node:*` imports).
 */
export function createSchemanixMcpServer(
  options: CreateSchemanixMcpServerOptions
): SchemanixMcpServerHandle {
  const { pool, drivers } = options;
  const mcpServer = new McpServer({
    name: options.name ?? "schemanix",
    version: options.version ?? MCP_SERVER_VERSION
  });

  mcpServer.registerTool(
    "snx_exec",
    {
      title: "Schemanix Shell Execute",
      description: buildExecToolDescription(pool, drivers),
      annotations: {
        readOnlyHint: pool.readOnly,
        destructiveHint: !pool.readOnly,
        openWorldHint: true
      },
      inputSchema: {
        command: z
          .string()
          .min(1)
          .describe(
            "POSIX / JSON-tree shell command or pipeline (e.g. \"ls -l /pages\", \"cat '/pages/Alan Turing/summary'\", \"json .claims /wikidata/Q7251\")."
          ),
        site: z
          .string()
          .optional()
          .describe(
            "Target site preset, driver ID, or wiki URL (e.g. 'wikipedia', 'fr.wikipedia', 'wikidata', 'uesp', 'aid', 'https://coppermind.net'). Omit to use default site."
          ),
        cwd: z
          .string()
          .optional()
          .describe("Working directory to switch to before executing command."),
        stdin: z
          .string()
          .optional()
          .describe(
            "Standard input piped into the command (for multi-line cat/patch/json payloads without shell quoting)."
          ),
        timeoutMs: z
          .number()
          .int()
          .min(25)
          .max(120_000)
          .optional()
          .describe("Per-call timeout in milliseconds (default 30000, max 120000).")
      }
    },
    async (args, extra) => {
      const result = await pool.execute({
        command: args.command,
        site: args.site,
        cwd: args.cwd,
        stdin: args.stdin,
        timeoutMs: args.timeoutMs,
        signal: extra.signal
      });
      return {
        isError: result.exitCode !== 0,
        content: [{ type: "text" as const, text: result.formattedText }]
      };
    }
  );

  mcpServer.registerTool(
    "snx_sites",
    {
      title: "Schemanix Sites & Drivers",
      description:
        "Inspect Schemanix MCP server configuration, active pooled site sessions, registered drivers, and root VFS scopes.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      },
      inputSchema: {
        site: z
          .string()
          .optional()
          .describe("Optional site preset, driver ID, or URL to initialize and inspect.")
      }
    },
    async (args, extra) => {
      try {
        const summary = await pool.describeSites(args.site, extra.signal);
        const payload = {
          ...summary,
          registeredDrivers: drivers ?? []
        };
        return {
          content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }]
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: err instanceof Error ? err.message : String(err)
            }
          ]
        };
      }
    }
  );

  registerSchemanixMcpResources(mcpServer, pool);
  registerSchemanixMcpPrompts(mcpServer, pool, drivers);

  return {
    mcpServer,
    pool,
    close: () => mcpServer.close()
  };
}
