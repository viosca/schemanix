import { normalizeSnxFormat, type SnxOutputFormat } from "@schemanix/shell";
import {
  NodeLocalFsDriver,
  getCliDriverRegistrations,
  loadCliEnv,
  resolveCliDriver
} from "@schemanix/cli";
import type { SchemanixDriver } from "@schemanix/core";
import {
  McpSessionPool,
  normalizeMcpSiteKey,
  type McpSiteResolver
} from "./session-pool.js";
import {
  createSchemanixMcpServer,
  type SchemanixMcpServerHandle
} from "./server.js";

export interface NodeMcpPoolConfig {
  site?: string;
  driver?: string;
  format?: SnxOutputFormat;
  lockSite?: boolean;
  readOnly?: boolean;
  allowPublicEdit?: boolean;
  allowPublish?: boolean;
  localDir?: string;
  noLocal?: boolean;
  localMaxBytes?: number;
  maxSessions?: number;
  defaultTimeoutMs?: number;
  maxTimeoutMs?: number;
  maxOutputBytes?: number;
  token?: string;
  endpoint?: string;
  activeAdventureShortId?: string;
  page?: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Determines the default MCP site key, preferring explicit `--site` / `--driver`,
 * then `AID_TOKEN` if configured, and otherwise falling back to zero-auth `"wikipedia"`.
 */
export function detectDefaultMcpSite(
  config: { site?: string; driver?: string; env?: NodeJS.ProcessEnv } = {}
): string {
  if (!config.env) {
    loadCliEnv();
  }
  const env = config.env ?? process.env;

  const explicitSite = config.site?.trim() || env.SNX_SITE?.trim() || "";
  if (explicitSite) {
    return normalizeMcpSiteKey(explicitSite, "wikipedia");
  }

  const explicitDriver = config.driver?.trim() || env.SNX_DRIVER?.trim() || "";
  if (explicitDriver) {
    return normalizeMcpSiteKey(explicitDriver, "wikipedia");
  }

  if (env.AID_TOKEN?.trim() || env.FIREBASE_TOKEN?.trim()) {
    return "aid";
  }

  return "wikipedia";
}

/**
 * Creates a CLI-backed `McpSiteResolver` using `@schemanix/cli`'s driver registry
 * while stripping `SNX_MW_ALLOW_PUBLIC_EDIT` unless `allowPublicEdit` is enabled by the operator.
 */
export function createCliMcpSiteResolver(config: NodeMcpPoolConfig = {}): McpSiteResolver {
  return (req) => {
    const envCopy: NodeJS.ProcessEnv = { ...(config.env ?? process.env) };
    if (!config.allowPublicEdit) {
      delete envCopy.SNX_MW_ALLOW_PUBLIC_EDIT;
    }
    if (!config.allowPublish) {
      delete envCopy.SNX_AID_ALLOW_PUBLISH;
    }

    const { registration, driver } = resolveCliDriver({
      driver: req.driver,
      site: req.site,
      endpoint: config.endpoint,
      token: config.token,
      activeAdventureShortId: config.activeAdventureShortId,
      page: config.page,
      allowPublicEdit: Boolean(config.allowPublicEdit && req.allowPublicEdit),
      allowPublish: Boolean(config.allowPublish && req.allowPublish),
      env: envCopy
    });

    return {
      siteKey: req.site,
      driverId: registration.id,
      driver
    };
  };
}

/**
 * Creates a Node.js `McpSessionPool` with an isolated in-memory `/local` scratchpad
 * by default (or `NodeLocalFsDriver` only when `localDir` is explicitly provided).
 */
export function createNodeMcpSessionPool(config: NodeMcpPoolConfig = {}): McpSessionPool {
  const defaultSite = detectDefaultMcpSite(config);

  let localDriver: SchemanixDriver | null | undefined;
  let localMode: "memory" | "host" | "disabled";

  if (config.noLocal) {
    localDriver = null;
    localMode = "disabled";
  } else if (config.localDir) {
    localDriver = new NodeLocalFsDriver({
      rootDir: config.localDir,
      readOnly: config.readOnly
    });
    localMode = "host";
  } else {
    localDriver = undefined;
    localMode = "memory";
  }

  const env = config.env ?? process.env;
  const rawFormat = config.format ?? env.SNX_FORMAT;

  return new McpSessionPool({
    resolveSite: createCliMcpSiteResolver(config),
    defaultSite,
    defaultDriver: config.driver,
    defaultFormat: rawFormat ? normalizeSnxFormat(rawFormat) : undefined,
    lockSite: config.lockSite,
    readOnly: config.readOnly,
    allowPublicEdit: config.allowPublicEdit,
    allowPublish: config.allowPublish,
    localDriver,
    localMode,
    localMaxBytes: config.localMaxBytes,
    maxSessions: config.maxSessions,
    defaultTimeoutMs: config.defaultTimeoutMs,
    maxTimeoutMs: config.maxTimeoutMs,
    maxOutputBytes: config.maxOutputBytes
  });
}

/**
 * Lists all registered CLI drivers available to `@schemanix/mcp`.
 */
export function getRegisteredMcpDrivers(): Array<{
  id: string;
  aliases: string[];
  description: string;
}> {
  return getCliDriverRegistrations().map((reg) => ({
    id: reg.id,
    aliases: [...(reg.aliases ?? [])],
    description: reg.description
  }));
}

/**
 * Convenience factory creating a Node/CLI-backed `SchemanixMcpServerHandle`.
 */
export function createNodeSchemanixMcpServer(
  config: NodeMcpPoolConfig = {}
): SchemanixMcpServerHandle {
  const pool = createNodeMcpSessionPool(config);
  return createSchemanixMcpServer({
    pool,
    drivers: getRegisteredMcpDrivers()
  });
}
