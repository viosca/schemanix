import {
  FetchGraphQLTransport,
  FetchHttpTransport,
  type GraphQLTransport,
  type HttpTransport,
  type SchemanixVFS
} from "@schemanix/core";
import { AidDriver, type AidMutationEvent } from "@schemanix/driver-aid";
import type { ShellSession } from "@schemanix/shell";
import { BrowserAidAuth, type BrowserAidAuthOptions } from "aid-connector/browser-auth";
import { createWebSchemanixHost, type WebSchemanixHost } from "./host.js";
import type { BrowserLocalFsDriver } from "./local-fs-driver.js";
import type { SchemanixModalHost } from "./modal.js";
import type { XtermReadlineController } from "./readline.js";

export interface AidUrlContext {
  adventureShortId?: string;
  scenarioShortId?: string;
  pathname: string;
  isPlayPage: boolean;
}

export interface AidOpenDrawerState {
  open: boolean;
  surfaces: string[];
}

export interface AidQolBridgeLike {
  version?: string;
  getToken?: () => Promise<string | null | undefined>;
  getActiveTokenSync?: () => string | null | undefined;
  getEndpoint?: () => string | undefined;
  getContextInfo?: () => {
    adventureId?: string | null;
    scenarioId?: string | null;
    pathname?: string;
  };
  getOpenEditorState?: () => AidOpenDrawerState;
  notifyMutation?: (info?: {
    shortId?: string;
    contentType?: string;
    kind?: string;
    operation?: string;
    path?: string;
  }) => AidOpenDrawerState;
}

export interface AidWebAppOptions {
  hotkey?: string;
  trapKeyboardEvents?: boolean;
  endpoint?: string;
  httpTransport?: HttpTransport;
  bridge?: AidQolBridgeLike | null;
  getAuthToken?: () => Promise<string | null | undefined>;
  fetchImpl?: typeof fetch;
  windowObj?: Window & { __AID_QOL_BRIDGE__?: AidQolBridgeLike; __APOLLO_CLIENT__?: unknown };
  documentObj?: Document;
  pickUploadFiles?: () => Promise<Array<{ path: string; content: Uint8Array }>>;
}

export interface AidWebApp {
  readonly version: string;
  readonly vfs: SchemanixVFS;
  readonly aidDriver: AidDriver;
  readonly localDriver: BrowserLocalFsDriver;
  readonly session: ShellSession;
  readonly readline: XtermReadlineController;
  readonly modal: SchemanixModalHost;
  getUrlContext(): AidUrlContext;
  refreshActiveContext(): AidUrlContext;
  open(): Promise<void>;
  close(): void;
  toggle(): Promise<void>;
  dispose(): void;
}

/**
 * Creates a browser-safe AI Dungeon token resolver backed by `aid-connector/browser-auth`.
 */
export function createBrowserAidAuth(options?: BrowserAidAuthOptions): BrowserAidAuth {
  return new BrowserAidAuth(options);
}

export { BrowserAidAuth, type BrowserAidAuthOptions };

export function parseAidUrlContext(urlOrPathname: string): AidUrlContext {
  let pathname = urlOrPathname || "/";
  try {
    if (pathname.startsWith("http://") || pathname.startsWith("https://")) {
      pathname = new URL(pathname).pathname;
    }
  } catch {
    // Keep raw path string if URL constructor fails
  }

  const advMatch = pathname.match(/\/(?:adventure|play)\/([a-zA-Z0-9_-]+)/);
  const scnMatch = pathname.match(/\/scenario\/([a-zA-Z0-9_-]+)/);

  return {
    adventureShortId: advMatch ? advMatch[1] : undefined,
    scenarioShortId: scnMatch ? scnMatch[1] : undefined,
    pathname,
    isPlayPage: pathname.includes("/play")
  };
}

export function detectOpenAidDrawers(
  doc?: Document,
  bridge?: AidQolBridgeLike | null
): AidOpenDrawerState {
  if (bridge?.getOpenEditorState) {
    try {
      return bridge.getOpenEditorState();
    } catch {
      // Fall back to direct DOM check
    }
  }

  const targetDoc = doc ?? (typeof document !== "undefined" ? document : undefined);
  if (!targetDoc) {
    return { open: false, surfaces: [] };
  }

  const surfaces: string[] = [];
  const dialogs = targetDoc.querySelectorAll(
    '[role="dialog"], [data-block-gameplay-undo-redo="story-card"]'
  );
  for (const el of Array.from(dialogs)) {
    if (el.id && el.id.startsWith("aid-qol-")) continue;
    if (el.getAttribute("data-schemanix-modal") === "true") continue;
    if (
      el.getAttribute("data-block-gameplay-undo-redo") === "story-card" ||
      el.querySelector("#scTitleLabel, #scEntryLabel, #scTypeLabel")
    ) {
      surfaces.push("Story Card Editor");
    } else if (el.querySelector('[aria-label*="Close context viewer" i], [aria-label="Section tabs" i]')) {
      surfaces.push("Context Viewer");
    }
  }

  if (targetDoc.querySelector('[aria-label="Game settings" i]')) {
    surfaces.push("Game Settings");
  }

  const unique = Array.from(new Set(surfaces));
  return { open: unique.length > 0, surfaces: unique };
}

