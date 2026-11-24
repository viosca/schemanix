import { describe, expect, it } from "vitest";
import { SchemanixVFS, type GraphQLTransport } from "@schemanix/core";
import {
  AID_DEFAULT_ENDPOINT,
  AidDriver,
  assertPublishAllowed,
  parseStoryCardYaml,
  serializeStoryCardYaml
} from "@schemanix/driver-aid";

function createMockTransport() {
  const calls: Array<{ operationName: string; variables: Record<string, unknown> }> = [];

  const transport: GraphQLTransport = {
    async request<T>(operationName: string, _query: string, variables: Record<string, unknown> = {}): Promise<T> {
      calls.push({ operationName, variables });

      if (operationName === "UserContextGetUser") {
        return {
          user: {
            id: "user-1",
            username: "Random_Variable",
            createdAt: "2026-01-01T00:00:00Z",
            settings: { theme: "oled-black" },
            continueAdventure: { shortId: "PPAY-feOMK7X", title: "She Chose You?!" }
          }
        } as T;
      }

      if (operationName === "SearchMyContent") {
        const input = (variables.input ?? {}) as { contentType?: string };
        if (input.contentType === "adventure") {
          return {
            search: {
              total: 2,
              hasMore: false,
              items: [
                {
                  id: "adv-1",
                  shortId: "PPAY-feOMK7X",
                  title: "She Chose You?!",
                  tags: ["fantasy", "rpg"],
                  createdAt: "2026-10-01T00:00:00Z",
                  editedAt: "2026-11-24T00:00:00Z",
                  deletedAt: null
                },
                {
                  id: "adv-deleted",
                  shortId: "DEL-111",
                  title: "Old Draft",
                  createdAt: "2026-09-01T00:00:00Z",
                  deletedAt: "2026-10-15T00:00:00Z"
                }
              ]
            }
          } as T;
        }
        return {
          search: {
            total: 1,
            hasMore: false,
            items: [
              {
                id: "scn-1",
                shortId: "SCN-core1",
                title: "Fantasy Core",
                createdAt: "2026-08-01T00:00:00Z",
                updatedAt: "2026-11-01T00:00:00Z",
                deletedAt: null
              }
            ]
          }
        } as T;
      }

      if (operationName === "GetGameplayAdventure") {
        return {
          adventure: {
            id: "adv-1",
            shortId: "PPAY-feOMK7X",
            title: "She Chose You?!",
            memory: "You are a silver-blade apprentice.",
            authorsNote: "Keep pacing brisk.",
            instructions: "Write in second person.",
            gameState: { turn: 7 },
            storyCards: [
              {
                id: "c1",
                title: "Molly",
                type: "Person",
                keys: "molly, herbalist",
                value: "A quiet herbalist apprentice carrying a silver satchel.",
                isPinned: true
              },
              {
                id: "c2",
                title: "Guard",
                type: "Person",
                keys: "guard, gate",
                value: "First gate guard.",
                isPinned: false
              },
              {
                id: "c3",
                title: "Guard",
                type: "Location",
                keys: "watchtower",
                value: "Second guard card with duplicate title.",
                isPinned: false
              }
            ],
            actionWindow: [
              { id: "a1", type: "story", text: "You enter Oakhaven." },
              { id: "a2", type: "do", text: "You wave at Molly." }
            ]
          }
        } as T;
      }

      if (operationName === "GetAdventureScripts") {
        return {
          adventureScripts: [{ id: "s1", shortId: "MOD-1", title: "Entity-Cards", enabled: true, builtIn: false }]
        } as T;
      }

      if (operationName === "GetScenarioDetails") {
        return {
          scenario: {
            id: "scn-1",
            shortId: "SCN-core1",
            title: "Fantasy Core",
            state: {
              prompt: "Welcome to the realm.",
              plotEssentials: "Magic is rare.",
              authorsNote: "Descriptive style.",
              instructions: "Use vivid sensory details.",
              storyCards: [],
              scripts: {
                sharedLibrary: "function helper() { return 1; }",
                onInput: "const modifier = (text) => ({ text });",
                onModelContext: "",
                onOutput: ""
              }
            }
          }
        } as T;
      }

      throw new Error(`Unexpected operation: ${operationName}`);
    }
  };

  return { transport, calls };
}

