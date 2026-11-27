import { FetchGraphQLTransport, SchemanixVFS, type GraphQLTransport } from "@schemanix/core";
import { AidDriver, type AidMutationEvent } from "@schemanix/driver-aid";
import { ShellSession, type KeyValuePersistence } from "@schemanix/shell";
import { BrowserAidAuth } from "aid-connector/browser-auth";
import { BrowserLocalFsDriver } from "./local-fs-driver.js";
import { SchemanixModalHost } from "./modal.js";
import { XtermReadlineController } from "./readline.js";
import { SCHEMANIX_WEB_VERSION, resolveWebConfig } from "./index.js";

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

export interface WebSchemanixAppOptions {
  hotkey?: string;
  trapKeyboardEvents?: boolean;
  endpoint?: string;
  bridge?: AidQolBridgeLike | null;
  getAuthToken?: () => Promise<string | null | undefined>;
  fetchImpl?: typeof fetch;
  windowObj?: Window & { __AID_QOL_BRIDGE__?: AidQolBridgeLike; __APOLLO_CLIENT__?: unknown };
  documentObj?: Document;
  pickUploadFiles?: () => Promise<Array<{ path: string; content: Uint8Array }>>;
}

export interface WebSchemanixApp {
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
 * Instantiates the full browser Schemanix runtime wired to AI Dungeon's GraphQL API,
 * `/local` BrowserLocalFsDriver, dynamic URL shortId binding, and AID-QoL-Tool bridge hooks.
 */
export function createWebSchemanixApp(options: WebSchemanixAppOptions = {}): WebSchemanixApp {
  const cfg = resolveWebConfig({
    hotkey: options.hotkey,
    trapKeyboardEvents: options.trapKeyboardEvents
  });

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
          fetchImpl: options.fetchImpl ?? (win?.fetch ? win.fetch.bind(win) : undefined),
          getAuthHeader
        });
        endpointTransports.set(activeEndpoint, inner);
      }
      return inner.request<T>(operationName, query, variables, signal);
    }
  };

  let readline!: XtermReadlineController;
  let modal!: SchemanixModalHost;

  const aidDriver = new AidDriver({
    transport,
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
        readline?.writeNotice(
          `\x1b[33m[!] Warning: AI Dungeon UI (${drawerState.surfaces.join(", ")}) is open for '${event.shortId}'. Close/reopen the drawer before saving in UI to avoid overwriting Schemanix edits.\x1b[0m`
        );
      } else if (currentContext.isPlayPage && !syncedApollo) {
        readline?.writeNotice(
          `\x1b[33m[i] Live adventure '${event.shortId}' updated via API; Apollo cache hook not exposed, refresh UI drawer if stale.\x1b[0m`
        );
      }
    }
  });

  const localDriver = new BrowserLocalFsDriver();
  const vfs = new SchemanixVFS();
  vfs.mount("/", aidDriver);
  vfs.mount("/local", localDriver);

  const memoryFallback = new Map<string, string>();
  const persistence: KeyValuePersistence = {
    getItem(key: string): string | null {
      try {
        const storage = win?.localStorage;
        if (storage) {
          const val = storage.getItem(key);
          if (val !== null) return val;
        }
      } catch {
        // Fall back cleanly if localStorage is restricted
      }
      return memoryFallback.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      memoryFallback.set(key, value);
      try {
        win?.localStorage?.setItem(key, value);
      } catch {
        // Ignore quota / security errors
      }
    },
    removeItem(key: string): void {
      memoryFallback.delete(key);
      try {
        win?.localStorage?.removeItem(key);
      } catch {
        // Ignore storage errors
      }
    }
  };

  const session = new ShellSession({
    vfs,
    color: true,
    persistence,
    onClear: () => readline.clearScreen(),
    onProgress: (ev) => {
      readline.writeNotice(`[${ev.operation}] ${ev.completed}/${ev.total} ${ev.currentPath}`);
    },
    onDownloadArchive: (payload) => {
      localDriver.triggerBrowserDownload(payload.filename, payload.content, payload.mimeType);
    },
    getTerminalSize: () => readline.getDimensions(),
    readPagerAction: (promptText, signal) => readline.readPagerKey(promptText, signal),
    confirm: (promptText, signal) => readline.confirmPrompt(promptText, signal),
    openEditor: (filePath, initialContent, signal, options) =>
      modal.openEditor(filePath, initialContent, signal, options)
  });

  const triggerUploadDialog = async (targetDir = "/local"): Promise<number> => {
    const destSubPath = targetDir.startsWith("/local/")
      ? targetDir.slice("/local".length)
      : targetDir === "/local"
        ? "/"
        : targetDir;

    if (options.pickUploadFiles) {
      const files = await options.pickUploadFiles();
      return localDriver.importFiles(files, destSubPath);
    }

    if (!doc) return 0;
    return new Promise<number>((resolve) => {
      const input = doc.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.style.display = "none";
      input.addEventListener("change", async () => {
        try {
          const picked = Array.from(input.files ?? []);
          const staged: Array<{ path: string; content: Uint8Array }> = [];
          for (const f of picked) {
            staged.push({ path: f.name, content: new Uint8Array(await f.arrayBuffer()) });
          }
          const count = await localDriver.importFiles(staged, destSubPath);
          resolve(count);
        } finally {
          input.remove();
        }
      });
      doc.body?.appendChild(input);
      input.click();
    });
  };

  session.registerCommand("upload", async (args, ctx) => {
    const dest = args[0] || "/local";
    const count = await triggerUploadDialog(dest);
    ctx.writeOut(`[+] Staged ${count} file${count === 1 ? "" : "s"} into /local.\n`);
    return 0;
  });

  session.registerCommand("mount-local", async (_args, ctx) => {
    try {
      const handle = await localDriver.pickDirectory();
      ctx.writeOut(`[+] Mounted host directory '${handle.name}' at /local.\n`);
      return 0;
    } catch (err) {
      ctx.writeErr(`mount-local: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  });

  const formatBadge = (ctx: AidUrlContext): string => {
    if (ctx.adventureShortId) return `active: ${ctx.adventureShortId}`;
    if (ctx.scenarioShortId) return `scenario: ${ctx.scenarioShortId}`;
    return "global";
  };

  readline = new XtermReadlineController({
    session,
    greeting: `Schemanix VFS Shell v${SCHEMANIX_WEB_VERSION} (${cfg.hotkey} to toggle) — type 'help' for commands.`,
    onExitRequest: () => modal.close()
  });

  let homeInitialized = false;
  const refreshActiveContext = (): AidUrlContext => {
    const next = getUrlContext();
    const changed = next.adventureShortId !== currentContext.adventureShortId;
    currentContext = next;
    aidDriver.setActiveAdventureShortId(next.adventureShortId);
    if (changed) {
      vfs.cache.invalidatePath("/home");
      vfs.cache.invalidatePath(`${session.env.HOME}/adventures/active`);
    }
    modal.setBadge(formatBadge(next));
    return next;
  };

  modal = new SchemanixModalHost({
    readline,
    hotkey: cfg.hotkey,
    trapKeyboardEvents: cfg.trapKeyboardEvents,
    title: `Schemanix VFS Shell v${SCHEMANIX_WEB_VERSION}`,
    initialBadge: formatBadge(currentContext),
    onBeforeOpen: async () => {
      refreshActiveContext();
      if (!homeInitialized) {
        homeInitialized = true;
        try {
          const home = await aidDriver.resolveHomeDirectory();
          session.setHomeUser(home.username);
        } catch {
          // Keep default cwd if user query fails before first auth
        }
        await session.loadStartupFiles();
      }
    },
    onMountLocalClick: async () => {
      try {
        const handle = await localDriver.pickDirectory();
        readline.writeNotice(`[+] Mounted '${handle.name}' at /local.`);
      } catch (err) {
        readline.writeNotice(
          `[!] mount-local: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },
    onUploadClick: async () => {
      const count = await triggerUploadDialog("/local");
      readline.writeNotice(`[+] Uploaded ${count} file(s) to /local.`);
    },
    onDropFiles: async (files) => {
      const count = await localDriver.importFiles(files, "/");
      readline.writeNotice(`[+] Dropped ${count} file(s) into /local.`);
    }
  });

  const cleanups: Array<() => void> = [];
  if (win) {
    const onUrlChange = (): void => {
      refreshActiveContext();
    };
    win.addEventListener("popstate", onUrlChange);
    cleanups.push(() => win.removeEventListener("popstate", onUrlChange));

    const hist = win.history;
    if (hist && typeof hist.pushState === "function" && typeof hist.replaceState === "function") {
      const origPush = hist.pushState.bind(hist);
      const origReplace = hist.replaceState.bind(hist);
      hist.pushState = (...args: Parameters<History["pushState"]>) => {
        origPush(...args);
        onUrlChange();
      };
      hist.replaceState = (...args: Parameters<History["replaceState"]>) => {
        origReplace(...args);
        onUrlChange();
      };
      cleanups.push(() => {
        hist.pushState = origPush;
        hist.replaceState = origReplace;
      });
    }
  }

  return {
    version: SCHEMANIX_WEB_VERSION,
    vfs,
    aidDriver,
    localDriver,
    session,
    readline,
    modal,
    getUrlContext,
    refreshActiveContext,
    open: () => modal.open(),
    close: () => modal.close(),
    toggle: () => modal.toggle(),
    dispose: () => {
      for (const fn of cleanups) fn();
      modal.uninstall();
    }
  };
}
