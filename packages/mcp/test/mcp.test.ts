import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { SchemanixVFS, VFSError, type HttpTransport } from "@schemanix/core";
import { MediaWikiDriver } from "@schemanix/driver-mediawiki";
import {
  InMemoryLocalFsDriver,
  MCP_SERVER_VERSION,
  McpSessionPool,
  ReadOnlyDriverWrapper,
  createSchemanixMcpServer,
  detectDefaultMcpSite,
  normalizeMcpSiteKey,
  parseMcpCliArgs,
  runMcpCli,
  truncateUtf8Output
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

  it("keeps memory-local-driver.ts, readonly-driver.ts, session-pool.ts, server.ts, resources.ts, and prompts.ts free of node:* imports (Rule 4)", () => {
    for (const file of [
      "memory-local-driver.ts",
      "readonly-driver.ts",
      "session-pool.ts",
      "server.ts",
      "resources.ts",
      "prompts.ts"
    ]) {
      const src = fs.readFileSync(path.resolve("packages/mcp/src", file), "utf8");
      expect(src).not.toMatch(/from\s+["']node:/);
    }
  });
});

function createMockMediaWikiTransport(): {
  transport: HttpTransport;
  edits: Array<{ title: string; text: string; summary?: string }>;
} {
  const edits: Array<{ title: string; text: string; summary?: string }> = [];
  const transport: HttpTransport = {
    async fetch(url, init) {
      const parsed = new URL(url);
      const params = parsed.searchParams;
      const bodyParams =
        typeof init?.body === "string" ? new URLSearchParams(init.body) : new URLSearchParams();
      const action = bodyParams.get("action") ?? params.get("action");
      const meta = bodyParams.get("meta") ?? params.get("meta");
      const prop = bodyParams.get("prop") ?? params.get("prop");
      const titles = bodyParams.get("titles") ?? params.get("titles") ?? "";

      if (meta === "siteinfo") {
        return new Response(
          JSON.stringify({
            query: {
              general: {
                sitename: "Wikipedia",
                dbname: "enwiki",
                lang: "en",
                mainpage: "Main Page",
                base: "https://en.wikipedia.org/wiki/Main_Page",
                articlepath: "/wiki/$1",
                scriptpath: "/w",
                generator: "MediaWiki 1.43.0"
              },
              namespaces: {
                "0": { id: 0, case: "first-letter", name: "" },
                "2": { id: 2, case: "first-letter", name: "User" }
              },
              namespacealiases: []
            }
          }),
          { status: 200 }
        );
      }

      if (meta === "userinfo") {
        return new Response(
          JSON.stringify({
            query: {
              userinfo: {
                id: 42,
                name: "Alice",
                groups: ["*", "user"],
                rights: ["read", "edit", "createpage"],
                editcount: 10
              }
            }
          }),
          { status: 200 }
        );
      }

      if (meta === "tokens") {
        return new Response(
          JSON.stringify({ query: { tokens: { csrftoken: "csrf-test+\\" } } }),
          { status: 200 }
        );
      }

      if (action === "edit") {
        const title = bodyParams.get("title") ?? "";
        const text = bodyParams.get("text") ?? "";
        const summary = bodyParams.get("summary") ?? undefined;
        edits.push({ title, text, summary });
        return new Response(
          JSON.stringify({
            edit: { result: "Success", pageid: 901, title, newrevid: 999 }
          }),
          { status: 200 }
        );
      }

      if (prop?.includes("info")) {
        const isSandbox = titles === "User:Alice/sandbox";
        return new Response(
          JSON.stringify({
            query: {
              pages: [
                {
                  pageid: isSandbox ? 901 : 101,
                  ns: isSandbox ? 2 : 0,
                  title: titles || "Alan Turing",
                  lastrevid: isSandbox ? 500 : 100,
                  length: 40,
                  touched: "2026-01-01T00:00:00Z",
                  extract: "Pioneer of computer science.",
                  revisions: [
                    {
                      revid: isSandbox ? 500 : 100,
                      timestamp: "2026-01-01T00:00:00Z",
                      user: "Alice",
                      size: 40,
                      slots: { main: { content: "Initial wikitext." } }
                    }
                  ]
                }
              ]
            }
          }),
          { status: 200 }
        );
      }

      return new Response(JSON.stringify({ query: {} }), { status: 200 });
    }
  };
  return { transport, edits };
}

describe("@schemanix/mcp Milestone 1.2", () => {
  it("supports multi-site stateful sessions, shared /local cross-site cp, stdin, cwd, and ANSI-free output", async () => {
    const wikiDriver = new InMemoryLocalFsDriver();
    await wikiDriver.mkdir("/pages/Alan Turing");
    await wikiDriver.writeFile("/pages/Alan Turing/summary", "Alan Mathison Turing OBE FRS.\n");

    const aidDriver = new InMemoryLocalFsDriver();
    await aidDriver.mkdir("/cards");

    const pool = new McpSessionPool({
      defaultSite: "wikipedia",
      resolveSite: ({ site }) => {
        if (site === "wikipedia") {
          return { siteKey: site, driverId: "mediawiki", driver: wikiDriver };
        }
        if (site === "aid") {
          return { siteKey: site, driverId: "aid", driver: aidDriver };
        }
        throw new Error(`Unknown test site: ${site}`);
      }
    });

    // Stateful cd + ANSI-free output on default site (wikipedia)
    const cdRes = await pool.execute({ command: "cd '/pages/Alan Turing'" });
    expect(cdRes.exitCode).toBe(0);
    expect(cdRes.cwd).toBe("/pages/Alan Turing");

    const lsRes = await pool.execute({ command: "ls -l" });
    expect(lsRes.exitCode).toBe(0);
    expect(lsRes.stdout).not.toMatch(/\x1b\[/);
    expect(lsRes.stdout).toContain("summary");

    // Stage summary into shared /local
    const stageRes = await pool.execute({ command: "cat summary > /local/turing.md" });
    expect(stageRes.exitCode).toBe(0);

    // Switch to site="aid" and copy from shared /local into /cards/Turing.md
    const cpRes = await pool.execute({
      site: "aid",
      command: "cp /local/turing.md /cards/Turing.md"
    });
    expect(cpRes.exitCode).toBe(0);
    expect(await aidDriver.readFile("/cards/Turing.md", "utf-8")).toBe(
      "Alan Mathison Turing OBE FRS.\n"
    );

    // stdin piping + cwd override
    const stdinRes = await pool.execute({
      command: `cat > /local/data.json`,
      stdin: '{"title":"Schemanix","ok":true}\n'
    });
    expect(stdinRes.exitCode).toBe(0);

    const queryRes = await pool.execute({
      command: "json .title data.json",
      cwd: "/local"
    });
    expect(queryRes.exitCode).toBe(0);
    expect(queryRes.stdout.trim()).toBe('"Schemanix"');
    expect(queryRes.formattedText).toContain("[exit: 0 | site: wikipedia | cwd: /local]");

    const summary = await pool.describeSites();
    expect(summary.local.mode).toBe("memory");
    expect(summary.activeSessions.map((s) => s.site).sort()).toEqual(["aid", "wikipedia"]);
  });

  it("enforces --lock-site, --read-only, privilege escalation lock, and non-interactive refusals", async () => {
    const { transport, edits } = createMockMediaWikiTransport();
    const mwDriver = new MediaWikiDriver({
      site: "wikipedia",
      transport,
      oauthToken: "test-oauth-token",
      allowPublicEdit: false
    });

    const lockedPool = new McpSessionPool({
      defaultSite: "wikipedia",
      lockSite: true,
      allowPublicEdit: false,
      resolveSite: ({ site }) => ({
        siteKey: site,
        driverId: "mediawiki",
        driver: mwDriver
      })
    });

    // Cross-site blocked when lockSite=true
    const denied = await lockedPool.execute({ site: "aid", command: "ls /" });
    expect(denied.exitCode).toBe(1);
    expect(denied.stderr).toContain("EACCES");

    // Sandbox write + SNX_EDIT_SUMMARY works
    const sandboxWrite = await lockedPool.execute({
      command: 'export SNX_EDIT_SUMMARY="mcp draft" && echo "Sandbox line" > ~/sandbox'
    });
    expect(sandboxWrite.exitCode).toBe(0);
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({
      title: "User:Alice/sandbox",
      text: "Sandbox line\n",
      summary: "mcp draft"
    });

    // Attempted privilege escalation via shell env SNX_MW_ALLOW_PUBLIC_EDIT=1 MUST remain blocked
    const hackAttempt = await lockedPool.execute({
      command: `export SNX_MW_ALLOW_PUBLIC_EDIT=1 && echo "hack" > '/pages/Alan Turing/source'`
    });
    expect(hackAttempt.exitCode).not.toBe(0);
    expect(hackAttempt.stderr).toContain("EROFS");
    expect(edits).toHaveLength(1);

    // Non-interactive rm without -f and nano fail cleanly without hanging
    const memDriver = new InMemoryLocalFsDriver();
    await memDriver.writeFile("/note.txt", "keep me\n");
    const roPool = new McpSessionPool({
      defaultSite: "mem",
      readOnly: true,
      resolveSite: ({ site }) => ({ siteKey: site, driverId: "mem", driver: memDriver })
    });

    const roWrite = await roPool.execute({ command: "echo nope > /note.txt" });
    expect(roWrite.exitCode).not.toBe(0);
    expect(roWrite.stderr).toContain("EROFS");

    const rmPromptless = await lockedPool.execute({ command: "rm /local/missing.txt" });
    expect(rmPromptless.exitCode).not.toBe(0);

    const nanoRes = await lockedPool.execute({ command: "nano /local/x.txt" });
    expect(nanoRes.exitCode).not.toBe(0);
    expect(nanoRes.stderr).toContain("interactive editor");
  });

  it("handles timeout cancellation, UTF-8-safe output truncation, LRU eviction, and site defaults", async () => {
    const createdSites: string[] = [];
    const pool = new McpSessionPool({
      defaultSite: "s1",
      maxSessions: 2,
      resolveSite: ({ site }) => {
        createdSites.push(site);
        return { siteKey: site, driverId: "mem", driver: new InMemoryLocalFsDriver() };
      }
    });

    // Timeout cancellation on unbounded watch
    const watchRes = await pool.execute({
      command: "watch -n 1 echo tick",
      timeoutMs: 75
    });
    expect(watchRes.timedOut).toBe(true);
    expect(watchRes.exitCode).toBe(124);
    expect(watchRes.stderr).toContain("timed out");

    // UTF-8-safe truncation (4-byte emoji never split into U+FFFD)
    const emojis = "🚀".repeat(80);
    const trunc = truncateUtf8Output(emojis, 50);
    expect(trunc.truncated).toBe(true);
    expect(trunc.text).not.toContain("\uFFFD");
    expect(trunc.text).toContain("output truncated at 50 of 320 bytes");

    const bigExec = await pool.execute({
      command: `echo '${emojis}'`,
      maxOutputBytes: 256
    });
    expect(bigExec.truncated).toBe(true);
    expect(bigExec.stdout).not.toContain("\uFFFD");

    // LRU eviction (maxSessions=2) while keeping shared /local
    await pool.execute({ site: "s1", command: "echo shared > /local/shared.txt" });
    await pool.execute({ site: "s2", command: "pwd" });
    await pool.execute({ site: "s3", command: "pwd" });
    expect(pool.getActiveSessions().map((s) => s.siteKey)).toEqual(["s2", "s3"]);
    const sharedStillThere = await pool.execute({
      site: "s3",
      command: "cat /local/shared.txt"
    });
    expect(sharedStillThere.stdout.trim()).toBe("shared");
    expect(createdSites).toEqual(["s1", "s2", "s3"]);

    // Site key normalization & zero-auth vs AID_TOKEN defaults
    expect(normalizeMcpSiteKey("AI-Dungeon", "wikipedia")).toBe("aid");
    expect(normalizeMcpSiteKey("mw", "wikipedia")).toBe("wikipedia");
    expect(normalizeMcpSiteKey("https://Coppermind.net/", "wikipedia")).toBe("https://coppermind.net");
    expect(detectDefaultMcpSite({ env: {} })).toBe("wikipedia");
    expect(detectDefaultMcpSite({ env: { AID_TOKEN: "jwt-123" } })).toBe("aid");
    expect(detectDefaultMcpSite({ site: "uesp", env: { AID_TOKEN: "jwt-123" } })).toBe("uesp");
  });
});

async function connectInMemoryMcpClient(
  handle: ReturnType<typeof createSchemanixMcpServer>
): Promise<{ client: Client; close: () => Promise<void> }> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "schemanix-test-client", version: "1.0.0" });
  await Promise.all([
    handle.mcpServer.connect(serverTransport),
    client.connect(clientTransport)
  ]);
  return {
    client,
    close: async () => {
      await client.close();
      await handle.close();
    }
  };
}

