import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SchemanixVFS, type GraphQLTransport } from "@schemanix/core";
import { AidDriver } from "@schemanix/driver-aid";
import { MediaWikiDriver } from "@schemanix/driver-mediawiki";
import { ShellSession } from "@schemanix/shell";
import {
  CLI_VERSION,
  DiskCachedHttpTransport,
  NodeLocalFsDriver,
  buildRcloneMountArgs,
  createCliSession,
  createDefaultProgressReporter,
  normalizeMountTarget,
  registerCliDriver,
  resolveCliDriver,
  resolveImageCacheConfig,
  resolveMountVolumeName,
  resolveRcloneCacheMode,
  runCli,
  unregisterCliDriver,
  type SpawnedMountProcess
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
    expect(hRes.stdout).toContain("snx mcp");

    const mcpHelpRes = await runCli(["mcp", "--help"], {
      writeOut: (t) => out.push(t),
      writeErr: (t) => err.push(t)
    });
    expect(mcpHelpRes.exitCode).toBe(0);
    expect(mcpHelpRes.stdout).toContain("schemanix-mcp");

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

  it("handles snx serve subcommand with live HTTP WebDAV and clean abort shutdown", async () => {
    const session = createMockSession();
    const out: string[] = [];
    const err: string[] = [];
    const ac = new AbortController();

    const helpRes = await runCli(["serve", "--help"], {
      writeOut: (t) => out.push(t),
      writeErr: (t) => err.push(t)
    });
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain("snx serve");

    const badPortRes = await runCli(["serve", "--port", "notanumber"], {
      session,
      writeOut: (t) => out.push(t),
      writeErr: (t) => err.push(t)
    });
    expect(badPortRes.exitCode).toBe(2);

    const badJsonAsRes = await runCli(["serve", "--json-as", "bad"], {
      session,
      writeOut: (t) => out.push(t),
      writeErr: (t) => err.push(t)
    });
    expect(badJsonAsRes.exitCode).toBe(2);
    expect(badJsonAsRes.stderr).toContain("Invalid --json-as value");

    const mountHelpRes = await runCli(["mount", "--help"], {
      writeOut: (t) => out.push(t),
      writeErr: (t) => err.push(t)
    });
    expect(mountHelpRes.exitCode).toBe(0);
    expect(mountHelpRes.stdout).toContain("--json-as");
    expect(mountHelpRes.stdout).toContain("--show-fields");

    let readyUrl = "";
    const servePromise = runCli(
      ["serve", "--port", "0", "--read-only", "--no-os-extensions", "--json-as", "dirs", "--show-fields"],
      {
        session,
        signal: ac.signal,
        writeOut: (t) => out.push(t),
        writeErr: (t) => err.push(t),
        onWebDavReady: async ({ url }) => {
          readyUrl = url;
          const res = await fetch(`${url}/`, { method: "OPTIONS" });
          expect(res.status).toBe(200);
          expect(res.headers.get("allow")).toBe("OPTIONS, PROPFIND, GET, HEAD");
          ac.abort();
        }
      }
    );

    const serveRes = await servePromise;
    expect(serveRes.exitCode).toBe(0);
    expect(readyUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(serveRes.stdout).toContain("Mode: read-only | OS extensions: off");
    expect(serveRes.stdout).toContain("JSON: dirs | .fields: shown");
    await expect(fetch(`${readyUrl}/`, { method: "OPTIONS" })).rejects.toThrow();
  });

  it("handles snx mount with rclone spawn + clean unmount and missing-rclone fallback guidance", async () => {
    const prevCacheMode = process.env.SNX_RCLONE_CACHE_MODE;
    const prevDirCacheTime = process.env.SNX_RCLONE_DIR_CACHE_TIME;
    delete process.env.SNX_RCLONE_CACHE_MODE;
    delete process.env.SNX_RCLONE_DIR_CACHE_TIME;
    try {
    const session = createMockSession();
    expect(normalizeMountTarget(undefined, "win32")).toBe("S:");
    expect(normalizeMountTarget("z", "win32")).toBe("Z:");
    expect(normalizeMountTarget("s:\\", "win32")).toBe("S:");
    expect(buildRcloneMountArgs("http://127.0.0.1:8765", "S:", { readOnly: true })).toEqual([
      "mount",
      ":webdav:",
      "S:",
      "--webdav-url",
      "http://127.0.0.1:8765",
      "--webdav-vendor",
      "other",
      "--vfs-cache-mode",
      "writes",
      "--volname",
      "Schemanix",
      "--dir-cache-time",
      "5s",
      "--read-only"
    ]);

    // 1. Missing rclone fallback prints WinFsp + net use guidance
    const errOut: string[] = [];
    const missingRes = await runCli(["mount", "S:"], {
      session,
      platform: "win32",
      writeOut: () => undefined,
      writeErr: (t) => errOut.push(t),
      detectRcloneImpl: () => ({ available: false, bin: "rclone" })
    });
    expect(missingRes.exitCode).toBe(1);
    expect(errOut.join("")).toContain("WinFsp.WinFsp");
    expect(errOut.join("")).toContain("net use S:");

    // 2. Available rclone spawns mount and tears down cleanly on AbortSignal
    const ac = new AbortController();
    let spawnedCmd = "";
    let spawnedArgs: string[] = [];
    let killedWith: string | number | undefined;

    class MockChild extends EventEmitter implements SpawnedMountProcess {
      pid = 4242;
      stdout = null;
      stderr = null;
      kill(sig?: NodeJS.Signals | number): boolean {
        killedWith = sig;
        queueMicrotask(() => this.emit("exit", 0, null));
        return true;
      }
    }

    const mountRes = await runCli(["mount", "T:", "--port", "0"], {
      session,
      platform: "win32",
      signal: ac.signal,
      writeOut: () => undefined,
      writeErr: () => undefined,
      detectRcloneImpl: () => ({ available: true, bin: "rclone", versionLine: "rclone v1.68.0" }),
      spawnMountImpl: (cmd, args) => {
        spawnedCmd = cmd;
        spawnedArgs = args;
        return new MockChild();
      },
      onMounted: async ({ serverUrl, target }) => {
        expect(target).toBe("T:");
        const res = await fetch(`${serverUrl}/`, { method: "OPTIONS" });
        expect(res.status).toBe(200);
        ac.abort();
      }
    });

    expect(mountRes.exitCode).toBe(0);
    expect(spawnedCmd).toBe("rclone");
    expect(spawnedArgs).toContain("--vfs-cache-mode");
    expect(spawnedArgs).toContain("writes");
    expect(spawnedArgs).toContain("T:");
    expect(spawnedArgs).toContain("--volname");
    expect(spawnedArgs).toContain("Schemanix-AID");
    expect(killedWith).toBe("SIGINT");

    // 3. Volume labels distinguish drivers & MediaWiki sites
    expect(resolveMountVolumeName({ driverId: "aid" })).toBe("Schemanix-AID");
    expect(resolveMountVolumeName({ driverId: "mediawiki" })).toBe("Schemanix-MediaWiki");
    expect(resolveMountVolumeName({ driverId: "mediawiki", site: "wikipedia" })).toBe(
      "Schemanix-Wikipedia"
    );
    expect(resolveMountVolumeName({ driverId: "mediawiki", site: "https://wiki.archlinux.org" })).toBe(
      "Schemanix-wiki.archlinux.org"
    );

    const mwMountArgs: string[] = [];
    const mwAc = new AbortController();
    const mwMountRes = await runCli(["mount", "W:", "--site", "wikipedia", "--port", "0"], {
      platform: "win32",
      signal: mwAc.signal,
      writeOut: () => undefined,
      writeErr: () => undefined,
      detectRcloneImpl: () => ({ available: true, bin: "rclone", versionLine: "rclone v1.68.0" }),
      spawnMountImpl: (_cmd, args) => {
        mwMountArgs.push(...args);
        return new MockChild();
      },
      onMounted: async () => {
        mwAc.abort();
      }
    });
    expect(mwMountRes.exitCode).toBe(0);
    expect(mwMountArgs).toContain("Schemanix-Wikipedia");
    } finally {
      if (prevCacheMode !== undefined) process.env.SNX_RCLONE_CACHE_MODE = prevCacheMode;
      else delete process.env.SNX_RCLONE_CACHE_MODE;
      if (prevDirCacheTime !== undefined) process.env.SNX_RCLONE_DIR_CACHE_TIME = prevDirCacheTime;
      else delete process.env.SNX_RCLONE_DIR_CACHE_TIME;
    }
  });

  it("supports pluggable CLI Driver Registry (--driver / --site), anonymous home resolution, and --records-as", async () => {
    const anonDriver = {
      id: "testwiki",
      name: "Test Wiki Driver",
      capabilities: { readOnly: true },
      async resolveHomeDirectory() {
        return null;
      },
      async stat(p: string) {
        if (p === "/") return { type: "directory" as const, size: 0, mtime: new Date(0), modeTag: "d:dir" };
        if (p === "/site") return { type: "file" as const, size: 12, mtime: new Date(0), modeTag: "j:ro" };
        throw new Error(`ENOENT: ${p}`);
      },
      async lstat(p: string) {
        return this.stat(p);
      },
      async readdir(p: string) {
        if (p === "/") return [{ name: "site", type: "file" as const, size: 12, modeTag: "j:ro" }];
        throw new Error(`ENOTDIR: ${p}`);
      },
      async readFile(p: string) {
        if (p === "/site") return '{"ok":true}\n';
        throw new Error(`ENOENT: ${p}`);
      },
      async writeFile() {
        throw new Error("EROFS");
      },
      async rename() {
        throw new Error("EROFS");
      },
      async unlink() {
        throw new Error("EROFS");
      },
      async mkdir() {
        throw new Error("EROFS");
      },
      async rmdir() {
        throw new Error("EROFS");
      },
      async symlink() {
        throw new Error("EROFS");
      },
      async readlink() {
        throw new Error("EINVAL");
      }
    };

    registerCliDriver({
      id: "testwiki",
      aliases: ["tw"],
      description: "Test wiki driver",
      matchesSite: (site) => site === "test-wikipedia",
      createDriver: () => anonDriver
    });

    try {
      const byDriver = await runCli(["--driver", "tw", "--no-local", "-c", "pwd && cat /site"], {
        writeOut: () => undefined,
        writeErr: () => undefined
      });
      expect(byDriver.exitCode).toBe(0);
      expect(byDriver.stdout).toContain("/\n");
      expect(byDriver.stdout).toContain('{"ok":true}');

      const bySite = await runCli(["--site", "test-wikipedia", "--no-local", "-c", "ls /"], {
        writeOut: () => undefined,
        writeErr: () => undefined
      });
      expect(bySite.exitCode).toBe(0);
      expect(bySite.stdout).toContain("site");

      const unknownDriver = await runCli(["--driver", "does-not-exist", "-c", "pwd"], {
        writeOut: () => undefined,
        writeErr: () => undefined
      });
      expect(unknownDriver.exitCode).toBe(2);
      expect(unknownDriver.stderr).toContain("Unknown Schemanix CLI driver 'does-not-exist'");

      const badRecordsAs = await runCli(["serve", "--records-as", "invalid"], {
        session: createCliSession({ driver: anonDriver, mountLocal: false, color: false }),
        writeOut: () => undefined,
        writeErr: () => undefined
      });
      expect(badRecordsAs.exitCode).toBe(2);
      expect(badRecordsAs.stderr).toContain("Invalid --records-as value");
    } finally {
      unregisterCliDriver("testwiki");
    }
  });

  it("resolves built-in mediawiki driver via --site / --driver mw / --page and documents flags in --help", async () => {
    const wp = resolveCliDriver({ site: "wikipedia", page: "Alan_Turing", env: {} });
    expect(wp.registration.id).toBe("mediawiki");
    expect(wp.driver).toBeInstanceOf(MediaWikiDriver);
    expect((wp.driver as MediaWikiDriver).getActivePage()).toBe("Alan Turing");

    const frWp = resolveCliDriver({ site: "fr.wikipedia", env: {} });
    expect(frWp.registration.id).toBe("mediawiki");

    const uesp = resolveCliDriver({ site: "uesp", env: {} });
    expect(uesp.registration.id).toBe("mediawiki");

    const customUrl = resolveCliDriver({ site: "https://coppermind.net", env: {} });
    expect(customUrl.registration.id).toBe("mediawiki");

    const byAlias = resolveCliDriver({ driver: "mw", env: {} });
    expect(byAlias.registration.id).toBe("mediawiki");

    const fallbackAid = resolveCliDriver({ env: {} });
    expect(fallbackAid.registration.id).toBe("aid");

    const mainHelp = await runCli(["--help"], {
      writeOut: () => undefined,
      writeErr: () => undefined
    });
    expect(mainHelp.exitCode).toBe(0);
    expect(mainHelp.stdout).toContain("--site <preset|url>");
    expect(mainHelp.stdout).toContain("--page <title>");

    const serveHelp = await runCli(["serve", "--help"], {
      writeOut: () => undefined,
      writeErr: () => undefined
    });
    expect(serveHelp.exitCode).toBe(0);
    expect(serveHelp.stdout).toContain("--page <title>");

    const mountHelp = await runCli(["mount", "--help"], {
      writeOut: () => undefined,
      writeErr: () => undefined
    });
    expect(mountHelp.exitCode).toBe(0);
    expect(mountHelp.stdout).toContain("--page <title>");

    // Auth env vars wire through resolveCliDriver into MediaWikiClient
    const oauthResolved = resolveCliDriver({
      site: "wikipedia",
      env: { MW_OAUTH_TOKEN: "env-oauth-tok" }
    });
    expect((oauthResolved.driver as MediaWikiDriver).client.mayHaveAuthSession).toBe(true);
    expect((oauthResolved.driver as MediaWikiDriver).client.hasBotCredentials).toBe(false);

    const botResolved = resolveCliDriver({
      site: "wikipedia",
      env: { MW_USERNAME: "User@Bot", MW_PASSWORD: "pw" }
    });
    expect(botResolved.driver).toBeInstanceOf(MediaWikiDriver);
    expect((botResolved.driver as MediaWikiDriver).client.mayHaveAuthSession).toBe(true);
    expect((botResolved.driver as MediaWikiDriver).client.hasBotCredentials).toBe(true);
  });

  it("documents and plumbs --allow-publish for the AID driver", async () => {
    const mainHelp = await runCli(["--help"], {
      writeOut: () => undefined,
      writeErr: () => undefined
    });
    expect(mainHelp.stdout).toContain("--allow-publish");

    const serveHelp = await runCli(["serve", "--help"], {
      writeOut: () => undefined,
      writeErr: () => undefined
    });
    expect(serveHelp.stdout).toContain("--allow-publish");

    const mountHelp = await runCli(["mount", "--help"], {
      writeOut: () => undefined,
      writeErr: () => undefined
    });
    expect(mountHelp.stdout).toContain("--allow-publish");

    const envUnlocked = resolveCliDriver({
      driver: "aid",
      token: "dummy",
      env: { SNX_AID_ALLOW_PUBLISH: "1" }
    });
    expect(envUnlocked.registration.id).toBe("aid");
    expect((envUnlocked.driver as any).sdk.allowPublish).toBe(true);

    const explicitLocked = resolveCliDriver({
      driver: "aid",
      token: "dummy",
      allowPublish: false,
      env: { SNX_AID_ALLOW_PUBLISH: "1" }
    });
    expect((explicitLocked.driver as any).sdk.allowPublish).toBe(false);
  });

  it("caches CDN image HEAD metadata and bytes on disk across restarts and configures rclone cache options", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "snx-img-cache-"));
    try {
      expect(resolveImageCacheConfig({ SNX_IMAGE_CACHE: "meta", SNX_IMAGE_CACHE_DIR: tmpDir })).toEqual({
        mode: "meta",
        cacheDir: path.resolve(tmpDir),
        ttlMs: 0,
        negativeTtlMs: 3_600_000
      });
      expect(
        resolveImageCacheConfig({ SNX_IMAGE_CACHE: "full", SNX_IMAGE_CACHE_NEGATIVE_TTL_MS: "0" })
          .negativeTtlMs
      ).toBe(0);
      expect(resolveRcloneCacheMode("full")).toBe("full");
      expect(resolveRcloneCacheMode("invalid")).toBe("writes");
      expect(
        buildRcloneMountArgs("http://127.0.0.1:8765", "S:", {
          cacheMode: "full",
          dirCacheTime: "30s"
        })
      ).toEqual([
        "mount",
        ":webdav:",
        "S:",
        "--webdav-url",
        "http://127.0.0.1:8765",
        "--webdav-vendor",
        "other",
        "--vfs-cache-mode",
        "full",
        "--volname",
        "Schemanix",
        "--dir-cache-time",
        "30s"
      ]);

      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const calls: Array<{ method: string; url: string }> = [];
      const mockInner = {
        async fetch(url: string, init?: RequestInit): Promise<Response> {
          const method = (init?.method ?? "GET").toUpperCase();
          calls.push({ method, url });
          if (url.includes("missing")) {
            return new Response(null, { status: 404 });
          }
          if (method === "HEAD") {
            return new Response(null, {
              status: 200,
              headers: { "content-type": "image/png", "content-length": String(pngBytes.byteLength) }
            });
          }
          return new Response(pngBytes, {
            status: 200,
            headers: { "content-type": "image/png", "content-length": String(pngBytes.byteLength) }
          });
        }
      };

      const metaDir = path.join(tmpDir, "meta-only");
      const metaTransport = new DiskCachedHttpTransport({ mode: "meta", cacheDir: metaDir, inner: mockInner });
      const head1 = await metaTransport.fetch("https://images.aidungeon.com/u/1.png", { method: "HEAD" });
      expect(head1.status).toBe(200);
      const getMeta1 = await metaTransport.fetch("https://images.aidungeon.com/u/1.png");
      expect(new Uint8Array(await getMeta1.arrayBuffer())).toEqual(pngBytes);
      // 404 is cached for negativeTtlMs when enabled, or bypassed when negativeTtlMs === 0
      await metaTransport.fetch("https://images.aidungeon.com/u/missing.png", { method: "HEAD" });
      await metaTransport.fetch("https://images.aidungeon.com/u/missing.png", { method: "HEAD" });
      expect(calls.filter((c) => c.url.includes("missing"))).toHaveLength(1);

      const noNegDir = path.join(tmpDir, "no-neg");
      const noNegTransport = new DiskCachedHttpTransport({
        mode: "meta",
        cacheDir: noNegDir,
        negativeTtlMs: 0,
        inner: mockInner
      });
      await noNegTransport.fetch("https://images.aidungeon.com/u/missing2.png", { method: "HEAD" });
      await noNegTransport.fetch("https://images.aidungeon.com/u/missing2.png", { method: "HEAD" });
      expect(calls.filter((c) => c.url.includes("missing2"))).toHaveLength(2);

      // Fresh instance in "meta" mode hits cached HEAD, misses GET (no .bin written)
      const metaRestarted = new DiskCachedHttpTransport({ mode: "meta", cacheDir: metaDir, inner: mockInner });
      const callsBeforeMetaRestart = calls.length;
      const head2 = await metaRestarted.fetch("https://images.aidungeon.com/u/1.png", { method: "HEAD" });
      expect(head2.headers.get("content-length")).toBe(String(pngBytes.byteLength));
      expect(calls.length).toBe(callsBeforeMetaRestart);
      await metaRestarted.fetch("https://images.aidungeon.com/u/1.png");
      expect(calls.length).toBe(callsBeforeMetaRestart + 1);

      // "full" mode persists bytes across restarts for both HEAD and GET
      const fullDir = path.join(tmpDir, "full-cache");
      const full1 = new DiskCachedHttpTransport({ mode: "full", cacheDir: fullDir, inner: mockInner });
      const getFull1 = await full1.fetch("https://images.aidungeon.com/u/2.png");
      expect(new Uint8Array(await getFull1.arrayBuffer())).toEqual(pngBytes);

      const fullRestarted = new DiskCachedHttpTransport({ mode: "full", cacheDir: fullDir, inner: mockInner });
      const callsBeforeFullRestart = calls.length;
      const headFull2 = await fullRestarted.fetch("https://images.aidungeon.com/u/2.png", { method: "HEAD" });
      expect(headFull2.headers.get("content-length")).toBe(String(pngBytes.byteLength));
      const getFull2 = await fullRestarted.fetch("https://images.aidungeon.com/u/2.png");
      expect(new Uint8Array(await getFull2.arrayBuffer())).toEqual(pngBytes);
      expect(calls.length).toBe(callsBeforeFullRestart);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
