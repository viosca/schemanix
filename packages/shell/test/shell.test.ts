import { describe, expect, it } from "vitest";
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
import { AidDriver, parseStoryCardYaml } from "@schemanix/driver-aid";
import {
  ShellSession,
  UnbashParser,
  matchGlob,
  parsePosixFlags,
  type ArchiveDownloadPayload,
  type BatchProgressEvent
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
      if (!this.nodes.has(cur)) this.nodes.set(cur, { kind: "dir" });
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
  openEditor?: (filePath: string, initialContent: string) => Promise<string | null>;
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
  vfs.mount("/", new AidDriver({ transport }));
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

  it("parses clustered POSIX flags and dot-paths via aid-getopt POSIX mode", () => {
    const res = parsePosixFlags(["-la", "..", "Molly.yaml"], {
      "long|l": false,
      "all|a": false
    });
    expect(res.flags.long).toBe(true);
    expect(res.flags.all).toBe(true);
    expect(res.operands).toEqual(["..", "Molly.yaml"]);
    expect(res.errors).toEqual([]);
  });

  it("supports cd, pwd, ls columns & -l, symlinks, cat, globs, and grep pipelines", async () => {
    const session = createTestSession();

    expect((await session.execute("pwd")).stdout).toBe("/home/viosca\n");
    expect(session.formatPromptPath()).toBe("~");

    const cdRes = await session.execute("cd ~/adventures/active/cards");
    expect(cdRes.exitCode).toBe(0);
    expect((await session.execute("pwd")).stdout).toBe("/home/viosca/adventures/active/cards\n");
    expect(session.formatPromptPath()).toBe("~/adventures/active/cards");

    const lsRes = await session.execute("ls -la");
    expect(lsRes.exitCode).toBe(0);
    expect(lsRes.stdout).toContain("f:rw");
    expect(lsRes.stdout).toContain("Molly.yaml");
    expect(lsRes.stdout).toContain("Chiba_Clinic.yaml");
    expect(lsRes.stdout).toContain("by-type");

    // Piped ls emits 1 entry per line cleanly for grep
    const pipedLs = await session.execute('ls | grep -i "molly"');
    expect(pipedLs.exitCode).toBe(0);
    expect(pipedLs.stdout.trim()).toBe("Molly.yaml");

    const lsLinkRes = await session.execute("ls -l by-type/Person");
    expect(lsLinkRes.stdout).toContain("Molly.yaml -> ../../Molly.yaml");

    const pipeRes = await session.execute('cat *.yaml | grep -in "herbalist"');
    expect(pipeRes.exitCode).toBe(0);
    expect(pipeRes.stdout).toContain("herbalist");

    const recGrep = await session.execute('grep -rn "silver" ~/adventures/active');
    expect(recGrep.exitCode).toBe(0);
    const lines = recGrep.stdout.trim().split("\n");
    expect(lines).toHaveLength(2);

    await session.execute("cd ..");
    expect((await session.execute("pwd")).stdout).toBe("/home/viosca/adventures/active\n");
    const backRes = await session.execute("cd -");
    expect(backRes.stdout).toBe("/home/viosca/adventures/active/cards\n");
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

    const tab = await session.complete("cat c");
    expect(tab.completions).toEqual(["cards/", "context/"]);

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
    const redirCreate = await session.execute('echo "Title: Armitage" > cards/Armitage.yaml');
    expect(redirCreate.exitCode).toBe(0);
    expect((await session.execute("cat cards/Armitage.yaml")).stdout).toContain("title: Armitage");

    const redirAppend = await session.execute('echo "Trust no AI." >> context/memory.txt');
    expect(redirAppend.exitCode).toBe(0);
    expect((await session.execute("cat context/memory.txt")).stdout).toContain("Trust no AI.");

    // 2. touch creates an empty card
    expect((await session.execute("touch cards/Wintermute.yaml")).exitCode).toBe(0);
    expect((await session.execute("cat cards/Wintermute.yaml")).stdout).toContain("title: Wintermute");

    // 3. cp creates a copy with a brand-new entity ID
    const mollyOrig = parseStoryCardYaml((await session.execute("cat cards/Molly.yaml")).stdout);
    const cpRes = await session.execute("cp cards/Molly.yaml cards/Molly_Clone.yaml");
    expect(cpRes.exitCode).toBe(0);
    const mollyClone = parseStoryCardYaml((await session.execute("cat cards/Molly_Clone.yaml")).stdout);
    expect(mollyClone.id).toBeTruthy();
    expect(mollyClone.id).not.toBe(mollyOrig.id);

    // 4. mv performs atomic rename preserving the original entity ID
    const mvRes = await session.execute("mv cards/Molly_Clone.yaml cards/Molly_Renamed.yaml");
    expect(mvRes.exitCode).toBe(0);
    const mollyRenamed = parseStoryCardYaml((await session.execute("cat cards/Molly_Renamed.yaml")).stdout);
    expect(mollyRenamed.id).toBe(mollyClone.id);
    expect(mollyRenamed.title).toBe("Molly_Renamed");

    // 5. rm prompts by default; declining leaves the file intact, accepting or -f removes it
    nextConfirm = false;
    await session.execute("rm cards/Molly_Renamed.yaml");
    expect(prompts).toHaveLength(1);
    expect((await session.execute("ls cards")).stdout).toContain("Molly_Renamed.yaml");

    nextConfirm = true;
    expect((await session.execute("rm cards/Molly_Renamed.yaml")).exitCode).toBe(0);
    expect((await session.execute("ls cards")).stdout).not.toContain("Molly_Renamed.yaml");

    expect((await session.execute("rm -f cards/Armitage.yaml cards/Wintermute.yaml")).exitCode).toBe(0);
    expect((await session.execute("ls cards")).stdout).not.toContain("Armitage.yaml");

    // Non-interactive rm without -f refuses safely
    const nonInteractive = createTestSession();
    await nonInteractive.execute("cd ~/adventures/active");
    const refused = await nonInteractive.execute("rm cards/Molly.yaml");
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("refusing to remove");

    // 6. nano/edit updates file content via openEditor hook
    const editRes = await session.execute("nano context/authors_note.txt");
    expect(editRes.exitCode).toBe(0);
    expect((await session.execute("cat context/authors_note.txt")).stdout).toContain("Remember Case.");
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

    // Concurrent cp -r from ~/adventures/active/cards/ to /local/backup/
    const cpRes = await session.execute(
      "cp -r ~/adventures/active/cards/Molly.yaml ~/adventures/active/cards/Chiba_Clinic.yaml /local/backup/"
    );
    expect(cpRes.exitCode).toBe(0);
    expect(cpRes.stdout).toContain("Copied 2 files");
    expect(progressEvents.some((e) => e.operation === "cp" && e.completed === 2 && e.total === 2)).toBe(true);
    expect((await session.execute("cat /local/backup/Molly.yaml")).stdout).toContain("Molly");

    // scp with local:/ normalization
    const scpOut = await session.execute("scp /local/backup/Molly.yaml local:/staged/Molly_Staged.yaml");
    expect(scpOut.exitCode).toBe(0);
    const scpIn = await session.execute(
      "scp local:/staged/Molly_Staged.yaml ~/adventures/active/cards/Molly_Restored.yaml"
    );
    expect(scpIn.exitCode).toBe(0);
    expect((await session.execute("cat ~/adventures/active/cards/Molly_Restored.yaml")).stdout).toContain(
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
    expect((await session.execute("ls /local/unpacked")).stdout).toContain("Molly.yaml");

    // AbortSignal cancellation
    const controller = new AbortController();
    controller.abort();
    const aborted = await session.execute("cp /local/backup/Molly.yaml /local/aborted.yaml", {
      signal: controller.signal
    });
    expect(aborted.exitCode).toBe(130);
  });

  it("provides /bin, which, man, tree, find, stat, head, tail, wc, diff, hexdump, and more", async () => {
    const session = createTestSession();
    expect((await session.execute("ls /bin")).stdout).toContain("hexdump");
    expect((await session.execute("which grep hexdump")).stdout).toBe("/bin/grep\n/bin/hexdump\n");
    expect((await session.execute("which nonexistent")).exitCode).toBe(1);
    expect((await session.execute("man hexdump")).stdout).toContain("canonical hex + ASCII dump");

    const statRes = await session.execute("stat ~/adventures/active/cards/Molly.yaml");
    expect(statRes.exitCode).toBe(0);
    expect(statRes.stdout).toContain("ID: c1");
    expect(statRes.stdout).toContain("pinned: true");

    const treeRes = await session.execute("tree ~/adventures/active");
    expect(treeRes.exitCode).toBe(0);
    expect(treeRes.stdout).toContain("cards");
    expect(treeRes.stdout).toContain("Molly.yaml");

    const findRes = await session.execute('find ~/adventures/active -name "*.yaml"');
    expect(findRes.exitCode).toBe(0);
    expect(findRes.stdout).toContain("Molly.yaml");

    const headRes = await session.execute("head -n 2 ~/adventures/active/cards/Molly.yaml");
    expect(headRes.stdout.trim().split("\n")).toHaveLength(2);
    const tailRes = await session.execute("tail -n 1 ~/adventures/active/cards/Molly.yaml");
    expect(tailRes.stdout).toContain("value:");

    const wcRes = await session.execute("wc -l ~/adventures/active/context/memory.txt");
    expect(wcRes.exitCode).toBe(0);

    const diffRes = await session.execute(
      "diff ~/adventures/active/cards/Molly.yaml ~/adventures/active/cards/Chiba_Clinic.yaml"
    );
    expect(diffRes.exitCode).toBe(1);
    expect(diffRes.stdout).toContain("-title: Molly");

    const hexFileMore = await session.execute("hexdump -n 16 ~/adventures/active/cards/Molly.yaml | more");
    expect(hexFileMore.exitCode).toBe(0);
    expect(hexFileMore.stdout).toContain("00000000  ");
    expect(hexFileMore.stdout).toContain("00000010");

    const catHexMore = await session.execute("cat ~/adventures/active/cards/Molly.yaml | hd -n 16 | more");
    expect(catHexMore.stdout).toBe(hexFileMore.stdout);

    expect((await session.execute("which less")).stdout).toBe("/bin/less\n");
    expect((await session.execute("man less")).stdout).toContain("alias for more");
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

    // 2. ls -O & ls -v
    const lsStats = await session.execute("ls -lh -O plays,votes,flags ~/scenarios");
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
    expect((await session.execute("ll ~/scenarios")).stdout).toContain("Cyber_Sprawl");

    // Self-referential alias safety
    await session.execute("alias ls='ls -h'");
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

    const byVotes = await session.execute("ls -1 -s votes /search/scenarios/popular");
    expect(byVotes.stdout.trim().split("\n")).toEqual(["Starfall_Keep", "Neon_Rain", "Unlisted_Lab"]);

    const byPlaysAsc = await session.execute("ls -1 --sort=+plays /search/scenarios/popular");
    expect(byPlaysAsc.stdout.trim().split("\n")).toEqual(["Unlisted_Lab", "Starfall_Keep", "Neon_Rain"]);

    const byOwnerDesc = await session.execute("ls -1 -s owner -r /search/scenarios/popular");
    expect(byOwnerDesc.stdout.trim().split("\n")[0]).toBe("Starfall_Keep");

    // 3. Schema filtering (-w / --where / --filter)
    const highPlaysScripts = await session.execute(
      'ls -1 -w "plays>=1k" -w scripts /search/scenarios/popular'
    );
    expect(highPlaysScripts.stdout.trim()).toBe("Neon_Rain");

    const noirUnlisted = await session.execute(
      'ls -1 --where "tags~noir && unl" /search/scenarios/popular'
    );
    expect(noirUnlisted.stdout.trim()).toBe("Unlisted_Lab");

    const notAlice = await session.execute(
      "ls -1 --filter owner!=alice /search/scenarios/popular"
    );
    expect(notAlice.stdout.trim()).toBe("Starfall_Keep");

    const draftCheck = await session.execute("ls -1 -w prv ~/scenarios");
    expect(draftCheck.stdout.trim()).toBe("My_Draft");

    // Card metadata filtering (-w pinned && type=Person)
    const cardFilter = await session.execute(
      "ls -1 -w pinned -w type=Person /search/scenarios/popular/Neon_Rain/cards"
    );
    expect(cardFilter.exitCode).toBe(0);
    expect(cardFilter.stdout.trim()).toBe("Cipher.yaml");

    // 4. Creator home shortcuts: cd -o <file>, cd -o (from inside), ~user tilde expansion, Tab completion
    const cdOwnerFromSearch = await session.execute("cd -o /search/scenarios/popular/Neon_Rain");
    expect(cdOwnerFromSearch.exitCode).toBe(0);
    expect(cdOwnerFromSearch.stdout.trim()).toBe("/home/alice");
    expect((await session.execute("pwd")).stdout.trim()).toBe("/home/alice");

    // cd -o from inside a nested card/scenario directory
    await session.execute("cd /search/scenarios/popular/Starfall_Keep/cards");
    const cdOwnerHere = await session.execute("cd -o");
    expect(cdOwnerHere.exitCode).toBe(0);
    expect(cdOwnerHere.stdout.trim()).toBe("/home/bob");

    // Tab completion for ~a -> ~alice/ (now cached in /home)
    const tabRes = await session.complete("cd ~al");
    expect(tabRes.completions).toEqual(["~alice/"]);

    // POSIX ~username tilde expansion in ls and cd
    const tildeLs = await session.execute("ls -1 ~alice/scenarios");
    expect(tildeLs.stdout.trim().split("\n")).toEqual(["Neon_Rain", "Unlisted_Lab"]);
    expect((await session.execute("cd ~alice/scenarios && pwd")).stdout.trim()).toBe(
      "/home/alice/scenarios"
    );

    // Non-creator system file rejects cd -o gracefully
    const rootErr = await session.execute("cd -o /etc/bashrc");
    expect(rootErr.exitCode).toBe(1);
    expect(rootErr.stderr).toContain("no creator home directory");
  });
});