describe("@schemanix/mcp Milestone 1.3", () => {
  it("exposes snx_exec and snx_sites over InMemoryTransport with multi-site /local transfer and stdin", async () => {
    const wikiDriver = new InMemoryLocalFsDriver();
    await wikiDriver.mkdir("/pages/Alan Turing");
    await wikiDriver.writeFile("/pages/Alan Turing/summary", "Alan Mathison Turing OBE FRS.\n");

    const aidDriver = new InMemoryLocalFsDriver();
    await aidDriver.mkdir("/cards");

    const pool = new McpSessionPool({
      defaultSite: "wikipedia",
      resolveSite: ({ site }) => {
        if (site === "wikipedia") {
          return { siteKey: site, driverId: "mediawiki", driver: wikiDriver };
        }
        if (site === "aid") {
          return { siteKey: site, driverId: "aid", driver: aidDriver };
        }
        throw new Error(`Unknown site: ${site}`);
      }
    });

    const handle = createSchemanixMcpServer({
      pool,
      drivers: [
        { id: "mediawiki", aliases: ["mw", "wiki"], description: "MediaWiki Action API driver" },
        { id: "aid", aliases: ["aidungeon"], description: "AI Dungeon GraphQL driver" }
      ]
    });

    const { client, close } = await connectInMemoryMcpClient(handle);
    try {
      const toolsRes = await client.listTools();
      expect(toolsRes.tools.map((t) => t.name).sort()).toEqual(["snx_exec", "snx_sites"]);
      const execTool = toolsRes.tools.find((t) => t.name === "snx_exec")!;
      expect(execTool.annotations?.readOnlyHint).toBe(false);
      expect(execTool.description).toContain("mediawiki (mw, wiki)");

      // snx_sites probes wikipedia
      const sitesRes = await client.callTool({
        name: "snx_sites",
        arguments: { site: "wikipedia" }
      });
      expect(sitesRes.isError).not.toBe(true);
      const sitesPayload = JSON.parse((sitesRes.content[0] as { text: string }).text);
      expect(sitesPayload.defaultSite).toBe("wikipedia");
      expect(sitesPayload.probedSession.site).toBe("wikipedia");
      expect(sitesPayload.registeredDrivers).toHaveLength(2);

      // Multi-site cross-transfer via shared /local
      const stageRes = await client.callTool({
        name: "snx_exec",
        arguments: {
          site: "wikipedia",
          command: "cat '/pages/Alan Turing/summary' > /local/turing.md"
        }
      });
      expect(stageRes.isError).not.toBe(true);

      const cpRes = await client.callTool({
        name: "snx_exec",
        arguments: {
          site: "aid",
          command: "cp /local/turing.md /cards/Turing.md"
        }
      });
      expect(cpRes.isError).not.toBe(true);
      expect(await aidDriver.readFile("/cards/Turing.md", "utf-8")).toBe(
        "Alan Mathison Turing OBE FRS.\n"
      );

      // stdin piping + json query
      const stdinRes = await client.callTool({
        name: "snx_exec",
        arguments: {
          site: "aid",
          command: "cat > /cards/meta.json && json .role /cards/meta.json",
          stdin: '{"role":"cryptanalyst"}\n'
        }
      });
      expect(stdinRes.isError).not.toBe(true);
      expect((stdinRes.content[0] as { text: string }).text).toContain('"cryptanalyst"');

      // Non-zero command returns isError=true without dropping the MCP connection
      const missingRes = await client.callTool({
        name: "snx_exec",
        arguments: { command: "cat /does-not-exist" }
      });
      expect(missingRes.isError).toBe(true);
      expect((missingRes.content[0] as { text: string }).text).toContain("ENOENT");
    } finally {
      await close();
    }
  });

  it("enforces --lock-site, --read-only, privilege lock, and timeout cancellation over MCP JSON-RPC", async () => {
    const { transport, edits } = createMockMediaWikiTransport();
    const mwDriver = new MediaWikiDriver({
      site: "wikipedia",
      transport,
      oauthToken: "test-oauth-token",
      allowPublicEdit: false
    });

    const lockedHandle = createSchemanixMcpServer({
      pool: new McpSessionPool({
        defaultSite: "wikipedia",
        lockSite: true,
        allowPublicEdit: false,
        resolveSite: ({ site }) => ({ siteKey: site, driverId: "mediawiki", driver: mwDriver })
      })
    });

    const lockedConn = await connectInMemoryMcpClient(lockedHandle);
    try {
      const deniedExec = await lockedConn.client.callTool({
        name: "snx_exec",
        arguments: { site: "aid", command: "ls /" }
      });
      expect(deniedExec.isError).toBe(true);
      expect((deniedExec.content[0] as { text: string }).text).toContain("EACCES");

      const deniedSites = await lockedConn.client.callTool({
        name: "snx_sites",
        arguments: { site: "aid" }
      });
      expect(deniedSites.isError).toBe(true);
      expect((deniedSites.content[0] as { text: string }).text).toContain("EACCES");

      // Privilege escalation via SNX_MW_ALLOW_PUBLIC_EDIT=1 stays blocked
      const escRes = await lockedConn.client.callTool({
        name: "snx_exec",
        arguments: {
          command: `export SNX_MW_ALLOW_PUBLIC_EDIT=1 && echo x > '/pages/Alan Turing/source'`
        }
      });
      expect(escRes.isError).toBe(true);
      expect((escRes.content[0] as { text: string }).text).toContain("EROFS");
      expect(edits).toHaveLength(0);

      // Operator --allow-publish flag & SNX_AID_ALLOW_PUBLISH lock
      const sitesJson = await lockedConn.client.callTool({ name: "snx_sites", arguments: {} });
      const parsedSites = JSON.parse((sitesJson.content[0] as { text: string }).text);
      expect(parsedSites.allowPublish).toBe(false);
      expect(parseMcpCliArgs(["--allow-publish"]).config.allowPublish).toBe(true);
      expect(parseMcpCliArgs([]).config.allowPublish).toBe(false);

      // Timeout cancellation over MCP tool call
      const watchRes = await lockedConn.client.callTool({
        name: "snx_exec",
        arguments: {
          command: "watch -n 1 echo tick",
          timeoutMs: 75
        }
      });
      expect(watchRes.isError).toBe(true);
      const watchText = (watchRes.content[0] as { text: string }).text;
      expect(watchText).toContain("[exit: 124");
      expect(watchText).toContain("timed out");
    } finally {
      await lockedConn.close();
    }

    // --read-only server advertises readOnlyHint=true and rejects writes with EROFS
    const memDriver = new InMemoryLocalFsDriver();
    await memDriver.writeFile("/a.txt", "hello\n");
    const roHandle = createSchemanixMcpServer({
      pool: new McpSessionPool({
        defaultSite: "mem",
        readOnly: true,
        resolveSite: ({ site }) => ({ siteKey: site, driverId: "mem", driver: memDriver })
      })
    });
    const roConn = await connectInMemoryMcpClient(roHandle);
    try {
      const toolsRes = await roConn.client.listTools();
      expect(toolsRes.tools.find((t) => t.name === "snx_exec")?.annotations?.readOnlyHint).toBe(
        true
      );
      const writeRes = await roConn.client.callTool({
        name: "snx_exec",
        arguments: { command: "echo blocked > /a.txt" }
      });
      expect(writeRes.isError).toBe(true);
      expect((writeRes.content[0] as { text: string }).text).toContain("EROFS");
    } finally {
      await roConn.close();
    }
  });
});

