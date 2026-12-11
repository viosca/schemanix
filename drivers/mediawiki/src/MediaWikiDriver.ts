import {
  VFSError,
  dirname,
  joinPath,
  normalizePath,
  splitPath,
  type DriverCapabilities,
  type DriverFlagBadgeSpec,
  type DriverHomeResolution,
  type DriverManualTopicSpec,
  type DriverStatColumnSpec,
  type SchemanixDriver,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";
import { MediaWikiApiError, MediaWikiClient, type MediaWikiClientOptions } from "./client.js";
import {
  buildSectionEntryMap,
  decodeTitleSegment,
  encodeTitleSegment,
  splitPageAndAttrSegments
} from "./slug.js";
import type {
  MediaWikiCategoryMember,
  MediaWikiCurrentUser,
  MediaWikiNamespaceInfo,
  MediaWikiPageStructure,
  MediaWikiPageSummary,
  MediaWikiPublicUser,
  MediaWikiRandomPageEntry,
  MediaWikiRecentChange,
  MediaWikiRevisionMeta,
  MediaWikiRevisionRecord,
  MediaWikiSearchHit,
  MediaWikiSiteInfo,
  MediaWikiUserContrib,
  MediaWikiWatchlistEntry,
  NormalizedWikibaseEntity
} from "./types.js";
import { extractWikibaseIdFromUrl, normalizeWikibaseId } from "./wikibase.js";
import { parseRedirectFromWikitext, synthesizeLeadSummary } from "./wikitext.js";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function byteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

function parseDate(iso?: string): Date {
  if (!iso) return new Date(0);
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? new Date(0) : d;
}

function toJsonText(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

function ensureTrailingNewline(text: string): string {
  if (!text) return "";
  return text.endsWith("\n") ? text : `${text}\n`;
}

function stripNsPrefix(fullTitle: string, nsName?: string): string {
  if (nsName) {
    const pfx = `${nsName}:`;
    if (fullTitle.startsWith(pfx)) return fullTitle.slice(pfx.length);
    if (fullTitle.toLowerCase().startsWith(pfx.toLowerCase())) {
      return fullTitle.slice(pfx.length);
    }
  }
  const colonIdx = fullTitle.indexOf(":");
  return colonIdx > 0 ? fullTitle.slice(colonIdx + 1) : fullTitle;
}

export interface MediaWikiDriverOptions extends MediaWikiClientOptions {
  client?: MediaWikiClient;
  activePage?: string;
  getActivePage?: () => string | null | undefined;
  publicEditPolicy?: "user-only" | "allow-public";
  allowPublicEdit?: boolean;
  defaultEditSummary?: string;
  getEnv?: (key: string) => string | undefined;
  cacheTtlMs?: number;
  maxVisitedPages?: number;
  randomSampleSize?: number;
  extraPages?: ReadonlyArray<string>;
  extraCategories?: ReadonlyArray<string>;
  extraUsers?: ReadonlyArray<string>;
  now?: () => number;
}

interface TimedEntry<T> {
  value: T;
  expiresAt: number;
}

type NodeDisplayProps = Pick<VFSStat, "modeTag" | "owner" | "metric" | "metadata">;

type VirtualNode =
  | ({
      kind: "dir";
      entries: VFSDirEntry[];
      jsonContent?: string;
      unbounded?: boolean;
      mtime?: Date;
      entityId?: string;
    } & NodeDisplayProps)
  | ({ kind: "file"; content: string; mtime?: Date; entityId?: string } & NodeDisplayProps)
  | ({ kind: "symlink"; target: string; mtime?: Date; entityId?: string } & NodeDisplayProps);

/**
 * Universal MediaWiki Action API Schema Driver for Schemanix.
 */
export class MediaWikiDriver implements SchemanixDriver {
  readonly id = "mediawiki";
  readonly name = "MediaWiki Action API Driver";
  readonly capabilities: DriverCapabilities;
  readonly scopeDescriptions: Readonly<Record<string, string>> = {
    "/site": "Wiki siteinfo metadata (sitename, lang, namespaces)",
    "/pages": "Mainspace articles, sections, revisions, and redirects",
    "/categories": "Category hierarchy browser (subcategories & pages)",
    "/namespaces": "Non-main namespaces (Talk, Template, Help, User, ...)",
    "/search": "Recent changes, full-text query, prefix, and by-id lookup",
    "/wikidata": "Structured Wikibase / Wikidata entity JSON trees (Q-IDs)",
    "/home/<user> (~)": "Public contributor profile, userpage, subpages & contributions"
  };
  readonly statColumns: ReadonlyArray<DriverStatColumnSpec> = [
    { key: "rev", aliases: ["revisions", "revid", "lastrevid"], header: "REV", align: "right", defaultSortDesc: true },
    { key: "watchers", aliases: ["watch"], header: "WATCH", align: "right", unit: "", defaultSortDesc: true },
    { key: "ns", aliases: ["namespace"], header: "NS", align: "right", defaultSortDesc: false },
    { key: "qid", aliases: ["wikidata"], header: "QID", align: "left", defaultSortDesc: false },
    { key: "words", aliases: ["wordcount"], header: "WORDS", align: "right", unit: "", defaultSortDesc: true }
  ];
  readonly flagBadges: ReadonlyArray<DriverFlagBadgeSpec> = [
    { metadataKey: "isRedirect", badge: "redir", aliases: ["redir", "redirect"] },
    { metadataKey: "semiProtected", badge: "semi", aliases: ["semi", "autoconfirmed"] },
    { metadataKey: "extendedProtected", badge: "ext", aliases: ["ext", "extendedconfirmed"] },
    { metadataKey: "sysopProtected", badge: "sysop", aliases: ["sysop", "fullprotected"] }
  ];
  readonly manualTopics: ReadonlyArray<DriverManualTopicSpec> = (() => {
    const baseTopic: Omit<DriverManualTopicSpec, "name"> = {
      summary: "Universal MediaWiki Action API & Wikibase/Wikidata Schema Driver",
      synopsis: [
        "cat '/pages/<Title>/summary'",
        "ls -lH -O rev,watchers,qid,flags /pages",
        "ls -1N '/pages/<Title>/sections'",
        "cd /wikidata/<QID>/claims"
      ],
      options: [
        { flags: "rev, revisions", description: "Latest revision ID (sort/filter via -O rev, -s rev)" },
        { flags: "watchers", description: "Number of watchers on the page (when reported by wiki)" },
        { flags: "ns", description: "MediaWiki namespace ID (0=main, 1=Talk, 14=Category, ...)" },
        { flags: "qid, wikidata", description: "Linked Wikibase/Wikidata item ID (e.g. Q7251)" },
        { flags: "words", description: "Word count on /search/query results" },
        { flags: "redir, semi, ext, sysop", description: "Flag badges for redirects and edit-protection levels" }
      ],
      notes: [
        "/pages is an unbounded mainspace directory: stat/cd/cat resolve any valid title lazily on demand, while ls /pages shows active, random/, and recently visited pages.",
        "MediaWiki #REDIRECT pages project as native POSIX symlinks; titles containing slashes (such as TCP/IP or OS/2) work both as /pages/TCP/IP and /pages/TCP∕IP.",
        "Page sections under sections/ are fetched lazily per section to avoid downloading large reference lists, and /pages/<Title>/wikidata exposes normalized Wikibase JSON trees.",
        "Use `originof` on any page to get its /wikidata/<QID> path, `pathof <QID|pageid|url>` to jump to a page, and `cd -o` to inspect the latest editor's /home/<user> space."
      ],
      examples: [
        "cat '/pages/Alan Turing/summary'",
        "ls -1N '/pages/Alan Turing/sections'",
        "ls -lH -O rev,watchers,qid,flags /pages",
        "ls -1N -w semi -s watchers /pages",
        "json -r '.claims.date_of_birth[0].value' '/pages/Alan Turing/wikidata'",
        "cd $(originof '/pages/Alan Turing')/claims",
        "pathof Q7251",
        "cd -o '/pages/Alan Turing'"
      ]
    };
    return [
      { name: "mediawiki", ...baseTopic },
      { name: "wikipedia", ...baseTopic }
    ];
  })();

  readonly client: MediaWikiClient;
  private activePage?: string;
  private readonly getActivePageFn?: () => string | null | undefined;
  private readonly publicEditPolicy: "user-only" | "allow-public";
  private readonly defaultEditSummary: string;
  private readonly optionsGetEnv?: (key: string) => string | undefined;
  private shellGetEnv?: (key: string) => string | undefined;
  private readonly cacheTtlMs: number;
  private readonly maxVisitedPages: number;
  private readonly randomSampleSize: number;
  private readonly now: () => number;

  private readonly pageSummaryCache = new Map<string, TimedEntry<MediaWikiPageSummary>>();
  private readonly pageByIdCache = new Map<number, TimedEntry<MediaWikiPageSummary>>();
  private readonly redirectCache = new Map<string, TimedEntry<string>>();
  private readonly latestRevisionCache = new Map<string, TimedEntry<MediaWikiRevisionRecord | null>>();
  private readonly structureCache = new Map<string, TimedEntry<MediaWikiPageStructure>>();
  private readonly sectionCache = new Map<string, TimedEntry<string>>();
  private readonly htmlCache = new Map<string, TimedEntry<string>>();
  private readonly revisionListCache = new Map<string, TimedEntry<MediaWikiRevisionMeta[]>>();
  private readonly revisionByIdCache = new Map<number, MediaWikiRevisionRecord>();
  private readonly categoryMembersCache = new Map<string, TimedEntry<MediaWikiCategoryMember[]>>();
  private readonly searchQueryCache = new Map<string, TimedEntry<MediaWikiSearchHit[]>>();
  private readonly prefixQueryCache = new Map<string, TimedEntry<MediaWikiSearchHit[]>>();
  private readonly userProfileCache = new Map<
    string,
    TimedEntry<{ user: MediaWikiPublicUser; contribs: MediaWikiUserContrib[] }>
  >();
  private readonly userSubpagesCache = new Map<
    string,
    TimedEntry<Array<{ pageid: number; ns: number; title: string }>>
  >();
  private readonly visitedPages = new Map<string, MediaWikiPageSummary>();
  private readonly pinnedRedirectPages = new Map<string, { target: string; summary: MediaWikiPageSummary }>();
  private readonly pendingSeedPages = new Set<string>();
  private watchlistPagesSeeded = false;
  private readonly visitedCategories = new Set<string>();
  private readonly visitedNamespacePages = new Map<number, Map<string, MediaWikiPageSummary>>();
  private readonly visitedSearchQueries = new Set<string>();
  private readonly visitedPrefixes = new Set<string>();
  private readonly visitedUsers = new Set<string>();
  private readonly wikibaseEntityCache = new Map<string, TimedEntry<NormalizedWikibaseEntity | null>>();
  private readonly visitedWikidataEntities = new Map<string, NormalizedWikibaseEntity>();
  private seenWikibaseItem = false;
  private authenticatedUser: MediaWikiCurrentUser | null = null;
  private watchlistCache?: TimedEntry<MediaWikiWatchlistEntry[]>;
  private readonly pendingSubpages = new Set<string>();
  private recentChangesCache?: TimedEntry<MediaWikiRecentChange[]>;
  private randomCache?: TimedEntry<MediaWikiRandomPageEntry[]>;

  constructor(options: MediaWikiDriverOptions = {}) {
    this.client = options.client ?? new MediaWikiClient(options);
    this.activePage = options.activePage;
    this.getActivePageFn = options.getActivePage;
    this.publicEditPolicy = options.allowPublicEdit
      ? "allow-public"
      : (options.publicEditPolicy ?? "user-only");
    this.defaultEditSummary = options.defaultEditSummary?.trim() || "Edited via Schemanix";
    this.optionsGetEnv = options.getEnv;
    this.cacheTtlMs = Math.max(0, options.cacheTtlMs ?? 60_000);
    this.maxVisitedPages = Math.max(10, options.maxVisitedPages ?? 100);
    this.randomSampleSize = Math.max(1, Math.min(50, options.randomSampleSize ?? 10));
    this.now = options.now ?? (() => Date.now());
    const writable = this.client.mayHaveAuthSession;
    this.capabilities = {
      readOnly: !writable,
      supportsRename: writable,
      supportsSymlinks: writable,
      supportsMkdir: true,
      maxRequestsPerSecond: 10
    };
    for (const p of options.extraPages ?? []) {
      const trimmed = p.trim();
      if (trimmed) this.pendingSeedPages.add(trimmed);
    }
    for (const c of options.extraCategories ?? []) {
      const trimmed = c.trim();
      if (trimmed) this.visitedCategories.add(trimmed);
    }
    for (const u of options.extraUsers ?? []) {
      const trimmed = u.trim();
      if (trimmed) this.visitedUsers.add(trimmed);
    }
  }

  bindEnv(getEnv: (key: string) => string | undefined): void {
    this.shellGetEnv = getEnv;
  }

  private getEnvValue(key: string): string | undefined {
    const shellVal = this.shellGetEnv?.(key);
    if (shellVal !== undefined) return shellVal;
    return this.optionsGetEnv?.(key);
  }

  private isPublicEditAllowed(): boolean {
    if (this.publicEditPolicy === "allow-public") return true;
    const envVal = this.getEnvValue("SNX_MW_ALLOW_PUBLIC_EDIT");
    return Boolean(envVal && /^(1|true|yes)$/i.test(envVal.trim()));
  }

  private isOwnUserTitle(fullTitle: string, username: string, siteInfo: MediaWikiSiteInfo): boolean {
    const userNs = siteInfo.namespaces[2]?.name || "User";
    const userTalkNs = siteInfo.namespaces[3]?.name || "User talk";
    const colonIdx = fullTitle.indexOf(":");
    if (colonIdx <= 0) return false;
    const nsPrefix = fullTitle.slice(0, colonIdx).trim().toLowerCase();
    if (nsPrefix !== userNs.toLowerCase() && nsPrefix !== userTalkNs.toLowerCase() && nsPrefix !== "user" && nsPrefix !== "user talk") {
      return false;
    }
    const bare = fullTitle.slice(colonIdx + 1).replace(/_/g, " ").trim();
    const normUser = username.replace(/_/g, " ").trim();
    return (
      bare.toLowerCase() === normUser.toLowerCase() ||
      bare.toLowerCase().startsWith(`${normUser.toLowerCase()}/`)
    );
  }

  private canWriteTitleSync(fullTitle: string, siteInfo: MediaWikiSiteInfo): boolean {
    const me = this.authenticatedUser;
    if (!me || me.anon || !me.name) return false;
    return this.isOwnUserTitle(fullTitle, me.name, siteInfo) || this.isPublicEditAllowed();
  }

  private async requireAuthenticatedUser(
    vfsPath: string,
    signal?: AbortSignal
  ): Promise<MediaWikiCurrentUser> {
    if (!this.client.mayHaveAuthSession) {
      throw VFSError.erofs(
        vfsPath,
        `EROFS: anonymous MediaWiki mount is read-only ('${vfsPath}'). Configure MW_OAUTH_TOKEN or MW_USERNAME/MW_PASSWORD.`
      );
    }
    if (!this.authenticatedUser) {
      await this.resolveHomeDirectory(signal);
    }
    if (!this.authenticatedUser || this.authenticatedUser.anon || !this.authenticatedUser.name) {
      throw VFSError.erofs(vfsPath, `EROFS: authentication required to modify '${vfsPath}'.`);
    }
    return this.authenticatedUser;
  }

  private async assertCanMutateTitle(
    fullTitle: string,
    vfsPath: string,
    siteInfo: MediaWikiSiteInfo,
    actionType: "edit" | "move",
    signal?: AbortSignal
  ): Promise<{ me: MediaWikiCurrentUser; summary: MediaWikiPageSummary | null }> {
    const me = await this.requireAuthenticatedUser(vfsPath, signal);
    if (!this.isOwnUserTitle(fullTitle, me.name, siteInfo) && !this.isPublicEditAllowed()) {
      throw VFSError.erofs(
        vfsPath,
        `EROFS: Public namespace writes are locked by default; pass '--allow-public-edit' (or 'export SNX_MW_ALLOW_PUBLIC_EDIT=1') to edit live wiki pages ('${fullTitle}').`
      );
    }

    const summary = await this.getPageSummary(fullTitle, signal).catch(() => null);
    if (summary && !summary.missing) {
      for (const rule of summary.protection) {
        if (rule.type === actionType && rule.level) {
          const level = rule.level.toLowerCase();
          const hasRight =
            me.groups.some((g) => g.toLowerCase() === level) ||
            me.rights.some((r) => r.toLowerCase() === level);
          if (!hasRight) {
            throw VFSError.erofs(
              vfsPath,
              `EROFS: '${fullTitle}' is ${rule.level}-protected against ${actionType}.`
            );
          }
        }
      }
    }

    return { me, summary };
  }

  private mapMutationApiError(err: unknown, vfsPath: string): never {
    if (err instanceof MediaWikiApiError) {
      if (err.code === "editconflict" || err.code === "articleexists") {
        throw VFSError.eexist(
          vfsPath,
          `EEXIST: Edit conflict or target already exists at '${vfsPath}': ${err.message}`
        );
      }
      if (err.code === "missingtitle" || err.code === "cantcreate") {
        throw VFSError.enoent(vfsPath, `ENOENT: ${err.message}`);
      }
      if (
        err.code === "protectedpage" ||
        err.code === "readonly" ||
        err.code === "permissiondenied" ||
        err.code === "blocked" ||
        err.code === "cantmove"
      ) {
        throw VFSError.erofs(vfsPath, `EROFS: ${err.message}`);
      }
    }
    throw err;
  }

  private async getWatchlistCached(signal?: AbortSignal): Promise<MediaWikiWatchlistEntry[]> {
    const hit = this.getCached(this.watchlistCache);
    if (hit) return hit;
    const list = await this.client.getWatchlist({ signal });
    this.watchlistCache = this.makeTimed(list);
    return list;
  }

  setActivePage(page: string | undefined): void {
    this.activePage = page;
  }

  getActivePage(): string | undefined {
    const raw = this.getActivePageFn?.() || this.activePage;
    const trimmed = raw?.trim();
    return trimmed ? trimmed.replace(/_/g, " ") : undefined;
  }

  private async resolveActivePageVfsTarget(
    active: string,
    signal?: AbortSignal
  ): Promise<string> {
    if (!active.includes(":")) {
      return `/pages/${encodeTitleSegment(active)}`;
    }
    const siteInfo = await this.client.getSiteInfo(signal);
    return this.resolveTitleStringToVfsPath(active, siteInfo);
  }

  async resolveHomeDirectory(signal?: AbortSignal): Promise<DriverHomeResolution | null> {
    if (!this.client.mayHaveAuthSession) {
      return null;
    }
    const me = await this.client.getCurrentUser({ signal });
    if (me.anon || !me.name) {
      this.authenticatedUser = null;
      return null;
    }
    this.authenticatedUser = me;
    this.visitedUsers.add(me.name);
    return {
      username: me.name,
      homePath: `/home/${encodeTitleSegment(me.name)}`
    };
  }

  private getCached<T>(entry: TimedEntry<T> | undefined): T | undefined {
    if (!entry) return undefined;
    if (this.now() >= entry.expiresAt) return undefined;
    return entry.value;
  }

  private makeTimed<T>(value: T): TimedEntry<T> {
    return {
      value,
      expiresAt: this.now() + this.cacheTtlMs
    };
  }

  private async pinPageSummary(
    summary: MediaWikiPageSummary,
    signal?: AbortSignal
  ): Promise<void> {
    if (summary.missing || summary.ns !== 0) return;
    if (summary.redirect) {
      const targetVfs = await this.resolveRedirectVfsTarget(summary.title, signal);
      if (targetVfs) {
        this.pinnedRedirectPages.set(summary.title, { target: targetVfs, summary });
        if (targetVfs.startsWith("/pages/")) {
          const targetSeg = targetVfs.slice("/pages/".length);
          const targetTitle = decodeTitleSegment(targetSeg).replace(/_/g, " ");
          const targetSummary = await this.getPageSummary(targetTitle, signal).catch(() => null);
          if (targetSummary && !targetSummary.missing && !targetSummary.redirect && targetSummary.ns === 0) {
            this.touchVisitedPage(targetSummary);
          }
        }
      }
      return;
    }
    this.touchVisitedPage(summary);
  }

  private async flushPendingPageSeeds(signal?: AbortSignal): Promise<void> {
    if (this.client.mayHaveAuthSession && !this.watchlistPagesSeeded) {
      await this.resolveHomeDirectory(signal).catch(() => null);
      if (this.authenticatedUser) {
        this.watchlistPagesSeeded = true;
        const wl = await this.getWatchlistCached(signal).catch(() => []);
        for (const item of wl) {
          if (item.ns !== 0 || !item.title || this.visitedPages.has(item.title)) continue;
          this.touchVisitedPage({
            ns: 0,
            title: item.title,
            touched: item.changed,
            redirect: false,
            categories: [],
            protection: [],
            missing: false
          });
        }
      }
    }

    if (this.pendingSeedPages.size === 0) return;
    const seeds = Array.from(this.pendingSeedPages);
    let idx = 0;
    const concurrency = Math.min(4, seeds.length);
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (idx < seeds.length) {
          if (signal?.aborted) return;
          const title = seeds[idx++];
          try {
            const summary = await this.getPageSummary(title, signal);
            await this.pinPageSummary(summary, signal);
            this.pendingSeedPages.delete(title);
          } catch (err) {
            if (signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
              return;
            }
            if (err instanceof VFSError && (err.code === "ENOENT" || err.code === "EINVAL")) {
              this.pendingSeedPages.delete(title);
            }
          }
        }
      })
    );
  }

  private touchVisitedPage(summary: MediaWikiPageSummary): void {
    if (summary.missing || summary.redirect || summary.ns !== 0) return;
    const key = summary.title;
    if (this.visitedPages.has(key)) {
      this.visitedPages.delete(key);
    }
    this.visitedPages.set(key, summary);
    while (this.visitedPages.size > this.maxVisitedPages) {
      const oldest = this.visitedPages.keys().next().value;
      if (oldest === undefined) break;
      this.visitedPages.delete(oldest);
    }
  }

  invalidatePath(path: string): void {
    const norm = normalizePath(path);
    const segs = splitPath(norm);
    if (segs.length === 0) {
      this.pageSummaryCache.clear();
      this.redirectCache.clear();
      this.latestRevisionCache.clear();
      this.structureCache.clear();
      this.sectionCache.clear();
      this.htmlCache.clear();
      this.revisionListCache.clear();
      this.wikibaseEntityCache.clear();
      this.authenticatedUser = null;
      this.watchlistPagesSeeded = false;
      this.watchlistCache = undefined;
      this.client.invalidateCurrentUser();
      this.randomCache = undefined;
      return;
    }
    if (segs[0] === "home" && segs.length >= 2) {
      const rawUser = decodeTitleSegment(segs[1]).replace(/_/g, " ");
      this.userProfileCache.delete(rawUser);
      this.userSubpagesCache.delete(rawUser);
      if (segs[2] === "watchlist") {
        this.watchlistCache = undefined;
      }
      return;
    }
    if (segs[0] === "site") {
      this.client.invalidateSiteInfo();
      return;
    }
    if (segs[0] === "wikidata") {
      if (segs.length === 1) {
        this.wikibaseEntityCache.clear();
      } else {
        const qid = normalizeWikibaseId(segs[1]);
        if (qid) this.wikibaseEntityCache.delete(qid);
      }
      return;
    }
    if (segs[0] === "pages") {
      if (segs.length === 1 || segs[1] === "random") {
        this.randomCache = undefined;
      }
      if (segs.length >= 2 && segs[1] !== "random" && segs[1] !== "active") {
        const { rawTitle } = splitPageAndAttrSegments(segs.slice(1));
        this.invalidatePageTitle(rawTitle);
      }
    }
  }

  private invalidatePageTitle(rawTitle: string): void {
    const keys = new Set([rawTitle, rawTitle.replace(/_/g, " ")]);
    for (const k of keys) {
      const cachedQid = this.pageSummaryCache.get(k)?.value.wikibaseItem;
      if (cachedQid) {
        const normQid = normalizeWikibaseId(cachedQid);
        if (normQid) this.wikibaseEntityCache.delete(normQid);
      }
      this.pageSummaryCache.delete(k);
      this.redirectCache.delete(k);
      this.latestRevisionCache.delete(k);
      this.structureCache.delete(k);
      this.revisionListCache.delete(k);
      for (const secKey of this.sectionCache.keys()) {
        if (secKey.startsWith(`${k}\0`)) {
          this.sectionCache.delete(secKey);
        }
      }
      this.htmlCache.delete(k);
    }
  }

  private async getPageSummary(rawTitle: string, signal?: AbortSignal): Promise<MediaWikiPageSummary> {
    const cacheKey = rawTitle.replace(/_/g, " ");
    const hit = this.getCached(this.pageSummaryCache.get(cacheKey));
    if (hit) return hit;

    const batch = await this.client.getPagesByTitle([rawTitle], {
      followRedirects: false,
      includeExtracts: true,
      signal
    });
    const page = batch.pages[0];
    if (!page) {
      return {
        ns: 0,
        title: rawTitle,
        missing: true,
        redirect: false,
        categories: [],
        protection: []
      };
    }

    const timed = this.makeTimed(page);
    this.pageSummaryCache.set(cacheKey, timed);
    if (page.title && page.title !== cacheKey) {
      this.pageSummaryCache.set(page.title, timed);
    }
    return page;
  }

  private async getLatestRevisionCached(
    title: string,
    signal?: AbortSignal
  ): Promise<MediaWikiRevisionRecord | null> {
    const hit = this.getCached(this.latestRevisionCache.get(title));
    if (hit !== undefined) return hit;
    const rev = await this.client.getLatestRevision(title, signal);
    this.latestRevisionCache.set(title, this.makeTimed(rev));
    return rev;
  }

  private async getStructureCached(
    title: string,
    signal?: AbortSignal
  ): Promise<MediaWikiPageStructure> {
    const hit = this.getCached(this.structureCache.get(title));
    if (hit) return hit;
    const structure = await this.client.getPageStructure(title, signal);
    this.structureCache.set(title, this.makeTimed(structure));
    return structure;
  }

  private async getSectionWikitextCached(
    title: string,
    sectionIndex: number,
    signal?: AbortSignal
  ): Promise<string> {
    const key = `${title}\0${sectionIndex}`;
    const hit = this.getCached(this.sectionCache.get(key));
    if (hit !== undefined) return hit;
    const wt = await this.client.getSectionWikitext(title, sectionIndex, signal);
    this.sectionCache.set(key, this.makeTimed(wt));
    return wt;
  }

  private async getHtmlCached(title: string, signal?: AbortSignal): Promise<string> {
    const hit = this.getCached(this.htmlCache.get(title));
    if (hit !== undefined) return hit;
    const html = await this.client.getPageHtml(title, signal);
    this.htmlCache.set(title, this.makeTimed(html));
    return html;
  }

  private async getRevisionListCached(
    title: string,
    signal?: AbortSignal
  ): Promise<MediaWikiRevisionMeta[]> {
    const hit = this.getCached(this.revisionListCache.get(title));
    if (hit) return hit;
    const revs = await this.client.getPageRevisions(title, { signal });
    this.revisionListCache.set(title, this.makeTimed(revs));
    return revs;
  }

  private async getRevisionByIdCached(
    revid: number,
    signal?: AbortSignal
  ): Promise<MediaWikiRevisionRecord | null> {
    const hit = this.revisionByIdCache.get(revid);
    if (hit) return hit;
    const rev = await this.client.getRevisionById(revid, signal);
    if (rev) {
      this.revisionByIdCache.set(revid, rev);
    }
    return rev;
  }

  private async getRandomPagesCached(signal?: AbortSignal): Promise<MediaWikiRandomPageEntry[]> {
    const hit = this.getCached(this.randomCache);
    if (hit) return hit;
    const entries = await this.client.getRandomPages(this.randomSampleSize, signal);
    this.randomCache = this.makeTimed(entries);
    return entries;
  }

  private formatPageVfsPath(ns: number, fullTitle: string, siteInfo: MediaWikiSiteInfo): string {
    if (ns === 0) {
      return `/pages/${encodeTitleSegment(fullTitle)}`;
    }
    if (ns === 14) {
      const catNs = siteInfo.namespaces[14]?.name || "Category";
      return `/categories/${encodeTitleSegment(stripNsPrefix(fullTitle, catNs))}`;
    }
    const nsName = siteInfo.namespaces[ns]?.name || `NS${ns}`;
    const bare = stripNsPrefix(fullTitle, nsName);
    return `/namespaces/${encodeTitleSegment(nsName)}/${encodeTitleSegment(bare)}`;
  }

  private async getPageSummaryById(
    pageId: number,
    signal?: AbortSignal
  ): Promise<MediaWikiPageSummary> {
    const hit = this.getCached(this.pageByIdCache.get(pageId));
    if (hit) return hit;

    const batch = await this.client.getPagesById([pageId], {
      followRedirects: false,
      includeExtracts: true,
      signal
    });
    const page = batch.pages[0];
    if (!page || page.missing) {
      return {
        ns: 0,
        title: String(pageId),
        missing: true,
        redirect: false,
        categories: [],
        protection: []
      };
    }
    const timed = this.makeTimed(page);
    this.pageByIdCache.set(pageId, timed);
    this.pageSummaryCache.set(page.title, timed);
    return page;
  }

  private async getCategoryMembersCached(
    catName: string,
    signal?: AbortSignal
  ): Promise<MediaWikiCategoryMember[]> {
    const key = catName.replace(/_/g, " ");
    const hit = this.getCached(this.categoryMembersCache.get(key));
    if (hit) return hit;
    const members = await this.client.getCategoryMembers(key, { signal });
    this.categoryMembersCache.set(key, this.makeTimed(members));
    return members;
  }

  private async getUserProfileCached(
    username: string,
    signal?: AbortSignal
  ): Promise<{ user: MediaWikiPublicUser; contribs: MediaWikiUserContrib[] }> {
    const key = username.replace(/_/g, " ");
    const hit = this.getCached(this.userProfileCache.get(key));
    if (hit) return hit;
    const res = await this.client.getUserProfileAndContribs(key, { signal });
    const timed = this.makeTimed(res);
    this.userProfileCache.set(key, timed);
    if (res.user.name && res.user.name !== key) {
      this.userProfileCache.set(res.user.name, timed);
    }
    return res;
  }

  private async getUserSubpagesCached(
    username: string,
    signal?: AbortSignal
  ): Promise<Array<{ pageid: number; ns: number; title: string }>> {
    const hit = this.getCached(this.userSubpagesCache.get(username));
    if (hit) return hit;
    const list = await this.client.getAllPages({
      namespace: 2,
      prefix: `${username}/`,
      signal
    });
    this.userSubpagesCache.set(username, this.makeTimed(list));
    return list;
  }

  private resolveNamespaceBySegment(
    seg: string,
    siteInfo: MediaWikiSiteInfo
  ): MediaWikiNamespaceInfo | null {
    const decoded = decodeTitleSegment(seg).replace(/_/g, " ");
    const lower = decoded.toLowerCase();
    const idByName = siteInfo.namespaceByName[lower];
    if (typeof idByName === "number" && idByName > 0 && siteInfo.namespaces[idByName]) {
      return siteInfo.namespaces[idByName];
    }
    for (const ns of Object.values(siteInfo.namespaces)) {
      if (ns.id <= 0) continue;
      if (
        ns.name.toLowerCase() === lower ||
        (ns.canonical && ns.canonical.toLowerCase() === lower)
      ) {
        return ns;
      }
    }
    return null;
  }

  private touchVisitedNamespacePage(nsId: number, summary: MediaWikiPageSummary): void {
    if (summary.missing || summary.redirect) return;
    let bucket = this.visitedNamespacePages.get(nsId);
    if (!bucket) {
      bucket = new Map<string, MediaWikiPageSummary>();
      this.visitedNamespacePages.set(nsId, bucket);
    }
    bucket.set(summary.title, summary);
  }

  private touchVisitedWikidataEntity(entity: NormalizedWikibaseEntity): void {
    const key = entity.id;
    if (this.visitedWikidataEntities.has(key)) {
      this.visitedWikidataEntities.delete(key);
    }
    this.visitedWikidataEntities.set(key, entity);
    while (this.visitedWikidataEntities.size > this.maxVisitedPages) {
      const oldest = this.visitedWikidataEntities.keys().next().value;
      if (oldest === undefined) break;
      this.visitedWikidataEntities.delete(oldest);
    }
  }

  private resolvePageWikibaseId(
    summary: MediaWikiPageSummary,
    siteInfo: MediaWikiSiteInfo
  ): string | null {
    if (summary.wikibaseItem) {
      const norm = normalizeWikibaseId(summary.wikibaseItem);
      if (norm) {
        this.seenWikibaseItem = true;
        return norm;
      }
    }
    if (
      siteInfo.dbname === "wikidatawiki" ||
      (summary.contentmodel && summary.contentmodel.startsWith("wikibase-"))
    ) {
      const nsName = siteInfo.namespaces[summary.ns]?.name;
      const bare = summary.ns === 0 ? summary.title : stripNsPrefix(summary.title, nsName);
      const norm = normalizeWikibaseId(bare);
      if (norm) {
        this.seenWikibaseItem = true;
        return norm;
      }
    }
    return null;
  }

  private async isWikibaseEnabled(signal?: AbortSignal): Promise<boolean> {
    if (this.client.wikibaseDisabled) return false;
    if (
      this.seenWikibaseItem ||
      this.visitedWikidataEntities.size > 0 ||
      this.client.hasKnownWikibaseSupportSync()
    ) {
      return true;
    }
    const siteInfo = await this.client.getSiteInfo(signal).catch(() => null);
    if (!siteInfo) return false;
    return Boolean(siteInfo.wikibaseRepoUrl) || siteInfo.dbname === "wikidatawiki";
  }

  private async getWikibaseEntityCached(
    id: string,
    siteInfo: MediaWikiSiteInfo,
    signal?: AbortSignal
  ): Promise<NormalizedWikibaseEntity | null> {
    const normId = normalizeWikibaseId(id);
    if (!normId) return null;
    const hit = this.getCached(this.wikibaseEntityCache.get(normId));
    if (hit !== undefined) return hit;

    const entity = await this.client.getWikibaseEntity(normId, {
      lang: siteInfo.lang || "en",
      preferredSite: siteInfo.dbname || undefined,
      signal
    });
    const timed = this.makeTimed(entity);
    this.wikibaseEntityCache.set(normId, timed);
    if (entity && entity.id !== normId) {
      this.wikibaseEntityCache.set(entity.id, timed);
    }
    return entity;
  }

  private resolveTitleStringToVfsPath(fullTitle: string, siteInfo: MediaWikiSiteInfo): string {
    const colonIdx = fullTitle.indexOf(":");
    if (colonIdx > 0) {
      const prefix = fullTitle.slice(0, colonIdx).trim();
      const nsId = siteInfo.namespaceByName[prefix.toLowerCase()];
      if (typeof nsId === "number" && nsId > 0) {
        return this.formatPageVfsPath(nsId, fullTitle, siteInfo);
      }
    }
    return this.formatPageVfsPath(0, fullTitle, siteInfo);
  }

  private async resolveRedirectVfsTarget(
    title: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    const hit = this.getCached(this.redirectCache.get(title));
    if (hit) return hit;

    const resolved = await this.client.resolveRedirectTarget(title, signal);
    let targetTitle = resolved?.targetTitle;
    let targetNs = resolved?.targetNs ?? 0;

    if (!targetTitle || targetTitle === title) {
      const rev = await this.getLatestRevisionCached(title, signal);
      const parsedTarget = rev ? parseRedirectFromWikitext(rev.content) : null;
      if (parsedTarget) {
        targetTitle = parsedTarget;
        targetNs = 0;
      }
    }

    if (!targetTitle) return null;

    let vfsTarget: string;
    if (targetNs === 0) {
      vfsTarget = `/pages/${encodeTitleSegment(targetTitle)}`;
    } else if (targetNs === 14) {
      vfsTarget = `/categories/${encodeTitleSegment(targetTitle.replace(/^Category:/i, ""))}`;
    } else {
      const siteInfo = await this.client.getSiteInfo(signal);
      const nsName = siteInfo.namespaces[targetNs]?.name || `NS${targetNs}`;
      const prefix = `${nsName}:`;
      const bare = targetTitle.startsWith(prefix) ? targetTitle.slice(prefix.length) : targetTitle;
      vfsTarget = `/namespaces/${encodeTitleSegment(nsName)}/${encodeTitleSegment(bare)}`;
    }

    this.redirectCache.set(title, this.makeTimed(vfsTarget));
    return vfsTarget;
  }

  private buildPageNodeMetadata(
    summary: MediaWikiPageSummary,
    wikibaseId?: string | null
  ): Record<string, string | number | boolean | string[] | undefined> {
    let semiProtected = false;
    let extendedProtected = false;
    let sysopProtected = false;
    const extraFlags: string[] = [];
    for (const p of summary.protection) {
      if (p.type === "edit" && p.level) {
        if (p.level === "autoconfirmed") semiProtected = true;
        else if (p.level === "extendedconfirmed") extendedProtected = true;
        else if (p.level === "sysop") sysopProtected = true;
        else extraFlags.push(p.level);
      }
    }
    const qid = wikibaseId ?? (summary.wikibaseItem ? normalizeWikibaseId(summary.wikibaseItem) ?? summary.wikibaseItem : undefined);
    return {
      ns: summary.ns,
      rev: summary.lastrevid,
      watchers: summary.watchers,
      qid,
      originPath: qid ? `/wikidata/${qid}` : undefined,
      isRedirect: summary.redirect ? true : undefined,
      semiProtected: semiProtected || undefined,
      extendedProtected: extendedProtected || undefined,
      sysopProtected: sysopProtected || undefined,
      flags: extraFlags.length > 0 ? extraFlags : undefined,
      tags: summary.categories.length > 0 ? summary.categories : undefined
    };
  }

  private async resolvePageSummaryText(
    summary: MediaWikiPageSummary,
    signal?: AbortSignal
  ): Promise<string> {
    if (summary.extract !== undefined) {
      return ensureTrailingNewline(summary.extract);
    }
    const rev = await this.getLatestRevisionCached(summary.title, signal);
    if (!rev) return "";
    return synthesizeLeadSummary(rev.content);
  }

  private async resolvePageNode(
    rawTitle: string,
    attrSegments: string[],
    fullPath: string,
    followFinalSymlink: boolean,
    signal?: AbortSignal,
    depth = 0
  ): Promise<VirtualNode> {
    if (depth > 8) {
      throw VFSError.eloop(fullPath);
    }

    const summary = await this.getPageSummary(rawTitle, signal);
    if (summary.missing) {
      throw VFSError.enoent(fullPath);
    }

    if (summary.redirect) {
      const targetVfs = await this.resolveRedirectVfsTarget(summary.title, signal);
      if (!targetVfs) {
        throw VFSError.enoent(fullPath);
      }
      if (attrSegments.length === 0 && !followFinalSymlink) {
        return {
          kind: "symlink",
          target: targetVfs,
          mtime: parseDate(summary.touched),
          modeTag: "l:lnk",
          owner: summary.lastrevUser,
          entityId: summary.pageid ? String(summary.pageid) : undefined,
          metric: summary.length !== undefined ? { value: summary.length, unit: "B" } : undefined,
          metadata: this.buildPageNodeMetadata(summary)
        };
      }
      const nextFull = attrSegments.length > 0 ? joinPath(targetVfs, ...attrSegments) : targetVfs;
      return this.resolveNode(nextFull, followFinalSymlink, signal, depth + 1);
    }

    if (summary.ns === 0) {
      this.touchVisitedPage(summary);
    } else if (summary.ns > 0) {
      this.touchVisitedNamespacePage(summary.ns, summary);
    }

    const siteInfo = await this.client.getSiteInfo(signal);
    const mtime = parseDate(summary.touched);
    const entityId = summary.pageid ? String(summary.pageid) : undefined;
    const owner = summary.lastrevUser;
    const wikibaseId = this.resolvePageWikibaseId(summary, siteInfo);
    const nodeMeta = this.buildPageNodeMetadata(summary, wikibaseId);
    const bareTitle = summary.ns === 0 ? summary.title : stripNsPrefix(summary.title, siteInfo.namespaces[summary.ns]?.name);
    const companionVfsTarget =
      summary.ns % 2 === 1
        ? summary.ns === 1
          ? `/pages/${encodeTitleSegment(bareTitle)}`
          : `/namespaces/${encodeTitleSegment(siteInfo.namespaces[summary.ns - 1]?.name || `NS${summary.ns - 1}`)}/${encodeTitleSegment(bareTitle)}`
        : `/namespaces/${encodeTitleSegment(siteInfo.namespaces[summary.ns + 1]?.name || "Talk")}/${encodeTitleSegment(bareTitle)}`;

    if (attrSegments.length === 0) {
      const pageJson = toJsonText({
        pageid: summary.pageid ?? null,
        ns: summary.ns,
        title: summary.title,
        lastrevid: summary.lastrevid ?? null,
        touched: summary.touched ?? null,
        length: summary.length ?? null,
        contentmodel: summary.contentmodel ?? null,
        pagelanguage: summary.pagelanguage ?? null,
        fullurl: summary.fullurl ?? null,
        description: summary.description ?? null,
        wikibaseItem: wikibaseId ?? null,
        categories: summary.categories,
        protection: summary.protection,
        extract: summary.extract ?? null
      });
      const cachedRev = this.getCached(this.latestRevisionCache.get(summary.title));
      const cachedHtml = this.getCached(this.htmlCache.get(summary.title));
      const sourceModeTag = this.canWriteTitleSync(summary.title, siteInfo) ? "f:rw" : "f:ro";
      const entries: VFSDirEntry[] = [
        { name: "title", type: "file", size: byteLength(ensureTrailingNewline(summary.title)), mtime, modeTag: "f:ro", entityId },
        {
          name: "summary",
          type: "file",
          size: summary.extract !== undefined ? byteLength(ensureTrailingNewline(summary.extract)) : undefined,
          mtime,
          modeTag: "f:ro",
          entityId,
          metadata: { extension: ".md" }
        },
        {
          name: "source",
          type: "file",
          size: cachedRev ? byteLength(ensureTrailingNewline(cachedRev.content)) : undefined,
          mtime,
          modeTag: sourceModeTag,
          entityId,
          metric: summary.length !== undefined ? { value: summary.length, unit: "B" } : undefined,
          metadata: { extension: ".wiki" }
        },
        {
          name: "html",
          type: "file",
          size: cachedHtml !== undefined ? byteLength(ensureTrailingNewline(cachedHtml)) : undefined,
          mtime,
          modeTag: "f:ro",
          entityId,
          metadata: { extension: ".html" }
        },
        { name: "sections", type: "directory", size: 0, mtime, modeTag: "j:ro", entityId },
        { name: "categories", type: "directory", size: 0, mtime, modeTag: "d:dir", entityId },
        { name: "links", type: "file", size: 0, mtime, modeTag: "j:ro", entityId },
        { name: "templates", type: "file", size: 0, mtime, modeTag: "j:ro", entityId },
        { name: "revisions", type: "directory", size: 0, mtime, modeTag: "j:ro", entityId },
        {
          name: "talk",
          type: "symlink",
          target: companionVfsTarget,
          mtime,
          modeTag: "l:lnk",
          entityId
        }
      ];
      if (wikibaseId && !this.client.wikibaseDisabled) {
        entries.push({
          name: "wikidata",
          type: "file",
          size: 0,
          mtime,
          modeTag: "j:ro",
          entityId: wikibaseId
        });
      }

      return {
        kind: "dir",
        entries,
        jsonContent: pageJson,
        mtime,
        modeTag: "j:ro",
        owner,
        entityId,
        metric: summary.length !== undefined ? { value: summary.length, unit: "B" } : undefined,
        metadata: nodeMeta
      };
    }

    const attr = attrSegments[0];

    if (attr === "title" && attrSegments.length === 1) {
      return {
        kind: "file",
        content: ensureTrailingNewline(summary.title),
        mtime,
        modeTag: "f:ro",
        owner,
        entityId
      };
    }

    if (attr === "summary" && attrSegments.length === 1) {
      const text = await this.resolvePageSummaryText(summary, signal);
      return {
        kind: "file",
        content: text,
        mtime,
        modeTag: "f:ro",
        owner,
        entityId,
        metadata: { extension: ".md" }
      };
    }

    if (attr === "source" && attrSegments.length === 1) {
      const rev = await this.getLatestRevisionCached(summary.title, signal);
      if (!rev) throw VFSError.enoent(fullPath);
      return {
        kind: "file",
        content: ensureTrailingNewline(rev.content),
        mtime: parseDate(rev.timestamp ?? summary.touched),
        modeTag: this.canWriteTitleSync(summary.title, siteInfo) ? "f:rw" : "f:ro",
        owner: rev.user,
        entityId,
        metadata: { extension: ".wiki", revid: rev.revid }
      };
    }

    if (attr === "html" && attrSegments.length === 1) {
      const html = await this.getHtmlCached(summary.title, signal);
      return {
        kind: "file",
        content: ensureTrailingNewline(html),
        mtime,
        modeTag: "f:ro",
        entityId,
        metadata: { extension: ".html" }
      };
    }

    if (attr === "links" && attrSegments.length === 1) {
      const structure = await this.getStructureCached(summary.title, signal);
      return {
        kind: "file",
        content: toJsonText(structure.links),
        mtime,
        modeTag: "j:ro",
        entityId
      };
    }

    if (attr === "templates" && attrSegments.length === 1) {
      const structure = await this.getStructureCached(summary.title, signal);
      return {
        kind: "file",
        content: toJsonText(structure.templates),
        mtime,
        modeTag: "j:ro",
        entityId
      };
    }

    if (attr === "talk" && attrSegments.length === 1) {
      return {
        kind: "symlink",
        target: companionVfsTarget,
        mtime,
        modeTag: "l:lnk",
        owner,
        entityId
      };
    }

    if (attr === "wikidata") {
      if (!wikibaseId || this.client.wikibaseDisabled) {
        throw VFSError.enoent(fullPath);
      }
      const entity = await this.getWikibaseEntityCached(wikibaseId, siteInfo, signal);
      if (!entity) {
        throw VFSError.enoent(fullPath);
      }
      this.touchVisitedWikidataEntity(entity);
      if (attrSegments.length > 1) {
        throw VFSError.enotdir(fullPath);
      }
      return {
        kind: "file",
        content: toJsonText(entity),
        mtime: parseDate(entity.modified ?? summary.touched),
        modeTag: "j:ro",
        owner,
        entityId: entity.id,
        metadata: {
          qid: entity.id,
          label: entity.label ?? undefined,
          description: entity.description ?? undefined
        }
      };
    }

    if (attr === "categories") {
      if (attrSegments.length === 1) {
        return {
          kind: "dir",
          mtime,
          modeTag: "d:dir",
          entityId,
          entries: summary.categories.map((cat) => ({
            name: encodeTitleSegment(cat),
            type: "symlink" as const,
            target: `/categories/${encodeTitleSegment(cat)}`,
            mtime,
            modeTag: "l:lnk"
          }))
        };
      }
      if (attrSegments.length === 2) {
        const match = summary.categories.find(
          (c) => encodeTitleSegment(c) === attrSegments[1] || c === attrSegments[1]
        );
        if (!match) throw VFSError.enoent(fullPath);
        return {
          kind: "symlink",
          target: `/categories/${encodeTitleSegment(match)}`,
          mtime,
          modeTag: "l:lnk"
        };
      }
      throw VFSError.enoent(fullPath);
    }

    if (attr === "sections") {
      const structure = await this.getStructureCached(summary.title, signal);
      const mapped = buildSectionEntryMap(structure.sections);
      if (attrSegments.length === 1) {
        return {
          kind: "dir",
          mtime,
          modeTag: "j:ro",
          jsonContent: toJsonText(
            mapped.map((m) => ({
              index: m.sectionIndex,
              fileName: m.fileName,
              title: m.title,
              level: m.level,
              number: m.number,
              anchor: m.anchor
            }))
          ),
          entityId,
          entries: mapped.map((m) => {
            const cachedSec = this.getCached(this.sectionCache.get(`${summary.title}\0${m.sectionIndex}`));
            return {
              name: m.fileName,
              type: "file" as const,
              size: cachedSec !== undefined ? byteLength(ensureTrailingNewline(cachedSec)) : undefined,
              mtime,
              modeTag: this.canWriteTitleSync(summary.title, siteInfo) ? "f:rw" : "f:ro",
              metadata: { extension: ".wiki", sectionIndex: m.sectionIndex }
            };
          })
        };
      }
      if (attrSegments.length === 2) {
        const secEntry = mapped.find((m) => m.fileName === attrSegments[1]);
        if (!secEntry) throw VFSError.enoent(fullPath);
        const wt = await this.getSectionWikitextCached(summary.title, secEntry.sectionIndex, signal);
        return {
          kind: "file",
          content: ensureTrailingNewline(wt),
          mtime,
          modeTag: this.canWriteTitleSync(summary.title, siteInfo) ? "f:rw" : "f:ro",
          entityId,
          metadata: { extension: ".wiki", sectionIndex: secEntry.sectionIndex }
        };
      }
      throw VFSError.enoent(fullPath);
    }

    if (attr === "revisions") {
      const revs = await this.getRevisionListCached(summary.title, signal);
      if (attrSegments.length === 1) {
        return {
          kind: "dir",
          mtime,
          modeTag: "j:ro",
          jsonContent: toJsonText(revs),
          entityId,
          entries: revs.map((r) => ({
            name: String(r.revid),
            type: "file" as const,
            size: undefined,
            mtime: parseDate(r.timestamp),
            modeTag: "f:ro",
            owner: r.user,
            entityId: String(r.revid),
            metric: r.size !== undefined ? { value: r.size, unit: "B" } : undefined,
            metadata: { extension: ".wiki", comment: r.comment }
          }))
        };
      }
      if (attrSegments.length === 2) {
        const revId = Number(attrSegments[1]);
        if (!Number.isInteger(revId) || revId <= 0) {
          throw VFSError.enoent(fullPath);
        }
        const rev = await this.getRevisionByIdCached(revId, signal);
        if (!rev) throw VFSError.enoent(fullPath);
        return {
          kind: "file",
          content: ensureTrailingNewline(rev.content),
          mtime: parseDate(rev.timestamp),
          modeTag: "f:ro",
          owner: rev.user,
          entityId: String(rev.revid),
          metadata: { extension: ".wiki", comment: rev.comment }
        };
      }
      throw VFSError.enoent(fullPath);
    }

    throw VFSError.enoent(fullPath);
  }

  private async resolveNode(
    rawPath: string,
    followFinalSymlink: boolean,
    signal?: AbortSignal,
    depth = 0
  ): Promise<VirtualNode> {
    if (signal?.aborted) {
      throw VFSError.eintr(rawPath, "EINTR: operation aborted");
    }
    if (depth > 8) {
      throw VFSError.eloop(rawPath);
    }

    const norm = normalizePath(rawPath);
    const segments = splitPath(norm);

    if (segments.length === 0) {
      const entries: VFSDirEntry[] = [
        { name: "categories", type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" },
        { name: "home", type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" },
        { name: "namespaces", type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" },
        { name: "pages", type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" },
        { name: "search", type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" },
        { name: "site", type: "file", size: 0, mtime: new Date(0), modeTag: "j:ro" },
        { name: "users", type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" }
      ];
      if (await this.isWikibaseEnabled(signal)) {
        entries.push({ name: "wikidata", type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" });
      }
      return {
        kind: "dir",
        mtime: new Date(0),
        modeTag: "d:dir",
        entries
      };
    }

    if (segments[0] === "site") {
      if (segments.length > 1) throw VFSError.enotdir(norm);
      const info = await this.client.getSiteInfo(signal);
      const siteJson = toJsonText({
        sitename: info.sitename,
        dbname: info.dbname,
        lang: info.lang,
        base: info.base,
        mainpage: info.mainpage,
        generator: info.generator,
        scriptpath: info.scriptpath,
        articlepath: info.articlepath,
        case: info.case,
        wikibaseRepoUrl: info.wikibaseRepoUrl ?? null,
        namespaces: info.namespaces
      });
      return {
        kind: "file",
        content: siteJson,
        mtime: new Date(0),
        modeTag: "j:ro"
      };
    }

    if (segments[0] === "pages") {
      if (segments.length === 1) {
        await this.flushPendingPageSeeds(signal);
        const entries: VFSDirEntry[] = [];
        const active = this.getActivePage();
        if (active) {
          entries.push({
            name: "active",
            type: "symlink",
            target: await this.resolveActivePageVfsTarget(active, signal),
            mtime: new Date(0),
            modeTag: "l:lnk"
          });
        }
        entries.push({
          name: "random",
          type: "directory",
          size: 0,
          mtime: new Date(0),
          modeTag: "d:dir"
        });
        for (const [title, redir] of this.pinnedRedirectPages.entries()) {
          if (this.visitedPages.has(title)) continue;
          entries.push({
            name: encodeTitleSegment(title),
            type: "symlink",
            target: redir.target,
            mtime: parseDate(redir.summary.touched),
            modeTag: "l:lnk",
            owner: redir.summary.lastrevUser,
            entityId: redir.summary.pageid ? String(redir.summary.pageid) : undefined,
            metadata: this.buildPageNodeMetadata(redir.summary)
          });
        }
        for (const page of this.visitedPages.values()) {
          entries.push({
            name: encodeTitleSegment(page.title),
            type: "directory",
            size: page.length ?? 0,
            mtime: parseDate(page.touched),
            modeTag: "j:ro",
            owner: page.lastrevUser,
            entityId: page.pageid ? String(page.pageid) : undefined,
            metric: page.length !== undefined ? { value: page.length, unit: "B" } : undefined,
            metadata: this.buildPageNodeMetadata(page)
          });
        }
        return {
          kind: "dir",
          mtime: new Date(0),
          modeTag: "d:dir",
          unbounded: true,
          entries
        };
      }

      if (segments[1] === "active") {
        const active = this.getActivePage();
        if (!active) throw VFSError.enoent(norm);
        const target = await this.resolveActivePageVfsTarget(active, signal);
        if (segments.length === 2 && !followFinalSymlink) {
          return {
            kind: "symlink",
            target,
            mtime: new Date(0),
            modeTag: "l:lnk"
          };
        }
        const rest = segments.slice(2);
        return this.resolveNode(
          rest.length > 0 ? joinPath(target, ...rest) : target,
          followFinalSymlink,
          signal,
          depth + 1
        );
      }

      if (segments[1] === "random") {
        const randomList = await this.getRandomPagesCached(signal);
        if (segments.length === 2) {
          return {
            kind: "dir",
            mtime: new Date(0),
            modeTag: "d:dir",
            unbounded: true,
            entries: randomList.map((r) => ({
              name: encodeTitleSegment(r.title),
              type: "symlink" as const,
              target: `/pages/${encodeTitleSegment(r.title)}`,
              mtime: new Date(0),
              modeTag: "l:lnk",
              entityId: String(r.id)
            }))
          };
        }
        const match = randomList.find(
          (r) => encodeTitleSegment(r.title) === segments[2] || r.title === segments[2]
        );
        if (!match) throw VFSError.enoent(norm);
        const target = `/pages/${encodeTitleSegment(match.title)}`;
        if (segments.length === 3 && !followFinalSymlink) {
          return {
            kind: "symlink",
            target,
            mtime: new Date(0),
            modeTag: "l:lnk",
            entityId: String(match.id)
          };
        }
        const rest = segments.slice(3);
        return this.resolveNode(
          rest.length > 0 ? joinPath(target, ...rest) : target,
          followFinalSymlink,
          signal,
          depth + 1
        );
      }

      const { rawTitle, attrSegments } = splitPageAndAttrSegments(segments.slice(1));
      const resolved = await this.resolvePageNode(
        rawTitle,
        attrSegments,
        norm,
        followFinalSymlink,
        signal,
        depth
      );
      if (resolved.kind === "symlink" && followFinalSymlink) {
        const targetAbs = resolved.target.startsWith("/")
          ? normalizePath(resolved.target)
          : joinPath(dirname(norm), resolved.target);
        return this.resolveNode(targetAbs, true, signal, depth + 1);
      }
      return resolved;
    }

    if (segments[0] === "categories") {
      if (segments.length === 1) {
        return {
          kind: "dir",
          mtime: new Date(0),
          modeTag: "d:dir",
          unbounded: true,
          entries: Array.from(this.visitedCategories)
            .sort((a, b) => a.localeCompare(b))
            .map((cat) => ({
              name: encodeTitleSegment(cat),
              type: "directory" as const,
              size: 0,
              mtime: new Date(0),
              modeTag: "j:ro"
            }))
        };
      }

      const siteInfo = await this.client.getSiteInfo(signal);
      const catNs = siteInfo.namespaces[14]?.name || "Category";
      const rawCatName = decodeTitleSegment(segments[1]);
      const fullCatTitle = `${catNs}:${rawCatName}`;

      const [summary, members] = await Promise.all([
        this.getPageSummary(fullCatTitle, signal),
        this.getCategoryMembersCached(rawCatName, signal)
      ]);
      if (summary.missing && members.length === 0) {
        throw VFSError.enoent(norm);
      }

      const canonicalCatName = summary.missing
        ? rawCatName
        : stripNsPrefix(summary.title, catNs);
      this.visitedCategories.add(canonicalCatName);

      const mtime = parseDate(summary.touched);
      const entityId = summary.pageid ? String(summary.pageid) : undefined;
      const subcats = members.filter((m) => m.type === "subcat");
      const memberPages = members.filter((m) => m.type !== "subcat");

      if (segments.length === 2) {
        const catJson = toJsonText({
          name: canonicalCatName,
          pageid: summary.pageid ?? null,
          subcategories: subcats.map((s) => stripNsPrefix(s.title, catNs)),
          pages: memberPages.map((p) => p.title)
        });
        return {
          kind: "dir",
          mtime,
          modeTag: "j:ro",
          owner: summary.lastrevUser,
          entityId,
          jsonContent: catJson,
          entries: [
            { name: "pages", type: "directory", size: 0, mtime, modeTag: "d:dir" },
            {
              name: "source",
              type: "file",
              size: undefined,
              mtime,
              modeTag: "f:ro",
              metric: summary.length !== undefined ? { value: summary.length, unit: "B" } : undefined,
              metadata: { extension: ".wiki" }
            },
            { name: "subcategories", type: "directory", size: 0, mtime, modeTag: "d:dir" }
          ]
        };
      }

      const sub = segments[2];
      if (sub === "source" && segments.length === 3) {
        if (summary.missing) {
          return { kind: "file", content: "", mtime, modeTag: "f:ro", metadata: { extension: ".wiki" } };
        }
        const rev = await this.getLatestRevisionCached(fullCatTitle, signal);
        return {
          kind: "file",
          content: ensureTrailingNewline(rev?.content ?? ""),
          mtime: parseDate(rev?.timestamp ?? summary.touched),
          modeTag: "f:ro",
          owner: rev?.user ?? summary.lastrevUser,
          entityId,
          metadata: { extension: ".wiki" }
        };
      }

      if (sub === "subcategories") {
        const syms = subcats.map((s) => {
          const bare = stripNsPrefix(s.title, catNs);
          return {
            name: encodeTitleSegment(bare),
            type: "symlink" as const,
            target: `/categories/${encodeTitleSegment(bare)}`,
            mtime: parseDate(s.timestamp),
            modeTag: "l:lnk",
            entityId: String(s.pageid)
          };
        });
        if (segments.length === 3) {
          return { kind: "dir", mtime, modeTag: "d:dir", unbounded: true, entries: syms };
        }
        const match = syms.find((e) => e.name === segments[3]);
        if (!match) throw VFSError.enoent(norm);
        if (segments.length === 4 && !followFinalSymlink) {
          return { kind: "symlink", target: match.target, mtime: match.mtime, modeTag: "l:lnk", entityId: match.entityId };
        }
        const rest = segments.slice(4);
        return this.resolveNode(
          rest.length > 0 ? joinPath(match.target, ...rest) : match.target,
          followFinalSymlink,
          signal,
          depth + 1
        );
      }

      if (sub === "pages") {
        const syms = memberPages.map((m) => ({
          name: encodeTitleSegment(m.title),
          type: "symlink" as const,
          target: this.formatPageVfsPath(m.ns, m.title, siteInfo),
          mtime: parseDate(m.timestamp),
          modeTag: "l:lnk",
          entityId: String(m.pageid)
        }));
        if (segments.length === 3) {
          return { kind: "dir", mtime, modeTag: "d:dir", unbounded: true, entries: syms };
        }
        const match = syms.find((e) => e.name === segments[3]);
        if (!match) throw VFSError.enoent(norm);
        if (segments.length === 4 && !followFinalSymlink) {
          return { kind: "symlink", target: match.target, mtime: match.mtime, modeTag: "l:lnk", entityId: match.entityId };
        }
        const rest = segments.slice(4);
        return this.resolveNode(
          rest.length > 0 ? joinPath(match.target, ...rest) : match.target,
          followFinalSymlink,
          signal,
          depth + 1
        );
      }

      throw VFSError.enoent(norm);
    }

    if (segments[0] === "namespaces") {
      const siteInfo = await this.client.getSiteInfo(signal);
      if (segments.length === 1) {
        const entries = Object.values(siteInfo.namespaces)
          .filter((ns) => ns.id > 0 && ns.id !== 14 && ns.name)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((ns) => ({
            name: encodeTitleSegment(ns.name),
            type: "directory" as const,
            size: 0,
            mtime: new Date(0),
            modeTag: "d:dir",
            metadata: { ns: ns.id }
          }));
        return { kind: "dir", mtime: new Date(0), modeTag: "d:dir", unbounded: true, entries };
      }

      const nsInfo = this.resolveNamespaceBySegment(segments[1], siteInfo);
      if (!nsInfo) throw VFSError.enoent(norm);

      if (segments.length === 2) {
        const visited = this.visitedNamespacePages.get(nsInfo.id);
        const entries: VFSDirEntry[] = visited
          ? Array.from(visited.values()).map((p) => ({
              name: encodeTitleSegment(stripNsPrefix(p.title, nsInfo.name)),
              type: "directory" as const,
              size: p.length ?? 0,
              mtime: parseDate(p.touched),
              modeTag: "j:ro",
              owner: p.lastrevUser,
              entityId: p.pageid ? String(p.pageid) : undefined,
              metric: p.length !== undefined ? { value: p.length, unit: "B" } : undefined,
              metadata: this.buildPageNodeMetadata(p)
            }))
          : [];
        return { kind: "dir", mtime: new Date(0), modeTag: "d:dir", unbounded: true, entries };
      }

      const { rawTitle, attrSegments } = splitPageAndAttrSegments(segments.slice(2));
      const fullTitle = `${nsInfo.name}:${rawTitle}`;
      const resolved = await this.resolvePageNode(
        fullTitle,
        attrSegments,
        norm,
        followFinalSymlink,
        signal,
        depth
      );
      if (resolved.kind === "symlink" && followFinalSymlink) {
        const targetAbs = resolved.target.startsWith("/")
          ? normalizePath(resolved.target)
          : joinPath(dirname(norm), resolved.target);
        return this.resolveNode(targetAbs, true, signal, depth + 1);
      }
      return resolved;
    }

    if (segments[0] === "search") {
      if (segments.length === 1) {
        return {
          kind: "dir",
          mtime: new Date(0),
          modeTag: "d:dir",
          unbounded: true,
          entries: [
            { name: "by-id", type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" },
            { name: "prefix", type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" },
            { name: "query", type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" },
            { name: "recent", type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" }
          ]
        };
      }

      const siteInfo = await this.client.getSiteInfo(signal);
      const lane = segments[1];

      if (lane === "recent") {
        let changes = this.getCached(this.recentChangesCache);
        if (!changes) {
          changes = await this.client.getRecentChanges({ signal });
          this.recentChangesCache = this.makeTimed(changes);
        }
        const seen = new Set<string>();
        const syms: VFSDirEntry[] = [];
        for (const rc of changes) {
          if (seen.has(rc.title)) continue;
          seen.add(rc.title);
          syms.push({
            name: encodeTitleSegment(rc.title),
            type: "symlink",
            target: this.formatPageVfsPath(rc.ns, rc.title, siteInfo),
            mtime: parseDate(rc.timestamp),
            modeTag: "l:lnk",
            owner: rc.user,
            entityId: String(rc.pageid),
            metadata: { ns: rc.ns, rev: rc.revid }
          });
        }
        if (segments.length === 2) {
          return { kind: "dir", mtime: new Date(0), modeTag: "d:dir", unbounded: true, entries: syms };
        }
        const match = syms.find((e) => e.name === segments[2]);
        if (!match) throw VFSError.enoent(norm);
        if (segments.length === 3 && !followFinalSymlink) {
          return { kind: "symlink", target: match.target!, mtime: match.mtime, modeTag: "l:lnk", owner: match.owner, entityId: match.entityId };
        }
        const rest = segments.slice(3);
        return this.resolveNode(
          rest.length > 0 ? joinPath(match.target!, ...rest) : match.target!,
          followFinalSymlink,
          signal,
          depth + 1
        );
      }

      if (lane === "query" || lane === "prefix") {
        const isPrefix = lane === "prefix";
        const visitedSet = isPrefix ? this.visitedPrefixes : this.visitedSearchQueries;
        if (segments.length === 2) {
          return {
            kind: "dir",
            mtime: new Date(0),
            modeTag: "d:dir",
            unbounded: true,
            entries: Array.from(visitedSet).map((q) => ({
              name: encodeTitleSegment(q),
              type: "directory" as const,
              size: 0,
              mtime: new Date(0),
              modeTag: "d:dir"
            }))
          };
        }
        const qText = decodeTitleSegment(segments[2]);
        visitedSet.add(qText);
        const cacheMap = isPrefix ? this.prefixQueryCache : this.searchQueryCache;
        let hits = this.getCached(cacheMap.get(qText));
        if (!hits) {
          hits = isPrefix
            ? await this.client.prefixSearch(qText, { signal })
            : await this.client.searchPages(qText, { signal });
          cacheMap.set(qText, this.makeTimed(hits));
        }
        const syms = hits.map((h) => ({
          name: encodeTitleSegment(h.title),
          type: "symlink" as const,
          target: this.formatPageVfsPath(h.ns, h.title, siteInfo),
          mtime: parseDate(h.timestamp),
          modeTag: "l:lnk",
          entityId: h.pageid ? String(h.pageid) : undefined,
          metric: h.size !== undefined ? { value: h.size, unit: "B" } : undefined,
          metadata: {
            ns: h.ns,
            ...(h.wordcount !== undefined ? { words: h.wordcount } : {}),
            ...(h.snippet ? { snippet: h.snippet } : {})
          }
        }));
        if (segments.length === 3) {
          return { kind: "dir", mtime: new Date(0), modeTag: "d:dir", unbounded: true, entries: syms };
        }
        const match = syms.find((e) => e.name === segments[3]);
        if (!match) throw VFSError.enoent(norm);
        if (segments.length === 4 && !followFinalSymlink) {
          return { kind: "symlink", target: match.target, mtime: match.mtime, modeTag: "l:lnk", entityId: match.entityId };
        }
        const rest = segments.slice(4);
        return this.resolveNode(
          rest.length > 0 ? joinPath(match.target, ...rest) : match.target,
          followFinalSymlink,
          signal,
          depth + 1
        );
      }

      if (lane === "by-id") {
        if (segments.length === 2) {
          return {
            kind: "dir",
            mtime: new Date(0),
            modeTag: "d:dir",
            unbounded: true,
            entries: Array.from(this.pageByIdCache.entries()).map(([id, timed]) => ({
              name: String(id),
              type: "symlink" as const,
              target: this.formatPageVfsPath(timed.value.ns, timed.value.title, siteInfo),
              mtime: parseDate(timed.value.touched),
              modeTag: "l:lnk",
              entityId: String(id)
            }))
          };
        }
        const pageId = Number(segments[2]);
        if (!Number.isInteger(pageId) || pageId <= 0) {
          throw VFSError.enoent(norm);
        }
        const summary = await this.getPageSummaryById(pageId, signal);
        if (summary.missing) throw VFSError.enoent(norm);
        const target = this.formatPageVfsPath(summary.ns, summary.title, siteInfo);
        if (segments.length === 3 && !followFinalSymlink) {
          return {
            kind: "symlink",
            target,
            mtime: parseDate(summary.touched),
            modeTag: "l:lnk",
            owner: summary.lastrevUser,
            entityId: String(pageId)
          };
        }
        const rest = segments.slice(3);
        return this.resolveNode(
          rest.length > 0 ? joinPath(target, ...rest) : target,
          followFinalSymlink,
          signal,
          depth + 1
        );
      }

      throw VFSError.enoent(norm);
    }

    if (segments[0] === "wikidata") {
      if (this.client.wikibaseDisabled) {
        throw VFSError.enoent(norm);
      }
      if (segments.length === 1) {
        return {
          kind: "dir",
          mtime: new Date(0),
          modeTag: "d:dir",
          unbounded: true,
          entries: Array.from(this.visitedWikidataEntities.values()).map((ent) => ({
            name: ent.id,
            type: "file" as const,
            size: 0,
            mtime: parseDate(ent.modified),
            modeTag: "j:ro",
            entityId: ent.id,
            metadata: {
              qid: ent.id,
              label: ent.label ?? undefined,
              description: ent.description ?? undefined
            }
          }))
        };
      }

      const qid = normalizeWikibaseId(segments[1]);
      if (!qid) throw VFSError.enoent(norm);
      const siteInfo = await this.client.getSiteInfo(signal);
      const entity = await this.getWikibaseEntityCached(qid, siteInfo, signal);
      if (!entity) throw VFSError.enoent(norm);

      this.seenWikibaseItem = true;
      this.touchVisitedWikidataEntity(entity);

      if (entity.id !== qid) {
        const target = `/wikidata/${entity.id}`;
        if (segments.length === 2 && !followFinalSymlink) {
          return {
            kind: "symlink",
            target,
            mtime: parseDate(entity.modified),
            modeTag: "l:lnk",
            entityId: entity.id
          };
        }
        const rest = segments.slice(2);
        return this.resolveNode(
          rest.length > 0 ? joinPath(target, ...rest) : target,
          followFinalSymlink,
          signal,
          depth + 1
        );
      }

      if (segments.length > 2) {
        throw VFSError.enotdir(norm);
      }

      return {
        kind: "file",
        content: toJsonText(entity),
        mtime: parseDate(entity.modified),
        modeTag: "j:ro",
        entityId: entity.id,
        metadata: {
          qid: entity.id,
          label: entity.label ?? undefined,
          description: entity.description ?? undefined
        }
      };
    }

    if (segments[0] === "home" || segments[0] === "users") {
      if (segments.length === 1) {
        const seenLower = new Set<string>();
        const users: string[] = [];
        for (const u of this.visitedUsers) {
          const lower = u.toLowerCase();
          if (seenLower.has(lower)) continue;
          seenLower.add(lower);
          users.push(u);
        }
        return {
          kind: "dir",
          mtime: new Date(0),
          modeTag: "d:dir",
          unbounded: true,
          entries: users
            .sort((a, b) => a.localeCompare(b))
            .map((u) => ({
              name: encodeTitleSegment(u),
              type: "directory" as const,
              size: 0,
              mtime: new Date(0),
              modeTag: "j:ro",
              owner: u
            }))
        };
      }

      const siteInfo = await this.client.getSiteInfo(signal);
      const userNsName = siteInfo.namespaces[2]?.name || "User";
      const userTalkNsName = siteInfo.namespaces[3]?.name || "User talk";
      const rawUser = decodeTitleSegment(segments[1]).replace(/_/g, " ");
      if (this.client.mayHaveAuthSession && !this.authenticatedUser) {
        await this.resolveHomeDirectory(signal).catch(() => null);
      }
      const { user: fetchedUser, contribs } = await this.getUserProfileCached(rawUser, signal);
      let user = fetchedUser;
      if (user.missing && contribs.length === 0) {
        if (
          this.authenticatedUser &&
          !this.authenticatedUser.anon &&
          this.authenticatedUser.name.toLowerCase() === rawUser.toLowerCase()
        ) {
          user = {
            userid: this.authenticatedUser.id,
            name: this.authenticatedUser.name,
            missing: false,
            editcount: this.authenticatedUser.editcount ?? 0,
            groups: this.authenticatedUser.groups
          };
        } else {
          throw VFSError.enoent(norm);
        }
      }

      const canonicalUser = user.name || rawUser;
      const isSelf = Boolean(
        this.authenticatedUser &&
          !this.authenticatedUser.anon &&
          this.authenticatedUser.name.toLowerCase() === canonicalUser.toLowerCase()
      );
      this.visitedUsers.add(canonicalUser);
      const mtime = parseDate(user.registration);
      const entityId = user.userid ? String(user.userid) : canonicalUser;
      const profileJson = toJsonText({
        userid: user.userid ?? null,
        name: canonicalUser,
        editcount: user.editcount ?? 0,
        registration: user.registration ?? null,
        groups: user.groups
      });

      if (segments.length === 2) {
        const homeEntries: VFSDirEntry[] = [
          { name: "contributions", type: "file", size: 0, mtime, modeTag: "j:ro", owner: canonicalUser },
          { name: "profile", type: "file", size: byteLength(profileJson), mtime, modeTag: "j:ro", owner: canonicalUser },
          { name: "source", type: "file", size: undefined, mtime, modeTag: isSelf ? "f:rw" : "f:ro", owner: canonicalUser, metadata: { extension: ".wiki" } },
          { name: "subpages", type: "directory", size: 0, mtime, modeTag: "d:dir", owner: canonicalUser },
          { name: "talk", type: "file", size: undefined, mtime, modeTag: isSelf ? "f:rw" : "f:ro", owner: canonicalUser, metadata: { extension: ".wiki" } }
        ];
        if (isSelf) {
          homeEntries.push(
            { name: "sandbox", type: "directory", size: 0, mtime, modeTag: "j:rw", owner: canonicalUser },
            { name: "watchlist", type: "directory", size: 0, mtime, modeTag: "d:dir", owner: canonicalUser }
          );
          homeEntries.sort((a, b) => a.name.localeCompare(b.name));
        }
        return {
          kind: "dir",
          mtime,
          modeTag: isSelf ? "j:rw" : "j:ro",
          owner: canonicalUser,
          entityId,
          jsonContent: profileJson,
          entries: homeEntries
        };
      }

      const area = segments[2];
      if (area === "profile" && segments.length === 3) {
        return { kind: "file", content: profileJson, mtime, modeTag: "j:ro", owner: canonicalUser, entityId };
      }
      if (area === "contributions" && segments.length === 3) {
        return {
          kind: "file",
          content: toJsonText(contribs),
          mtime,
          modeTag: "j:ro",
          owner: canonicalUser,
          entityId
        };
      }
      if ((area === "source" || area === "talk") && segments.length === 3) {
        const targetTitle =
          area === "source" ? `${userNsName}:${canonicalUser}` : `${userTalkNsName}:${canonicalUser}`;
        const rev = await this.getLatestRevisionCached(targetTitle, signal);
        return {
          kind: "file",
          content: ensureTrailingNewline(rev?.content ?? ""),
          mtime: parseDate(rev?.timestamp ?? user.registration),
          modeTag: isSelf ? "f:rw" : "f:ro",
          owner: canonicalUser,
          entityId,
          metadata: { extension: ".wiki" }
        };
      }
      if (area === "sandbox") {
        if (!isSelf) throw VFSError.enoent(norm);
        const sandboxTitle = `${userNsName}:${canonicalUser}/sandbox`;
        const subSegs = segments.slice(3);
        const isPageAttr =
          subSegs.length === 0 ||
          ["title", "summary", "source", "html", "sections", "categories", "links", "templates", "revisions", "talk", "wikidata"].includes(subSegs[0]);

        if (!isPageAttr) {
          const { rawTitle: subName, attrSegments: subAttrs } = splitPageAndAttrSegments(subSegs);
          const subFullTitle = `${sandboxTitle}/${subName}`;
          const subSummary = await this.getPageSummary(subFullTitle, signal);
          if (!subSummary.missing) {
            return this.resolvePageNode(subFullTitle, subAttrs, norm, followFinalSymlink, signal, depth);
          }
          if (this.pendingSubpages.has(subFullTitle)) {
            return this.resolveDraftPageNode(subFullTitle, subAttrs, canonicalUser, norm, siteInfo);
          }
          throw VFSError.enoent(norm);
        }

        const sbSummary = await this.getPageSummary(sandboxTitle, signal);
        if (!sbSummary.missing) {
          return this.resolvePageNode(sandboxTitle, subSegs, norm, followFinalSymlink, signal, depth);
        }
        return this.resolveDraftPageNode(sandboxTitle, subSegs, canonicalUser, norm, siteInfo);
      }
      if (area === "watchlist") {
        if (!isSelf) throw VFSError.enoent(norm);
        const list = await this.getWatchlistCached(signal);
        const syms = list.map((w) => ({
          name: encodeTitleSegment(w.title),
          type: "symlink" as const,
          target: this.formatPageVfsPath(w.ns, w.title, siteInfo),
          mtime: parseDate(w.changed),
          modeTag: "l:lnk"
        }));
        if (segments.length === 3) {
          return { kind: "dir", mtime, modeTag: "d:dir", owner: canonicalUser, unbounded: true, entries: syms };
        }
        const match = syms.find((e) => e.name === segments[3]);
        if (!match) throw VFSError.enoent(norm);
        if (segments.length === 4 && !followFinalSymlink) {
          return { kind: "symlink", target: match.target, mtime: match.mtime, modeTag: "l:lnk" };
        }
        const rest = segments.slice(4);
        return this.resolveNode(
          rest.length > 0 ? joinPath(match.target, ...rest) : match.target,
          followFinalSymlink,
          signal,
          depth + 1
        );
      }
      if (area === "subpages") {
        const pages = await this.getUserSubpagesCached(canonicalUser, signal);
        const prefix = `${userNsName}:${canonicalUser}/`;
        const seenNames = new Set<string>();
        const syms: VFSDirEntry[] = [];
        for (const p of pages) {
          const subName = p.title.startsWith(prefix)
            ? p.title.slice(prefix.length)
            : stripNsPrefix(p.title, userNsName);
          const bareUserTitle = stripNsPrefix(p.title, userNsName);
          const encodedName = encodeTitleSegment(subName);
          seenNames.add(encodedName);
          syms.push({
            name: encodedName,
            type: "symlink",
            target: `/namespaces/${encodeTitleSegment(userNsName)}/${encodeTitleSegment(bareUserTitle)}`,
            mtime,
            modeTag: "l:lnk",
            owner: canonicalUser,
            entityId: String(p.pageid)
          });
        }
        for (const pendingTitle of this.pendingSubpages) {
          if (!pendingTitle.startsWith(prefix)) continue;
          const subName = pendingTitle.slice(prefix.length);
          const encodedName = encodeTitleSegment(subName);
          if (seenNames.has(encodedName)) continue;
          seenNames.add(encodedName);
          syms.push({
            name: encodedName,
            type: "directory",
            size: 0,
            mtime,
            modeTag: "j:rw",
            owner: canonicalUser
          });
        }
        if (segments.length === 3) {
          return { kind: "dir", mtime, modeTag: "d:dir", owner: canonicalUser, unbounded: true, entries: syms };
        }
        const match = syms.find((e) => e.name === segments[3]);
        if (match?.type === "symlink") {
          if (segments.length === 4 && !followFinalSymlink) {
            return { kind: "symlink", target: match.target!, mtime, modeTag: "l:lnk", owner: canonicalUser, entityId: match.entityId };
          }
          const rest = segments.slice(4);
          return this.resolveNode(
            rest.length > 0 ? joinPath(match.target!, ...rest) : match.target!,
            followFinalSymlink,
            signal,
            depth + 1
          );
        }
        if (match?.type === "directory") {
          const { rawTitle: subName, attrSegments: subAttrs } = splitPageAndAttrSegments(segments.slice(3));
          const pendingFull = `${prefix}${subName}`;
          if (this.pendingSubpages.has(pendingFull)) {
            return this.resolveDraftPageNode(pendingFull, subAttrs, canonicalUser, norm, siteInfo);
          }
        }
        throw VFSError.enoent(norm);
      }

      throw VFSError.enoent(norm);
    }

    throw VFSError.enoent(norm);
  }

  async completePath(
    dirPath: string,
    prefix: string,
    signal?: AbortSignal
  ): Promise<string[] | null> {
    const cleanPrefix = decodeTitleSegment(prefix).trim();
    if (!cleanPrefix) return null;
    const norm = normalizePath(dirPath);

    if (norm === "/pages") {
      const hits = await this.client.prefixSearch(cleanPrefix, {
        limit: 20,
        namespace: 0,
        signal
      });
      return hits.map((h) => `${encodeTitleSegment(h.title)}/`);
    }

    if (norm === "/categories") {
      const siteInfo = await this.client.getSiteInfo(signal);
      const catNs = siteInfo.namespaces[14]?.name || "Category";
      const hits = await this.client.prefixSearch(cleanPrefix, {
        limit: 20,
        namespace: 14,
        signal
      });
      return hits.map((h) => `${encodeTitleSegment(stripNsPrefix(h.title, catNs))}/`);
    }

    return null;
  }

  async resolveEntity(ref: string, signal?: AbortSignal): Promise<string | null> {
    const clean = ref.trim();
    if (!clean) return null;
    const siteInfo = await this.client.getSiteInfo(signal);

    if (/^\d+$/.test(clean)) {
      const page = await this.getPageSummaryById(Number(clean), signal);
      if (page.missing) return null;
      return this.formatPageVfsPath(page.ns, page.title, siteInfo);
    }

    const qidFromRef =
      normalizeWikibaseId(clean) ?? (/^https?:\/\//i.test(clean) ? extractWikibaseIdFromUrl(clean) : null);
    if (qidFromRef && !this.client.wikibaseDisabled) {
      const entity = await this.getWikibaseEntityCached(qidFromRef, siteInfo, signal);
      if (!entity) return null;
      this.seenWikibaseItem = true;
      this.touchVisitedWikidataEntity(entity);

      const siteKey = siteInfo.dbname || undefined;
      const sitelink = siteKey && siteKey !== "wikidatawiki" ? entity.sitelinks[siteKey] : undefined;
      if (sitelink?.title) {
        const summary = await this.getPageSummary(sitelink.title, signal);
        if (!summary.missing) {
          return this.formatPageVfsPath(summary.ns, summary.title, siteInfo);
        }
        return this.resolveTitleStringToVfsPath(sitelink.title, siteInfo);
      }
      return `/wikidata/${entity.id}`;
    }

    if (/^https?:\/\//i.test(clean)) {
      let rawTitle: string | undefined;
      try {
        const u = new URL(clean);
        const titleParam = u.searchParams.get("title")?.trim();
        if (titleParam) {
          rawTitle = decodeURIComponent(titleParam).replace(/_/g, " ");
        } else {
          const artPrefix = siteInfo.articlepath.replace(/\$1.*$/, "") || "/wiki/";
          if (u.pathname.startsWith(artPrefix)) {
            rawTitle = decodeURIComponent(u.pathname.slice(artPrefix.length)).replace(/_/g, " ");
          }
        }
      } catch {
        return null;
      }
      if (!rawTitle) return null;
      const summary = await this.getPageSummary(rawTitle, signal);
      if (summary.missing) return null;
      return this.formatPageVfsPath(summary.ns, summary.title, siteInfo);
    }

    return null;
  }

  private nodeToStat(node: VirtualNode): VFSStat {
    const mtime = node.mtime ?? new Date(0);
    const extra = {
      modeTag: node.modeTag,
      owner: node.owner,
      metric: node.metric,
      metadata: node.metadata
    };
    if (node.kind === "dir") {
      return {
        type: "directory",
        size: node.jsonContent !== undefined ? byteLength(node.jsonContent) : 0,
        mtime,
        entityId: node.entityId,
        ...extra
      };
    }
    if (node.kind === "symlink") {
      return {
        type: "symlink",
        size: byteLength(node.target),
        mtime,
        target: node.target,
        entityId: node.entityId,
        ...extra
      };
    }
    return {
      type: "file",
      size: byteLength(node.content),
      mtime,
      entityId: node.entityId,
      ...extra
    };
  }

  async stat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    const node = await this.resolveNode(path, true, signal);
    return this.nodeToStat(node);
  }

  async lstat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    const node = await this.resolveNode(path, false, signal);
    return this.nodeToStat(node);
  }

  async readdir(path: string, signal?: AbortSignal): Promise<VFSDirEntry[]> {
    const node = await this.resolveNode(path, true, signal);
    if (node.kind !== "dir") {
      throw VFSError.enotdir(path);
    }
    return node.entries;
  }

  async readFile(
    path: string,
    encoding: VFSEncoding = "utf-8",
    signal?: AbortSignal
  ): Promise<string | Uint8Array> {
    const node = await this.resolveNode(path, true, signal);
    if (node.kind === "dir") {
      if (node.jsonContent !== undefined) {
        return encoding === "binary" ? textEncoder.encode(node.jsonContent) : node.jsonContent;
      }
      if (node.unbounded) {
        throw VFSError.e2big(path);
      }
      throw VFSError.eisdir(path);
    }
    if (node.kind !== "file") {
      throw VFSError.enoent(path);
    }
    return encoding === "binary" ? textEncoder.encode(node.content) : node.content;
  }

  async readlink(linkPath: string, signal?: AbortSignal): Promise<string> {
    const node = await this.resolveNode(linkPath, false, signal);
    if (node.kind !== "symlink") {
      throw VFSError.einval(linkPath, `EINVAL: not a symbolic link, '${linkPath}'`);
    }
    return node.target;
  }

  private resolveDraftPageNode(
    fullTitle: string,
    attrSegments: string[],
    owner: string,
    fullPath: string,
    siteInfo: MediaWikiSiteInfo
  ): VirtualNode {
    const userTalkNs = siteInfo.namespaces[3]?.name || "User talk";
    const userNs = siteInfo.namespaces[2]?.name || "User";
    const bare = stripNsPrefix(fullTitle, userNs);
    const talkTarget = `/namespaces/${encodeTitleSegment(userTalkNs)}/${encodeTitleSegment(bare)}`;
    const mtime = new Date(0);

    if (attrSegments.length === 0) {
      const pageJson = toJsonText({
        pageid: null,
        ns: 2,
        title: fullTitle,
        lastrevid: null,
        missing: true
      });
      return {
        kind: "dir",
        mtime,
        modeTag: "j:rw",
        owner,
        jsonContent: pageJson,
        entries: [
          { name: "title", type: "file", size: byteLength(ensureTrailingNewline(fullTitle)), mtime, modeTag: "f:ro", owner },
          { name: "summary", type: "file", size: 0, mtime, modeTag: "f:ro", owner, metadata: { extension: ".md" } },
          { name: "source", type: "file", size: 0, mtime, modeTag: "f:rw", owner, metadata: { extension: ".wiki" } },
          { name: "sections", type: "directory", size: 0, mtime, modeTag: "j:ro", owner },
          { name: "revisions", type: "directory", size: 0, mtime, modeTag: "j:ro", owner },
          { name: "talk", type: "symlink", target: talkTarget, mtime, modeTag: "l:lnk", owner }
        ]
      };
    }

    const attr = attrSegments[0];
    if (attr === "title" && attrSegments.length === 1) {
      return { kind: "file", content: ensureTrailingNewline(fullTitle), mtime, modeTag: "f:ro", owner };
    }
    if (attr === "summary" && attrSegments.length === 1) {
      return { kind: "file", content: "", mtime, modeTag: "f:ro", owner, metadata: { extension: ".md" } };
    }
    if (attr === "source" && attrSegments.length === 1) {
      return { kind: "file", content: "", mtime, modeTag: "f:rw", owner, metadata: { extension: ".wiki" } };
    }
    if (attr === "sections") {
      if (attrSegments.length === 1) {
        return {
          kind: "dir",
          mtime,
          modeTag: "j:ro",
          owner,
          jsonContent: toJsonText([{ index: 0, fileName: "00 Lead", title: "Lead", level: 0, number: "0", anchor: "" }]),
          entries: [{ name: "00 Lead", type: "file", size: 0, mtime, modeTag: "f:rw", metadata: { extension: ".wiki", sectionIndex: 0 } }]
        };
      }
      if (attrSegments.length === 2 && attrSegments[1] === "00 Lead") {
        return { kind: "file", content: "", mtime, modeTag: "f:rw", owner, metadata: { extension: ".wiki", sectionIndex: 0 } };
      }
      throw VFSError.enoent(fullPath);
    }
    if (attr === "revisions" && attrSegments.length === 1) {
      return { kind: "dir", mtime, modeTag: "j:ro", owner, jsonContent: "[]\n", entries: [] };
    }
    if (attr === "talk" && attrSegments.length === 1) {
      return { kind: "symlink", target: talkTarget, mtime, modeTag: "l:lnk", owner };
    }
    throw VFSError.enoent(fullPath);
  }

  private async resolveSectionIndexForWrite(
    fullTitle: string,
    secFileName: string,
    fullPath: string,
    signal?: AbortSignal
  ): Promise<number> {
    if (secFileName === "00 Lead") return 0;
    const structure = await this.getStructureCached(fullTitle, signal);
    const mapped = buildSectionEntryMap(structure.sections);
    const secEntry = mapped.find((m) => m.fileName === secFileName);
    if (!secEntry) {
      throw VFSError.enoent(fullPath);
    }
    return secEntry.sectionIndex;
  }

  private async resolveWritableTarget(
    rawPath: string,
    siteInfo: MediaWikiSiteInfo,
    signal?: AbortSignal
  ): Promise<{ fullTitle: string; sectionIndex?: number } | null> {
    const norm = normalizePath(rawPath);
    const segments = splitPath(norm);
    if (segments.length < 2) return null;

    if (segments[0] === "pages") {
      if (segments[1] === "active") {
        const active = this.getActivePage();
        if (!active) return null;
        const activeBase = this.resolveTitleStringToVfsPath(active, siteInfo);
        return this.resolveWritableTarget(joinPath(activeBase, ...segments.slice(2)), siteInfo, signal);
      }
      if (segments[1] === "random") return null;
      const { rawTitle, attrSegments } = splitPageAndAttrSegments(segments.slice(1));
      if (attrSegments.length === 1 && attrSegments[0] === "source") {
        return { fullTitle: rawTitle };
      }
      if (attrSegments.length === 2 && attrSegments[0] === "sections") {
        const sectionIndex = await this.resolveSectionIndexForWrite(rawTitle, attrSegments[1], norm, signal);
        return { fullTitle: rawTitle, sectionIndex };
      }
      return null;
    }

    if (segments[0] === "namespaces" && segments.length >= 3) {
      const nsInfo = this.resolveNamespaceBySegment(segments[1], siteInfo);
      if (!nsInfo) return null;
      const { rawTitle, attrSegments } = splitPageAndAttrSegments(segments.slice(2));
      const fullTitle = `${nsInfo.name}:${rawTitle}`;
      if (attrSegments.length === 1 && attrSegments[0] === "source") {
        return { fullTitle };
      }
      if (attrSegments.length === 2 && attrSegments[0] === "sections") {
        const sectionIndex = await this.resolveSectionIndexForWrite(fullTitle, attrSegments[1], norm, signal);
        return { fullTitle, sectionIndex };
      }
      return null;
    }

    if (segments[0] === "categories" && segments.length === 3 && segments[2] === "source") {
      const catNs = siteInfo.namespaces[14]?.name || "Category";
      return { fullTitle: `${catNs}:${decodeTitleSegment(segments[1])}` };
    }

    if (segments[0] === "home" && segments.length >= 3) {
      const userNs = siteInfo.namespaces[2]?.name || "User";
      const userTalkNs = siteInfo.namespaces[3]?.name || "User talk";
      const targetUser = decodeTitleSegment(segments[1]).replace(/_/g, " ");
      const area = segments[2];

      if (area === "source" && segments.length === 3) {
        return { fullTitle: `${userNs}:${targetUser}` };
      }
      if (area === "talk" && segments.length === 3) {
        return { fullTitle: `${userTalkNs}:${targetUser}` };
      }
      if (area === "sandbox") {
        const sandboxTitle = `${userNs}:${targetUser}/sandbox`;
        const sub = segments.slice(3);
        if (sub.length === 0 || (sub.length === 1 && sub[0] === "source")) {
          return { fullTitle: sandboxTitle };
        }
        if (sub.length === 2 && sub[0] === "sections") {
          const sectionIndex = await this.resolveSectionIndexForWrite(sandboxTitle, sub[1], norm, signal);
          return { fullTitle: sandboxTitle, sectionIndex };
        }
        const { rawTitle: subName, attrSegments: subAttrs } = splitPageAndAttrSegments(sub);
        const subFull = `${sandboxTitle}/${subName}`;
        if (subAttrs.length === 0 || (subAttrs.length === 1 && subAttrs[0] === "source")) {
          return { fullTitle: subFull };
        }
        if (subAttrs.length === 2 && subAttrs[0] === "sections") {
          const sectionIndex = await this.resolveSectionIndexForWrite(subFull, subAttrs[1], norm, signal);
          return { fullTitle: subFull, sectionIndex };
        }
        return null;
      }
      if (area === "subpages" && segments.length >= 4) {
        const { rawTitle: subName, attrSegments: subAttrs } = splitPageAndAttrSegments(segments.slice(3));
        const subFull = `${userNs}:${targetUser}/${subName}`;
        if (subAttrs.length === 0 || (subAttrs.length === 1 && subAttrs[0] === "source")) {
          return { fullTitle: subFull };
        }
        if (subAttrs.length === 2 && subAttrs[0] === "sections") {
          const sectionIndex = await this.resolveSectionIndexForWrite(subFull, subAttrs[1], norm, signal);
          return { fullTitle: subFull, sectionIndex };
        }
        return null;
      }
    }

    return null;
  }

  private resolvePageContainerTitle(rawPath: string, siteInfo: MediaWikiSiteInfo): string | null {
    const norm = normalizePath(rawPath);
    const segments = splitPath(norm);
    if (segments.length < 2) return null;

    if (segments[0] === "pages") {
      if (segments[1] === "active") {
        const active = this.getActivePage();
        return active ? (segments.length === 2 ? active : null) : null;
      }
      if (segments[1] === "random") return null;
      const { rawTitle, attrSegments } = splitPageAndAttrSegments(segments.slice(1));
      return attrSegments.length === 0 ? rawTitle : null;
    }

    if (segments[0] === "namespaces" && segments.length >= 3) {
      const nsInfo = this.resolveNamespaceBySegment(segments[1], siteInfo);
      if (!nsInfo) return null;
      const { rawTitle, attrSegments } = splitPageAndAttrSegments(segments.slice(2));
      return attrSegments.length === 0 ? `${nsInfo.name}:${rawTitle}` : null;
    }

    if (segments[0] === "categories" && segments.length === 2) {
      const catNs = siteInfo.namespaces[14]?.name || "Category";
      return `${catNs}:${decodeTitleSegment(segments[1])}`;
    }

    if (segments[0] === "home" && segments.length >= 3) {
      const userNs = siteInfo.namespaces[2]?.name || "User";
      const targetUser = decodeTitleSegment(segments[1]).replace(/_/g, " ");
      if (segments[2] === "sandbox") {
        if (segments.length === 3) return `${userNs}:${targetUser}/sandbox`;
        const { rawTitle: subName, attrSegments } = splitPageAndAttrSegments(segments.slice(3));
        return attrSegments.length === 0 ? `${userNs}:${targetUser}/sandbox/${subName}` : null;
      }
      if (segments[2] === "subpages" && segments.length >= 4) {
        const { rawTitle: subName, attrSegments } = splitPageAndAttrSegments(segments.slice(3));
        return attrSegments.length === 0 ? `${userNs}:${targetUser}/${subName}` : null;
      }
    }

    return null;
  }

  async writeFile(
    path: string,
    content: string | Uint8Array,
    signal?: AbortSignal
  ): Promise<void> {
    const norm = normalizePath(path);
    await this.requireAuthenticatedUser(norm, signal);
    const siteInfo = await this.client.getSiteInfo(signal);
    const target = await this.resolveWritableTarget(norm, siteInfo, signal);
    if (!target) {
      throw VFSError.erofs(norm, `EROFS: '${norm}' is not a writable MediaWiki file.`);
    }

    const { me, summary } = await this.assertCanMutateTitle(
      target.fullTitle,
      norm,
      siteInfo,
      "edit",
      signal
    );

    const text = typeof content === "string" ? content : textDecoder.decode(content);
    const editSummary = this.getEnvValue("SNX_EDIT_SUMMARY")?.trim() || this.defaultEditSummary;
    const baserevid = summary && !summary.missing ? summary.lastrevid : undefined;

    try {
      await this.client.editPage({
        title: target.fullTitle,
        text,
        summary: editSummary,
        section: target.sectionIndex,
        baserevid,
        signal
      });
    } catch (err) {
      this.mapMutationApiError(err, norm);
    }

    this.pendingSubpages.delete(target.fullTitle);
    this.invalidatePageTitle(target.fullTitle);
    this.userSubpagesCache.delete(me.name);
    this.userProfileCache.delete(me.name);
  }

  async rename(oldPath: string, newPath: string, signal?: AbortSignal): Promise<void> {
    const oldNorm = normalizePath(oldPath);
    const newNorm = normalizePath(newPath);
    const me = await this.requireAuthenticatedUser(oldNorm, signal);
    const siteInfo = await this.client.getSiteInfo(signal);

    const fromTitle = this.resolvePageContainerTitle(oldNorm, siteInfo);
    const toTitle = this.resolvePageContainerTitle(newNorm, siteInfo);
    if (!fromTitle || !toTitle) {
      throw VFSError.erofs(
        oldNorm,
        `EROFS: rename requires page-level source and destination paths ('${oldNorm}' -> '${newNorm}').`
      );
    }

    await this.assertCanMutateTitle(fromTitle, oldNorm, siteInfo, "move", signal);
    await this.assertCanMutateTitle(toTitle, newNorm, siteInfo, "move", signal);

    const reason = this.getEnvValue("SNX_EDIT_SUMMARY")?.trim() || "Moved via Schemanix";
    try {
      await this.client.movePage({
        from: fromTitle,
        to: toTitle,
        reason,
        signal
      });
    } catch (err) {
      this.mapMutationApiError(err, oldNorm);
    }

    if (this.pendingSubpages.delete(fromTitle)) {
      this.pendingSubpages.add(toTitle);
    }
    this.visitedPages.delete(fromTitle);
    this.invalidatePageTitle(fromTitle);
    this.invalidatePageTitle(toTitle);
    this.userSubpagesCache.delete(me.name);
    this.userProfileCache.delete(me.name);
  }

  async unlink(path: string, signal?: AbortSignal): Promise<void> {
    const norm = normalizePath(path);
    const me = await this.requireAuthenticatedUser(norm, signal);
    const segments = splitPath(norm);
    const targetUser = segments[1] ? decodeTitleSegment(segments[1]).replace(/_/g, " ") : "";
    if (
      segments.length !== 4 ||
      segments[0] !== "home" ||
      targetUser.toLowerCase() !== me.name.toLowerCase() ||
      segments[2] !== "watchlist"
    ) {
      throw VFSError.erofs(norm, `EROFS: unlink is only supported on '~/watchlist/<Title>'`);
    }

    const list = await this.getWatchlistCached(signal);
    const entry = list.find((w) => encodeTitleSegment(w.title) === segments[3]);
    if (!entry) {
      throw VFSError.enoent(norm);
    }

    try {
      await this.client.watchPage(entry.title, { unwatch: true, signal });
    } catch (err) {
      this.mapMutationApiError(err, norm);
    }
    this.watchlistCache = undefined;
  }

  async mkdir(path: string, signal?: AbortSignal): Promise<void> {
    const norm = normalizePath(path);
    const segments = splitPath(norm);

    if (segments[0] === "pages" && segments.length === 2) {
      const rawTitle = decodeTitleSegment(segments[1]).replace(/_/g, " ").trim();
      if (!rawTitle || rawTitle === "active" || rawTitle === "random") {
        throw VFSError.eexist(norm);
      }
      const summary = await this.getPageSummary(rawTitle, signal);
      if (summary.missing || summary.ns !== 0) {
        throw VFSError.enoent(norm);
      }
      if (this.visitedPages.has(summary.title) || this.pinnedRedirectPages.has(summary.title)) {
        throw VFSError.eexist(norm);
      }
      await this.pinPageSummary(summary, signal);
      return;
    }

    if (segments[0] === "categories" && segments.length === 2) {
      const rawCatName = decodeTitleSegment(segments[1]).trim();
      if (!rawCatName) throw VFSError.einval(norm);
      const siteInfo = await this.client.getSiteInfo(signal);
      const catNs = siteInfo.namespaces[14]?.name || "Category";
      const [summary, members] = await Promise.all([
        this.getPageSummary(`${catNs}:${rawCatName}`, signal),
        this.getCategoryMembersCached(rawCatName, signal)
      ]);
      if (summary.missing && members.length === 0) {
        throw VFSError.enoent(norm);
      }
      const canonicalCat = summary.missing
        ? rawCatName
        : stripNsPrefix(summary.title, catNs);
      if (this.visitedCategories.has(canonicalCat)) {
        throw VFSError.eexist(norm);
      }
      this.visitedCategories.add(canonicalCat);
      return;
    }

    if ((segments[0] === "home" || segments[0] === "users") && segments.length === 2) {
      const rawUser = decodeTitleSegment(segments[1]).replace(/_/g, " ").trim();
      if (!rawUser) throw VFSError.einval(norm);
      const lower = rawUser.toLowerCase();
      if (Array.from(this.visitedUsers).some((u) => u.toLowerCase() === lower)) {
        throw VFSError.eexist(norm);
      }
      const { user, contribs } = await this.getUserProfileCached(rawUser, signal);
      if (user.missing && contribs.length === 0) {
        throw VFSError.enoent(norm);
      }
      this.visitedUsers.add(user.name || rawUser);
      return;
    }

    const me = await this.requireAuthenticatedUser(norm, signal);
    const siteInfo = await this.client.getSiteInfo(signal);

    if (
      segments.length < 4 ||
      segments[0] !== "home" ||
      decodeTitleSegment(segments[1]).replace(/_/g, " ").toLowerCase() !== me.name.toLowerCase() ||
      (segments[2] !== "subpages" && segments[2] !== "sandbox")
    ) {
      throw VFSError.erofs(
        norm,
        `EROFS: mkdir is only supported for '~/subpages/<Name>' and '~/sandbox/<Name>'.`
      );
    }

    const userNs = siteInfo.namespaces[2]?.name || "User";
    const subName = segments.slice(3).map(decodeTitleSegment).join("/").replace(/_/g, " ");
    if (!subName) throw VFSError.einval(norm);

    const fullTitle =
      segments[2] === "sandbox"
        ? `${userNs}:${me.name}/sandbox/${subName}`
        : `${userNs}:${me.name}/${subName}`;

    await this.assertCanMutateTitle(fullTitle, norm, siteInfo, "edit", signal);
    this.pendingSubpages.add(fullTitle);
    this.userSubpagesCache.delete(me.name);
  }

  async rmdir(path: string): Promise<void> {
    throw VFSError.erofs(path);
  }

  async symlink(target: string, linkPath: string, signal?: AbortSignal): Promise<void> {
    const norm = normalizePath(linkPath);
    const me = await this.requireAuthenticatedUser(norm, signal);
    const segments = splitPath(norm);
    const targetUser = segments[1] ? decodeTitleSegment(segments[1]).replace(/_/g, " ") : "";

    if (
      segments.length !== 4 ||
      segments[0] !== "home" ||
      targetUser.toLowerCase() !== me.name.toLowerCase() ||
      segments[2] !== "watchlist"
    ) {
      throw VFSError.erofs(norm, `EROFS: symlink is only supported on '~/watchlist/<Title>'`);
    }

    const siteInfo = await this.client.getSiteInfo(signal);
    const absTarget = target.startsWith("/")
      ? normalizePath(target)
      : joinPath(dirname(norm), target);

    let fullTitle = this.resolvePageContainerTitle(absTarget, siteInfo);
    if (!fullTitle) {
      const resolved = await this.resolveNode(absTarget, true, signal).catch(() => null);
      if (resolved?.kind === "dir" && resolved.jsonContent) {
        try {
          const parsed = JSON.parse(resolved.jsonContent) as { title?: unknown };
          if (typeof parsed.title === "string" && parsed.title) {
            fullTitle = parsed.title;
          }
        } catch {
          // ignore
        }
      }
    }

    if (!fullTitle) {
      throw VFSError.enoent(absTarget, `ENOENT: unable to resolve MediaWiki page for '${target}'`);
    }

    try {
      await this.client.watchPage(fullTitle, { unwatch: false, signal });
    } catch (err) {
      this.mapMutationApiError(err, norm);
    }
    this.watchlistCache = undefined;
  }
}
