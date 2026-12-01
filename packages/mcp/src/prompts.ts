import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ErrorCode,
  McpError,
  type GetPromptResult
} from "@modelcontextprotocol/sdk/types.js";
import type { DriverManualTopicSpec } from "@schemanix/core";
import { z } from "zod";
import type { McpDriverMetadata } from "./server.js";
import type { McpPooledSessionEntry, McpSessionPool } from "./session-pool.js";

/**
 * Formats a `DriverManualTopicSpec` into clean Markdown/text for MCP prompts.
 */
export function formatDriverManualTopic(topic: DriverManualTopicSpec): string {
  const lines: string[] = [`NAME\n  ${topic.name} - ${topic.summary}`];
  const synopsisList = Array.isArray(topic.synopsis) ? topic.synopsis : [topic.synopsis];
  if (synopsisList.length > 0) {
    lines.push("SYNOPSIS\n" + synopsisList.map((s) => `  ${s}`).join("\n"));
  }
  if (topic.options && topic.options.length > 0) {
    lines.push(
      "OPTIONS\n" +
        topic.options.map((o) => `  ${o.flags}  — ${o.description}`).join("\n")
    );
  }
  if (topic.notes && topic.notes.length > 0) {
    lines.push("NOTES\n" + topic.notes.map((n) => `  - ${n}`).join("\n"));
  }
  if (topic.examples && topic.examples.length > 0) {
    lines.push("EXAMPLES\n" + topic.examples.map((e) => `  $ ${e}`).join("\n"));
  }
  return lines.join("\n\n");
}

/**
 * Synthesizes a driver/site-specific MCP guide from live `SchemanixDriver` metadata.
 */
export function buildDriverGuideText(entry: McpPooledSessionEntry, task?: string): string {
  const lines: string[] = [
    `# Schemanix Driver Guide — ${entry.driver.name} (site: ${entry.siteKey}, driver: ${entry.driverId})`,
    `Session state: cwd=${entry.session.cwd} | home=${entry.session.env.HOME || "/"} | format=${entry.session.env.SNX_FORMAT || "json"} | mode=${entry.driver.capabilities.readOnly ? "read-only" : "read-write (Rule-7 guarded)"}`
  ];

  const scopes = entry.driver.scopeDescriptions;
  if (scopes && Object.keys(scopes).length > 0) {
    lines.push(
      "## Root VFS Scopes\n" +
        Object.entries(scopes)
          .map(([path, desc]) => `- \`${path}\` — ${desc}`)
          .join("\n")
    );
  }

  if (entry.driver.statColumns && entry.driver.statColumns.length > 0) {
    lines.push(
      "## Custom `ls` Stat Columns (`ls -l -O <cols>`)\n" +
        entry.driver.statColumns
          .map(
            (col) =>
              `- \`${col.key}\` (${col.header})${col.aliases?.length ? ` [aliases: ${col.aliases.join(", ")}]` : ""}`
          )
          .join("\n")
    );
  }

  if (entry.driver.flagBadges && entry.driver.flagBadges.length > 0) {
    lines.push(
      "## Flag Badges (`ls -l -O flags`)\n" +
        entry.driver.flagBadges
          .map((b) => `- \`[${b.badge}]\` (metadata: \`${b.metadataKey}\`)`)
          .join("\n")
    );
  }

  if (entry.driver.manualTopics && entry.driver.manualTopics.length > 0) {
    lines.push("## Driver Manual\n" + formatDriverManualTopic(entry.driver.manualTopics[0]));
  }

  lines.push(
    `## Resource URIs\n- Direct VFS reads: \`snx://${entry.siteKey}<path>\`\n- Shared scratchpad: \`snx://local/<file>\``
  );

  if (task?.trim()) {
    lines.push(`## Requested Task\n${task.trim()}`);
  }

  return lines.join("\n\n") + "\n";
}

/**
 * Builds the `schemanix-quickstart` MCP prompt text for AI agents.
 */