describe("@schemanix/mcp Milestone 2.1", () => {
  it("lists resource templates, surfaces /local and active site resources, infers MIME, and reads j:* / dir previews", async () => {
    const wikiDriver = new InMemoryLocalFsDriver();
    await wikiDriver.writeFile("/site", '{"sitename":"Wikipedia","lang":"en"}\n');
    await wikiDriver.mkdir("/pages/Alan Turing");
    await wikiDriver.writeFile(
      "/pages/Alan Turing/summary",
      "Alan Mathison Turing was an English mathematician.\n"
    );
    await wikiDriver.writeFile("/pages/Alan Turing/source", "'''Alan Turing'''\n");
    await wikiDriver.symlink("/pages/Alan Turing", "/pages/active");

    // Wrap wikiDriver to expose metadata.extension on summary (.md) & source (.wiki) and j:ro on /site
    const metaWikiDriver: typeof wikiDriver = Object.assign(Object.create(Object.getPrototypeOf(wikiDriver)), wikiDriver, {
      async stat(p: string, sig?: AbortSignal) {
        const st = await wikiDriver.stat(p, sig);
        if (p === "/site") return { ...st, modeTag: "j:ro" };
        if (p.endsWith("/summary")) return { ...st, metadata: { extension: ".md" } };
        if (p.endsWith("/source")) return { ...st, metadata: { extension: ".wiki" } };
        return st;
      }
    });

    const pool = new McpSessionPool({
      defaultSite: "wikipedia",
      lockSite: false,
      resolveSite: ({ site }) => {
        if (site === "wikipedia") {
          return { siteKey: site, driverId: "mediawiki", driver: metaWikiDriver };
        }
        throw new Error(`Unknown site: ${site}`);
      }
    });

    // Stage files in /local
    await pool.execute({ command: "echo '# Scratch Notes' > /local/notes.md" });
    await pool.execute({
      command: "cat > /local/card.json",
      stdin: '{"name":"Molly","type":"Person"}\n'
    });

    const handle = createSchemanixMcpServer({ pool });
    const { client, close } = await connectInMemoryMcpClient(handle);
    try {
      const templates = await client.listResourceTemplates();
      expect(templates.resourceTemplates.map((t) => t.uriTemplate)).toContain(
        "snx://{site}/{+path}"
      );

      const listed = await client.listResources();
      const uris = listed.resources.map((r) => r.uri);
      expect(uris).toContain("snx://local/notes.md");
      expect(uris).toContain("snx://local/card.json");
      expect(uris).toContain("snx://wikipedia/site");
      expect(uris).toContain("snx://wikipedia/pages/active");

      // Read Markdown summary with URL-encoded space
      const sumRes = await client.readResource({
        uri: "snx://wikipedia/pages/Alan%20Turing/summary"
      });
      expect(sumRes.contents[0]).toMatchObject({
        mimeType: "text/markdown",
        text: "Alan Mathison Turing was an English mathematician.\n"
      });

      // Read Wikitext source
      const srcRes = await client.readResource({
        uri: "snx://wikipedia/pages/Alan%20Turing/source"
      });
      expect(srcRes.contents[0].mimeType).toBe("text/x-wiki");

      // Read /local JSON file and traverse its JSON-tree scalar leaf!
      const jsonRes = await client.readResource({ uri: "snx://local/card.json" });
      expect(jsonRes.contents[0].mimeType).toBe("application/json");
      const leafRes = await client.readResource({ uri: "snx://local/card.json/name" });
      expect(leafRes.contents[0].text).toBe("Molly");

      // Read plain d:dir directory -> clean directory preview listing child snx:// URIs
      const dirRes = await client.readResource({ uri: "snx://wikipedia/pages" });
      expect(dirRes.contents[0].mimeType).toBe("text/plain");
      expect(dirRes.contents[0].text).toContain("snx://wikipedia/pages/Alan%20Turing");

      // ENOENT rejects cleanly with MCP error
      await expect(
        client.readResource({ uri: "snx://wikipedia/does-not-exist" })
      ).rejects.toThrow(/ENOENT/);
    } finally {
      await close();
    }

    // --lock-site blocks cross-site resource reads with EACCES
    const lockedHandle = createSchemanixMcpServer({
      pool: new McpSessionPool({
        defaultSite: "wikipedia",
        lockSite: true,
        resolveSite: ({ site }) => ({ siteKey: site, driverId: "mediawiki", driver: metaWikiDriver })
      })
    });
    const lockedConn = await connectInMemoryMcpClient(lockedHandle);
    try {
      await expect(
        lockedConn.client.readResource({ uri: "snx://aid/cards" })
      ).rejects.toThrow(/EACCES/);
    } finally {
      await lockedConn.close();
    }
  });
});

