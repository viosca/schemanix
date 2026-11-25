import { describe, expect, it } from "vitest";
import { SchemanixVFS, type GraphQLTransport } from "@schemanix/core";
import {
  AID_DEFAULT_ENDPOINT,
  AidDriver,
  assertPublishAllowed,
  parseStoryCardYaml,
  serializeStoryCardYaml
} from "@schemanix/driver-aid";

function createStatefulMockTransport() {
  const calls: Array<{ operationName: string; variables: Record<string, unknown> }> = [];

  const adventures = new Map<string, any>([
    [
      "PPAY-feOMK7X",
      {
        id: "adv-1",
        shortId: "PPAY-feOMK7X",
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
        const items =
          input.contentType === "adventure"
            ? Array.from(adventures.values())
            : Array.from(scenarios.values());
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
        return { scenario: scenarios.get(String(variables.shortId)) ?? null } as T;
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

  it("projects AID GraphQL hierarchy into VFS with symlinks, disambiguation, and TTL caching", async () => {
    const { transport, calls } = createStatefulMockTransport();
    const driver = new AidDriver({ transport });
    const vfs = new SchemanixVFS();
    vfs.mount("/", driver);

    const rootDirs = await vfs.readdir("/");
    expect(rootDirs.map((d) => d.name).sort()).toEqual(["adventures", "scenarios", "user"]);
    const profile = JSON.parse((await vfs.readFile("/user/profile.json", "utf-8")) as string);
    expect(profile.username).toBe("Random_Variable");

    const advDirs = await vfs.readdir("/adventures");
    expect(advDirs.map((d) => d.name)).toContain("active");
    expect(advDirs.map((d) => d.name)).toContain("She_Chose_You--PPAY-feOMK7X");
    expect(await vfs.readlink("/adventures/active")).toBe("/adventures/She_Chose_You--PPAY-feOMK7X");

    const trashDirs = await vfs.readdir("/adventures/trash");
    expect(trashDirs.map((d) => d.name)).toEqual(["Old_Draft--DEL-111"]);

    expect(await vfs.readFile("/adventures/active/context/instructions.txt")).toBe(
      "Write in second person."
    );
    expect(await vfs.readFile("/adventures/active/context/story_summary.txt")).toBe(
      "Apprentice arrives in Oakhaven."
    );

    const mollyText = (await vfs.readFile("/adventures/active/cards/by-type/Person/Molly.yaml", "utf-8")) as string;
    expect(mollyText).toContain("herbalist");
    expect(await vfs.readFile("/adventures/active/cards/pinned/Molly.yaml", "utf-8")).toBe(mollyText);
    expect(await vfs.readFile("/adventures/active/cards/Guard.yaml", "utf-8")).toContain("First gate guard.");
    expect(await vfs.readFile("/adventures/active/cards/Guard__2.yaml", "utf-8")).toContain(
      "Second guard card"
    );

    const advFetches = calls.filter((c) => c.operationName === "GetGameplayAdventure");
    expect(advFetches).toHaveLength(1);

    const sharedLib = await vfs.readFile("/scenarios/SCN-core1/scripts/sharedLibrary.js", "utf-8");
    expect(sharedLib).toBe("function helper() { return 1; }");
    const scnCall = calls.find((c) => c.operationName === "GetScenarioDetails");
    expect(scnCall?.variables.viewPublished).toBe(false);
  });

  it("supports StoryCard create/update/atomic-rename/unpin/delete, context edits, and scenario script updates", async () => {
    const { transport, adventures, scenarios } = createStatefulMockTransport();
    const driver = new AidDriver({ transport });
    const vfs = new SchemanixVFS();
    vfs.mount("/", driver);

    // 1. Create new card via writeFile (always generates fresh ID even if YAML specifies another id)
    await vfs.writeFile(
      "/adventures/active/cards/Dragon.yaml",
      "id: 'c1'\nTitle: Dragon\nType: Creature\nKeys: dragon, wyrm\nEntry: Sleeps beneath Ironridge."
    );
    const createdText = (await vfs.readFile("/adventures/active/cards/Dragon.yaml", "utf-8")) as string;
    const createdParsed = parseStoryCardYaml(createdText);
    expect(createdParsed.id).toBeTruthy();
    expect(createdParsed.id).not.toBe("c1");
    expect(createdParsed.title).toBe("Dragon");

    // 2. Atomic rename preserves ID, and moving across by-type changes card.type
    await vfs.rename("/adventures/active/cards/Dragon.yaml", "/adventures/active/cards/Elder_Dragon.yaml");
    const renamedParsed = parseStoryCardYaml(
      (await vfs.readFile("/adventures/active/cards/Elder_Dragon.yaml", "utf-8")) as string
    );
    expect(renamedParsed.id).toBe(createdParsed.id);
    expect(renamedParsed.title).toBe("Elder_Dragon");

    await vfs.rename(
      "/adventures/active/cards/Elder_Dragon.yaml",
      "/adventures/active/cards/by-type/Location/Elder_Dragon.yaml"
    );
    const retypedParsed = parseStoryCardYaml(
      (await vfs.readFile("/adventures/active/cards/Elder_Dragon.yaml", "utf-8")) as string
    );
    expect(retypedParsed.type).toBe("Location");
    expect(retypedParsed.id).toBe(createdParsed.id);

    // 3. Unlinking from pinned/ unpins without deleting
    await vfs.unlink("/adventures/active/cards/pinned/Molly.yaml");
    expect(adventures.get("PPAY-feOMK7X").storyCards.find((c: any) => c.id === "c1")?.isPinned).toBe(false);
    expect(await vfs.readFile("/adventures/active/cards/Molly.yaml", "utf-8")).toContain("Molly");

    // 4. Unlinking card deletes it
    await vfs.unlink("/adventures/active/cards/Elder_Dragon.yaml");
    await expect(vfs.stat("/adventures/active/cards/Elder_Dragon.yaml")).rejects.toMatchObject({ code: "ENOENT" });

    // 5. Adventure context edits preserve scenario key inside state.instructions
    await vfs.writeFile("/adventures/active/context/memory.txt", "Updated memory");
    await vfs.writeFile("/adventures/active/context/authors_note.txt", "Updated note");
    await vfs.writeFile("/adventures/active/context/instructions.txt", "Updated custom instructions");
    expect(await vfs.readFile("/adventures/active/context/memory.txt", "utf-8")).toBe("Updated memory");
    expect(await vfs.readFile("/adventures/active/context/authors_note.txt", "utf-8")).toBe("Updated note");
    expect(await vfs.readFile("/adventures/active/context/instructions.txt", "utf-8")).toBe(
      "Updated custom instructions"
    );
    expect(adventures.get("PPAY-feOMK7X").state.instructions.scenario).toBe("Original scenario rules");

    // 6. Scenario draft script edits preserve sibling hooks
    await vfs.writeFile("/scenarios/SCN-core1/scripts/onInput.js", "const modifier = (t) => ({ text: t.trim() });");
    expect(scenarios.get("SCN-core1").state.scripts.sharedLibrary).toBe("function helper() { return 1; }");
    expect(scenarios.get("SCN-core1").state.scripts.onInput).toBe("const modifier = (t) => ({ text: t.trim() });");

    // 7. Trash restore & soft-delete
    await vfs.rename("/adventures/trash/Old_Draft--DEL-111", "/adventures/Old_Draft--DEL-111");
    expect(adventures.get("DEL-111").deletedAt).toBeNull();
    await vfs.unlink("/adventures/Old_Draft--DEL-111");
    expect(adventures.get("DEL-111").deletedAt).toBeTruthy();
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
      vfs.readdir("/adventures/She_Chose_You--PPAY-feOMK7X/cards"),
      vfs.readFile("/adventures/She_Chose_You--PPAY-feOMK7X/context/memory.txt"),
      vfs.readFile("/adventures/She_Chose_You--PPAY-feOMK7X/context/authors_note.txt"),
      vfs.readdir("/scenarios/Fantasy_Core--SCN-core1/cards"),
      vfs.readFile("/scenarios/Fantasy_Core--SCN-core1/prompt.txt")
    ]);

    expect(calls.filter((c) => c.operationName === "GetGameplayAdventure")).toHaveLength(1);
    expect(calls.filter((c) => c.operationName === "GetScenarioDetails")).toHaveLength(1);

    // Subsequent mutations update cached storyCards in place without refetching GetGameplayAdventure
    await Promise.all([
      vfs.writeFile(
        "/adventures/She_Chose_You--PPAY-feOMK7X/cards/CardOne.yaml",
        "Title: CardOne\nType: Custom\nKeys: one\nEntry: First batch card."
      ),
      vfs.writeFile(
        "/adventures/She_Chose_You--PPAY-feOMK7X/cards/CardTwo.yaml",
        "Title: CardTwo\nType: Custom\nKeys: two\nEntry: Second batch card."
      )
    ]);
    await vfs.rename(
      "/adventures/She_Chose_You--PPAY-feOMK7X/cards/CardTwo.yaml",
      "/adventures/She_Chose_You--PPAY-feOMK7X/cards/CardTwoRenamed.yaml"
    );
    await vfs.unlink("/adventures/She_Chose_You--PPAY-feOMK7X/cards/CardOne.yaml");

    const listed = await vfs.readdir("/adventures/She_Chose_You--PPAY-feOMK7X/cards");
    const names = listed.map((e) => e.name);
    expect(names).toContain("CardTwoRenamed.yaml");
    expect(names).not.toContain("CardOne.yaml");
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

    expect(await vfs.readlink("/adventures/active")).toBe("/adventures/She_Chose_You--PPAY-feOMK7X");

    await vfs.writeFile("/adventures/active/context/memory.txt", "Live memory update");
    await vfs.writeFile(
      "/adventures/active/cards/BridgeCard.yaml",
      "Title: BridgeCard\nType: Custom\nKeys: bridge\nEntry: Hello"
    );
    await vfs.unlink("/adventures/active/cards/BridgeCard.yaml");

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
  });
});
