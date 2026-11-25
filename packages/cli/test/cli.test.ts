import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SchemanixVFS, type GraphQLTransport } from "@schemanix/core";
import { AidDriver } from "@schemanix/driver-aid";
import { ShellSession } from "@schemanix/shell";
import {
  CLI_VERSION,
  NodeLocalFsDriver,
  createCliSession,
  createDefaultProgressReporter,
  runCli
} from "@schemanix/cli";

function createMockSession(): ShellSession {
  const transport: GraphQLTransport = {
    async request<T>(operationName: string): Promise<T> {
      if (operationName === "UserContextGetUser") {
        return { user: { id: "u1", username: "viosca" } } as T;
      }
      if (operationName === "SearchMyContent") {
        return { search: { items: [] } } as T;
      }
      throw new Error(`Unexpected op: ${operationName}`);
    }
  };
  const vfs = new SchemanixVFS();
  vfs.mount("/", new AidDriver({ transport }));
  return new ShellSession({ vfs, color: false });
}

describe("@schemanix/cli", () => {
  it("handles --version, --help, and unknown flag errors", async () => {
    const out: string[] = [];
    const err: string[] = [];

    const vRes = await runCli(["--version"], {
      writeOut: (t) => out.push(t),
      writeErr: (t) => err.push(t)
    });
    expect(vRes.exitCode).toBe(0);
    expect(vRes.stdout.trim()).toBe(`schemanix v${CLI_VERSION}`);

    const hRes = await runCli(["-h"], {
      writeOut: (t) => out.push(t),
      writeErr: (t) => err.push(t)
    });
    expect(hRes.exitCode).toBe(0);
    expect(hRes.stdout).toContain("Usage: snx");

    const badRes = await runCli(["--unknown-flag"], {
      writeOut: (t) => out.push(t),
      writeErr: (t) => err.push(t)
    });
    expect(badRes.exitCode).toBe(2);
    expect(badRes.stderr).toContain("Unknown option: --unknown-flag");
  });

  it("executes one-shot commands via -c against an injected ShellSession", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const session = createMockSession();

    const res = await runCli(["-c", "pwd && ls / && ls /home/viosca"], {
      session,
      writeOut: (t) => out.push(t),
      writeErr: (t) => err.push(t)
    });

    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("/\n");
    expect(res.stdout).toContain("bin");
    expect(res.stdout).toContain("home");
    expect(res.stdout).toContain("search");
    expect(res.stdout).toContain("adventures");
    expect(res.stdout).toContain("scenarios");
    expect(err).toEqual([]);
  });

  it("provides sandboxed NodeLocalFsDriver host operations and blocks path escapes", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "schemanix-local-"));
    try {
      const driver = new NodeLocalFsDriver({ rootDir: tmpRoot });

      await driver.mkdir("/backup");
      await driver.writeFile("/backup/note.yaml", "title: HostNote\n");
      expect(await driver.readFile("/backup/note.yaml", "utf-8")).toBe("title: HostNote\n");

      const entries = await driver.readdir("/backup");
      expect(entries.map((e) => e.name)).toEqual(["note.yaml"]);

      await driver.rename("/backup/note.yaml", "/backup/renamed.yaml");
      expect(await driver.stat("/backup/renamed.yaml")).toMatchObject({ type: "file" });

      // Block directory traversal outside sandbox root
      await expect(driver.readFile("/../outside.txt")).rejects.toMatchObject({ code: "EACCES" });
      await expect(driver.writeFile("/../../escape.txt", "bad")).rejects.toMatchObject({
        code: "EACCES"
      });

      await expect(driver.symlink("../../escape.yaml", "/backup/badlink.yaml")).rejects.toMatchObject({
        code: "EACCES"
      });

      // OS symlink check (skip gently if Windows lacks Developer Mode privileges)
      try {
        await driver.symlink("/backup/renamed.yaml", "/backup/link.yaml");
        expect(await driver.readlink("/backup/link.yaml")).toBe("/backup/renamed.yaml");
        expect(await driver.readFile("/backup/link.yaml", "utf-8")).toBe("title: HostNote\n");
        await driver.unlink("/backup/link.yaml");
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code !== "EPERM" && code !== "EACCES") {
          throw err;
        }
      }

      await driver.unlink("/backup/renamed.yaml");
      await driver.rmdir("/backup");
      await expect(driver.stat("/backup")).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("mounts /local in createCliSession with --local and formats TTY progress", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "schemanix-cli-local-"));
    try {
      fs.writeFileSync(path.join(tmpRoot, "local.txt"), "hello-host\n", "utf8");
      const progressLines: string[] = [];
      const report = createDefaultProgressReporter((line) => progressLines.push(line), true);

      const session = createCliSession({
        token: "test-token",
        localDir: tmpRoot,
        onProgress: report
      });

      const lsRes = await session.execute("ls /local");
      expect(lsRes.exitCode).toBe(0);
      expect(lsRes.stdout).toContain("local.txt");

      report({ operation: "scp", completed: 1, total: 2, currentPath: "/local/a.yaml" });
      report({ operation: "scp", completed: 2, total: 2, currentPath: "/local/b.yaml" });
      expect(progressLines).toHaveLength(2);
      expect(progressLines[0]).toContain("[scp] 1/2 /local/a.yaml");
      expect(progressLines[1].endsWith("\n")).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