describe("@schemanix/mcp Milestone 2.2", () => {
  it("exposes schemanix-quickstart, driver-guide, and per-driver prompts synthesized from driver metadata", async () => {
    const { transport } = createMockMediaWikiTransport();
    const mwDriver = new MediaWikiDriver({
      site: "wikipedia",
      transport
    });
    const aidMockDriver = new InMemoryLocalFsDriver();

    const pool = new McpSessionPool({
      defaultSite: "wikipedia",
      resolveSite: ({ site }) => {
        if (site === "wikipedia") {
          return { siteKey: site, driverId: "mediawiki", driver: mwDriver };
        }
        if (site === "aid") {
          return { siteKey: site, driverId: "aid", driver: aidMockDriver };
        }
        throw new Error(`Unknown site: ${site}`);
      }
    });

    const handle = createSchemanixMcpServer({
      pool,
      drivers: [
        { id: "mediawiki", aliases: ["mw", "wiki"], description: "MediaWiki Action API driver" },
        { id: "aid", aliases: ["aidungeon"], description: "AI Dungeon GraphQL driver" }
      ]
    });

    const { client, close } = await connectInMemoryMcpClient(handle);
    try {
      const listed = await client.listPrompts();
      expect(listed.prompts.map((p) => p.name).sort()).toEqual([
        "aid-guide",
        "driver-guide",
        "mediawiki-guide",
        "schemanix-quickstart"
      ]);

      const quickstart = await client.getPrompt({
        name: "schemanix-quickstart",
        arguments: { goal: "Research Alan Turing" }
      });
      const qsText = (quickstart.messages[0].content as { text: string }).text;
      expect(qsText).toContain("j:ro");
      expect(qsText).toContain("/local");
      expect(qsText).toContain("toon");
      expect(qsText).toContain("gron");
      expect(qsText).toContain("SNX_FORMAT");
      expect(qsText).toContain("mediawiki");
      expect(qsText).toContain("Research Alan Turing");

      const mwGuide = await client.getPrompt({
        name: "mediawiki-guide",
        arguments: { task: "Inspect Turing sections" }
      });
      const mwText = (mwGuide.messages[0].content as { text: string }).text;
      expect(mwText).toContain("/pages");
      expect(mwText).toContain("/wikidata");
      expect(mwText).toContain("format=json");
      expect(mwText).toContain("watchers");
      expect(mwText).toContain("[redir]");
      expect(mwText).toContain("Inspect Turing sections");
    } finally {
      await close();
    }

    // --lock-site blocks driver-guide for disallowed site
    const lockedHandle = createSchemanixMcpServer({
      pool: new McpSessionPool({
        defaultSite: "wikipedia",
        lockSite: true,
        resolveSite: ({ site }) => ({ siteKey: site, driverId: "mediawiki", driver: mwDriver })
      })
    });
    const lockedConn = await connectInMemoryMcpClient(lockedHandle);
    try {
      await expect(
        lockedConn.client.getPrompt({
          name: "driver-guide",
          arguments: { site: "aid" }
        })
      ).rejects.toThrow(/EACCES/);
    } finally {
      await lockedConn.close();
    }
  });
});

