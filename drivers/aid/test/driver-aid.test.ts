import { describe, expect, it } from "vitest";
import { FetchHttpTransport, SchemanixVFS, type GraphQLTransport } from "@schemanix/core";
import {
  AID_DEFAULT_ENDPOINT,
  AidDriver,
  assertPublishAllowed,
  parseStoryCardJson,
  parseStoryCardYaml,
  serializeStoryCardJson,
  serializeStoryCardYaml,
  unsanitizeSegment
} from "@schemanix/driver-aid";

function createStatefulMockTransport() {
  const calls: Array<{ operationName: string; variables: Record<string, unknown> }> = [];

  const adventures = new Map<string, any>([
    [
      "PPAY-feOMK7X",
      {
        id: "adv-1",
        shortId: "PPAY-feOMK7X",
        scenarioId: "scn-1",
        scenario: { id: "scn-1", shortId: "SCN-core1" },
        title: "She Chose You?!",
        tags: ["fantasy", "rpg"],
        createdAt: "2026-10-01T00:00:00Z",
        editedAt: "2026-11-24T00:00:00Z",
        deletedAt: null,
        memory: "You are a silver-blade apprentice.",
        authorsNote: "Keep pacing brisk.",
        state: {
          instructions: { type: "custom", scenario: "Original scenario rules", custom: "Write in second person." },
          storySummary: "Apprentice arrives in Oakhaven."
        },
        gameState: { turn: 7 },
        storyCards: [
          {
            id: "c1",
            title: "Molly",
            type: "Person",
            keys: "molly, herbalist",
            value: "A quiet herbalist apprentice carrying a silver satchel.",
            description: "",
            isPinned: true,
            useForCharacterCreation: false
          },
          {
            id: "c2",
            title: "Guard",
            type: "Person",
            keys: "guard, gate",
            value: "First gate guard.",
            description: "",
            isPinned: false,
            useForCharacterCreation: false
          },
          {
            id: "c3",
            title: "Guard",
            type: "Location",
            keys: "watchtower",
            value: "Second guard card with duplicate title.",
            description: "",
            isPinned: false,
            useForCharacterCreation: false
          }
        ],
        actionWindow: [
          { id: "a1", type: "story", text: "You enter Oakhaven." },
          { id: "a2", type: "do", text: "You wave at Molly." }
        ]
      }
    ],
    [
      "DEL-111",
      {
        id: "adv-deleted",
        shortId: "DEL-111",
        title: "Old Draft",
        createdAt: "2026-09-01T00:00:00Z",
        deletedAt: "2026-10-15T00:00:00Z",
        storyCards: [],
        actionWindow: []
      }
    ]
  ]);

  const scenarios = new Map<string, any>([
    [
      "SCN-core1",
      {
        id: "scn-1",
        shortId: "SCN-core1",
        title: "Fantasy Core",
        user: { id: "user-1", username: "Random_Variable" },
        createdAt: "2026-08-01T00:00:00Z",
        updatedAt: "2026-11-01T00:00:00Z",
        deletedAt: null,
        state: {
          prompt: "Welcome to the realm.",
          plotEssentials: "Magic is rare.",
          authorsNote: "Descriptive style.",
          instructions: { type: "scenario", scenario: "Use vivid sensory details." },
          storySummary: "",
          storyCards: [],
          scripts: {
            sharedLibrary: "function helper() { return 1; }",
            onInput: "const modifier = (text) => ({ text });",
            onModelContext: "",
            onOutput: ""
          }
        }
      }
    ]
  ]);

  const userSettings: Record<string, unknown> = {
    theme: "oled-black",
    whatsNewAidungeonLastVisitedAt: "2026-11-01T00:00:00Z"
  };

  const transport: GraphQLTransport = {
    async request<T>(operationName: string, _query: string, variables: Record<string, unknown> = {}): Promise<T> {
      calls.push({ operationName, variables });

      if (operationName === "UserContextGetUser") {
        return {
          user: {
            id: "user-1",
            username: "Random_Variable",
            createdAt: "2026-01-01T00:00:00Z",
            settings: { ...userSettings },
            continueAdventure: { shortId: "PPAY-feOMK7X", title: "She Chose You?!" }
          }
        } as T;
      }

      if (operationName === "SaveUserSettings") {
        const incoming = (variables.settings ?? {}) as Record<string, unknown>;
        if ("whatsNewAidungeonLastVisitedAt" in incoming) {
          throw new Error("BAD_USER_INPUT: Use the dedicated What's New mutations to update this state");
        }
        for (const [k, v] of Object.entries(incoming)) {
          if (v === null) {
            delete userSettings[k];
          } else {
            userSettings[k] = v;
          }
        }
        return {
          saveSettings: {
            code: "SUCCESS",
            success: true,
            message: "Successfully saved settings",
            user: {
              id: "user-1",
              settings: { ...userSettings }
            }
          }
        } as T;
      }

      if (operationName === "GetPublicUser") {
        const username = String(variables.username || "");
        if (username.toLowerCase() === "mileswinter") {
          return {
            user: {
              id: "user-mw",
              username: "MilesWinter",
              createdAt: "2024-01-01T00:00:00Z",
              publishedCreationsCount: 1
            }
          } as T;
        }
        if (username.toLowerCase() === "lionhearted ricky") {
          return {
            user: {
              id: "user-lr",
              username: "Lionhearted Ricky",
              createdAt: "2025-01-01T00:00:00Z",
              publishedCreationsCount: 1
            }
          } as T;
        }
        return { user: null } as T;
      }

      if (operationName === "SearchMyContent") {
        const input = (variables.input ?? {}) as {
          contentType?: string;
          username?: string;
          profileSurface?: boolean;
          published?: boolean;
          isCurrentUser?: boolean;
          contentFilters?: string[];
          searchTerm?: string;
          sortOrder?: string;
        };
        if (input.profileSurface && input.username === "Lionhearted Ricky") {
          return {
            search: {
              total: 1,
              hasMore: false,
              items:
                input.contentType === "scenario"
                  ? [
                      {
                        id: "scn-dark",
                        shortId: "pzzlwxJzsz-N",
                        title: "You, the Dark Lord",
                        published: true,
                        unlisted: false,
                        adventuresPlayed: 101353,
                        user: { id: "user-lr", username: "Lionhearted Ricky" }
                      }
                    ]
                  : []
            }
          } as T;
        }
        if (input.profileSurface && input.username === "MilesWinter") {
          return {
            search: {
              total: 1,
              hasMore: false,
              items:
                input.contentType === "scenario"
                  ? [
                      {
                        id: "scn-pub",
                        shortId: "PUB-999",
                        title: "Public Tale",
                        published: true,
                        unlisted: false,
                        adventuresPlayed: 42,
                        user: { id: "user-mw", username: "MilesWinter" }
                      }
                    ]
                  : []
            }
          } as T;
        }
        if (input.published && !input.isCurrentUser) {
          return {
            search: {
              total: 1,
              hasMore: false,
              items: [
                {
                  id: "scn-pub",
                  shortId: "PUB-999",
                  title: "Public Tale",
                  published: true,
                  unlisted: false,
                  adventuresPlayed: 42,
                  user: { id: "user-mw", username: "MilesWinter" }
                }
              ]
            }
          } as T;
        }
        const rawItems =
          input.contentType === "adventure"
            ? Array.from(adventures.values())
            : Array.from(scenarios.values());
        const wantsDeleted = Array.isArray(input.contentFilters) && input.contentFilters.includes("deleted");
        const items = rawItems.filter((it) => (wantsDeleted ? Boolean(it.deletedAt) : !it.deletedAt));
        return { search: { total: items.length, hasMore: false, items } } as T;
      }

      if (operationName === "GetGameplayAdventure") {
        return { adventure: adventures.get(String(variables.shortId)) ?? null } as T;
      }

      if (operationName === "GetAdventureScripts") {
        return {
          adventureScripts: [{ id: "s1", shortId: "MOD-1", title: "Entity-Cards", enabled: true, builtIn: false }]
        } as T;
      }

      if (operationName === "GetScenarioDetails") {
        const sid = String(variables.shortId);
        if (sid === "PUB-999") {
          return {
            scenario: {
              id: "scn-pub",
              shortId: "PUB-999",
              title: "Public Tale",
              published: true,
              user: { id: "user-mw", username: "MilesWinter" },
              state: {
                prompt: "Public scenario prompt.",
                storyCards: []
              }
            }
          } as T;
        }
        if (sid === "pzzlwxJzsz-N") {
          return {
            scenario: {
              id: "scn-dark",
              shortId: "pzzlwxJzsz-N",
              title: "You, the Dark Lord",
              published: true,
              user: { id: "user-lr", username: "Lionhearted Ricky" },
              state: {
                prompt: "Rule the realm.",
                storyCards: []
              }
            }
          } as T;
        }
        return { scenario: scenarios.get(sid) ?? null } as T;
      }

      if (operationName === "CreateStoryCard") {
        const input = variables.input as any;
        const container =
          input.contentType === "scenario" ? scenarios.get(input.shortId)?.state : adventures.get(input.shortId);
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
        container.storyCards.push(card);
        return { createStoryCard: { code: "SUCCESS", success: true, message: "OK", storyCard: card } } as T;
      }

      if (operationName === "UpdateStoryCard") {
        const input = variables.input as any;
        const container =
          input.contentType === "scenario" ? scenarios.get(input.shortId)?.state : adventures.get(input.shortId);
        const card = container.storyCards.find((c: any) => String(c.id) === String(input.id));
        Object.assign(card, {
          title: input.title,
          type: input.type,
          keys: input.keys,
          value: input.value,
          description: input.description,
          isPinned: input.isPinned,
          useForCharacterCreation: input.useForCharacterCreation
        });
        return { updateStoryCard: { code: "SUCCESS", success: true, message: "OK", storyCard: card } } as T;
      }

      if (operationName === "DeleteStoryCard") {
        const input = variables.input as any;
        const container =
          input.contentType === "scenario" ? scenarios.get(input.shortId)?.state : adventures.get(input.shortId);
        container.storyCards = container.storyCards.filter((c: any) => String(c.id) !== String(input.id));
        return { deleteStoryCard: { code: "SUCCESS", success: true, message: "OK" } } as T;
      }

      if (operationName === "UpdateAdventurePlot") {
        const input = variables.input as any;
        const adv = adventures.get(input.shortId);
        if (input.memory !== undefined) adv.memory = input.memory;
        if (input.authorsNote !== undefined) adv.authorsNote = input.authorsNote;
        return { updateAdventurePlot: { code: "SUCCESS", success: true, adventure: adv } } as T;
      }

      if (operationName === "UpdateAdventureDetails") {
        const input = variables.input as any;
        const adv = adventures.get(input.shortId);
        if (input.title !== undefined) adv.title = input.title;
        return { updateAdventureDetails: { code: "SUCCESS", success: true, adventure: adv } } as T;
      }

      if (operationName === "UpdateAdventureState") {
        const input = variables.input as any;
        const adv = adventures.get(input.shortId);
        adv.state = { ...(adv.state ?? {}), ...(input.state ?? {}) };
        if (input.state && !("instructions" in input.state) && !("storySummary" in input.state)) {
          adv.gameState = { ...(adv.gameState ?? {}), ...input.state };
        }
        return { updateAdventureState: { code: "SUCCESS", success: true, adventure: adv } } as T;
      }

      if (operationName === "DeleteAdventure") {
        const adv = adventures.get(String(variables.shortId));
        adv.deletedAt = "2026-11-24T20:00:00Z";
        return { deleteAdventure: { code: "SUCCESS", success: true } } as T;
      }

      if (operationName === "RestoreAdventure") {
        const adv = adventures.get(String(variables.shortId));
        adv.deletedAt = null;
        return { restoreAdventure: { code: "SUCCESS", success: true } } as T;
      }

      if (operationName === "UpdateScenario") {
        const input = variables.input as any;
        const scn = scenarios.get(input.shortId);
        if (input.title !== undefined) scn.title = input.title;
        if (input.description !== undefined) scn.description = input.description;
        if (input.prompt !== undefined) scn.state.prompt = input.prompt;
        if (input.memory !== undefined) scn.state.plotEssentials = input.memory;
        if (input.authorsNote !== undefined) scn.state.authorsNote = input.authorsNote;
        if (input.details?.instructions) scn.state.instructions = input.details.instructions;
        return { updateScenario: { success: true, scenario: scn } } as T;
      }

      if (operationName === "UpdateScenarioScripts") {
        const scn = scenarios.get(String(variables.shortId));
        scn.state.scripts = variables.gameCode;
        return { updateScenarioScripts: { success: true, scenario: scn } } as T;
      }

      throw new Error(`Unexpected operation: ${operationName}`);
    }
  };

  return { transport, calls, adventures, scenarios };
}

