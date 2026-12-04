import {
  FetchHttpTransport,
  TokenBucketLimiter,
  type HttpTransport
} from "@schemanix/core";
import { MediaWikiCookieJar, formatOAuthBearerHeader } from "./auth.js";
import { resolveSiteEndpointCandidates } from "./presets.js";
import type {
  GetPagesOptions,
  MediaWikiBatchPagesResult,
  MediaWikiCategoryMember,
  MediaWikiCurrentUser,
  MediaWikiEditOptions,
  MediaWikiEditResult,
  MediaWikiMoveOptions,
  MediaWikiMoveResult,
  MediaWikiNamespaceInfo,
  MediaWikiPageStructure,
  MediaWikiPageSummary,
  MediaWikiParsedLink,
  MediaWikiProtectionRule,
  MediaWikiPublicUser,
  MediaWikiRandomPageEntry,
  MediaWikiRecentChange,
  MediaWikiRevisionMeta,
  MediaWikiRevisionRecord,
  MediaWikiSearchHit,
  MediaWikiSectionInfo,
  MediaWikiSiteInfo,
  MediaWikiUserContrib,
  MediaWikiWatchlistEntry,
  NormalizedWikibaseEntity
} from "./types.js";
import {
  collectReferencedWikibaseIds,
  normalizeWikibaseEntity,
  normalizeWikibaseId,
  type RawWikibaseEntity
} from "./wikibase.js";

export const SCHEMANIX_MW_USER_AGENT =
  "Schemanix/0.7.0 (https://github.com/viosca/schemanix; schemanix-cli)";
export const SCHEMANIX_MW_API_USER_AGENT =
  "Schemanix/0.7.0 (https://github.com/viosca/schemanix)";
export const MAX_MEDIAWIKI_BATCH_SIZE = 50;

export class MediaWikiApiError extends Error {
  readonly code: string;
  readonly status?: number;

  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = "MediaWikiApiError";
    this.code = code;
    this.status = status;
  }
}

export interface MediaWikiClientOptions {
  site?: string;
  endpoint?: string;
  wikibaseEndpoint?: string | false;
  transport?: HttpTransport;
  fetchImpl?: typeof fetch;
  userAgent?: string;
  apiUserAgent?: string;
  isBrowser?: boolean;
  browserOrigin?: string;
  authenticated?: boolean;
  oauthToken?: string;
  getOAuthToken?: () => string | undefined | Promise<string | undefined>;
  username?: string;
  password?: string;
  cookieJar?: MediaWikiCookieJar;
  corsOriginMode?: "auto" | "anonymous" | "omit";
  maxRequestsPerSecond?: number;
  maxMutationsPerSecond?: number;
  maxlag?: number | false;
  disableRateLimiting?: boolean;
}

interface RawSiteInfoResponse {
  query?: {
    general?: {
      sitename?: string;
      dbname?: string;
      lang?: string;
      base?: string;
      mainpage?: string;
      generator?: string;
      scriptpath?: string;
      articlepath?: string;
      case?: string;
      "wikibase-repo"?: string;
    };
    namespaces?: Record<
      string,
      {
        id?: number;
        name?: string;
        canonical?: string;
        case?: string;
        subpages?: boolean;
        content?: boolean;
      }
    >;
    namespacealiases?: Array<{ id?: number; alias?: string }>;
  };
}

interface RawBatchPagesResponse {
  query?: {
    normalized?: Array<{ from?: string; to?: string }>;
    redirects?: Array<{ from?: string; to?: string }>;
    pages?: Array<{
      pageid?: number;
      ns?: number;
      title?: string;
      missing?: boolean;
      redirect?: boolean;
      length?: number;
      touched?: string;
      lastrevid?: number;
      watchers?: number;
      contentmodel?: string;
      pagelanguage?: string;
      fullurl?: string;
      extract?: string;
      description?: string;
      pageprops?: { wikibase_item?: string; [key: string]: unknown };
      categories?: Array<{ ns?: number; title?: string }>;
      protection?: Array<{ type?: string; level?: string; expiry?: string }>;
      revisions?: Array<{ revid?: number; timestamp?: string; user?: string }>;
    }>;
  };
}

const SITEINFO_PARAMS: Record<string, string | number> = {
  action: "query",
  meta: "siteinfo",
  siprop: "general|namespaces|namespacealiases",
  format: "json",
  formatversion: 2
};

function parseSiteInfo(raw: RawSiteInfoResponse): MediaWikiSiteInfo {
  const g = raw.query?.general ?? {};
  const namespaces: Record<number, MediaWikiNamespaceInfo> = {};
  const namespaceByName: Record<string, number> = {};

  for (const [key, ns] of Object.entries(raw.query?.namespaces ?? {})) {
    const id = typeof ns.id === "number" ? ns.id : Number(key);
    if (!Number.isFinite(id)) continue;
    const name = typeof ns.name === "string" ? ns.name : "";
    const canonical = typeof ns.canonical === "string" ? ns.canonical : undefined;
    namespaces[id] = {
      id,
      name,
      canonical,
      case: ns.case,
      subpages: Boolean(ns.subpages),
      content: Boolean(ns.content)
    };
    if (name) namespaceByName[name.toLowerCase()] = id;
    if (canonical) namespaceByName[canonical.toLowerCase()] = id;
  }

  for (const aliasEntry of raw.query?.namespacealiases ?? []) {
    if (typeof aliasEntry.id === "number" && typeof aliasEntry.alias === "string" && aliasEntry.alias) {
      namespaceByName[aliasEntry.alias.toLowerCase()] = aliasEntry.id;
    }
  }

  return {
    sitename: g.sitename ?? "MediaWiki",
    dbname: g.dbname ?? "",
    lang: g.lang ?? "en",
    base: g.base ?? "",
    mainpage: g.mainpage ?? "Main Page",
    generator: g.generator ?? "MediaWiki",
    scriptpath: g.scriptpath ?? "",
    articlepath: g.articlepath ?? "/wiki/$1",
    case: g.case === "case-sensitive" ? "case-sensitive" : "first-letter",
    wikibaseRepoUrl: typeof g["wikibase-repo"] === "string" ? g["wikibase-repo"] : undefined,
    namespaces,
    namespaceByName
  };
}

function stripCategoryPrefix(rawTitle: string, categoryPrefix?: string): string {
  if (categoryPrefix && rawTitle.startsWith(`${categoryPrefix}:`)) {
    return rawTitle.slice(categoryPrefix.length + 1);
  }
  return rawTitle.replace(/^Category:/i, "");
}

