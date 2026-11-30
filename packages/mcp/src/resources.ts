import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ErrorCode,
  McpError,
  type ReadResourceResult,
  type Resource
} from "@modelcontextprotocol/sdk/types.js";
import {
  SchemanixVFS,
  VFSError,
  isJsonModeTag,
  joinPath,
  normalizePath,
  splitPath,
  type SchemanixFileSystem,
  type VFSStat
} from "@schemanix/core";
import { truncateUtf8Output, type McpSessionPool } from "./session-pool.js";

function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Formats a canonical `snx://<site>/<path>` resource URI with RFC-safe segment encoding.
 */
export function formatSnxResourceUri(site: string, vfsPath: string): string {
  const norm = normalizePath(vfsPath);
  const encSite = encodeURIComponent(site);
  if (norm === "/") {
    return `snx://${encSite}/`;
  }
  const encodedSegments = splitPath(norm).map((seg) => encodeURIComponent(seg));
  return `snx://${encSite}/${encodedSegments.join("/")}`;
}

/**
 * Parses `snx://<site>/<path>` URI & template variables into `{ site, vfsPath }`.
 */
export function parseSnxResourceTarget(
  uri: URL,
  variables: Record<string, string | string[]> = {}
): { site: string; vfsPath: string } {
  const rawSiteVar = Array.isArray(variables.site) ? variables.site[0] : variables.site;
  const site = safeDecodeSegment((rawSiteVar ?? uri.hostname ?? "").trim());

  const rawPathVar = Array.isArray(variables.path)
    ? variables.path.join("/")
    : variables.path;
  const rawPath = rawPathVar !== undefined ? rawPathVar : uri.pathname.replace(/^\/+/, "");

  const decodedSegments = rawPath
    .split("/")
    .filter((seg) => seg.length > 0)
    .map((seg) => safeDecodeSegment(seg));

  const vfsPath = decodedSegments.length > 0 ? joinPath("/", ...decodedSegments) : "/";
  return { site, vfsPath };
}

/**
 * Infers an MCP resource MIME type from Schemanix `modeTag`, `metadata.extension`, or filename.
 */
export function inferMcpResourceMimeType(
  vfsPath: string,
  stat?: Pick<VFSStat, "modeTag" | "metadata">
): string {
  const metaExt =
    typeof stat?.metadata?.extension === "string" ? stat.metadata.extension.toLowerCase() : "";
  const dotIdx = vfsPath.lastIndexOf(".");
  const pathExt = dotIdx >= 0 ? vfsPath.slice(dotIdx).toLowerCase() : "";
  const ext = metaExt || pathExt;

  if (isJsonModeTag(stat?.modeTag) || ext === ".json") {
    return "application/json";
  }
  if (ext === ".md") {
    return "text/markdown";
  }
  if (ext === ".wiki") {
    return "text/x-wiki";
  }
  if (ext === ".html") {
    return "text/html";
  }
  if (ext === ".yaml" || ext === ".yml") {
    return "application/yaml";
  }
  if (ext === ".js") {
    return "text/javascript";
  }
  return "text/plain";
}

/**
 * Lists concrete high-signal MCP resources across `/local` and active pooled site sessions.
 */
export async function listSnxResources(
  pool: McpSessionPool,
  signal?: AbortSignal
): Promise<Resource[]> {
  const byUri = new Map<string, Resource>();
  const addResource = (res: Resource): void => {
    if (!byUri.has(res.uri)) {
      byUri.set(res.uri, res);
    }
  };

  if (pool.localDriver !== null) {
    try {
      const localEntries = await pool.localDriver.readdir("/", signal);
      for (const entry of localEntries) {
        const childPath = `/${entry.name}`;
        const uri = formatSnxResourceUri("local", childPath);
        addResource({
          uri,
          name: `/local/${entry.name}`,
          mimeType:
            entry.type === "directory" && !isJsonModeTag(entry.modeTag)
              ? "text/plain"
              : inferMcpResourceMimeType(entry.name, entry),
          description:
            entry.type === "directory"
              ? "Directory in /local scratchpad"
              : "Staged file in /local scratchpad"
        });
      }
    } catch {
      // Ignore empty/unreadable /local listing errors
    }
  }

  if (pool.getActiveSessions().length === 0) {
    try {
      await pool.getOrCreateSession(pool.defaultSite, signal);
    } catch {
      // Offline or unconfigured default site should not break resources/list
    }
  }

  for (const entry of pool.getActiveSessions()) {
    const candidates: Array<{
      path: string;
      name: string;
      mimeType?: string;
      description: string;
    }> = [
      {
        path: "/site",
        name: `${entry.siteKey}:/site`,
        mimeType: "application/json",
        description: `Site metadata for ${entry.siteKey}`
      },
      {
        path: "/pages/active",
        name: `${entry.siteKey}:/pages/active`,
        mimeType: "application/json",
        description: `Active page on ${entry.siteKey}`
      }
    ];

    const home = entry.session.env.HOME;
    if (home && home !== "/") {
      candidates.push(
        {
          path: home,
          name: `${entry.siteKey}:${home}`,
          description: `Home directory (${home}) on ${entry.siteKey}`
        },
        {
          path: `${home}/adventures/active`,
          name: `${entry.siteKey}:${home}/adventures/active`,
          mimeType: "application/json",
          description: `Active adventure on ${entry.siteKey}`
        },
        {
          path: `${home}/sandbox`,
          name: `${entry.siteKey}:${home}/sandbox`,
          mimeType: "text/x-wiki",
          description: `Personal user sandbox on ${entry.siteKey}`
        }
      );
    }

    for (const candidate of candidates) {
      try {
        const st = await entry.vfs.lstat(candidate.path, signal);
        addResource({
          uri: formatSnxResourceUri(entry.siteKey, candidate.path),
          name: candidate.name,
          mimeType:
            candidate.mimeType ?? inferMcpResourceMimeType(candidate.path, st),
          description: candidate.description
        });
      } catch {
        // Candidate path does not exist on this driver
      }
    }
  }

  return Array.from(byUri.values());
}

