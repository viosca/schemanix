import { describe, expect, it } from "vitest";
import { SchemanixVFS } from "@schemanix/core";
import { ShellSession } from "@schemanix/shell";
import * as SchemanixWebCore from "@schemanix/web";
import {
  BrowserLocalFsDriver,
  DEFAULT_TOGGLE_HOTKEY,
  SCHEMANIX_WEB_VERSION,
  XtermReadlineController,
  buildScopedSchemanixCss,
  computeUnifiedDiffLines,
  createWebSchemanixHost,
  matchesHotkey,
  resolveWebConfig,
  type FileSystemDirectoryHandleLike,
  type FileSystemFileHandleLike,
  type FileSystemHandleLike,
  type TerminalLike
} from "@schemanix/web";
import {
  createBrowserAidAuth,
  createAidWebApp,
  parseAidUrlContext
} from "@schemanix/web/aid";
import {
  createMediaWikiWebApp,
  detectMediaWikiSite,
  parseMediaWikiPageFromUrl
} from "@schemanix/web/mediawiki";

function createMockDirectoryHandle(
  name: string,
  files = new Map<string, string>(),
  dirs = new Map<string, FileSystemDirectoryHandleLike>()
): FileSystemDirectoryHandleLike {
  const handle: FileSystemDirectoryHandleLike = {
    kind: "directory",
    name,
    async getDirectoryHandle(childName, options) {
      let sub = dirs.get(childName);
      if (!sub) {
        if (!options?.create) {
          const err = new Error("Not found");
          err.name = "NotFoundError";
          throw err;
        }
        sub = createMockDirectoryHandle(childName);
        dirs.set(childName, sub);
      }
      return sub;
    },
    async getFileHandle(childName, options) {
      if (!files.has(childName)) {
        if (!options?.create) {
          const err = new Error("Not found");
          err.name = "NotFoundError";
          throw err;
        }
        files.set(childName, "");
      }
      const fileHandle: FileSystemFileHandleLike = {
        kind: "file",
        name: childName,
        async getFile() {
          const textVal = files.get(childName) ?? "";
          return {
            size: new TextEncoder().encode(textVal).byteLength,
            lastModified: 1_700_000_000_000,
            async text() {
              return textVal;
            },
            async arrayBuffer() {
              return new TextEncoder().encode(textVal).buffer;
            }
          };
        },
        async createWritable() {
          let buf = "";
          return {
            async write(data) {
              buf += typeof data === "string" ? data : new TextDecoder().decode(data);
            },
            async close() {
              files.set(childName, buf);
            }
          };
        }
      };
      return fileHandle;
    },
    async removeEntry(childName) {
      if (!files.delete(childName) && !dirs.delete(childName)) {
        const err = new Error("Not found");
        err.name = "NotFoundError";
        throw err;
      }
    },
    async *values(): AsyncIterable<FileSystemHandleLike> {
      for (const dir of dirs.values()) yield dir;
      for (const fileName of files.keys()) {
        yield await this.getFileHandle(fileName);
      }
    }
  };
  return handle;
}

