import type { SchemanixDriver, SchemanixVFS } from "@schemanix/core";
import { MediaWikiDriver } from "@schemanix/driver-mediawiki";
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
    hook?: (name: string) => {
      add?: (handler: () => void) => void;
      remove?: (handler: () => void) => void;
    };
  };
}

export interface MediaWikiUrlContext {
  detected: boolean;
  siteName: string;
  apiEndpoint: string;
  articlePathPrefix: string;
  activePage?: string;
  displayPage?: string;
  username?: string;
  pathname: string;
}

export interface MediaWikiWebAppOptions {
  hotkey?: string;
  trapKeyboardEvents?: boolean;
  driver?: SchemanixDriver;
  createDriver?: (ctx: MediaWikiUrlContext) => SchemanixDriver;
  allowPublicEdit?: boolean;
  fetchImpl?: typeof fetch;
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
  const wgNamespaceNumber =
    typeof mwGet?.("wgNamespaceNumber") === "number" ? Number(mwGet("wgNamespaceNumber")) : undefined;
  const wgCanonicalNamespace =
    typeof mwGet?.("wgCanonicalNamespace") === "string" ? String(mwGet("wgCanonicalNamespace")) : undefined;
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
  const urlPage = parseMediaWikiPageFromUrl(`${pathname}${search}`, articlePathPrefix);
  const rawPage =
    urlPage && (!wgPageName || urlPage.toLowerCase() !== wgPageName.toLowerCase())
      ? urlPage
      : (wgPageName || urlPage);

  const isSpecial =
    rawPage?.startsWith("Special:") ||
    (wgNamespaceNumber !== undefined &&
      wgNamespaceNumber < 0 &&
      (!urlPage || urlPage.toLowerCase() === wgPageName?.toLowerCase())) ||
    (wgCanonicalNamespace === "Special" &&
      (!urlPage || urlPage.toLowerCase() === wgPageName?.toLowerCase()));

  const displayPage = rawPage;
  const activePage = isSpecial ? undefined : rawPage;

  const hostname = targetWin?.location?.hostname || "mediawiki";
  const siteName = wgSiteName || hostname;
  const detected = Boolean(mwGet || isMediaWikiMeta || editUriHref);

  return {
    detected,
    siteName,
    apiEndpoint,
    articlePathPrefix,
    activePage,
    displayPage,
    username: wgUserName || undefined,
    pathname
  };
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
  let prevActivePage = currentContext.activePage;
  const browserOrigin =
    win?.location?.origin && win.location.origin !== "null" ? win.location.origin : undefined;

  const driver =
    options.driver ??
    options.createDriver?.(currentContext) ??
    new MediaWikiDriver({
      endpoint: currentContext.apiEndpoint,
      isBrowser: true,
      browserOrigin,
      getActivePage: () => currentContext.activePage,
      allowPublicEdit: options.allowPublicEdit,
      fetchImpl: options.fetchImpl
    });

  const formatBadge = (ctx: MediaWikiUrlContext): string => {
    const label = ctx.displayPage ?? ctx.activePage;
    return label ? `${ctx.siteName} · ${label}` : ctx.siteName;
  };

  let host!: WebSchemanixHost;

  const syncContext = (): MediaWikiUrlContext => {
    currentContext = detectMediaWikiSite(win, doc);
    if (currentContext.activePage !== prevActivePage) {
      prevActivePage = currentContext.activePage;
      host?.vfs.cache.invalidatePath("/pages/active");
      host?.vfs.cache.invalidatePath("/pages");
    }
    return currentContext;
  };

  const refreshSiteContext = (): MediaWikiUrlContext => {
    const next = syncContext();
    host?.modal.setBadge(formatBadge(next));
    return next;
  };

  const mwContentHook = win?.mw?.hook?.("wikipage.content");
  const onWikiPageContent = (): void => {
    refreshSiteContext();
  };
  mwContentHook?.add?.(onWikiPageContent);

  host = createWebSchemanixHost({
    driver,
    hotkey: options.hotkey,
    trapKeyboardEvents: options.trapKeyboardEvents,
    windowObj: win,
    documentObj: doc,
    pickUploadFiles: options.pickUploadFiles,
    title: `Schemanix · ${currentContext.siteName}`,
    initialBadge: formatBadge(currentContext),
    adapter: {
      getBadge: () => formatBadge(currentContext),
      onBeforeOpen: () => {
        syncContext();
      },
      onUrlChange: () => {
        syncContext();
      },
      dispose: () => {
        mwContentHook?.remove?.(onWikiPageContent);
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