/**
 * Reads a Schemanix VFS file, `j:*` JSON-tree node, or directory preview at `snx://<site>/<path>`.
 */
export async function readSnxResource(
  pool: McpSessionPool,
  uri: URL,
  variables: Record<string, string | string[]> = {},
  signal?: AbortSignal
): Promise<ReadResourceResult> {
  const { site, vfsPath } = parseSnxResourceTarget(uri, variables);
  if (!site) {
    throw new McpError(ErrorCode.InvalidParams, `Invalid snx:// resource URI: ${uri.toString()}`);
  }

  let vfs: SchemanixFileSystem;
  let siteLabel: string;

  if (site.toLowerCase() === "local") {
    if (pool.localDriver === null) {
      throw new McpError(ErrorCode.InvalidParams, "ENOENT: /local scratchpad is disabled");
    }
    const localVfs = new SchemanixVFS();
    localVfs.mount("/", pool.localDriver);
    vfs = localVfs;
    siteLabel = "local";
  } else {
    try {
      const entry = await pool.getOrCreateSession(site, signal);
      vfs = entry.vfs;
      siteLabel = entry.siteKey;
    } catch (err) {
      throw new McpError(
        ErrorCode.InvalidParams,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  let st: VFSStat;
  try {
    st = await vfs.stat(vfsPath, signal);
  } catch (err) {
    throw new McpError(
      ErrorCode.InvalidParams,
      err instanceof Error ? err.message : String(err)
    );
  }

  try {
    const raw = await vfs.readFile(vfsPath, "utf-8", signal);
    const trunc = truncateUtf8Output(String(raw), pool.maxOutputBytes);
    return {
      contents: [
        {
          uri: uri.toString(),
          mimeType: inferMcpResourceMimeType(vfsPath, st),
          text: trunc.text
        }
      ]
    };
  } catch (readErr) {
    if (
      readErr instanceof VFSError &&
      (readErr.code === "EISDIR" || readErr.code === "E2BIG")
    ) {
      try {
        const entries = await vfs.readdir(vfsPath, signal);
        const header = `# Directory: ${formatSnxResourceUri(siteLabel, vfsPath)}`;
        const lines =
          entries.length > 0
            ? entries.map((e) => {
                const tag = e.modeTag ?? (e.type === "directory" ? "d:dir" : "f:ro");
                const childUri = formatSnxResourceUri(siteLabel, joinPath(vfsPath, e.name));
                return `${tag}  ${e.name}  ->  ${childUri}`;
              })
            : ["(empty directory)"];
        const preview = truncateUtf8Output([header, ...lines].join("\n") + "\n", pool.maxOutputBytes);
        return {
          contents: [
            {
              uri: uri.toString(),
              mimeType: "text/plain",
              text: preview.text
            }
          ]
        };
      } catch (dirErr) {
        throw new McpError(
          ErrorCode.InvalidParams,
          dirErr instanceof Error ? dirErr.message : String(dirErr)
        );
      }
    }

    throw new McpError(
      ErrorCode.InvalidParams,
      readErr instanceof Error ? readErr.message : String(readErr)
    );
  }
}

/**
 * Registers the `snx://{site}/{+path}` MCP resource template and dynamic listings.
 */
export function registerSchemanixMcpResources(mcpServer: McpServer, pool: McpSessionPool): void {
  const template = new ResourceTemplate("snx://{site}/{+path}", {
    list: async (extra) => ({
      resources: await listSnxResources(pool, extra.signal)
    })
  });

  mcpServer.registerResource(
    "schemanix-vfs",
    template,
    {
      title: "Schemanix VFS Node",
      description:
        "Read any file, section, JSON-tree node (j:*), or directory preview across Schemanix sites (snx://<site>/<path>) and /local (snx://local/<path>)."
    },
    async (uri, variables, extra) => readSnxResource(pool, uri, variables, extra.signal)
  );
}
