import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type SchemanixDriver } from "@schemanix/core";
import { AidDriver } from "@schemanix/driver-aid";
import { MediaWikiDriver, resolveSiteEndpointCandidates } from "@schemanix/driver-mediawiki";
import { createAidClient } from "./aid-auth.js";
import { loadCliEnv } from "./env.js";
import { createCliHttpTransport } from "./image-cache.js";

export interface CliDriverFactoryContext {
  driverId: string;
  site?: string;
  endpoint?: string;
  token?: string;
  activeAdventureShortId?: string;
  /** Active page/title binding for drivers that support it (e.g. `/pages/active`). */
  page?: string;
  allowPublicEdit?: boolean;
  allowPublish?: boolean;
  env: NodeJS.ProcessEnv;
}

export type CliDriverFactory = (ctx: CliDriverFactoryContext) => SchemanixDriver;

export interface CliDriverRegistration {
  id: string;
  aliases?: string[];
  description: string;
  matchesSite?: (site: string) => boolean;
  createDriver: CliDriverFactory;
}

export interface ResolveCliDriverOptions {
  driver?: string;
  site?: string;
  endpoint?: string;
  token?: string;
  activeAdventureShortId?: string;
  page?: string;
  allowPublicEdit?: boolean;
  allowPublish?: boolean;
  env?: NodeJS.ProcessEnv;
  configPath?: string;
}

interface CliConfigFile {
  defaultDriver?: string;
  defaultSite?: string;
}

const registry = new Map<string, CliDriverRegistration>();

function normalizeId(raw: string): string {
  return raw.trim().toLowerCase();
}