describe("@schemanix/driver-aid", () => {
  it("exports default AI Dungeon GraphQL endpoint", () => {
    expect(AID_DEFAULT_ENDPOINT).toBe("https://api.aidungeon.com/graphql");
  });

  it("round-trips Story Card objects via js-yaml", () => {
    const card = {
      id: "894102",
      title: "Molly",
      type: "Person",
      keys: "molly, apprentice, herbalist",
      isPinned: true,
      value: "A quiet herbalist apprentice who carries a silver satchel."
    };

    const text = serializeStoryCardYaml(card);
    expect(text).toContain("title: Molly");
    expect(text).toContain("id: '894102'");

    const parsed = parseStoryCardYaml(text);
    expect(parsed.id).toBe("894102");
    expect(parsed.title).toBe("Molly");
    expect(parsed.type).toBe("Person");
    expect(parsed.keys).toBe("molly, apprentice, herbalist");
    expect(parsed.isPinned).toBe(true);
    expect(parsed.value).toBe(card.value);
  });

  it("blocks publishScenario mutations unless forced", () => {
    expect(() => assertPublishAllowed("mutation PublishScenario { publishScenario(...) }")).toThrow(
      /SAFETY GUARD/
    );
    expect(() => assertPublishAllowed("mutation PublishScenario { publishScenario(...) }", true)).not.toThrow();
    expect(() => assertPublishAllowed("query GetGameplayAdventure { adventure { id } }")).not.toThrow();
  });

  it("projects AID GraphQL hierarchy into VFS with symlinks, disambiguation, and TTL caching", async () => {
    const { transport, calls } = createMockTransport();
    const driver = new AidDriver({ transport });
    const vfs = new SchemanixVFS();
    vfs.mount("/", driver);

    // Root & /user
    const rootDirs = await vfs.readdir("/");
    expect(rootDirs.map((d) => d.name).sort()).toEqual(["adventures", "scenarios", "user"]);
    const profile = JSON.parse((await vfs.readFile("/user/profile.json", "utf-8")) as string);
    expect(profile.username).toBe("Random_Variable");

    // /adventures + active symlink + trash + by-tag
    const advDirs = await vfs.readdir("/adventures");
    expect(advDirs.map((d) => d.name)).toContain("active");
    expect(advDirs.map((d) => d.name)).toContain("She_Chose_You--PPAY-feOMK7X");
    expect(await vfs.readlink("/adventures/active")).toBe("/adventures/She_Chose_You--PPAY-feOMK7X");

    const trashDirs = await vfs.readdir("/adventures/trash");
    expect(trashDirs.map((d) => d.name)).toEqual(["Old_Draft--DEL-111"]);

    const tagLinks = await vfs.readdir("/adventures/by-tag/fantasy");
    expect(tagLinks[0].type).toBe("symlink");
    expect(await vfs.readFile("/adventures/by-tag/fantasy/She_Chose_You--PPAY-feOMK7X/context/memory.txt")).toBe(
      "You are a silver-blade apprentice."
    );

    // Raw shortId addressing & duplicate card disambiguation
    const cardFiles = await vfs.readdir("/adventures/PPAY-feOMK7X/cards");
    expect(cardFiles.map((c) => c.name)).toContain("Molly.yaml");
    expect(cardFiles.map((c) => c.name)).toContain("Guard.yaml");
    expect(cardFiles.map((c) => c.name)).toContain("Guard__2.yaml");

    // Read all 3 cards + pinned + by-type symlinks and verify GetGameplayAdventure ran only once!
    const mollyText = (await vfs.readFile("/adventures/active/cards/by-type/Person/Molly.yaml", "utf-8")) as string;
    expect(mollyText).toContain("herbalist");
    expect(await vfs.readFile("/adventures/active/cards/pinned/Molly.yaml", "utf-8")).toBe(mollyText);
    expect(await vfs.readFile("/adventures/active/cards/Guard.yaml", "utf-8")).toContain("First gate guard.");
    expect(await vfs.readFile("/adventures/active/cards/Guard__2.yaml", "utf-8")).toContain(
      "Second guard card"
    );

    const advFetches = calls.filter((c) => c.operationName === "GetGameplayAdventure");
    expect(advFetches).toHaveLength(1);

    // Action history
    const history = (await vfs.readFile("/adventures/active/history.log", "utf-8")) as string;
    expect(history).toContain("[1] [story] You enter Oakhaven.");

    // Scenario draft state scripts
    const sharedLib = await vfs.readFile("/scenarios/SCN-core1/scripts/sharedLibrary.js", "utf-8");
    expect(sharedLib).toBe("function helper() { return 1; }");
    const scnCall = calls.find((c) => c.operationName === "GetScenarioDetails");
    expect(scnCall?.variables.viewPublished).toBe(false);
  });
});
