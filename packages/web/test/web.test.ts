import { describe, expect, it } from "vitest";
import { SchemanixVFS } from "@schemanix/core";
import {
  BrowserLocalFsDriver,
  DEFAULT_TOGGLE_HOTKEY,
  createBrowserAidAuth,
  resolveWebConfig,
  type FileSystemDirectoryHandleLike,
  type FileSystemFileHandleLike,
  type FileSystemHandleLike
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
});
