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
import { AIDGraphQLClient } from "aid-connector/sdk";
import { parseStoryCardYaml, serializeStoryCardYaml } from "./index.js";
import {
  buildCardFileMap,
  extractShortIdFromSegment,
  formatEntityDirName,
  sanitizeSegment,
  type AidStoryCardLike
} from "./slug.js";

export interface AidMutationEvent {
  contentType: "adventure" | "scenario";
  shortId: string;
  kind: "card" | "context" | "state" | "prompt" | "script" | "container";
  operation: "write" | "rename" | "unlink";
  path: string;
}

export interface AidDriverOptions {
  transport: GraphQLTransport;
  endpoint?: string;
  activeAdventureShortId?: string;
  getActiveAdventureShortId?: () => string | null | undefined;
  onMutation?: (event: AidMutationEvent) => void;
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
  state?: {
    instructions?: unknown;
    storySummary?: string | null;
  } | null;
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
  instructions?: unknown;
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

type ParsedTarget =
  | {
      kind: "container";
      contentType: "adventure" | "scenario";
      shortId: string;
      rawSegment: string;
      inTrash: boolean;
    }
  | {
      kind: "card";
      contentType: "adventure" | "scenario";
      shortId: string;
      section: "cards-root" | "pinned" | "by-type";
      cardType?: string;
      fileName: string;
    }
  | {
      kind: "context";
      contentType: "adventure" | "scenario";
      shortId: string;
      fileName: string;
    }
  | {
      kind: "prompt";
      contentType: "scenario";
      shortId: string;
    }
  | {
      kind: "script";
      contentType: "scenario";
      shortId: string;
      fileName: "sharedLibrary.js" | "onInput.js" | "onModelContext.js" | "onOutput.js";
    }
  | {
      kind: "state";
      contentType: "adventure";
      shortId: string;
      fileName: "gameState.json";
    };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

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

function extractInstructionsText(raw: unknown, fallback?: string | null): string {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const obj = raw as { type?: unknown; custom?: unknown; scenario?: unknown };
    if (obj.type === "custom") {
      if (typeof obj.custom === "string") return obj.custom;
      if (typeof obj.scenario === "string") return obj.scenario;
    } else {
      if (typeof obj.scenario === "string") return obj.scenario;
      if (typeof obj.custom === "string") return obj.custom;
    }
  }
  return fallback ?? "";
}

function stripYamlExt(fileName: string): string {
  return fileName.replace(/\.(ya?ml)$/i, "");
}

