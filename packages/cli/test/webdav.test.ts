import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SchemanixVFS, VFSError, type GraphQLTransport } from "@schemanix/core";
import { AidDriver, parseStoryCardJson } from "@schemanix/driver-aid";
import { MediaWikiClient, MediaWikiDriver } from "@schemanix/driver-mediawiki";
import {
  NodeLocalFsDriver,
  SchemanixWebDavServer,
  createWebDavServer,
  decodeWinSegment,
  encodeWinSegment,
  inferContentType,
  isFolderCoverProbeFilename,
  isOsProbeFilename,
  isTempSaveFilename
} from "@schemanix/cli";

function createWebDavTestVfs() {
  const calls: Array<{ operationName: string; variables: Record<string, unknown> }> = [];
  let nextCardId = 100;

  const adventures = new Map<string, any>([
    [
      "ADV-1",
      {
        id: "adv-1",
        shortId: "ADV-1",
        title: "She Chose You?!",
        createdAt: "2026-10-01T00:00:00Z",
        editedAt: "2026-11-24T12:00:00Z",
        deletedAt: null,
        memory: "You are a silver-blade apprentice.",
        authorsNote: "Keep pacing brisk.",
        state: {
          instructions: { type: "custom", custom: "Write in second person." },
          storySummary: "Apprentice arrives in Oakhaven."
        },
        gameState: { turn: 7, mood: "tense" },
        storyCards: [
          {
            id: "c1",
            title: "Molly",
            type: "Person",
            keys: "molly, herbalist",
            value: "A quiet herbalist carrying a silver satchel.",
            description: "Companion",
            isPinned: true,
            useForCharacterCreation: false,
            updatedAt: "2026-11-24T12:00:00Z"
          },
          {
            id: "c2",
            title: "Guard",
            type: "Person",
            keys: "guard, gate",
            value: "First gate guard.",
            description: "",
            isPinned: false,
            useForCharacterCreation: false,
            updatedAt: "2026-11-24T12:00:00Z"
          },
          {
            id: "c3",
            title: "Guard",
            type: "Location",
            keys: "watchtower",
            value: "Second guard card.",
            description: "",
            isPinned: false,
            useForCharacterCreation: false,
            updatedAt: "2026-11-24T12:00:00Z"
          },
          {
            id: "c4",
            title: "Chapter 1: Wait?",
            type: "Custom",
            keys: "chapter1",
            value: "Special chars test",
            description: "",
            isPinned: false,
            useForCharacterCreation: false,
            updatedAt: "2026-11-24T12:00:00Z"
          }
        ],
        actionWindow: [{ id: "a1", type: "story", text: "You enter Oakhaven." }]
      }
    ]
  ]);

  const scenarios = new Map<string, any>([
    [
      "SCN-1",
      {
        id: "scn-1",
        shortId: "SCN-1",
        title: "Fantasy Core",
        createdAt: "2026-08-01T00:00:00Z",
        updatedAt: "2026-11-01T00:00:00Z",
        deletedAt: null,
        state: {
          prompt: "Welcome to the realm.",
          plotEssentials: "Magic is rare.",
          authorsNote: "Descriptive style.",
          instructions: { type: "scenario", scenario: "Use vivid sensory details." },
          storyCards: [],
          scripts: {
            sharedLibrary: "function helper() { return 1; }\n",
            onInput: "const modifier = (text) => ({ text });\n",
            onModelContext: "",
            onOutput: ""
          }
        }
      }
    ]
  ]);

  const transport: GraphQLTransport = {
    async request<T>(
      operationName: string,
      _query: string,
      variables: Record<string, unknown> = {}
    ): Promise<T> {
      calls.push({ operationName, variables });

      if (operationName === "UserContextGetUser") {
        return {
          user: {
            id: "user-1",
            username: "viosca",
            createdAt: "2026-01-01T00:00:00Z",
            settings: { theme: "oled-black" },
            continueAdventure: { shortId: "ADV-1", title: "She Chose You?!" }
          }
        } as T;
      }

      if (operationName === "SearchMyContent") {
        const input = (variables.input ?? {}) as { contentType?: string; contentFilters?: string[] };
        const rawItems =
          input.contentType === "adventure"
            ? Array.from(adventures.values())
            : Array.from(scenarios.values());
        const wantsDeleted =
          Array.isArray(input.contentFilters) && input.contentFilters.includes("deleted");
        const items = rawItems.filter((it) => (wantsDeleted ? Boolean(it.deletedAt) : !it.deletedAt));
        return { search: { total: items.length, hasMore: false, items } } as T;
      }

      if (operationName === "GetGameplayAdventure") {
        return { adventure: adventures.get(String(variables.shortId)) ?? null } as T;
      }

      if (operationName === "GetAdventureScripts") {
        return {
          adventureScripts: [
            { id: "s1", shortId: "MOD-1", title: "Entity-Cards", enabled: true, builtIn: false }
          ]
        } as T;
      }

      if (operationName === "GetScenarioDetails") {
        return { scenario: scenarios.get(String(variables.shortId)) ?? null } as T;
      }

      if (operationName === "CreateStoryCard") {
        const input = variables.input as any;
        const container =
          input.contentType === "scenario"
            ? scenarios.get(input.shortId)?.state
            : adventures.get(input.shortId);
        const card = {
          id: `c-${nextCardId++}`,
          title: input.title,
          type: input.type,
          keys: input.keys,
          value: input.value,
          description: input.description,
          isPinned: input.isPinned,
          useForCharacterCreation: input.useForCharacterCreation,
          updatedAt: "2026-11-25T00:00:00Z"
        };
        container.storyCards.push(card);
        return {
          createStoryCard: { code: "SUCCESS", success: true, message: "OK", storyCard: card }
        } as T;
      }

      if (operationName === "UpdateStoryCard") {
        const input = variables.input as any;
        const container =
          input.contentType === "scenario"
            ? scenarios.get(input.shortId)?.state
            : adventures.get(input.shortId);
        const card = container.storyCards.find((c: any) => String(c.id) === String(input.id));
        Object.assign(card, {
          title: input.title,
          type: input.type,
          keys: input.keys,
          value: input.value,
          description: input.description,
          isPinned: input.isPinned,
          useForCharacterCreation: input.useForCharacterCreation,
          updatedAt: "2026-11-25T01:00:00Z"
        });
        return {
          updateStoryCard: { code: "SUCCESS", success: true, message: "OK", storyCard: card }
        } as T;
      }

      if (operationName === "DeleteStoryCard") {
        const input = variables.input as any;
        const container =
          input.contentType === "scenario"
            ? scenarios.get(input.shortId)?.state
            : adventures.get(input.shortId);
        container.storyCards = container.storyCards.filter(
          (c: any) => String(c.id) !== String(input.id)
        );
        return { deleteStoryCard: { code: "SUCCESS", success: true, message: "OK" } } as T;
      }

      if (operationName === "UpdateAdventureDetails") {
        const input = variables.input as any;
        const adv = adventures.get(input.shortId);
        if (input.title !== undefined) adv.title = input.title;
        return { updateAdventureDetails: { code: "SUCCESS", success: true, adventure: adv } } as T;
      }

      if (operationName === "UpdateAdventurePlot") {
        const input = variables.input as any;
        const adv = adventures.get(input.shortId);
        if (input.memory !== undefined) adv.memory = input.memory;
        if (input.authorsNote !== undefined) adv.authorsNote = input.authorsNote;
        return { updateAdventurePlot: { code: "SUCCESS", success: true, adventure: adv } } as T;
      }

      if (operationName === "UpdateAdventureState") {
        const input = variables.input as any;
        const adv = adventures.get(input.shortId);
        adv.gameState = input.state;
        return { updateAdventureState: { code: "SUCCESS", success: true, adventure: adv } } as T;
      }

      if (operationName === "DeleteAdventure") {
        const adv = adventures.get(String(variables.shortId));
        adv.deletedAt = "2026-11-25T00:00:00Z";
        return { deleteAdventure: { code: "SUCCESS", success: true } } as T;
      }

      if (operationName === "UpdateScenarioScripts") {
        const scn = scenarios.get(String(variables.shortId));
        scn.state.scripts = variables.gameCode;
        return { updateScenarioScripts: { success: true, scenario: scn } } as T;
      }

      throw new Error(`Unexpected op: ${operationName}`);
    }
  };

  const localDir = fs.mkdtempSync(path.join(os.tmpdir(), "schemanix-webdav-local-"));
  const vfs = new SchemanixVFS();
  vfs.mount("/", new AidDriver({ transport, activeAdventureShortId: "ADV-1" }));
  vfs.mount("/local", new NodeLocalFsDriver({ rootDir: localDir }));

  return { vfs, calls, adventures, scenarios, localDir };
}

