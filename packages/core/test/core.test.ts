import { describe, expect, it, vi } from "vitest";
import {
  FetchGraphQLTransport,
  FetchHttpTransport,
  InodeCache,
  SchemanixVFS,
  TokenBucketLimiter,
  VFSError,
  basename,
  collectCursorPages,
  dirname,
  fetchBinaryAsset,
  isJsonModeTag,
  normalizePath,
  resolvePath,
  type DriverCapabilities,
  type SchemanixDriver,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";

type MockNode =
  | { type: "directory"; children: Map<string, MockNode> }
  | { type: "file"; content: string; entityId?: string }
  | { type: "symlink"; target: string };

class MemoryMockDriver implements SchemanixDriver {
  readonly id: string;
  readonly name: string;
  readonly capabilities: DriverCapabilities = { supportsRename: true, supportsSymlinks: true };
  readonly root: { type: "directory"; children: Map<string, MockNode> } = {
    type: "directory",
    children: new Map()
  };

  constructor(id: string, name = id) {
    this.id = id;
    this.name = name;
  }

  addDir(path: string): void {
    const parts = normalizePath(path).slice(1).split("/").filter(Boolean);
    let curr = this.root;
    for (const seg of parts) {
      let next = curr.children.get(seg);
      if (!next) {
        next = { type: "directory", children: new Map() };
        curr.children.set(seg, next);
      }
      if (next.type !== "directory") throw VFSError.enotdir(path);
      curr = next;
    }
  }

  addFile(path: string, content: string, entityId?: string): void {
    this.addDir(dirname(path));
    const parent = this.lookup(dirname(path));
    if (!parent || parent.type !== "directory") throw VFSError.enotdir(dirname(path));
    parent.children.set(basename(path), { type: "file", content, entityId });
  }

  addSymlink(path: string, target: string): void {
    this.addDir(dirname(path));
    const parent = this.lookup(dirname(path));
    if (!parent || parent.type !== "directory") throw VFSError.enotdir(dirname(path));
    parent.children.set(basename(path), { type: "symlink", target });
  }

  private lookup(path: string): MockNode | undefined {
    const norm = normalizePath(path);
    if (norm === "/") return this.root;
    let curr: MockNode = this.root;
    for (const seg of norm.slice(1).split("/")) {
      if (curr.type !== "directory") return undefined;
      const next = curr.children.get(seg);
      if (!next) return undefined;
      curr = next;
    }
    return curr;
  }

  async lstat(path: string): Promise<VFSStat> {
    const node = this.lookup(path);
    if (!node) throw VFSError.enoent(path);
    if (node.type === "directory") return { type: "directory", size: 0, mtime: new Date(0) };
    if (node.type === "symlink") {
      return { type: "symlink", size: node.target.length, mtime: new Date(0), target: node.target };
    }
    return {
      type: "file",
      size: new TextEncoder().encode(node.content).length,
      mtime: new Date(0),
      entityId: node.entityId
    };
  }

  async stat(path: string): Promise<VFSStat> {
    return this.lstat(path);
  }

  async readdir(path: string): Promise<VFSDirEntry[]> {
    const node = this.lookup(path);
    if (!node) throw VFSError.enoent(path);
    if (node.type !== "directory") throw VFSError.enotdir(path);
    const out: VFSDirEntry[] = [];
    for (const [name, child] of node.children) {
      if (child.type === "directory") out.push({ name, type: "directory", size: 0 });
      else if (child.type === "symlink") out.push({ name, type: "symlink", target: child.target });
      else out.push({ name, type: "file", size: child.content.length, entityId: child.entityId });
    }
    return out;
  }

  async readFile(path: string, _encoding?: VFSEncoding): Promise<string> {
    const node = this.lookup(path);
    if (!node) throw VFSError.enoent(path);
    if (node.type !== "file") throw VFSError.eisdir(path);
    return node.content;
  }

  async writeFile(path: string, content: string | Uint8Array): Promise<void> {
    const text = typeof content === "string" ? content : new TextDecoder().decode(content);
    this.addFile(path, text);
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const node = this.lookup(oldPath);
    if (!node) throw VFSError.enoent(oldPath);
    const parentOld = this.lookup(dirname(oldPath));
    if (parentOld && parentOld.type === "directory") {
      parentOld.children.delete(basename(oldPath));
    }
    this.addDir(dirname(newPath));
    const parentNew = this.lookup(dirname(newPath));
    if (parentNew && parentNew.type === "directory") {
      parentNew.children.set(basename(newPath), node);
    }
  }

  async unlink(path: string): Promise<void> {
    const parent = this.lookup(dirname(path));
    if (!parent || parent.type !== "directory" || !parent.children.delete(basename(path))) {
      throw VFSError.enoent(path);
    }
  }

  async mkdir(path: string): Promise<void> {
    this.addDir(path);
  }

  async rmdir(path: string): Promise<void> {
    await this.unlink(path);
  }

  async symlink(target: string, linkPath: string): Promise<void> {
    this.addSymlink(linkPath, target);
  }

  async readlink(linkPath: string): Promise<string> {
    const node = this.lookup(linkPath);
    if (!node) throw VFSError.enoent(linkPath);
    if (node.type !== "symlink") throw VFSError.einval(linkPath);
    return node.target;
  }
}

describe("@schemanix/core", () => {
  it("constructs standardized POSIX VFS errors", () => {
    const enoent = VFSError.enoent("/adventures/missing");
    expect(enoent).toBeInstanceOf(VFSError);
    expect(enoent.code).toBe("ENOENT");
    expect(enoent.path).toBe("/adventures/missing");

    expect(VFSError.erofs("/articles/Physics.md").code).toBe("EROFS");
    expect(VFSError.enotsup("mkdir", "/issues/142").code).toBe("ENOTSUP");
    expect(VFSError.e2big("/home").code).toBe("E2BIG");
    expect(isJsonModeTag("j:rw")).toBe(true);
    expect(isJsonModeTag("j:pub")).toBe(true);
    expect(isJsonModeTag("d:dir")).toBe(false);
    expect(isJsonModeTag("f:rw")).toBe(false);
  });

  it("normalizes and resolves POSIX paths", () => {
    expect(normalizePath("/a//b/./c/../d/")).toBe("/a/b/d");
    expect(normalizePath("/../../..")).toBe("/");
    expect(resolvePath("/adventures/active", "../trash")).toBe("/adventures/trash");
    expect(resolvePath("/adventures", "~/scenarios", "/home")).toBe("/home/scenarios");
    expect(resolvePath("/adventures", "~", "/")).toBe("/");
  });

  it("evicts LRU entries, expires TTLs, and invalidates descendants in InodeCache", () => {
    let clock = 1000;
    const cache = new InodeCache({ maxEntries: 2, ttlMs: 500, now: () => clock });
    cache.set("a", 1);
    cache.set("b", 2);
    expect(cache.get("a")).toBe(1); // touch 'a' so 'b' becomes LRU
    cache.set("c", 3);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(1);

    clock += 600;
    expect(cache.get("a")).toBeUndefined();

    cache.setDir("/adventures/adv1/cards", [{ name: "Molly.yaml", type: "file", entityId: "42" }]);
    cache.setStat("/adventures/adv1/cards/Molly.yaml", { type: "file", size: 10, mtime: new Date(0) });
    expect(cache.getEntityId("/adventures/adv1/cards/Molly.yaml")).toBe("42");

    cache.invalidatePath("/adventures/adv1/cards");
    expect(cache.getDir("/adventures/adv1/cards")).toBeUndefined();
    expect(cache.getStat("/adventures/adv1/cards/Molly.yaml")).toBeUndefined();
    expect(cache.getEntityId("/adventures/adv1/cards/Molly.yaml")).toBeUndefined();
  });

  it("routes mounts by longest prefix, resolves symlinks, and catches ELOOP", async () => {
    const vfs = new SchemanixVFS();
    const rootDriver = new MemoryMockDriver("root");
    const localDriver = new MemoryMockDriver("local");

    rootDriver.addFile("/adventures/adv1/cards/Molly.yaml", "title: Molly", "card-1");
    rootDriver.addSymlink("/adventures/active", "/adventures/adv1");
    rootDriver.addSymlink("/adventures/adv1/cards/by-type/Person/Molly.yaml", "../../Molly.yaml");
    rootDriver.addSymlink("/loopA", "/loopB");
    rootDriver.addSymlink("/loopB", "/loopA");

    localDriver.addFile("/backup.yaml", "title: Backup");

    vfs.mount("/", rootDriver);
    vfs.mount("/local", localDriver);

    // Mount points appear in root listing
    const rootEntries = await vfs.readdir("/");
    expect(rootEntries.map((e) => e.name)).toContain("local");
    expect(rootEntries.map((e) => e.name)).toContain("adventures");

    // Longest-prefix routing to /local
    expect(await vfs.readFile("/local/backup.yaml")).toBe("title: Backup");

    // Symlink resolution (absolute + relative)
    expect(await vfs.readFile("/adventures/active/cards/by-type/Person/Molly.yaml")).toBe(
      "title: Molly"
    );

    // lstat vs stat
    const linkStat = await vfs.lstat("/adventures/active");
    expect(linkStat.type).toBe("symlink");
    expect(await vfs.readlink("/adventures/active")).toBe("/adventures/adv1");

    const targetStat = await vfs.stat("/adventures/active");
    expect(targetStat.type).toBe("directory");

    // Circular symlink detection
    await expect(vfs.stat("/loopA")).rejects.toMatchObject({ code: "ELOOP" });
  });

  it("sends x-gql-operation-name header and surfaces GraphQL errors in FetchGraphQLTransport", async () => {
    let capturedHeaders: Record<string, string> = {};
    const transport = new FetchGraphQLTransport({
      endpoint: "https://example.test/graphql",
      getAuthHeader: async () => "firebase test-jwt",
      fetchImpl: async (_url, init) => {
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
      }
    });

    const data = await transport.request<{ ok: boolean }>("TestQuery", "query TestQuery { ok }");
    expect(data.ok).toBe(true);
    expect(capturedHeaders["x-gql-operation-name"]).toBe("TestQuery");
    expect(capturedHeaders["Authorization"]).toBe("firebase test-jwt");

    const errorTransport = new FetchGraphQLTransport({
      endpoint: "https://example.test/graphql",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ errors: [{ message: "Not authorized", extensions: { code: "UNAUTHENTICATED" } }] }),
          { status: 200 }
        )
    });

    await expect(errorTransport.request("FailQuery", "query FailQuery { x }")).rejects.toThrow(
      /UNAUTHENTICATED.*Not authorized/
    );
  });

  it("enforces burst, concurrency, FIFO order, and AbortSignal cancellation in TokenBucketLimiter", async () => {
    vi.useFakeTimers();
    try {
      const limiter = new TokenBucketLimiter({
        requestsPerSecond: 10,
        burstCapacity: 2,
        maxConcurrent: 1,
        now: () => Date.now()
      });

      const order: string[] = [];
      let peakConcurrent = 0;

      const makeTask = (label: string, delayMs = 10) => async () => {
        peakConcurrent = Math.max(peakConcurrent, limiter.activeRequests);
        order.push(`start:${label}`);
        await new Promise((r) => setTimeout(r, delayMs));
        order.push(`end:${label}`);
        return label;
      };

      const abortController = new AbortController();
      const p1 = limiter.schedule(makeTask("A", 10));
      const p2 = limiter.schedule(makeTask("B", 10));
      const pAborted = limiter.schedule(makeTask("ABORT", 10), abortController.signal);
      const p3 = limiter.schedule(makeTask("C", 10));

      expect(limiter.activeRequests).toBe(1);
      expect(limiter.pendingCount).toBe(3);

      abortController.abort();
      await expect(pAborted).rejects.toMatchObject({ code: "EINTR" });

      await vi.advanceTimersByTimeAsync(250);
      expect(await Promise.all([p1, p2, p3])).toEqual(["A", "B", "C"]);
      expect(peakConcurrent).toBe(1);
      expect(order).toEqual([
        "start:A",
        "end:A",
        "start:B",
        "end:B",
        "start:C",
        "end:C"
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("throttles VFS mutations per-driver unless disableRateLimiting is true", async () => {
    vi.useFakeTimers();
    try {
      const throttledDriver = new MemoryMockDriver("throttled");
      (throttledDriver as { capabilities: DriverCapabilities }).capabilities = {
        supportsRename: true,
        supportsSymlinks: true,
        maxRequestsPerSecond: 2
      };

      const vfs = new SchemanixVFS();
      vfs.mount("/slow", throttledDriver);

      let completed = 0;
      const writes = [1, 2, 3, 4].map((n) =>
        vfs.writeFile(`/slow/f${n}.txt`, `v${n}`).then(() => {
          completed++;
        })
      );

      // Burst capacity is ceil(2) = 2, so 2 complete right away and 2 wait for refill
      await vi.advanceTimersByTimeAsync(0);
      expect(completed).toBe(2);

      await vi.advanceTimersByTimeAsync(1100);
      await Promise.all(writes);
      expect(completed).toBe(4);

      const unthrottledVfs = new SchemanixVFS({ disableRateLimiting: true });
      unthrottledVfs.mount("/slow", throttledDriver);
      let fastCompleted = 0;
      await Promise.all(
        [1, 2, 3, 4].map((n) =>
          unthrottledVfs.writeFile(`/slow/u${n}.txt`, `v${n}`).then(() => {
            fastCompleted++;
          })
        )
      );
      expect(fastCompleted).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("exposes universal JSON-tree traversal, raw scalar leaves, and typed writes across mounts", async () => {
    const vfs = new SchemanixVFS();
    const localDriver = new MemoryMockDriver("local");
    const roDriver = new MemoryMockDriver("ro");
    (roDriver as { capabilities: DriverCapabilities }).capabilities = { readOnly: true };

    const cscpFrame = "molly\u200B\uFE00\uFE0F\u{E0100}end";
    const sampleDoc = {
      title: "Molly",
      count: 3,
      isPinned: true,
      keys: cscpFrame,
      nested: {
        tags: ["hero", "healer"],
        empty: null
      }
    };
    localDriver.addFile("/config.json", JSON.stringify(sampleDoc, null, 2));
    roDriver.addFile("/readonly.json", JSON.stringify({ flag: true, name: "Static" }));

    vfs.mount("/local", localDriver);
    vfs.mount("/ro", roDriver);

    // .json files automatically receive j:rw / j:ro modeTags
    expect((await vfs.stat("/local/config.json")).modeTag).toBe("j:rw");
    expect((await vfs.stat("/ro/readonly.json")).modeTag).toBe("j:ro");

    const localEntries = await vfs.readdir("/local");
    expect(localEntries.find((e) => e.name === "config.json")?.modeTag).toBe("j:rw");

    // readdir traverses into JSON objects and arrays preserving order
    const docEntries = await vfs.readdir("/local/config.json");
    expect(docEntries.map((e) => e.name)).toEqual(["title", "count", "isPinned", "keys", "nested"]);
    expect(docEntries.find((e) => e.name === "nested")?.modeTag).toBe("j:rw");
    expect(docEntries.find((e) => e.name === "title")?.modeTag).toBe("f:rw");

    const arrEntries = await vfs.readdir("/local/config.json/nested/tags");
    expect(arrEntries.map((e) => e.name)).toEqual(["0", "1"]);
    expect(await vfs.readFile("/local/config.json/nested/tags/1")).toBe("healer");

    // Scalar leaves return raw unescaped bytes (no quotes, bit-exact CSCP frames)
    expect(await vfs.readFile("/local/config.json/keys")).toBe(cscpFrame);
    const bin = (await vfs.readFile("/local/config.json/keys", "binary")) as Uint8Array;
    expect(bin).toEqual(new TextEncoder().encode(cscpFrame));
    expect(await vfs.readFile("/local/config.json/count")).toBe("3");
    expect(await vfs.readFile("/local/config.json/isPinned")).toBe("true");
    expect(await vfs.readFile("/local/config.json/nested/empty")).toBe("null");
    await expect(vfs.readdir("/local/config.json/keys")).rejects.toMatchObject({ code: "ENOTDIR" });

    // Typed leaf writes preserve types and update parent JSON atomically
    await vfs.writeFile("/local/config.json/isPinned", "false\n");
    await vfs.writeFile("/local/config.json/count", "42");
    await vfs.writeFile("/local/config.json/nested/extra", "hello world");
    await expect(vfs.writeFile("/local/config.json/count", "not-a-number")).rejects.toMatchObject({
      code: "EINVAL"
    });

    const updatedRoot = JSON.parse((await vfs.readFile("/local/config.json")) as string);
    expect(updatedRoot.isPinned).toBe(false);
    expect(updatedRoot.count).toBe(42);
    expect(updatedRoot.nested.extra).toBe("hello world");

    // Intra-document rename and unlink
    await vfs.rename("/local/config.json/nested/extra", "/local/config.json/nested/renamed");
    expect(await vfs.readFile("/local/config.json/nested/renamed")).toBe("hello world");
    await expect(vfs.stat("/local/config.json/nested/extra")).rejects.toMatchObject({ code: "ENOENT" });

    await vfs.unlink("/local/config.json/nested/renamed");
    await expect(vfs.stat("/local/config.json/nested/renamed")).rejects.toMatchObject({ code: "ENOENT" });

    // Read-only mount enforces EROFS on JSON leaf writes
    await expect(vfs.writeFile("/ro/readonly.json/flag", "false")).rejects.toMatchObject({
      code: "EROFS"
    });
  });

  it("invalidates only the target VFS path (including symlink-resolved alias & driver hook) in invalidatePath", async () => {
    const driverInvalidated: string[] = [];
    const rootDriver = new MemoryMockDriver("root");
    rootDriver.addFile("/adventures/adv1/actionWindow", '[{"id":"a1"}]');
    rootDriver.addFile("/adventures/adv1/memory", "Stay sharp.");
    rootDriver.addFile("/unrelated/other.txt", "keep cached");
    rootDriver.addSymlink("/adventures/active", "/adventures/adv1");
    (rootDriver as SchemanixDriver).invalidatePath = (p: string) => {
      driverInvalidated.push(p);
    };

    const vfs = new SchemanixVFS({ cacheTtlMs: 60_000, disableRateLimiting: true });
    vfs.mount("/", rootDriver);

    await vfs.stat("/adventures/active/actionWindow");
    await vfs.stat("/adventures/adv1/actionWindow");
    await vfs.stat("/unrelated/other.txt");
    expect(vfs.cache.getStat("/adventures/active/actionWindow")).toBeDefined();
    expect(vfs.cache.getStat("/adventures/adv1/actionWindow")).toBeDefined();
    expect(vfs.cache.getStat("/unrelated/other.txt")).toBeDefined();

    // Target path invalidation drops only target + its symlink-resolved target and notifies driver
    vfs.invalidatePath("/adventures/active/actionWindow");
    expect(vfs.cache.getStat("/adventures/active/actionWindow")).toBeUndefined();
    expect(vfs.cache.getStat("/adventures/adv1/actionWindow")).toBeUndefined();
    expect(vfs.cache.getStat("/unrelated/other.txt")).toBeDefined();
    expect(driverInvalidated).toEqual([
      "/adventures/active/actionWindow",
      "/adventures/adv1/actionWindow"
    ]);

    // Renaming a symlink target clears cached symlinks pointing to it
    await vfs.readlink("/adventures/active");
    expect(vfs.cache.getLink("/adventures/active")).toBe("/adventures/adv1");
    await vfs.rename("/adventures/adv1", "/adventures/adv1_renamed");
    expect(vfs.cache.getLink("/adventures/active")).toBeUndefined();
  });

  it("supports configurable operationNameHeader in FetchGraphQLTransport and FetchHttpTransport headers/cookies/abort", async () => {
    let gqlHeaders: Record<string, string> = {};
    const corsSafeGql = new FetchGraphQLTransport({
      endpoint: "https://api.example.test/graphql",
      operationNameHeader: false,
      fetchImpl: async (_url, init) => {
        gqlHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response(JSON.stringify({ data: { ok: 1 } }), { status: 200 });
      }
    });
    expect(await corsSafeGql.request<{ ok: number }>("Viewer", "query Viewer { ok }")).toEqual({ ok: 1 });
    expect("x-gql-operation-name" in gqlHeaders).toBe(false);

    let customGqlHeaders: Record<string, string> = {};
    const customGql = new FetchGraphQLTransport({
      endpoint: "https://api.example.test/graphql",
      operationNameHeader: "x-apollo-operation-name",
      fetchImpl: async (_url, init) => {
        customGqlHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response(JSON.stringify({ data: { ok: 2 } }), { status: 200 });
      }
    });
    expect(await customGql.request<{ ok: number }>("Viewer", "query Viewer { ok }")).toEqual({ ok: 2 });
    expect(customGqlHeaders["x-apollo-operation-name"]).toBe("Viewer");

    let seenHttpHeaders: Headers | null = null;
    const savedCookies: string[] = [];
    const http = new FetchHttpTransport({
      userAgent: "SchemanixTest/0.6.1",
      apiUserAgent: "SchemanixApi/0.6.1",
      getAuthHeaders: async () => ({ Authorization: "Bearer tok-123" }),
      getCookieHeader: () => "session=abc",
      onSetCookie: (_url, cookies) => {
        savedCookies.push(...cookies);
      },
      fetchImpl: async (_url, init) => {
        seenHttpHeaders = new Headers(init?.headers);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "set-cookie": "session=xyz; Path=/" }
        });
      }
    });

    const res = await http.fetch("https://wiki.example.test/w/api.php");
    expect(res.status).toBe(200);
    expect(seenHttpHeaders!.get("user-agent")).toBe("SchemanixTest/0.6.1");
    expect(seenHttpHeaders!.get("api-user-agent")).toBe("SchemanixApi/0.6.1");
    expect(seenHttpHeaders!.get("authorization")).toBe("Bearer tok-123");
    expect(seenHttpHeaders!.get("cookie")).toBe("session=abc");
    expect(savedCookies).toEqual(["session=xyz; Path=/"]);

    const aborted = new AbortController();
    aborted.abort(new Error("cancelled"));
    await expect(
      http.fetch("https://wiki.example.test/w/api.php", { signal: aborted.signal })
    ).rejects.toThrow("cancelled");
  });

  it("delegates resolveHomeDirectory (authenticated & anonymous) and completePath through SchemanixVFS", async () => {
    const authDriver = new MemoryMockDriver("auth-root");
    (authDriver as SchemanixDriver).resolveHomeDirectory = async () => ({
      username: "ada",
      homePath: "/home/ada"
    });
    authDriver.addDir("/pages");
    (authDriver as SchemanixDriver).completePath = async (dirPath, prefix) => {
      if (dirPath === "/pages" && prefix === "Alan") {
        return ["Alan Turing/", "Alan Kay/"];
      }
      return null;
    };

    const vfs = new SchemanixVFS();
    vfs.mount("/", authDriver);
    expect(await vfs.resolveHomeDirectory()).toEqual({ username: "ada", homePath: "/home/ada" });
    expect(await vfs.completePath("/pages", "Alan")).toEqual(["Alan Turing/", "Alan Kay/"]);
    expect(vfs.getDriverForPath("/pages")).toBe(authDriver);

    const anonDriver = new MemoryMockDriver("anon-root");
    (anonDriver as SchemanixDriver).resolveHomeDirectory = async () => null;
    const anonVfs = new SchemanixVFS();
    anonVfs.mount("/", anonDriver);
    expect(await anonVfs.resolveHomeDirectory()).toBeNull();
  });

  it("fetches binary assets with fallback URLs, POSIX error mapping, and AbortSignal", async () => {
    const seenUrls: string[] = [];
    const transport = new FetchHttpTransport({
      fetchImpl: async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        seenUrls.push(url);
        if (url.includes("primary")) {
          return new Response("missing", { status: 404 });
        }
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { "content-type": "image/png" }
        });
      }
    });

    const asset = await fetchBinaryAsset(
      transport,
      ["https://cdn.example.test/primary.png", "https://cdn.example.test/fallback.png"],
      undefined,
      "/images/test/file"
    );
    expect(seenUrls).toEqual([
      "https://cdn.example.test/primary.png",
      "https://cdn.example.test/fallback.png"
    ]);
    expect(Array.from(asset.bytes)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(asset.contentType).toBe("image/png");

    const deniedTransport = new FetchHttpTransport({
      fetchImpl: async () => new Response("denied", { status: 403 })
    });
    await expect(
      fetchBinaryAsset(deniedTransport, ["https://cdn.example.test/secret.png"], undefined, "/images/secret")
    ).rejects.toMatchObject({ code: "EACCES" });

    const aborted = new AbortController();
    aborted.abort();
    await expect(
      fetchBinaryAsset(transport, ["https://cdn.example.test/fallback.png"], aborted.signal, "/images/aborted")
    ).rejects.toMatchObject({ code: "EINTR" });
  });

  it("collects bounded Relay-style cursor pages and deduplicates concurrent InodeCache.getOrLoad", async () => {
    const pages: Record<string, { items: number[]; endCursor: string | null; hasNextPage: boolean }> = {
      START: { items: [1, 2], endCursor: "c1", hasNextPage: true },
      c1: { items: [3, 4], endCursor: "c2", hasNextPage: true },
      c2: { items: [5, 6], endCursor: null, hasNextPage: false }
    };
    const requestedCursors: Array<string | null> = [];
    const collected = await collectCursorPages(
      async (cursor) => {
        requestedCursors.push(cursor);
        return pages[cursor ?? "START"];
      },
      { limit: 3 }
    );
    expect(requestedCursors).toEqual([null, "c1"]);
    expect(collected.items).toEqual([1, 2, 3]);
    expect(collected.hasNextPage).toBe(true);

    const cache = new InodeCache({ ttlMs: 1000 });
    let loads = 0;
    const loader = async () => {
      loads += 1;
      await new Promise((r) => setTimeout(r, 10));
      return { ok: loads };
    };
    const [a, b] = await Promise.all([cache.getOrLoad("k1", loader), cache.getOrLoad("k1", loader)]);
    const c = await cache.getOrLoad("k1", loader);
    expect(loads).toBe(1);
    expect(a).toEqual({ ok: 1 });
    expect(b).toEqual({ ok: 1 });
    expect(c).toEqual({ ok: 1 });
  });
});