describe("@schemanix/web", () => {
  it("exports default hotkey, keyboard-trap defaults, and BrowserAidAuth", () => {
    expect(SCHEMANIX_WEB_VERSION).toBe("0.6.3");
    expect(DEFAULT_TOGGLE_HOTKEY).toBe("Alt+Ctrl+`");
    const cfg = resolveWebConfig();
    expect(cfg.hotkey).toBe(DEFAULT_TOGGLE_HOTKEY);
    expect(cfg.trapKeyboardEvents).toBe(true);
    expect(cfg.mountRoot).toBe("/");

    const auth = createBrowserAidAuth();
    expect(auth.apiEndpoint).toBe("https://api.aidungeon.com/graphql");
  });

  it("supports staged uploads, downloads, and full VFS CRUD in BrowserLocalFsDriver", async () => {
    const downloads: Array<{ filename: string; content: string | Uint8Array; mimeType: string }> = [];
    const browserFs = new BrowserLocalFsDriver({
      onDownload: (filename, content, mimeType) => {
        downloads.push({ filename, content, mimeType });
      }
    });

    const vfs = new SchemanixVFS();
    vfs.mount("/local", browserFs);

    await vfs.mkdir("/local/cards");
    const imported = await browserFs.importFiles(
      [
        { path: "Aria.yaml", content: "title: Aria\n" },
        { path: "nested/Kael.yaml", content: "title: Kael\n" }
      ],
      "/cards"
    );
    expect(imported).toBe(2);
    expect(await vfs.readFile("/local/cards/Aria.yaml")).toBe("title: Aria\n");

    await vfs.rename("/local/cards/Aria.yaml", "/local/cards/Aria_Renamed.yaml");
    expect(await vfs.readFile("/local/cards/Aria_Renamed.yaml")).toBe("title: Aria\n");

    const archiveJson = await browserFs.exportJsonArchive("/cards");
    expect(JSON.parse(archiveJson)).toMatchObject({
      schemanixArchive: 1,
      files: expect.arrayContaining([
        { path: "Aria_Renamed.yaml", content: "title: Aria\n" },
        { path: "nested/Kael.yaml", content: "title: Kael\n" }
      ])
    });

    expect(browserFs.triggerBrowserDownload("cards.json", archiveJson)).toBe(true);
    expect(downloads).toHaveLength(1);
    expect(downloads[0].filename).toBe("cards.json");

    await vfs.unlink("/local/cards/Aria_Renamed.yaml");
    await vfs.unlink("/local/cards/nested/Kael.yaml");
    await vfs.rmdir("/local/cards/nested");
    await vfs.rmdir("/local/cards");
  });

  it("supports Web File System Access directory handles via pickDirectory", async () => {
    const mockHandle = createMockDirectoryHandle("picked-root", new Map([["README.md", "# Hello"]]));
    const browserFs = new BrowserLocalFsDriver();
    await browserFs.pickDirectory(async () => mockHandle);
    expect(browserFs.hasDirectoryHandle).toBe(true);

    expect(await browserFs.readFile("/README.md")).toBe("# Hello");
    await browserFs.writeFile("/sub/card.yaml", "title: Picked\n");
    expect(await browserFs.readFile("/sub/card.yaml")).toBe("title: Picked\n");

    const subEntries = await browserFs.readdir("/sub");
    expect(subEntries.map((e) => e.name)).toEqual(["card.yaml"]);

    await browserFs.unlink("/sub/card.yaml");
    await browserFs.rmdir("/sub");
  });

  it("scopes all Xterm CSS rules, includes 8-way resize CSS, matches Alt+Ctrl+` hotkey, and parses AID URLs", () => {
    const css = buildScopedSchemanixCss();
    expect(css).toContain(".schemanix-modal-root .xterm {");
    expect(css).not.toMatch(/^\s*\.xterm\s*\{/m);
    expect(css).toContain("border-radius: 5px;");
    for (const dir of ["n", "s", "e", "w", "nw", "ne", "sw", "se"]) {
      expect(css).toContain(`.schemanix-modal-root .schemanix-resize-${dir}`);
    }

    expect(
      matchesHotkey(
        { key: "`", code: "Backquote", altKey: true, ctrlKey: true, shiftKey: false, metaKey: false },
        DEFAULT_TOGGLE_HOTKEY
      )
    ).toBe(true);
    expect(
      matchesHotkey(
        { key: "Dead", code: "Backquote", altKey: true, ctrlKey: true, shiftKey: false, metaKey: false },
        DEFAULT_TOGGLE_HOTKEY
      )
    ).toBe(true);
    expect(
      matchesHotkey(
        { key: "`", code: "Backquote", altKey: false, ctrlKey: true, shiftKey: false, metaKey: false },
        DEFAULT_TOGGLE_HOTKEY
      )
    ).toBe(false);

    expect(parseAidUrlContext("https://play.aidungeon.com/adventure/ADV123/play")).toMatchObject({
      adventureShortId: "ADV123",
      isPlayPage: true
    });
    expect(parseAidUrlContext("/scenario/SCN999")).toMatchObject({
      scenarioShortId: "SCN999",
      isPlayPage: false
    });
  });

  it("supports cursor editing, history, Tab completion, Ctrl+C, and confirm in XtermReadlineController", async () => {
    const local = new BrowserLocalFsDriver();
    await local.writeFile("/cards/Molly.yaml", "title: Molly\n");
    const vfs = new SchemanixVFS();
    vfs.mount("/", local);
    const session = new ShellSession({ vfs, color: false });

    let dataListener: ((data: string) => unknown) | undefined;
    let output = "";
    const term: TerminalLike = {
      write: (chunk) => {
        output += chunk;
      },
      onData: (cb) => {
        dataListener = cb;
        return { dispose: () => {} };
      }
    };

    const readline = new XtermReadlineController({ session, greeting: "Ready" });
    readline.attachTerminal(term, true);
    expect(output).toContain("Ready");

    // History, cursor move + insertion + backspace
    await readline.handleInput("ech ");
    await readline.handleInput("\x1b[D"); // Left before space
    await readline.handleInput("o"); // 'echo '
    await readline.handleInput("\x05"); // End
    await readline.handleInput("hi\r");
    expect(output).toContain("hi\r\n");

    // Tab completion on /cards/M -> /cards/Molly.yaml
    await readline.handleInput("cat /cards/M\t");
    expect(readline.buffer).toBe("cat /cards/Molly.yaml ");
    await readline.handleInput("\x03"); // Ctrl+C resets idle buffer
    expect(readline.buffer).toBe("");

    // Up arrow recalls previous command
    await readline.handleInput("\x1b[A");
    expect(readline.buffer).toBe("echo hi");
    await readline.handleInput("\x15"); // Ctrl+U clears buffer

    // Confirm prompt
    const confirmPromise = readline.confirmPrompt("Delete card? [y/N] ");
    dataListener?.("y\r");
    expect(await confirmPromise).toBe(true);
  });

  it("binds /adventures/active from URL/bridge, syncs Apollo cache, and warns when AID drawers are open", async () => {
    const refetched: unknown[] = [];
    const bridgeNotified: unknown[] = [];
    let currentPath = "/adventure/ADV_A/play";
    let termOutput = "";

    const advRecords: Record<string, any> = {
      ADV_A: {
        id: "1",
        shortId: "ADV_A",
        title: "Alpha",
        memory: "Alpha memory",
        storyCards: [{ id: "c1", title: "Hero", type: "Person", keys: "hero", value: "Brave" }]
      },
      ADV_B: {
        id: "2",
        shortId: "ADV_B",
        title: "Beta",
        memory: "Beta memory",
        storyCards: []
      }
    };

    const mockFetch: typeof fetch = async (_url, init) => {
      const payload = JSON.parse(String(init?.body || "{}"));
      const op = payload.operationName;
      if (op === "UserContextGetUser") {
        return new Response(JSON.stringify({ data: { user: { id: "u1", username: "viosca" } } }), { status: 200 });
      }
      if (op === "SearchMyContent") {
        return new Response(
          JSON.stringify({
            data: { search: { items: Object.values(advRecords) } }
          }),
          { status: 200 }
        );
      }
      if (op === "GetGameplayAdventure") {
        return new Response(
          JSON.stringify({ data: { adventure: advRecords[payload.variables.shortId] ?? null } }),
          { status: 200 }
        );
      }
      if (op === "CreateStoryCard") {
        const card = { ...payload.variables.input };
        advRecords[payload.variables.input.shortId].storyCards.push(card);
        return new Response(
          JSON.stringify({ data: { createStoryCard: { code: "SUCCESS", success: true, storyCard: card } } }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    };

    const fakeWindow = {
      location: { get pathname() { return currentPath; } },
      addEventListener: () => {},
      removeEventListener: () => {},
      history: {
        pushState: (_s: unknown, _t: string, url?: string) => {
          if (url) currentPath = url;
        },
        replaceState: () => {}
      },
      __APOLLO_CLIENT__: {
        refetchQueries: (opts: unknown) => refetched.push(opts)
      }
    } as unknown as Parameters<typeof createAidWebApp>[0]["windowObj"];

    const app = createAidWebApp({
      endpoint: "https://mock.aid/graphql",
      fetchImpl: mockFetch,
      windowObj: fakeWindow,
      bridge: {
        getToken: async () => "test-jwt-token",
        getOpenEditorState: () => ({ open: true, surfaces: ["Story Card Editor"] }),
        notifyMutation: (info) => {
          bridgeNotified.push(info);
          return { open: true, surfaces: ["Story Card Editor"] };
        }
      }
    });

    app.readline.attachTerminal(
      {
        write: (d) => {
          termOutput += d;
        },
        onData: () => ({ dispose: () => {} })
      },
      false
    );

    expect(app.version).toBe("0.6.3");
    expect(await app.vfs.readlink("/home/viosca/adventures/active")).toBe("/home/viosca/adventures/Alpha");

    // Mutate active adventure -> triggers Apollo refetch, bridge notice, and terminal warning
    await app.vfs.writeFile(
      "/home/viosca/adventures/active/storyCards/NewCard",
      JSON.stringify({ title: "NewCard", value: "Hi" })
    );
    expect(refetched).toHaveLength(1);
    expect(bridgeNotified).toHaveLength(1);
    expect(termOutput).toContain("Story Card Editor");

    // SPA navigation rebinds /home/viosca/adventures/active dynamically
    fakeWindow!.history.pushState({}, "", "/adventure/ADV_B/play");
    expect(await app.vfs.readlink("/home/viosca/adventures/active")).toBe("/home/viosca/adventures/Beta");

    // Navigating away from an adventure removes /home/viosca/adventures/active
    fakeWindow!.history.pushState({}, "", "/my-stuff");
    await expect(app.vfs.readlink("/home/viosca/adventures/active")).rejects.toMatchObject({
      code: "ENOENT"
    });

    // Test interactive `more` pager keystroke in XtermReadlineController (including 'y' JSON/YAML toggle)
    const pagerPromise = app.readline.readPagerKey("-- More (50%) --");
    await app.readline.handleInput("y");
    expect(await pagerPromise).toBe("toggle-yaml");

    const pagerQuit = app.readline.readPagerKey("-- More (50%) --");
    await app.readline.handleInput("q");
    expect(await pagerQuit).toBe("quit");

    // Startup RC mounts (/etc/bashrc, ~/.bashrc) loaded cleanly for user home
    app.session.setHomeUser("viosca");
    expect((await app.session.execute("ls /etc")).stdout).toContain("bashrc");
    expect((await app.session.execute("ls -la ~")).stdout).toContain(".bashrc");
    await app.session.loadStartupFiles();
    expect(app.session.aliases.get("ll")).toBe("ls -l");

    app.dispose();
  });

  it("streams more/less live during input and supports GNU Emacs Ctrl+P/Ctrl+N/Ctrl+R/kill/yank bindings", async () => {
    const local = new BrowserLocalFsDriver();
    const linesText = Array.from({ length: 14 }, (_, idx) => `item-${idx + 1}`).join("\n") + "\n";
    await local.writeFile("/long.txt", linesText);
    const vfs = new SchemanixVFS();
    vfs.mount("/", local);
    const termWrites: string[] = [];
    let output = "";
    const term: TerminalLike = {
      cols: 80,
      rows: 7, // pageSize = 5
      write: (chunk) => {
        termWrites.push(chunk);
        output += chunk;
      },
      onData: () => ({ dispose: () => {} })
    };

    let readline!: XtermReadlineController;
    const session = new ShellSession({
      vfs,
      color: false,
      getTerminalSize: () => readline.getDimensions(),
      readPagerAction: (prompt, signal) => readline.readPagerKey(prompt, signal)
    });
    readline = new XtermReadlineController({ session });
    readline.attachTerminal(term, false);

    // 1. Live streaming pager: page 1 appears BEFORE Enter/Space, without post-finish duplicate
    const runMore = readline.handleInput("cat /long.txt | more\r");
    await new Promise((r) => setTimeout(r, 15));
    expect(output).toContain("item-1\r\n");
    expect(output).toContain("item-5\r\n");
    expect(output).toContain("-- More (");
    expect(output).not.toContain("item-6\r\n");

    await readline.handleInput("\r"); // Enter -> 1 line
    await new Promise((r) => setTimeout(r, 15));
    expect(output).toContain("item-6\r\n");
    expect(output).not.toContain("item-7\r\n");

    await readline.handleInput(" "); // Space -> next page (7..11)
    await new Promise((r) => setTimeout(r, 15));
    expect(output).toContain("item-11\r\n");

    await readline.handleInput("q"); // Quit cleanly
    await runMore;
    expect(output.match(/item-1\r\n/g)?.length).toBe(1);

    // 2. Emacs keybindings: Ctrl+P, Ctrl+N, Alt+B, Alt+F, Ctrl+K, Ctrl+Y, Ctrl+T, Ctrl+D, Ctrl+R
    await readline.handleInput("echo alpha beta\r");
    await readline.handleInput("echo gamma delta\r");

    // Ctrl+P twice -> "echo alpha beta", Ctrl+N once -> "echo gamma delta"
    await readline.handleInput("\x10");
    expect(readline.buffer).toBe("echo gamma delta");
    await readline.handleInput("\x10");
    expect(readline.buffer).toBe("echo alpha beta");
    await readline.handleInput("\x0e");
    expect(readline.buffer).toBe("echo gamma delta");

    // Alt+B moves back a word, Ctrl+K kills to EOL, Ctrl+A moves to start, Ctrl+Y yanks
    await readline.handleInput("\x1bb"); // before "delta"
    expect(readline.cursorPosition).toBe(11);
    await readline.handleInput("\x0b"); // kill "delta"
    expect(readline.buffer).toBe("echo gamma ");
    await readline.handleInput("\x19"); // Ctrl+Y yank "delta"
    expect(readline.buffer).toBe("echo gamma delta");
    await readline.handleInput("\x15"); // clear line

    // Ctrl+T transpose & Ctrl+D forward delete
    await readline.handleInput("ab");
    await readline.handleInput("\x14"); // "ba"
    expect(readline.buffer).toBe("ba");
    await readline.handleInput("\x01\x04"); // Home + Ctrl+D deletes 'b' -> "a"
    expect(readline.buffer).toBe("a");
    await readline.handleInput("\x0b"); // Ctrl+K kills from cursor at start -> ""

    // Ctrl+R reverse-i-search + Ctrl+G cancel + Ctrl+R + Enter execute
    await readline.handleInput("draftcmd");
    await readline.handleInput("\x12alp");
    expect(output).toContain("(reverse-i-search)`alp': echo alpha beta");
    await readline.handleInput("\x07"); // Ctrl+G restores "draftcmd"
    expect(readline.buffer).toBe("draftcmd");
    await readline.handleInput("\x15");

    await readline.handleInput("\x12alpha\x05"); // Ctrl+R "alpha" then Ctrl+E accepts & puts cursor at end
    expect(readline.buffer).toBe("echo alpha beta");
    await readline.handleInput("!\r");
    expect(output).toContain("alpha beta!\r\n");
  });

  it("supports pager /pattern regex search (n/N/Esc) in XtermReadlineController and Alt+D unified diff lines", async () => {
    const local = new BrowserLocalFsDriver();
    const linesText = Array.from({ length: 12 }, (_, idx) =>
      idx === 2 || idx === 9 ? `match-${idx + 1} dragon` : `plain-${idx + 1}`
    ).join("\n") + "\n";
    await local.writeFile("/story.txt", linesText);
    const vfs = new SchemanixVFS();
    vfs.mount("/", local);

    let output = "";
    const term: TerminalLike = {
      cols: 80,
      rows: 7, // pageSize = 5
      write: (chunk) => {
        output += chunk;
      },
      onData: () => ({ dispose: () => {} })
    };

    let readline!: XtermReadlineController;
    const session = new ShellSession({
      vfs,
      color: true,
      getTerminalSize: () => readline.getDimensions(),
      readPagerAction: (prompt, signal) => readline.readPagerKey(prompt, signal)
    });
    readline = new XtermReadlineController({ session });
    readline.attachTerminal(term, false);

    // Interactive pager /pattern search, Esc cancel, /dragon Enter, n next-match, N prev-match, q quit
    const runLess = readline.handleInput("less /story.txt\r");
    await new Promise((r) => setTimeout(r, 15));
    expect(output).toContain("plain-1");

    // Start search, type "bog", then cancel with Escape (stays at pager prompt)
    await readline.handleInput("/");
    await readline.handleInput("bog\x1b");
    expect(output).toContain("/bog");

    // Real search /dragon<Enter> -> jumps & highlights match 1/2, n -> 2/2, N -> 1/2, q -> quits
    await readline.handleInput("/dragon\r");
    await new Promise((r) => setTimeout(r, 15));
    expect(output).toContain("\x1b[1;30;43mdragon\x1b[0m");
    expect(output).toContain("[1/2]");

    await readline.handleInput("n");
    await new Promise((r) => setTimeout(r, 15));
    expect(output).toContain("match-10");
    expect(output).toContain("[2/2]");

    await readline.handleInput("N");
    await new Promise((r) => setTimeout(r, 15));
    expect(output).toContain("match-3");

    await readline.handleInput("q");
    await runLess;

    // Alt+D pre-save unified diff line generator & scoped diff CSS
    const noChange = computeUnifiedDiffLines("title: Molly\n", "title: Molly\n", "Molly [YAML]");
    expect(noChange.some((l) => l.kind === "empty" && l.text === "(No changes)")).toBe(true);

    const diffLines = computeUnifiedDiffLines(
      "title: Molly\nkeys: old\n",
      "title: Molly\nkeys: new\npinned: true\n",
      "Molly [YAML]"
    );
    expect(diffLines.some((l) => l.kind === "del" && l.text === "-keys: old")).toBe(true);
    expect(diffLines.some((l) => l.kind === "add" && l.text === "+keys: new")).toBe(true);
    expect(diffLines.some((l) => l.kind === "add" && l.text === "+pinned: true")).toBe(true);

    const css = buildScopedSchemanixCss();
    expect(css).toContain(".schemanix-modal-root .schemanix-editor-diff");
    expect(css).toContain(".schemanix-modal-root .schemanix-diff-add");
  });

  it("keeps @schemanix/web core decoupled from AI Dungeon and supports generic host + MediaWiki adapter", async () => {
    expect("createAidWebApp" in SchemanixWebCore).toBe(false);
    expect("createBrowserAidAuth" in SchemanixWebCore).toBe(false);
    expect("parseAidUrlContext" in SchemanixWebCore).toBe(false);

    // Generic host mounts any driver cleanly (including anonymous resolveHomeDirectory -> null)
    const genericDriver = new BrowserLocalFsDriver();
    await genericDriver.writeFile("/welcome.txt", "hello-multi-site\n");
    const host = createWebSchemanixHost({
      driver: genericDriver,
      initialBadge: "custom-site"
    });
    expect((await host.session.execute("cat /welcome.txt")).stdout).toBe("hello-multi-site\n");
    host.dispose();

    // MediaWiki URL parsing & site adapter detection
    expect(parseMediaWikiPageFromUrl("https://en.wikipedia.org/wiki/Alan_Turing")).toBe("Alan Turing");
    expect(parseMediaWikiPageFromUrl("/w/index.php?title=Ada_Lovelace&action=edit")).toBe("Ada Lovelace");

    const fakeDoc = {
      querySelector: (selector: string) => {
        if (selector === 'meta[name="generator"]') {
          return { getAttribute: () => "MediaWiki 1.43.0" };
        }
        if (selector === 'link[rel="EditURI"]') {
          return { getAttribute: () => "https://coppermind.net/api.php?action=rsd" };
        }
        return null;
      }
    } as unknown as Document;

    const metaDetected = detectMediaWikiSite(
      {
        location: { origin: "https://coppermind.net", hostname: "coppermind.net", pathname: "/wiki/Roshar", search: "" }
      } as unknown as Parameters<typeof detectMediaWikiSite>[0],
      fakeDoc
    );
    expect(metaDetected).toMatchObject({
      detected: true,
      siteName: "coppermind.net",
      apiEndpoint: "https://coppermind.net/api.php",
      activePage: "Roshar"
    });

    const hookCallbacks: Array<() => void> = [];
    const fakeLocation = {
      origin: "https://en.wikipedia.org",
      hostname: "en.wikipedia.org",
      pathname: "/wiki/Alan_Turing",
      search: ""
    };

    const fakeWikiWindow = {
      location: fakeLocation,
      mw: {
        config: {
          get: (key: string) =>
            ({
              wgSiteName: "Wikipedia",
              wgScriptPath: "/w",
              wgArticlePath: "/wiki/$1",
              wgPageName: "Alan_Turing",
              wgNamespaceNumber: 0,
              wgCanonicalNamespace: ""
            })[key]
        },
        hook: () => ({
          add: (fn: () => void) => {
            hookCallbacks.push(fn);
          },
          remove: (fn: () => void) => {
            const idx = hookCallbacks.indexOf(fn);
            if (idx !== -1) hookCallbacks.splice(idx, 1);
          }
        })
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      history: {
        pushState: (_data: unknown, _unused: string, url?: string | URL | null) => {
          if (typeof url === "string") {
            fakeLocation.pathname = url;
          }
        },
        replaceState: () => {}
      }
    } as unknown as Parameters<typeof createMediaWikiWebApp>[0]["windowObj"];

    const detected = detectMediaWikiSite(fakeWikiWindow);
    expect(detected).toMatchObject({
      detected: true,
      siteName: "Wikipedia",
      apiEndpoint: "https://en.wikipedia.org/w/api.php",
      activePage: "Alan Turing",
      displayPage: "Alan Turing"
    });

    const wikiApp = createMediaWikiWebApp({
      windowObj: fakeWikiWindow,
      fetchImpl: async (input) => {
        const u = new URL(String(input));
        if (u.searchParams.get("meta") === "siteinfo") {
          return new Response(
            JSON.stringify({
              query: {
                general: { sitename: "Wikipedia", dbname: "enwiki", lang: "en", articlepath: "/wiki/$1" },
                namespaces: {
                  "0": { id: 0, name: "", content: true, subpages: false },
                  "1": { id: 1, name: "Talk", canonical: "Talk", content: false, subpages: true }
                }
              }
            }),
            { status: 200 }
          );
        }
        if (u.searchParams.get("meta") === "userinfo") {
          return new Response(
            JSON.stringify({ query: { userinfo: { id: 0, name: "127.0.0.1", anon: true } } }),
            { status: 200 }
          );
        }
        const title = u.searchParams.get("titles");
        if (title === "Alan Turing") {
          return new Response(
            JSON.stringify({
              query: { pages: [{ pageid: 1208, ns: 0, title: "Alan Turing", extract: "Alan Turing summary." }] }
            }),
            { status: 200 }
          );
        }
        if (title === "Ada Lovelace") {
          return new Response(
            JSON.stringify({
              query: { pages: [{ pageid: 974, ns: 0, title: "Ada Lovelace", extract: "Ada Lovelace summary." }] }
            }),
            { status: 200 }
          );
        }
        if (title === "Talk:Alan Turing") {
          return new Response(
            JSON.stringify({
              query: { pages: [{ pageid: 1209, ns: 1, title: "Talk:Alan Turing", extract: "Talk page summary." }] }
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ query: { pages: [{ title, missing: true }] } }), { status: 200 });
      }
    });

    expect((await wikiApp.session.execute("json -r .sitename /site")).stdout.trim()).toBe("Wikipedia");
    expect((await wikiApp.session.execute("cat /pages/active/summary")).stdout.trim()).toBe("Alan Turing summary.");

    // SPA navigation via history.pushState updates /pages/active and invalidates cache
    fakeWikiWindow.history.pushState({}, "", "/wiki/Ada_Lovelace");
    expect(await wikiApp.vfs.readlink("/pages/active")).toBe("/pages/Ada Lovelace");
    expect((await wikiApp.session.execute("cat /pages/active/summary")).stdout.trim()).toBe("Ada Lovelace summary.");

    // Non-mainspace Talk page binds /pages/active to /namespaces/Talk/<Title>
    fakeLocation.pathname = "/wiki/Talk:Alan_Turing";
    hookCallbacks.forEach((fn) => fn());
    expect(await wikiApp.vfs.readlink("/pages/active")).toBe("/namespaces/Talk/Alan Turing");
    expect(wikiApp.getSiteContext().displayPage).toBe("Talk:Alan Turing");

    // Special:Search keeps displayPage for modal badge while clearing /pages/active
    fakeLocation.pathname = "/wiki/Special:Search";
    const specialCtx = wikiApp.refreshSiteContext();
    expect(specialCtx.displayPage).toBe("Special:Search");
    expect(specialCtx.activePage).toBeUndefined();

    wikiApp.dispose();
  });
});