function readCliConfig(
  configPath = path.join(os.homedir(), ".config", "schemanix", "config.json")
): CliConfigFile {
  try {
    if (!fs.existsSync(configPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
    return {
      defaultDriver: typeof parsed.defaultDriver === "string" ? parsed.defaultDriver.trim() : undefined,
      defaultSite: typeof parsed.defaultSite === "string" ? parsed.defaultSite.trim() : undefined
    };
  } catch {
    return {};
  }
}

function findRegistrationByName(name: string): CliDriverRegistration | undefined {
  const needle = normalizeId(name);
  if (!needle) return undefined;
  const direct = registry.get(needle);
  if (direct) return direct;
  for (const reg of registry.values()) {
    if (reg.aliases?.some((a) => normalizeId(a) === needle)) {
      return reg;
    }
  }
  return undefined;
}

/**
 * Registers (or overrides) a CLI schema driver in the global `@schemanix/cli` registry.
 */
export function registerCliDriver(registration: CliDriverRegistration): void {
  const key = normalizeId(registration.id);
  if (!key) {
    throw new Error("Driver registration requires a non-empty id.");
  }
  registry.set(key, {
    ...registration,
    id: key
  });
}

/**
 * Removes a registered CLI driver by ID.
 */
export function unregisterCliDriver(id: string): boolean {
  return registry.delete(normalizeId(id));
}

/**
 * Returns all currently registered CLI drivers.
 */
export function getCliDriverRegistrations(): ReadonlyArray<CliDriverRegistration> {
  return Array.from(registry.values());
}

/**
 * Resolves and instantiates a `SchemanixDriver` using `--driver`, `--site`, `SNX_DRIVER` / `SNX_SITE`,
 * optional `~/.config/schemanix/config.json`, or the default `"aid"` driver.
 */
export function resolveCliDriver(options: ResolveCliDriverOptions = {}): {
  registration: CliDriverRegistration;
  driver: SchemanixDriver;
} {
  loadCliEnv();
  const env = options.env ?? process.env;
  const config = readCliConfig(options.configPath);

  const requestedDriver = options.driver?.trim() || env.SNX_DRIVER?.trim() || "";
  const requestedSite = options.site?.trim() || env.SNX_SITE?.trim() || "";

  let registration: CliDriverRegistration | undefined;

  if (requestedDriver) {
    registration = findRegistrationByName(requestedDriver);
    if (!registration) {
      const available = Array.from(registry.keys()).join(", ");
      throw new Error(
        `Unknown Schemanix CLI driver '${requestedDriver}'. Registered drivers: ${available || "(none)"}`
      );
    }
  } else if (requestedSite) {
    registration =
      Array.from(registry.values()).find((reg) => reg.matchesSite?.(requestedSite)) ??
      findRegistrationByName(requestedSite);
    if (!registration) {
      const available = Array.from(registry.keys()).join(", ");
      throw new Error(
        `No registered Schemanix CLI driver matches site '${requestedSite}'. Registered drivers: ${available || "(none)"}`
      );
    }
  } else if (config.defaultDriver) {
    registration = findRegistrationByName(config.defaultDriver);
  } else if (config.defaultSite) {
    registration =
      Array.from(registry.values()).find((reg) => reg.matchesSite?.(config.defaultSite!)) ??
      findRegistrationByName(config.defaultSite);
  }

  if (!registration) {
    registration = registry.get("aid") ?? Array.from(registry.values())[0];
  }
  if (!registration) {
    throw new Error("No Schemanix CLI drivers are registered.");
  }

  const driver = registration.createDriver({
    driverId: registration.id,
    site: requestedSite || config.defaultSite || undefined,
    endpoint: options.endpoint || undefined,
    token: options.token || undefined,
    activeAdventureShortId:
      options.activeAdventureShortId ||
      env.SNX_AID_ACTIVE?.trim() ||
      env.AID_DEFAULT_ADVENTURE_ID?.trim() ||
      undefined,
    page: options.page?.trim() || env.SNX_PAGE?.trim() || undefined,
    allowPublicEdit: options.allowPublicEdit,
    allowPublish: options.allowPublish,
    env
  });

  return { registration, driver };
}

// Built-in default AI Dungeon driver registration
registerCliDriver({
  id: "aid",
  aliases: ["aidungeon", "ai-dungeon"],
  description: "AI Dungeon GraphQL schema driver",
  matchesSite: (site) => /^(aid|aidungeon|ai-dungeon)$/i.test(site.trim()) || /aidungeon\.com/i.test(site),
  createDriver: (ctx) => {
    const allowPublish =
      ctx.allowPublish ?? /^(1|true|yes)$/i.test(ctx.env.SNX_AID_ALLOW_PUBLISH?.trim() ?? "");
    const client = createAidClient({
      endpoint: ctx.endpoint,
      token: ctx.token,
      allowPublish
    });
    const rawTtl = ctx.env.SNX_AID_CACHE_TTL_MS?.trim();
    const parsedTtl = rawTtl !== undefined && rawTtl !== "" ? Number(rawTtl) : NaN;
    const cacheTtlMs = Number.isFinite(parsedTtl) && parsedTtl >= 0 ? parsedTtl : undefined;
    const rawMaxEntries = ctx.env.SNX_AID_CACHE_MAX_ENTRIES?.trim();
    const parsedMaxEntries =
      rawMaxEntries !== undefined && rawMaxEntries !== "" ? Number(rawMaxEntries) : NaN;
    const cacheMaxEntries =
      Number.isFinite(parsedMaxEntries) && parsedMaxEntries >= 64
        ? parsedMaxEntries
        : undefined;
    const extraCreators = (ctx.env.SNX_AID_CREATORS ?? "")
      .split(/[,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const contentRatingFilters = (
      ctx.env.SNX_AID_CONTENT_RATINGS ??
      ctx.env.AID_CONTENT_RATINGS ??
      ""
    )
      .split(/[,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return new AidDriver({
      transport: client,
      httpTransport: createCliHttpTransport(ctx.env),
      endpoint: client.endpoint,
      activeAdventureShortId: ctx.activeAdventureShortId,
      allowPublish,
      ...(cacheTtlMs !== undefined ? { cacheTtlMs } : {}),
      ...(cacheMaxEntries !== undefined ? { cacheMaxEntries } : {}),
      ...(extraCreators.length > 0 ? { extraCreators } : {}),
      ...(contentRatingFilters.length > 0 ? { contentRatingFilters } : {})
    });
  }
});

const AID_SITE_RE = /^(aid|aidungeon|ai-dungeon)$/i;

// Built-in universal MediaWiki / Wikipedia (+ Wikidata) driver registration
registerCliDriver({
  id: "mediawiki",
  aliases: ["mw", "wiki"],
  description: "Universal MediaWiki Action API driver (Wikipedia, Wiktionary, Wikidata, UESP, any api.php wiki)",
  matchesSite: (site) => {
    const raw = site.trim();
    if (!raw || AID_SITE_RE.test(raw) || /aidungeon\.com/i.test(raw)) return false;
    try {
      resolveSiteEndpointCandidates(raw);
      return true;
    } catch {
      return false;
    }
  },
  createDriver: (ctx) => {
    const parseList = (raw?: string): string[] =>
      (raw ?? "")
        .split(/[,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    const rawTtl = (ctx.env.SNX_MW_CACHE_TTL_MS ?? ctx.env.SNX_CACHE_TTL_MS)?.trim();
    const parsedTtl = rawTtl !== undefined && rawTtl !== "" ? Number(rawTtl) : NaN;
    const cacheTtlMs = Number.isFinite(parsedTtl) && parsedTtl >= 0 ? parsedTtl : undefined;
    const extraPages = parseList(ctx.env.SNX_MW_PAGES);
    const extraCategories = parseList(ctx.env.SNX_MW_CATEGORIES);
    const extraUsers = parseList(ctx.env.SNX_MW_USERS);
    return new MediaWikiDriver({
      site: ctx.site,
      endpoint: ctx.endpoint,
      activePage: ctx.page,
      allowPublicEdit: ctx.allowPublicEdit,
      getEnv: (key) => ctx.env[key],
      oauthToken: ctx.token || ctx.env.MW_OAUTH_TOKEN?.trim() || undefined,
      username: ctx.env.MW_USERNAME?.trim() || undefined,
      password: ctx.env.MW_PASSWORD?.trim() || undefined,
      ...(cacheTtlMs !== undefined ? { cacheTtlMs } : {}),
      ...(extraPages.length > 0 ? { extraPages } : {}),
      ...(extraCategories.length > 0 ? { extraCategories } : {}),
      ...(extraUsers.length > 0 ? { extraUsers } : {})
    });
  }
});
