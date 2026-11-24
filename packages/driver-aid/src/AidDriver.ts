import {
  VFSError,
  dirname,
  joinPath,
  normalizePath,
  splitPath,
  type DriverCapabilities,
  type GraphQLTransport,
  type SchemanixDriver,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";
import { serializeStoryCardYaml } from "./index.js";
import {
  GET_ADVENTURE_QUERY,
  GET_ADVENTURE_SCRIPTS_QUERY,
  GET_SCENARIO_QUERY,
  SEARCH_CONTENT_QUERY,
  USER_QUERY
} from "./queries.js";
import {
  buildCardFileMap,
  extractShortIdFromSegment,
  formatEntityDirName,
  sanitizeSegment,
  type AidStoryCardLike
} from "./slug.js";

export interface AidDriverOptions {
  transport: GraphQLTransport;
  endpoint?: string;
  activeAdventureShortId?: string;
  allowPublish?: boolean;
  cacheTtlMs?: number;
  searchLimit?: number;
  now?: () => number;
}

export interface AidUserRecord {
  id: string;
  publicId?: string | null;
  username?: string | null;
  email?: string | null;
  firebaseUid?: string | null;
  createdAt?: string | null;
  publishedCreationsCount?: number | null;
  settings?: Record<string, unknown> | null;
  continueAdventure?: {
    shortId: string;
    title?: string | null;
  } | null;
}

export interface AidSearchItem {
  id: string;
  shortId: string;
  title?: string | null;
  description?: string | null;
  contentType?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  editedAt?: string | null;
  deletedAt?: string | null;
  published?: boolean | null;
  tags?: string[] | null;
  actionCount?: number | null;
}

export interface AidAdventureAction {
  id?: string | null;
  type?: string | null;
  text?: string | null;
}

export interface AidAdventureDetail {
  id: string;
  publicId?: string | null;
  shortId: string;
  scenarioId?: string | null;
  title?: string | null;
  description?: string | null;
  createdAt?: string | null;
  editedAt?: string | null;
  deletedAt?: string | null;
  tags?: string[] | null;
  actionCount?: number | null;
  gameState?: Record<string, unknown> | null;
  memory?: string | null;
  authorsNote?: string | null;
  instructions?: string | null;
  thirdPerson?: boolean | null;
  storyCardCount?: number | null;
  storyCards?: AidStoryCardLike[] | null;
  actionWindow?: AidAdventureAction[] | null;
}

export interface AidAdventureScript {
  id: string;
  shortId: string;
  title?: string | null;
  enabled?: boolean | null;
  builtIn?: boolean | null;
}

export interface AidScenarioState {
  prompt?: string | null;
  plotEssentials?: string | null;
  authorsNote?: string | null;
  instructions?: string | null;
  storySummary?: string | null;
  storyCards?: AidStoryCardLike[] | null;
  scripts?: {
    sharedLibrary?: string | null;
    onInput?: string | null;
    onModelContext?: string | null;
    onOutput?: string | null;
  } | null;
}

export interface AidScenarioDetail {
  id: string;
  shortId: string;
  title?: string | null;
  description?: string | null;
  published?: boolean | null;
  isPublishedSnapshot?: boolean | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  deletedAt?: string | null;
  tags?: string[] | null;
  state?: AidScenarioState | null;
}

interface TimedEntry<T> {
  value: T;
  expiresAt: number;
}

type VirtualNode =
  | { kind: "dir"; entries: VFSDirEntry[]; mtime?: Date; entityId?: string }
  | { kind: "file"; content: string; mtime?: Date; entityId?: string }
  | { kind: "symlink"; target: string; mtime?: Date; entityId?: string };

const textEncoder = new TextEncoder();

function byteLength(text: string): number {
  return textEncoder.encode(text).length;
}

function parseDate(value?: string | null): Date {
  if (!value) return new Date(0);
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? new Date(0) : d;
}

function toJsonText(value: unknown): string {
  return JSON.stringify(value ?? {}, null, 2) + "\n";
}

function assertSafeQuery(query: string, allowPublish: boolean): void {
  if (query.includes("publishScenario") && !allowPublish) {
    throw new Error(
      "[AidDriver] SAFETY GUARD: Execution of 'publishScenario' was blocked. " +
        "Scenario edits default to unpublished draft state (viewPublished: false)."
    );
  }
}

/**
 * Read-only (Session 1) AI Dungeon GraphQL Schema Driver for Schemanix.
 */
export class AidDriver implements SchemanixDriver {
  readonly id = "aid";
  readonly name = "AI Dungeon GraphQL Driver";
  readonly capabilities: DriverCapabilities = {
    readOnly: true,
    supportsRename: false,
    supportsSymlinks: true,
    supportsMkdir: false,
    maxRequestsPerSecond: 5
  };

  private readonly transport: GraphQLTransport;
  private readonly activeAdventureShortId?: string;
  private readonly allowPublish: boolean;
  private readonly cacheTtlMs: number;
  private readonly searchLimit: number;
  private readonly now: () => number;

  private userCache?: TimedEntry<AidUserRecord | null>;
  private adventuresCache?: TimedEntry<AidSearchItem[]>;
  private scenariosCache?: TimedEntry<AidSearchItem[]>;
  private readonly adventureDetailCache = new Map<string, TimedEntry<AidAdventureDetail | null>>();
  private readonly adventureScriptsCache = new Map<string, TimedEntry<AidAdventureScript[]>>();
  private readonly scenarioDetailCache = new Map<string, TimedEntry<AidScenarioDetail | null>>();

  constructor(options: AidDriverOptions) {
    this.transport = options.transport;
    this.activeAdventureShortId = options.activeAdventureShortId;
    this.allowPublish = options.allowPublish ?? false;
    this.cacheTtlMs = Math.max(0, options.cacheTtlMs ?? 30_000);
    this.searchLimit = Math.max(1, options.searchLimit ?? 100);
    this.now = options.now ?? (() => Date.now());
  }

  private getCached<T>(entry: TimedEntry<T> | undefined): T | undefined {
    if (!entry) return undefined;
    if (this.now() >= entry.expiresAt) return undefined;
    return entry.value;
  }

  private makeTimed<T>(value: T): TimedEntry<T> {
    return {
      value,
      expiresAt: this.now() + this.cacheTtlMs
    };
  }

  private async gql<T>(
    operationName: string,
    query: string,
    variables: Record<string, unknown> = {},
    signal?: AbortSignal
  ): Promise<T> {
    assertSafeQuery(query, this.allowPublish);
    return this.transport.request<T>(operationName, query, variables, signal);
  }

  private async getUser(signal?: AbortSignal): Promise<AidUserRecord | null> {
    const hit = this.getCached(this.userCache);
    if (hit !== undefined) return hit;
    const data = await this.gql<{ user?: AidUserRecord | null }>(
      "UserContextGetUser",
      USER_QUERY,
      {},
      signal
    );
    const user = data.user ?? null;
    this.userCache = this.makeTimed(user);
    return user;
  }

  private async listCatalog(
    contentType: "adventure" | "scenario",
    signal?: AbortSignal
  ): Promise<AidSearchItem[]> {
    const cache = contentType === "adventure" ? this.adventuresCache : this.scenariosCache;
    const hit = this.getCached(cache);
    if (hit !== undefined) return hit;

    const data = await this.gql<{ search?: { items?: AidSearchItem[] | null } | null }>(
      "SearchMyContent",
      SEARCH_CONTENT_QUERY,
      {
        input: {
          isCurrentUser: true,
          contentType,
          limit: this.searchLimit,
          offset: 0
        }
      },
      signal
    );

    const items = (data.search?.items ?? []).filter((item): item is AidSearchItem => Boolean(item?.shortId));
    const timed = this.makeTimed(items);
    if (contentType === "adventure") {
      this.adventuresCache = timed;
    } else {
      this.scenariosCache = timed;
    }
    return items;
  }

  private async getAdventure(shortId: string, signal?: AbortSignal): Promise<AidAdventureDetail | null> {
    const hit = this.getCached(this.adventureDetailCache.get(shortId));
    if (hit !== undefined) return hit;

    const data = await this.gql<{ adventure?: AidAdventureDetail | null }>(
      "GetGameplayAdventure",
      GET_ADVENTURE_QUERY,
      { shortId },
      signal
    );
    const adv = data.adventure ?? null;
    this.adventureDetailCache.set(shortId, this.makeTimed(adv));
    return adv;
  }

  private async getAdventureScripts(
    adventureShortId: string,
    signal?: AbortSignal
  ): Promise<AidAdventureScript[]> {
    const hit = this.getCached(this.adventureScriptsCache.get(adventureShortId));
    if (hit !== undefined) return hit;

    const data = await this.gql<{ adventureScripts?: AidAdventureScript[] | null }>(
      "GetAdventureScripts",
      GET_ADVENTURE_SCRIPTS_QUERY,
      { adventureShortId },
      signal
    );
    const scripts = data.adventureScripts ?? [];
    this.adventureScriptsCache.set(adventureShortId, this.makeTimed(scripts));
    return scripts;
  }

  private async getScenario(shortId: string, signal?: AbortSignal): Promise<AidScenarioDetail | null> {
    const hit = this.getCached(this.scenarioDetailCache.get(shortId));
    if (hit !== undefined) return hit;

    // Default to draft state (viewPublished: false) per Golden Rule 7
    const data = await this.gql<{ scenario?: AidScenarioDetail | null }>(
      "GetScenarioDetails",
      GET_SCENARIO_QUERY,
      { shortId, viewPublished: false },
      signal
    );
    const scn = data.scenario ?? null;
    this.scenarioDetailCache.set(shortId, this.makeTimed(scn));
    return scn;
  }

  private async resolveActiveAdventureDir(signal?: AbortSignal): Promise<string | null> {
    const items = await this.listCatalog("adventure", signal);
    const liveItems = items.filter((item) => !item.deletedAt);

    let targetShortId = this.activeAdventureShortId;
    if (!targetShortId) {
      try {
        const user = await this.getUser(signal);
        targetShortId = user?.continueAdventure?.shortId ?? undefined;
      } catch {
        // Fallback cleanly to catalog if user query is unavailable
      }
    }
    if (!targetShortId && liveItems.length > 0) {
      targetShortId = liveItems[0].shortId;
    }
    if (!targetShortId) return null;

    const match = items.find((item) => item.shortId === targetShortId);
    if (match) {
      return `/adventures/${formatEntityDirName(match.title, match.shortId)}`;
    }

    const detail = await this.getAdventure(targetShortId, signal);
    if (!detail) return null;
    return `/adventures/${formatEntityDirName(detail.title, detail.shortId)}`;
  }

  private buildTagIndex(items: ReadonlyArray<AidSearchItem>): Map<string, AidSearchItem[]> {
    const byTag = new Map<string, AidSearchItem[]>();
    for (const item of items) {
      if (item.deletedAt) continue;
      for (const rawTag of item.tags ?? []) {
        const tag = sanitizeSegment(rawTag, "");
        if (!tag) continue;
        const list = byTag.get(tag) ?? [];
        list.push(item);
        byTag.set(tag, list);
      }
    }
    return byTag;
  }

  private resolveCardsNode(
    cards: ReadonlyArray<AidStoryCardLike>,
    subSegments: string[],
    fullPath: string,
    defaultMtime: Date
  ): VirtualNode {
    const cardEntries = buildCardFileMap(cards);

    if (subSegments.length === 0) {
      const entries: VFSDirEntry[] = [
        { name: "by-type", type: "directory", size: 0, mtime: defaultMtime },
        { name: "pinned", type: "directory", size: 0, mtime: defaultMtime }
      ];
      for (const item of cardEntries) {
        const yamlText = serializeStoryCardYaml({
          id: item.card.id,
          title: item.card.title ?? "",
          type: item.card.type ?? "Custom",
          keys: item.card.keys ?? "",
          value: item.card.value ?? "",
          description: item.card.description ?? undefined,
          isPinned: Boolean(item.card.isPinned),
          useForCharacterCreation: item.card.useForCharacterCreation ?? undefined
        });
        entries.push({
          name: item.fileName,
          type: "file",
          size: byteLength(yamlText),
          mtime: parseDate(item.card.updatedAt ?? undefined),
          entityId: String(item.card.id)
        });
      }
      return { kind: "dir", entries, mtime: defaultMtime };
    }

    const head = subSegments[0];

    if (head === "pinned") {
      const pinned = cardEntries.filter((c) => Boolean(c.card.isPinned));
      if (subSegments.length === 1) {
        return {
          kind: "dir",
          mtime: defaultMtime,
          entries: pinned.map((item) => ({
            name: item.fileName,
            type: "symlink",
            target: `../${item.fileName}`,
            entityId: String(item.card.id)
          }))
        };
      }
      if (subSegments.length === 2) {
        const match = pinned.find((item) => item.fileName === subSegments[1]);
        if (!match) throw VFSError.enoent(fullPath);
        return {
          kind: "symlink",
          target: `../${match.fileName}`,
          mtime: parseDate(match.card.updatedAt ?? undefined),
          entityId: String(match.card.id)
        };
      }
      throw VFSError.enoent(fullPath);
    }

    if (head === "by-type") {
      const byType = new Map<string, typeof cardEntries>();
      for (const item of cardEntries) {
        const typeName = sanitizeSegment(item.card.type ?? "Custom", "Custom");
        const bucket = byType.get(typeName) ?? [];
        bucket.push(item);
        byType.set(typeName, bucket);
      }

      if (subSegments.length === 1) {
        return {
          kind: "dir",
          mtime: defaultMtime,
          entries: Array.from(byType.keys())
            .sort()
            .map((typeName) => ({ name: typeName, type: "directory", size: 0, mtime: defaultMtime }))
        };
      }

      const bucket = byType.get(subSegments[1]);
      if (!bucket) throw VFSError.enoent(fullPath);

      if (subSegments.length === 2) {
        return {
          kind: "dir",
          mtime: defaultMtime,
          entries: bucket.map((item) => ({
            name: item.fileName,
            type: "symlink",
            target: `../../${item.fileName}`,
            entityId: String(item.card.id)
          }))
        };
      }

      if (subSegments.length === 3) {
        const match = bucket.find((item) => item.fileName === subSegments[2]);
        if (!match) throw VFSError.enoent(fullPath);
        return {
          kind: "symlink",
          target: `../../${match.fileName}`,
          mtime: parseDate(match.card.updatedAt ?? undefined),
          entityId: String(match.card.id)
        };
      }

      throw VFSError.enoent(fullPath);
    }

    if (subSegments.length === 1) {
      const match = cardEntries.find((item) => item.fileName === head);
      if (!match) throw VFSError.enoent(fullPath);
      const yamlText = serializeStoryCardYaml({
        id: match.card.id,
        title: match.card.title ?? "",
        type: match.card.type ?? "Custom",
        keys: match.card.keys ?? "",
        value: match.card.value ?? "",
        description: match.card.description ?? undefined,
        isPinned: Boolean(match.card.isPinned),
        useForCharacterCreation: match.card.useForCharacterCreation ?? undefined
      });
      return {
        kind: "file",
        content: yamlText,
        mtime: parseDate(match.card.updatedAt ?? undefined),
        entityId: String(match.card.id)
      };
    }

    throw VFSError.enoent(fullPath);
  }

  private async resolveAdventureSubtree(
    advKey: string,
    subSegments: string[],
    fullPath: string,
    signal?: AbortSignal
  ): Promise<VirtualNode> {
    const items = await this.listCatalog("adventure", signal);
    const bySlug = items.find((it) => formatEntityDirName(it.title, it.shortId) === advKey);
    const shortId = bySlug?.shortId ?? extractShortIdFromSegment(advKey);
    const adv = await this.getAdventure(shortId, signal);
    if (!adv) {
      throw VFSError.enoent(fullPath);
    }

    const mtime = parseDate(adv.editedAt ?? adv.createdAt);

    if (subSegments.length === 0) {
      const historyText = this.formatActionHistory(adv.actionWindow ?? []);
      return {
        kind: "dir",
        mtime,
        entityId: adv.id,
        entries: [
          { name: "cards", type: "directory", size: 0, mtime },
          { name: "context", type: "directory", size: 0, mtime },
          { name: "history.log", type: "file", size: byteLength(historyText), mtime },
          { name: "scripts", type: "directory", size: 0, mtime },
          { name: "state", type: "directory", size: 0, mtime }
        ]
      };
    }

    const section = subSegments[0];
    if (section === "cards") {
      return this.resolveCardsNode(adv.storyCards ?? [], subSegments.slice(1), fullPath, mtime);
    }

    if (section === "context") {
      const files: Record<string, string> = {
        "memory.txt": adv.memory ?? "",
        "authors_note.txt": adv.authorsNote ?? "",
        "instructions.txt": adv.instructions ?? ""
      };
      if (subSegments.length === 1) {
        return {
          kind: "dir",
          mtime,
          entries: Object.entries(files).map(([name, text]) => ({
            name,
            type: "file",
            size: byteLength(text),
            mtime
          }))
        };
      }
      if (subSegments.length === 2 && subSegments[1] in files) {
        return { kind: "file", content: files[subSegments[1]], mtime };
      }
      throw VFSError.enoent(fullPath);
    }

    if (section === "scripts") {
      const scripts = await this.getAdventureScripts(adv.shortId, signal);
      const jsonText = toJsonText(scripts);
      if (subSegments.length === 1) {
        return {
          kind: "dir",
          mtime,
          entries: [{ name: "attached_scripts.json", type: "file", size: byteLength(jsonText), mtime }]
        };
      }
      if (subSegments.length === 2 && subSegments[1] === "attached_scripts.json") {
        return { kind: "file", content: jsonText, mtime };
      }
      throw VFSError.enoent(fullPath);
    }

    if (section === "state") {
      const jsonText = toJsonText(adv.gameState ?? {});
      if (subSegments.length === 1) {
        return {
          kind: "dir",
          mtime,
          entries: [{ name: "gameState.json", type: "file", size: byteLength(jsonText), mtime }]
        };
      }
      if (subSegments.length === 2 && subSegments[1] === "gameState.json") {
        return { kind: "file", content: jsonText, mtime };
      }
      throw VFSError.enoent(fullPath);
    }

    if (section === "history.log" && subSegments.length === 1) {
      return {
        kind: "file",
        content: this.formatActionHistory(adv.actionWindow ?? []),
        mtime
      };
    }

    throw VFSError.enoent(fullPath);
  }

  private async resolveScenarioSubtree(
    scnKey: string,
    subSegments: string[],
    fullPath: string,
    signal?: AbortSignal
  ): Promise<VirtualNode> {
    const items = await this.listCatalog("scenario", signal);
    const bySlug = items.find((it) => formatEntityDirName(it.title, it.shortId) === scnKey);
    const shortId = bySlug?.shortId ?? extractShortIdFromSegment(scnKey);
    const scn = await this.getScenario(shortId, signal);
    if (!scn) {
      throw VFSError.enoent(fullPath);
    }

    const mtime = parseDate(scn.updatedAt ?? scn.createdAt);
    const state = scn.state ?? {};
    const promptText = state.prompt ?? "";

    if (subSegments.length === 0) {
      return {
        kind: "dir",
        mtime,
        entityId: scn.id,
        entries: [
          { name: "cards", type: "directory", size: 0, mtime },
          { name: "context", type: "directory", size: 0, mtime },
          { name: "prompt.txt", type: "file", size: byteLength(promptText), mtime },
          { name: "scripts", type: "directory", size: 0, mtime }
        ]
      };
    }

    const section = subSegments[0];
    if (section === "prompt.txt" && subSegments.length === 1) {
      return { kind: "file", content: promptText, mtime };
    }

    if (section === "cards") {
      return this.resolveCardsNode(state.storyCards ?? [], subSegments.slice(1), fullPath, mtime);
    }

    if (section === "context") {
      const files: Record<string, string> = {
        "plot_essentials.txt": state.plotEssentials ?? "",
        "authors_note.txt": state.authorsNote ?? "",
        "instructions.txt": state.instructions ?? ""
      };
      if (subSegments.length === 1) {
        return {
          kind: "dir",
          mtime,
          entries: Object.entries(files).map(([name, text]) => ({
            name,
            type: "file",
            size: byteLength(text),
            mtime
          }))
        };
      }
      if (subSegments.length === 2 && subSegments[1] in files) {
        return { kind: "file", content: files[subSegments[1]], mtime };
      }
      throw VFSError.enoent(fullPath);
    }

    if (section === "scripts") {
      const scripts = state.scripts ?? {};
      const files: Record<string, string> = {
        "sharedLibrary.js": scripts.sharedLibrary ?? "",
        "onInput.js": scripts.onInput ?? "",
        "onModelContext.js": scripts.onModelContext ?? "",
        "onOutput.js": scripts.onOutput ?? ""
      };
      if (subSegments.length === 1) {
        return {
          kind: "dir",
          mtime,
          entries: Object.entries(files).map(([name, text]) => ({
            name,
            type: "file",
            size: byteLength(text),
            mtime
          }))
        };
      }
      if (subSegments.length === 2 && subSegments[1] in files) {
        return { kind: "file", content: files[subSegments[1]], mtime };
      }
      throw VFSError.enoent(fullPath);
    }

    throw VFSError.enoent(fullPath);
  }

  private formatActionHistory(actions: ReadonlyArray<AidAdventureAction>): string {
    if (actions.length === 0) return "";
    return (
      actions
        .map((a, idx) => `[${idx + 1}] [${a.type ?? "action"}] ${a.text ?? ""}`)
        .join("\n") + "\n"
    );
  }

  private async resolveNode(
    rawPath: string,
    followFinalSymlink: boolean,
    signal?: AbortSignal,
    depth = 0
  ): Promise<VirtualNode> {
    if (depth > 16) {
      throw VFSError.eloop(rawPath);
    }

    const norm = normalizePath(rawPath);
    const segments = splitPath(norm);

    if (segments.length === 0) {
      return {
        kind: "dir",
        entries: [
          { name: "adventures", type: "directory", size: 0 },
          { name: "scenarios", type: "directory", size: 0 },
          { name: "user", type: "directory", size: 0 }
        ]
      };
    }

    const rootSection = segments[0];

    if (rootSection === "user") {
      const user = await this.getUser(signal);
      const profileObj = user
        ? {
            id: user.id,
            publicId: user.publicId ?? null,
            username: user.username ?? null,
            email: user.email ?? null,
            firebaseUid: user.firebaseUid ?? null,
            createdAt: user.createdAt ?? null,
            publishedCreationsCount: user.publishedCreationsCount ?? 0,
            continueAdventure: user.continueAdventure ?? null
          }
        : {};
      const profileText = toJsonText(profileObj);
      const settingsText = toJsonText(user?.settings ?? {});
      const mtime = parseDate(user?.createdAt);

      if (segments.length === 1) {
        return {
          kind: "dir",
          mtime,
          entries: [
            { name: "profile.json", type: "file", size: byteLength(profileText), mtime },
            { name: "settings.json", type: "file", size: byteLength(settingsText), mtime }
          ]
        };
      }
      if (segments.length === 2 && segments[1] === "profile.json") {
        return { kind: "file", content: profileText, mtime, entityId: user?.id };
      }
      if (segments.length === 2 && segments[1] === "settings.json") {
        return { kind: "file", content: settingsText, mtime, entityId: user?.id };
      }
      throw VFSError.enoent(norm);
    }

    if (rootSection === "adventures" || rootSection === "scenarios") {
      const contentType = rootSection === "adventures" ? "adventure" : "scenario";
      const items = await this.listCatalog(contentType, signal);
      const liveItems = items.filter((item) => !item.deletedAt);
      const trashItems = items.filter((item) => Boolean(item.deletedAt));
      const byTag = this.buildTagIndex(items);

      if (segments.length === 1) {
        const entries: VFSDirEntry[] = [];
        if (rootSection === "adventures") {
          const activeTarget = await this.resolveActiveAdventureDir(signal);
          if (activeTarget) {
            entries.push({ name: "active", type: "symlink", target: activeTarget });
          }
        }
        entries.push({ name: "by-tag", type: "directory", size: 0 });
        entries.push({ name: "trash", type: "directory", size: 0 });
        for (const item of liveItems) {
          entries.push({
            name: formatEntityDirName(item.title, item.shortId),
            type: "directory",
            size: 0,
            mtime: parseDate(item.editedAt ?? item.updatedAt ?? item.createdAt),
            entityId: item.id
          });
        }
        return { kind: "dir", entries };
      }

      const sub = segments[1];

      if (rootSection === "adventures" && sub === "active") {
        const activeTarget = await this.resolveActiveAdventureDir(signal);
        if (!activeTarget) {
          throw VFSError.enoent(norm);
        }
        if (segments.length === 2 && !followFinalSymlink) {
          return { kind: "symlink", target: activeTarget };
        }
        const rest = segments.slice(2);
        const redirected = rest.length > 0 ? joinPath(activeTarget, ...rest) : activeTarget;
        return this.resolveNode(redirected, followFinalSymlink, signal, depth + 1);
      }

      if (sub === "trash") {
        if (segments.length === 2) {
          return {
            kind: "dir",
            entries: trashItems.map((item) => ({
              name: formatEntityDirName(item.title, item.shortId),
              type: "directory",
              size: 0,
              mtime: parseDate(item.deletedAt ?? item.updatedAt),
              entityId: item.id
            }))
          };
        }
        return contentType === "adventure"
          ? this.resolveAdventureSubtree(segments[2], segments.slice(3), norm, signal)
          : this.resolveScenarioSubtree(segments[2], segments.slice(3), norm, signal);
      }

      if (sub === "by-tag") {
        if (segments.length === 2) {
          return {
            kind: "dir",
            entries: Array.from(byTag.keys())
              .sort()
              .map((tag) => ({ name: tag, type: "directory", size: 0 }))
          };
        }
        const tagBucket = byTag.get(segments[2]);
        if (!tagBucket) throw VFSError.enoent(norm);
        if (segments.length === 3) {
          return {
            kind: "dir",
            entries: tagBucket.map((item) => {
              const dirName = formatEntityDirName(item.title, item.shortId);
              return {
                name: dirName,
                type: "symlink",
                target: `../../${dirName}`,
                entityId: item.id
              };
            })
          };
        }
        const match = tagBucket.find(
          (item) =>
            formatEntityDirName(item.title, item.shortId) === segments[3] ||
            item.shortId === segments[3]
        );
        if (!match) throw VFSError.enoent(norm);
        const targetDir = formatEntityDirName(match.title, match.shortId);
        if (segments.length === 4 && !followFinalSymlink) {
          return { kind: "symlink", target: `../../${targetDir}`, entityId: match.id };
        }
        const targetAbs = `/${rootSection}/${targetDir}`;
        const rest = segments.slice(4);
        return this.resolveNode(
          rest.length > 0 ? joinPath(targetAbs, ...rest) : targetAbs,
          followFinalSymlink,
          signal,
          depth + 1
        );
      }

      const resolvedSubtree =
        contentType === "adventure"
          ? await this.resolveAdventureSubtree(sub, segments.slice(2), norm, signal)
          : await this.resolveScenarioSubtree(sub, segments.slice(2), norm, signal);

      if (resolvedSubtree.kind === "symlink" && followFinalSymlink) {
        const targetAbs = resolvedSubtree.target.startsWith("/")
          ? normalizePath(resolvedSubtree.target)
          : joinPath(dirname(norm), resolvedSubtree.target);
        return this.resolveNode(targetAbs, true, signal, depth + 1);
      }

      return resolvedSubtree;
    }

    throw VFSError.enoent(norm);
  }

  private nodeToStat(node: VirtualNode): VFSStat {
    const mtime = node.mtime ?? new Date(0);
    if (node.kind === "dir") {
      return { type: "directory", size: 0, mtime, entityId: node.entityId };
    }
    if (node.kind === "symlink") {
      return {
        type: "symlink",
        size: byteLength(node.target),
        mtime,
        target: node.target,
        entityId: node.entityId
      };
    }
    return {
      type: "file",
      size: byteLength(node.content),
      mtime,
      entityId: node.entityId
    };
  }

  async stat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    const node = await this.resolveNode(path, true, signal);
    return this.nodeToStat(node);
  }

  async lstat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    const node = await this.resolveNode(path, false, signal);
    return this.nodeToStat(node);
  }

  async readdir(path: string, signal?: AbortSignal): Promise<VFSDirEntry[]> {
    const node = await this.resolveNode(path, true, signal);
    if (node.kind !== "dir") {
      throw VFSError.enotdir(path);
    }
    return node.entries;
  }

  async readFile(
    path: string,
    encoding: VFSEncoding = "utf-8",
    signal?: AbortSignal
  ): Promise<string | Uint8Array> {
    const node = await this.resolveNode(path, true, signal);
    if (node.kind === "dir") {
      throw VFSError.eisdir(path);
    }
    if (node.kind !== "file") {
      throw VFSError.enoent(path);
    }
    if (encoding === "binary") {
      return textEncoder.encode(node.content);
    }
    return node.content;
  }

  async readlink(linkPath: string, signal?: AbortSignal): Promise<string> {
    const node = await this.resolveNode(linkPath, false, signal);
    if (node.kind !== "symlink") {
      throw VFSError.einval(linkPath, `EINVAL: not a symbolic link, '${linkPath}'`);
    }
    return node.target;
  }

  async writeFile(path: string): Promise<void> {
    throw VFSError.enotsup("writeFile", path);
  }

  async rename(oldPath: string): Promise<void> {
    throw VFSError.enotsup("rename", oldPath);
  }

  async unlink(path: string): Promise<void> {
    throw VFSError.enotsup("unlink", path);
  }

  async mkdir(path: string): Promise<void> {
    throw VFSError.enotsup("mkdir", path);
  }

  async rmdir(path: string): Promise<void> {
    throw VFSError.enotsup("rmdir", path);
  }

  async symlink(_target: string, linkPath: string): Promise<void> {
    throw VFSError.enotsup("symlink", linkPath);
  }
}