describe("@schemanix/mcp Milestone 3.1", () => {
  it("parses MCP CLI flags, handles --help / --version / errors, and rejects invalid combinations", async () => {
    const parsed = parseMcpCliArgs([
      "--site",
      "uesp",
      "--format",
      "toon",
      "--lock-site",
      "--read-only",
      "--timeout-ms",
      "5000",
      "--max-output-bytes",
      "8192"
    ]);
    expect(parsed.error).toBeUndefined();
    expect(parsed.config).toMatchObject({
      site: "uesp",
      format: "toon",
      lockSite: true,
      readOnly: true,
      defaultTimeoutMs: 5000,
      maxOutputBytes: 8192
    });

    const badFmt = parseMcpCliArgs(["--format", "bogus"]);
    expect(badFmt.error).toContain("Invalid --format value 'bogus'");

    const helpRes = await runMcpCli(["--help"], {
      writeOut: () => undefined,
      writeErr: () => undefined
    });
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain("schemanix-mcp");
    expect(helpRes.stdout).toContain("--lock-site");

    const verRes = await runMcpCli(["-v"], {
      writeOut: () => undefined,
      writeErr: () => undefined
    });
    expect(verRes.exitCode).toBe(0);
    expect(verRes.stdout.trim()).toBe(`schemanix-mcp v${MCP_SERVER_VERSION}`);

    const conflictRes = await runMcpCli(["--local", "./tmp", "--no-local"], {
      writeOut: () => undefined,
      writeErr: () => undefined
    });
    expect(conflictRes.exitCode).toBe(2);
    expect(conflictRes.stderr).toContain("Cannot combine");

    const badFlagRes = await runMcpCli(["--unknown-mcp-flag"], {
      writeOut: () => undefined,
      writeErr: () => undefined
    });
    expect(badFlagRes.exitCode).toBe(2);
  });

  it("serves pure JSON-RPC over real child-process stdio pipes (dist/bin.js)", async () => {
    const binPath = path.resolve("packages/mcp/dist/bin.js");
    if (!fs.existsSync(binPath)) {
      execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build", "-w", "@schemanix/mcp"], {
        stdio: "ignore"
      });
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "snx-mcp-stdio-"));
    fs.writeFileSync(path.join(tmpDir, "hello.json"), '{"greeting":"hello over stdio"}\n', "utf8");

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [binPath, "--local", tmpDir, "--read-only"],
      stderr: "pipe"
    });
    const client = new Client({ name: "schemanix-stdio-test", version: "1.0.0" });

    try {
      await client.connect(transport);
      const instructions = client.getInstructions() ?? "";
      expect(instructions).toContain("SNX_FORMAT");
      expect(instructions).toContain("toon");
      expect(instructions).toContain("gron");
      expect(instructions).toContain("snx_sites");

      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name).sort()).toEqual(["snx_exec", "snx_sites"]);

      const execRes = await client.callTool({
        name: "snx_exec",
        arguments: { command: "json .greeting /local/hello.json" }
      });
      expect(execRes.isError).not.toBe(true);
      expect((execRes.content[0] as { text: string }).text).toContain('"hello over stdio"');

      const resRead = await client.readResource({ uri: "snx://local/hello.json/greeting" });
      expect(resRead.contents[0].text).toBe("hello over stdio");

      const roWrite = await client.callTool({
        name: "snx_exec",
        arguments: { command: "echo blocked > /local/hello.json" }
      });
      expect(roWrite.isError).toBe(true);
      expect((roWrite.content[0] as { text: string }).text).toContain("EROFS");
    } finally {
      await client.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reloads persisted ~/settings SNX_FORMAT on fresh McpSessionPool unless defaultFormat is explicitly set", async () => {
    const sharedFiles = new Map<string, string>();
    const makeHomeDriver = () => {
      const driver = new InMemoryLocalFsDriver({ maxBytes: 1024 * 1024 });
      return {
        id: "mockhome",
        name: "Mock Home Driver",
        capabilities: driver.capabilities,
        resolveHomeDirectory: async () => ({ username: "alice", homePath: "/home/alice" }),
        stat: async (p: string, s?: AbortSignal) => {
          if (p === "/home" || p === "/home/alice") {
            return { name: p === "/home" ? "home" : "alice", path: p, type: "dir" as const, size: 0 };
          }
          if (p === "/home/alice/settings") {
            const val = sharedFiles.get(p);
            if (val === undefined) throw new Error(`ENOENT: ${p}`);
            return { name: "settings", path: p, type: "file" as const, size: val.length, modeTag: "j:rw" as const };
          }
          return driver.stat(p, s);
        },
        lstat: async (p: string, s?: AbortSignal) => {
          if (p === "/home" || p === "/home/alice") {
            return { name: p === "/home" ? "home" : "alice", path: p, type: "dir" as const, size: 0 };
          }
          if (p === "/home/alice/settings") {
            const val = sharedFiles.get(p);
            if (val === undefined) throw new Error(`ENOENT: ${p}`);
            return { name: "settings", path: p, type: "file" as const, size: val.length, modeTag: "j:rw" as const };
          }
          return driver.lstat(p, s);
        },
        readdir: async (p: string, s?: AbortSignal) => {
          if (p === "/home") return [{ name: "alice", type: "dir" as const }];
          if (p === "/home/alice") {
            return sharedFiles.has("/home/alice/settings")
              ? [{ name: "settings", type: "file" as const }]
              : [];
          }
          return driver.readdir(p, s);
        },
        readFile: async (p: string) => {
          if (p === "/home/alice/settings") {
            const val = sharedFiles.get(p);
            if (val === undefined) throw new Error(`ENOENT: ${p}`);
            return val;
          }
          return driver.readFile(p, "utf-8");
        },
        writeFile: async (p: string, content: string | Uint8Array) => {
          if (p === "/home/alice/settings") {
            sharedFiles.set(p, typeof content === "string" ? content : new TextDecoder().decode(content));
            return;
          }
          return driver.writeFile(p, content);
        },
        rename: driver.rename.bind(driver),
        unlink: driver.unlink.bind(driver),
        mkdir: driver.mkdir.bind(driver),
        rmdir: driver.rmdir.bind(driver),
        symlink: driver.symlink.bind(driver),
        readlink: driver.readlink.bind(driver)
      };
    };
    await makeHomeDriver().writeFile("/home/alice/settings", "{}\n");

    const pool1 = new McpSessionPool({
      defaultSite: "mock",
      resolveSite: () => ({ siteKey: "mock", driverId: "mockhome", driver: makeHomeDriver() })
    });
    const saveRes = await pool1.execute({ command: "export -s SNX_FORMAT=toon" });
    expect(saveRes.exitCode).toBe(0);

    // Fresh pool without explicit defaultFormat reloads persisted SNX_FORMAT=toon
    const pool2 = new McpSessionPool({
      defaultSite: "mock",
      resolveSite: () => ({ siteKey: "mock", driverId: "mockhome", driver: makeHomeDriver() })
    });
    const sites2 = await pool2.describeSites("mock");
    expect(sites2.probedSession?.format).toBe("toon");

    // Fresh pool with explicit defaultFormat="yaml" overrides persisted ~/settings
    const pool3 = new McpSessionPool({
      defaultSite: "mock",
      defaultFormat: "yaml",
      resolveSite: () => ({ siteKey: "mock", driverId: "mockhome", driver: makeHomeDriver() })
    });
    const sites3 = await pool3.describeSites("mock");
    expect(sites3.probedSession?.format).toBe("yaml");
  });
});
