import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SchemanixVFS, VFSError } from "@schemanix/core";
import {
  InMemoryLocalFsDriver,
  MCP_SERVER_VERSION,
  ReadOnlyDriverWrapper
} from "@schemanix/mcp";
import { ShellSession } from "@schemanix/shell";

describe("@schemanix/mcp Milestone 1.1", () => {
  it("supports full POSIX CRUD, symlinks, JSON-tree traversal, and quota bounds in InMemoryLocalFsDriver", async () => {
    expect(MCP_SERVER_VERSION).toBe("0.6.1");

    const local = new InMemoryLocalFsDriver({ maxBytes: 128 });
    const vfs = new SchemanixVFS();
    vfs.mount("/local", local);
    const session = new ShellSession({ vfs, color: false });

    // 1. Directory & file CRUD + binary read/write
    await local.mkdir("/notes");
    await local.writeFile("/notes/hello.txt", "hello world\n");
    expect(await local.readFile("/notes/hello.txt", "utf-8")).toBe("hello world\n");
    const bin = await local.readFile("/notes/hello.txt", "binary");
    expect(bin).toBeInstanceOf(Uint8Array);
    expect((bin as Uint8Array).byteLength).toBe(12);

    // 2. Symlink + lstat + readlink
    await local.symlink("/notes/hello.txt", "/notes/hello-link.txt");
    const linkLstat = await local.lstat("/notes/hello-link.txt");
    expect(linkLstat.type).toBe("symlink");
    expect(linkLstat.modeTag).toBe("l:lnk");
    expect(await local.readlink("/notes/hello-link.txt")).toBe("/notes/hello.txt");
    expect(await local.readFile("/notes/hello-link.txt", "utf-8")).toBe("hello world\n");

    // 3. Rename directory subtree
    await local.rename("/notes", "/archive");
    expect(await local.readFile("/archive/hello.txt", "utf-8")).toBe("hello world\n");
    const archiveEntries = await local.readdir("/archive");
    expect(archiveEntries.map((e) => e.name)).toEqual(["hello-link.txt", "hello.txt"]);

    // 4. .json j:rw JSON-tree traversal and in-place scalar mutation via ShellSession
    const writeJsonRes = await session.execute(
      `echo '{"name":"Alan","born":1912}' > /local/turing.json`
    );
    expect(writeJsonRes.exitCode).toBe(0);
    expect((await vfs.stat("/local/turing.json")).modeTag).toBe("j:rw");
    expect((await session.execute("cat /local/turing.json/name")).stdout.trim()).toBe("Alan");

    const mutateRes = await session.execute(
      `json -i -s .role='"mathematician"' /local/turing.json`
    );
    expect(mutateRes.exitCode).toBe(0);
    expect((await session.execute("cat /local/turing.json/role")).stdout.trim()).toBe(
      "mathematician"
    );

    // 5. Quota enforcement (E2BIG) preserves existing content & usedBytes
    const usedBeforeOverflow = local.usedBytes;
    const prevJson = await local.readFile("/turing.json", "utf-8");
    await expect(
      local.writeFile("/turing.json", "x".repeat(200))
    ).rejects.toMatchObject({ code: "E2BIG" });
    expect(local.usedBytes).toBe(usedBeforeOverflow);
    expect(await local.readFile("/turing.json", "utf-8")).toBe(prevJson);

    // 6. rmdir rejects non-empty directory with EEXIST, succeeds after unlink
    await expect(local.rmdir("/archive")).rejects.toMatchObject({ code: "EEXIST" });
    await local.unlink("/archive/hello-link.txt");
    await local.unlink("/archive/hello.txt");
    await local.rmdir("/archive");
    expect(local.usedBytes).toBeLessThan(usedBeforeOverflow);

    local.clear();
    expect(local.usedBytes).toBe(0);
    expect(await local.readdir("/")).toEqual([]);
  });

  it("enforces EROFS in InMemoryLocalFsDriver(readOnly: true) and ReadOnlyDriverWrapper", async () => {
    const roMem = new InMemoryLocalFsDriver({ readOnly: true });
    await expect(roMem.writeFile("/x.txt", "nope")).rejects.toMatchObject({ code: "EROFS" });

    const inner = new InMemoryLocalFsDriver();
    await inner.mkdir("/docs");
    await inner.writeFile("/docs/readme.md", "# Readonly\n");
    await inner.writeFile("/turing.json", '{"name":"Alan","born":1912}\n');
    await inner.symlink("/docs/readme.md", "/readme-link.md");

    const wrapped = new ReadOnlyDriverWrapper(inner);
    expect(wrapped.capabilities.readOnly).toBe(true);

    const vfs = new SchemanixVFS();
    vfs.mount("/", wrapped);
    const session = new ShellSession({ vfs, color: false });

    // Reads & modeTag downgrades succeed
    expect((await wrapped.stat("/turing.json")).modeTag).toBe("j:ro");
    expect((await wrapped.stat("/docs/readme.md")).modeTag).toBe("f:ro");
    const entries = await wrapped.readdir("/");
    expect(entries.find((e) => e.name === "turing.json")?.modeTag).toBe("j:ro");
    expect(await wrapped.readlink("/readme-link.md")).toBe("/docs/readme.md");

    const catRes = await session.execute("cat /turing.json/name");
    expect(catRes.exitCode).toBe(0);
    expect(catRes.stdout.trim()).toBe("Alan");

    // All mutating syscalls & JSON-tree scalar writes fail with EROFS
    await expect(wrapped.writeFile("/docs/new.md", "hi")).rejects.toMatchObject({ code: "EROFS" });
    await expect(wrapped.rename("/docs/readme.md", "/docs/renamed.md")).rejects.toMatchObject({
      code: "EROFS"
    });
    await expect(wrapped.unlink("/docs/readme.md")).rejects.toMatchObject({ code: "EROFS" });
    await expect(wrapped.mkdir("/newdir")).rejects.toMatchObject({ code: "EROFS" });
    await expect(wrapped.rmdir("/docs")).rejects.toMatchObject({ code: "EROFS" });
    await expect(wrapped.symlink("/docs/readme.md", "/sym")).rejects.toMatchObject({
      code: "EROFS"
    });

    const scalarWrite = await session.execute("echo 1913 > /turing.json/born");
    expect(scalarWrite.exitCode).not.toBe(0);
    expect(scalarWrite.stderr).toContain("EROFS");
    expect(await inner.readFile("/turing.json", "utf-8")).toContain("1912");
    expect(VFSError.erofs("/").code).toBe("EROFS");
  });

  it("keeps memory-local-driver.ts and readonly-driver.ts free of node:* imports (Rule 4)", () => {
    for (const file of ["memory-local-driver.ts", "readonly-driver.ts"]) {
      const src = fs.readFileSync(path.resolve("packages/mcp/src", file), "utf8");
      expect(src).not.toMatch(/from\s+["']node:/);
    }
  });
});
