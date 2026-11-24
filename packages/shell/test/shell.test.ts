import { describe, expect, it } from "vitest";
import { SchemanixVFS, type GraphQLTransport } from "@schemanix/core";
import { AidDriver } from "@schemanix/driver-aid";
import { ShellSession, UnbashParser, matchGlob, parsePosixFlags } from "@schemanix/shell";

function createTestSession() {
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
        return {
          adventure: {
            id: "a1",
            shortId: "ADV1",
            title: "Night City",
            memory: "Case works in Chiba City with silver cyberware.",
            authorsNote: "Cyberpunk noir.",
            instructions: "Stay gritty.",
            storyCards: [
              {
                id: "c1",
                title: "Molly",
                type: "Person",
                keys: "molly, herbalist, razor",
                value: "A quiet herbalist apprentice carrying a silver satchel.",
                isPinned: true
              },
              {
                id: "c2",
                title: "Chiba Clinic",
                type: "Location",
                keys: "clinic, chiba",
                value: "A neon-lit back-alley clinic.",
                isPinned: false
              }
            ],
            actionWindow: [{ id: "act1", type: "story", text: "Rain falls over the sprawl." }]
          }
        } as T;
      }
      if (operationName === "GetAdventureScripts") {
        return { adventureScripts: [] } as T;
      }
      throw new Error(`Unexpected GQL op: ${operationName}`);
    }
  };

  const vfs = new SchemanixVFS();
  vfs.mount("/", new AidDriver({ transport }));
  return new ShellSession({ vfs, user: "viosca", color: false });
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

    // grep -rn skips symlinks (no duplicate hits from by-type/ or pinned/)
    const recGrep = await session.execute('grep -rn "silver" /adventures/active');
    expect(recGrep.exitCode).toBe(0);
    const lines = recGrep.stdout.trim().split("\n");
    expect(lines).toHaveLength(2); // Molly.yaml + context/memory.txt

    // cd .. and cd - and cd ~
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
});