/**
 * Universal MediaWiki Action API (`api.php?format=json&formatversion=2`) client
 * supporting site presets, endpoint auto-probing, CORS `origin=*`, etiquette headers,
 * rate limiting, and 50-item batch queries.
 */
export class MediaWikiClient {
  private readonly transport: HttpTransport;
  private readonly probeCandidates: string[];
  private readonly isBrowser: boolean;
  private readonly browserOrigin?: string;
  private readonly authenticated: boolean;
  private readonly corsOriginMode: "auto" | "anonymous" | "omit";
  private readonly wikibaseEndpointOpt?: string | false;
  private readonly oauthToken?: string;
  private readonly getOAuthToken?: () => string | undefined | Promise<string | undefined>;
  private readonly username?: string;
  private readonly password?: string;
  private readonly cookieJar: MediaWikiCookieJar;
  private readonly customTransportProvided: boolean;
  private readonly limiter: TokenBucketLimiter | null;
  private readonly mutationLimiter: TokenBucketLimiter | null;
  private readonly maxlag: number | false;
  private readonly entityLabelCache = new Map<string, string>();

  private resolvedEndpoint: string | null;
  private siteInfoCache: MediaWikiSiteInfo | null = null;
  private siteInfoPromise: Promise<MediaWikiSiteInfo> | null = null;
  private endpointPromise: Promise<string> | null = null;
  private loggedIn = false;
  private loginPromise: Promise<{ userid: number; username: string }> | null = null;
  private currentUserCache: MediaWikiCurrentUser | null = null;
  private currentUserPromise: Promise<MediaWikiCurrentUser> | null = null;
  private csrfTokenCache: string | null = null;
  private watchTokenCache: string | null = null;

  constructor(options: MediaWikiClientOptions = {}) {
    this.isBrowser =
      options.isBrowser ??
      (typeof window !== "undefined" && typeof document !== "undefined");
    this.browserOrigin =
      options.browserOrigin ??
      (typeof globalThis !== "undefined" &&
      "location" in globalThis &&
      typeof (globalThis as { location?: { origin?: string } }).location?.origin === "string"
        ? (globalThis as { location: { origin: string } }).location.origin
        : undefined);
    this.oauthToken = options.oauthToken?.trim() || undefined;
    this.getOAuthToken = options.getOAuthToken;
    this.username = options.username?.trim() || undefined;
    this.password = options.password;
    this.cookieJar = options.cookieJar ?? new MediaWikiCookieJar();
    this.customTransportProvided = Boolean(options.transport);
    this.authenticated =
      options.authenticated ??
      Boolean(this.oauthToken || this.getOAuthToken || (this.username && this.password));
    this.corsOriginMode = options.corsOriginMode ?? "auto";
    this.wikibaseEndpointOpt = options.wikibaseEndpoint;

    if (options.endpoint?.trim()) {
      this.resolvedEndpoint = options.endpoint.trim();
      this.probeCandidates = [this.resolvedEndpoint];
    } else {
      const spec = resolveSiteEndpointCandidates(options.site);
      this.resolvedEndpoint = spec.directEndpoint ?? null;
      this.probeCandidates = spec.directEndpoint
        ? [spec.directEndpoint]
        : (spec.probeCandidates ?? []);
    }

    this.transport =
      options.transport ??
      new FetchHttpTransport({
        userAgent: this.isBrowser ? undefined : (options.userAgent ?? SCHEMANIX_MW_USER_AGENT),
        apiUserAgent: options.apiUserAgent ?? SCHEMANIX_MW_API_USER_AGENT,
        getAuthHeaders: async (url): Promise<Record<string, string>> => {
          if (!this.isPrimaryEndpointOrigin(url)) return {};
          const rawTok = this.oauthToken ?? (await this.getOAuthToken?.());
          if (!rawTok?.trim()) return {};
          const headerVal = formatOAuthBearerHeader(rawTok);
          return headerVal ? { Authorization: headerVal } : {};
        },
        getCookieHeader: (url) =>
          this.isPrimaryEndpointOrigin(url) ? this.cookieJar.getCookieHeader(url) : undefined,
        onSetCookie: (url, setCookies) => {
          if (this.isPrimaryEndpointOrigin(url)) {
            this.cookieJar.setCookiesFromUrl(url, setCookies);
          }
        },
        fetchImpl: options.fetchImpl
      });

    this.limiter = options.disableRateLimiting
      ? null
      : new TokenBucketLimiter({
          requestsPerSecond: options.maxRequestsPerSecond ?? 10,
          burstCapacity: Math.max(1, Math.ceil(options.maxRequestsPerSecond ?? 10)),
          maxConcurrent: 4
        });
    this.mutationLimiter = options.disableRateLimiting
      ? null
      : new TokenBucketLimiter({
          requestsPerSecond: options.maxMutationsPerSecond ?? 1,
          burstCapacity: 1,
          maxConcurrent: 1
        });
    this.maxlag = options.maxlag === undefined ? 5 : options.maxlag;
  }

  get endpoint(): string | null {
    return this.resolvedEndpoint;
  }

  get hasBotCredentials(): boolean {
    return Boolean(this.username && this.password && !this.oauthToken && !this.getOAuthToken);
  }

  get mayHaveAuthSession(): boolean {
    return this.authenticated || this.isBrowser || this.customTransportProvided;
  }

  private isPrimaryEndpointOrigin(url: string): boolean {
    let targetOrigin: string;
    try {
      targetOrigin = new URL(url).origin;
    } catch {
      return false;
    }
    if (this.resolvedEndpoint) {
      try {
        return new URL(this.resolvedEndpoint).origin === targetOrigin;
      } catch {
        return false;
      }
    }
    return this.probeCandidates.some((cand) => {
      try {
        return new URL(cand).origin === targetOrigin;
      } catch {
        return false;
      }
    });
  }

  private shouldSendAnonymousOrigin(endpointUrl: string): boolean {
    if (this.corsOriginMode === "anonymous") return true;
    if (this.corsOriginMode === "omit") return false;
    if (!this.isBrowser) return false;
    if (!this.browserOrigin || this.browserOrigin === "null") return true;
    try {
      return new URL(endpointUrl).origin !== this.browserOrigin;
    } catch {
      return true;
    }
  }