describe("@schemanix/cli WebDAV server", () => {
  const serversToClose: SchemanixWebDavServer[] = [];
  const dirsToClean: string[] = [];

  afterEach(async () => {
    while (serversToClose.length > 0) {
      const srv = serversToClose.pop()!;
      await srv.stop();
    }
    while (dirsToClean.length > 0) {
      const dir = dirsToClean.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("bijectively encodes and decodes Windows-forbidden characters, control chars, and trailing dots/spaces", () => {
    const samples = [
      "Simple Title",
      "She Chose You?!",
      'A:B*C"D<E>F|G\\H',
      "Configure \nSystem\r\n\tModules",
      "Trailing space ",
      "Multi space   ",
      "Dr. Molly.",
      "Wait...",
      "Mixed.. . ",
      "  Leading and middle.dot  "
    ];

    for (const raw of samples) {
      const encoded = encodeWinSegment(raw);
      expect(encoded).not.toMatch(/[\\/:*?"<>|\x00-\x1f\x7f]/);
      expect(encoded).not.toMatch(/[ .]$/);
      expect(decodeWinSegment(encoded)).toBe(raw);
    }

    expect(encodeWinSegment("She Chose You?!")).toBe("She Chose You？!");
    expect(encodeWinSegment("Configure \nSystem")).toBe("Configure ␊System");
  });

  it("strictly requires loopback host binding", () => {
    const { vfs, localDir } = createWebDavTestVfs();
    dirsToClean.push(localDir);

    expect(
      () => new SchemanixWebDavServer({ vfs, host: "0.0.0.0" })
    ).toThrow(/loopback/i);
  });

  it("handles OPTIONS, PROPFIND Depth 0/1, single-kind projection, symlinks, and Explorer Shield", async () => {
    const { vfs, localDir } = createWebDavTestVfs();
    dirsToClean.push(localDir);
    fs.writeFileSync(path.join(localDir, "notes.json"), '{"ok":true}\n', "utf8");

    const statSpy = vi.spyOn(vfs, "stat");
    const readdirSpy = vi.spyOn(vfs, "readdir");

    const srv = createWebDavServer({ vfs, port: 0 });
    serversToClose.push(srv);
    const { url } = await srv.start();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    // 1. OPTIONS headers for Windows MiniRedirector Class 2 compatibility
    const optRes = await fetch(`${url}/`, { method: "OPTIONS" });
    expect(optRes.status).toBe(200);
    expect(optRes.headers.get("dav")).toBe("1, 2");
    expect(optRes.headers.get("ms-author-via")).toBe("DAV");
    expect(optRes.headers.get("allow")).toContain("LOCK");
    expect(optRes.headers.get("allow")).toContain("PROPFIND");

    // 2. Explorer Shield short-circuits metadata probes in memory with ZERO VFS calls
    const statCallsBefore = statSpy.mock.calls.length;
    const readdirCallsBefore = readdirSpy.mock.calls.length;

    const probes = [
      "/desktop.ini",
      "/home/viosca/Thumbs.db",
      "/home/viosca/autorun.inf",
      "/home/viosca/.DS_Store",
      "/home/viosca/._Molly.json"
    ];
    for (const p of probes) {
      expect(isOsProbeFilename(p.split("/").pop()!)).toBe(true);
      const res = await fetch(`${url}${p}`, { method: "PROPFIND", headers: { Depth: "0" } });
      expect(res.status).toBe(404);
      const getRes = await fetch(`${url}${p}`, { method: "GET" });
      expect(getRes.status).toBe(404);
    }
    expect(isFolderCoverProbeFilename("Folder.jpg")).toBe(true);
    expect(isOsProbeFilename("Folder.jpg")).toBe(true);
    expect(isOsProbeFilename("Folder.jpg", { allowFolderCover: true })).toBe(false);
    const putProbe = await fetch(`${url}/home/viosca/._Molly.json`, {
      method: "PUT",
      body: "junk"
    });
    expect(putProbe.status).toBe(403);
    expect(statSpy.mock.calls.length).toBe(statCallsBefore);
    expect(readdirSpy.mock.calls.length).toBe(readdirCallsBefore);
    const folderProbeRes = await fetch(`${url}/home/viosca/Folder.jpg`, { method: "GET" });
    expect(folderProbeRes.status).toBe(404);

    // 3. PROPFIND Depth: infinity rejected with 403 propfind-finite-depth
    const infRes = await fetch(`${url}/`, { method: "PROPFIND", headers: { Depth: "infinity" } });
    expect(infRes.status).toBe(403);
    expect(await infRes.text()).toContain("propfind-finite-depth");

    // 4. PROPFIND Depth: 1 on adventures projects verbatim titles with bijective Windows codec & dereferences active symlink
    const advListRes = await fetch(`${url}/home/viosca/adventures/`, {
      method: "PROPFIND",
      headers: { Depth: "1" }
    });
    expect(advListRes.status).toBe(207);
    const advXml = await advListRes.text();
    expect(advXml).toContain("<D:displayname>She Chose You？!</D:displayname>");
    expect(advXml).toContain("<D:displayname>active</D:displayname>");
    expect(advXml).toContain("<D:resourcetype><D:collection/></D:resourcetype>");
    expect(advXml).toContain(
      `<D:href>/home/viosca/adventures/${encodeURIComponent("She Chose You？!")}/</D:href>`
    );

    // 5. GET on collection returns 405 (Single-Kind OS Projection invariant)
    const dirGetRes = await fetch(
      `${url}/home/viosca/adventures/${encodeURIComponent("She Chose You？!")}/`
    );
    expect(dirGetRes.status).toBe(405);

    // 6. PROPFIND Depth: 1 inside adventure projects .txt and .json extensions (including resolved scripts.json size)
    const advChildrenRes = await fetch(`${url}/home/viosca/adventures/active/`, {
      method: "PROPFIND",
      headers: { Depth: "1" }
    });
    expect(advChildrenRes.status).toBe(207);
    const advChildrenXml = await advChildrenRes.text();
    expect(advChildrenXml).toContain("<D:displayname>memory.txt</D:displayname>");
    expect(advChildrenXml).toContain("<D:displayname>gameState.json</D:displayname>");
    expect(advChildrenXml).toContain("<D:displayname>scripts.json</D:displayname>");
    expect(advChildrenXml).not.toContain("<D:displayname>scripts.json</D:displayname><D:resourcetype><D:collection/>");

    // 7. Scenario scripts project as .js
    const scriptsRes = await fetch(`${url}/home/viosca/scenarios/Fantasy%20Core/scripts/`, {
      method: "PROPFIND",
      headers: { Depth: "1" }
    });
    expect(scriptsRes.status).toBe(207);
    const scriptsXml = await scriptsRes.text();
    expect(scriptsXml).toContain("<D:displayname>sharedLibrary.js</D:displayname>");
    expect(scriptsXml).toContain("<D:displayname>onInput.js</D:displayname>");

    // 8. StoryCards project as .json with encoded Windows names and dereferenced symlinks in pinned/ and by-type/
    const cardsRes = await fetch(`${url}/home/viosca/adventures/active/storyCards/`, {
      method: "PROPFIND",
      headers: { Depth: "1" }
    });
    expect(cardsRes.status).toBe(207);
    const cardsXml = await cardsRes.text();
    expect(cardsXml).toContain("<D:displayname>Molly.json</D:displayname>");
    expect(cardsXml).toContain("<D:displayname>Guard.json</D:displayname>");
    expect(cardsXml).toContain("<D:displayname>Guard__2.json</D:displayname>");
    expect(cardsXml).toContain("<D:displayname>Chapter 1： Wait？.json</D:displayname>");

    const pinnedRes = await fetch(`${url}/home/viosca/adventures/active/storyCards/pinned/`, {
      method: "PROPFIND",
      headers: { Depth: "1" }
    });
    expect(pinnedRes.status).toBe(207);
    expect(await pinnedRes.text()).toContain("<D:displayname>Molly.json</D:displayname>");

    // 9. GET and HEAD + Range support
    const getMolly = await fetch(`${url}/home/viosca/adventures/active/storyCards/Molly.json`);
    expect(getMolly.status).toBe(200);
    const mollyText = await getMolly.text();
    expect(parseStoryCardJson(mollyText).id).toBe("c1");

    const headMolly = await fetch(`${url}/home/viosca/adventures/active/storyCards/Molly.json`, {
      method: "HEAD"
    });
    expect(headMolly.status).toBe(200);
    expect(Number(headMolly.headers.get("content-length"))).toBe(Buffer.byteLength(mollyText, "utf8"));

    const rangeRes = await fetch(`${url}/home/viosca/adventures/active/memory.txt`, {
      headers: { Range: "bytes=0-6" }
    });
    expect(rangeRes.status).toBe(206);
    expect(await rangeRes.text()).toBe("You are");

    // 10. Local host JSON file does not double-append .json
    const localRes = await fetch(`${url}/local/`, { method: "PROPFIND", headers: { Depth: "1" } });
    expect(await localRes.text()).toContain("<D:displayname>notes.json</D:displayname>");
  });

  it("supports atomic MOVE (F2 rename + Overwrite: F safety) and in-memory safe-save buffer", async () => {
    const { vfs, calls, adventures, localDir } = createWebDavTestVfs();
    dirsToClean.push(localDir);

    const srv = createWebDavServer({ vfs, port: 0 });
    serversToClose.push(srv);
    const { url } = await srv.start();

    // 1. Safe-save temp patterns stay in staging buffer (zero GraphQL calls until MOVEd)
    expect(isTempSaveFilename(".Molly.json.tmp")).toBe(true);
    expect(isTempSaveFilename("Molly.json~")).toBe(true);
    expect(isTempSaveFilename(".Molly.json.swp")).toBe(true);
    expect(isTempSaveFilename("~$Molly.json")).toBe(true);

    // Warm directory cache so we can verify temp PUT triggers zero GraphQL calls
    const warmRes = await fetch(`${url}/home/viosca/adventures/active/storyCards/`, {
      method: "PROPFIND",
      headers: { Depth: "1" }
    });
    expect(warmRes.status).toBe(207);

    const callsBeforeTemp = calls.length;
    const putTmp = await fetch(
      `${url}/home/viosca/adventures/active/storyCards/.Molly.json.tmp`,
      {
        method: "PUT",
        body: JSON.stringify({
          id: "c1",
          title: "Molly",
          type: "Person",
          keys: "molly, safe-save",
          value: "Updated atomically via temp swap",
          isPinned: true
        })
      }
    );
    expect(putTmp.status).toBe(201);
    expect(calls.length).toBe(callsBeforeTemp); // Buffered in memory with zero GraphQL calls!

    const getTmp = await fetch(`${url}/home/viosca/adventures/active/storyCards/.Molly.json.tmp`);
    expect(getTmp.status).toBe(200);
    expect(await getTmp.text()).toContain("safe-save");

    // MOVE temp onto Molly.json commits as single UpdateStoryCard preserving id "c1"
    const moveCommit = await fetch(
      `${url}/home/viosca/adventures/active/storyCards/.Molly.json.tmp`,
      {
        method: "MOVE",
        headers: {
          Destination: `${url}/home/viosca/adventures/active/storyCards/Molly.json`,
          Overwrite: "T"
        }
      }
    );
    expect(moveCommit.status).toBe(204);
    expect(calls.some((c) => c.operationName === "CreateStoryCard")).toBe(false);
    expect(calls.some((c) => c.operationName === "DeleteStoryCard")).toBe(false);
    const mollyAfter = adventures.get("ADV-1").storyCards.find((c: any) => c.id === "c1");
    expect(mollyAfter.keys).toBe("molly, safe-save");

    // Temp file disappears after MOVE commit
    const afterTmp = await fetch(`${url}/home/viosca/adventures/active/storyCards/.Molly.json.tmp`);
    expect(afterTmp.status).toBe(404);

    // 2. Explorer F2 rename on Card decodes Windows characters and strips .json while preserving card.id
    const f2Card = await fetch(`${url}/home/viosca/adventures/active/storyCards/Molly.json`, {
      method: "MOVE",
      headers: {
        Destination: `${url}/home/viosca/adventures/active/storyCards/${encodeURIComponent(
          "Molly： Prime？.json"
        )}`,
        Overwrite: "F"
      }
    });
    expect(f2Card.status).toBe(201);
    expect(mollyAfter.title).toBe("Molly: Prime?");
    expect(mollyAfter.id).toBe("c1");

    // 3. Collision safety: Overwrite: F onto existing Guard.json returns 412 Precondition Failed
    const collideRes = await fetch(
      `${url}/home/viosca/adventures/active/storyCards/Guard__2.json`,
      {
        method: "MOVE",
        headers: {
          Destination: `${url}/home/viosca/adventures/active/storyCards/Guard.json`,
          Overwrite: "F"
        }
      }
    );
    expect(collideRes.status).toBe(412);

    // 4. Explorer F2 rename on Adventure container preserves shortId and decodes Windows chars
    const advUrl = `${url}/home/viosca/adventures/${encodeURIComponent("She Chose You？!")}`;
    const advRenamedUrl = `${url}/home/viosca/adventures/${encodeURIComponent(
      "She Chose You： Part 2？"
    )}`;
    const f2Adv = await fetch(advUrl, {
      method: "MOVE",
      headers: { Destination: advRenamedUrl, Overwrite: "F" }
    });
    expect(f2Adv.status).toBe(201);
    expect(adventures.get("ADV-1").title).toBe("She Chose You: Part 2?");

    // 5. Creating a new card via PUT /.../storyCards/Dragon.json strips .json from title
    const putNew = await fetch(
      `${url}/home/viosca/adventures/active/storyCards/Dragon.json`,
      {
        method: "PUT",
        body: JSON.stringify({
          title: "Dragon",
          type: "Creature",
          keys: "dragon",
          value: "Guardian of Ironridge."
        })
      }
    );
    expect(putNew.status).toBe(201);
    const createdDragon = adventures.get("ADV-1").storyCards.find((c: any) => c.title === "Dragon");
    expect(createdDragon).toBeTruthy();

    // 6. Real file moved to backup tilde name (Molly -> Molly~) stays in staging without deleting card
    const backupMove = await fetch(
      `${url}/home/viosca/adventures/active/storyCards/Dragon.json`,
      {
        method: "MOVE",
        headers: {
          Destination: `${url}/home/viosca/adventures/active/storyCards/Dragon.json~`,
          Overwrite: "T"
        }
      }
    );
    expect(backupMove.status).toBe(201);
    expect(adventures.get("ADV-1").storyCards.some((c: any) => c.id === createdDragon.id)).toBe(true);
    const delBackup = await fetch(
      `${url}/home/viosca/adventures/active/storyCards/Dragon.json~`,
      { method: "DELETE" }
    );
    expect(delBackup.status).toBe(204);
  });

  it("supports .fields/ view, --records-as=dirs, and --no-os-extensions", async () => {
    const { vfs, adventures, localDir } = createWebDavTestVfs();
    dirsToClean.push(localDir);

    // A. Default mode with .fields/ view
    const srvFiles = createWebDavServer({ vfs, port: 0, osExtensions: true, recordsAs: "files" });
    serversToClose.push(srvFiles);
    const { url: urlFiles } = await srvFiles.start();

    const fieldsProp = await fetch(
      `${urlFiles}/home/viosca/adventures/active/storyCards/.fields/`,
      { method: "PROPFIND", headers: { Depth: "1" } }
    );
    expect(fieldsProp.status).toBe(207);
    expect(await fieldsProp.text()).toContain("<D:displayname>Molly</D:displayname>");

    const keysFieldGet = await fetch(
      `${urlFiles}/home/viosca/adventures/active/storyCards/.fields/Molly/keys.txt`
    );
    expect(keysFieldGet.status).toBe(200);
    expect(await keysFieldGet.text()).toBe("molly, herbalist");

    const keysFieldPut = await fetch(
      `${urlFiles}/home/viosca/adventures/active/storyCards/.fields/Molly/keys.txt`,
      { method: "PUT", body: "molly, alchemy" }
    );
    expect(keysFieldPut.status).toBe(204);
    expect(adventures.get("ADV-1").storyCards.find((c: any) => c.id === "c1").keys).toBe(
      "molly, alchemy"
    );

    // B. --records-as=dirs + --no-os-extensions
    const srvDirs = createWebDavServer({ vfs, port: 0, osExtensions: false, recordsAs: "dirs" });
    serversToClose.push(srvDirs);
    const { url: urlDirs } = await srvDirs.start();

    const cardListDirs = await fetch(
      `${urlDirs}/home/viosca/adventures/active/storyCards/`,
      { method: "PROPFIND", headers: { Depth: "1" } }
    );
    expect(cardListDirs.status).toBe(207);
    const cardListXml = await cardListDirs.text();
    expect(cardListXml).toContain("<D:href>/home/viosca/adventures/active/storyCards/Molly/</D:href>");
    expect(cardListXml).not.toContain("Molly.json");

    const mollyRawKeys = await fetch(
      `${urlDirs}/home/viosca/adventures/active/storyCards/Molly/keys`
    );
    expect(mollyRawKeys.status).toBe(200);
    expect(await mollyRawKeys.text()).toBe("molly, alchemy");

    // Read-only card field (id) rejects PUT with 403
    const putIdRes = await fetch(
      `${urlDirs}/home/viosca/adventures/active/storyCards/Molly/id`,
      { method: "PUT", body: "hacked" }
    );
    expect(putIdRes.status).toBe(403);
  });

  it("supports COPY, DELETE (unpin vs soft-delete vs local recursive), MKCOL, LOCK/UNLOCK, PROPPATCH, and --read-only", async () => {
    const { vfs, adventures, localDir } = createWebDavTestVfs();
    dirsToClean.push(localDir);

    const srv = createWebDavServer({ vfs, port: 0 });
    serversToClose.push(srv);
    const { url } = await srv.start();

    // 1. MKCOL + PUT + COPY + DELETE on /local
    const mkcol = await fetch(`${url}/local/workspace`, { method: "MKCOL" });
    expect(mkcol.status).toBe(201);

    const putLocal = await fetch(`${url}/local/workspace/a.txt`, {
      method: "PUT",
      body: "hello world"
    });
    expect(putLocal.status).toBe(201);

    const copyLocal = await fetch(`${url}/local/workspace/a.txt`, {
      method: "COPY",
      headers: { Destination: `${url}/local/workspace/b.txt`, Overwrite: "F" }
    });
    expect(copyLocal.status).toBe(201);
    expect(fs.readFileSync(path.join(localDir, "workspace", "b.txt"), "utf8")).toBe("hello world");

    // 2. LOCK / UNLOCK & PROPPATCH
    const lockRes = await fetch(`${url}/local/workspace/b.txt`, {
      method: "LOCK",
      headers: { Depth: "0", Timeout: "Second-120" },
      body: '<D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype><D:owner><D:href>tester</D:href></D:owner></D:lockinfo>'
    });
    expect(lockRes.status).toBe(200);
    const lockToken = lockRes.headers.get("lock-token");
    expect(lockToken).toMatch(/^<opaquelocktoken:.+>$/);

    // Locked resource rejects PUT without token (423 Locked)
    const lockedPut = await fetch(`${url}/local/workspace/b.txt`, {
      method: "PUT",
      body: "blocked"
    });
    expect(lockedPut.status).toBe(423);

    // Matching If header allows PUT and PROPPATCH
    const unlockedPut = await fetch(`${url}/local/workspace/b.txt`, {
      method: "PUT",
      headers: { If: `(${lockToken})` },
      body: "allowed"
    });
    expect(unlockedPut.status).toBe(204);

    const proppatch = await fetch(`${url}/local/workspace/b.txt`, {
      method: "PROPPATCH",
      headers: { If: `(${lockToken})` },
      body: '<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><Z:Win32FileAttributes xmlns:Z="urn:schemas-microsoft-com:">00000020</Z:Win32FileAttributes></D:prop></D:set></D:propertyupdate>'
    });
    expect(proppatch.status).toBe(207);

    const unlockRes = await fetch(`${url}/local/workspace/b.txt`, {
      method: "UNLOCK",
      headers: { "Lock-Token": lockToken! }
    });
    expect(unlockRes.status).toBe(204);

    // Non-empty directory DELETE recursively removes /local/workspace
    const delDir = await fetch(`${url}/local/workspace`, { method: "DELETE" });
    expect(delDir.status).toBe(204);
    expect(fs.existsSync(path.join(localDir, "workspace"))).toBe(false);

    // 3. DELETE on pinned/Molly.json unpins without deleting StoryCard
    const unpinRes = await fetch(
      `${url}/home/viosca/adventures/active/storyCards/pinned/Molly.json`,
      { method: "DELETE" }
    );
    expect(unpinRes.status).toBe(204);
    const molly = adventures.get("ADV-1").storyCards.find((c: any) => c.id === "c1");
    expect(molly).toBeTruthy();
    expect(molly.isPinned).toBe(false);

    // 4. DELETE on Adventure container soft-deletes adventure without wiping StoryCards
    const delAdv = await fetch(
      `${url}/home/viosca/adventures/${encodeURIComponent("She Chose You？!")}`,
      { method: "DELETE" }
    );
    expect(delAdv.status).toBe(204);
    expect(adventures.get("ADV-1").deletedAt).toBeTruthy();
    expect(adventures.get("ADV-1").storyCards.length).toBeGreaterThan(0);

    // 5. Read-only mode blocks all writes
    const roSrv = createWebDavServer({ vfs, port: 0, readOnly: true });
    serversToClose.push(roSrv);
    const { url: roUrl } = await roSrv.start();
    const roPut = await fetch(`${roUrl}/local/blocked.txt`, { method: "PUT", body: "no" });
    expect(roPut.status).toBe(403);
    const roOpt = await fetch(`${roUrl}/`, { method: "OPTIONS" });
    expect(roOpt.headers.get("allow")).toBe("OPTIONS, PROPFIND, GET, HEAD");
  });

  it("supports --show-fields and --json-as=dirs traversal, MKCOL, PUT, and DELETE across j:* trees", async () => {
    const { vfs, adventures, localDir } = createWebDavTestVfs();
    dirsToClean.push(localDir);
    fs.writeFileSync(path.join(localDir, "notes.json"), JSON.stringify({ ok: true }) + "\n", "utf8");

    // 1. --show-fields advertises .fields/ in PROPFIND Depth: 1 only where j:* files exist
    const srvShowFields = createWebDavServer({ vfs, port: 0, showFields: true });
    serversToClose.push(srvShowFields);
    const { url: showFieldsUrl } = await srvShowFields.start();

    const rootProp = await fetch(`${showFieldsUrl}/`, {
      method: "PROPFIND",
      headers: { Depth: "1" }
    });
    expect(rootProp.status).toBe(207);
    expect(await rootProp.text()).not.toContain("<D:displayname>.fields</D:displayname>");

    const homeUserProp = await fetch(`${showFieldsUrl}/home/viosca/`, {
      method: "PROPFIND",
      headers: { Depth: "1" }
    });
    expect(homeUserProp.status).toBe(207);
    const homeUserXml = await homeUserProp.text();
    expect(homeUserXml).toContain("<D:displayname>profile.json</D:displayname>");
    expect(homeUserXml).toContain("<D:displayname>.fields</D:displayname>");

    // 2. --json-as=dirs projects all j:* files as collections (gameState, profile, /local/*.json)
    const srvJsonDirs = createWebDavServer({
      vfs,
      port: 0,
      osExtensions: true,
      jsonAs: "dirs"
    });
    serversToClose.push(srvJsonDirs);
    const { url: jsonDirsUrl } = await srvJsonDirs.start();

    const advProp = await fetch(`${jsonDirsUrl}/home/viosca/adventures/active/`, {
      method: "PROPFIND",
      headers: { Depth: "1" }
    });
    expect(advProp.status).toBe(207);
    const advPropXml = await advProp.text();
    expect(advPropXml).toContain(
      "<D:href>/home/viosca/adventures/active/gameState/</D:href>"
    );
    expect(advPropXml).not.toContain("gameState.json");

    const moodGet = await fetch(`${jsonDirsUrl}/home/viosca/adventures/active/gameState/mood.txt`);
    expect(moodGet.status).toBe(200);
    expect(await moodGet.text()).toBe("tense");

    // PUT new numeric leaf strips .txt and coerces number
    const manaPut = await fetch(`${jsonDirsUrl}/home/viosca/adventures/active/gameState/mana.txt`, {
      method: "PUT",
      body: "42"
    });
    expect(manaPut.status).toBe(201);
    expect(adventures.get("ADV-1").gameState.mana).toBe(42);

    // MKCOL creates nested JSON object, PUT writes nested leaf, DELETE unlinks nested object
    const nestedMkcol = await fetch(
      `${jsonDirsUrl}/home/viosca/adventures/active/gameState/nested`,
      { method: "MKCOL" }
    );
    expect(nestedMkcol.status).toBe(201);
    expect(adventures.get("ADV-1").gameState.nested).toEqual({});

    const flagPut = await fetch(
      `${jsonDirsUrl}/home/viosca/adventures/active/gameState/nested/flag.txt`,
      { method: "PUT", body: "true" }
    );
    expect(flagPut.status).toBe(201);
    expect(adventures.get("ADV-1").gameState.nested.flag).toBe(true);

    const nestedDel = await fetch(
      `${jsonDirsUrl}/home/viosca/adventures/active/gameState/nested`,
      { method: "DELETE" }
    );
    expect(nestedDel.status).toBe(204);
    expect("nested" in adventures.get("ADV-1").gameState).toBe(false);

    // Local JSON file /local/notes.json projects as collection /local/notes.json/
    const localProp = await fetch(`${jsonDirsUrl}/local/`, {
      method: "PROPFIND",
      headers: { Depth: "1" }
    });
    expect(localProp.status).toBe(207);
    expect(await localProp.text()).toContain("<D:href>/local/notes.json/</D:href>");

    const localLeafGet = await fetch(`${jsonDirsUrl}/local/notes.json/ok.txt`);
    expect(localLeafGet.status).toBe(200);
    expect(await localLeafGet.text()).toBe("true");
  });

  it("expands generic metadata.kind === 'record' files under recordsAs: 'dirs' on non-AID paths", async () => {
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    const recordJson = JSON.stringify({ title: "Quantum", summary: "Physics" }, null, 2) + "\n";
    vfs.mount("/", {
      id: "generic-records",
      name: "Generic Records Driver",
      capabilities: { readOnly: true },
      async stat(p) {
        if (p === "/" || p === "/items") {
          return { type: "directory", size: 0, mtime: new Date(0), modeTag: "d:dir" };
        }
        if (p === "/items/Quantum") {
          return {
            type: "file",
            size: recordJson.length,
            mtime: new Date(0),
            modeTag: "j:ro",
            metadata: { kind: "record" }
          };
        }
        throw VFSError.enoent(p);
      },
      async lstat(p) {
        return this.stat(p);
      },
      async readdir(p) {
        if (p === "/") return [{ name: "items", type: "directory", size: 0, modeTag: "d:dir" }];
        if (p === "/items") {
          return [
            {
              name: "Quantum",
              type: "file",
              size: recordJson.length,
              mtime: new Date(0),
              modeTag: "j:ro",
              metadata: { kind: "record" }
            }
          ];
        }
        throw VFSError.enotdir(p);
      },
      async readFile(p) {
        if (p === "/items/Quantum") return recordJson;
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
    });

    const srv = createWebDavServer({ vfs, port: 0, osExtensions: false, recordsAs: "dirs" });
    serversToClose.push(srv);
    const { url } = await srv.start();

    const prop = await fetch(`${url}/items/`, { method: "PROPFIND", headers: { Depth: "1" } });
    expect(prop.status).toBe(207);
    expect(await prop.text()).toContain("<D:href>/items/Quantum/</D:href>");

    const fieldGet = await fetch(`${url}/items/Quantum/summary`);
    expect(fieldGet.status).toBe(200);
    expect(await fieldGet.text()).toBe("Physics");
  });

  it("projects MediaWiki pages, sections (.wiki), html (.html), wikidata (.json), and /pages/active over WebDAV", async () => {
    const client = new MediaWikiClient({
      site: "wikipedia",
      disableRateLimiting: true,
      fetchImpl: async (input) => {
        const u = new URL(String(input));
        const action = u.searchParams.get("action");
        const meta = u.searchParams.get("meta");
        const prop = u.searchParams.get("prop");

        if (u.hostname === "www.wikidata.org" && action === "wbgetentities") {
          const props = u.searchParams.get("props") ?? "";
          if (props === "labels") {
            return new Response(
              JSON.stringify({
                entities: {
                  P31: { id: "P31", labels: { en: { language: "en", value: "instance of" } } },
                  Q5: { id: "Q5", labels: { en: { language: "en", value: "human" } } }
                }
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              entities: {
                Q7251: {
                  id: "Q7251",
                  type: "item",
                  modified: "2026-11-25T12:00:00Z",
                  labels: { en: { language: "en", value: "Alan Turing" } },
                  descriptions: { en: { language: "en", value: "English mathematician" } },
                  claims: {
                    P31: [
                      {
                        id: "Q7251$1",
                        type: "statement",
                        rank: "normal",
                        mainsnak: {
                          snaktype: "value",
                          property: "P31",
                          datatype: "wikibase-item",
                          datavalue: { type: "wikibase-entityid", value: { id: "Q5" } }
                        }
                      }
                    ]
                  },
                  sitelinks: { enwiki: { site: "enwiki", title: "Alan Turing" } }
                }
              }
            }),
            { status: 200 }
          );
        }

        if (meta === "siteinfo") {
          return new Response(
            JSON.stringify({
              query: {
                general: { sitename: "Wikipedia", dbname: "enwiki", lang: "en", articlepath: "/wiki/$1" },
                namespaces: {
                  "0": { id: 0, name: "", content: true, subpages: false },
                  "1": { id: 1, name: "Talk", canonical: "Talk", content: false, subpages: true },
                  "14": { id: 14, name: "Category", canonical: "Category", content: false, subpages: false }
                }
              }
            }),
            { status: 200 }
          );
        }

        if (action === "query" && u.searchParams.get("titles") === "Alan Turing") {
          if (prop === "revisions") {
            return new Response(
              JSON.stringify({
                query: {
                  pages: [
                    {
                      pageid: 1208,
                      ns: 0,
                      title: "Alan Turing",
                      revisions: [
                        {
                          revid: 1258491022,
                          timestamp: "2026-11-20T10:00:00Z",
                          content: "'''Alan Turing''' was a pioneer.\n== Early life and education ==\nBorn in Maida Vale."
                        }
                      ]
                    }
                  ]
                }
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              query: {
                pages: [
                  {
                    pageid: 1208,
                    ns: 0,
                    title: "Alan Turing",
                    length: 1200,
                    touched: "2026-11-20T10:00:00Z",
                    lastrevid: 1258491022,
                    extract: "Alan Turing was an English mathematician.",
                    pageprops: { wikibase_item: "Q7251" },
                    categories: [{ ns: 14, title: "Category:Cryptographers" }]
                  }
                ]
              }
            }),
            { status: 200 }
          );
        }

        if (action === "parse") {
          if (prop === "wikitext") {
            const sec = Number(u.searchParams.get("section"));
            const wt =
              sec === 0
                ? "'''Alan Turing''' was a pioneer."
                : "== Early life and education ==\nBorn in Maida Vale.";
            return new Response(JSON.stringify({ parse: { wikitext: wt } }), { status: 200 });
          }
          if (prop === "text") {
            return new Response(
              JSON.stringify({ parse: { text: "<p><b>Alan Turing</b> was a pioneer.</p>" } }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              parse: {
                pageid: 1208,
                title: "Alan Turing",
                sections: [
                  {
                    index: "1",
                    line: "Early life and education",
                    anchor: "Early_life_and_education",
                    number: "1",
                    level: "2"
                  }
                ],
                links: [{ ns: 0, title: "Bletchley Park", exists: true }],
                templates: []
              }
            }),
            { status: 200 }
          );
        }

        return new Response(JSON.stringify({}), { status: 200 });
      }
    });

    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", new MediaWikiDriver({ client, activePage: "Alan Turing" }));
    const srv = createWebDavServer({ vfs, port: 0 });
    serversToClose.push(srv);
    const { url } = await srv.start();

    // 1. Cold autofs GET /wikidata/Q7251.json before visiting Q7251
    const coldWd = await fetch(`${url}/wikidata/Q7251.json`);
    expect(coldWd.status).toBe(200);
    expect(coldWd.headers.get("content-type")).toContain("application/json");
    expect(await coldWd.json()).toMatchObject({ id: "Q7251", label: "Alan Turing" });

    // 2. /pages/active/ symlink dereferences to /pages/Alan Turing/
    const activeProp = await fetch(`${url}/pages/active/`, {
      method: "PROPFIND",
      headers: { Depth: "1" }
    });
    expect(activeProp.status).toBe(207);
    const activeXml = await activeProp.text();
    expect(activeXml).toContain("summary.md");
    expect(activeXml).toContain("source.wiki");
    expect(activeXml).toContain("html.html");
    expect(activeXml).toContain("wikidata.json");
    expect(activeXml).toContain("sections/");

    // 3. GET summary.md, source.wiki, html.html, HEAD html.html
    const sumGet = await fetch(`${url}/pages/Alan%20Turing/summary.md`);
    expect(sumGet.status).toBe(200);
    expect(sumGet.headers.get("content-type")).toContain("text/markdown");
    expect((await sumGet.text()).trim()).toBe("Alan Turing was an English mathematician.");

    const srcGet = await fetch(`${url}/pages/Alan%20Turing/source.wiki`);
    expect(srcGet.status).toBe(200);
    expect(await srcGet.text()).toContain("'''Alan Turing''' was a pioneer.");

    const htmlHead = await fetch(`${url}/pages/Alan%20Turing/html.html`, { method: "HEAD" });
    expect(htmlHead.status).toBe(200);
    expect(htmlHead.headers.get("content-type")).toContain("text/html");
    expect(Number(htmlHead.headers.get("content-length"))).toBeGreaterThan(10);

    const htmlGet = await fetch(`${url}/pages/Alan%20Turing/html.html`);
    expect(htmlGet.status).toBe(200);
    expect((await htmlGet.text()).trim()).toBe("<p><b>Alan Turing</b> was a pioneer.</p>");

    // 4. PROPFIND sections/ does not emit 0-byte contentlength for deferred sections, and GET reads full wikitext
    const secProp = await fetch(`${url}/pages/Alan%20Turing/sections/`, {
      method: "PROPFIND",
      headers: { Depth: "1" }
    });
    expect(secProp.status).toBe(207);
    const secXml = await secProp.text();
    expect(secXml).toContain("00%20Lead.wiki");
    expect(secXml).toContain("01%20Early%20life%20and%20education.wiki");
    expect(secXml).not.toContain("<D:getcontentlength>0</D:getcontentlength>");

    const secGet = await fetch(
      `${url}/pages/Alan%20Turing/sections/01%20Early%20life%20and%20education.wiki`
    );
    expect(secGet.status).toBe(200);
    expect((await secGet.text()).trim()).toBe("== Early life and education ==\nBorn in Maida Vale.");
  });

  it("does not append charset=utf-8 to binary or image/* content types in inferContentType", () => {
    expect(
      inferContentType("file.png", false, {
        type: "file",
        size: 128,
        mtime: new Date(),
        metadata: { mimeType: "image/png", extension: "png", binary: true }
      })
    ).toBe("image/png");

    expect(
      inferContentType("blob", false, {
        type: "file",
        size: 128,
        mtime: new Date(),
        metadata: { binary: true }
      })
    ).toBe("application/octet-stream");

    expect(
      inferContentType("summary.md", false, {
        type: "file",
        size: 64,
        mtime: new Date(),
        metadata: { mimeType: "text/markdown" }
      })
    ).toBe("text/markdown; charset=utf-8");
  });

  it("resolves non-zero getcontentlength in PROPFIND and HEAD for binary files whose readdir entry reports size 0", async () => {
    const imgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02, 0x03, 0x04]);
    const mockVfs = {
      async stat(p: string) {
        if (p === "/" || p === "/images") {
          return { type: "directory", size: 0, mtime: new Date("2026-12-01T00:00:00Z"), modeTag: "d:dir" };
        }
        if (p === "/images/Sunset") {
          return { type: "directory", size: 0, mtime: new Date("2026-12-01T00:00:00Z"), modeTag: "j:rw" };
        }
        if (p === "/images/Sunset/file") {
          return {
            type: "file",
            size: imgBytes.byteLength,
            mtime: new Date("2026-12-01T00:00:00Z"),
            modeTag: "f:ro",
            metadata: { extension: "jpg", mimeType: "image/jpeg", binary: true }
          };
        }
        throw new Error(`Unexpected stat: ${p}`);
      },
      async lstat(p: string) {
        return this.stat(p);
      },
      async readdir(p: string) {
        if (p === "/") {
          return [{ name: "images", type: "directory", size: 0, mtime: new Date("2026-12-01T00:00:00Z"), modeTag: "d:dir" }];
        }
        if (p === "/images") {
          return [{ name: "Sunset", type: "directory", size: 0, mtime: new Date("2026-12-01T00:00:00Z"), modeTag: "j:rw" }];
        }
        if (p === "/images/Sunset") {
          return [
            {
              name: "file",
              type: "file",
              size: 0,
              mtime: new Date("2026-12-01T00:00:00Z"),
              modeTag: "f:ro",
              metadata: { extension: "jpg", mimeType: "image/jpeg", binary: true }
            }
          ];
        }
        return [];
      },
      async readFile(p: string) {
        if (p === "/images/Sunset/file") return imgBytes;
        throw new Error(`Unexpected readFile: ${p}`);
      },
      async writeFile() {},
      async mkdir() {},
      async unlink() {},
      async rmdir() {},
      async rename() {},
      async readlink() { return ""; },
      async symlink() {}
    } as any;

    const srv = createWebDavServer({ vfs: mockVfs, port: 0, osExtensions: true });
    serversToClose.push(srv);
    const { url } = await srv.start();

    const propRes = await fetch(`${url}/images/Sunset/`, {
      method: "PROPFIND",
      headers: { Depth: "1" }
    });
    expect(propRes.status).toBe(207);
    const xml = await propRes.text();
    expect(xml).toContain("file.jpg");
    expect(xml).toContain(`<D:getcontentlength>${imgBytes.byteLength}</D:getcontentlength>`);

    const headRes = await fetch(`${url}/images/Sunset/file.jpg`, { method: "HEAD" });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-type")).toBe("image/jpeg");
    expect(headRes.headers.get("content-length")).toBe(String(imgBytes.byteLength));

    const getRes = await fetch(`${url}/images/Sunset/file.jpg`);
    expect(getRes.status).toBe(200);
    const body = new Uint8Array(await getRes.arrayBuffer());
    expect(Array.from(body)).toEqual(Array.from(imgBytes));
  });

  it("allows folder.jpg in directories that expose it without renaming .png covers to folder.jpg.png", async () => {
    const pngCover = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const statCalls: string[] = [];
    const mockVfs = {
      async stat(p: string) {
        statCalls.push(p);
        if (p === "/") {
          return {
            type: "directory",
            size: 0,
            mtime: new Date("2026-12-01T00:00:00Z"),
            modeTag: "d:dir",
            metadata: { folderCover: false }
          };
        }
        if (p === "/CoverScen") {
          return {
            type: "directory",
            size: 0,
            mtime: new Date("2026-12-01T00:00:00Z"),
            modeTag: "j:prv",
            metadata: { folderCover: true }
          };
        }
        if (p === "/PlainScen") {
          return {
            type: "directory",
            size: 0,
            mtime: new Date("2026-12-01T00:00:00Z"),
            modeTag: "j:prv",
            metadata: { folderCover: false }
          };
        }
        if (p === "/CoverScen/folder.jpg") {
          return {
            type: "file",
            size: pngCover.byteLength,
            mtime: new Date("2026-12-01T00:00:00Z"),
            modeTag: "f:ro",
            metadata: { extension: "jpg", mimeType: "image/png", binary: true }
          };
        }
        throw new Error(`Unexpected stat: ${p}`);
      },
      async lstat(p: string) {
        return this.stat(p);
      },
      async readdir(p: string) {
        if (p === "/") {
          return [
            {
              name: "CoverScen",
              type: "directory",
              size: 0,
              mtime: new Date("2026-12-01T00:00:00Z"),
              modeTag: "j:prv",
              metadata: { folderCover: true }
            },
            {
              name: "PlainScen",
              type: "directory",
              size: 0,
              mtime: new Date("2026-12-01T00:00:00Z"),
              modeTag: "j:prv",
              metadata: { folderCover: false }
            }
          ];
        }
        if (p === "/CoverScen") {
          return [
            {
              name: "folder.jpg",
              type: "file",
              size: pngCover.byteLength,
              mtime: new Date("2026-12-01T00:00:00Z"),
              modeTag: "f:ro",
              metadata: { extension: "jpg", mimeType: "image/png", binary: true }
            }
          ];
        }
        return [];
      },
      async readFile(p: string) {
        if (p === "/CoverScen/folder.jpg") return pngCover;
        throw new Error(`Unexpected readFile: ${p}`);
      },
      async writeFile() {},
      async mkdir() {},
      async unlink() {},
      async rmdir() {},
      async rename() {},
      async readlink() { return ""; },
      async symlink() {}
    } as any;

    const srv = createWebDavServer({ vfs: mockVfs, port: 0, osExtensions: true });
    serversToClose.push(srv);
    const { url } = await srv.start();

    const propRes = await fetch(`${url}/CoverScen/`, { method: "PROPFIND", headers: { Depth: "1" } });
    expect(propRes.status).toBe(207);
    const xml = await propRes.text();
    expect(xml).toContain("<D:displayname>folder.jpg</D:displayname>");
    expect(xml).not.toContain("folder.jpg.png");

    const getRes = await fetch(`${url}/CoverScen/folder.jpg`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await getRes.arrayBuffer())).toEqual(pngCover);

    const plainRes = await fetch(`${url}/PlainScen/folder.jpg`);
    expect(plainRes.status).toBe(404);
    expect(statCalls).not.toContain("/PlainScen/folder.jpg");
  });
});
