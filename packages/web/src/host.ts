import { SchemanixVFS, type SchemanixDriver } from "@schemanix/core";
import { ShellSession, type KeyValuePersistence } from "@schemanix/shell";
import { BrowserLocalFsDriver } from "./local-fs-driver.js";
import { SchemanixModalHost } from "./modal.js";
import { XtermReadlineController } from "./readline.js";
import { SCHEMANIX_WEB_VERSION, resolveWebConfig } from "./index.js";

export interface WebSiteAdapter {
  title?: string;
  greeting?: string;
  getBadge?: () => string;
  onBeforeOpen?: () => void | Promise<void>;
  onUrlChange?: () => void;
  dispose?: () => void;
}

export interface WebSchemanixHostOptions {
  driver: SchemanixDriver;
  vfs?: SchemanixVFS;
  localDriver?: BrowserLocalFsDriver;
  mountRoot?: string;
  mountLocal?: boolean;
  hotkey?: string;
  trapKeyboardEvents?: boolean;
  title?: string;
  initialBadge?: string;
  greeting?: string;
  adapter?: WebSiteAdapter;
  windowObj?: Window;
  documentObj?: Document;
  pickUploadFiles?: () => Promise<Array<{ path: string; content: Uint8Array }>>;
}

export interface WebSchemanixHost {
  readonly version: string;
  readonly vfs: SchemanixVFS;
  readonly driver: SchemanixDriver;
  readonly localDriver: BrowserLocalFsDriver;
  readonly session: ShellSession;
  readonly readline: XtermReadlineController;
  readonly modal: SchemanixModalHost;
  refreshContext(): void;
  open(): Promise<void>;
  close(): void;
  toggle(): Promise<void>;
  dispose(): void;
}

/**
 * Instantiates a platform-independent browser Schemanix runtime (`SchemanixVFS` +
 * `BrowserLocalFsDriver` + `ShellSession` + `XtermReadlineController` + `SchemanixModalHost`)
 * for any `SchemanixDriver` and optional `WebSiteAdapter`.
 */
export function createWebSchemanixHost(options: WebSchemanixHostOptions): WebSchemanixHost {
  const cfg = resolveWebConfig({
    hotkey: options.hotkey,
    trapKeyboardEvents: options.trapKeyboardEvents,
    mountRoot: options.mountRoot,
    driver: options.driver
  });

  const rawUnsafeWin = (globalThis as unknown as { unsafeWindow?: Window }).unsafeWindow;
  const win =
    options.windowObj ??
    ((rawUnsafeWin ?? (typeof window !== "undefined" ? window : undefined)) as Window | undefined);
  const doc = options.documentObj ?? (typeof document !== "undefined" ? document : undefined);

  const localDriver = options.localDriver ?? new BrowserLocalFsDriver();
  const vfs = options.vfs ?? new SchemanixVFS();
  vfs.mount(cfg.mountRoot, options.driver);
  if (options.mountLocal !== false) {
    vfs.mount("/local", localDriver);
  }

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

  let readline!: XtermReadlineController;
  let modal!: SchemanixModalHost;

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
    openEditor: (filePath, initialContent, signal, editOpts) =>
      modal.openEditor(filePath, initialContent, signal, editOpts)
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

  readline = new XtermReadlineController({
    session,
    greeting:
      options.greeting ??
      options.adapter?.greeting ??
      `Schemanix VFS Shell v${SCHEMANIX_WEB_VERSION} (${cfg.hotkey} to toggle) — type 'help' for commands.`,
    onExitRequest: () => modal.close()
  });

  const refreshContext = (): void => {
    options.adapter?.onUrlChange?.();
    const badge = options.adapter?.getBadge?.();
    if (badge !== undefined) {
      modal.setBadge(badge);
    }
  };

  let homeInitialized = false;

  modal = new SchemanixModalHost({
    readline,
    hotkey: cfg.hotkey,
    trapKeyboardEvents: cfg.trapKeyboardEvents,
    title:
      options.title ??
      options.adapter?.title ??
      `Schemanix VFS Shell v${SCHEMANIX_WEB_VERSION}`,
    initialBadge: options.initialBadge ?? options.adapter?.getBadge?.() ?? "ready",
    onBeforeOpen: async () => {
      await options.adapter?.onBeforeOpen?.();
      const badge = options.adapter?.getBadge?.();
      if (badge !== undefined) {
        modal.setBadge(badge);
      }
      if (!homeInitialized) {
        homeInitialized = true;
        try {
          const home = await vfs.resolveHomeDirectory?.();
          if (home?.username) {
            session.setHomeUser(home.username);
          }
        } catch {
          // Keep default '/' when driver is anonymous or unauthenticated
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
  if (win && (options.adapter?.onUrlChange || options.adapter?.getBadge)) {
    const onUrlChange = (): void => {
      refreshContext();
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
    driver: options.driver,
    localDriver,
    session,
    readline,
    modal,
    refreshContext,
    open: () => modal.open(),
    close: () => modal.close(),
    toggle: () => modal.toggle(),
    dispose: () => {
      for (const fn of cleanups) fn();
      options.adapter?.dispose?.();
      modal.uninstall();
    }
  };
}