describe("@schemanix/driver-aid", () => {
  it("exports default AI Dungeon GraphQL endpoint", () => {
    expect(AID_DEFAULT_ENDPOINT).toBe("https://api.aidungeon.com/graphql");
  });

  it("round-trips Story Card objects via js-yaml and accepts capitalized aliases", () => {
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

    const aliased = parseStoryCardYaml("Title: Dragon\nType: Creature\nKeys: dragon, wyrm\nPinned: true\nEntry: A fierce wyrm.");
    expect(aliased.title).toBe("Dragon");
    expect(aliased.type).toBe("Creature");
    expect(aliased.keys).toBe("dragon, wyrm");
    expect(aliased.isPinned).toBe(true);
    expect(aliased.value).toBe("A fierce wyrm.");
  });

  it("blocks publishScenario mutations unless forced", () => {
    expect(() => assertPublishAllowed("mutation PublishScenario { publishScenario(...) }")).toThrow(
      /SAFETY GUARD/
    );
    expect(() => assertPublishAllowed("mutation PublishScenario { publishScenario(...) }", true)).not.toThrow();
    expect(() => assertPublishAllowed("query GetGameplayAdventure { adventure { id } }")).not.toThrow();
  });

  it("projects AID GraphQL hierarchy into /home/<user> and /search with verbatim titles and TTL caching", async () => {
    const { transport, calls } = createStatefulMockTransport();
    const driver = new AidDriver({ transport });
    const vfs = new SchemanixVFS();
    vfs.mount("/", driver);

    const rootDirs = await vfs.readdir("/");
    expect(rootDirs.map((d) => d.name).sort()).toEqual(["home", "search"]);

    const homeUsers = await vfs.readdir("/home");
    expect(homeUsers.map((d) => d.name)).toEqual(["Random_Variable"]);

    const profile = JSON.parse(
      (await vfs.readFile("/home/Random_Variable/profile", "utf-8")) as string
    );
    expect(profile.username).toBe("Random_Variable");

    const advDirsBeforeBind = await vfs.readdir("/home/Random_Variable/adventures");
    expect(advDirsBeforeBind.map((d) => d.name)).not.toContain("active");
    await expect(vfs.readlink("/home/Random_Variable/adventures/active")).rejects.toMatchObject({
      code: "ENOENT"
    });

    driver.setActiveAdventureShortId("PPAY-feOMK7X");
    vfs.invalidatePath("/home/Random_Variable/adventures");

    const advDirs = await vfs.readdir("/home/Random_Variable/adventures");
    expect(advDirs.map((d) => d.name)).toContain("active");
    expect(advDirs.map((d) => d.name)).toContain("She Chose You?!");
    expect(advDirs.find((d) => d.name === "She Chose You?!")?.modeTag).toBe("j:prv");
    expect(await vfs.readlink("/home/Random_Variable/adventures/active")).toBe(
      "/home/Random_Variable/adventures/She Chose You?!"
    );

    const trashDirs = await vfs.readdir("/home/Random_Variable/adventures/trash");
    expect(trashDirs.map((d) => d.name)).toEqual(["Old Draft"]);

    expect(await vfs.readFile("/home/Random_Variable/adventures/active/instructions")).toBe(
      "Write in second person."
    );
    expect(await vfs.readFile("/home/Random_Variable/adventures/active/storySummary")).toBe(
      "Apprentice arrives in Oakhaven."
    );

    const mollyText = (await vfs.readFile(
      "/home/Random_Variable/adventures/active/storyCards/by-type/Person/Molly",
      "utf-8"
    )) as string;
    expect(parseStoryCardJson(mollyText).keys).toContain("herbalist");
    expect(await vfs.readFile("/home/Random_Variable/adventures/active/storyCards/pinned/Molly", "utf-8")).toBe(
      mollyText
    );
    expect(await vfs.readFile("/home/Random_Variable/adventures/active/storyCards/Guard", "utf-8")).toContain(
      "First gate guard."
    );
    expect(
      await vfs.readFile("/home/Random_Variable/adventures/active/storyCards/Guard__2", "utf-8")
    ).toContain("Second guard card");

    const advFetches = calls.filter((c) => c.operationName === "GetGameplayAdventure");
    expect(advFetches).toHaveLength(1);

    const sharedLib = await vfs.readFile(
      "/home/Random_Variable/scenarios/Fantasy Core/scripts/sharedLibrary",
      "utf-8"
    );
    expect(sharedLib).toBe("function helper() { return 1; }");
    const scnCall = calls.find((c) => c.operationName === "GetScenarioDetails");
    expect(scnCall?.variables.viewPublished).toBe(false);

    // Public creator browsing (/home/MilesWinter) uses viewPublished: true and enforces EROFS
    const mwScenarios = await vfs.readdir("/home/MilesWinter/scenarios");
    expect(mwScenarios.map((e) => e.name)).toEqual(["Public Tale"]);
    expect(mwScenarios[0].metric).toEqual({ value: 42, unit: "p" });
    expect(mwScenarios[0].modeTag).toBe("j:pub");
    expect(
      await vfs.readFile("/home/MilesWinter/scenarios/Public Tale/prompt", "utf-8")
    ).toBe("Public scenario prompt.");
    await expect(
      vfs.writeFile("/home/MilesWinter/scenarios/Public Tale/prompt", "nope")
    ).rejects.toMatchObject({ code: "EROFS" });
    await expect(vfs.readdir("/home/NoSuchUser/scenarios")).rejects.toMatchObject({ code: "ENOENT" });

    // /search global feed exposes owner column and enforces EROFS
    const searchPop = await vfs.readdir("/search/scenarios/popular");
    expect(searchPop[0]).toMatchObject({
      name: "Public Tale",
      owner: "MilesWinter",
      entityId: "PUB-999",
      modeTag: "j:pub"
    });
    await expect(
      vfs.writeFile("/search/scenarios/popular/Public Tale/prompt", "nope")
    ).rejects.toMatchObject({ code: "EROFS" });
  });

  it("supports StoryCard JSON/field CRUD, atomic rename/unpin/delete, context edits, and scenario script updates", async () => {
    const { transport, adventures, scenarios } = createStatefulMockTransport();
    const driver = new AidDriver({ transport, activeAdventureShortId: "PPAY-feOMK7X" });
    const vfs = new SchemanixVFS();
    vfs.mount("/", driver);

    // 1. Create new card via writeFile (always generates fresh ID even if JSON specifies another id)
    await vfs.writeFile(
      "/home/Random_Variable/adventures/active/storyCards/Dragon",
      JSON.stringify({
        id: "c1",
        title: "Dragon",
        type: "Creature",
        keys: "dragon, wyrm",
        value: "Sleeps beneath Ironridge."
      })
    );
    const createdText = (await vfs.readFile(
      "/home/Random_Variable/adventures/active/storyCards/Dragon",
      "utf-8"
    )) as string;
    const createdParsed = parseStoryCardJson(createdText);
    expect(createdParsed.id).toBeTruthy();
    expect(createdParsed.id).not.toBe("c1");
    expect(createdParsed.title).toBe("Dragon");

    // 2. Atomic rename preserves ID, and moving across by-type changes card.type
    await vfs.rename(
      "/home/Random_Variable/adventures/active/storyCards/Dragon",
      "/home/Random_Variable/adventures/active/storyCards/Elder Dragon"
    );
    const renamedParsed = parseStoryCardJson(
      (await vfs.readFile(
        "/home/Random_Variable/adventures/active/storyCards/Elder Dragon",
        "utf-8"
      )) as string
    );
    expect(renamedParsed.id).toBe(createdParsed.id);
    expect(renamedParsed.title).toBe("Elder Dragon");

    await vfs.rename(
      "/home/Random_Variable/adventures/active/storyCards/Elder Dragon",
      "/home/Random_Variable/adventures/active/storyCards/by-type/Location/Elder Dragon"
    );
    const retypedParsed = parseStoryCardJson(
      (await vfs.readFile(
        "/home/Random_Variable/adventures/active/storyCards/Elder Dragon",
        "utf-8"
      )) as string
    );
    expect(retypedParsed.type).toBe("Location");
    expect(retypedParsed.id).toBe(createdParsed.id);

    // 3. Unlinking from pinned/ unpins without deleting
    await vfs.unlink("/home/Random_Variable/adventures/active/storyCards/pinned/Molly");
    expect(adventures.get("PPAY-feOMK7X").storyCards.find((c: any) => c.id === "c1")?.isPinned).toBe(false);
    expect(
      await vfs.readFile("/home/Random_Variable/adventures/active/storyCards/Molly", "utf-8")
    ).toContain("Molly");

    // 4. Unlinking card deletes it
    await vfs.unlink("/home/Random_Variable/adventures/active/storyCards/Elder Dragon");
    await expect(
      vfs.stat("/home/Random_Variable/adventures/active/storyCards/Elder Dragon")
    ).rejects.toMatchObject({ code: "ENOENT" });

    // 5. Adventure scalar edits preserve scenario key inside state.instructions
    await vfs.writeFile("/home/Random_Variable/adventures/active/memory", "Updated memory");
    await vfs.writeFile("/home/Random_Variable/adventures/active/authorsNote", "Updated note");
    await vfs.writeFile(
      "/home/Random_Variable/adventures/active/instructions",
      "Updated custom instructions"
    );
    expect(
      await vfs.readFile("/home/Random_Variable/adventures/active/memory", "utf-8")
    ).toBe("Updated memory");
    expect(
      await vfs.readFile("/home/Random_Variable/adventures/active/authorsNote", "utf-8")
    ).toBe("Updated note");
    expect(
      await vfs.readFile("/home/Random_Variable/adventures/active/instructions", "utf-8")
    ).toBe("Updated custom instructions");
    expect(adventures.get("PPAY-feOMK7X").state.instructions.scenario).toBe("Original scenario rules");

    // 6. Scenario draft script edits preserve sibling hooks
    await vfs.writeFile(
      "/home/Random_Variable/scenarios/Fantasy Core/scripts/onInput",
      "const modifier = (t) => ({ text: t.trim() });"
    );
    expect(scenarios.get("SCN-core1").state.scripts.sharedLibrary).toBe("function helper() { return 1; }");
    expect(scenarios.get("SCN-core1").state.scripts.onInput).toBe(
      "const modifier = (t) => ({ text: t.trim() });"
    );

    // 7. Trash listing via contentFilters:["deleted"], ~/trash symlink scope, restore & soft-delete
    const homeEntries = await vfs.readdir("/home/Random_Variable");
    expect(homeEntries.map((e) => e.name)).toContain("trash");
    const rootTrashEntries = await vfs.readdir("/home/Random_Variable/trash");
    expect(rootTrashEntries.map((e) => e.name)).toEqual(["adventures", "scenarios"]);
    const trashedAdvs = await vfs.readdir("/home/Random_Variable/trash/adventures");
    expect(trashedAdvs.map((e) => e.name)).toContain("Old Draft");

    await vfs.rename(
      "/home/Random_Variable/trash/adventures/Old Draft",
      "/home/Random_Variable/adventures/Old Draft"
    );
    expect(adventures.get("DEL-111").deletedAt).toBeNull();
    await vfs.unlink("/home/Random_Variable/adventures/Old Draft");
    expect(adventures.get("DEL-111").deletedAt).toBeTruthy();
  });

  it("enforces E2BIG on unbounded collections, exposes j:* JSON nodes, and preserves raw CSCP bytes on scalar leaves", async () => {
    const { transport, adventures } = createStatefulMockTransport();
    const cscpCarrier = "molly\u200B\u200C\uFE00\uFE0F\u{E0100}\u{E01EF}";
    adventures.get("PPAY-feOMK7X").storyCards[0].keys = cscpCarrier;
    adventures.get("PPAY-feOMK7X").storyCards.push({
      id: "c4",
      title: "[DEV] Auto-Cards/Test",
      type: "System",
      keys: "dev",
      value: "Body",
      isPinned: false
    });

    const driver = new AidDriver({ transport, activeAdventureShortId: "PPAY-feOMK7X" });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    // E2BIG on unbounded namespace directories, EISDIR on root mount
    await expect(vfs.readFile("/")).rejects.toMatchObject({ code: "EISDIR" });
    await expect(vfs.readFile("/home")).rejects.toMatchObject({ code: "E2BIG" });
    await expect(vfs.readFile("/home/Random_Variable/adventures")).rejects.toMatchObject({ code: "E2BIG" });
    await expect(vfs.readFile("/search/scenarios/popular")).rejects.toMatchObject({ code: "E2BIG" });

    // Bounded j:* nodes serialize as native JSON
    const userJson = JSON.parse((await vfs.readFile("/home/Random_Variable")) as string);
    expect(userJson.username).toBe("Random_Variable");

    const advJson = JSON.parse((await vfs.readFile("/home/Random_Variable/adventures/active")) as string);
    expect(advJson.shortId).toBe("PPAY-feOMK7X");
    expect(advJson.memory).toBe("You are a silver-blade apprentice.");

    const cardsArray = JSON.parse(
      (await vfs.readFile("/home/Random_Variable/adventures/active/storyCards")) as string
    );
    expect(Array.isArray(cardsArray)).toBe(true);
    expect(cardsArray.map((c: any) => c.id)).toEqual(["c1", "c2", "c3", "c4"]);

    // Numeric index lookup + bit-exact CSCP carrier leaf bytes
    expect(
      await vfs.readFile("/home/Random_Variable/adventures/active/storyCards/0/keys", "utf-8")
    ).toBe(cscpCarrier);
    expect(
      await vfs.readFile("/home/Random_Variable/adventures/active/storyCards/Molly/keys", "binary")
    ).toEqual(new TextEncoder().encode(cscpCarrier));

    // Verbatim slash replacement & reversal
    const cardsDir = await vfs.readdir("/home/Random_Variable/adventures/active/storyCards");
    expect(cardsDir.map((e) => e.name)).toContain("[DEV] Auto-Cards\u2215Test");
    expect(unsanitizeSegment("[DEV] Auto-Cards\u2215Test")).toBe("[DEV] Auto-Cards/Test");

    // Typed scalar leaf writes + parent readdir cache invalidation + EROFS on id
    await vfs.writeFile("/home/Random_Variable/adventures/active/storyCards/Guard/isPinned", "true");
    expect(adventures.get("PPAY-feOMK7X").storyCards[1].isPinned).toBe(true);
    await vfs.writeFile("/home/Random_Variable/adventures/active/storyCards/Molly/title", "Molly Prime");
    const updatedNames = (await vfs.readdir("/home/Random_Variable/adventures/active/storyCards")).map(
      (e) => e.name
    );
    expect(updatedNames).toContain("Molly Prime");
    expect(updatedNames).not.toContain("Molly");

    await expect(
      vfs.writeFile("/home/Random_Variable/adventures/active/storyCards/Molly Prime/id", "999")
    ).rejects.toMatchObject({ code: "EROFS" });

    // Nested JSON-tree write into gameState/turn updates gameState atomically
    await vfs.writeFile("/home/Random_Variable/adventures/active/gameState/turn", "8");
    expect(adventures.get("PPAY-feOMK7X").gameState.turn).toBe(8);
  });

  it("deduplicates concurrent container fetches and updates storyCards cache in place on mutations", async () => {
    const { transport, calls } = createStatefulMockTransport();
    const slowTransport: GraphQLTransport = {
      async request<T>(op: string, q: string, vars?: Record<string, unknown>, sig?: AbortSignal): Promise<T> {
        if (op === "GetGameplayAdventure" || op === "GetScenarioDetails") {
          await new Promise((r) => setTimeout(r, 15));
        }
        return transport.request<T>(op, q, vars, sig);
      }
    };

    const driver = new AidDriver({ transport: slowTransport });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    // Concurrent uncached reads hit GetGameplayAdventure & GetScenarioDetails only ONCE each
    await Promise.all([
      vfs.readdir("/home/Random_Variable/adventures/She Chose You?!/storyCards"),
      vfs.readFile("/home/Random_Variable/adventures/She Chose You?!/memory"),
      vfs.readFile("/home/Random_Variable/adventures/She Chose You?!/authorsNote"),
      vfs.readdir("/home/Random_Variable/scenarios/Fantasy Core/storyCards"),
      vfs.readFile("/home/Random_Variable/scenarios/Fantasy Core/prompt")
    ]);

    expect(calls.filter((c) => c.operationName === "GetGameplayAdventure")).toHaveLength(1);
    expect(calls.filter((c) => c.operationName === "GetScenarioDetails")).toHaveLength(1);

    // Subsequent mutations update cached storyCards in place without refetching GetGameplayAdventure
    await Promise.all([
      vfs.writeFile(
        "/home/Random_Variable/adventures/She Chose You?!/storyCards/CardOne",
        serializeStoryCardJson({ id: "tmp1", title: "CardOne", type: "Custom", keys: "one", value: "First batch card." })
      ),
      vfs.writeFile(
        "/home/Random_Variable/adventures/She Chose You?!/storyCards/CardTwo",
        serializeStoryCardJson({ id: "tmp2", title: "CardTwo", type: "Custom", keys: "two", value: "Second batch card." })
      )
    ]);
    await vfs.rename(
      "/home/Random_Variable/adventures/She Chose You?!/storyCards/CardTwo",
      "/home/Random_Variable/adventures/She Chose You?!/storyCards/CardTwoRenamed"
    );
    await vfs.unlink("/home/Random_Variable/adventures/She Chose You?!/storyCards/CardOne");

    const listed = await vfs.readdir("/home/Random_Variable/adventures/She Chose You?!/storyCards");
    const names = listed.map((e) => e.name);
    expect(names).toContain("CardTwoRenamed");
    expect(names).not.toContain("CardOne");
    expect(calls.filter((c) => c.operationName === "GetGameplayAdventure")).toHaveLength(1);
  });

  it("supports dynamic activeAdventureShortId binding and emits onMutation events", async () => {
    const { transport } = createStatefulMockTransport();
    const mutations: Array<{ shortId: string; kind: string; operation: string }> = [];
    let dynamicId = "PPAY-feOMK7X";

    const driver = new AidDriver({
      transport,
      getActiveAdventureShortId: () => dynamicId,
      onMutation: (ev) => {
        mutations.push({ shortId: ev.shortId, kind: ev.kind, operation: ev.operation });
      }
    });

    expect(driver.getActiveAdventureShortId()).toBe("PPAY-feOMK7X");
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    expect(await vfs.readlink("/home/Random_Variable/adventures/active")).toBe(
      "/home/Random_Variable/adventures/She Chose You?!"
    );

    await vfs.writeFile("/home/Random_Variable/adventures/active/memory", "Live memory update");
    await vfs.writeFile(
      "/home/Random_Variable/adventures/active/storyCards/BridgeCard",
      JSON.stringify({ title: "BridgeCard", keys: "bridge", value: "Hello" })
    );
    await vfs.unlink("/home/Random_Variable/adventures/active/storyCards/BridgeCard");

    expect(mutations).toEqual([
      { shortId: "PPAY-feOMK7X", kind: "context", operation: "write" },
      { shortId: "PPAY-feOMK7X", kind: "card", operation: "write" },
      { shortId: "PPAY-feOMK7X", kind: "card", operation: "unlink" }
    ]);

    dynamicId = "OTHER-ADV";
    expect(driver.getActiveAdventureShortId()).toBe("OTHER-ADV");
    driver.setActiveAdventureShortId("EXPLICIT-ID");
    dynamicId = "";
    expect(driver.getActiveAdventureShortId()).toBe("EXPLICIT-ID");
    driver.setActiveAdventureShortId(undefined);
    driver.bindEnv((k) => (k === "SNX_AID_ACTIVE" ? "ENV-ID" : undefined));
    expect(driver.getActiveAdventureShortId()).toBe("ENV-ID");
  });

  it("invalidates only the target adventure/scenario on AidDriver.invalidatePath", async () => {
    const { transport, calls, adventures } = createStatefulMockTransport();
    const driver = new AidDriver({ transport, activeAdventureShortId: "PPAY-feOMK7X" });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    // Populate both adventure and scenario caches
    const awBefore = JSON.parse(
      (await vfs.readFile("/home/Random_Variable/adventures/active/actionWindow", "utf-8")) as string
    );
    expect(awBefore).toHaveLength(2);
    await vfs.readFile("/home/Random_Variable/scenarios/Fantasy Core/prompt", "utf-8");
    expect(calls.filter((c) => c.operationName === "GetGameplayAdventure")).toHaveLength(1);
    expect(calls.filter((c) => c.operationName === "GetScenarioDetails")).toHaveLength(1);

    // Simulate gameplay appending an action & mutating gameState on backend
    adventures.get("PPAY-feOMK7X").actionWindow.push({
      id: "a3",
      type: "do",
      text: "You inspect the silver satchel."
    });
    adventures.get("PPAY-feOMK7X").gameState.turn = 8;

    // Without invalidation, cache still serves old count; invalidating ONLY active/actionWindow refetches adventure
    vfs.invalidatePath("/home/Random_Variable/adventures/active/actionWindow");
    const awAfter = JSON.parse(
      (await vfs.readFile("/home/Random_Variable/adventures/active/actionWindow", "utf-8")) as string
    );
    expect(awAfter).toHaveLength(3);
    expect(awAfter[2].id).toBe("a3");
    expect(calls.filter((c) => c.operationName === "GetGameplayAdventure")).toHaveLength(2);

    // Scenario cache was NOT invalidated by targeting adventure actionWindow
    await vfs.readFile("/home/Random_Variable/scenarios/Fantasy Core/prompt", "utf-8");
    expect(calls.filter((c) => c.operationName === "GetScenarioDetails")).toHaveLength(1);
  });

  it("exposes ~/settings as j:rw writable via saveSettings and maps schemanix.env via voyage_tts_engine", async () => {
    const { transport, calls } = createStatefulMockTransport();
    const driver = new AidDriver({ transport });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    const st = await vfs.stat("/home/Random_Variable/settings");
    expect(st.modeTag).toBe("j:rw");

    // Writing JSON object creates settings.schemanix.env via voyage_tts_engine without resending whatsNew
    await vfs.writeFile(
      "/home/Random_Variable/settings",
      JSON.stringify({ theme: "light", schemanix: { env: { FOO: "bar_val" } } })
    );
    // Writing a JSON leaf inside existing schemanix.env works via j:rw JSON-tree traversal
    await vfs.writeFile("/home/Random_Variable/settings/schemanix/env/BAR", "baz_val");

    const saveCalls = calls.filter((c) => c.operationName === "SaveUserSettings");
    expect(saveCalls).toHaveLength(2);
    expect(saveCalls[0].variables.settings).not.toHaveProperty("whatsNewAidungeonLastVisitedAt");
    expect(saveCalls[0].variables.settings).toHaveProperty("voyage_tts_engine");

    const projected = JSON.parse(
      (await vfs.readFile("/home/Random_Variable/settings", "utf-8")) as string
    ) as Record<string, any>;
    expect(projected.theme).toBe("light");
    expect(projected.schemanix?.env?.FOO).toBe("bar_val");
    expect(projected.schemanix?.env?.BAR).toBe("baz_val");
    expect(projected).not.toHaveProperty("voyage_tts_engine");
  });

  it("supports resolveEntity by shortId, canonicalPath on search nodes, and originId on adventures", async () => {
    const { transport } = createStatefulMockTransport();
    const driver = new AidDriver({ transport });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    expect(await vfs.resolveEntity("pzzlwxJzsz-N")).toBe(
      "/home/Lionhearted Ricky/scenarios/You, the Dark Lord"
    );
    expect(await vfs.resolveEntity("PPAY-feOMK7X")).toBe(
      "/home/Random_Variable/adventures/She Chose You?!"
    );
    expect(await vfs.resolveEntity("NOPE-999")).toBeNull();

    const searchByIdStat = await vfs.stat("/search/by-id/pzzlwxJzsz-N");
    expect(searchByIdStat.owner).toBe("Lionhearted Ricky");
    expect(searchByIdStat.metadata?.canonicalPath).toBe(
      "/home/Lionhearted Ricky/scenarios/You, the Dark Lord"
    );

    const activeAdvStat = await vfs.stat("/home/Random_Variable/adventures/She Chose You?!");
    expect(activeAdvStat.metadata?.originId).toBe("SCN-core1");
  });

  it("creates draft scenarios via mkdir ~/scenarios/<Title>, executes turns via act/, and supports AbortSignal cancel", async () => {
    const calls: Array<{ operationName: string; variables: Record<string, unknown> }> = [];
    const createdScenarios = new Map<string, any>();
    const advState: any = {
      id: "adv-1",
      shortId: "ADV-1",
      title: "Live Lab",
      createdAt: "2026-12-01T00:00:00Z",
      editedAt: "2026-12-01T00:00:00Z",
      deletedAt: null,
      storyCards: [],
      actionWindow: [{ id: "a0", type: "story", text: "Opening line." }]
    };
    const pendingPolls = new Map<string, number>();

    const transport: GraphQLTransport = {
      async request<T>(operationName: string, _query: string, variables: Record<string, unknown> = {}) {
        calls.push({ operationName, variables });
        if (operationName === "UserContextGetUser") {
          return { user: { id: "u1", username: "Random_Variable", continueAdventure: { shortId: "ADV-1", title: "Live Lab" } } } as T;
        }
        if (operationName === "SearchMyContent") {
          const input = (variables.input ?? {}) as Record<string, unknown>;
          return {
            search: {
              items: input.contentType === "adventure" ? [advState] : []
            }
          } as T;
        }
        if (operationName === "NewMenuCreateScenario") {
          const inp = (variables.input ?? {}) as Record<string, unknown>;
          const scn = {
            id: "scn-new-1",
            shortId: "SCN-NEW1",
            title: inp.title,
            description: "",
            published: false,
            unlisted: false,
            scriptsEnabled: true,
            isScript: false,
            createdAt: "2026-12-01T01:00:00Z",
            updatedAt: "2026-12-01T01:00:00Z",
            user: { id: "u1", username: "Random_Variable" },
            state: { prompt: "", plotEssentials: "", authorsNote: "", storyCards: [], scripts: {} }
          };
          createdScenarios.set("SCN-NEW1", scn);
          return { createScenario: { success: true, message: "OK", scenario: scn } } as T;
        }
        if (operationName === "UpdateScenario") {
          const inp = (variables.input ?? {}) as Record<string, unknown>;
          return { updateScenario: { success: true, scenario: createdScenarios.get(String(inp.shortId)) } } as T;
        }
        if (operationName === "GetScenarioDetails") {
          return { scenario: createdScenarios.get(String(variables.shortId)) ?? null } as T;
        }
        if (operationName === "GetGameplayAdventure") {
          return { adventure: advState } as T;
        }
        if (operationName === "ActionRequest") {
          const inp = (variables.input ?? {}) as Record<string, any>;
          pendingPolls.set(inp.key, 0);
          (advState as any)._lastPendingType = inp.type;
          (advState as any)._lastPendingText = inp.text;
          return { actionRequest: { success: true, message: "queued" } } as T;
        }
        if (operationName === "CheckActionRequest") {
          const inp = (variables.input ?? {}) as Record<string, any>;
          const count = (pendingPolls.get(inp.key) ?? 0) + 1;
          pendingPolls.set(inp.key, count);
          if ((advState as any)._hangPoll) {
            return { checkActionRequest: { success: true, isProcessing: true } } as T;
          }
          if (count === 1) {
            return { checkActionRequest: { success: true, isProcessing: true } } as T;
          }
          advState.actionWindow.push({
            id: `a${advState.actionWindow.length}`,
            type: (advState as any)._lastPendingType,
            text: `OUT:${(advState as any)._lastPendingText}`
          });
          return { checkActionRequest: { success: true, isProcessing: false } } as T;
        }
        if (operationName === "CancelActionRequest") {
          return { cancelActionRequest: { code: "SUCCESS", success: true, message: "cancelled" } } as T;
        }
        throw new Error(`Unexpected op: ${operationName}`);
      }
    };

    const driver = new AidDriver({
      transport,
      actionPollIntervalMs: 1,
      actionTimeoutMs: 500
    });
    expect(driver.capabilities.supportsMkdir).toBe(true);
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    // mkdir creates draft scenario & surfaces immediately despite SearchMyContent returning []
    await vfs.mkdir("/home/Random_Variable/scenarios/My New Scenario");
    const scns = await vfs.readdir("/home/Random_Variable/scenarios");
    expect(scns.some((e) => e.name === "My New Scenario" && e.entityId === "SCN-NEW1")).toBe(true);
    await expect(vfs.mkdir("/home/Random_Variable/scenarios/My New Scenario")).rejects.toMatchObject({ code: "EEXIST" });
    await expect(vfs.mkdir("/search/Bad")).rejects.toMatchObject({ code: "EROFS" });
    await expect(vfs.mkdir("/home/Random_Variable/adventures/Bad")).rejects.toMatchObject({ code: "ENOTSUP" });

    // act/{do,say,story,continue,see,last}
    const actDir = await vfs.readdir("/home/Random_Variable/adventures/Live Lab/act");
    expect(actDir.map((e) => e.name).sort()).toEqual(["continue", "do", "last", "say", "see", "story"]);

    // 0-byte WebDAV probe on act/do is ignored without calling ActionRequest
    await vfs.writeFile("/home/Random_Variable/adventures/Live Lab/act/do", "");
    expect(calls.filter((c) => c.operationName === "ActionRequest")).toHaveLength(0);

    // Sending /ec -v waits for completion and invalidates act/last immediately
    await vfs.writeFile("/home/Random_Variable/adventures/Live Lab/act/do", "/ec -v\n");
    const lastJson = JSON.parse(
      (await vfs.readFile("/home/Random_Variable/adventures/Live Lab/act/last", "utf-8")) as string
    );
    expect(lastJson.text).toBe("OUT:/ec -v");

    // Empty continue is allowed
    await vfs.writeFile("/home/Random_Variable/adventures/Live Lab/act/continue", "\n");
    const lastCont = JSON.parse(
      (await vfs.readFile("/home/Random_Variable/adventures/Live Lab/act/last", "utf-8")) as string
    );
    expect(lastCont.type).toBe("continue");

    // act/last is read-only
    await expect(
      vfs.writeFile("/home/Random_Variable/adventures/Live Lab/act/last", "{}")
    ).rejects.toMatchObject({ code: "EROFS" });

    // AbortSignal cancels in-flight turn cleanly
    (advState as any)._hangPoll = true;
    const ac = new AbortController();
    const p = vfs.writeFile("/home/Random_Variable/adventures/Live Lab/act/say", "Hello?", ac.signal);
    setTimeout(() => ac.abort(), 10);
    await expect(p).rejects.toMatchObject({ code: "EINTR" });
    expect(calls.some((c) => c.operationName === "CancelActionRequest")).toBe(true);
  });

  it("manages adventure scripts & scenario attachedScripts via j:rw, diffable published/, play, and --allow-publish", async () => {
    const calls: Array<{ operationName: string; variables: Record<string, unknown> }> = [];
    const scenarios = new Map<string, any>([
      [
        "SCN-TEST",
        {
          id: "scn-test",
          shortId: "SCN-TEST",
          title: "Testbed",
          description: "Draft desc",
          advancedDescription: "# Draft Markdown",
          published: true,
          unlisted: true,
          isScript: false,
          scriptsEnabled: true,
          publishedVersion: 2,
          hasUnpublishedChanges: true,
          recentScriptLogs: ["tick: ok"],
          user: { id: "u1", username: "Random_Variable" },
          state: {
            prompt: "Draft prompt.",
            plotEssentials: "Draft memory.",
            authorsNote: "",
            instructions: { type: "scenario", scenario: "Rules" },
            storyCards: [],
            scripts: {
              sharedLibrary: "// v2 draft",
              onInput: "in();",
              onModelContext: "ctx();",
              onOutput: "out();"
            }
          }
        }
      ],
      [
        "SCN-TEST__PUB",
        {
          id: "scn-test",
          shortId: "SCN-TEST",
          title: "Testbed",
          description: "Live desc",
          advancedDescription: "# Live Markdown",
          published: true,
          unlisted: true,
          isScript: false,
          scriptsEnabled: true,
          publishedVersion: 2,
          hasUnpublishedChanges: false,
          user: { id: "u1", username: "Random_Variable" },
          state: {
            prompt: "Live prompt.",
            plotEssentials: "Live memory.",
            authorsNote: "",
            instructions: { type: "scenario", scenario: "Rules" },
            storyCards: [],
            scripts: {
              sharedLibrary: "// v1 live",
              onInput: "in();",
              onModelContext: "ctx();",
              onOutput: "out();"
            }
          }
        }
      ]
    ]);
    const adventures = new Map<string, any>([
      [
        "ADV-1",
        {
          id: "adv-1",
          shortId: "ADV-1",
          scenarioId: "scn-test",
          title: "Existing Adventure",
          createdAt: "2026-12-01T00:00:00Z",
          editedAt: "2026-12-01T00:00:00Z",
          deletedAt: null,
          storyCards: [],
          actionWindow: []
        }
      ]
    ]);
    let scnSlots: any[] = [
      { id: "1", shortId: "SCR-AM", title: "AID-Modules", author: "RV", version: 1, latestVersion: 2, enabled: true, builtIn: false, error: null, status: "published" },
      { id: "2", shortId: "SCR-EC", title: "Entity-Cards", author: "RV", version: 2, latestVersion: 2, enabled: true, builtIn: false, error: null, status: "published" }
    ];
    let advSlots: any[] = [
      { id: "1", shortId: "SCR-AM", title: "AID-Modules", author: "RV", version: 2, latestVersion: 2, enabled: true, builtIn: false, error: null, status: "published" },
      { id: "2", shortId: "SCR-EC", title: "Entity-Cards", author: "RV", version: 2, latestVersion: 2, enabled: true, builtIn: false, error: "TypeError: boom", status: "published" }
    ];
    let modStage = 0;

    const reorderInPlace = (arr: any[], shortId: string, dir: number) => {
      const idx = arr.findIndex((s) => s.shortId === shortId);
      const next = idx + dir;
      if (idx !== -1 && next >= 0 && next < arr.length) {
        const tmp = arr[next];
        arr[next] = arr[idx];
        arr[idx] = tmp;
      }
    };

    const transport: GraphQLTransport = {
      async request<T>(operationName: string, _query: string, variables: Record<string, unknown> = {}) {
        calls.push({ operationName, variables });
        if (operationName === "UserContextGetUser") {
          return { user: { id: "u1", username: "Random_Variable", continueAdventure: { shortId: "ADV-1", title: "Existing Adventure" } } } as T;
        }
        if (operationName === "SearchMyContent") {
          const inp = (variables.input ?? {}) as Record<string, any>;
          return {
            search: {
              items:
                inp.contentType === "adventure"
                  ? [adventures.get("ADV-1")]
                  : [scenarios.get("SCN-TEST")]
            }
          } as T;
        }
        if (operationName === "GetScenarioDetails") {
          const key = variables.viewPublished ? "SCN-TEST__PUB" : "SCN-TEST";
          return { scenario: scenarios.get(key) ?? null } as T;
        }
        if (operationName === "GetGameplayAdventure") {
          return { adventure: adventures.get(String(variables.shortId)) ?? null } as T;
        }
        if (operationName === "GetScenarioScripts") {
          return { scenarioScripts: scnSlots.map((s) => ({ ...s })) } as T;
        }
        if (operationName === "GetAdventureScripts") {
          return { adventureScripts: advSlots.map((s) => ({ ...s })) } as T;
        }
        if (operationName === "SetAdventureScriptEnabled") {
          const slot = advSlots.find((s) => s.shortId === variables.scriptShortId);
          if (slot) slot.enabled = Boolean(variables.enabled);
          return { setAdventureScriptEnabled: { success: true, message: "OK" } } as T;
        }
        if (operationName === "AttachAdventureScript") {
          advSlots.push({ id: "9", shortId: variables.scriptShortId, title: String(variables.scriptShortId), version: 1, latestVersion: 1, enabled: true, builtIn: false, error: null });
          return { attachAdventureScript: { code: "OK", success: true, message: "OK" } } as T;
        }
        if (operationName === "DetachAdventureScript") {
          advSlots = advSlots.filter((s) => s.shortId !== variables.scriptShortId);
          return { detachAdventureScript: { code: "OK", success: true, message: "OK" } } as T;
        }
        if (operationName === "ReorderAdventureScript") {
          reorderInPlace(advSlots, String(variables.scriptShortId), Number(variables.direction));
          return { reorderAdventureScript: { code: "OK", success: true, message: "OK" } } as T;
        }
        if (operationName === "DetachScenarioScript") {
          scnSlots = scnSlots.filter((s) => s.shortId !== variables.scriptShortId);
          return { detachScenarioScript: { code: "OK", success: true, message: "OK" } } as T;
        }
        if (operationName === "AttachScenarioScript") {
          const sid = String(variables.scriptShortId);
          scnSlots.push({ id: sid, shortId: sid, title: sid, version: 2, latestVersion: 2, enabled: true, builtIn: false, error: null });
          return { attachScenarioScript: { code: "OK", success: true, message: "OK" } } as T;
        }
        if (operationName === "ReorderScenarioScript") {
          reorderInPlace(scnSlots, String(variables.scriptShortId), Number(variables.direction));
          return { reorderScenarioScript: { code: "OK", success: true, message: "OK" } } as T;
        }
        if (operationName === "SetScenarioScriptEnabled") {
          const slot = scnSlots.find((s) => s.shortId === variables.scriptShortId);
          if (slot) slot.enabled = Boolean(variables.enabled);
          return { setScenarioScriptEnabled: { code: "OK", success: true, message: "OK" } } as T;
        }
        if (operationName === "UpdateScenario") {
          const inp = (variables.input ?? {}) as Record<string, any>;
          const scn = scenarios.get(inp.shortId);
          if (typeof inp.advancedDescription === "string") scn.advancedDescription = inp.advancedDescription;
          if (typeof inp.isScript === "boolean") scn.isScript = inp.isScript;
          if (typeof inp.scriptsEnabled === "boolean") scn.scriptsEnabled = inp.scriptsEnabled;
          return { updateScenario: { success: true, scenario: scn } } as T;
        }
        if (operationName === "SimpleStartAddAdventure") {
          const spawned = {
            id: "adv-spawned",
            shortId: "ADV-SPAWNED",
            scenarioId: "scn-test",
            title: "Spawned Adventure",
            createdAt: "2026-12-01T02:00:00Z",
            editedAt: "2026-12-01T02:00:00Z",
            deletedAt: null,
            storyCards: [],
            actionWindow: []
          };
          adventures.set("ADV-SPAWNED", spawned);
          return { playAdventure: { success: true, message: "OK", adventure: spawned } } as T;
        }
        if (operationName === "AiModerateScenario") {
          modStage++;
          return {
            aiModerateScenario:
              modStage === 1
                ? { success: true, isProcessing: true, final_rating: null }
                : { success: true, isProcessing: false, final_rating: "Teen" }
          } as T;
        }
        if (operationName === "ConfirmAiModeration") {
          return { confirmAiModeration: { success: true, message: "OK" } } as T;
        }
        if (operationName === "PublishScenario") {
          const scn = scenarios.get("SCN-TEST");
          scn.published = true;
          scn.unlisted = false;
          scn.publishedVersion = 3;
          scn.hasUnpublishedChanges = false;
          return { publishScenario: { success: true, message: "OK" } } as T;
        }
        if (operationName === "ScenarioVisibility") {
          const scn = scenarios.get("SCN-TEST");
          scn.unlisted = variables.visibility === "unlisted";
          if (variables.unpublish) scn.published = false;
          return { scenarioVisibility: { code: "OK", success: true, scenario: scn } } as T;
        }
        throw new Error(`Unexpected op: ${operationName}`);
      }
    };

    const lockedDriver = new AidDriver({
      transport,
      allowPublish: false,
      moderationPollIntervalMs: 1
    });
    const lockedVfs = new SchemanixVFS({ disableRateLimiting: true });
    lockedVfs.mount("/", lockedDriver);

    // 1. Check .error and j:rw leaf write on adventure scripts
    const advScripts = JSON.parse(
      (await lockedVfs.readFile("/home/Random_Variable/adventures/Existing Adventure/scripts", "utf-8")) as string
    );
    expect(advScripts[1].error).toBe("TypeError: boom");
    await lockedVfs.writeFile("/home/Random_Variable/adventures/Existing Adventure/scripts/1/enabled", "false");
    expect(advSlots[1].enabled).toBe(false);

    // Array reorder & attach on adventure scripts
    await lockedVfs.writeFile(
      "/home/Random_Variable/adventures/Existing Adventure/scripts",
      JSON.stringify(["SCR-EC", "SCR-IE", "SCR-AM"])
    );
    expect(advSlots.map((s) => s.shortId)).toEqual(["SCR-EC", "SCR-IE", "SCR-AM"]);

    // 2. Check attachedScripts refresh-stale on scenario pulls latestVersion=2 & restores order
    await lockedVfs.writeFile("/home/Random_Variable/scenarios/Testbed/attachedScripts", "refresh-stale\n");
    expect(scnSlots.map((s) => `${s.shortId}@v${s.version}`)).toEqual(["SCR-AM@v2", "SCR-EC@v2"]);

    // Scenario script booleans + recent logs
    await lockedVfs.writeFile("/home/Random_Variable/scenarios/Testbed/isScript", "true");
    expect(scenarios.get("SCN-TEST").isScript).toBe(true);
    const logs = JSON.parse(
      (await lockedVfs.readFile("/home/Random_Variable/scenarios/Testbed/scriptLogs", "utf-8")) as string
    );
    expect(logs).toEqual(["tick: ok"]);

    // 3. Read-only published/ subtree shows live snapshot & rejects writes
    const draftLib = await lockedVfs.readFile("/home/Random_Variable/scenarios/Testbed/scripts/sharedLibrary", "utf-8");
    const liveLib = await lockedVfs.readFile("/home/Random_Variable/scenarios/Testbed/published/scripts/sharedLibrary", "utf-8");
    expect(draftLib).toBe("// v2 draft");
    expect(liveLib).toBe("// v1 live");
    expect(
      await lockedVfs.readFile("/home/Random_Variable/scenarios/Testbed/advancedDescription", "utf-8")
    ).toBe("# Draft Markdown");
    expect(
      await lockedVfs.readFile("/home/Random_Variable/scenarios/Testbed/published/advancedDescription", "utf-8")
    ).toBe("# Live Markdown");
    await lockedVfs.writeFile("/home/Random_Variable/scenarios/Testbed/advancedDescription", "# Updated Markdown");
    expect(scenarios.get("SCN-TEST").advancedDescription).toBe("# Updated Markdown");
    await expect(
      lockedVfs.writeFile("/home/Random_Variable/scenarios/Testbed/published/prompt", "nope")
    ).rejects.toMatchObject({ code: "EROFS" });
    await expect(
      lockedVfs.stat("/home/Random_Variable/scenarios/Testbed/published/published")
    ).rejects.toMatchObject({ code: "ENOENT" });

    // 4. play & ~/adventures/new instantiate adventure without mutating ~/adventures/active
    expect(
      JSON.parse((await lockedVfs.readFile("/home/Random_Variable/scenarios/Testbed/play", "utf-8")) as string)
    ).toBeNull();
    await expect(
      lockedVfs.readlink("/home/Random_Variable/adventures/active")
    ).rejects.toMatchObject({ code: "ENOENT" });

    await lockedVfs.writeFile("/home/Random_Variable/scenarios/Testbed/play", "draft\n");
    await expect(
      lockedVfs.readlink("/home/Random_Variable/adventures/active")
    ).rejects.toMatchObject({ code: "ENOENT" });

    const playedRecord = JSON.parse(
      (await lockedVfs.readFile("/home/Random_Variable/scenarios/Testbed/play", "utf-8")) as string
    );
    expect(playedRecord).toEqual({
      id: "adv-spawned",
      shortId: "ADV-SPAWNED",
      title: "Spawned Adventure",
      scenarioShortId: "SCN-TEST",
      path: "/home/Random_Variable/adventures/Spawned Adventure"
    });
    expect(
      await lockedVfs.readFile("/home/Random_Variable/scenarios/Testbed/play/path", "utf-8")
    ).toBe("/home/Random_Variable/adventures/Spawned Adventure");

    const spawnedRecord = JSON.parse(
      (await lockedVfs.readFile("/home/Random_Variable/adventures/new", "utf-8")) as string
    );
    expect(spawnedRecord.shortId).toBe("ADV-SPAWNED");

    // 5. publish is EROFS unless allowPublish is enabled
    await expect(
      lockedVfs.writeFile("/home/Random_Variable/scenarios/Testbed/publish", "unlisted")
    ).rejects.toMatchObject({ code: "EROFS" });

    const pubDriver = new AidDriver({
      transport,
      allowPublish: true,
      moderationPollIntervalMs: 1
    });
    const pubVfs = new SchemanixVFS({ disableRateLimiting: true });
    pubVfs.mount("/", pubDriver);

    // Public requires confirmPublic: true
    await expect(
      pubVfs.writeFile(
        "/home/Random_Variable/scenarios/Testbed/publish",
        JSON.stringify({ visibility: "public" })
      )
    ).rejects.toMatchObject({ code: "EINVAL" });

    // Unlisted publish runs moderation + PublishScenario + ScenarioVisibility
    await pubVfs.writeFile("/home/Random_Variable/scenarios/Testbed/publish", "unlisted\n");
    const pubInfo = JSON.parse(
      (await pubVfs.readFile("/home/Random_Variable/scenarios/Testbed/publish", "utf-8")) as string
    );
    expect(pubInfo.publishedVersion).toBe(3);
    expect(pubInfo.unlisted).toBe(true);
    const pubCall = calls.find((c) => c.operationName === "PublishScenario");
    expect(pubCall?.variables.pub).toEqual({
      updateTier: "SILENT",
      title: "",
      body: ""
    });
    const modKeys = calls
      .filter((c) => c.operationName === "AiModerateScenario" || c.operationName === "ConfirmAiModeration")
      .map((c) => (c.variables.input as Record<string, unknown>)?.key);
    expect(modKeys.length).toBeGreaterThanOrEqual(3);
    expect(new Set(modKeys).size).toBe(1);
  });

  it("projects /home/<user>/images with virtual views, bounded pagination, origin-agnostic URLs, and lazy binary downloads", async () => {
    const gqlCalls: Array<{ operationName: string; variables: Record<string, unknown> }> = [];
    const httpCalls: string[] = [];

    const allImages = [
      {
        id: "img-1",
        url: "https://images.aidungeon.com/user_content/u1/hero.png",
        thumbnailUrl: "https://images.aidungeon.com/user_content/u1/hero_thumb.png",
        fallbackUrls: [],
        title: "hero-banner.png",
        description: null,
        createdAt: "2026-11-12T02:55:19.716Z",
        source: "UPLOADED",
        favorite: true,
        origin: {
          contentType: "scenario",
          shortId: "SCN-1",
          title: "Inner Entity",
          url: "/scenario/SCN-1/inner-entity"
        },
        usageType: "other",
        usageLabel: "Use not recorded",
        width: 1024,
        height: 512,
        bytes: 4,
        extension: "png",
        model: null,
        collections: ["Banners", "Featured"],
        field: null
      },
      {
        id: "img-2",
        url: "https://images.aidungeon.com/user_content/u1/hero2.png",
        thumbnailUrl: "https://images.aidungeon.com/user_content/u1/hero2_thumb.png",
        fallbackUrls: [],
        title: "hero-banner.png",
        description: "Generated castle",
        createdAt: "2026-11-12T03:00:00.000Z",
        source: "GENERATED",
        favorite: false,
        origin: null,
        usageType: "see",
        usageLabel: "See command",
        width: 512,
        height: 512,
        bytes: 3,
        extension: "jpg",
        model: "flux",
        collections: ["Featured"],
        field: null
      },
      {
        id: "img-3",
        url: "https://images.aidungeon.com/user_content/u1/extra.png",
        thumbnailUrl: "https://images.aidungeon.com/user_content/u1/extra_thumb.png",
        fallbackUrls: [],
        title: "Extra Image",
        description: null,
        createdAt: "2026-11-12T04:00:00.000Z",
        source: "GENERATED",
        favorite: false,
        origin: null,
        usageType: "other",
        usageLabel: "Use not recorded",
        width: null,
        height: null,
        bytes: 2,
        extension: "png",
        model: null,
        collections: [],
        field: null
      }
    ];

    const graphql: GraphQLTransport = {
      async request<T>(operationName: string, _query: string, variables: Record<string, unknown> = {}): Promise<T> {
        gqlCalls.push({ operationName, variables });
        if (operationName === "UserContextGetUser") {
          return {
            user: {
              id: "user-524",
              username: "Random_Variable",
              createdAt: "2026-01-01T00:00:00.000Z"
            }
          } as T;
        }
        if (operationName === "ImageLibrary") {
          const after = variables.after as string | undefined;
          if (!after) {
            return {
              imageLibrary: {
                items: allImages.slice(0, 2),
                endCursor: "cursor-2",
                hasNextPage: true
              }
            } as T;
          }
          return {
            imageLibrary: {
              items: allImages.slice(2),
              endCursor: null,
              hasNextPage: false
            }
          } as T;
        }
        if (operationName === "ImageLibraryFacets") {
          return {
            imageLibraryFacets: {
              total: 3,
              partial: false,
              origins: [],
              usageTypes: [],
              models: [],
              extensions: [{ value: "png", label: "PNG", count: 2 }],
              orientations: [],
              collections: [{ value: "Featured", label: "Featured", count: 2 }]
            }
          } as T;
        }
        if (operationName === "ImageLibrary") {
          return {
            imageLibrary: {
              items: [
                {
                  id: "img-scn-cover",
                  url: "https://images.aidungeon.com/covers/scn.jpg",
                  thumbnailUrl: "https://images.aidungeon.com/covers/scn.jpg",
                  fallbackUrls: [],
                  title: "scn-cover",
                  description: null,
                  createdAt: "2026-11-12T02:55:19.716Z",
                  source: "UPLOADED",
                  favorite: false,
                  origin: null,
                  usageType: "other",
                  usageLabel: "Use not recorded",
                  width: null,
                  height: null,
                  bytes: null,
                  extension: "jpg",
                  model: null,
                  collections: [],
                  field: null
                }
              ],
              endCursor: null,
              hasNextPage: false
            }
          } as T;
        }
        throw new Error(`Unexpected GraphQL op: ${operationName}`);
      }
    };

    const http = new FetchHttpTransport({
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if ((init?.method ?? "GET") === "HEAD") {
          return new Response(null, {
            status: 200,
            headers: { "content-type": "image/png", "content-length": "4" }
          });
        }
        httpCalls.push(url);
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { "content-type": "image/png", "content-length": "4" }
        });
      }
    });

    const driver = new AidDriver({
      transport: graphql,
      httpTransport: http,
      getWebOrigin: () => "https://beta.aidungeon.com",
      imageLibraryLimit: 2
    });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    const homeEntries = await vfs.readdir("/home/Random_Variable");
    expect(homeEntries.map((e) => e.name)).toContain("images");

    const imageEntries = await vfs.readdir("/home/Random_Variable/images");
    const names = imageEntries.map((e) => e.name);
    expect(names).toEqual([
      "collections",
      "facets",
      "favorites",
      "files",
      "generated",
      "meta",
      "uploaded"
    ]);
    const metaRootEntries = await vfs.readdir("/home/Random_Variable/images/meta");
    expect(metaRootEntries.map((e) => e.name)).toEqual(["hero-banner.png", "hero-banner.png__2"]);
    // Bounded by imageLibraryLimit: 2 (img-3 is not loaded)
    expect(metaRootEntries.map((e) => e.name)).not.toContain("Extra Image");
    // Listing /images and /images/meta must NOT download binary image bytes
    expect(httpCalls).toEqual([]);

    const filesRootEntries = await vfs.readdir("/home/Random_Variable/images/files");
    expect(filesRootEntries.map((e) => e.name)).toEqual(["hero-banner.png", "hero-banner.png__2.jpg"]);

    const facets = JSON.parse((await vfs.readFile("/home/Random_Variable/images/facets", "utf-8")) as string);
    expect(facets.total).toBe(3);
    expect(facets.loadedCount).toBe(2);
    expect(facets.hasNextPage).toBe(true);
    expect(facets.limit).toBe(2);

    const favEntries = await vfs.readdir("/home/Random_Variable/images/favorites");
    expect(favEntries.map((e) => e.name)).toEqual(["files", "meta"]);
    const favMetaEntries = await vfs.readdir("/home/Random_Variable/images/favorites/meta");
    expect(favMetaEntries.map((e) => e.name)).toEqual(["hero-banner.png"]);
    expect(await vfs.readlink("/home/Random_Variable/images/favorites/meta/hero-banner.png")).toBe(
      "../../meta/hero-banner.png"
    );
    expect(await vfs.readlink("/home/Random_Variable/images/favorites/files/hero-banner.png")).toBe(
      "../../files/hero-banner.png"
    );

    const genEntries = await vfs.readdir("/home/Random_Variable/images/generated");
    expect(genEntries.map((e) => e.name)).toEqual(["files", "meta"]);
    const genMetaEntries = await vfs.readdir("/home/Random_Variable/images/generated/meta");
    expect(genMetaEntries.map((e) => e.name)).toEqual(["hero-banner.png__2"]);
    const genFileEntries = await vfs.readdir("/home/Random_Variable/images/generated/files");
    expect(genFileEntries.map((e) => e.name)).toEqual(["hero-banner.png__2.jpg"]);

    const colEntries = await vfs.readdir("/home/Random_Variable/images/collections/Featured/meta");
    expect(colEntries.map((e) => e.name)).toEqual(["hero-banner.png", "hero-banner.png__2"]);
    expect(
      await vfs.readlink("/home/Random_Variable/images/collections/Featured/meta/hero-banner.png")
    ).toBe("../../../meta/hero-banner.png");
    expect(
      await vfs.readlink("/home/Random_Variable/images/collections/Featured/files/hero-banner.png")
    ).toBe("../../../files/hero-banner.png");

    // Origin URL uses getWebOrigin (beta.aidungeon.com), never hardcoded play.aidungeon.com
    const meta = JSON.parse(
      (await vfs.readFile("/home/Random_Variable/images/meta/hero-banner.png", "utf-8")) as string
    );
    expect(meta.origin.url).toBe("https://beta.aidungeon.com/scenario/SCN-1/inner-entity");

    // Lazy binary download + blob caching + folder.jpg thumbnail
    const fileStat = await vfs.stat("/home/Random_Variable/images/meta/hero-banner.png/file");
    expect(fileStat.metadata).toEqual({ extension: "png", mimeType: "image/png", binary: true });
    const thumbStat = await vfs.stat("/home/Random_Variable/images/meta/hero-banner.png/folder.jpg");
    expect(thumbStat.modeTag).toBe("f:ro");
    expect(thumbStat.metadata).toEqual({ extension: "jpg", mimeType: "image/png", binary: true });
    expect((await vfs.stat("/home/Random_Variable/images/meta/hero-banner.png/title")).modeTag).toBe("f:rw");
    expect((await vfs.stat("/home/Random_Variable/images/meta/hero-banner.png/favorite")).modeTag).toBe("f:rw");
    expect((await vfs.stat("/home/Random_Variable/images/meta/hero-banner.png/collections")).modeTag).toBe("j:rw");
    expect((await vfs.stat("/home/Random_Variable/images/meta/hero-banner.png/url")).modeTag).toBe("f:ro");
    expect(httpCalls).toEqual([]);

    const bytes1 = (await vfs.readFile(
      "/home/Random_Variable/images/meta/hero-banner.png/file",
      "binary"
    )) as Uint8Array;
    const bytes2 = (await vfs.readFile(
      "/home/Random_Variable/images/files/hero-banner.png",
      "binary"
    )) as Uint8Array;
    const thumbBytes = (await vfs.readFile(
      "/home/Random_Variable/images/meta/hero-banner.png/folder.jpg",
      "binary"
    )) as Uint8Array;
    expect(Array.from(bytes1)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(Array.from(bytes2)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(Array.from(thumbBytes)).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(httpCalls).toEqual([
      "https://images.aidungeon.com/user_content/u1/hero.png",
      "https://images.aidungeon.com/user_content/u1/hero_thumb.png"
    ]);

    // Cache invalidation re-fetches on next read
    driver.invalidatePath("/home/Random_Variable/images");
    await vfs.readFile("/home/Random_Variable/images/meta/hero-banner.png/file", "binary");
    expect(httpCalls.length).toBe(3);
  });

  it("supports ~/images rename, favorite toggle, collection diffing, soft-remove, and collection rmdir", async () => {
    const gqlCalls: Array<{ operationName: string; variables: Record<string, unknown> }> = [];
    let images = [
      {
        id: "img-10",
        url: "https://images.aidungeon.com/user_content/u1/castle.png",
        thumbnailUrl: "https://images.aidungeon.com/user_content/u1/castle_thumb.png",
        fallbackUrls: [],
        title: "Castle",
        description: null,
        createdAt: "2026-11-12T02:55:19.716Z",
        source: "GENERATED",
        favorite: true,
        origin: null,
        usageType: "other",
        usageLabel: "Use not recorded",
        width: 512,
        height: 512,
        bytes: 4,
        extension: "png",
        model: "flux",
        collections: ["KeepCol", "OldCol"],
        field: null
      }
    ];

    const graphql: GraphQLTransport = {
      async request<T>(operationName: string, _query: string, variables: Record<string, unknown> = {}): Promise<T> {
        gqlCalls.push({ operationName, variables });
        if (operationName === "UserContextGetUser") {
          return {
            user: {
              id: "user-524",
              username: "Random_Variable",
              createdAt: "2026-01-01T00:00:00.000Z"
            }
          } as T;
        }
        if (operationName === "ImageLibrary") {
          return {
            imageLibrary: {
              items: images,
              endCursor: null,
              hasNextPage: false
            }
          } as T;
        }
        if (operationName === "UpdateImageLibraryImages") {
          const ids = (variables.ids as string[]) ?? [];
          images = images.map((img) => {
            if (!ids.includes(img.id)) return img;
            let nextCols = [...img.collections];
            if (typeof variables.addToCollection === "string" && !nextCols.includes(variables.addToCollection)) {
              nextCols.push(variables.addToCollection);
            }
            if (typeof variables.removeFromCollection === "string") {
              nextCols = nextCols.filter((c) => c !== variables.removeFromCollection);
            }
            return {
              ...img,
              ...(typeof variables.title === "string" ? { title: variables.title } : {}),
              ...(typeof variables.favorite === "boolean" ? { favorite: variables.favorite } : {}),
              collections: nextCols
            };
          });
          return {
            updateImageLibraryImages: { code: 200, success: true, message: "OK", updatedCount: 1, continueAfter: null }
          } as T;
        }
        if (operationName === "SetImageLibraryFavorite") {
          images = images.map((img) =>
            img.id === variables.id ? { ...img, favorite: Boolean(variables.favorite) } : img
          );
          return {
            setImageLibraryFavorite: { code: 200, success: true, message: "OK", image: { id: variables.id, favorite: variables.favorite } }
          } as T;
        }
        if (operationName === "SetImageLibraryRemoved") {
          if (variables.removed) {
            images = images.filter((img) => img.id !== variables.id);
          }
          return {
            setImageLibraryRemoved: { code: 200, success: true, message: "OK" }
          } as T;
        }
        if (operationName === "DeleteImageLibraryCollection") {
          const colName = variables.name as string;
          images = images.map((img) => ({
            ...img,
            collections: img.collections.filter((c) => c !== colName)
          }));
          return {
            deleteImageLibraryCollection: { code: 200, success: true, message: "OK", updatedCount: 1, continueAfter: null }
          } as T;
        }
        if (operationName === "ImageLibrary") {
          return {
            imageLibrary: {
              items: [
                {
                  id: "img-scn-cover",
                  url: "https://images.aidungeon.com/covers/scn.jpg",
                  thumbnailUrl: "https://images.aidungeon.com/covers/scn.jpg",
                  fallbackUrls: [],
                  title: "scn-cover",
                  description: null,
                  createdAt: "2026-11-12T02:55:19.716Z",
                  source: "UPLOADED",
                  favorite: false,
                  origin: null,
                  usageType: "other",
                  usageLabel: "Use not recorded",
                  width: null,
                  height: null,
                  bytes: null,
                  extension: "jpg",
                  model: null,
                  collections: [],
                  field: null
                }
              ],
              endCursor: null,
              hasNextPage: false
            }
          } as T;
        }
        throw new Error(`Unexpected GraphQL op: ${operationName}`);
      }
    };

    const driver = new AidDriver({ transport: graphql });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    // 1. Atomic rename preserves id
    await vfs.rename("/home/Random_Variable/images/meta/Castle", "/home/Random_Variable/images/meta/Dark Keep");
    const afterRename = await vfs.readdir("/home/Random_Variable/images/meta");
    expect(afterRename.map((e) => e.name)).toContain("Dark Keep");
    expect(afterRename.map((e) => e.name)).not.toContain("Castle");

    // 2. Un-favorite via favorites/meta unlink
    await vfs.unlink("/home/Random_Variable/images/favorites/meta/Dark Keep");
    expect(await vfs.readdir("/home/Random_Variable/images/favorites/meta")).toEqual([]);
    expect(images[0].favorite).toBe(false);

    // 3. Re-favorite via scalar field write
    await vfs.writeFile("/home/Random_Variable/images/meta/Dark Keep/favorite", "true\n");
    expect(images[0].favorite).toBe(true);

    // 4. Update collections via JSON writeFile
    await vfs.writeFile(
      "/home/Random_Variable/images/meta/Dark Keep",
      JSON.stringify({ collections: ["KeepCol", "NewCol"] })
    );
    expect(images[0].collections).toEqual(["KeepCol", "NewCol"]);

    // 5. Delete collection via rmdir
    await vfs.rmdir("/home/Random_Variable/images/collections/NewCol");
    expect(images[0].collections).toEqual(["KeepCol"]);

    // 6. Soft-remove image via unlink on files/ (or meta/)
    await vfs.unlink("/home/Random_Variable/images/files/Dark Keep.png");
    expect(images).toEqual([]);
    const removeCall = gqlCalls.find((c) => c.operationName === "SetImageLibraryRemoved");
    expect(removeCall?.variables).toEqual({ id: "img-10", ownerId: "user-524", removed: true });
  });

  it("supports Milestone 7.4 binary image uploads (~/images, scenario/adventure image) and act/see + getImage", async () => {
    const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const gqlCalls: Array<{ operationName: string; variables: Record<string, unknown> }> = [];
    const putCalls: Array<{ url: string; method: string; contentType: string | null; byteLength: number }> = [];
    let cooldownActive = false;

    const advState: any = {
      id: "225301505",
      shortId: "ADV-SEE",
      title: "See Lab",
      description: "",
      image: null,
      user: { id: "user-524", username: "Random_Variable" },
      state: { storySummary: "" },
      storyCards: [],
      actionWindow: [
        { id: "0", type: "start", text: "You stand at the harbor.", imageUrl: null, imageText: null }
      ]
    };

    const scnState: any = {
      id: "scn-74",
      shortId: "SCN-74",
      title: "Cover Lab",
      description: "",
      image: null,
      published: false,
      unlisted: true,
      isScript: false,
      scriptsEnabled: false,
      user: { id: "user-524", username: "Random_Variable" },
      state: { prompt: "Test", storyCards: [], scripts: {} }
    };

    const graphql: GraphQLTransport = {
      async request<T>(operationName: string, _query: string, variables: Record<string, unknown> = {}): Promise<T> {
        gqlCalls.push({ operationName, variables });
        if (operationName === "UserContextGetUser") {
          return {
            user: {
              id: "user-524",
              username: "Random_Variable",
              createdAt: "2026-01-01T00:00:00.000Z"
            }
          } as T;
        }
        if (operationName === "SearchMyContent") {
          const ct = (variables.input as Record<string, unknown>)?.contentType;
          if (ct === "adventure") {
            return {
              search: {
                items: [{ id: advState.id, shortId: advState.shortId, title: advState.title, contentType: "adventure" }],
                total: 1,
                hasMore: false
              }
            } as T;
          }
          return {
            search: {
              items: [{ id: scnState.id, shortId: scnState.shortId, title: scnState.title, contentType: "scenario" }],
              total: 1,
              hasMore: false
            }
          } as T;
        }
        if (operationName === "GetGameplayAdventure") {
          return { adventure: advState } as T;
        }
        if (operationName === "GetScenarioDetails") {
          return { scenario: scnState } as T;
        }
        if (operationName === "ImageLibrary") {
          return { imageLibrary: { items: [], endCursor: null, hasNextPage: false } } as T;
        }
        if (operationName === "UploadAllowance") {
          return {
            uploadAllowance: {
              dailyUploadCount: 1,
              directUploadUrl: "https://api.aidungeon.com/asset-image-upload?grant=mock-grant",
              fileId: "up-74",
              fileUploadCooldown: cooldownActive
            }
          } as T;
        }
        if (operationName === "UpdateScenarioUpload") {
          scnState.image = "https://images.aidungeon.com/user_content/user-524/images/uploads/cover.png";
          return {
            updateScenarioUpload: { code: 200, success: true, message: "OK", scenario: scnState }
          } as T;
        }
        if (operationName === "UpdateAdventureUpload") {
          advState.image = "https://images.aidungeon.com/user_content/user-524/images/uploads/adv-cover.png";
          return {
            updateAdventureUpload: { code: 200, success: true, message: "OK", adventure: advState }
          } as T;
        }
        if (operationName === "UpdateScenarioImage") {
          scnState.image = variables.image;
          return {
            updateScenarioImage: { code: 200, success: true, message: "OK", scenario: scnState }
          } as T;
        }
        if (operationName === "UpdateAdventureImage") {
          advState.image = variables.image;
          return {
            updateAdventureImage: { code: 200, success: true, message: "OK", adventure: advState }
          } as T;
        }
        if (operationName === "ActionRequest") {
          const inp = variables.input as Record<string, any>;
          advState._pending = inp;
          return { actionRequest: { success: true, message: "Action request received successfully." } } as T;
        }
        if (operationName === "CheckActionRequest") {
          const p = advState._pending;
          advState.actionWindow.push({
            id: "1",
            type: p.type,
            text: p.text,
            imageUrl: "https://images.aidungeon.com/generated_content/user-524/images/generated/lantern.jpg",
            imageText: p.text,
            visualGenerationId: "vis-1",
            shareUrl: "https://images.aidungeon.com/generated_content/user-524/images/generated/lantern.jpg"
          });
          return { checkActionRequest: { success: true, isProcessing: false, processingState: "idle" } } as T;
        }
        if (operationName === "GetImage") {
          const inp = variables.input as Record<string, any>;
          const updated = {
            id: inp.actionId,
            type: "see",
            text: "A lantern glowing through the harbor mist",
            imageUrl: "https://images.aidungeon.com/generated_content/user-524/images/generated/lantern-v2.jpg",
            imageText: inp.imageText,
            visualGenerationId: "vis-2",
            shareUrl: "https://images.aidungeon.com/generated_content/user-524/images/generated/lantern-v2.jpg"
          };
          advState.actionWindow[1] = updated;
          return {
            getImage: { code: 200, success: true, message: "Retrieved image successfully", action: updated }
          } as T;
        }
        if (operationName === "ImageLibrary") {
          return {
            imageLibrary: {
              items: [
                {
                  id: "img-scn-cover",
                  url: "https://images.aidungeon.com/covers/scn.jpg",
                  thumbnailUrl: "https://images.aidungeon.com/covers/scn.jpg",
                  fallbackUrls: [],
                  title: "scn-cover",
                  description: null,
                  createdAt: "2026-11-12T02:55:19.716Z",
                  source: "UPLOADED",
                  favorite: false,
                  origin: null,
                  usageType: "other",
                  usageLabel: "Use not recorded",
                  width: null,
                  height: null,
                  bytes: null,
                  extension: "jpg",
                  model: null,
                  collections: [],
                  field: null
                }
              ],
              endCursor: null,
              hasNextPage: false
            }
          } as T;
        }
        throw new Error(`Unexpected GraphQL op: ${operationName}`);
      }
    };

    const http = new FetchHttpTransport({
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const headers = new Headers(init?.headers);
        const bodyBytes =
          init?.body instanceof Uint8Array
            ? init.body
            : init?.body instanceof ArrayBuffer
              ? new Uint8Array(init.body)
              : new Uint8Array();
        putCalls.push({
          url,
          method: init?.method ?? "GET",
          contentType: headers.get("content-type"),
          byteLength: bodyBytes.byteLength
        });
        return new Response(
          JSON.stringify({ filePath: "user_content/user-524/images/uploads/probe.png" }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
    });

    const driver = new AidDriver({
      transport: graphql,
      httpTransport: http,
      actionPollIntervalMs: 1
    });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    // 1. Binary upload into ~/images/files/<name> uses uploadAllowance + PUT (Content-Type: image/png)
    await vfs.writeFile("/home/Random_Variable/images/files/banner.png", PNG_BYTES);
    expect(putCalls[0]).toEqual({
      url: "https://api.aidungeon.com/asset-image-upload?grant=mock-grant",
      method: "PUT",
      contentType: "image/png",
      byteLength: PNG_BYTES.byteLength
    });
    const uploadedMeta = JSON.parse(
      (await vfs.readFile("/home/Random_Variable/images/meta/banner.png", "utf-8")) as string
    );
    expect(uploadedMeta.id).toBe("up-74");
    expect(uploadedMeta.url).toBe("https://images.aidungeon.com/user_content/user-524/images/uploads/probe.png");
    const cachedBytes = (await vfs.readFile("/home/Random_Variable/images/files/banner.png", "binary")) as Uint8Array;
    expect(Array.from(cachedBytes)).toEqual(Array.from(PNG_BYTES));

    // 2. Binary upload + URL assignment on scenario/image and adventure/image
    await vfs.writeFile("/home/Random_Variable/scenarios/Cover Lab/image", PNG_BYTES);
    expect(
      ((await vfs.readFile("/home/Random_Variable/scenarios/Cover Lab/image", "utf-8")) as string).trim()
    ).toBe("https://images.aidungeon.com/user_content/user-524/images/uploads/cover.png");
    await vfs.writeFile(
      "/home/Random_Variable/scenarios/Cover Lab/image",
      "https://images.aidungeon.com/custom-scn.png\n"
    );
    expect(scnState.image).toBe("https://images.aidungeon.com/custom-scn.png");

    await vfs.writeFile("/home/Random_Variable/adventures/See Lab/image", PNG_BYTES);
    expect(
      ((await vfs.readFile("/home/Random_Variable/adventures/See Lab/image", "utf-8")) as string).trim()
    ).toBe("https://images.aidungeon.com/user_content/user-524/images/uploads/adv-cover.png");

    // 3. Cooldown & empty payload guards
    await expect(
      vfs.writeFile("/home/Random_Variable/images/empty.png", new Uint8Array())
    ).rejects.toMatchObject({ code: "EINVAL" });
    cooldownActive = true;
    await expect(
      vfs.writeFile("/home/Random_Variable/images/blocked.png", PNG_BYTES)
    ).rejects.toMatchObject({ code: "EACCES" });
    cooldownActive = false;

    // 4. act/see via ActionRequest({ type: "see" }) and getImage JSON regeneration
    await vfs.writeFile("/home/Random_Variable/adventures/See Lab/act/see", "");
    expect(gqlCalls.filter((c) => c.operationName === "ActionRequest")).toHaveLength(0);

    await vfs.writeFile(
      "/home/Random_Variable/adventures/See Lab/act/see",
      "A lantern glowing through the harbor mist\n"
    );
    const seeLast = JSON.parse(
      (await vfs.readFile("/home/Random_Variable/adventures/See Lab/act/last", "utf-8")) as string
    );
    expect(seeLast.type).toBe("see");
    expect(seeLast.imageUrl).toBe("https://images.aidungeon.com/generated_content/user-524/images/generated/lantern.jpg");

    await vfs.writeFile(
      "/home/Random_Variable/adventures/See Lab/act/see",
      JSON.stringify({ actionId: "1", imageText: "A glowing brass lantern on a wooden pier" })
    );
    const regenLast = JSON.parse(
      (await vfs.readFile("/home/Random_Variable/adventures/See Lab/act/last", "utf-8")) as string
    );
    expect(regenLast.imageText).toBe("A glowing brass lantern on a wooden pier");
    expect(regenLast.imageUrl).toBe("https://images.aidungeon.com/generated_content/user-524/images/generated/lantern-v2.jpg");
  });

  it("resolves real byte length for ~/images/<Title>/file via HEAD/cache when item.bytes is null", async () => {
    const httpMethods: Array<{ method: string; url: string }> = [];
    const JPG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

    const graphql: GraphQLTransport = {
      async request<T>(operationName: string): Promise<T> {
        if (operationName === "UserContextGetUser") {
          return {
            user: { id: "user-524", username: "Random_Variable", createdAt: "2026-01-01T00:00:00.000Z" }
          } as T;
        }
        if (operationName === "ImageLibrary") {
          return {
            imageLibrary: {
              items: [
                {
                  id: "img-null-bytes",
                  url: "https://images.aidungeon.com/user_content/u1/pic.jpg",
                  thumbnailUrl: "https://images.aidungeon.com/user_content/u1/pic_thumb.jpg",
                  fallbackUrls: [],
                  title: "Sunset",
                  description: null,
                  createdAt: "2026-11-12T02:55:19.716Z",
                  source: "UPLOADED",
                  favorite: false,
                  origin: null,
                  usageType: "other",
                  usageLabel: "Use not recorded",
                  width: null,
                  height: null,
                  bytes: null,
                  extension: "jpg",
                  model: null,
                  collections: [],
                  field: null
                }
              ],
              endCursor: null,
              hasNextPage: false
            }
          } as T;
        }
        if (operationName === "ImageLibrary") {
          return {
            imageLibrary: {
              items: [
                {
                  id: "img-scn-cover",
                  url: "https://images.aidungeon.com/covers/scn.jpg",
                  thumbnailUrl: "https://images.aidungeon.com/covers/scn.jpg",
                  fallbackUrls: [],
                  title: "scn-cover",
                  description: null,
                  createdAt: "2026-11-12T02:55:19.716Z",
                  source: "UPLOADED",
                  favorite: false,
                  origin: null,
                  usageType: "other",
                  usageLabel: "Use not recorded",
                  width: null,
                  height: null,
                  bytes: null,
                  extension: "jpg",
                  model: null,
                  collections: [],
                  field: null
                }
              ],
              endCursor: null,
              hasNextPage: false
            }
          } as T;
        }
        throw new Error(`Unexpected GraphQL op: ${operationName}`);
      }
    };

    const http = new FetchHttpTransport({
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const method = init?.method ?? "GET";
        httpMethods.push({ method, url });
        if (method === "HEAD") {
          return new Response(null, {
            status: 200,
            headers: { "content-type": "image/jpeg", "content-length": String(JPG_BYTES.byteLength) }
          });
        }
        return new Response(JPG_BYTES, {
          status: 200,
          headers: { "content-type": "image/jpeg", "content-length": String(JPG_BYTES.byteLength) }
        });
      }
    });

    const driver = new AidDriver({ transport: graphql, httpTransport: http });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    // Listing ~/images/, ~/images/meta, or stating ~/images/meta/Sunset must NOT trigger HEAD probes
    const rootEntries = await vfs.readdir("/home/Random_Variable/images");
    expect(rootEntries.some((e) => e.name === "meta")).toBe(true);
    const metaRootEntries = await vfs.readdir("/home/Random_Variable/images/meta");
    expect(metaRootEntries.some((e) => e.name === "Sunset")).toBe(true);
    const sunsetStat = await vfs.stat("/home/Random_Variable/images/meta/Sunset");
    expect(sunsetStat.metadata?.folderCover).toBe(true);
    expect(httpMethods).toHaveLength(0);

    // Listing ~/images/meta/Sunset or stating Sunset/file resolves byte length via HEAD without downloading body
    const itemEntries = await vfs.readdir("/home/Random_Variable/images/meta/Sunset");
    const fileEntry = itemEntries.find((e) => e.name === "file");
    const thumbEntry = itemEntries.find((e) => e.name === "folder.jpg");
    expect(fileEntry?.size).toBe(JPG_BYTES.byteLength);
    expect(thumbEntry?.size).toBe(JPG_BYTES.byteLength);
    expect(httpMethods).toEqual([
      { method: "HEAD", url: "https://images.aidungeon.com/user_content/u1/pic.jpg" },
      { method: "HEAD", url: "https://images.aidungeon.com/user_content/u1/pic_thumb.jpg" }
    ]);

    const fileStat = await vfs.stat("/home/Random_Variable/images/files/Sunset.jpg");
    expect(fileStat.size).toBe(JPG_BYTES.byteLength);
    expect(httpMethods).toHaveLength(2); // cached after first HEAD

    const loaded = (await vfs.readFile("/home/Random_Variable/images/meta/Sunset/file", "binary")) as Uint8Array;
    expect(Array.from(loaded)).toEqual(Array.from(JPG_BYTES));
  });

  it("exposes read-only folder.jpg thumbnails on scenarios and adventures using SearchMyContent image fast path", async () => {
    const gqlCalls: string[] = [];
    const SCN_COVER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x11, 0x22]);
    const ADV_COVER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const graphql: GraphQLTransport = {
      async request<T>(operationName: string, _query: string, variables: Record<string, unknown> = {}): Promise<T> {
        gqlCalls.push(operationName);
        if (operationName === "UserContextGetUser") {
          return {
            user: { id: "user-524", username: "Random_Variable", createdAt: "2026-01-01T00:00:00.000Z" }
          } as T;
        }
        if (operationName === "SearchMyContent") {
          const rawCt = (variables.input as { contentType?: string | string[] })?.contentType;
          const ct = Array.isArray(rawCt) ? rawCt[0] : rawCt;
          if (ct === "scenario") {
            return {
              search: {
                total: 2,
                hasMore: false,
                items: [
                  {
                    id: "1",
                    shortId: "SCN-IMG",
                    title: "Cover Scenario",
                    contentType: "scenario",
                    image: "https://images.aidungeon.com/covers/scn.jpg",
                    user: { id: "user-524", username: "Random_Variable" }
                  },
                  {
                    id: "2",
                    shortId: "SCN-NOIMG",
                    title: "Plain Scenario",
                    contentType: "scenario",
                    image: null,
                    user: { id: "user-524", username: "Random_Variable" }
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
                  id: "3",
                  shortId: "ADV-IMG",
                  title: "Cover Adventure",
                  contentType: "adventure",
                  image: "https://images.aidungeon.com/covers/adv.png",
                  user: { id: "user-524", username: "Random_Variable" }
                }
              ]
            }
          } as T;
        }
        if (operationName === "ImageLibrary") {
          return {
            imageLibrary: {
              items: [
                {
                  id: "img-scn-cover",
                  url: "https://images.aidungeon.com/covers/scn.jpg",
                  thumbnailUrl: "https://images.aidungeon.com/covers/scn.jpg",
                  fallbackUrls: [],
                  title: "scn-cover",
                  description: null,
                  createdAt: "2026-11-12T02:55:19.716Z",
                  source: "UPLOADED",
                  favorite: false,
                  origin: null,
                  usageType: "other",
                  usageLabel: "Use not recorded",
                  width: null,
                  height: null,
                  bytes: null,
                  extension: "jpg",
                  model: null,
                  collections: [],
                  field: null
                }
              ],
              endCursor: null,
              hasNextPage: false
            }
          } as T;
        }
        throw new Error(`Unexpected GraphQL op: ${operationName}`);
      }
    };

    const httpCalls: string[] = [];
    const http = new FetchHttpTransport({
      fetchImpl: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        httpCalls.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`);
        const body = url.endsWith("adv.png") ? ADV_COVER : SCN_COVER;
        const mime = url.endsWith("adv.png") ? "image/png" : "image/jpeg";
        if ((init?.method ?? "GET") === "HEAD") {
          return new Response(null, {
            status: 200,
            headers: { "content-type": mime, "content-length": String(body.byteLength) }
          });
        }
        return new Response(body, {
          status: 200,
          headers: { "content-type": mime, "content-length": String(body.byteLength) }
        });
      }
    });

    const driver = new AidDriver({ transport: graphql, httpTransport: http });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    const scnDirs = await vfs.readdir("/home/Random_Variable/scenarios");
    expect(scnDirs.find((e) => e.name === "Cover Scenario")?.metadata?.folderCover).toBe(true);
    expect(scnDirs.find((e) => e.name === "Plain Scenario")?.metadata?.folderCover).toBe(false);

    // Loading ~/images/files/scn-cover.jpg warms the shared URL-keyed RAM cache for scenarios/Cover Scenario/folder.jpg
    const libBytes = (await vfs.readFile("/home/Random_Variable/images/files/scn-cover.jpg", "binary")) as Uint8Array;
    expect(Array.from(libBytes)).toEqual(Array.from(SCN_COVER));
    const httpCountAfterLib = httpCalls.length;

    // Direct folder.jpg stat & readFile use SearchMyContent image without calling GetScenarioDetails / GetGameplayAdventure or extra HTTP calls
    const scnCover = (await vfs.readFile(
      "/home/Random_Variable/scenarios/Cover Scenario/folder.jpg",
      "binary"
    )) as Uint8Array;
    expect(Array.from(scnCover)).toEqual(Array.from(SCN_COVER));
    expect(httpCalls).toHaveLength(httpCountAfterLib);

    const advCover = (await vfs.readFile(
      "/home/Random_Variable/adventures/Cover Adventure/folder.jpg",
      "binary"
    )) as Uint8Array;
    expect(Array.from(advCover)).toEqual(Array.from(ADV_COVER));
    const advCoverStat = await vfs.stat("/home/Random_Variable/adventures/Cover Adventure/folder.jpg");
    expect(advCoverStat.metadata).toEqual({ extension: "jpg", mimeType: "image/png", binary: true });

    await expect(
      vfs.stat("/home/Random_Variable/scenarios/Plain Scenario/folder.jpg")
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      vfs.writeFile("/home/Random_Variable/scenarios/Cover Scenario/folder.jpg", SCN_COVER)
    ).rejects.toMatchObject({ code: "EROFS" });

    expect(gqlCalls).not.toContain("GetScenarioDetails");
    expect(gqlCalls).not.toContain("GetGameplayAdventure");
  });

  it("populates /home with followingUsernames, followers, extraCreators, and supports mkdir /home/<username> pin", async () => {
    const graphql: GraphQLTransport = {
      async request<T>(operationName: string, _query: string, variables: Record<string, unknown> = {}): Promise<T> {
        if (operationName === "UserContextGetUser") {
          return {
            user: {
              id: "user-524",
              username: "Random_Variable",
              createdAt: "2026-01-01T00:00:00.000Z",
              followingUsernames: ["LewdLeah", "random_variable"],
              followers: [{ id: "f1", title: "Ashantikari" }]
            }
          } as T;
        }
        if (operationName === "GetPublicUser") {
          if (variables.username === "FreshCreator") {
            return {
              user: { id: "u-99", username: "FreshCreator", createdAt: "2026-01-01T00:00:00.000Z" }
            } as T;
          }
          return { user: null } as T;
        }
        throw new Error(`Unexpected GraphQL op: ${operationName}`);
      }
    };

    const driver = new AidDriver({
      transport: graphql,
      extraCreators: ["PinnedAuthor"]
    });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    const homeNames = (await vfs.readdir("/home")).map((e) => e.name);
    expect(homeNames).toEqual(["Ashantikari", "LewdLeah", "PinnedAuthor", "Random_Variable"]);

    await vfs.mkdir("/home/FreshCreator");
    const afterPin = (await vfs.readdir("/home")).map((e) => e.name);
    expect(afterPin).toEqual([
      "Ashantikari",
      "FreshCreator",
      "LewdLeah",
      "PinnedAuthor",
      "Random_Variable"
    ]);

    await expect(vfs.mkdir("/home/LewdLeah")).rejects.toMatchObject({ code: "EEXIST" });
    await expect(vfs.mkdir("/home/NoSuchUser")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("applies user.settings.contentRatingFilters and SNX_AID_CONTENT_RATINGS override to creator/search queries", async () => {
    const searchInputs: Array<Record<string, unknown>> = [];
    const graphql: GraphQLTransport = {
      async request<T>(operationName: string, _query: string, variables: Record<string, unknown> = {}): Promise<T> {
        if (operationName === "UserContextGetUser") {
          return {
            user: {
              id: "user-524",
              username: "Random_Variable",
              settings: {
                safeSearch: false,
                safeModeSetting: "mature",
                contentRatingFilters: ["Unrated", "Mature"]
              }
            }
          } as T;
        }
        if (operationName === "GetPublicUser") {
          return { user: { id: "u-noctys", username: "Noctys" } } as T;
        }
        if (operationName === "SearchMyContent") {
          const input = (variables.input ?? {}) as Record<string, unknown>;
          searchInputs.push(input);
          const ratings = (input.contentRatingFilters as string[]) ?? [];
          if (!ratings.includes("Unrated")) {
            return { search: { total: 0, hasMore: false, items: [] } } as T;
          }
          return {
            search: {
              total: 1,
              hasMore: false,
              items: [
                {
                  id: "7839889",
                  shortId: "NuZgqqqtQXjD",
                  title: "The Host",
                  contentType: "scenario",
                  user: { id: "u-noctys", username: "Noctys" }
                }
              ]
            }
          } as T;
        }
        throw new Error(`Unexpected GraphQL op: ${operationName}`);
      }
    };

    const driver = new AidDriver({ transport: graphql });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    const creatorScns = await vfs.readdir("/home/Noctys/scenarios");
    expect(creatorScns.map((e) => e.name)).toEqual(["The Host"]);
    expect(searchInputs[0].contentRatingFilters).toEqual(["Everyone", "Teen", "Unrated", "Mature"]);

    // Explicit SNX_AID_CONTENT_RATINGS override via bindEnv
    const envDriver = new AidDriver({ transport: graphql });
    envDriver.bindEnv((k) => (k === "SNX_AID_CONTENT_RATINGS" ? "Everyone,Teen" : undefined));
    const vfs2 = new SchemanixVFS({ disableRateLimiting: true });
    vfs2.mount("/", envDriver);
    const filteredScns = await vfs2.readdir("/home/Noctys/scenarios");
    expect(filteredScns).toEqual([]);
    expect(searchInputs.at(-1)?.contentRatingFilters).toEqual(["Everyone", "Teen"]);
  });

  it("merges isScript: true items into creator scenarios, exposes /home/<user>/scripts, and supports /search/scripts", async () => {
    const gqlCalls: Array<{ operationName: string; variables: Record<string, unknown> }> = [];
    const graphql: GraphQLTransport = {
      async request<T>(operationName: string, _query: string, variables: Record<string, unknown> = {}): Promise<T> {
        gqlCalls.push({ operationName, variables });
        if (operationName === "UserContextGetUser") {
          return {
            user: {
              id: "user-1",
              username: "SelfUser",
              createdAt: "2026-01-01T00:00:00.000Z"
            }
          } as T;
        }
        if (operationName === "GetPublicUser") {
          return {
            user: {
              id: "user-2",
              username: "a_yapper",
              createdAt: "2026-01-01T00:00:00.000Z"
            }
          } as T;
        }
        if (operationName === "SearchMyContent") {
          const input = (variables.input ?? {}) as Record<string, unknown>;
          if (input.isScript === true) {
            return {
              search: {
                items: [
                  {
                    id: "scn-bonds",
                    shortId: "RepPsnDwdRkg",
                    title: "BONDS",
                    contentType: "scenario",
                    published: true,
                    user: { id: "user-2", username: "a_yapper" }
                  }
                ]
              }
            } as T;
          }
          return {
            search: {
              items: [
                {
                  id: "scn-reg",
                  shortId: "REG-1",
                  title: "Regular Story",
                  contentType: "scenario",
                  published: true,
                  user: { id: "user-2", username: "a_yapper" }
                }
              ]
            }
          } as T;
        }
        throw new Error(`Unexpected GraphQL op: ${operationName}`);
      }
    };

    const driver = new AidDriver({ transport: graphql });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    const creatorScenarios = await vfs.readdir("/home/a_yapper/scenarios");
    expect(creatorScenarios.map((e) => e.name)).toEqual(["Regular Story", "BONDS"]);
    const bondsEntry = creatorScenarios.find((e) => e.name === "BONDS");
    expect(bondsEntry?.metadata?.isScript).toBe(true);

    const creatorScripts = await vfs.readdir("/home/a_yapper/scripts");
    expect(creatorScripts.map((e) => e.name)).toEqual(["BONDS"]);
    expect(await vfs.readlink("/home/a_yapper/scripts/BONDS")).toBe("../scenarios/BONDS");

    const searchScripts = await vfs.readdir("/search/scripts/query/BONDS");
    expect(searchScripts.map((e) => e.name)).toEqual(["BONDS"]);
    const scriptQueryCall = gqlCalls.find(
      (c) =>
        c.operationName === "SearchMyContent" &&
        (c.variables.input as Record<string, unknown>)?.searchTerm === "BONDS"
    );
    expect((scriptQueryCall?.variables.input as Record<string, unknown>)?.isScript).toBe(true);
  });
});