function isYamlFileName(fileName: string): boolean {
  return /\.(ya?ml)$/i.test(fileName);
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(VFSError.eintr("", "EINTR: operation aborted"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(VFSError.eintr("", "EINTR: operation aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

/**
 * AI Dungeon GraphQL Schema Driver for Schemanix (Read + Full StoryCard/Context/Script CRUD).
 */
export class AidDriver implements SchemanixDriver {
  readonly id = "aid";
  readonly name = "AI Dungeon GraphQL Driver";
  readonly capabilities: DriverCapabilities = {
    readOnly: false,
    supportsRename: true,
    supportsSymlinks: true,
    supportsMkdir: false,
    maxRequestsPerSecond: 5
  };

  private readonly sdk: AIDGraphQLClient;
  private activeAdventureShortId?: string;
  private readonly getActiveAdventureShortIdFn?: () => string | null | undefined;
  private readonly onMutation?: (event: AidMutationEvent) => void;
  private readonly cacheTtlMs: number;
  private readonly searchLimit: number;
  private readonly now: () => number;

  private userCache?: TimedEntry<AidUserRecord | null>;
  private adventuresCache?: TimedEntry<AidSearchItem[]>;
  private scenariosCache?: TimedEntry<AidSearchItem[]>;
  private readonly adventureDetailCache = new Map<string, TimedEntry<AidAdventureDetail | null>>();
  private readonly adventureScriptsCache = new Map<string, TimedEntry<AidAdventureScript[]>>();
  private readonly scenarioDetailCache = new Map<string, TimedEntry<AidScenarioDetail | null>>();
  private readonly inflightAdventures = new Map<string, Promise<AidAdventureDetail | null>>();
  private readonly inflightScenarios = new Map<string, Promise<AidScenarioDetail | null>>();
  private readonly containerEpochs = new Map<string, number>();

  constructor(options: AidDriverOptions) {
    this.sdk = new AIDGraphQLClient({
      transport: options.transport,
      endpoint: options.endpoint,
      allowPublish: options.allowPublish
    });
    this.activeAdventureShortId = options.activeAdventureShortId;
    this.getActiveAdventureShortIdFn = options.getActiveAdventureShortId;
    this.onMutation = options.onMutation;
    this.cacheTtlMs = Math.max(0, options.cacheTtlMs ?? 30_000);
    this.searchLimit = Math.max(1, options.searchLimit ?? 100);
    this.now = options.now ?? (() => Date.now());
  }

  setActiveAdventureShortId(shortId: string | undefined): void {
    this.activeAdventureShortId = shortId;
  }

  getActiveAdventureShortId(): string | undefined {
    return this.getActiveAdventureShortIdFn?.() || this.activeAdventureShortId || undefined;
  }

  private emitMutation(
    contentType: "adventure" | "scenario",
    shortId: string,
    kind: AidMutationEvent["kind"],
    operation: AidMutationEvent["operation"],
    path: string
  ): void {
    this.onMutation?.({ contentType, shortId, kind, operation, path });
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

  private getContainerEpoch(contentType: "adventure" | "scenario", shortId: string): number {
    return this.containerEpochs.get(`${contentType}:${shortId}`) ?? 0;
  }

  private bumpContainerEpoch(contentType: "adventure" | "scenario", shortId: string): void {
    const key = `${contentType}:${shortId}`;
    this.containerEpochs.set(key, (this.containerEpochs.get(key) ?? 0) + 1);
  }

  private invalidateAdventure(shortId: string): void {
    this.bumpContainerEpoch("adventure", shortId);
    this.inflightAdventures.delete(shortId);
    this.adventureDetailCache.delete(shortId);
    this.adventureScriptsCache.delete(shortId);
  }

  private invalidateScenario(shortId: string): void {
    this.bumpContainerEpoch("scenario", shortId);
    this.inflightScenarios.delete(shortId);
    this.scenarioDetailCache.delete(shortId);
  }

  private applyCachedCardUpdate(
    contentType: "adventure" | "scenario",
    shortId: string,
    updater: (cards: AidStoryCardLike[]) => AidStoryCardLike[]
  ): boolean {
    if (contentType === "adventure") {
      const cached = this.getCached(this.adventureDetailCache.get(shortId));
      if (!cached) return false;
      this.bumpContainerEpoch("adventure", shortId);
      const nextCards = updater(Array.isArray(cached.storyCards) ? cached.storyCards : []);
      this.adventureDetailCache.set(
        shortId,
        this.makeTimed({
          ...cached,
          storyCardCount: nextCards.length,
          storyCards: nextCards
        })
      );
      return true;
    }

    const cached = this.getCached(this.scenarioDetailCache.get(shortId));
    if (!cached) return false;
    this.bumpContainerEpoch("scenario", shortId);
    const prevState = cached.state ?? {};
    const nextCards = updater(Array.isArray(prevState.storyCards) ? prevState.storyCards : []);
    this.scenarioDetailCache.set(
      shortId,
      this.makeTimed({
        ...cached,
        state: {
          ...prevState,
          storyCards: nextCards
        }
      })
    );
    return true;
  }

  private invalidateCatalog(contentType: "adventure" | "scenario"): void {
    if (contentType === "adventure") {
      this.adventuresCache = undefined;
    } else {
      this.scenariosCache = undefined;
    }
  }

  private async getUser(signal?: AbortSignal): Promise<AidUserRecord | null> {
    const hit = this.getCached(this.userCache);
    if (hit !== undefined) return hit;
    const user = (await this.sdk.getCurrentUser(signal)) as AidUserRecord | null;
    this.userCache = this.makeTimed(user ?? null);
    return user ?? null;
  }

  private async listCatalog(
    contentType: "adventure" | "scenario",
    signal?: AbortSignal
  ): Promise<AidSearchItem[]> {
    const cache = contentType === "adventure" ? this.adventuresCache : this.scenariosCache;
    const hit = this.getCached(cache);
    if (hit !== undefined) return hit;

    const searchRes = (await this.sdk.searchContent(
      {
        isCurrentUser: true,
        contentType,
        limit: this.searchLimit,
        offset: 0
      },
      signal
    )) as { items?: AidSearchItem[] | null } | null;

    const items = (searchRes?.items ?? []).filter((item): item is AidSearchItem => Boolean(item?.shortId));
    const timed = this.makeTimed(items);
    if (contentType === "adventure") {
      this.adventuresCache = timed;
    } else {
      this.scenariosCache = timed;
    }
    return items;
  }

  private async getAdventure(shortId: string, signal?: AbortSignal): Promise<AidAdventureDetail | null> {
    if (signal?.aborted) {
      throw VFSError.eintr("", "EINTR: operation aborted");
    }
    const hit = this.getCached(this.adventureDetailCache.get(shortId));
    if (hit !== undefined) return hit;

    let pending = this.inflightAdventures.get(shortId);
    if (!pending) {
      const epoch = this.getContainerEpoch("adventure", shortId);
      pending = (this.sdk.getAdventure(shortId) as Promise<AidAdventureDetail | null>)
        .then((adv) => {
          const normalized = adv ?? null;
          if (this.getContainerEpoch("adventure", shortId) === epoch) {
            this.adventureDetailCache.set(shortId, this.makeTimed(normalized));
          }
          return normalized;
        })
        .finally(() => {
          if (this.inflightAdventures.get(shortId) === pending) {
            this.inflightAdventures.delete(shortId);
          }
        });
      this.inflightAdventures.set(shortId, pending);
    }

    return raceWithAbort(pending, signal);
  }

  private async getAdventureScripts(
    adventureShortId: string,
    signal?: AbortSignal
  ): Promise<AidAdventureScript[]> {
    const hit = this.getCached(this.adventureScriptsCache.get(adventureShortId));
    if (hit !== undefined) return hit;

    const scripts = (await this.sdk.getAdventureScripts(adventureShortId, signal)) as AidAdventureScript[];
    this.adventureScriptsCache.set(adventureShortId, this.makeTimed(scripts));
    return scripts;
  }

  private async getScenario(shortId: string, signal?: AbortSignal): Promise<AidScenarioDetail | null> {
    if (signal?.aborted) {
      throw VFSError.eintr("", "EINTR: operation aborted");
    }
    const hit = this.getCached(this.scenarioDetailCache.get(shortId));
    if (hit !== undefined) return hit;

    let pending = this.inflightScenarios.get(shortId);
    if (!pending) {
      const epoch = this.getContainerEpoch("scenario", shortId);
      // Default to draft state (viewPublished: false) per Golden Rule 7
      pending = (this.sdk.getScenario(shortId, false) as Promise<AidScenarioDetail | null>)
        .then((scn) => {
          const normalized = scn ?? null;
          if (this.getContainerEpoch("scenario", shortId) === epoch) {
            this.scenarioDetailCache.set(shortId, this.makeTimed(normalized));
          }
          return normalized;
        })
        .finally(() => {
          if (this.inflightScenarios.get(shortId) === pending) {
            this.inflightScenarios.delete(shortId);
          }
        });
      this.inflightScenarios.set(shortId, pending);
    }

    return raceWithAbort(pending, signal);
  }

  private async resolveActiveShortId(signal?: AbortSignal): Promise<string | null> {
    const active = this.getActiveAdventureShortId();
    if (active) return active;
    const items = await this.listCatalog("adventure", signal);
    const liveItems = items.filter((item) => !item.deletedAt);
    try {
      const user = await this.getUser(signal);
      if (user?.continueAdventure?.shortId) return user.continueAdventure.shortId;
    } catch {
      // Fallback cleanly to catalog if user query is unavailable
    }
    return liveItems[0]?.shortId ?? null;
  }

  private async resolveActiveAdventureDir(signal?: AbortSignal): Promise<string | null> {
    const targetShortId = await this.resolveActiveShortId(signal);
    if (!targetShortId) return null;

    const items = await this.listCatalog("adventure", signal);
    const match = items.find((item) => item.shortId === targetShortId);
    if (match) {
      return `/adventures/${formatEntityDirName(match.title, match.shortId)}`;
    }

    const detail = await this.getAdventure(targetShortId, signal);
    if (!detail) return null;
    return `/adventures/${formatEntityDirName(detail.title, detail.shortId)}`;
  }

  private async resolveShortIdFromSegment(
    contentType: "adventure" | "scenario",
    segment: string,
    signal?: AbortSignal
  ): Promise<string> {
    const items = await this.listCatalog(contentType, signal);
    const bySlug = items.find((it) => formatEntityDirName(it.title, it.shortId) === segment);
    return bySlug?.shortId ?? extractShortIdFromSegment(segment);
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
    const shortId = await this.resolveShortIdFromSegment("adventure", advKey, signal);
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
        "instructions.txt": extractInstructionsText(adv.state?.instructions, adv.instructions),
        "story_summary.txt": adv.state?.storySummary ?? ""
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
    const shortId = await this.resolveShortIdFromSegment("scenario", scnKey, signal);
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
        "instructions.txt": extractInstructionsText(state.instructions),
        "story_summary.txt": state.storySummary ?? ""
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

  /**
   * Parses a virtual AID path into a structured mutable target descriptor.
   */
  private async parseMutableTarget(rawPath: string, signal?: AbortSignal): Promise<ParsedTarget> {
    const norm = normalizePath(rawPath);
    const segments = splitPath(norm);

    if (segments.length < 2 || (segments[0] !== "adventures" && segments[0] !== "scenarios")) {
      throw VFSError.enotsup("mutate", rawPath);
    }

    const contentType = segments[0] === "adventures" ? "adventure" : "scenario";
    let inTrash = false;
    let rawSegment = segments[1];
    let rest = segments.slice(2);
    let shortId: string;

    if (contentType === "adventure" && rawSegment === "active") {
      const resolved = await this.resolveActiveShortId(signal);
      if (!resolved) throw VFSError.enoent(rawPath);
      shortId = resolved;
    } else if (rawSegment === "trash") {
      if (segments.length < 3) {
        throw VFSError.enotsup("mutate trash root", rawPath);
      }
      inTrash = true;
      rawSegment = segments[2];
      rest = segments.slice(3);
      shortId = await this.resolveShortIdFromSegment(contentType, rawSegment, signal);
    } else if (rawSegment === "by-tag") {
      if (segments.length < 4) {
        throw VFSError.enotsup("mutate by-tag directory", rawPath);
      }
      rawSegment = segments[3];
      rest = segments.slice(4);
      shortId = await this.resolveShortIdFromSegment(contentType, rawSegment, signal);
    } else {
      shortId = await this.resolveShortIdFromSegment(contentType, rawSegment, signal);
    }

    if (rest.length === 0) {
      return { kind: "container", contentType, shortId, rawSegment, inTrash };
    }

    const section = rest[0];

    if (section === "cards") {
      if (rest.length === 2 && rest[1] !== "pinned" && rest[1] !== "by-type") {
        return {
          kind: "card",
          contentType,
          shortId,
          section: "cards-root",
          fileName: rest[1]
        };
      }
      if (rest.length === 3 && rest[1] === "pinned") {
        return {
          kind: "card",
          contentType,
          shortId,
          section: "pinned",
          fileName: rest[2]
        };
      }
      if (rest.length === 4 && rest[1] === "by-type") {
        return {
          kind: "card",
          contentType,
          shortId,
          section: "by-type",
          cardType: rest[2],
          fileName: rest[3]
        };
      }
      throw VFSError.enotsup("mutate cards path", rawPath);
    }

    if (section === "context" && rest.length === 2) {
      return { kind: "context", contentType, shortId, fileName: rest[1] };
    }

    if (contentType === "scenario" && section === "prompt.txt" && rest.length === 1) {
      return { kind: "prompt", contentType: "scenario", shortId };
    }

    if (
      contentType === "scenario" &&
      section === "scripts" &&
      rest.length === 2 &&
      (rest[1] === "sharedLibrary.js" ||
        rest[1] === "onInput.js" ||
        rest[1] === "onModelContext.js" ||
        rest[1] === "onOutput.js")
    ) {
      return {
        kind: "script",
        contentType: "scenario",
        shortId,
        fileName: rest[1]
      };
    }

    if (contentType === "adventure" && section === "state" && rest.length === 2 && rest[1] === "gameState.json") {
      return {
        kind: "state",
        contentType: "adventure",
        shortId,
        fileName: "gameState.json"
      };
    }

    throw VFSError.enotsup("write", rawPath);
  }

  private async getContainerCards(
    contentType: "adventure" | "scenario",
    shortId: string,
    pathForError: string,
    signal?: AbortSignal
  ): Promise<AidStoryCardLike[]> {
    if (contentType === "adventure") {
      const adv = await this.getAdventure(shortId, signal);
      if (!adv) throw VFSError.enoent(pathForError);
      return adv.storyCards ?? [];
    }
    const scn = await this.getScenario(shortId, signal);
    if (!scn) throw VFSError.enoent(pathForError);
    return scn.state?.storyCards ?? [];
  }

  private invalidateContainer(contentType: "adventure" | "scenario", shortId: string): void {
    if (contentType === "adventure") {
      this.invalidateAdventure(shortId);
    } else {
      this.invalidateScenario(shortId);
    }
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

  async writeFile(
    path: string,
    content: string | Uint8Array,
    signal?: AbortSignal
  ): Promise<void> {
    const text = typeof content === "string" ? content : textDecoder.decode(content);
    const target = await this.parseMutableTarget(path, signal);

    if (target.kind === "card") {
      if (!isYamlFileName(target.fileName)) {
        throw VFSError.einval(path, `EINVAL: Story Card filename must end with .yaml or .yml ('${path}')`);
      }

      const cards = await this.getContainerCards(target.contentType, target.shortId, path, signal);
      const cardEntries = buildCardFileMap(cards);
      const existing = cardEntries.find((e) => e.fileName === target.fileName);
      const stem = stripYamlExt(target.fileName);
      const inferredType = target.section === "by-type" ? target.cardType : undefined;
      const inferredPinned = target.section === "pinned" ? true : undefined;

      const parsed =
        text.trim() === ""
          ? {
              title: existing?.card.title ?? stem,
              type: inferredType ?? existing?.card.type ?? "Custom",
              keys: existing?.card.keys ?? stem.toLowerCase(),
              value: "",
              description: existing?.card.description ?? "",
              isPinned: inferredPinned ?? Boolean(existing?.card.isPinned),
              useForCharacterCreation: Boolean(existing?.card.useForCharacterCreation)
            }
          : parseStoryCardYaml(text);

      if (existing) {
        const nextTitle = parsed.title || existing.card.title || stem;
        const nextType = inferredType ?? (parsed.type || existing.card.type || "Custom");
        const nextDescription = parsed.description ?? existing.card.description ?? "";
        const nextPinned = inferredPinned ?? (parsed.isPinned ?? Boolean(existing.card.isPinned));
        const nextCharCreate =
          parsed.useForCharacterCreation ?? Boolean(existing.card.useForCharacterCreation);

        const res = await this.sdk.updateStoryCard(
          target.shortId,
          existing.card,
          {
            contentType: target.contentType,
            title: nextTitle,
            type: nextType,
            keys: parsed.keys,
            value: parsed.value,
            description: nextDescription,
            isPinned: nextPinned,
            useForCharacterCreation: nextCharCreate
          },
          signal
        );

        const authoritativeCard: AidStoryCardLike = res?.storyCard
          ? { ...existing.card, ...res.storyCard }
          : {
              ...existing.card,
              title: nextTitle,
              type: nextType,
              keys: parsed.keys,
              value: parsed.value,
              description: nextDescription,
              isPinned: nextPinned,
              useForCharacterCreation: nextCharCreate
            };

        if (
          !this.applyCachedCardUpdate(target.contentType, target.shortId, (list) =>
            list.map((c) => (c.id === existing.card.id ? authoritativeCard : c))
          )
        ) {
          this.invalidateContainer(target.contentType, target.shortId);
        }
      } else {
        const resolvedNewTitle =
          parsed.id && sanitizeSegment(parsed.title) !== sanitizeSegment(stem)
            ? stem
            : parsed.title || stem;
        const res = await this.sdk.createStoryCard(
          {
            shortId: target.shortId,
            contentType: target.contentType,
            title: resolvedNewTitle,
            type: inferredType ?? (parsed.type || "Custom"),
            keys: parsed.keys || resolvedNewTitle.toLowerCase(),
            value: parsed.value,
            description: parsed.description ?? "",
            isPinned: inferredPinned ?? Boolean(parsed.isPinned),
            useForCharacterCreation: Boolean(parsed.useForCharacterCreation)
          },
          signal
        );

        const createdCard = res?.storyCard;
        if (
          createdCard?.id &&
          this.applyCachedCardUpdate(target.contentType, target.shortId, (list) =>
            list.some((c) => c.id === createdCard.id)
              ? list.map((c) => (c.id === createdCard.id ? { ...c, ...createdCard } : c))
              : [...list, createdCard]
          )
        ) {
          this.emitMutation(target.contentType, target.shortId, "card", "write", path);
          return;
        }
        this.invalidateContainer(target.contentType, target.shortId);
      }

      this.emitMutation(target.contentType, target.shortId, "card", "write", path);
      return;
    }

    if (target.contentType === "adventure") {
      if (target.kind === "context") {
        if (target.fileName === "memory.txt") {
          await this.sdk.updateAdventurePlot({ shortId: target.shortId, memory: text }, signal);
          this.invalidateAdventure(target.shortId);
          this.emitMutation("adventure", target.shortId, "context", "write", path);
          return;
        }
        if (target.fileName === "authors_note.txt") {
          await this.sdk.updateAdventurePlot({ shortId: target.shortId, authorsNote: text }, signal);
          this.invalidateAdventure(target.shortId);
          this.emitMutation("adventure", target.shortId, "context", "write", path);
          return;
        }
        if (target.fileName === "instructions.txt") {
          const adv = await this.getAdventure(target.shortId, signal);
          const existingInst =
            adv?.state?.instructions && typeof adv.state.instructions === "object"
              ? (adv.state.instructions as Record<string, unknown>)
              : {};
          await this.sdk.updateAdventureState(
            {
              shortId: target.shortId,
              state: {
                instructions: {
                  ...existingInst,
                  type: "custom",
                  custom: text
                }
              }
            },
            signal
          );
          this.invalidateAdventure(target.shortId);
          this.emitMutation("adventure", target.shortId, "context", "write", path);
          return;
        }
        if (target.fileName === "story_summary.txt") {
          await this.sdk.updateAdventureState(
            { shortId: target.shortId, state: { storySummary: text } },
            signal
          );
          this.invalidateAdventure(target.shortId);
          this.emitMutation("adventure", target.shortId, "context", "write", path);
          return;
        }
        throw VFSError.enotsup("writeFile", path);
      }

      if (target.kind === "state") {
        let parsedJson: Record<string, unknown>;
        try {
          const val = JSON.parse(text);
          if (!val || typeof val !== "object" || Array.isArray(val)) {
            throw new Error("Expected JSON object");
          }
          parsedJson = val as Record<string, unknown>;
        } catch (err) {
          throw VFSError.einval(
            path,
            `EINVAL: Invalid JSON for gameState.json: ${err instanceof Error ? err.message : String(err)}`
          );
        }
        await this.sdk.updateAdventureState({ shortId: target.shortId, state: parsedJson }, signal);
        this.invalidateAdventure(target.shortId);
        this.emitMutation("adventure", target.shortId, "state", "write", path);
        return;
      }

      throw VFSError.enotsup("writeFile", path);
    }

    // Scenario draft mutations (always viewPublished: false)
    if (target.kind === "prompt") {
      await this.sdk.updateScenario({ shortId: target.shortId, prompt: text }, signal);
      this.invalidateScenario(target.shortId);
      this.emitMutation("scenario", target.shortId, "prompt", "write", path);
      return;
    }

    if (target.kind === "context") {
      if (target.fileName === "plot_essentials.txt") {
        await this.sdk.updateScenario({ shortId: target.shortId, memory: text }, signal);
        this.invalidateScenario(target.shortId);
        this.emitMutation("scenario", target.shortId, "context", "write", path);
        return;
      }
      if (target.fileName === "authors_note.txt") {
        await this.sdk.updateScenario({ shortId: target.shortId, authorsNote: text }, signal);
        this.invalidateScenario(target.shortId);
        this.emitMutation("scenario", target.shortId, "context", "write", path);
        return;
      }
      if (target.fileName === "instructions.txt") {
        await this.sdk.updateScenario(
          {
            shortId: target.shortId,
            instructions: text,
            details: { instructions: { type: "scenario", scenario: text } }
          },
          signal
        );
        this.invalidateScenario(target.shortId);
        this.emitMutation("scenario", target.shortId, "context", "write", path);
        return;
      }
      throw VFSError.enotsup("writeFile", path);
    }

    if (target.kind === "script") {
      const scn = await this.getScenario(target.shortId, signal);
      if (!scn) throw VFSError.enoent(path);
      const existing = scn.state?.scripts ?? {};
      const hookKey = target.fileName.replace(/\.js$/, "") as
        | "sharedLibrary"
        | "onInput"
        | "onModelContext"
        | "onOutput";

      await this.sdk.updateScenarioScripts(
        target.shortId,
        {
          sharedLibrary: existing.sharedLibrary ?? "",
          onInput: existing.onInput ?? "",
          onModelContext: existing.onModelContext ?? "",
          onOutput: existing.onOutput ?? "",
          [hookKey]: text
        },
        signal
      );
      this.invalidateScenario(target.shortId);
      this.emitMutation("scenario", target.shortId, "script", "write", path);
      return;
    }

    throw VFSError.enotsup("writeFile", path);
  }

  async rename(oldPath: string, newPath: string, signal?: AbortSignal): Promise<void> {
    const oldTarget = await this.parseMutableTarget(oldPath, signal);
    const newTarget = await this.parseMutableTarget(newPath, signal);

    if (oldTarget.kind === "card" && newTarget.kind === "card") {
      if (
        oldTarget.contentType !== newTarget.contentType ||
        oldTarget.shortId !== newTarget.shortId
      ) {
        throw VFSError.enotsup("cross-container rename", oldPath);
      }
      if (!isYamlFileName(newTarget.fileName)) {
        throw VFSError.einval(newPath, `EINVAL: Story Card filename must end with .yaml or .yml`);
      }

      const cards = await this.getContainerCards(
        oldTarget.contentType,
        oldTarget.shortId,
        oldPath,
        signal
      );
      const cardEntries = buildCardFileMap(cards);
      const existing = cardEntries.find((e) => e.fileName === oldTarget.fileName);
      if (!existing) throw VFSError.enoent(oldPath);

      const updates: Record<string, unknown> = {
        contentType: oldTarget.contentType
      };
      if (newTarget.fileName !== oldTarget.fileName) {
        updates.title = stripYamlExt(newTarget.fileName);
      }
      if (newTarget.section === "by-type" && newTarget.cardType) {
        updates.type = newTarget.cardType;
      } else if (newTarget.section === "pinned") {
        updates.isPinned = true;
      } else if (newTarget.section === "cards-root" && oldTarget.section === "pinned") {
        updates.isPinned = false;
      }

      const res = await this.sdk.updateStoryCard(oldTarget.shortId, existing.card, updates, signal);
      const updatedCard: AidStoryCardLike = res?.storyCard
        ? { ...existing.card, ...res.storyCard }
        : {
            ...existing.card,
            ...(typeof updates.title === "string" ? { title: updates.title } : {}),
            ...(typeof updates.type === "string" ? { type: updates.type } : {}),
            ...(typeof updates.isPinned === "boolean" ? { isPinned: updates.isPinned } : {})
          };

      if (
        !this.applyCachedCardUpdate(oldTarget.contentType, oldTarget.shortId, (list) =>
          list.map((c) => (c.id === existing.card.id ? updatedCard : c))
        )
      ) {
        this.invalidateContainer(oldTarget.contentType, oldTarget.shortId);
      }
      this.emitMutation(oldTarget.contentType, oldTarget.shortId, "card", "rename", newPath);
      return;
    }

    if (
      oldTarget.kind === "container" &&
      newTarget.kind === "container" &&
      oldTarget.contentType === newTarget.contentType
    ) {
      if (oldTarget.inTrash && !newTarget.inTrash) {
        if (oldTarget.contentType === "adventure") {
          await this.sdk.restoreAdventure(oldTarget.shortId, signal);
          this.invalidateAdventure(oldTarget.shortId);
        } else {
          await this.sdk.restoreScenario(oldTarget.shortId, signal);
          this.invalidateScenario(oldTarget.shortId);
        }
        this.invalidateCatalog(oldTarget.contentType);
        this.emitMutation(oldTarget.contentType, oldTarget.shortId, "container", "rename", newPath);
        return;
      }

      if (!oldTarget.inTrash && !newTarget.inTrash) {
        const dashIdx = newTarget.rawSegment.lastIndexOf("--");
        const rawTitle =
          dashIdx !== -1 ? newTarget.rawSegment.slice(0, dashIdx) : newTarget.rawSegment;
        const newTitle = rawTitle || newTarget.rawSegment;
        if (oldTarget.contentType === "adventure") {
          await this.sdk.updateAdventureDetails(
            { shortId: oldTarget.shortId, title: newTitle },
            signal
          );
          this.invalidateAdventure(oldTarget.shortId);
        } else {
          await this.sdk.updateScenario(
            { shortId: oldTarget.shortId, title: newTitle },
            signal
          );
          this.invalidateScenario(oldTarget.shortId);
        }
        this.invalidateCatalog(oldTarget.contentType);
        this.emitMutation(oldTarget.contentType, oldTarget.shortId, "container", "rename", newPath);
        return;
      }
    }

    throw VFSError.enotsup("rename", oldPath);
  }

  async unlink(path: string, signal?: AbortSignal): Promise<void> {
    const target = await this.parseMutableTarget(path, signal);

    if (target.kind === "card") {
      const cards = await this.getContainerCards(target.contentType, target.shortId, path, signal);
      const cardEntries = buildCardFileMap(cards);
      const existing = cardEntries.find((e) => e.fileName === target.fileName);
      if (!existing) throw VFSError.enoent(path);

      if (target.section === "pinned") {
        const res = await this.sdk.updateStoryCard(
          target.shortId,
          existing.card,
          { isPinned: false, contentType: target.contentType },
          signal
        );
        const updatedCard: AidStoryCardLike = res?.storyCard
          ? { ...existing.card, ...res.storyCard }
          : { ...existing.card, isPinned: false };

        if (
          !this.applyCachedCardUpdate(target.contentType, target.shortId, (list) =>
            list.map((c) => (c.id === existing.card.id ? updatedCard : c))
          )
        ) {
          this.invalidateContainer(target.contentType, target.shortId);
        }
      } else {
        await this.sdk.deleteStoryCard(
          target.shortId,
          existing.card.id,
          target.contentType,
          signal
        );
        if (
          !this.applyCachedCardUpdate(target.contentType, target.shortId, (list) =>
            list.filter((c) => c.id !== existing.card.id)
          )
        ) {
          this.invalidateContainer(target.contentType, target.shortId);
        }
      }
      this.emitMutation(target.contentType, target.shortId, "card", "unlink", path);
      return;
    }

    if (target.kind === "container" && !target.inTrash) {
      if (target.contentType === "adventure") {
        await this.sdk.deleteAdventure(target.shortId, signal);
        this.invalidateAdventure(target.shortId);
      } else {
        await this.sdk.deleteScenario(target.shortId, signal);
        this.invalidateScenario(target.shortId);
      }
      this.invalidateCatalog(target.contentType);
      this.emitMutation(target.contentType, target.shortId, "container", "unlink", path);
      return;
    }

    throw VFSError.enotsup("unlink", path);
  }

  async rmdir(path: string, signal?: AbortSignal): Promise<void> {
    const target = await this.parseMutableTarget(path, signal);
    if (target.kind === "container" && !target.inTrash) {
      await this.unlink(path, signal);
      return;
    }
    throw VFSError.enotsup("rmdir", path);
  }

  async mkdir(path: string): Promise<void> {
    throw VFSError.enotsup("mkdir", path);
  }

  async symlink(_target: string, linkPath: string): Promise<void> {
    throw VFSError.enotsup("symlink", linkPath);
  }
}
