import { describe, expect, it } from "vitest";
import { SchemanixVFS } from "@schemanix/core";
import { ShellSession } from "@schemanix/shell";
import {
  BrowserLocalFsDriver,
  DEFAULT_TOGGLE_HOTKEY,
  XtermReadlineController,
  buildScopedSchemanixCss,
  createBrowserAidAuth,
  createWebSchemanixApp,
  matchesHotkey,
  parseAidUrlContext,
  resolveWebConfig,
  type FileSystemDirectoryHandleLike,
  type FileSystemFileHandleLike,
  type FileSystemHandleLike,
  type TerminalLike
} from "@schemanix/web";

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

  it("scopes all Xterm CSS rules, matches Alt+Ctrl+` hotkey, and parses AID URLs", () => {
    const css = buildScopedSchemanixCss();
    expect(css).toContain(".schemanix-modal-root .xterm {");
    expect(css).not.toMatch(/^\s*\.xterm\s*\{/m);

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
    } as unknown as Parameters<typeof createWebSchemanixApp>[0]["windowObj"];

    const app = createWebSchemanixApp({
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

    expect(await app.vfs.readlink("/home/viosca/adventures/active")).toBe("/home/viosca/adventures/Alpha");

    // Mutate active adventure -> triggers Apollo refetch, bridge notice, and terminal warning
    await app.vfs.writeFile("/home/viosca/adventures/active/cards/NewCard.yaml", "Title: NewCard\nEntry: Hi");
    expect(refetched).toHaveLength(1);
    expect(bridgeNotified).toHaveLength(1);
    expect(termOutput).toContain("Story Card Editor");

    // SPA navigation rebinds /home/viosca/adventures/active dynamically
    fakeWindow!.history.pushState({}, "", "/adventure/ADV_B/play");
    expect(await app.vfs.readlink("/home/viosca/adventures/active")).toBe("/home/viosca/adventures/Beta");

    // Test interactive `more` pager keystroke in XtermReadlineController
    const pagerPromise = app.readline.readPagerKey("-- More (50%) --");
    await app.readline.handleInput("q");
    expect(await pagerPromise).toBe("quit");

    app.dispose();
  });
});
