import {
  VFSError,
  type DriverCapabilities,
  type SchemanixDriver,
  type SchemanixVFS,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";
import type { ShellSession } from "@schemanix/shell";
import { createWebSchemanixHost, type WebSchemanixHost } from "./host.js";
import type { BrowserLocalFsDriver } from "./local-fs-driver.js";
import type { SchemanixModalHost } from "./modal.js";
import type { XtermReadlineController } from "./readline.js";

export interface MediaWikiWindowLike extends Window {
  mw?: {
    config?: {
      get?: (key: string) => unknown;
    };
  };
}

export interface MediaWikiUrlContext {
  detected: boolean;
  siteName: string;
  apiEndpoint: string;
  articlePathPrefix: string;
  activePage?: string;
  username?: string;
  pathname: string;
}

export interface MediaWikiWebAppOptions {
  hotkey?: string;
  trapKeyboardEvents?: boolean;
  driver?: SchemanixDriver;
  createDriver?: (ctx: MediaWikiUrlContext) => SchemanixDriver;
  windowObj?: MediaWikiWindowLike;
  documentObj?: Document;
  pickUploadFiles?: () => Promise<Array<{ path: string; content: Uint8Array }>>;
}

export interface MediaWikiWebApp {
  readonly version: string;
  readonly vfs: SchemanixVFS;
  readonly driver: SchemanixDriver;
  readonly localDriver: BrowserLocalFsDriver;
  readonly session: ShellSession;
  readonly readline: XtermReadlineController;
  readonly modal: SchemanixModalHost;
  getSiteContext(): MediaWikiUrlContext;
  refreshSiteContext(): MediaWikiUrlContext;
  open(): Promise<void>;
  close(): void;
  toggle(): Promise<void>;
  dispose(): void;
}

/**
 * Extracts a MediaWiki page title from a URL or pathname (e.g. `/wiki/Alan_Turing` -> `Alan Turing`).
 */
export function parseMediaWikiPageFromUrl(
  urlOrPathname: string,
  articlePathPrefix = "/wiki/"
): string | undefined {
  let pathname = urlOrPathname || "/";
  let searchParams: URLSearchParams | null = null;
  try {
    if (pathname.startsWith("http://") || pathname.startsWith("https://")) {
      const u = new URL(pathname);
      pathname = u.pathname;
      searchParams = u.searchParams;
    } else if (pathname.includes("?")) {
      const [p, qs] = pathname.split("?", 2);
      pathname = p;
      searchParams = new URLSearchParams(qs);
    }
  } catch {
    // Keep raw pathname if URL parsing fails
  }

  const titleParam = searchParams?.get("title")?.trim();
  if (titleParam) {
    return titleParam.replace(/_/g, " ");
  }

  const normPrefix = articlePathPrefix.endsWith("/")
    ? articlePathPrefix
    : `${articlePathPrefix}/`;
  if (pathname.startsWith(normPrefix)) {
    const rawTitle = pathname.slice(normPrefix.length);
    if (!rawTitle) return undefined;
    try {
      return decodeURIComponent(rawTitle).replace(/_/g, " ");
    } catch {
      return rawTitle.replace(/_/g, " ");
    }
  }
  return undefined;
}

/**
 * Detects MediaWiki configuration from `window.mw.config`, `<meta name="generator">`,
 * `<link rel="EditURI">`, and current URL.
 */
export function detectMediaWikiSite(
  win?: MediaWikiWindowLike,
  doc?: Document
): MediaWikiUrlContext {
  const targetWin =
    win ??
    ((typeof window !== "undefined" ? window : undefined) as MediaWikiWindowLike | undefined);
  const targetDoc = doc ?? (typeof document !== "undefined" ? document : undefined);

  const mwGet = targetWin?.mw?.config?.get?.bind(targetWin?.mw?.config);
  const wgSiteName = typeof mwGet?.("wgSiteName") === "string" ? String(mwGet("wgSiteName")) : undefined;
  const wgScriptPath =
    typeof mwGet?.("wgScriptPath") === "string" ? String(mwGet("wgScriptPath")) : undefined;
  const wgArticlePath =
    typeof mwGet?.("wgArticlePath") === "string" ? String(mwGet("wgArticlePath")) : undefined;
  const wgPageName =
    typeof mwGet?.("wgPageName") === "string" ? String(mwGet("wgPageName")).replace(/_/g, " ") : undefined;
  const wgUserName =
    typeof mwGet?.("wgUserName") === "string" ? String(mwGet("wgUserName")) : undefined;

  const generatorMeta = targetDoc
    ?.querySelector?.('meta[name="generator"]')
    ?.getAttribute?.("content");
  const isMediaWikiMeta = Boolean(generatorMeta && /MediaWiki/i.test(generatorMeta));

  const editUriHref = targetDoc
    ?.querySelector?.('link[rel="EditURI"]')
    ?.getAttribute?.("href");

  const origin = targetWin?.location?.origin && targetWin.location.origin !== "null"
    ? targetWin.location.origin
    : "https://en.wikipedia.org";
  const pathname = targetWin?.location?.pathname || "/";
  const search = targetWin?.location?.search || "";

  let apiEndpoint = `${origin}/w/api.php`;
  if (wgScriptPath !== undefined) {
    const cleanScript = wgScriptPath.replace(/\/+$/, "");
    apiEndpoint = `${origin}${cleanScript}/api.php`;
  } else if (editUriHref) {
    try {
      const resolved = new URL(editUriHref, origin);
      resolved.search = "";
      apiEndpoint = resolved.toString();
    } catch {
      // Fall back to default /w/api.php
    }
  }

  const articlePathPrefix = wgArticlePath
    ? wgArticlePath.replace(/\$1.*$/, "")
    : "/wiki/";
  const activePage =
    wgPageName ||
    parseMediaWikiPageFromUrl(`${pathname}${search}`, articlePathPrefix);

  const hostname = targetWin?.location?.hostname || "mediawiki";
  const siteName = wgSiteName || hostname;
  const detected = Boolean(mwGet || isMediaWikiMeta || editUriHref);

  return {
    detected,
    siteName,
    apiEndpoint,
    articlePathPrefix,
    activePage,
    username: wgUserName || undefined,
    pathname
  };
}

class MediaWikiBootstrapStubDriver implements SchemanixDriver {
  readonly id = "mediawiki";
  readonly name = "MediaWiki Bootstrap Driver";
  readonly capabilities: DriverCapabilities = {
    readOnly: true,
    supportsRename: false,
    supportsSymlinks: false,
    supportsMkdir: false
  };

  private readonly getContext: () => MediaWikiUrlContext;
  private readonly encoder = new TextEncoder();

  constructor(getContext: () => MediaWikiUrlContext) {
    this.getContext = getContext;
  }

  private siteJson(): string {
    const ctx = this.getContext();
    return (
      JSON.stringify(
        {
          siteName: ctx.siteName,
          apiEndpoint: ctx.apiEndpoint,
          activePage: ctx.activePage ?? null,
          username: ctx.username ?? null,
          detected: ctx.detected
        },
        null,
        2
      ) + "\n"
    );
  }

  async resolveHomeDirectory(): Promise<null> {
    return null;
  }

  async stat(path: string): Promise<VFSStat> {
    if (path === "/" || path === "") {
      return { type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" };
    }
    if (path === "/site") {
      return {
        type: "file",
        size: this.encoder.encode(this.siteJson()).byteLength,
        mtime: new Date(0),
        modeTag: "j:ro"
      };
    }
    throw VFSError.enoent(path);
  }

  async lstat(path: string): Promise<VFSStat> {
    return this.stat(path);
  }

  async readdir(path: string): Promise<VFSDirEntry[]> {
    if (path === "/" || path === "") {
      return [
        {
          name: "site",
          type: "file",
          size: this.encoder.encode(this.siteJson()).byteLength,
          mtime: new Date(0),
          modeTag: "j:ro"
        }
      ];
    }
    if (path === "/site") throw VFSError.enotdir(path);
    throw VFSError.enoent(path);
  }

  async readFile(path: string, encoding: VFSEncoding = "utf-8"): Promise<string | Uint8Array> {
    if (path === "/site") {
      const json = this.siteJson();
      return encoding === "binary" ? this.encoder.encode(json) : json;
    }
    if (path === "/" || path === "") throw VFSError.eisdir(path);
    throw VFSError.enoent(path);
  }

  async writeFile(path: string): Promise<void> {
    throw VFSError.erofs(path);
  }
  async rename(oldPath: string): Promise<void> {
    throw VFSError.erofs(oldPath);
  }
  async unlink(path: string): Promise<void> {
    throw VFSError.erofs(path);
  }
  async mkdir(path: string): Promise<void> {
    throw VFSError.erofs(path);
  }
  async rmdir(path: string): Promise<void> {
    throw VFSError.erofs(path);
  }
  async symlink(_target: string, linkPath: string): Promise<void> {
    throw VFSError.erofs(linkPath);
  }
  async readlink(linkPath: string): Promise<string> {
    throw VFSError.einval(linkPath);
  }
}

/**
 * Instantiates the MediaWiki / Wikipedia browser Schemanix runtime on top of `createWebSchemanixHost`.
 */
export function createMediaWikiWebApp(options: MediaWikiWebAppOptions = {}): MediaWikiWebApp {
  const rawUnsafeWin = (globalThis as unknown as { unsafeWindow?: Window }).unsafeWindow;
  const win =
    options.windowObj ??
    ((rawUnsafeWin ?? (typeof window !== "undefined" ? window : undefined)) as
      | MediaWikiWindowLike
      | undefined);
  const doc = options.documentObj ?? (typeof document !== "undefined" ? document : undefined);

  let currentContext = detectMediaWikiSite(win, doc);

  const driver =
    options.driver ??
    options.createDriver?.(currentContext) ??
    new MediaWikiBootstrapStubDriver(() => currentContext);

  const formatBadge = (ctx: MediaWikiUrlContext): string =>
    ctx.activePage ? `${ctx.siteName} · ${ctx.activePage}` : ctx.siteName;

  let host!: WebSchemanixHost;

  const refreshSiteContext = (): MediaWikiUrlContext => {
    currentContext = detectMediaWikiSite(win, doc);
    host?.modal.setBadge(formatBadge(currentContext));
    return currentContext;
  };

  host = createWebSchemanixHost({
    driver,
    hotkey: options.hotkey,
    trapKeyboardEvents: options.trapKeyboardEvents,
    windowObj: win,
    documentObj: doc,
    pickUploadFiles: options.pickUploadFiles,
    initialBadge: formatBadge(currentContext),
    adapter: {
      getBadge: () => formatBadge(currentContext),
      onBeforeOpen: () => {
        currentContext = detectMediaWikiSite(win, doc);
      },
      onUrlChange: () => {
        currentContext = detectMediaWikiSite(win, doc);
      }
    }
  });

  return {
    version: host.version,
    vfs: host.vfs,
    driver,
    localDriver: host.localDriver,
    session: host.session,
    readline: host.readline,
    modal: host.modal,
    getSiteContext: () => currentContext,
    refreshSiteContext,
    open: () => host.open(),
    close: () => host.close(),
    toggle: () => host.toggle(),
    dispose: () => host.dispose()
  };
}