export function trySyncApolloCache(win: unknown, _contentType: "adventure" | "scenario"): boolean {
  try {
    const client = (
      win as {
        __APOLLO_CLIENT__?: {
          refetchQueries?: (opts: { include: string }) => unknown;
        };
      } | null
    )?.__APOLLO_CLIENT__;

    if (client && typeof client.refetchQueries === "function") {
      client.refetchQueries({ include: "active" });
      return true;
    }
  } catch {
    // Non-fatal if Apollo global is unavailable or rejects refetch
  }
  return false;
}

/**
 * Instantiates the AI Dungeon browser Schemanix runtime on top of `createWebSchemanixHost`,
 * wiring AI Dungeon's GraphQL API, dynamic URL shortId binding, and AID-QoL-Tool bridge hooks.
 */
export function createAidWebApp(options: AidWebAppOptions = {}): AidWebApp {
  const rawUnsafeWin = (globalThis as unknown as { unsafeWindow?: Window }).unsafeWindow;
  const win =
    options.windowObj ??
    ((rawUnsafeWin ?? (typeof window !== "undefined" ? window : undefined)) as
      | (Window & { __AID_QOL_BRIDGE__?: AidQolBridgeLike; __APOLLO_CLIENT__?: unknown })
      | undefined);
  const doc = options.documentObj ?? (typeof document !== "undefined" ? document : undefined);

  const getBridge = (): AidQolBridgeLike | null => {
    if (options.bridge !== undefined) return options.bridge;
    return win?.__AID_QOL_BRIDGE__ ?? null;
  };

  const getUrlContext = (): AidUrlContext => {
    const bridgeCtx = getBridge()?.getContextInfo?.();
    if (bridgeCtx) {
      const fromPath = parseAidUrlContext(bridgeCtx.pathname || "/");
      return {
        adventureShortId: bridgeCtx.adventureId || fromPath.adventureShortId,
        scenarioShortId: bridgeCtx.scenarioId || fromPath.scenarioShortId,
        pathname: bridgeCtx.pathname || fromPath.pathname,
        isPlayPage: (bridgeCtx.pathname || fromPath.pathname).includes("/play")
      };
    }
    const rawPath = win?.location?.pathname || "/";
    return parseAidUrlContext(rawPath);
  };

  let currentContext = getUrlContext();
  const browserAuth = new BrowserAidAuth({
    endpoint: options.endpoint ?? getBridge()?.getEndpoint?.()
  });

  const getAuthHeader = async (): Promise<string> => {
    if (options.getAuthToken) {
      const customTok = (await options.getAuthToken())?.trim();
      if (customTok) return `firebase ${customTok}`;
    }
    const bridgeTok = (await getBridge()?.getToken?.())?.trim();
    if (bridgeTok) return `firebase ${bridgeTok}`;
    return (await browserAuth.getAuthHeader()) || "";
  };

  const endpointTransports = new Map<string, FetchGraphQLTransport>();
  const transport: GraphQLTransport = {
    request<T = unknown>(
      operationName: string,
      query: string,
      variables?: Record<string, unknown>,
      signal?: AbortSignal
    ): Promise<T> {
      const activeEndpoint =
        options.endpoint ?? getBridge()?.getEndpoint?.() ?? browserAuth.apiEndpoint;
      let inner = endpointTransports.get(activeEndpoint);
      if (!inner) {
        inner = new FetchGraphQLTransport({
          endpoint: activeEndpoint,
          operationNameHeader: "x-gql-operation-name",
          fetchImpl: options.fetchImpl ?? (win?.fetch ? win.fetch.bind(win) : undefined),
          getAuthHeader
        });
        endpointTransports.set(activeEndpoint, inner);
      }
      return inner.request<T>(operationName, query, variables, signal);
    }
  };

  const browserFetch = options.fetchImpl ?? (win?.fetch ? win.fetch.bind(win) : globalThis.fetch.bind(globalThis));
  const gmXhr = (globalThis as { GM_xmlhttpRequest?: (details: Record<string, unknown>) => void }).GM_xmlhttpRequest;
  const httpTransport: HttpTransport =
    options.httpTransport ??
    new FetchHttpTransport({
      fetchImpl: async (input, init) => {
        try {
          return await browserFetch(input, init);
        } catch (err) {
          if (typeof gmXhr !== "function" || (init?.signal?.aborted)) {
            throw err;
          }
          const targetUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          return new Promise<Response>((resolve, reject) => {
            gmXhr({
              method: init?.method ?? "GET",
              url: targetUrl,
              responseType: "arraybuffer",
              onload: (res: { status?: number; statusText?: string; response?: ArrayBuffer; responseHeaders?: string }) => {
                const headers = new Headers();
                for (const line of String(res.responseHeaders ?? "").split(/\r?\n/)) {
                  const idx = line.indexOf(":");
                  if (idx > 0) {
                    headers.append(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
                  }
                }
                resolve(
                  new Response(res.response ?? new ArrayBuffer(0), {
                    status: res.status ?? 200,
                    statusText: res.statusText ?? "OK",
                    headers
                  })
                );
              },
              onerror: () => reject(err),
              onabort: () => reject(new DOMException("Aborted", "AbortError"))
            });
          });
        }
      }
    });

  let host!: WebSchemanixHost;

  const aidDriver = new AidDriver({
    transport,
    httpTransport,
    getWebOrigin: () => {
      const origin = win?.location?.origin;
      return origin && origin !== "null" ? origin : undefined;
    },
    getActiveAdventureShortId: () => currentContext.adventureShortId,
    onMutation: (event: AidMutationEvent) => {
      const activeMatch =
        (event.contentType === "adventure" &&
          currentContext.adventureShortId &&
          event.shortId === currentContext.adventureShortId) ||
        (event.contentType === "scenario" &&
          currentContext.scenarioShortId &&
          event.shortId === currentContext.scenarioShortId);

      if (!activeMatch) return;

      const syncedApollo = trySyncApolloCache(win, event.contentType);
      const bridge = getBridge();
      const drawerState = bridge?.notifyMutation
        ? bridge.notifyMutation(event)
        : detectOpenAidDrawers(doc, bridge);

      if (drawerState.open) {
        host?.readline.writeNotice(
          `\x1b[33m[!] Warning: AI Dungeon UI (${drawerState.surfaces.join(", ")}) is open for '${event.shortId}'. Close/reopen the drawer before saving in UI to avoid overwriting Schemanix edits.\x1b[0m`
        );
      } else if (currentContext.isPlayPage && !syncedApollo) {
        host?.readline.writeNotice(
          `\x1b[33m[i] Live adventure '${event.shortId}' updated via API; Apollo cache hook not exposed, refresh UI drawer if stale.\x1b[0m`
        );
      }
    }
  });

  const formatBadge = (ctx: AidUrlContext): string => {
    if (ctx.adventureShortId) return `active: ${ctx.adventureShortId}`;
    if (ctx.scenarioShortId) return `scenario: ${ctx.scenarioShortId}`;
    return "global";
  };

  const syncContext = (): AidUrlContext => {
    const next = getUrlContext();
    const changed = next.adventureShortId !== currentContext.adventureShortId;
    currentContext = next;
    aidDriver.setActiveAdventureShortId(next.adventureShortId);
    if (changed && host) {
      host.vfs.cache.invalidatePath("/home");
      host.vfs.cache.invalidatePath(`${host.session.env.HOME}/adventures/active`);
    }
    return next;
  };

  host = createWebSchemanixHost({
    driver: aidDriver,
    hotkey: options.hotkey,
    trapKeyboardEvents: options.trapKeyboardEvents,
    windowObj: win,
    documentObj: doc,
    pickUploadFiles: options.pickUploadFiles,
    initialBadge: formatBadge(currentContext),
    adapter: {
      getBadge: () => formatBadge(currentContext),
      onBeforeOpen: () => {
        syncContext();
      },
      onUrlChange: () => {
        syncContext();
      }
    }
  });

  const refreshActiveContext = (): AidUrlContext => {
    const next = syncContext();
    host.modal.setBadge(formatBadge(next));
    return next;
  };

  return {
    version: host.version,
    vfs: host.vfs,
    aidDriver,
    localDriver: host.localDriver,
    session: host.session,
    readline: host.readline,
    modal: host.modal,
    getUrlContext,
    refreshActiveContext,
    open: () => host.open(),
    close: () => host.close(),
    toggle: () => host.toggle(),
    dispose: () => host.dispose()
  };
}