export function buildQuickstartPromptText(
  pool: McpSessionPool,
  drivers?: ReadonlyArray<McpDriverMetadata>,
  goal?: string
): string {
  const lines: string[] = [
    "# Schemanix VFS & POSIX Shell Quickstart",
    `Server mode: ${pool.lockSite ? `locked to '${pool.defaultSite}'` : `multi-site (default: '${pool.defaultSite}')`} | format: ${pool.defaultFormat} | writes: ${pool.readOnly ? "read-only" : pool.allowPublicEdit ? "public edits unlocked" : "Rule-7 safe defaults"} | /local: ${pool.localMode}`,
    [
      "## Progressive Disclosure & Navigation",
      "- Start with `ls -l /` or `snx_sites` to see root scopes and active `SNX_FORMAT`.",
      "- Prefer targeted reads (`ls <dir>`, `head`, `tail`, `grep`, `json '<query>' <path>`, `toon <path>` / `json -t` for compact tabular arrays, `gron -b <path> | grep <pat>` for path-preserving search, or individual `sections/`) instead of dumping huge files.",
      "- Default unpiped output view is controlled by `SNX_FORMAT` (`json|yaml|toon|gron`; inspect via `printenv SNX_FORMAT`, persist via `export -s SNX_FORMAT=toon`, or override per-command with `-j`/`-y`/`-t`). Pipes/redirects stay canonical JSON.",
      "- Nodes tagged `j:ro` or `j:rw` work both as JSON files (`cat`, `json`, `yaml`, `toon`, `gron`, `patch`) and as traversable directories (`cd`, `ls`, `cat <field>`)."
    ].join("\n"),
    [
      "## Surgical Mutations & `stdin` Piping",
      "- Use `json -i -s .field=value <path>` or `sed -i` for atomic single-field updates without rewriting entire documents.",
      "- Pass multi-line content cleanly via `snx_exec`'s `stdin` parameter (e.g. `command: \"cat > /local/draft.txt\"`, `stdin: \"...\"`).",
      "- Stage or transfer artifacts across sites via `/local` (`cp` / `>`), or read directly with `snx://<site>/<path>` MCP resources.",
      "- Use `man <command|driver>` or `<command> --help` anytime you need flag details."
    ].join("\n")
  ];

  if (drivers && drivers.length > 0) {
    lines.push(
      "## Registered Drivers\n" +
        drivers
          .map(
            (d) =>
              `- \`${d.id}\`${d.aliases.length ? ` (aliases: ${d.aliases.join(", ")})` : ""} — ${d.description}`
          )
          .join("\n")
    );
  }

  if (goal?.trim()) {
    lines.push(`## Current Goal\n${goal.trim()}`);
  }

  return lines.join("\n\n") + "\n";
}

function buildPromptResult(description: string, text: string): GetPromptResult {
  return {
    description,
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text
        }
      }
    ]
  };
}

/**
 * Registers `schemanix-quickstart`, `driver-guide`, and per-driver `<id>-guide` MCP prompts.
 */
export function registerSchemanixMcpPrompts(
  mcpServer: McpServer,
  pool: McpSessionPool,
  drivers?: ReadonlyArray<McpDriverMetadata>
): void {
  mcpServer.registerPrompt(
    "schemanix-quickstart",
    {
      title: "Schemanix VFS & Shell Quickstart",
      description:
        "Concise guide to Schemanix POSIX pipelines, j:* JSON-tree nodes, progressive disclosure, and /local cross-site workflows.",
      argsSchema: {
        goal: z
          .string()
          .optional()
          .describe("Optional task or goal to accomplish with Schemanix.")
      }
    },
    (args) =>
      buildPromptResult(
        "Schemanix VFS & POSIX Shell Quickstart",
        buildQuickstartPromptText(pool, drivers, args.goal)
      )
  );

  mcpServer.registerPrompt(
    "driver-guide",
    {
      title: "Schemanix Active Site / Driver Guide",
      description:
        "Generates a schema-native VFS scope, column, and command guide for any allowed Schemanix site or driver.",
      argsSchema: {
        site: z
          .string()
          .optional()
          .describe("Target site preset, driver ID, or URL (defaults to server defaultSite)."),
        task: z
          .string()
          .optional()
          .describe("Optional task to accomplish on the target site.")
      }
    },
    async (args, extra) => {
      try {
        const entry = await pool.getOrCreateSession(args.site, extra.signal);
        return buildPromptResult(
          `Schemanix guide for ${entry.siteKey} (${entry.driverId})`,
          buildDriverGuideText(entry, args.task)
        );
      } catch (err) {
        throw new McpError(
          ErrorCode.InvalidParams,
          err instanceof Error ? err.message : String(err)
        );
      }
    }
  );

  for (const drv of drivers ?? []) {
    mcpServer.registerPrompt(
      `${drv.id}-guide`,
      {
        title: `Schemanix ${drv.id} Driver Guide`,
        description: `VFS layout, scopes, stat columns, and idiomatic examples for the ${drv.id} driver (${drv.description}).`,
        argsSchema: {
          site: z
            .string()
            .optional()
            .describe(`Optional site preset or URL for ${drv.id}.`),
          task: z.string().optional().describe("Optional task to accomplish.")
        }
      },
      async (args, extra) => {
        const targetSite =
          args.site?.trim() || (pool.defaultDriver === drv.id ? pool.defaultSite : drv.id);
        try {
          const entry = await pool.getOrCreateSession(targetSite, extra.signal);
          return buildPromptResult(
            `Schemanix ${drv.id} guide (${entry.siteKey})`,
            buildDriverGuideText(entry, args.task)
          );
        } catch (err) {
          throw new McpError(
            ErrorCode.InvalidParams,
            err instanceof Error ? err.message : String(err)
          );
        }
      }
    );
  }
}
