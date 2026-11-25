import { describe, expect, it } from "vitest";
import { SchemanixVFS, type GraphQLTransport } from "@schemanix/core";
import { AidDriver, parseStoryCardYaml } from "@schemanix/driver-aid";
import { ShellSession, UnbashParser, matchGlob, parsePosixFlags } from "@schemanix/shell";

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

  it("supports cd, pwd, ls -la, symlinks, cat, globs, and grep pipelines", async () => {
    const session = createTestSession();

    expect((await session.execute("pwd")).stdout).toBe("/\n");

    const cdRes = await session.execute("cd /adventures/active/cards");
    expect(cdRes.exitCode).toBe(0);
    expect((await session.execute("pwd")).stdout).toBe("/adventures/active/cards\n");

    const lsRes = await session.execute("ls -la");
    expect(lsRes.exitCode).toBe(0);
    expect(lsRes.stdout).toContain("Molly.yaml");
    expect(lsRes.stdout).toContain("Chiba_Clinic.yaml");
    expect(lsRes.stdout).toContain("by-type");

    const lsLinkRes = await session.execute("ls -l by-type/Person");
    expect(lsLinkRes.stdout).toContain("Molly.yaml -> ../../Molly.yaml");

    const pipeRes = await session.execute('cat *.yaml | grep -in "herbalist"');
    expect(pipeRes.exitCode).toBe(0);
    expect(pipeRes.stdout).toContain("herbalist");

    const recGrep = await session.execute('grep -rn "silver" /adventures/active');
    expect(recGrep.exitCode).toBe(0);
    const lines = recGrep.stdout.trim().split("\n");
    expect(lines).toHaveLength(2);

    await session.execute("cd ..");
    expect((await session.execute("pwd")).stdout).toBe("/adventures/active\n");
    const backRes = await session.execute("cd -");
    expect(backRes.stdout).toBe("/adventures/active/cards\n");
    await session.execute("cd ~");
    expect((await session.execute("pwd")).stdout).toBe("/\n");
  });

  it("handles env expansions, single-quote preservation, &&/||, cancellation, and tab completion", async () => {
    const session = createTestSession();
    await session.execute("cd /adventures/active");

    expect((await session.execute("echo $PWD")).stdout).toBe("/adventures/active\n");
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

    await session.execute("cd /adventures/active");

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
    await nonInteractive.execute("cd /adventures/active");
    const refused = await nonInteractive.execute("rm cards/Molly.yaml");
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("refusing to remove");

    // 6. nano/edit updates file content via openEditor hook
    const editRes = await session.execute("nano context/authors_note.txt");
    expect(editRes.exitCode).toBe(0);
    expect((await session.execute("cat context/authors_note.txt")).stdout).toContain("Remember Case.");
  });
});