  private buildUrl(
    endpointUrl: string,
    params: Record<string, string | number | boolean | undefined>
  ): string {
    const search = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === false) continue;
      search.set(k, v === true ? "1" : String(v));
    }
    search.set("format", "json");
    search.set("formatversion", "2");
    if (this.shouldSendAnonymousOrigin(endpointUrl) && !search.has("origin")) {
      search.set("origin", "*");
    }
    const sep = endpointUrl.includes("?") ? "&" : "?";
    return `${endpointUrl}${sep}${search.toString()}`;
  }

  private async sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return;
    if (signal?.aborted) {
      throw new MediaWikiApiError("ABORTED", "MediaWiki request aborted");
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = (): void => {
        clearTimeout(timer);
        reject(new MediaWikiApiError("ABORTED", "MediaWiki request aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private async dispatchFetch(
    url: string,
    init: RequestInit,
    signal?: AbortSignal
  ): Promise<Response> {
    if (signal?.aborted) {
      throw new MediaWikiApiError("ABORTED", "MediaWiki request aborted");
    }
    const finalInit: RequestInit = { ...init, signal };
    if (this.isBrowser && finalInit.credentials === undefined) {
      finalInit.credentials = this.shouldSendAnonymousOrigin(url) ? "omit" : "include";
    }
    const exec = () => this.transport.fetch(url, finalInit);
    const res = this.limiter ? await this.limiter.schedule(exec, signal) : await exec();
    if (res.status === 429) {
      const retryRaw = Number(res.headers.get("retry-after"));
      const delayMs =
        Number.isFinite(retryRaw) && retryRaw > 0 ? Math.min(2000, retryRaw * 1000) : 500;
      await this.sleepWithSignal(delayMs, signal);
      return this.limiter ? this.limiter.schedule(exec, signal) : exec();
    }
    return res;
  }

  async resolveEndpoint(signal?: AbortSignal): Promise<string> {
    if (this.resolvedEndpoint) return this.resolvedEndpoint;
    if (this.endpointPromise) return this.endpointPromise;

    this.endpointPromise = (async () => {
      const errors: string[] = [];
      for (const candidate of this.probeCandidates) {
        try {
          const url = this.buildUrl(candidate, SITEINFO_PARAMS);
          const res = await this.dispatchFetch(url, { method: "GET" }, signal);
          if (!res.ok) {
            errors.push(`${candidate} -> HTTP ${res.status}`);
            continue;
          }
          const json = (await res.json()) as RawSiteInfoResponse & {
            error?: { code?: string; info?: string };
          };
          if (json?.query?.general?.sitename) {
            this.resolvedEndpoint = candidate;
            this.siteInfoCache = parseSiteInfo(json);
            return candidate;
          }
          errors.push(`${candidate} -> missing query.general.sitename`);
        } catch (err) {
          if (signal?.aborted) throw err;
          errors.push(`${candidate} -> ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      throw new MediaWikiApiError(
        "ENDPOINT_DISCOVERY_FAILED",
        `Unable to discover MediaWiki api.php endpoint (${errors.join("; ")})`
      );
    })().finally(() => {
      this.endpointPromise = null;
    });

    return this.endpointPromise;
  }

  async request<T = Record<string, unknown>>(
    params: Record<string, string | number | boolean | undefined>,
    reqOptions: { method?: "GET" | "POST"; signal?: AbortSignal; skipAutoLogin?: boolean } = {}
  ): Promise<T> {
    const endpoint = await this.resolveEndpoint(reqOptions.signal);
    return this.requestAtEndpoint<T>(endpoint, params, reqOptions);
  }

  async requestAtEndpoint<T = Record<string, unknown>>(
    endpoint: string,
    params: Record<string, string | number | boolean | undefined>,
    reqOptions: { method?: "GET" | "POST"; signal?: AbortSignal; skipAutoLogin?: boolean } = {}
  ): Promise<T> {
    if (
      !reqOptions.skipAutoLogin &&
      this.hasBotCredentials &&
      !this.loggedIn &&
      this.isPrimaryEndpointOrigin(endpoint)
    ) {
      await this.login(reqOptions.signal);
    }
    const method = reqOptions.method ?? "GET";

    let res: Response;
    if (method === "POST") {
      const body = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) {
        if (v === undefined || v === false) continue;
        body.set(k, v === true ? "1" : String(v));
      }
      body.set("format", "json");
      body.set("formatversion", "2");
      const postUrl = this.shouldSendAnonymousOrigin(endpoint)
        ? `${endpoint}${endpoint.includes("?") ? "&" : "?"}origin=*`
        : endpoint;
      res = await this.dispatchFetch(
        postUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: body.toString()
        },
        reqOptions.signal
      );
    } else {
      const url = this.buildUrl(endpoint, params);
      res = await this.dispatchFetch(url, { method: "GET" }, reqOptions.signal);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new MediaWikiApiError(
        `HTTP_${res.status}`,
        `MediaWiki HTTP ${res.status} ${res.statusText}: ${text}`,
        res.status
      );
    }

    const payload = (await res.json()) as T & {
      error?: { code?: string; info?: string };
    };
    if (payload && typeof payload === "object" && payload.error) {
      throw new MediaWikiApiError(
        payload.error.code ?? "MEDIAWIKI_ERROR",
        payload.error.info ?? "Unknown MediaWiki API error"
      );
    }
    return payload;
  }

  invalidateSiteInfo(): void {
    this.siteInfoCache = null;
  }

  invalidateCurrentUser(): void {
    this.currentUserCache = null;
  }

  async login(signal?: AbortSignal): Promise<{ userid: number; username: string }> {
    if (!this.username || !this.password) {
      throw new MediaWikiApiError(
        "MISSING_CREDENTIALS",
        "MediaWiki login requires username and password (BotPassword)."
      );
    }
    if (this.loginPromise) return this.loginPromise;

    this.loginPromise = (async () => {
      const endpoint = await this.resolveEndpoint(signal);
      const tokenResp = await this.requestAtEndpoint<{
        query?: { tokens?: { logintoken?: string } };
      }>(
        endpoint,
        { action: "query", meta: "tokens", type: "login" },
        { signal, skipAutoLogin: true }
      );
      const lgtoken = tokenResp.query?.tokens?.logintoken;
      if (!lgtoken) {
        throw new MediaWikiApiError("LOGIN_TOKEN_MISSING", "MediaWiki did not return a login token");
      }

      const loginResp = await this.requestAtEndpoint<{
        login?: {
          result?: string;
          reason?: string;
          lguserid?: number;
          lgusername?: string;
        };
      }>(
        endpoint,
        {
          action: "login",
          lgname: this.username!,
          lgpassword: this.password!,
          lgtoken
        },
        { method: "POST", signal, skipAutoLogin: true }
      );

      const res = loginResp.login;
      if (!res || res.result !== "Success") {
        throw new MediaWikiApiError(
          "LOGIN_FAILED",
          `MediaWiki login failed (${res?.result ?? "Unknown"}): ${res?.reason ?? "Authentication rejected"}`
        );
      }

      this.loggedIn = true;
      this.currentUserCache = null;
      return {
        userid: res.lguserid ?? 0,
        username: res.lgusername ?? this.username!
      };
    })().finally(() => {
      this.loginPromise = null;
    });

    return this.loginPromise;
  }

  async getCurrentUser(
    options: { refresh?: boolean; signal?: AbortSignal } = {}
  ): Promise<MediaWikiCurrentUser> {
    if (this.currentUserCache && !options.refresh) {
      return this.currentUserCache;
    }
    if (this.currentUserPromise && !options.refresh) {
      return this.currentUserPromise;
    }

    this.currentUserPromise = (async () => {
      const raw = await this.request<{
        query?: {
          userinfo?: {
            id?: number;
            name?: string;
            anon?: boolean;
            temp?: boolean;
            editcount?: number;
            groups?: string[];
            rights?: string[];
          };
        };
      }>(
        {
          action: "query",
          meta: "userinfo",
          uiprop: "groups|rights|editcount"
        },
        { signal: options.signal }
      );
      const ui = raw.query?.userinfo;
      const id = typeof ui?.id === "number" ? ui.id : 0;
      const anon = Boolean(ui?.anon) || Boolean(ui?.temp) || id <= 0 || !ui?.name;
      const user: MediaWikiCurrentUser = {
        id,
        name: ui?.name ?? "",
        anon,
        editcount: ui?.editcount,
        groups: ui?.groups ?? [],
        rights: ui?.rights ?? []
      };
      this.currentUserCache = user;
      return user;
    })().finally(() => {
      this.currentUserPromise = null;
    });

    return this.currentUserPromise;
  }

  async getSiteInfo(signal?: AbortSignal): Promise<MediaWikiSiteInfo> {
    if (this.siteInfoCache) return this.siteInfoCache;
    if (this.siteInfoPromise) return this.siteInfoPromise;

    this.siteInfoPromise = (async () => {
      await this.resolveEndpoint(signal);
      if (this.siteInfoCache) return this.siteInfoCache;
      const raw = await this.request<RawSiteInfoResponse>(SITEINFO_PARAMS, { signal });
      const parsed = parseSiteInfo(raw);
      this.siteInfoCache = parsed;
      return parsed;
    })().finally(() => {
      this.siteInfoPromise = null;
    });

    return this.siteInfoPromise;
  }

  private async queryPagesBatch(
    key: "titles" | "pageids",
    items: ReadonlyArray<string>,
    options: GetPagesOptions
  ): Promise<MediaWikiBatchPagesResult> {
    if (items.length === 0) {
      return { pages: [], normalizedMap: {}, redirectMap: {} };
    }

    const normalizedMap: Record<string, string> = {};
    const redirectMap: Record<string, string> = {};
    const pages: MediaWikiPageSummary[] = [];

    const propList =
      options.includeExtracts === false
        ? "info|pageprops|categories|description|revisions"
        : "info|extracts|pageprops|categories|description|revisions";

    const categoryPrefix = this.siteInfoCache?.namespaces[14]?.name;

    for (let i = 0; i < items.length; i += MAX_MEDIAWIKI_BATCH_SIZE) {
      const chunk = items.slice(i, i + MAX_MEDIAWIKI_BATCH_SIZE);
      const params: Record<string, string | number | boolean | undefined> = {
        action: "query",
        [key]: chunk.join("|"),
        prop: propList,
        inprop: "protection|url|watchers",
        rvprop: "ids|timestamp|user",
        cllimit: "max",
        redirects: options.followRedirects ? 1 : undefined
      };
      if (options.includeExtracts !== false) {
        params.exintro = 1;
        params.explaintext = 1;
      }

      const raw = await this.request<RawBatchPagesResponse>(params, { signal: options.signal });
      for (const n of raw.query?.normalized ?? []) {
        if (n.from && n.to) normalizedMap[n.from] = n.to;
      }
      for (const r of raw.query?.redirects ?? []) {
        if (r.from && r.to) redirectMap[r.from] = r.to;
      }

      const reverseRedirect = new Map<string, string>();
      for (const [from, to] of Object.entries(redirectMap)) {
        reverseRedirect.set(to, from);
      }

      for (const p of raw.query?.pages ?? []) {
        const title = p.title ?? "";
        const protection: MediaWikiProtectionRule[] = (p.protection ?? [])
          .filter((rule) => rule.type && rule.level)
          .map((rule) => ({
            type: rule.type!,
            level: rule.level!,
            expiry: rule.expiry
          }));

        const categories = (p.categories ?? [])
          .map((c) => c.title)
          .filter((t): t is string => Boolean(t))
          .map((t) => stripCategoryPrefix(t, categoryPrefix));

        pages.push({
          pageid: p.pageid,
          ns: p.ns ?? 0,
          title,
          missing: Boolean(p.missing),
          redirect: Boolean(p.redirect) || reverseRedirect.has(title),
          redirectTarget: options.followRedirects && reverseRedirect.has(title) ? title : undefined,
          length: p.length,
          touched: p.touched,
          lastrevid: p.lastrevid,
          watchers: typeof p.watchers === "number" ? p.watchers : undefined,
          contentmodel: p.contentmodel,
          pagelanguage: p.pagelanguage,
          fullurl: p.fullurl,
          extract: p.extract,
          description: p.description,
          wikibaseItem: p.pageprops?.wikibase_item,
          lastrevUser: p.revisions?.[0]?.user,
          categories,
          protection
        });
      }
    }

    return { pages, normalizedMap, redirectMap };
  }

  async getPagesByTitle(
    titles: ReadonlyArray<string>,
    options: GetPagesOptions = {}
  ): Promise<MediaWikiBatchPagesResult> {
    const clean = titles.map((t) => t.trim()).filter(Boolean);
    return this.queryPagesBatch("titles", clean, options);
  }

  async getPagesById(
    pageIds: ReadonlyArray<number | string>,
    options: GetPagesOptions = {}
  ): Promise<MediaWikiBatchPagesResult> {
    const clean = pageIds.map((id) => String(id).trim()).filter(Boolean);
    return this.queryPagesBatch("pageids", clean, options);
  }

  async resolveRedirectTarget(
    title: string,
    signal?: AbortSignal
  ): Promise<{ targetTitle: string; targetNs: number } | null> {
    const raw = await this.request<RawBatchPagesResponse>(
      {
        action: "query",
        titles: title,
        redirects: 1,
        prop: "info"
      },
      { signal }
    );
    const page = raw.query?.pages?.[0];
    if (!page || page.missing || !page.title) return null;
    return {
      targetTitle: page.title,
      targetNs: page.ns ?? 0
    };
  }

  async getLatestRevision(
    title: string,
    signal?: AbortSignal
  ): Promise<MediaWikiRevisionRecord | null> {
    const raw = await this.request<{
      query?: {
        pages?: Array<{
          pageid?: number;
          ns?: number;
          title?: string;
          missing?: boolean;
          revisions?: Array<{
            revid?: number;
            parentid?: number;
            user?: string;
            timestamp?: string;
            size?: number;
            comment?: string;
            content?: string;
            slots?: { main?: { content?: string } };
          }>;
        }>;
      };
    }>(
      {
        action: "query",
        titles: title,
        prop: "revisions",
        rvprop: "ids|timestamp|user|size|comment|content",
        rvslots: "main",
        rvlimit: 1
      },
      { signal }
    );
    const page = raw.query?.pages?.[0];
    const rev = page?.revisions?.[0];
    if (!page || page.missing || !rev || typeof rev.revid !== "number") return null;
    const content = rev.slots?.main?.content ?? rev.content ?? "";
    return {
      pageid: page.pageid,
      ns: page.ns,
      title: page.title,
      revid: rev.revid,
      parentid: rev.parentid,
      user: rev.user,
      timestamp: rev.timestamp,
      size: rev.size,
      comment: rev.comment,
      content
    };
  }

  async getPageRevisions(
    title: string,
    options: { limit?: number; signal?: AbortSignal } = {}
  ): Promise<MediaWikiRevisionMeta[]> {
    const raw = await this.request<{
      query?: {
        pages?: Array<{
          missing?: boolean;
          revisions?: Array<{
            revid?: number;
            parentid?: number;
            user?: string;
            timestamp?: string;
            size?: number;
            comment?: string;
          }>;
        }>;
      };
    }>(
      {
        action: "query",
        titles: title,
        prop: "revisions",
        rvprop: "ids|timestamp|user|size|comment",
        rvlimit: options.limit ?? 20
      },
      { signal: options.signal }
    );
    const page = raw.query?.pages?.[0];
    if (!page || page.missing) return [];
    return (page.revisions ?? [])
      .filter((r) => typeof r.revid === "number")
      .map((r) => ({
        revid: r.revid!,
        parentid: r.parentid,
        user: r.user,
        timestamp: r.timestamp,
        size: r.size,
        comment: r.comment
      }));
  }

  async getRevisionById(
    revid: number,
    signal?: AbortSignal
  ): Promise<MediaWikiRevisionRecord | null> {
    const raw = await this.request<{
      query?: {
        badrevids?: Record<string, unknown>;
        pages?: Array<{
          pageid?: number;
          ns?: number;
          title?: string;
          revisions?: Array<{
            revid?: number;
            parentid?: number;
            user?: string;
            timestamp?: string;
            size?: number;
            comment?: string;
            content?: string;
            slots?: { main?: { content?: string } };
          }>;
        }>;
      };
    }>(
      {
        action: "query",
        revids: String(revid),
        prop: "revisions",
        rvprop: "ids|timestamp|user|size|comment|content",
        rvslots: "main"
      },
      { signal }
    );
    if (raw.query?.badrevids && String(revid) in raw.query.badrevids) {
      return null;
    }
    const page = raw.query?.pages?.[0];
    const rev = page?.revisions?.find((r) => r.revid === revid) ?? page?.revisions?.[0];
    if (!page || !rev || typeof rev.revid !== "number") return null;
    return {
      pageid: page.pageid,
      ns: page.ns,
      title: page.title,
      revid: rev.revid,
      parentid: rev.parentid,
      user: rev.user,
      timestamp: rev.timestamp,
      size: rev.size,
      comment: rev.comment,
      content: rev.slots?.main?.content ?? rev.content ?? ""
    };
  }

  async getPageStructure(
    title: string,
    signal?: AbortSignal
  ): Promise<MediaWikiPageStructure> {
    const raw = await this.request<{
      parse?: {
        pageid?: number;
        title?: string;
        revid?: number;
        sections?: Array<{
          index?: string | number;
          line?: string;
          anchor?: string;
          number?: string;
          level?: string | number;
          byteoffset?: number;
        }>;
        links?: Array<{ ns?: number; title?: string; exists?: boolean }>;
        templates?: Array<{ ns?: number; title?: string; exists?: boolean }>;
      };
    }>(
      {
        action: "parse",
        page: title,
        prop: "sections|links|templates"
      },
      { signal }
    );
    const p = raw.parse ?? {};
    const sections: MediaWikiSectionInfo[] = [];
    for (const s of p.sections ?? []) {
      const idx = Number(s.index);
      if (!Number.isFinite(idx) || idx < 1) continue;
      const cleanLine = (s.line ?? "").replace(/<[^>]+>/g, "").trim();
      sections.push({
        index: idx,
        line: cleanLine,
        anchor: s.anchor ?? "",
        number: s.number ?? String(idx),
        level: Number(s.level) || 2,
        byteoffset: typeof s.byteoffset === "number" ? s.byteoffset : undefined
      });
    }
    const mapLinks = (
      items?: Array<{ ns?: number; title?: string; exists?: boolean }>
    ): MediaWikiParsedLink[] =>
      (items ?? [])
        .filter((l) => typeof l.title === "string" && l.title.length > 0)
        .map((l) => ({
          ns: l.ns ?? 0,
          title: l.title!,
          exists: Boolean(l.exists)
        }));

    return {
      pageid: p.pageid,
      title: p.title ?? title,
      revid: p.revid,
      sections,
      links: mapLinks(p.links),
      templates: mapLinks(p.templates)
    };
  }

  async getSectionWikitext(
    title: string,
    sectionIndex: number,
    signal?: AbortSignal
  ): Promise<string> {
    const raw = await this.request<{
      parse?: {
        wikitext?: string | { "*"?: string };
      };
    }>(
      {
        action: "parse",
        page: title,
        prop: "wikitext",
        section: String(sectionIndex)
      },
      { signal }
    );
    const wt = raw.parse?.wikitext;
    if (typeof wt === "string") return wt;
    if (wt && typeof wt === "object" && typeof wt["*"] === "string") return wt["*"];
    return "";
  }

  async getPageHtml(title: string, signal?: AbortSignal): Promise<string> {
    const raw = await this.request<{
      parse?: {
        text?: string | { "*"?: string };
      };
    }>(
      {
        action: "parse",
        page: title,
        prop: "text"
      },
      { signal }
    );
    const html = raw.parse?.text;
    if (typeof html === "string") return html;
    if (html && typeof html === "object" && typeof html["*"] === "string") return html["*"];
    return "";
  }

  async getRandomPages(
    limit = 10,
    signal?: AbortSignal
  ): Promise<MediaWikiRandomPageEntry[]> {
    const raw = await this.request<{
      query?: {
        random?: Array<{ id?: number; ns?: number; title?: string }>;
      };
    }>(
      {
        action: "query",
        list: "random",
        rnnamespace: 0,
        rnfilterredir: "nonredirects",
        rnlimit: Math.max(1, Math.min(50, limit))
      },
      { signal }
    );
    return (raw.query?.random ?? [])
      .filter((r) => typeof r.id === "number" && typeof r.title === "string")
      .map((r) => ({
        id: r.id!,
        ns: r.ns ?? 0,
        title: r.title!
      }));
  }

  async getCategoryMembers(
    categoryTitle: string,
    options: { limit?: number; signal?: AbortSignal } = {}
  ): Promise<MediaWikiCategoryMember[]> {
    const catNs = this.siteInfoCache?.namespaces[14]?.name || "Category";
    const fullCatTitle =
      categoryTitle.startsWith(`${catNs}:`) || /^Category:/i.test(categoryTitle)
        ? categoryTitle
        : `${catNs}:${categoryTitle}`;

    const raw = await this.request<{
      query?: {
        categorymembers?: Array<{
          pageid?: number;
          ns?: number;
          title?: string;
          type?: string;
          timestamp?: string;
          size?: number;
        }>;
      };
    }>(
      {
        action: "query",
        list: "categorymembers",
        cmtitle: fullCatTitle,
        cmprop: "ids|title|type|timestamp|size",
        cmlimit: Math.max(1, Math.min(500, options.limit ?? 100))
      },
      { signal: options.signal }
    );

    return (raw.query?.categorymembers ?? [])
      .filter((m) => typeof m.pageid === "number" && typeof m.title === "string")
      .map((m) => ({
        pageid: m.pageid!,
        ns: m.ns ?? 0,
        title: m.title!,
        type: m.type === "subcat" || m.type === "file" ? m.type : "page",
        timestamp: m.timestamp,
        size: m.size
      }));
  }

  async searchPages(
    query: string,
    options: { limit?: number; namespace?: number; signal?: AbortSignal } = {}
  ): Promise<MediaWikiSearchHit[]> {
    const raw = await this.request<{
      query?: {
        search?: Array<{
          pageid?: number;
          ns?: number;
          title?: string;
          size?: number;
          wordcount?: number;
          timestamp?: string;
          snippet?: string;
        }>;
      };
    }>(
      {
        action: "query",
        list: "search",
        srsearch: query,
        srprop: "size|wordcount|timestamp|snippet",
        srlimit: Math.max(1, Math.min(50, options.limit ?? 30)),
        srnamespace: options.namespace
      },
      { signal: options.signal }
    );

    return (raw.query?.search ?? [])
      .filter((s) => typeof s.title === "string")
      .map((s) => ({
        pageid: s.pageid,
        ns: s.ns ?? 0,
        title: s.title!,
        size: s.size,
        wordcount: s.wordcount,
        timestamp: s.timestamp,
        snippet: s.snippet ? s.snippet.replace(/<[^>]+>/g, "").trim() : undefined
      }));
  }

  async prefixSearch(
    prefix: string,
    options: { limit?: number; namespace?: number; signal?: AbortSignal } = {}
  ): Promise<MediaWikiSearchHit[]> {
    const raw = await this.request<{
      query?: {
        prefixsearch?: Array<{
          pageid?: number;
          ns?: number;
          title?: string;
        }>;
      };
    }>(
      {
        action: "query",
        list: "prefixsearch",
        pssearch: prefix,
        pslimit: Math.max(1, Math.min(50, options.limit ?? 20)),
        psnamespace: options.namespace ?? 0
      },
      { signal: options.signal }
    );

    return (raw.query?.prefixsearch ?? [])
      .filter((s) => typeof s.title === "string")
      .map((s) => ({
        pageid: s.pageid,
        ns: s.ns ?? (options.namespace ?? 0),
        title: s.title!
      }));
  }

  async getRecentChanges(
    options: { limit?: number; signal?: AbortSignal } = {}
  ): Promise<MediaWikiRecentChange[]> {
    const raw = await this.request<{
      query?: {
        recentchanges?: Array<{
          rcid?: number;
          pageid?: number;
          revid?: number;
          ns?: number;
          title?: string;
          user?: string;
          timestamp?: string;
          newlen?: number;
          comment?: string;
        }>;
      };
    }>(
      {
        action: "query",
        list: "recentchanges",
        rcnamespace: 0,
        rctype: "edit|new",
        rcprop: "title|ids|sizes|timestamp|user|comment",
        rclimit: Math.max(1, Math.min(50, options.limit ?? 30))
      },
      { signal: options.signal }
    );

    return (raw.query?.recentchanges ?? [])
      .filter((rc) => typeof rc.pageid === "number" && typeof rc.title === "string")
      .map((rc) => ({
        rcid: rc.rcid,
        pageid: rc.pageid!,
        revid: rc.revid ?? 0,
        ns: rc.ns ?? 0,
        title: rc.title!,
        user: rc.user,
        timestamp: rc.timestamp,
        newlen: rc.newlen,
        comment: rc.comment
      }));
  }

  async getUserProfileAndContribs(
    username: string,
    options: { limit?: number; signal?: AbortSignal } = {}
  ): Promise<{ user: MediaWikiPublicUser; contribs: MediaWikiUserContrib[] }> {
    const raw = await this.request<{
      query?: {
        users?: Array<{
          userid?: number;
          name?: string;
          missing?: boolean;
          editcount?: number;
          registration?: string;
          groups?: string[];
        }>;
        usercontribs?: Array<{
          userid?: number;
          user?: string;
          pageid?: number;
          revid?: number;
          parentid?: number;
          ns?: number;
          title?: string;
          timestamp?: string;
          comment?: string;
          size?: number;
        }>;
      };
    }>(
      {
        action: "query",
        list: "users|usercontribs",
        ususers: username,
        usprop: "editcount|groups|registration",
        ucuser: username,
        ucprop: "ids|title|timestamp|comment|size",
        uclimit: Math.max(1, Math.min(50, options.limit ?? 25))
      },
      { signal: options.signal }
    );

    const rawUser = raw.query?.users?.[0];
    const user: MediaWikiPublicUser = {
      userid: rawUser?.userid,
      name: rawUser?.name ?? username,
      missing: Boolean(rawUser?.missing) || !rawUser,
      editcount: rawUser?.editcount,
      registration: rawUser?.registration,
      groups: rawUser?.groups ?? []
    };

    const contribs: MediaWikiUserContrib[] = (raw.query?.usercontribs ?? [])
      .filter((c) => typeof c.pageid === "number" && typeof c.title === "string")
      .map((c) => ({
        userid: c.userid,
        user: c.user ?? user.name,
        pageid: c.pageid!,
        revid: c.revid ?? 0,
        parentid: c.parentid,
        ns: c.ns ?? 0,
        title: c.title!,
        timestamp: c.timestamp,
        comment: c.comment,
        size: c.size
      }));

    return { user, contribs };
  }

  async getAllPages(options: {
    namespace?: number;
    prefix?: string;
    limit?: number;
    signal?: AbortSignal;
  }): Promise<Array<{ pageid: number; ns: number; title: string }>> {
    const raw = await this.request<{
      query?: {
        allpages?: Array<{ pageid?: number; ns?: number; title?: string }>;
      };
    }>(
      {
        action: "query",
        list: "allpages",
        apnamespace: options.namespace ?? 0,
        apprefix: options.prefix,
        aplimit: Math.max(1, Math.min(100, options.limit ?? 50))
      },
      { signal: options.signal }
    );

    return (raw.query?.allpages ?? [])
      .filter((p) => typeof p.pageid === "number" && typeof p.title === "string")
      .map((p) => ({
        pageid: p.pageid!,
        ns: p.ns ?? (options.namespace ?? 0),
        title: p.title!
      }));
  }

  get wikibaseDisabled(): boolean {
    return this.wikibaseEndpointOpt === false;
  }

  hasKnownWikibaseSupportSync(): boolean {
    if (this.wikibaseDisabled) return false;
    if (typeof this.wikibaseEndpointOpt === "string" && this.wikibaseEndpointOpt.trim()) {
      return true;
    }
    if (this.siteInfoCache?.wikibaseRepoUrl || this.siteInfoCache?.dbname === "wikidatawiki") {
      return true;
    }
    if (this.resolvedEndpoint) {
      try {
        const host = new URL(this.resolvedEndpoint).hostname;
        if (
          /(^|\.)((wikipedia|wiktionary|wikisource|wikibooks|wikiversity|wikiquote|wikivoyage|wikinews|wikidata|wikimedia|mediawiki)\.org)$/i.test(
            host
          )
        ) {
          return true;
        }
      } catch {
        // ignore invalid URL
      }
    }
    return false;
  }

  async resolveWikibaseEndpoint(signal?: AbortSignal): Promise<string | null> {
    if (this.wikibaseDisabled) return null;
    if (typeof this.wikibaseEndpointOpt === "string" && this.wikibaseEndpointOpt.trim()) {
      return this.wikibaseEndpointOpt.trim();
    }

    const siteInfo = await this.getSiteInfo(signal);
    const primaryEndpoint = await this.resolveEndpoint(signal);
    if (siteInfo.dbname === "wikidatawiki") {
      return primaryEndpoint;
    }
    try {
      const host = new URL(primaryEndpoint).hostname;
      if (/(^|\.)wikidata\.org$/i.test(host)) {
        return primaryEndpoint;
      }
    } catch {
      // ignore invalid URL
    }

    if (siteInfo.wikibaseRepoUrl) {
      const repo = siteInfo.wikibaseRepoUrl.trim().replace(/\/+$/, "");
      if (repo.endsWith("api.php")) return repo;
      if (repo) return `${repo}/w/api.php`;
    }

    return "https://www.wikidata.org/w/api.php";
  }

  async getWikibaseEntity(
    id: string,
    options: { lang?: string; preferredSite?: string; signal?: AbortSignal } = {}
  ): Promise<NormalizedWikibaseEntity | null> {
    const normId = normalizeWikibaseId(id);
    if (!normId) return null;

    const wbEndpoint = await this.resolveWikibaseEndpoint(options.signal);
    if (!wbEndpoint) return null;

    const siteInfo = this.siteInfoCache ?? (await this.getSiteInfo(options.signal).catch(() => null));
    const lang = options.lang ?? siteInfo?.lang ?? "en";
    const preferredSite = options.preferredSite ?? (siteInfo?.dbname || undefined);

    const raw = await this.requestAtEndpoint<{
      entities?: Record<string, RawWikibaseEntity>;
    }>(
      wbEndpoint,
      {
        action: "wbgetentities",
        ids: normId,
        props: "info|sitelinks|aliases|labels|descriptions|claims"
      },
      { signal: options.signal }
    );

    const rawEntity = raw.entities?.[normId] ?? Object.values(raw.entities ?? {})[0];
    if (!rawEntity || (rawEntity.missing !== undefined && rawEntity.missing !== false)) {
      return null;
    }

    const referencedIds = collectReferencedWikibaseIds(rawEntity, MAX_MEDIAWIKI_BATCH_SIZE);
    const missingLabelIds = referencedIds.filter((refId) => !this.entityLabelCache.has(refId));
    if (missingLabelIds.length > 0) {
      const languages = lang === "en" ? "en" : `${lang}|en`;
      try {
        const labelResp = await this.requestAtEndpoint<{
          entities?: Record<string, RawWikibaseEntity>;
        }>(
          wbEndpoint,
          {
            action: "wbgetentities",
            ids: missingLabelIds.join("|"),
            props: "labels",
            languages
          },
          { signal: options.signal }
        );
        for (const reqId of missingLabelIds) {
          const ent = labelResp.entities?.[reqId];
          const val =
            ent?.labels?.[lang]?.value ??
            ent?.labels?.en?.value ??
            Object.values(ent?.labels ?? {})[0]?.value ??
            "";
          this.entityLabelCache.set(reqId, val);
        }
      } catch {
        // Non-fatal: entity still normalizes with raw P/Q IDs if label enrichment fails
      }
    }

    const labelMap = new Map<string, string>();
    for (const refId of referencedIds) {
      const cached = this.entityLabelCache.get(refId);
      if (cached) labelMap.set(refId, cached);
    }
    if (rawEntity.id) {
      const selfLabel =
        rawEntity.labels?.[lang]?.value ??
        rawEntity.labels?.en?.value ??
        Object.values(rawEntity.labels ?? {})[0]?.value;
      if (selfLabel) labelMap.set(rawEntity.id.toUpperCase(), selfLabel);
    }

    return normalizeWikibaseEntity(rawEntity, {
      requestedId: normId,
      lang,
      preferredSite,
      labels: labelMap
    });
  }

  invalidateTokens(): void {
    this.csrfTokenCache = null;
    this.watchTokenCache = null;
  }

  async getActionToken(
    type: "csrf" | "watch",
    options: { refresh?: boolean; signal?: AbortSignal } = {}
  ): Promise<string> {
    if (!options.refresh) {
      const cached = type === "csrf" ? this.csrfTokenCache : this.watchTokenCache;
      if (cached) return cached;
    }

    const raw = await this.request<{
      query?: { tokens?: Record<string, string | undefined> };
    }>(
      {
        action: "query",
        meta: "tokens",
        type
      },
      { signal: options.signal }
    );

    const token = raw.query?.tokens?.[`${type}token`];
    if (!token) {
      throw new MediaWikiApiError(
        `${type.toUpperCase()}_TOKEN_MISSING`,
        `MediaWiki did not return a ${type} token`
      );
    }

    if (type === "csrf") {
      this.csrfTokenCache = token;
    } else {
      this.watchTokenCache = token;
    }
    return token;
  }

  private async runWithActionToken<T>(
    type: "csrf" | "watch",
    signal: AbortSignal | undefined,
    fn: (token: string) => Promise<T>
  ): Promise<T> {
    const exec = async (): Promise<T> => {
      const token = await this.getActionToken(type, { signal });
      try {
        return await fn(token);
      } catch (err) {
        if (err instanceof MediaWikiApiError && err.code === "badtoken") {
          const freshToken = await this.getActionToken(type, { refresh: true, signal });
          return await fn(freshToken);
        }
        throw err;
      }
    };
    if (this.mutationLimiter) {
      return this.mutationLimiter.schedule(exec, signal);
    }
    return exec();
  }

  async editPage(options: MediaWikiEditOptions): Promise<MediaWikiEditResult> {
    return this.runWithActionToken("csrf", options.signal, async (token) => {
      const params: Record<string, string | number | boolean | undefined> = {
        action: "edit",
        title: options.title,
        text: options.text,
        summary: options.summary?.trim() || "Edited via Schemanix",
        section: options.section !== undefined ? String(options.section) : undefined,
        baserevid: options.baserevid,
        createonly: options.createonly ? true : undefined,
        nocreate: options.nocreate ? true : undefined,
        minor: options.minor ? true : undefined,
        maxlag: this.maxlag === false ? undefined : this.maxlag,
        token
      };

      const raw = await this.request<{
        edit?: {
          result?: string;
          pageid?: number;
          title?: string;
          newrevid?: number;
          oldrevid?: number;
          newtimestamp?: string;
          nochange?: boolean;
        };
      }>(params, { method: "POST", signal: options.signal });

      const edit = raw.edit;
      if (!edit || edit.result !== "Success") {
        throw new MediaWikiApiError(
          "EDIT_FAILED",
          `MediaWiki edit failed for '${options.title}' (${edit?.result ?? "Unknown"})`
        );
      }
      return {
        result: edit.result,
        pageid: edit.pageid,
        title: edit.title ?? options.title,
        newrevid: edit.newrevid,
        oldrevid: edit.oldrevid,
        newtimestamp: edit.newtimestamp,
        nochange: edit.nochange
      };
    });
  }

  async movePage(options: MediaWikiMoveOptions): Promise<MediaWikiMoveResult> {
    return this.runWithActionToken("csrf", options.signal, async (token) => {
      const raw = await this.request<{
        move?: {
          from?: string;
          to?: string;
          reason?: string;
          redirectcreated?: boolean;
          talkfrom?: string;
          talkto?: string;
        };
      }>(
        {
          action: "move",
          from: options.from,
          to: options.to,
          reason: options.reason?.trim() || "Moved via Schemanix",
          movetalk: options.movetalk ?? true,
          noredirect: options.noredirect ? true : undefined,
          maxlag: this.maxlag === false ? undefined : this.maxlag,
          token
        },
        { method: "POST", signal: options.signal }
      );

      const move = raw.move;
      if (!move) {
        throw new MediaWikiApiError(
          "MOVE_FAILED",
          `MediaWiki move failed from '${options.from}' to '${options.to}'`
        );
      }
      return {
        from: move.from ?? options.from,
        to: move.to ?? options.to,
        reason: move.reason,
        redirectcreated: move.redirectcreated,
        talkfrom: move.talkfrom,
        talkto: move.talkto
      };
    });
  }

  async watchPage(
    title: string,
    options: { unwatch?: boolean; signal?: AbortSignal } = {}
  ): Promise<{ title: string; watched: boolean; unwatched: boolean }> {
    return this.runWithActionToken("watch", options.signal, async (token) => {
      const raw = await this.request<{
        watch?: Array<{ title?: string; watched?: boolean; unwatched?: boolean }>;
      }>(
        {
          action: "watch",
          titles: title,
          unwatch: options.unwatch ? true : undefined,
          maxlag: this.maxlag === false ? undefined : this.maxlag,
          token
        },
        { method: "POST", signal: options.signal }
      );

      const item = raw.watch?.[0];
      return {
        title: item?.title ?? title,
        watched: Boolean(item?.watched),
        unwatched: Boolean(item?.unwatched)
      };
    });
  }

  async getWatchlist(
    options: { limit?: number; signal?: AbortSignal } = {}
  ): Promise<MediaWikiWatchlistEntry[]> {
    const raw = await this.request<{
      query?: {
        watchlistraw?: Array<{ ns?: number; title?: string; changed?: string }>;
      };
    }>(
      {
        action: "query",
        list: "watchlistraw",
        wrprop: "changed",
        wrlimit: Math.max(1, Math.min(500, options.limit ?? 100))
      },
      { signal: options.signal }
    );

    return (raw.query?.watchlistraw ?? [])
      .filter((w) => typeof w.title === "string" && w.title.length > 0)
      .map((w) => ({
        ns: w.ns ?? 0,
        title: w.title!,
        changed: w.changed
      }));
  }
}
