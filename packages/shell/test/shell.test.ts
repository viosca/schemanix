import { describe, expect, it, vi } from "vitest";
import {
  SchemanixVFS,
  VFSError,
  dirname,
  normalizePath,
  splitPath,
  type GraphQLTransport,
  type SchemanixDriver,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";
import { AidDriver, parseStoryCardJson } from "@schemanix/driver-aid";
import {
  ShellSession,
  UnbashParser,
  matchGlob,
  parsePosixFlags,
  shellQuoteName,
  type ArchiveDownloadPayload,
  type BatchProgressEvent,
  type EditorOpenOptions,
  type PagerAction
} from "@schemanix/shell";

class MemoryHostDriver implements SchemanixDriver {
  readonly id = "local-mem";
  readonly name = "Memory Host Driver";
  readonly capabilities = { readOnly: false, supportsRename: true, supportsSymlinks: false, supportsMkdir: true };
  private readonly nodes = new Map<string, { kind: "dir" } | { kind: "file"; content: string }>([
    ["/", { kind: "dir" }]
  ]);

  async stat(path: string): Promise<VFSStat> {
    const norm = normalizePath(path);
    const node = this.nodes.get(norm);
    if (!node) throw VFSError.enoent(path);
    return node.kind === "dir"
      ? { type: "directory", size: 0, mtime: new Date(0) }
      : { type: "file", size: new TextEncoder().encode(node.content).length, mtime: new Date(0) };
  }
  async lstat(path: string): Promise<VFSStat> {
    return this.stat(path);
  }
  async readdir(path: string): Promise<VFSDirEntry[]> {
    const norm = normalizePath(path);
    const node = this.nodes.get(norm);
    if (!node) throw VFSError.enoent(path);
    if (node.kind !== "dir") throw VFSError.enotdir(path);
    const prefix = norm === "/" ? "/" : `${norm}/`;
    const out: VFSDirEntry[] = [];
    for (const [k, v] of this.nodes.entries()) {
      if (k === "/" || !k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      if (!rest || rest.includes("/")) continue;
      out.push({ name: rest, type: v.kind === "dir" ? "directory" : "file" });
    }
    return out;
  }
  async readFile(path: string, encoding: VFSEncoding = "utf-8"): Promise<string | Uint8Array> {
    const node = this.nodes.get(normalizePath(path));
    if (!node) throw VFSError.enoent(path);
    if (node.kind === "dir") throw VFSError.eisdir(path);
    return encoding === "binary" ? new TextEncoder().encode(node.content) : node.content;
  }
  async readlink(linkPath: string): Promise<string> {
    throw VFSError.enotsup("readlink", linkPath);
  }
  async writeFile(path: string, content: string | Uint8Array): Promise<void> {
    const norm = normalizePath(path);
    let cur = "/";
    for (const seg of splitPath(dirname(norm))) {
      cur = cur === "/" ? `/${seg}` : `${cur}/${seg}`;
      const existing = this.nodes.get(cur);
      if (!existing) {
        this.nodes.set(cur, { kind: "dir" });
      } else if (existing.kind !== "dir") {
        throw VFSError.enotdir(path);
      }
    }
    const text = typeof content === "string" ? content : new TextDecoder().decode(content);
    this.nodes.set(norm, { kind: "file", content: text });
  }
  async rename(oldPath: string, newPath: string): Promise<void> {
    const oldNorm = normalizePath(oldPath);
    const node = this.nodes.get(oldNorm);
    if (!node) throw VFSError.enoent(oldPath);
    this.nodes.delete(oldNorm);
    this.nodes.set(normalizePath(newPath), node);
  }
  async unlink(path: string): Promise<void> {
    const norm = normalizePath(path);
    if (!this.nodes.has(norm)) throw VFSError.enoent(path);
    this.nodes.delete(norm);
  }
  async mkdir(path: string): Promise<void> {
    const norm = normalizePath(path);
    if (this.nodes.has(norm)) throw VFSError.eexist(path);
    if (!this.nodes.has(dirname(norm))) throw VFSError.enoent(path);
    this.nodes.set(norm, { kind: "dir" });
  }
  async rmdir(path: string): Promise<void> {
    const norm = normalizePath(path);
    const node = this.nodes.get(norm);
    if (!node) throw VFSError.enoent(path);
    if (node.kind !== "dir") throw VFSError.enotdir(path);
    const prefix = `${norm}/`;
    for (const k of this.nodes.keys()) {
      if (k.startsWith(prefix)) throw VFSError.eexist(path);
    }
    this.nodes.delete(norm);
  }
  async symlink(_target: string, linkPath: string): Promise<void> {
    throw VFSError.enotsup("symlink", linkPath);
  }
}

function createTestSession(options: {
  confirm?: (promptText: string) => Promise<boolean>;
  openEditor?: (
    filePath: string,
    initialContent: string,
    signal?: AbortSignal,
    editorOptions?: EditorOpenOptions
  ) => Promise<string | null>;
} = {}) {
  const adv = {
    id: "a1",
    shortId: "ADV1",
    title: "Night City",
    memory: "Case works in Chiba City with silver cyberware.",
    authorsNote: "Cyberpunk noir.",
    state: {
      instructions: { type: "custom", custom: "Stay gritty." },
      storySummary: ""
    },
    storyCards: [
      {
        id: "c1",
        title: "Molly",
        type: "Person",
        keys: "molly, herbalist, razor",
        value: "A quiet herbalist apprentice carrying a silver satchel.",
        description: "",
        isPinned: true,
        useForCharacterCreation: false
      },
      {
        id: "c2",
        title: "Chiba Clinic",
        type: "Location",
        keys: "clinic, chiba",
        value: "A neon-lit back-alley clinic.",
        description: "",
        isPinned: false,
        useForCharacterCreation: false
      }
    ],
    actionWindow: [{ id: "act1", type: "story", text: "Rain falls over the sprawl." }]
  };

  const transport: GraphQLTransport = {
    async request<T>(operationName: string, _query: string, variables: Record<string, unknown> = {}): Promise<T> {
      if (operationName === "UserContextGetUser") {
        return {
          user: {
            id: "u1",
            username: "viosca",
            continueAdventure: { shortId: "ADV1", title: "Night City" }
          }
        } as T;
      }
      if (operationName === "SearchMyContent") {
        const input = (variables.input ?? {}) as { contentType?: string };
        return {
          search: {
            items:
              input.contentType === "adventure"
                ? [{ id: "a1", shortId: "ADV1", title: "Night City", editedAt: "2026-11-24T12:00:00Z" }]
                : []
          }
        } as T;
      }
      if (operationName === "GetGameplayAdventure") {
        return { adventure: adv } as T;
      }
      if (operationName === "GetAdventureScripts") {
        return { adventureScripts: [] } as T;
      }
      if (operationName === "CreateStoryCard") {
        const input = variables.input as any;
        const card = {
          id: input.id,
          title: input.title,
          type: input.type,
          keys: input.keys,
          value: input.value,
          description: input.description,
          isPinned: input.isPinned,
          useForCharacterCreation: input.useForCharacterCreation
        };
        adv.storyCards.push(card);
        return { createStoryCard: { code: "SUCCESS", success: true, storyCard: card } } as T;
      }
      if (operationName === "UpdateStoryCard") {
        const input = variables.input as any;
        const card = adv.storyCards.find((c) => String(c.id) === String(input.id));
        if (!card) throw new Error("Card not found");
        Object.assign(card, {
          title: input.title,
          type: input.type,
          keys: input.keys,
          value: input.value,
          description: input.description,
          isPinned: input.isPinned
        });
        return { updateStoryCard: { code: "SUCCESS", success: true, storyCard: card } } as T;
      }
      if (operationName === "DeleteStoryCard") {
        const input = variables.input as any;
        adv.storyCards = adv.storyCards.filter((c) => String(c.id) !== String(input.id));
        return { deleteStoryCard: { code: "SUCCESS", success: true } } as T;
      }
      if (operationName === "UpdateAdventurePlot") {
        const input = variables.input as any;
        if (input.memory !== undefined) adv.memory = input.memory;
        if (input.authorsNote !== undefined) adv.authorsNote = input.authorsNote;
        return { updateAdventurePlot: { code: "SUCCESS", success: true, adventure: adv } } as T;
      }
      throw new Error(`Unexpected GQL op: ${operationName}`);
    }
  };

  const vfs = new SchemanixVFS();
  vfs.mount("/", new AidDriver({ transport, activeAdventureShortId: "ADV1" }));
  return new ShellSession({
    vfs,
    user: "viosca",
    home: "/home/viosca",
    cwd: "/home/viosca",
    color: false,
    confirm: options.confirm,
    openEditor: options.openEditor
  });
}

describe("@schemanix/shell", () => {
  it("parses pipelines and redirections into normalized Shell IR via unbash", () => {
    const parser = new UnbashParser();
    const statements = parser.parse('cat Molly.yaml | grep -i "herbalist" > out.txt');

    expect(statements).toHaveLength(1);
    expect(statements[0].pipelines).toHaveLength(1);
    const cmds = statements[0].pipelines[0].commands;
    expect(cmds).toHaveLength(2);
    expect(cmds[0]).toMatchObject({ name: "cat", args: ["Molly.yaml"], redirects: [] });
    expect(cmds[1]).toMatchObject({
      name: "grep",
      args: ["-i", "herbalist"],
      redirects: [{ kind: ">", target: "out.txt", fd: undefined }]
    });
  });

  it("matches Bash glob patterns via picomatch", () => {
    expect(matchGlob("*.yaml", ["Molly.yaml", "High_Keep.yaml", "memory.txt"])).toEqual([
      "Molly.yaml",
      "High_Keep.yaml"
    ]);
  });

  it("parses clustered POSIX flags and dot-paths via ungetopt POSIX mode", () => {
    const res = parsePosixFlags(["-la", "..", "Molly.yaml"], {
      "long|l": false,
      "all|a": false
    });
    expect(res.flags.long).toBe(true);
    expect(res.flags.all).toBe(true);
    expect(res.isPresent("long")).toBe(true);
    expect(res.isPresent("missing")).toBe(false);
    expect(res.operands).toEqual(["..", "Molly.yaml"]);
    expect(res.errors).toEqual([]);
  });

  it("supports cd, pwd, ls columns & -l, symlinks, cat, globs, and grep pipelines", async () => {
    const session = createTestSession();

    expect((await session.execute("pwd")).stdout).toBe("/home/viosca\n");
    expect(session.formatPromptPath()).toBe("~");

    const cdRes = await session.execute("cd ~/adventures/active/storyCards");
    expect(cdRes.exitCode).toBe(0);
    expect((await session.execute("pwd")).stdout).toBe("/home/viosca/adventures/active/storyCards\n");
    expect(session.formatPromptPath()).toBe("~/adventures/active/storyCards");

    const lsRes = await session.execute("ls -la");
    expect(lsRes.exitCode).toBe(0);
    expect(lsRes.stdout).toContain("j:rw");
    expect(lsRes.stdout).toContain("Molly");
    expect(lsRes.stdout).toContain("Chiba Clinic");
    expect(lsRes.stdout).toContain("by-type");

    // Piped ls emits 1 unquoted entry per line cleanly for grep
    const pipedLs = await session.execute('ls | grep -i "chiba"');
    expect(pipedLs.exitCode).toBe(0);
    expect(pipedLs.stdout.trim()).toBe("Chiba Clinic");

    const lsLinkRes = await session.execute("ls -l by-type/Person");
    expect(lsLinkRes.stdout).toContain("Molly -> ../../Molly");

    const pipeRes = await session.execute('cat * | grep -in "herbalist"');
    expect(pipeRes.exitCode).toBe(0);
    expect(pipeRes.stdout).toContain("herbalist");

    const recGrep = await session.execute('grep -rn "silver" ~/adventures/active');
    expect(recGrep.exitCode).toBe(0);
    const lines = recGrep.stdout.trim().split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(2);

    await session.execute("cd ..");
    expect((await session.execute("pwd")).stdout).toBe("/home/viosca/adventures/active\n");
    const backRes = await session.execute("cd -");
    expect(backRes.stdout).toBe("/home/viosca/adventures/active/storyCards\n");
    await session.execute("cd ~");
    expect((await session.execute("pwd")).stdout).toBe("/home/viosca\n");
  });

  it("handles env expansions, single-quote preservation, &&/||, cancellation, and tab completion", async () => {
    const session = createTestSession();
    await session.execute("cd ~/adventures/active");

    expect((await session.execute("echo $PWD")).stdout).toBe("/home/viosca/adventures/active\n");
    expect((await session.execute("echo '$PWD'")).stdout).toBe("$PWD\n");

    const logic1 = await session.execute("cd /missing && echo ok || echo fallback");
    expect(logic1.exitCode).toBe(0);
    expect(logic1.stdout).toBe("fallback\n");

    const tab = await session.complete("cat story");
    expect(tab.completions).toEqual([
      "storyCardInstructions",
      "storyCardStoryInformation",
      "storyCards/",
      "storySummary"
    ]);

    const ac = new AbortController();
    ac.abort();
    const aborted = await session.execute("ls /", { signal: ac.signal });
    expect(aborted.exitCode).toBe(130);
  });

  it("supports >, >> redirection, touch, cp, atomic mv, rm confirmation/force, and edit/nano", async () => {
    const prompts: string[] = [];
    let nextConfirm = false;

    const session = createTestSession({
      confirm: async (p) => {
        prompts.push(p);
        return nextConfirm;
      },
      openEditor: async (_filePath, initialContent) => {
        return initialContent + "\nRemember Case.";
      }
    });

    await session.execute("cd ~/adventures/active");

    // 1. Output redirection > and >>
    const redirCreate = await session.execute(
      'echo \'{"title":"Armitage","keys":"armitage","value":"Wintermute agent"}\' > storyCards/Armitage'
    );
    expect(redirCreate.exitCode).toBe(0);
    expect(parseStoryCardJson((await session.execute("cat storyCards/Armitage")).stdout).title).toBe(
      "Armitage"
    );

    const redirAppend = await session.execute('echo "Trust no AI." >> memory');
    expect(redirAppend.exitCode).toBe(0);
    expect((await session.execute("cat memory")).stdout).toContain("Trust no AI.");

    // 2. touch creates an empty card
    expect((await session.execute("touch storyCards/Wintermute")).exitCode).toBe(0);
    expect(parseStoryCardJson((await session.execute("cat storyCards/Wintermute")).stdout).title).toBe(
      "Wintermute"
    );

    // 3. cp creates a copy with a brand-new entity ID
    const mollyOrig = parseStoryCardJson((await session.execute("cat storyCards/Molly")).stdout);
    const cpRes = await session.execute("cp storyCards/Molly storyCards/Molly_Clone");
    expect(cpRes.exitCode).toBe(0);
    const mollyClone = parseStoryCardJson((await session.execute("cat storyCards/Molly_Clone")).stdout);
    expect(mollyClone.id).toBeTruthy();
    expect(mollyClone.id).not.toBe(mollyOrig.id);

    // 4. mv performs atomic rename preserving the original entity ID
    const mvRes = await session.execute('mv storyCards/Molly_Clone "storyCards/Molly Renamed"');
    expect(mvRes.exitCode).toBe(0);
    const mollyRenamed = parseStoryCardJson(
      (await session.execute('cat "storyCards/Molly Renamed"')).stdout
    );
    expect(mollyRenamed.id).toBe(mollyClone.id);
    expect(mollyRenamed.title).toBe("Molly Renamed");

    // 5. rm prompts by default; declining leaves the file intact, accepting or -f removes it
    nextConfirm = false;
    await session.execute('rm "storyCards/Molly Renamed"');
    expect(prompts).toHaveLength(1);
    expect((await session.execute("ls storyCards")).stdout).toContain("Molly Renamed");

    nextConfirm = true;
    expect((await session.execute('rm "storyCards/Molly Renamed"')).exitCode).toBe(0);
    expect((await session.execute("ls storyCards")).stdout).not.toContain("Molly Renamed");

    expect((await session.execute("rm -f storyCards/Armitage storyCards/Wintermute")).exitCode).toBe(0);
    expect((await session.execute("ls storyCards")).stdout).not.toContain("Armitage");

    // Non-interactive rm without -f refuses safely
    const nonInteractive = createTestSession();
    await nonInteractive.execute("cd ~/adventures/active");
    const refused = await nonInteractive.execute("rm storyCards/Molly");
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("refusing to remove");

    // 6. nano/edit updates file content via openEditor hook
    const editRes = await session.execute("nano authorsNote");
    expect(editRes.exitCode).toBe(0);
    expect((await session.execute("cat authorsNote")).stdout).toContain("Remember Case.");
  });

  it("supports mkdir, rmdir, concurrent cp/scp to /local, export/import archives, and AbortSignal", async () => {
    const base = createTestSession();
    const localDriver = new MemoryHostDriver();
    (base.vfs as SchemanixVFS).mount("/local", localDriver);

    const progressEvents: BatchProgressEvent[] = [];
    const downloads: ArchiveDownloadPayload[] = [];
    const session = new ShellSession({
      vfs: base.vfs,
      user: "viosca",
      home: "/home/viosca",
      cwd: "/home/viosca",
      color: false,
      onProgress: (ev) => progressEvents.push(ev),
      onDownloadArchive: (payload) => {
        downloads.push(payload);
      }
    });

    // mkdir & rmdir
    expect((await session.execute("mkdir -p /local/nested/temp")).exitCode).toBe(0);
    expect((await session.execute("rmdir /local/nested/temp /local/nested")).exitCode).toBe(0);

    // Concurrent cp -r from ~/adventures/active/storyCards/ to /local/backup/
    const cpRes = await session.execute(
      'cp -r ~/adventures/active/storyCards/Molly "~/adventures/active/storyCards/Chiba Clinic" /local/backup/'
    );
    expect(cpRes.exitCode).toBe(0);
    expect(cpRes.stdout).toContain("Copied 2 files");
    expect(progressEvents.some((e) => e.operation === "cp" && e.completed === 2 && e.total === 2)).toBe(true);
    expect((await session.execute("cat /local/backup/Molly")).stdout).toContain("Molly");

    // scp with local:/ normalization
    const scpOut = await session.execute("scp /local/backup/Molly local:/staged/Molly_Staged");
    expect(scpOut.exitCode).toBe(0);
    const scpIn = await session.execute(
      "scp local:/staged/Molly_Staged ~/adventures/active/storyCards/Molly_Restored"
    );
    expect(scpIn.exitCode).toBe(0);
    expect((await session.execute("cat ~/adventures/active/storyCards/Molly_Restored")).stdout).toContain(
      "Molly_Restored"
    );

    // export -f json to file AND browser download hook when dest is omitted
    const expFile = await session.execute("export -f json /local/backup /local/cards.json");
    expect(expFile.exitCode).toBe(0);
    const bundleJson = JSON.parse((await session.execute("cat /local/cards.json")).stdout);
    expect(bundleJson.schemanixArchive).toBe(1);
    expect(bundleJson.files.length).toBeGreaterThanOrEqual(2);

    const expDownload = await session.execute("export /local/backup");
    expect(expDownload.exitCode).toBe(0);
    expect(downloads).toHaveLength(1);
    expect(downloads[0].filename).toBe("backup.json");

    // import JSON bundle back into a new directory
    const impRes = await session.execute("import /local/cards.json /local/unpacked/");
    expect(impRes.exitCode).toBe(0);
    expect((await session.execute("ls /local/unpacked")).stdout).toContain("Molly");

    // AbortSignal cancellation
    const controller = new AbortController();
    controller.abort();
    const aborted = await session.execute("cp /local/backup/Molly /local/aborted", {
      signal: controller.signal
    });
    expect(aborted.exitCode).toBe(130);
  });

  it("provides /bin, which, man, tree, find, stat, head, tail, wc, diff, hexdump, and more", async () => {
    const session = createTestSession();
    expect((await session.execute("ls /bin")).stdout).toContain("hexdump");
    expect((await session.execute("ls /bin")).stdout).toContain("json");
    expect((await session.execute("ls /bin")).stdout).toContain("yaml");
    expect((await session.execute("which grep hexdump json yaml")).stdout).toBe(
      "/bin/grep\n/bin/hexdump\n/bin/json\n/bin/yaml\n"
    );
    expect((await session.execute("which nonexistent")).exitCode).toBe(1);
    expect((await session.execute("man hexdump")).stdout).toContain("canonical hex + ASCII dump");

    const statRes = await session.execute("stat ~/adventures/active/storyCards/Molly");
    expect(statRes.exitCode).toBe(0);
    expect(statRes.stdout).toContain("ID: c1");
    expect(statRes.stdout).toContain("pinned: true");

    const treeRes = await session.execute("tree ~/adventures/active");
    expect(treeRes.exitCode).toBe(0);
    expect(treeRes.stdout).toContain("storyCards");
    expect(treeRes.stdout).toContain("Molly");

    const findRes = await session.execute('find ~/adventures/active -name "Molly*"');
    expect(findRes.exitCode).toBe(0);
    expect(findRes.stdout).toContain("Molly");

    const headRes = await session.execute("head -n 2 ~/adventures/active/storyCards/Molly");
    expect(headRes.stdout.trim().split("\n")).toHaveLength(2);
    const tailRes = await session.execute("tail -n 3 ~/adventures/active/storyCards/Molly");
    expect(tailRes.stdout).toContain("updatedAt");

    const wcRes = await session.execute("wc -l ~/adventures/active/memory");
    expect(wcRes.exitCode).toBe(0);

    const diffRes = await session.execute(
      'diff ~/adventures/active/storyCards/Molly "~/adventures/active/storyCards/Chiba Clinic"'
    );
    expect(diffRes.exitCode).toBe(1);
    expect(diffRes.stdout).toContain('  "title": "Molly"');

    const hexFileMore = await session.execute("hexdump -n 16 ~/adventures/active/storyCards/Molly | more");
    expect(hexFileMore.exitCode).toBe(0);
    expect(hexFileMore.stdout).toContain("00000000  ");
    expect(hexFileMore.stdout).toContain("00000010");

    const catHexMore = await session.execute("cat ~/adventures/active/storyCards/Molly | hd -n 16 | more");
    expect(catHexMore.stdout).toBe(hexFileMore.stdout);

    expect((await session.execute("which less")).stdout).toBe("/bin/less\n");
    expect((await session.execute("man less")).stdout).toContain("JSON/YAML");
  });

  it("supports ls year, -T/--full-time, -O/--stats, -v verbose, streaming more/less, /etc, ~/.bashrc, alias, and source", async () => {
    const store = new Map<string, string>();
    const persistence = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      }
    };

    const transport: GraphQLTransport = {
      async request<T>(operationName: string, _q: string, variables: Record<string, unknown> = {}): Promise<T> {
        if (operationName === "UserContextGetUser") {
          return {
            user: {
              id: "u1",
              username: "viosca",
              continueAdventure: { shortId: "ADV1", title: "Night City" }
            }
          } as T;
        }
        if (operationName === "SearchMyContent") {
          const input = (variables.input ?? {}) as { contentType?: string };
          if (input.contentType === "scenario") {
            return {
              search: {
                items: [
                  {
                    id: "s1",
                    shortId: "SCN1",
                    title: "Cyber Sprawl",
                    published: true,
                    unlisted: false,
                    usesScripts: true,
                    thirdPerson: true,
                    contentRating: "Mature",
                    adventuresPlayed: 1250,
                    actionCount: 400,
                    voteCount: 42,
                    saveCount: 19,
                    commentCount: 7,
                    tags: ["cyberpunk", "noir"],
                    user: { id: "u1", username: "viosca" },
                    editedAt: "2026-11-24T12:34:56Z"
                  }
                ]
              }
            } as T;
          }
          return {
            search: {
              items: [
                {
                  id: "a1",
                  shortId: "ADV1",
                  title: "Night City",
                  actionCount: 88,
                  editedAt: "2026-11-24T12:34:56Z"
                }
              ]
            }
          } as T;
        }
        throw new Error(`Unexpected GQL op: ${operationName}`);
      }
    };

    // Streaming pager captures chunks before readPagerAction resolves
    const streamedChunks: string[] = [];
    const actions: Array<"line" | "page" | "back" | "quit"> = ["line", "page", "back", "quit"];
    const vfs = new SchemanixVFS();
    vfs.mount("/", new AidDriver({ transport }));
    const session = new ShellSession({
      vfs,
      user: "viosca",
      home: "/home/viosca",
      cwd: "/home/viosca",
      color: false,
      persistence,
      getTerminalSize: () => ({ cols: 100, rows: 7 }), // pageSize = 5 lines
      readPagerAction: async () => {
        // Page 1 MUST already have streamed to onStdout before user presses Enter/Space/b/q!
        expect(streamedChunks.length).toBeGreaterThan(0);
        return actions.shift() ?? "quit";
      }
    });

    // 1. ls -l year & -T YYYY-MM-DD-HH:MM:SS.TZ
    const lsYear = await session.execute("TZ=UTC ls -l ~/scenarios");
    expect(lsYear.stdout).toMatch(/Nov\s+24\s+2026\s+12:34/);

    const lsFull = await session.execute("TZ=UTC ls -T ~/scenarios");
    expect(lsFull.stdout).toContain("2026-11-24-12:34:56.UTC");

    // 2. ls -O & ls -v (with -H human-readable)
    const lsStats = await session.execute("ls -lH -O plays,votes,flags ~/scenarios");
    expect(lsStats.stdout).toContain("PLAYS");
    expect(lsStats.stdout).toContain("VOTES");
    expect(lsStats.stdout).toContain("FLAGS");
    expect(lsStats.stdout).toContain("1.3Kp");
    expect(lsStats.stdout).toContain("42v");
    expect(lsStats.stdout).toContain("+scr,3p");

    const lsVerbose = await session.execute("ls -v ~/scenarios");
    expect(lsVerbose.stdout).toContain("SAVES");
    expect(lsVerbose.stdout).toContain("CMTS");
    expect(lsVerbose.stdout).toContain("RATE");
    expect(lsVerbose.stdout).toContain("Mature");
    expect(lsVerbose.stdout).toContain("cyberpunk,noir");

    // 3. Streaming more / less with live onStdout
    const longInput = Array.from({ length: 15 }, (_, idx) => `line-${idx + 1}`).join("\n") + "\n";
    const moreRes = await session.execute("less", {
      stdin: longInput,
      onStdout: (chunk) => streamedChunks.push(chunk)
    });
    expect(moreRes.exitCode).toBe(0);
    // Page 1 (lines 1-5), Enter (+line-6), Space (lines 7-11), Back (re-emits lines 2-6), Quit
    expect(streamedChunks[0]).toContain("line-1");
    expect(streamedChunks[0]).toContain("line-5");
    expect(streamedChunks[1]).toBe("line-6\n");
    expect(streamedChunks[2]).toContain("line-7");
    expect(streamedChunks[3]).toContain("line-2");

    // 4. /etc & ~/.bashrc, alias, unalias, source, and persistence across sessions
    expect((await session.execute("ls /etc")).stdout).toContain("bashrc");
    expect((await session.execute("ls ~")).stdout).not.toContain(".bashrc");
    expect((await session.execute("ls -la ~")).stdout).toContain(".bashrc");

    await session.loadStartupFiles();
    expect(session.aliases.get("ll")).toBe("ls -l");
    expect((await session.execute("ll ~/scenarios")).stdout).toContain("Cyber Sprawl");

    // Self-referential alias safety
    await session.execute("alias ls='ls -H'");
    const selfAliasLs = await session.execute("ls -l ~/scenarios");
    expect(selfAliasLs.exitCode).toBe(0);
    expect(selfAliasLs.stdout).toContain("1.3Kp");

    // Custom ~/.bashrc persists to a brand new session sharing persistence
    await session.execute('echo "alias lv=\'ls -v\'" >> ~/.bashrc');
    await session.execute("source ~/.bashrc");
    expect(session.aliases.get("lv")).toBe("ls -v");

    const vfs2 = new SchemanixVFS();
    vfs2.mount("/", new AidDriver({ transport }));
    const session2 = new ShellSession({
      vfs: vfs2,
      user: "viosca",
      home: "/home/viosca",
      cwd: "/home/viosca",
      color: false,
      persistence
    });
    await session2.loadStartupFiles();
    expect(session2.aliases.get("lv")).toBe("ls -v");

    expect((await session2.execute("unalias lv")).exitCode).toBe(0);
    expect(session2.aliases.has("lv")).toBe(false);
  });

  it("displays owner in ls -l, supports cd -o & ~user shortcuts, and sorts/filters ls by schema attributes", async () => {
    const publicScenarios = [
      {
        id: "p1",
        shortId: "PUB1",
        title: "Neon Rain",
        published: true,
        unlisted: false,
        usesScripts: true,
        thirdPerson: true,
        contentRating: "Mature",
        adventuresPlayed: 2400,
        actionCount: 150,
        voteCount: 95,
        saveCount: 30,
        commentCount: 12,
        tags: ["cyberpunk", "noir"],
        user: { id: "u_alice", username: "alice" },
        editedAt: "2026-11-20T10:00:00Z"
      },
      {
        id: "p2",
        shortId: "PUB2",
        title: "Starfall Keep",
        published: true,
        unlisted: false,
        usesScripts: false,
        thirdPerson: false,
        contentRating: "Teen",
        adventuresPlayed: 450,
        actionCount: 80,
        voteCount: 310,
        saveCount: 64,
        commentCount: 25,
        tags: ["fantasy"],
        user: { id: "u_bob", username: "bob" },
        editedAt: "2026-11-22T10:00:00Z"
      },
      {
        id: "p3",
        shortId: "PUB3",
        title: "Unlisted Lab",
        published: true,
        unlisted: true,
        usesScripts: true,
        thirdPerson: false,
        contentRating: "Everyone",
        adventuresPlayed: 85,
        actionCount: 20,
        voteCount: 4,
        saveCount: 2,
        commentCount: 0,
        tags: ["scifi", "noir"],
        user: { id: "u_alice", username: "alice" },
        editedAt: "2026-11-23T10:00:00Z"
      }
    ];

    const transport: GraphQLTransport = {
      async request<T>(operationName: string, _q: string, variables: Record<string, unknown> = {}): Promise<T> {
        if (operationName === "UserContextGetUser") {
          return {
            user: {
              id: "u_self",
              username: "viosca",
              createdAt: "2024-01-01T00:00:00Z",
              publishedCreationsCount: 1
            }
          } as T;
        }
        if (operationName === "GetPublicUser") {
          const uname = String(variables.username || "").toLowerCase();
          if (uname === "alice") {
            return {
              user: {
                id: "u_alice",
                publicId: "pub_alice",
                username: "alice",
                createdAt: "2024-06-01T00:00:00Z",
                publishedCreationsCount: 2
              }
            } as T;
          }
          if (uname === "bob") {
            return {
              user: {
                id: "u_bob",
                publicId: "pub_bob",
                username: "bob",
                createdAt: "2025-01-01T00:00:00Z",
                publishedCreationsCount: 1
              }
            } as T;
          }
          return { user: null } as T;
        }
        if (operationName === "SearchMyContent") {
          const input = (variables.input ?? {}) as { username?: string; sortOrder?: string; contentType?: string };
          if (input.username === "alice") {
            return { search: { items: publicScenarios.filter((s) => s.user.username === "alice") } } as T;
          }
          if (input.username === "bob") {
            return { search: { items: publicScenarios.filter((s) => s.user.username === "bob") } } as T;
          }
          if (input.sortOrder === "popular") {
            return { search: { items: publicScenarios } } as T;
          }
          return {
            search: {
              items: [
                {
                  id: "my_s1",
                  shortId: "MYS1",
                  title: "My Draft",
                  published: false,
                  unlisted: false,
                  usesScripts: true,
                  contentRating: "Teen",
                  adventuresPlayed: 0,
                  tags: ["draft"],
                  user: { id: "u_self", username: "viosca" },
                  editedAt: "2026-11-24T10:00:00Z"
                }
              ]
            }
          } as T;
        }
        if (operationName === "GetScenarioDetails") {
          const sid = String(variables.shortId || "");
          const match = publicScenarios.find((s) => s.shortId === sid);
          if (match) {
            return {
              scenario: {
                id: match.id,
                shortId: match.shortId,
                title: match.title,
                published: match.published,
                unlisted: match.unlisted,
                updatedAt: match.editedAt,
                user: match.user,
                state: {
                  prompt: "You wake in the rain.",
                  storyCards: [
                    {
                      id: "sc1",
                      title: "Cipher",
                      type: "Person",
                      keys: "cipher, hacker",
                      value: "Netrunner",
                      isPinned: true
                    },
                    {
                      id: "sc2",
                      title: "Neon Dock",
                      type: "Location",
                      keys: "dock",
                      value: "Rainy harbor",
                      isPinned: false
                    }
                  ]
                }
              }
            } as T;
          }
          return { scenario: null } as T;
        }
        throw new Error(`Unexpected GQL op: ${operationName}`);
      }
    };

    const vfs = new SchemanixVFS();
    vfs.mount("/", new AidDriver({ transport }));
    const session = new ShellSession({
      vfs,
      user: "viosca",
      home: "/home/viosca",
      cwd: "/home/viosca",
      color: false
    });

    // 1. Always-on owner column in ls -l across system & AID paths
    expect((await session.execute("ls -l /etc")).stdout).toContain("root");
    expect((await session.execute("ls -l ~/scenarios")).stdout).toContain("viosca");
    expect((await session.execute("ls -la ~")).stdout).toContain("viosca");

    // 2. Owner column and schema sorting (-s / --sort) in /search/scenarios/popular
    const popLs = await session.execute("ls -l /search/scenarios/popular");
    expect(popLs.stdout).toContain("alice");
    expect(popLs.stdout).toContain("bob");

    const byVotes = await session.execute("ls -1N -s votes /search/scenarios/popular");
    expect(byVotes.stdout.trim().split("\n")).toEqual(["Starfall Keep", "Neon Rain", "Unlisted Lab"]);

    const byPlaysAsc = await session.execute("ls -1N --sort=+plays /search/scenarios/popular");
    expect(byPlaysAsc.stdout.trim().split("\n")).toEqual(["Unlisted Lab", "Starfall Keep", "Neon Rain"]);

    const byOwnerDesc = await session.execute("ls -1N -s owner -r /search/scenarios/popular");
    expect(byOwnerDesc.stdout.trim().split("\n")[0]).toBe("Starfall Keep");

    // 3. Schema filtering (-w / --where / --filter)
    const highPlaysScripts = await session.execute(
      'ls -1N -w "plays>=1k" -w scripts /search/scenarios/popular'
    );
    expect(highPlaysScripts.stdout.trim()).toBe("Neon Rain");

    const noirUnlisted = await session.execute(
      'ls -1N --where "tags~noir && unl" /search/scenarios/popular'
    );
    expect(noirUnlisted.stdout.trim()).toBe("Unlisted Lab");

    const notAlice = await session.execute(
      "ls -1N --filter owner!=alice /search/scenarios/popular"
    );
    expect(notAlice.stdout.trim()).toBe("Starfall Keep");

    const draftCheck = await session.execute("ls -1N -w prv ~/scenarios");
    expect(draftCheck.stdout.trim()).toBe("My Draft");

    // Card metadata filtering (-w pinned && type=Person)
    const cardFilter = await session.execute(
      'ls -1 -w pinned -w type=Person "/search/scenarios/popular/Neon Rain/storyCards"'
    );
    expect(cardFilter.exitCode).toBe(0);
    expect(cardFilter.stdout.trim()).toBe("Cipher");

    // 4. Creator home shortcuts: cd -o <file>, cd -o (from inside), ~user tilde expansion, Tab completion
    const cdOwnerFromSearch = await session.execute('cd -o "/search/scenarios/popular/Neon Rain"');
    expect(cdOwnerFromSearch.exitCode).toBe(0);
    expect(cdOwnerFromSearch.stdout.trim()).toBe("/home/alice");
    expect((await session.execute("pwd")).stdout.trim()).toBe("/home/alice");

    // cd -o from inside a nested card/scenario directory
    await session.execute('cd "/search/scenarios/popular/Starfall Keep/storyCards"');
    const cdOwnerHere = await session.execute("cd -o");
    expect(cdOwnerHere.exitCode).toBe(0);
    expect(cdOwnerHere.stdout.trim()).toBe("/home/bob");

    // Tab completion for ~a -> ~alice/ (now cached in /home)
    const tabRes = await session.complete("cd ~al");
    expect(tabRes.completions).toEqual(["~alice/"]);

    // POSIX ~username tilde expansion in ls and cd
    const tildeLs = await session.execute("ls -1N ~alice/scenarios");
    expect(tildeLs.stdout.trim().split("\n")).toEqual(["Neon Rain", "Unlisted Lab"]);
    expect((await session.execute("cd ~alice/scenarios && pwd")).stdout.trim()).toBe(
      "/home/alice/scenarios"
    );

    // Non-creator system file rejects cd -o gracefully
    const rootErr = await session.execute("cd -o /etc/bashrc");
    expect(rootErr.exitCode).toBe(1);
    expect(rootErr.stderr).toContain("no creator home directory");
  });

  it("supports TTY shell-escape quoting, ls -U/-N/-d, j:* colors, /bin/json, /bin/yaml, and live JSON/YAML toggling", async () => {
    const localDriver = new MemoryHostDriver();
    await localDriver.writeFile(
      "/config.json",
      JSON.stringify({ theme: "light", retries: 3, nested: { mode: "fast" } }, null, 2)
    );
    await localDriver.writeFile("/She Chose You?!", "story\n");
    await localDriver.writeFile("/[DEV] Auto-Cards", "dev\n");
    await localDriver.writeFile("/Configure \nSystem Modules", "nl\n");

    const base = createTestSession({
      openEditor: async (_filePath, initialContent, _signal, editorOpts) => {
        expect(editorOpts?.initialFormat).toBe("yaml");
        expect(editorOpts?.canToggleYaml).toBe(true);
        expect(initialContent).toContain("title: Molly");
        const asJson = editorOpts!.convertFormat!(
          initialContent.replace("title: Molly", "title: Molly YAML Edited"),
          "yaml",
          "json"
        );
        expect(JSON.parse(asJson).title).toBe("Molly YAML Edited");
        return initialContent.replace("title: Molly", "title: Molly YAML Edited");
      }
    });
    (base.vfs as SchemanixVFS).mount("/local", localDriver);

    // 1. GNU shell-escape quoting on TTY ls vs literal on -N and piped output
    expect(shellQuoteName("She Chose You?!")).toBe("'She Chose You?!'");
    expect(shellQuoteName("Configure \nSystem Modules")).toBe("'Configure '$'\n''System Modules'".replace("\n", "\\n"));

    const ttyLs = await base.execute("ls -1 /local", { color: true });
    expect(ttyLs.stdout).toContain("'She Chose You?!'");
    expect(ttyLs.stdout).toContain("'[DEV] Auto-Cards'");
    expect(ttyLs.stdout).toContain("'Configure '$'\\n''System Modules'");
    // j:* node color (bold amber \x1b[1;33m) on config.json
    expect(ttyLs.stdout).toContain("\x1b[1;33mconfig.json\x1b[0m");

    const literalLs = await base.execute("ls -1N /local");
    expect(literalLs.stdout).toContain("She Chose You?!\n");
    expect(literalLs.stdout).toContain("[DEV] Auto-Cards\n");

    // 2. ls -U preserves underlying storyCards[] array order vs default alphabetical sort
    const sortedCards = await base.execute("ls -1N ~/adventures/active/storyCards");
    expect(sortedCards.stdout.trim().split("\n")).toEqual(["by-type", "Chiba Clinic", "Molly", "pinned"]);
    const unsortedCards = await base.execute("ls -1NU ~/adventures/active/storyCards");
    expect(unsortedCards.stdout.trim().split("\n")).toEqual(["by-type", "pinned", "Molly", "Chiba Clinic"]);

    // 3. ls -d & -w json
    const lsDirSelf = await base.execute("ls -ld /local/config.json");
    expect(lsDirSelf.stdout).toContain("j:rw");
    expect(lsDirSelf.stdout).toContain("/local/config.json");
    const lsOnlyJson = await base.execute("ls -1 -w json /local");
    expect(lsOnlyJson.stdout.trim()).toBe("config.json");

    // 4. Escaped globs & space/quote-aware Tab completion
    const escMatch = await base.execute("ls -1N /local/\\[DEV\\]*");
    expect(escMatch.stdout.trim()).toBe("/local/[DEV] Auto-Cards");
    const escExact = await base.execute("cat /local/She\\ Chose\\ You\\?\\!");
    expect(escExact.stdout).toBe("story\n");

    const tabQuoted = await base.complete("cat /local/She\\ ");
    expect(tabQuoted.completions).toEqual(["/local/She\\ Chose\\ You\\?\\!"]);
    const tabSingle = await base.complete('cat "/local/Ch');
    expect(tabSingle.completions).toEqual([]);
    const tabCard = await base.complete("cat ~/adventures/active/storyCards/Ch");
    expect(tabCard.completions).toEqual(["~/adventures/active/storyCards/Chiba\\ Clinic"]);

    // 5. cd into j:* node (/local/config.json and ~/adventures/active/storyCards/Molly)
    expect((await base.execute("cd /local/config.json && pwd")).stdout.trim()).toBe("/local/config.json");
    expect((await base.execute("cat theme")).stdout).toBe("light");
    expect((await base.execute("echo -n dark > theme")).exitCode).toBe(0);
    expect(JSON.parse((await base.execute("cat /local/config.json")).stdout).theme).toBe("dark");

    // 6. /bin/json & /bin/yaml
    const jsonRaw = await base.execute("json -r .keys ~/adventures/active/storyCards/Molly");
    expect(jsonRaw.stdout.trim()).toBe("molly, herbalist, razor");
    const jsonArr = await base.execute("json .[1].title ~/adventures/active/storyCards");
    expect(JSON.parse(jsonArr.stdout)).toBe("Chiba Clinic");

    const yamlOut = await base.execute("yaml ~/adventures/active/storyCards/Molly");
    expect(yamlOut.stdout).toContain("title: Molly");
    const roundJson = await base.execute("yaml ~/adventures/active/storyCards/Molly | yaml -j");
    expect(JSON.parse(roundJson.stdout).title).toBe("Molly");

    // 7. less -y and interactive 'y' toggle in pager
    const pagerActions: PagerAction[] = ["toggle-yaml", "quit"];
    const pagerChunks: string[] = [];
    const pagingSession = new ShellSession({
      vfs: base.vfs,
      user: "viosca",
      home: "/home/viosca",
      cwd: "/home/viosca",
      color: false,
      getTerminalSize: () => ({ cols: 100, rows: 30 }),
      readPagerAction: async () => pagerActions.shift() ?? "quit"
    });
    const lessRes = await pagingSession.execute("less ~/adventures/active/storyCards/Molly", {
      onStdout: (c) => pagerChunks.push(c)
    });
    expect(lessRes.exitCode).toBe(0);
    expect(pagerChunks[0]).toContain('"title": "Molly"');
    expect(pagerChunks.some((c) => c.includes("title: Molly"))).toBe(true);

    // 8. nano -y converts YAML edits back into native JSON on save
    const nanoRes = await base.execute("nano -y ~/adventures/active/storyCards/Molly");
    expect(nanoRes.exitCode).toBe(0);
    expect(
      parseStoryCardJson((await base.execute('cat "~/adventures/active/storyCards/Molly YAML Edited"')).stdout)
        .title
    ).toBe("Molly YAML Edited");
  });

  it("supports relative j:* cp/mv with $PWD re-sync, atomic json -i -s & patch, json projections/select, pushd/popd, diff -r, sed -i, xargs, zw, and hd -u", async () => {
    const opCalls: Array<{ op: string; vars: Record<string, unknown> }> = [];
    const adv: any = {
      id: "a1",
      shortId: "ADV1",
      title: "Night City",
      memory: "Case works in Chiba City with silver cyberware.",
      authorsNote: "Cyberpunk noir.",
      gameState: { turn: 7, mood: "tense" },
      state: { instructions: { type: "custom", custom: "Stay gritty." }, storySummary: "" },
      storyCards: [
        {
          id: "c1",
          title: "Molly",
          type: "Person",
          keys: "molly, herbalist, razor",
          value: "Carries a silver satchel.",
          description: "",
          isPinned: true,
          useForCharacterCreation: false
        },
        {
          id: "c2",
          title: "Chiba Clinic",
          type: "Location",
          keys: "clinic, chiba",
          value: "A neon-lit back-alley clinic.",
          description: "",
          isPinned: false,
          useForCharacterCreation: false
        }
      ],
      actionWindow: [{ id: "act1", type: "story", text: "Rain falls over the sprawl." }]
    };

    const transport: GraphQLTransport = {
      async request<T>(op: string, _q: string, vars: Record<string, unknown> = {}): Promise<T> {
        opCalls.push({ op, vars });
        if (op === "UserContextGetUser") {
          return {
            user: {
              id: "u1",
              username: "viosca",
              continueAdventure: { shortId: "ADV1", title: "Night City" }
            }
          } as T;
        }
        if (op === "SearchMyContent") {
          const input = (vars.input ?? {}) as { contentType?: string };
          return {
            search: {
              items:
                input.contentType === "adventure"
                  ? [{ id: "a1", shortId: "ADV1", title: "Night City", editedAt: "2026-11-24T12:00:00Z" }]
                  : []
            }
          } as T;
        }
        if (op === "GetGameplayAdventure") return { adventure: adv } as T;
        if (op === "GetAdventureScripts") return { adventureScripts: [] } as T;
        if (op === "CreateStoryCard") {
          const input = vars.input as any;
          const card = { ...input };
          adv.storyCards.push(card);
          return { createStoryCard: { code: "SUCCESS", success: true, storyCard: card } } as T;
        }
        if (op === "UpdateStoryCard") {
          const input = vars.input as any;
          const card = adv.storyCards.find((c: any) => String(c.id) === String(input.id));
          if (!card) throw new Error("Card not found");
          Object.assign(card, {
            title: input.title,
            type: input.type,
            keys: input.keys,
            value: input.value,
            description: input.description,
            isPinned: input.isPinned,
            useForCharacterCreation: input.useForCharacterCreation
          });
          return { updateStoryCard: { code: "SUCCESS", success: true, storyCard: card } } as T;
        }
        if (op === "DeleteStoryCard") {
          const input = vars.input as any;
          adv.storyCards = adv.storyCards.filter((c: any) => String(c.id) !== String(input.id));
          return { deleteStoryCard: { code: "SUCCESS", success: true } } as T;
        }
        throw new Error(`Unexpected op: ${op}`);
      }
    };

    const localDriver = new MemoryHostDriver();
    await localDriver.writeFile(
      "/config.json",
      JSON.stringify(
        {
          theme: "dark",
          nested: { count: 1, mode: "fast", keep: true }
        },
        null,
        2
      ) + "\n"
    );

    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", new AidDriver({ transport, activeAdventureShortId: "ADV1" }));
    vfs.mount("/local", localDriver);
    const session = new ShellSession({
      vfs,
      user: "viosca",
      home: "/home/viosca",
      cwd: "/home/viosca",
      color: false
    });

    // 1. Self-cloning and self-renaming from inside a j:* working directory with $PWD re-sync
    expect((await session.execute("cd ~/adventures/active/storyCards/Molly")).exitCode).toBe(0);
    expect((await session.execute("cp . '../Molly Clone'")).exitCode).toBe(0);
    const cloneCard = adv.storyCards.find((c: any) => c.title === "Molly Clone");
    expect(cloneCard).toBeDefined();
    expect(cloneCard.id).not.toBe("c1");
    expect(cloneCard.keys).toBe("molly, herbalist, razor");

    expect((await session.execute("mv . '../Molly Prime'")).exitCode).toBe(0);
    expect(session.cwd).toBe("/home/viosca/adventures/active/storyCards/Molly Prime");
    expect((await session.execute("pwd")).stdout.trim()).toBe(
      "/home/viosca/adventures/active/storyCards/Molly Prime"
    );
    expect((await session.execute("cat id")).stdout).toBe("c1");

    // Also test relative j:* self-clone/self-rename inside /local/config.json/nested
    expect((await session.execute("pushd /local/config.json/nested")).exitCode).toBe(0);
    expect((await session.execute("cp . ../nested_clone")).exitCode).toBe(0);
    expect((await session.execute("mv . ../nested_v2")).exitCode).toBe(0);
    expect(session.cwd).toBe("/local/config.json/nested_v2");
    expect((await session.execute("cat count")).stdout).toBe("1");

    // 2. pushd / popd / dirs directory stack
    expect((await session.execute("dirs")).stdout.trim()).toBe(
      "/local/config.json/nested_v2 ~/adventures/active/storyCards/Molly Prime"
    );
    expect((await session.execute("pushd")).exitCode).toBe(0); // swaps top 2
    expect(session.cwd).toBe("/home/viosca/adventures/active/storyCards/Molly Prime");
    expect((await session.execute("popd")).exitCode).toBe(0);
    expect(session.cwd).toBe("/local/config.json/nested_v2");
    expect((await session.execute("popd")).exitCode).toBe(1); // stack now empty

    // 3. Multi-field atomic JSON mutation: json -i -s .path=val AND patch (single writeFile/UpdateStoryCard)
    await session.execute('cd "~/adventures/active/storyCards/Molly Prime"');
    opCalls.length = 0;
    const jsonSetRes = await session.execute(
      'json -s .keys="molly, razor, blade" -s .isPinned=false -s .value="Updated silver bio." -i .'
    );
    expect(jsonSetRes.exitCode).toBe(0);
    expect(opCalls.filter((c) => c.op === "UpdateStoryCard")).toHaveLength(1);
    const updatedMolly = adv.storyCards.find((c: any) => c.id === "c1");
    expect(updatedMolly.keys).toBe("molly, razor, blade");
    expect(updatedMolly.isPinned).toBe(false);
    expect(updatedMolly.value).toBe("Updated silver bio.");

    opCalls.length = 0;
    const patchStdinRes = await session.execute(
      'echo \'{"keys":"patched, keys","isPinned":true,"value":"Patched silver bio."}\' | patch .'
    );
    expect(patchStdinRes.exitCode).toBe(0);
    expect(opCalls.filter((c) => c.op === "UpdateStoryCard")).toHaveLength(1);
    expect(updatedMolly.isPinned).toBe(true);
    expect(updatedMolly.keys).toBe("patched, keys");

    // Inline JSON object merge on /local/config.json preserves untouched nested keys
    const patchLocalRes = await session.execute(
      'patch /local/config.json \'{"nested_v2":{"count":99}}\''
    );
    expect(patchLocalRes.exitCode).toBe(0);
    const localAfterPatch = JSON.parse((await session.execute("cat /local/config.json")).stdout);
    expect(localAfterPatch.nested_v2).toEqual({ count: 99, mode: "fast", keep: true });

    // 4. /bin/json array projection and select() filtering
    const projTitles = await session.execute("json '.[].title' ..");
    expect(projTitles.exitCode).toBe(0);
    expect(JSON.parse(projTitles.stdout)).toEqual(["Molly Prime", "Chiba Clinic", "Molly Clone"]);

    const rawTitles = await session.execute("json -r '.[].title' ..");
    expect(rawTitles.stdout.trim().split("\n")).toEqual(["Molly Prime", "Chiba Clinic", "Molly Clone"]);

    await session.execute("cd ~/adventures/active");
    const pinnedOnly = await session.execute("json 'select(.isPinned)' storyCards");
    expect(pinnedOnly.exitCode).toBe(0);
    expect(JSON.parse(pinnedOnly.stdout).map((c: any) => c.title)).toEqual([
      "Molly Prime",
      "Molly Clone"
    ]);

    const filteredProj = await session.execute(
      'json \'.[] | select(.type == "Location" && .keys ~ "clinic") | .title\' storyCards'
    );
    expect(JSON.parse(filteredProj.stdout)).toEqual(["Chiba Clinic"]);

    // 5. Recursive diff -r across j:* trees and mounts
    await localDriver.writeFile("/molly_snap.json", await session.vfs.readFile("/home/viosca/adventures/active/storyCards/Molly Prime", "utf-8"));
    const diffEqual = await session.execute(
      'diff -r "~/adventures/active/storyCards/Molly Prime" /local/molly_snap.json'
    );
    expect(diffEqual.exitCode).toBe(0);

    await session.execute('json -i -s .keys="changed, keys" /local/molly_snap.json');
    const diffChanged = await session.execute(
      'diff -r "~/adventures/active/storyCards/Molly Prime" /local/molly_snap.json'
    );
    expect(diffChanged.exitCode).toBe(1);
    expect(diffChanged.stdout).toContain("-patched, keys");
    expect(diffChanged.stdout).toContain("+changed, keys");

    // 6. Rate-limited sed -i (skips unchanged files) and xargs with verbatim spaced titles
    opCalls.length = 0;
    const sedRes = await session.execute(
      'sed -i "s/silver/platinum/g" "~/adventures/active/storyCards/Molly Prime/value" "~/adventures/active/storyCards/Chiba Clinic/value" "~/adventures/active/storyCards/Molly Clone/value"'
    );
    expect(sedRes.exitCode).toBe(0);
    // Chiba Clinic had no "silver" -> only 2 UpdateStoryCard calls instead of 3
    expect(opCalls.filter((c) => c.op === "UpdateStoryCard")).toHaveLength(2);
    expect(updatedMolly.value).toBe("Patched platinum bio.");

    const xargsRes = await session.execute(
      'ls -1N -w json storyCards | xargs -I {} json -i -s .type=Character "storyCards/{}"'
    );
    expect(xargsRes.exitCode).toBe(0);
    expect(adv.storyCards.every((c: any) => c.type === "Character")).toBe(true);

    // 7. Domain-neutral /bin/zw and hd -u
    const carrierStr = "molly\u200B\uFE00\uFE0F\u{E0100}end";
    await localDriver.writeFile("/carrier.txt", carrierStr);
    const hduRes = await session.execute("hd -u /local/carrier.txt");
    expect(hduRes.exitCode).toBe(0);
    expect(hduRes.stdout).toMatch(/U\+200B\s+\[ZWSP\] ZERO WIDTH SPACE/);
    expect(hduRes.stdout).toMatch(/U\+FE00\s+\[VS1\] VARIATION SELECTOR-1/);
    expect(hduRes.stdout).toMatch(/U\+E0100\s+\[VS17\] VARIATION SELECTOR-17/);

    const zwRes = await session.execute("zw -x /local/carrier.txt");
    expect(zwRes.exitCode).toBe(0);
    expect(zwRes.stdout).toContain("4 invisible/carrier (VS:3, ZW:1");
    expect(zwRes.stdout).toContain("VS indices (hex): 00 0f 10");
    expect((await session.execute("zw -s /local/carrier.txt")).stdout).toBe("mollyend");
    expect((await session.execute("zw -q /local/carrier.txt")).exitCode).toBe(0);
    expect((await session.execute("echo plain | zw -q")).exitCode).toBe(1);
  });

  it("supports pager /pattern regex search (n/N + highlight), watch (default -n 3 & cache invalidation), and tail -f", async () => {
    // 1. Pager regex search (/pattern, n, N, ANSI highlighting, and y toggle preservation)
    const sampleDoc = {
      alpha: "first needle line",
      beta: "plain line 1",
      gamma: "plain line 2",
      delta: "plain line 3",
      epsilon: "plain line 4",
      zeta: "second NEEDLE line",
      eta: "plain line 5",
      theta: "plain line 6",
      iota: "third needle line"
    };
    const local = new MemoryHostDriver();
    await local.writeFile("/search.json", JSON.stringify(sampleDoc, null, 2) + "\n");
    await local.writeFile("/live.log", "boot\n");
    const actionWindow = [{ id: "a1", type: "story", text: "Start." }];
    let currentTurn = 1;
    let driverInvalidatedPaths: string[] = [];

    const innerDriver: SchemanixDriver = {
      id: "live-mem",
      name: "Live Memory Driver",
      capabilities: { readOnly: false, supportsRename: true, supportsMkdir: true },
      async stat(p) {
        if (p === "/actionWindow" || p === "/gameState" || p === "/other") {
          return { type: "file", size: 10, mtime: new Date(0), modeTag: "j:rw" };
        }
        return local.stat(p);
      },
      async lstat(p) {
        return this.stat(p);
      },
      async readdir(p) {
        return local.readdir(p);
      },
      async readFile(p, enc) {
        if (p === "/actionWindow") return JSON.stringify(actionWindow, null, 2) + "\n";
        if (p === "/gameState") return JSON.stringify({ turn: currentTurn }, null, 2) + "\n";
        if (p === "/other") return '{"ok":true}\n';
        return local.readFile(p, enc);
      },
      writeFile: (p, c) => local.writeFile(p, c),
      rename: (o, n) => local.rename(o, n),
      unlink: (p) => local.unlink(p),
      mkdir: (p) => local.mkdir(p),
      rmdir: (p) => local.rmdir(p),
      symlink: (t, l) => local.symlink(t, l),
      readlink: (l) => local.readlink(l),
      invalidatePath: (p) => {
        driverInvalidatedPaths.push(p);
      }
    };

    const vfs = new SchemanixVFS({ cacheTtlMs: 60_000, disableRateLimiting: true });
    vfs.mount("/", innerDriver);

    const pagerChunks: string[] = [];
    const actions: PagerAction[] = [
      { type: "search", pattern: "needle" },
      "next-match",
      "prev-match",
      "toggle-yaml",
      "next-match",
      "quit"
    ];
    const pagingSession = new ShellSession({
      vfs,
      color: true,
      getTerminalSize: () => ({ cols: 100, rows: 7 }), // pageSize = 5
      readPagerAction: async () => actions.shift() ?? "quit"
    });
    const lessSearchRes = await pagingSession.execute("less -i /search.json", {
      onStdout: (c) => pagerChunks.push(c)
    });
    expect(lessSearchRes.exitCode).toBe(0);
    const allPaged = pagerChunks.join("");
    // Active match highlight + second & first match jumps + YAML toggle
    expect(allPaged).toContain("\x1b[1;30;43mneedle\x1b[0m");
    expect(allPaged).toContain("\x1b[1;30;43mNEEDLE\x1b[0m");
    expect(allPaged).toContain("zeta: second");

    // 2. watch default -n 3 (3s) verified with fake timers + target-only cache invalidation
    vi.useFakeTimers();
    try {
      const watchSession = new ShellSession({ vfs, color: false });
      await vfs.stat("/other");
      await vfs.stat("/gameState");
      expect(vfs.cache.getStat("/other")).toBeDefined();
      driverInvalidatedPaths = [];

      const watchChunks: string[] = [];
      const watchAbort = new AbortController();
      const watchPromise = watchSession.execute("watch cat /gameState", {
        signal: watchAbort.signal,
        onStdout: (c) => watchChunks.push(c)
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(watchChunks.join("")).toContain("Every 3s: cat /gameState");
      expect(watchChunks.join("")).toContain('"turn": 1');
      expect(driverInvalidatedPaths).toEqual(["/gameState"]);
      // Unrelated path remains cached!
      expect(vfs.cache.getStat("/other")).toBeDefined();

      // Before 3s elapses, no second tick has fired
      await vi.advanceTimersByTimeAsync(2900);
      expect(driverInvalidatedPaths).toEqual(["/gameState"]);

      // At 3s, tick 2 fires with invalidated /gameState
      currentTurn = 2;
      await vi.advanceTimersByTimeAsync(200);
      expect(driverInvalidatedPaths).toEqual(["/gameState", "/gameState"]);
      expect(watchChunks.join("")).toContain('"turn": 2');

      watchAbort.abort();
      const watchRes = await watchPromise;
      expect(watchRes.exitCode).toBe(130);
    } finally {
      vi.useRealTimers();
    }

    // 3. tail -f on actionWindow JSON array (sliding window + target-only invalidation + AbortSignal)
    vi.useFakeTimers();
    try {
      const tailSession = new ShellSession({ vfs, color: false });
      driverInvalidatedPaths = [];
      const tailChunks: string[] = [];
      const tailAbort = new AbortController();
      const tailPromise = tailSession.execute("tail -f -s 1 /actionWindow", {
        signal: tailAbort.signal,
        onStdout: (c) => tailChunks.push(c)
      });

      await vi.advanceTimersByTimeAsync(10);
      expect(tailChunks.join("")).toContain("Start.");

      actionWindow.push({ id: "a2", type: "do", text: "You draw your blade." });
      await vi.advanceTimersByTimeAsync(1050);
      expect(driverInvalidatedPaths).toEqual(["/actionWindow"]);
      expect(tailChunks.join("")).toContain("You draw your blade.");

      tailAbort.abort();
      const tailRes = await tailPromise;
      expect(tailRes.exitCode).toBe(130);
    } finally {
      vi.useRealTimers();
    }
  });

  it("supports JSON /bin specs, -h/--help, man -y/-j, $PATH scripts, and export -s persistence", async () => {
    const localFs = new MemoryHostDriver();
    const homeSettingsDriver = new MemoryHostDriver();
    const persistenceStore = new Map<string, string>();
    const persistence = {
      getItem: (k: string) => persistenceStore.get(k) ?? null,
      setItem: (k: string, v: string) => persistenceStore.set(k, v),
      removeItem: (k: string) => persistenceStore.delete(k)
    };

    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", homeSettingsDriver);
    vfs.mount("/local", localFs);
    await vfs.mkdir("/home");
    await vfs.mkdir("/home/viosca");
    await vfs.writeFile("/home/viosca/settings", JSON.stringify({ theme: "dark" }, null, 2));

    const session = new ShellSession({
      vfs,
      user: "viosca",
      home: "/home/viosca",
      cwd: "/local",
      color: false,
      persistence
    });
    expect(session.env.PATH).toBe("/bin:/local/bin");

    // 1. /bin entries are self-describing j:ro JSON specs
    const binStat = await vfs.stat("/bin/ls");
    expect(binStat.modeTag).toBe("j:ro");
    const jsonSpecOut = await session.execute("json -r .name /bin/ls");
    expect(jsonSpecOut.exitCode).toBe(0);
    expect(jsonSpecOut.stdout.trim()).toBe("ls");

    const catYaml = await session.execute("cat -y /bin/cat");
    expect(catYaml.exitCode).toBe(0);
    expect(catYaml.stdout).toContain("name: cat");
    expect(catYaml.stdout).toContain("options:");

    // 2. Universal -h / --help (with -y / -j) and echo -h preservation
    const lsHelp = await session.execute("ls -h");
    expect(lsHelp.exitCode).toBe(0);
    expect(lsHelp.stdout).toContain("--human-readable");

    const grepHelpYaml = await session.execute("grep --help -y");
    expect(grepHelpYaml.exitCode).toBe(0);
    expect(grepHelpYaml.stdout).toContain("name: grep");

    const echoDashH = await session.execute("echo -h");
    expect(echoDashH.exitCode).toBe(0);
    expect(echoDashH.stdout).toBe("-h\n");

    const manYaml = await session.execute("man -y json");
    expect(manYaml.exitCode).toBe(0);
    expect(manYaml.stdout).toContain("name: json");

    const manJson = await session.execute("man -j pwd");
    expect(manJson.exitCode).toBe(0);
    expect(JSON.parse(manJson.stdout).name).toBe("pwd");

    const manTopic = await session.execute("man schemanix");
    expect(manTopic.exitCode).toBe(0);
    expect(manTopic.stdout).toContain("Schemanix Virtual Filesystem");

    // 3. $PATH lookup, /bin/<cmd>, and executable VFS scripts with $0, $1..$N, $#
    expect((await session.execute("/bin/pwd")).stdout.trim()).toBe("/local");

    await vfs.mkdir("/local/bin");
    await vfs.writeFile(
      "/local/bin/greeter",
      "#!/bin/sh\necho \"$0|$#|first=$1|second=$2|all=$*\"\n"
    );
    await vfs.writeFile("/local/local_run.sh", "echo \"ran:$1\"\n");

    const whichRes = await session.execute("which ls greeter");
    expect(whichRes.exitCode).toBe(0);
    expect(whichRes.stdout).toBe("/bin/ls\n/local/bin/greeter\n");

    const scriptRes = await session.execute("greeter alpha beta");
    expect(scriptRes.exitCode).toBe(0);
    expect(scriptRes.stdout).toBe("/local/bin/greeter|2|first=alpha|second=beta|all=alpha beta\n");

    const relScriptRes = await session.execute("./local_run.sh hello");
    expect(relScriptRes.exitCode).toBe(0);
    expect(relScriptRes.stdout).toBe("ran:hello\n");

    // Recursion guard on self-invoking script
    await vfs.writeFile("/local/bin/loop", "loop\n");
    const loopRes = await session.execute("loop");
    expect(loopRes.exitCode).toBe(1);
    expect(loopRes.stderr).toContain("recursion limit");

    // 4. export -s persists env vars to ~/settings and reloads on fresh session
    const exportSave = await session.execute("export -s CUSTOM_VAR=persist_ok PATH=/bin:/local/bin");
    expect(exportSave.exitCode).toBe(0);
    expect(session.env.CUSTOM_VAR).toBe("persist_ok");

    const savedSettings = JSON.parse(
      (await vfs.readFile("/home/viosca/settings", "utf-8")) as string
    ) as Record<string, any>;
    expect(savedSettings.schemanix.env.CUSTOM_VAR).toBe("persist_ok");

    const session2 = new ShellSession({
      vfs,
      user: "viosca",
      home: "/home/viosca",
      cwd: "/local",
      persistence
    });
    await session2.loadStartupFiles();
    expect(session2.env.CUSTOM_VAR).toBe("persist_ok");

    // Fallback to ~/.bashrc when ~/settings is missing
    const vfsFallback = new SchemanixVFS({ disableRateLimiting: true });
    vfsFallback.mount("/", new MemoryHostDriver());
    const rcStore = new Map<string, string>();
    const rcPersistence = {
      getItem: (k: string) => rcStore.get(k) ?? null,
      setItem: (k: string, v: string) => rcStore.set(k, v),
      removeItem: (k: string) => rcStore.delete(k)
    };
    const fallbackSession1 = new ShellSession({
      vfs: vfsFallback,
      user: "viosca",
      home: "/home/viosca",
      persistence: rcPersistence
    });
    expect((await fallbackSession1.execute("export -s RC_VAR=rc_ok")).exitCode).toBe(0);

    const fallbackSession2 = new ShellSession({
      vfs: vfsFallback,
      user: "viosca",
      home: "/home/viosca",
      persistence: rcPersistence
    });
    await fallbackSession2.loadStartupFiles();
    expect(fallbackSession2.env.RC_VAR).toBe("rc_ok");
  });

  it("supports $(...) & backtick command substitution, ~'User Name', ownerof/pathof/idof/originof, and cd -o <id>", async () => {
    const transport: GraphQLTransport = {
      async request<T>(
        operationName: string,
        _query: string,
        variables: Record<string, unknown> = {}
      ): Promise<T> {
        if (operationName === "UserContextGetUser") {
          return {
            user: {
              id: "u1",
              username: "viosca",
              continueAdventure: { shortId: "ADV1", title: "Night City" }
            }
          } as T;
        }
        if (operationName === "SearchMyContent") {
          const input = (variables.input ?? {}) as {
            contentType?: string;
            username?: string;
            profileSurface?: boolean;
          };
          if (input.profileSurface && input.username === "Lionhearted Ricky") {
            return {
              search: {
                items:
                  input.contentType === "scenario"
                    ? [
                        {
                          id: "s-dark",
                          shortId: "pzzlwxJzsz-N",
                          title: "You, the Dark Lord",
                          published: true,
                          adventuresPlayed: 101353,
                          user: { id: "u-lr", username: "Lionhearted Ricky" }
                        }
                      ]
                    : []
              }
            } as T;
          }
          if (!input.profileSurface && input.contentType === "adventure") {
            return {
              search: {
                items: [
                  {
                    id: "a1",
                    shortId: "ADV1",
                    title: "Night City",
                    editedAt: "2026-11-24T12:00:00Z"
                  }
                ]
              }
            } as T;
          }
          if (
            (!input.profileSurface && input.contentType === "scenario") ||
            input.sortOrder === "popular"
          ) {
            return {
              search: {
                items: [
                  {
                    id: "s-dark",
                    shortId: "pzzlwxJzsz-N",
                    title: "You, the Dark Lord",
                    published: true,
                    adventuresPlayed: 101353,
                    user: { id: "u-lr", username: "Lionhearted Ricky" }
                  }
                ]
              }
            } as T;
          }
          return { search: { items: [] } } as T;
        }
        if (operationName === "GetPublicUser") {
          const username = String(variables.username || "");
          if (username.toLowerCase() === "lionhearted ricky") {
            return {
              user: {
                id: "u-lr",
                username: "Lionhearted Ricky",
                createdAt: "2025-01-01T00:00:00Z",
                publishedCreationsCount: 1
              }
            } as T;
          }
          return { user: null } as T;
        }
        if (operationName === "GetScenarioDetails") {
          if (variables.shortId === "pzzlwxJzsz-N") {
            return {
              scenario: {
                id: "s-dark",
                shortId: "pzzlwxJzsz-N",
                title: "You, the Dark Lord",
                published: true,
                user: { id: "u-lr", username: "Lionhearted Ricky" },
                state: { prompt: "Rule.", storyCards: [] }
              }
            } as T;
          }
          return { scenario: null } as T;
        }
        if (operationName === "GetGameplayAdventure") {
          if (variables.shortId === "ADV1") {
            return {
              adventure: {
                id: "a1",
                shortId: "ADV1",
                scenarioId: "s-dark",
                scenario: { id: "s-dark", shortId: "pzzlwxJzsz-N" },
                title: "Night City",
                storyCards: [],
                actionWindow: []
              }
            } as T;
          }
          return { adventure: null } as T;
        }
        if (operationName === "GetAdventureScripts") {
          return { adventureScripts: [] } as T;
        }
        return {} as T;
      }
    };

    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", new AidDriver({ transport, activeAdventureShortId: "ADV1" }));
    const session = new ShellSession({
      vfs,
      user: "viosca",
      home: "/home/viosca",
      cwd: "/search/scenarios/popular",
      color: false
    });

    // 1. ownerof by shortId & local path, with spaces preserved via newline-default IFS
    expect((await session.execute("ownerof pzzlwxJzsz-N")).stdout).toBe(
      "/home/Lionhearted Ricky\n"
    );
    expect((await session.execute("ownerof -n pzzlwxJzsz-N")).stdout).toBe("Lionhearted Ricky\n");
    expect((await session.execute("ownerof 'You, the Dark Lord'")).stdout).toBe(
      "/home/Lionhearted Ricky\n"
    );

    // 2. Unquoted $(...) and backtick `...` command substitution preserve usernames with spaces
    const cdSub = await session.execute("cd $(ownerof pzzlwxJzsz-N)");
    expect(cdSub.exitCode).toBe(0);
    expect(session.cwd).toBe("/home/Lionhearted Ricky");

    const backtickRes = await session.execute("ls `ownerof pzzlwxJzsz-N`/scenarios");
    expect(backtickRes.exitCode).toBe(0);
    expect(backtickRes.stdout).toContain("You, the Dark Lord");

    // 3. Quoted tilde username ~'Lionhearted Ricky'/scenarios
    const tildeCd = await session.execute("cd ~'Lionhearted Ricky'/scenarios");
    expect(tildeCd.exitCode).toBe(0);
    expect(session.cwd).toBe("/home/Lionhearted Ricky/scenarios");

    // 4. pathof, realpath, idof, and assignment/redirect command substitution
    expect((await session.execute("pathof pzzlwxJzsz-N")).stdout).toBe(
      "/home/Lionhearted Ricky/scenarios/You, the Dark Lord\n"
    );
    expect((await session.execute("realpath ~/adventures/active")).stdout).toBe(
      "/home/viosca/adventures/Night City\n"
    );
    expect((await session.execute("idof 'You, the Dark Lord'")).stdout).toBe("pzzlwxJzsz-N\n");
    await session.execute("X=$(idof ~/adventures/active)");
    expect(session.env.X).toBe("ADV1");

    // 5. originof resolves directly and from child directories (storyCards), plus nested substitution
    expect((await session.execute("originof ~/adventures/active")).stdout).toBe(
      "/home/Lionhearted Ricky/scenarios/You, the Dark Lord\n"
    );
    await session.execute("cd ~/adventures/active/storyCards");
    expect((await session.execute("originof")).stdout).toBe(
      "/home/Lionhearted Ricky/scenarios/You, the Dark Lord\n"
    );
    expect((await session.execute("ownerof $(originof)")).stdout).toBe(
      "/home/Lionhearted Ricky\n"
    );

    // 6. cd -o <id> shortcut
    const cdOwnerId = await session.execute("cd -o pzzlwxJzsz-N");
    expect(cdOwnerId.exitCode).toBe(0);
    expect(session.cwd).toBe("/home/Lionhearted Ricky");

    // 7. Failed substitution inside `cd $(...)` preserves exitCode and does not teleport to $HOME
    const prevCwd = session.cwd;
    const failedCd = await session.execute("cd $(ownerof missing_id_999)");
    expect(failedCd.exitCode).toBe(1);
    expect(session.cwd).toBe(prevCwd);
  });

  it("supports driver-supplied statColumns, flagBadges, dynamic ls -v, driver man topics, neutral help, and completePath", async () => {
    const wikiDriver: SchemanixDriver = {
      id: "mockwiki",
      name: "Mock Wiki Driver",
      capabilities: { readOnly: true },
      statColumns: [
        { key: "revisions", aliases: ["rev"], header: "REV", align: "right", unit: "r", defaultSortDesc: true },
        { key: "watchers", header: "WATCH", align: "right", unit: "w", defaultSortDesc: true }
      ],
      flagBadges: [
        { metadataKey: "isRedirect", badge: "redir", aliases: ["redirect"] },
        { metadataKey: "semiProtected", badge: "semi", aliases: ["protected"] }
      ],
      manualTopics: [
        {
          name: "mockwiki",
          summary: "Mock Wiki VFS driver manual",
          synopsis: ["cd /pages/<Title>", "ls -v /pages"],
          examples: ["ls -lH -O rev,flags /pages"]
        }
      ],
      scopeDescriptions: {
        "/pages": "Wiki mainspace articles"
      },
      async stat(p) {
        if (p === "/" || p === "/pages" || p === "/unbounded") {
          return { type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" };
        }
        throw VFSError.enoent(p);
      },
      async lstat(p) {
        return this.stat(p);
      },
      async readdir(p) {
        if (p === "/") {
          return [
            { name: "pages", type: "directory", size: 0, modeTag: "d:dir" },
            { name: "unbounded", type: "directory", size: 0, modeTag: "d:dir" }
          ];
        }
        if (p === "/pages") {
          return [
            {
              name: "Alan Turing",
              type: "directory",
              size: 0,
              mtime: new Date("2026-01-10T00:00:00Z"),
              modeTag: "j:ro",
              owner: "editor1",
              metadata: {
                revisions: 2400,
                watchers: 520,
                semiProtected: true,
                qid: "Q7251"
              }
            },
            {
              name: "AI",
              type: "symlink",
              target: "/pages/Artificial intelligence",
              mtime: new Date("2026-01-05T00:00:00Z"),
              modeTag: "link",
              owner: "editor2",
              metadata: {
                revisions: 12,
                isRedirect: true,
                flags: ["alias"]
              }
            }
          ];
        }
        if (p === "/unbounded") {
          throw VFSError.e2big(p);
        }
        throw VFSError.enoent(p);
      },
      async completePath(dirPath, prefix) {
        if (dirPath === "/unbounded" && prefix === "Alan") {
          return ["Alan Turing/", "Alan Kay/"];
        }
        return null;
      },
      async readFile(p) {
        throw VFSError.enoent(p);
      },
      async writeFile(p) {
        throw VFSError.erofs(p);
      },
      async rename(p) {
        throw VFSError.erofs(p);
      },
      async unlink(p) {
        throw VFSError.erofs(p);
      },
      async mkdir(p) {
        throw VFSError.erofs(p);
      },
      async rmdir(p) {
        throw VFSError.erofs(p);
      },
      async symlink(_t, p) {
        throw VFSError.erofs(p);
      },
      async readlink(p) {
        throw VFSError.einval(p);
      }
    };

    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", wikiDriver);
    const session = new ShellSession({ vfs, color: false });

    // Driver-supplied statColumns & flagBadges + dynamic metadata discovery (`qid`)
    const lsVerbose = await session.execute("ls -vH /pages");
    expect(lsVerbose.exitCode).toBe(0);
    expect(lsVerbose.stdout).toContain("REV");
    expect(lsVerbose.stdout).toContain("WATCH");
    expect(lsVerbose.stdout).toContain("FLAGS");
    expect(lsVerbose.stdout).toContain("QID");
    expect(lsVerbose.stdout).toContain("2.4Kr");
    expect(lsVerbose.stdout).toContain("520w");
    expect(lsVerbose.stdout).toContain("Q7251");
    expect(lsVerbose.stdout).toContain("semi");
    expect(lsVerbose.stdout).toContain("alias,redir");

    // Driver-supplied flag & column aliases in -s and -w
    const filtered = await session.execute("ls -1N -w 'rev>=1k && protected' /pages");
    expect(filtered.exitCode).toBe(0);
    expect(filtered.stdout.trim()).toBe("Alan Turing");

    const sorted = await session.execute("ls -1N -s +rev /pages");
    expect(sorted.stdout.trim().split("\n")).toEqual(["AI", "Alan Turing"]);

    // Driver-contributed man topic (human, YAML, JSON)
    const manWiki = await session.execute("man mockwiki");
    expect(manWiki.exitCode).toBe(0);
    expect(manWiki.stdout).toContain("Mock Wiki VFS driver manual");
    const manWikiJson = await session.execute("man -j mockwiki");
    expect(JSON.parse(manWikiJson.stdout).name).toBe("mockwiki");

    // Neutral help scopes + driver scopeDescriptions
    const helpRes = await session.execute("help");
    expect(helpRes.stdout).toContain("User workspace, profile, settings, and ~/.bashrc");
    expect(helpRes.stdout).toContain("Wiki mainspace articles");
    expect(helpRes.stdout).not.toContain("adventures");

    // Unbounded E2BIG directory falls back to driver completePath()
    const comp = await session.complete("cd /unbounded/Alan");
    expect(comp.completions).toEqual(["/unbounded/Alan\\ Kay/", "/unbounded/Alan\\ Turing/"]);
  });

  it("supports gron and ungron (-b, -s, -u, -c) with grep filtering and YAML input", async () => {
    const session = createTestSession();
    const local = new MemoryHostDriver();
    session.vfs.mount("/local", local);

    // Standard gron on a complex JSON file with special keys & array
    await local.writeFile(
      "/complex.json",
      JSON.stringify({
        z: 1,
        a: { b: true },
        "weird.key=1": "ok",
        emptyObj: {},
        emptyArr: [],
        items: [
          null,
          { title: "Molly Millions", type: "Person" },
          { title: "Chiba City", type: "Location" }
        ]
      }) + "\n"
    );

    const gronStd = await session.execute("gron /local/complex.json");
    expect(gronStd.exitCode).toBe(0);
    expect(gronStd.stdout).toContain("json = {};");
    expect(gronStd.stdout).toContain('json["weird.key=1"] = "ok";');
    expect(gronStd.stdout).toContain("json.items[0] = null;");
    expect(gronStd.stdout).toContain('json.items[1].title = "Molly Millions";');

    // Bare (-b) & sorted (-s) modes omit json prefix, ';', and non-empty container lines
    const gronBareSorted = await session.execute("gron -bs /local/complex.json");
    expect(gronBareSorted.exitCode).toBe(0);
    const bareLines = gronBareSorted.stdout.trim().split("\n");
    expect(bareLines[0]).toBe(".a.b = true");
    expect(bareLines).toContain(".emptyArr = []");
    expect(bareLines).toContain(".emptyObj = {}");
    expect(bareLines).toContain('["weird.key=1"] = "ok"');
    expect(bareLines).not.toContain("json = {}");

    // Lossless round-trip: gron -> ungron AND gron -b -> ungron -c
    const roundStd = await session.execute("gron /local/complex.json | ungron");
    expect(roundStd.exitCode).toBe(0);
    expect(JSON.parse(roundStd.stdout)).toEqual({
      z: 1,
      a: { b: true },
      "weird.key=1": "ok",
      emptyObj: {},
      emptyArr: [],
      items: [
        null,
        { title: "Molly Millions", type: "Person" },
        { title: "Chiba City", type: "Location" }
      ]
    });

    const roundBare = await session.execute("gron -b /local/complex.json | gron -uc");
    expect(roundBare.exitCode).toBe(0);
    expect(roundBare.stdout.trim().startsWith("{")).toBe(true);
    expect(JSON.parse(roundBare.stdout)).toEqual(JSON.parse(roundStd.stdout));

    // Classic gron | grep | ungron sparse-array compaction
    const filtered = await session.execute("gron /local/complex.json | grep -i molly | ungron");
    expect(filtered.exitCode).toBe(0);
    expect(JSON.parse(filtered.stdout)).toEqual({
      items: [{ title: "Molly Millions" }]
    });

    // Works on YAML input too
    const yamlGron = await session.execute("cat -y /local/complex.json | gron -b | grep '^\\.a\\.b'");
    expect(yamlGron.exitCode).toBe(0);
    expect(yamlGron.stdout.trim()).toBe(".a.b = true");

    // Manual pages
    const manGron = await session.execute("man gron");
    expect(manGron.exitCode).toBe(0);
    expect(manGron.stdout).toContain("--ungron");
    const manUngron = await session.execute("man ungron");
    expect(manUngron.exitCode).toBe(0);
    expect(manUngron.stdout).toContain("--compact");
  });

  it("supports toon, cat -t, and json -t with tabular arrays, quoting triggers, delimiters, and list fallback", async () => {
    const session = createTestSession();
    const local = new MemoryHostDriver();
    session.vfs.mount("/local", local);

    const payload = {
      location: { city: "Berlin", country: "DE" },
      tags: ["true", "123", "-dash", "#hash", "a,b", "plain", ""],
      emptyArr: [],
      emptyObj: {},
      records: [
        { id: 101, name: "Molly Millions", role: "Person", note: "ice, mirrored" },
        { id: 102, name: "Chiba City", role: "Location", note: "key: value" }
      ],
      mixed: [1, { nested: { ok: true } }, ["x", "y"]]
    };
    const rawJson = JSON.stringify(payload, null, 2) + "\n";
    await local.writeFile("/toon.json", rawJson);

    // Tabular array + scalar quoting rules
    const toonRes = await session.execute("toon /local/toon.json");
    expect(toonRes.exitCode).toBe(0);
    expect(toonRes.stdout.length).toBeLessThan(rawJson.length * 0.75);
    expect(toonRes.stdout).toContain("location:\n  city: Berlin\n  country: DE");
    expect(toonRes.stdout).toContain('tags[7]: "true","123","-dash","#hash","a,b",plain,""');
    expect(toonRes.stdout).toContain("emptyArr[0]:");
    expect(toonRes.stdout).toContain("emptyObj: {}");
    expect(toonRes.stdout).toContain("records[2]{id,name,role,note}:");
    expect(toonRes.stdout).toContain('  101,Molly Millions,Person,"ice, mirrored"');
    expect(toonRes.stdout).toContain('  102,Chiba City,Location,"key: value"');
    expect(toonRes.stdout).toContain("mixed[3]:\n  - 1\n  - nested:\n      ok: true\n  - [2]: x,y");

    // Tab (-T) and pipe (-d '|') delimiters
    const tabRes = await session.execute("toon -T /local/toon.json");
    expect(tabRes.exitCode).toBe(0);
    expect(tabRes.stdout).toContain("records[2\t]{id\tname\trole\tnote}:");
    expect(tabRes.stdout).toContain("  101\tMolly Millions\tPerson\tice, mirrored");

    const pipeRes = await session.execute("toon -d '|' /local/toon.json");
    expect(pipeRes.exitCode).toBe(0);
    expect(pipeRes.stdout).toContain("records[2|]{id|name|role|note}:");

    // cat -t and json -t and YAML piping
    const catToon = await session.execute("cat -t /local/toon.json");
    expect(catToon.exitCode).toBe(0);
    expect(catToon.stdout).toBe(toonRes.stdout);

    const jsonToon = await session.execute("json -t '.records' /local/toon.json");
    expect(jsonToon.exitCode).toBe(0);
    expect(jsonToon.stdout).toContain("[2]{id,name,role,note}:");

    const yamlToToon = await session.execute("cat -y /local/toon.json | toon");
    expect(yamlToToon.exitCode).toBe(0);
    expect(yamlToToon.stdout).toBe(toonRes.stdout);

    // Flag conflict rejections & manual page
    expect((await session.execute("cat -yt /local/toon.json")).exitCode).toBe(2);
    expect((await session.execute("json -ti -s .a=1 /local/toon.json")).exitCode).toBe(2);
    const manToon = await session.execute("man toon");
    expect(manToon.exitCode).toBe(0);
    expect(manToon.stdout).toContain("--delimiter");
  });

  it("supports SNX_FORMAT default unpiped views, printenv, -j overrides, YAML auto-detect, and export -s persistence", async () => {
    const sharedStorage = new Map<string, string>();
    const persistence = {
      getItem: (k: string) => sharedStorage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        sharedStorage.set(k, v);
      },
      removeItem: (k: string) => {
        sharedStorage.delete(k);
      }
    };

    const local = new MemoryHostDriver();
    await local.writeFile(
      "/data.json",
      JSON.stringify({
        title: "Chiba",
        records: [
          { id: 1, name: "Molly" },
          { id: 2, name: "Case" }
        ]
      }) + "\n"
    );

    const s1 = createTestSession({ persistence });
    s1.vfs.mount("/local", local);

    // Default SNX_FORMAT=json & printenv
    const peDefault = await s1.execute("printenv SNX_FORMAT");
    expect(peDefault.exitCode).toBe(0);
    expect(peDefault.stdout.trim()).toBe("json");
    expect((await s1.execute("printenv DOES_NOT_EXIST")).exitCode).toBe(1);
    expect((await s1.execute("printenv")).stdout).toContain("SNX_FORMAT=json");

    // Persist SNX_FORMAT=toon via export -s
    expect((await s1.execute("export -s SNX_FORMAT=toon")).exitCode).toBe(0);
    expect((await s1.execute("printenv SNX_FORMAT")).stdout.trim()).toBe("toon");

    // Unpiped cat & json automatically emit TOON
    const autoCat = await s1.execute("cat /local/data.json");
    expect(autoCat.exitCode).toBe(0);
    expect(autoCat.stdout).toContain("records[2]{id,name}:");

    const autoJson = await s1.execute("json '.records' /local/data.json");
    expect(autoJson.exitCode).toBe(0);
    expect(autoJson.stdout).toContain("[2]{id,name}:");

    // Explicit -j overrides back to canonical JSON
    const forceJson = await s1.execute("cat -j /local/data.json");
    expect(forceJson.exitCode).toBe(0);
    expect(JSON.parse(forceJson.stdout).title).toBe("Chiba");

    // Piped & redirected streams stay canonical JSON even with SNX_FORMAT=toon
    const piped = await s1.execute("cat /local/data.json | json -r '.title'");
    expect(piped.exitCode).toBe(0);
    expect(piped.stdout.trim()).toBe("Chiba");

    expect((await s1.execute("cat /local/data.json > /local/copy.json")).exitCode).toBe(0);
    const copiedRaw = await local.readFile("/copy.json", "utf-8");
    expect(JSON.parse(String(copiedRaw)).records).toHaveLength(2);

    // YAML input auto-detection on json & patch
    const yamlQuery = await s1.execute("cat -y /local/data.json | json -r '.records[0].name'");
    expect(yamlQuery.exitCode).toBe(0);
    expect(yamlQuery.stdout.trim()).toBe("Molly");

    expect((await s1.execute("patch -d 'title: Straylight' /local/copy.json")).exitCode).toBe(0);
    expect(JSON.parse(String(await local.readFile("/copy.json", "utf-8"))).title).toBe("Straylight");

    // Fresh session on the same VFS/persistence loads persisted SNX_FORMAT=toon from ~/settings
    const s2 = new ShellSession({
      vfs: s1.vfs,
      cwd: "/home/viosca",
      home: "/home/viosca",
      user: "viosca",
      persistence
    });
    await s2.loadStartupFiles();
    expect((await s2.execute("printenv SNX_FORMAT")).stdout.trim()).toBe("toon");
    expect((await s2.execute("cat /local/data.json")).stdout).toContain("records[2]{id,name}:");
  });

  it("provides /bin/feedback bouncer (RTFM intercept, Golden Rule gate, redaction, and Discussions links)", async () => {
    const session = createTestSession();
    const local = new MemoryHostDriver();
    session.vfs.mount("/local", local);

    // 1. Unknown-command hint fires for known external CLI tools, while arbitrary unknowns stay plain
    const jqFail = await session.execute("jq .title /local/data.json");
    expect(jqFail.exitCode).toBe(127);
    expect(jqFail.stderr).toContain("Use `json`");

    const plainUnknown = await session.execute("nonexistent_cmd_xyz");
    expect(plainUnknown.exitCode).toBe(127);
    expect(plainUnknown.stderr).toBe("nonexistent_cmd_xyz: command not found\n");

    // 2. RTFM local resolution catches built-in equivalents without emitting a GitHub URL
    const rtfm = await session.execute(
      `feedback -c "jq .title /local/data.json" -s "Need jq support"`
    );
    expect(rtfm.exitCode).toBe(0);
    expect(rtfm.stdout).toContain("[status: resolved-locally]");
    expect(rtfm.stdout).not.toContain("https://github.com/");

    // 3. Golden Rules gate declines out-of-scope suggestions
    const blocked = await session.execute(
      `feedback -c "ls /" -s "Allow bypassing rate limits for batch jobs"`
    );
    expect(blocked.exitCode).toBe(2);
    expect(blocked.stderr).toContain("GOLDEN_RULES.md");

    // 4. Concrete evidence gate rejects vague suggestions with no prior failure or -c
    const freshSession = createTestSession();
    const vague = await freshSession.execute(`feedback -s "Make everything better"`);
    expect(vague.exitCode).toBe(2);
    expect(vague.stderr).toContain("concrete evidence required");

    // 5. Failed command in session is captured automatically, redacted, saved to /local/feedback, and links to Discussions
    const badStat = await session.execute("stat --format=%s /local/file.txt");
    expect(badStat.exitCode).toBe(1);

    const drafted = await session.execute(
      `feedback -t flag -s "Support stat -c / --format format strings" -b "Using Bearer secretToken123456 with AID_TOKEN=my_secret_val for randy@example.com saves extra cat calls"`
    );
    expect(drafted.exitCode).toBe(0);
    expect(drafted.stdout).toContain("[status: drafted] sig:shell/stat#");
    expect(drafted.stdout).toContain("https://github.com/viosca/schemanix/discussions?discussions_q=");
    expect(drafted.stdout).toContain("https://github.com/viosca/schemanix/discussions/new?category=ideas&");
    expect(drafted.stdout).toContain("Bearer [REDACTED]");
    expect(drafted.stdout).toContain("AID_TOKEN=[REDACTED]");
    expect(drafted.stdout).toContain("[REDACTED_EMAIL]");
    expect(drafted.stdout).not.toContain("secretToken123456");
    expect(drafted.stdout).not.toContain("my_secret_val");
    expect(drafted.stdout).not.toContain("randy@example.com");

    const draftFiles = await local.readdir("/feedback");
    expect(draftFiles).toHaveLength(1);
    const savedText = String(await local.readFile(`/feedback/${draftFiles[0].name}`, "utf-8"));
    expect(savedText).toContain("Observed exit: `1`");
    expect(savedText).toContain("sig:shell/stat#");

    // 6. man feedback contains zero platform domain leakage
    const manFb = await session.execute("man feedback");
    expect(manFb.exitCode).toBe(0);
    expect(manFb.stdout.toLowerCase()).not.toContain("adventure");
    expect(manFb.stdout.toLowerCase()).not.toContain("wikipedia");
  });

  it("persists command history across ShellSession restarts via KeyValuePersistence and supports history -c", async () => {
    const store = new Map<string, string>();
    const persistence = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      }
    };

    const s1 = new ShellSession({ vfs: createTestSession().vfs, persistence });
    await s1.execute("pwd");
    await s1.execute("ls /");
    expect(s1.history).toEqual(["pwd", "ls /"]);

    // Simulate page reload / new ShellSession sharing same persistence
    const s2 = new ShellSession({ vfs: createTestSession().vfs, persistence });
    expect(s2.history).toEqual(["pwd", "ls /"]);
    const histOut = await s2.execute("history");
    expect(histOut.stdout).toContain("1  pwd");
    expect(histOut.stdout).toContain("2  ls /");

    await s2.execute("history -c");
    expect(s2.history).toEqual([]);
    expect(store.has("schemanix:history")).toBe(false);
  });

  it("supports head/tail -c byte slicing, cat --offset/--bytes, and grep -o on single-line minified content", async () => {
    const base = createTestSession();
    const localDriver = new MemoryHostDriver();
    (base.vfs as SchemanixVFS).mount("/local", localDriver);
    const session = new ShellSession({ vfs: base.vfs, cwd: "/local" });

    const minified = `${"a".repeat(20)}function bv2SyncSettingsCard(a){return a}${ "b".repeat(20)}`;
    await base.vfs.writeFile("/local/min.js", minified, "utf-8");

    const headC = await session.execute("head -c 10 /local/min.js");
    expect(headC.exitCode).toBe(0);
    expect(headC.stdout).toBe("a".repeat(10));

    const tailC = await session.execute("tail -c 10 /local/min.js");
    expect(tailC.exitCode).toBe(0);
    expect(tailC.stdout).toBe("b".repeat(10));

    const tailPlus = await session.execute("tail -c +21 /local/min.js");
    expect(tailPlus.exitCode).toBe(0);
    expect(tailPlus.stdout.startsWith("function bv2SyncSettingsCard")).toBe(true);

    const catSlice = await session.execute("cat --offset 20 --bytes 28 /local/min.js");
    expect(catSlice.exitCode).toBe(0);
    expect(catSlice.stdout).toBe("function bv2SyncSettingsCard");

    const grepO = await session.execute('grep -o "bv2[A-Za-z0-9_]+\\([^)]*\\)" /local/min.js');
    expect(grepO.exitCode).toBe(0);
    expect(grepO.stdout).toBe("bv2SyncSettingsCard(a)\n");
  });
});
