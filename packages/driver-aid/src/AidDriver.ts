import {
  VFSError,
  dirname,
  joinPath,
  normalizePath,
  splitPath,
  type DriverCapabilities,
  type DriverFlagBadgeSpec,
  type DriverManualTopicSpec,
  type DriverStatColumnSpec,
  type GraphQLTransport,
  type SchemanixDriver,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";
import {
  AIDGraphQLClient,
  type AidStoryCardLike as SdkStoryCardLike
} from "aid-connector/sdk";
import {
  buildStoryCardJsonObject,
  parseStoryCardJson,
  serializeStoryCardJson
} from "./index.js";
import {
  buildCardFileMap,
  buildContainerDirMap,
  extractShortIdFromSegment,
  sanitizeSegment,
  unsanitizeSegment,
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
  unlisted?: boolean | null;
  isOwner?: boolean | null;
  usesScripts?: boolean | null;
  thirdPerson?: boolean | null;
  contentRating?: string | null;
  tags?: string[] | null;
  actionCount?: number | null;
  adventuresPlayed?: number | null;
  voteCount?: number | null;
  saveCount?: number | null;
  commentCount?: number | null;
  user?: {
    id?: string;
    username?: string | null;
  } | null;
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
  scenario?: {
    id?: string | null;
    shortId?: string | null;
  } | null;
  user?: {
    id?: string;
    username?: string | null;
  } | null;
  isOwner?: boolean | null;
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
    storyCardInstructions?: string | null;
    storyCardStoryInformation?: string | null;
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
  storyCardInstructions?: string | null;
  storyCardStoryInformation?: string | null;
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
  unlisted?: boolean | null;
  isPublishedSnapshot?: boolean | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  deletedAt?: string | null;
  tags?: string[] | null;
  user?: {
    id?: string;
    username?: string | null;
  } | null;
  state?: AidScenarioState | null;
}

interface TimedEntry<T> {
  value: T;
  expiresAt: number;
}

const SAVE_USER_SETTINGS_MUTATION = `mutation SaveUserSettings($settings: JSONObject!, $adventureShortId: String) {
  saveSettings(settings: $settings, adventureShortId: $adventureShortId) {
    code
    success
    message
    user {
      id
      settings
    }
  }
}`;

const SCHEMANIX_SETTINGS_TRANSPORT_KEY = "voyage_tts_engine";
const SCHEMANIX_SETTINGS_MARKER = "__schemanix";
const READONLY_USER_SETTINGS_KEYS = new Set([
  "whatsNewAidungeonLastVisitedAt",
  "androidNotificationChannelRegistrations",
  "androidNotificationChannelVersions"
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function decodeSchemanixSettingsEnvelope(rawValue: unknown): Record<string, unknown> | undefined {
  if (typeof rawValue !== "string" || !rawValue.trim().startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(rawValue);
    if (isPlainRecord(parsed) && parsed[SCHEMANIX_SETTINGS_MARKER] === true) {
      const rest: Record<string, unknown> = { ...parsed };
      delete rest[SCHEMANIX_SETTINGS_MARKER];
      return rest;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function projectUserSettings(rawSettings: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const projected: Record<string, unknown> = { ...(rawSettings ?? {}) };
  const decoded = decodeSchemanixSettingsEnvelope(projected[SCHEMANIX_SETTINGS_TRANSPORT_KEY]);
  if (decoded !== undefined) {
    delete projected[SCHEMANIX_SETTINGS_TRANSPORT_KEY];
    projected.schemanix = decoded;
  }
  return projected;
}

function computeCanonicalContainerPath(
  fullPath: string,
  subSegmentsLength: number,
  owner: string | undefined,
  area: "adventures" | "scenarios",
  title: string | null | undefined,
  entityShortId: string
): string | undefined {
  const sanitized = sanitizeSegment(title, entityShortId);
  if (fullPath.startsWith("/home/")) {
    const segs = splitPath(fullPath);
    const containerSegIdx = segs.length - subSegmentsLength - 1;
    if (containerSegIdx >= 3 && segs[containerSegIdx] === entityShortId && sanitized) {
      const updated = [...segs];
      updated[containerSegIdx] = sanitized;
      return `/${updated.join("/")}`;
    }
    return fullPath;
  }
  if (!owner || owner === "unknown") return undefined;
  return `/home/${owner}/${area}/${sanitized}`;
}

type NodeDisplayProps = Pick<VFSStat, "modeTag" | "owner" | "metric" | "metadata">;

type VirtualNode =
  | ({
      kind: "dir";
      entries: VFSDirEntry[];
      jsonContent?: string;
      unbounded?: boolean;
      mtime?: Date;
      entityId?: string;
    } & NodeDisplayProps)
  | ({ kind: "file"; content: string; mtime?: Date; entityId?: string } & NodeDisplayProps)
  | ({ kind: "symlink"; target: string; mtime?: Date; entityId?: string } & NodeDisplayProps);

type AdventureScalarField =
  | "title"
  | "description"
  | "memory"
  | "authorsNote"
  | "instructions"
  | "storySummary"
  | "storyCardInstructions"
  | "storyCardStoryInformation"
  | "thirdPerson";

type ScenarioScalarField =
  | "title"
  | "description"
  | "prompt"
  | "plotEssentials"
  | "authorsNote"
  | "instructions"
  | "storySummary"
  | "storyCardInstructions"
  | "storyCardStoryInformation";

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
      section: "storyCards-root" | "pinned" | "by-type";
      cardType?: string;
      fileName: string;
      field?: string;
    }
  | {
      kind: "adventureScalar";
      contentType: "adventure";
      shortId: string;
      field: AdventureScalarField;
    }
  | {
      kind: "scenarioScalar";
      contentType: "scenario";
      shortId: string;
      field: ScenarioScalarField;
    }
  | {
      kind: "script";
      contentType: "scenario";
      shortId: string;
      fileName: "sharedLibrary" | "onInput" | "onModelContext" | "onOutput";
    }
  | {
      kind: "scriptsJson";
      contentType: "scenario";
      shortId: string;
    }
  | {
      kind: "state";
      contentType: "adventure";
      shortId: string;
      fileName: "gameState";
    }
  | {
      kind: "settings";
    };

const ADVENTURE_SCALAR_FIELDS = new Set<AdventureScalarField>([
  "title",
  "description",
  "memory",
  "authorsNote",
  "instructions",
  "storySummary",
  "storyCardInstructions",
  "storyCardStoryInformation",
  "thirdPerson"
]);

const SCENARIO_SCALAR_FIELDS = new Set<ScenarioScalarField>([
  "title",
  "description",
  "prompt",
  "plotEssentials",
  "authorsNote",
  "instructions",
  "storySummary",
  "storyCardInstructions",
  "storyCardStoryInformation"
]);

const WRITABLE_CARD_FIELDS = new Set([
  "title",
  "type",
  "keys",
  "value",
  "description",
  "isPinned",
  "isSpoiler",
  "showInStoryCards",
  "useForCharacterCreation",
  "factionName"
]);

const BOOLEAN_CARD_FIELDS = new Set([
  "isPinned",
  "isSpoiler",
  "showInStoryCards",
  "useForCharacterCreation"
]);

const READONLY_CARD_FIELDS = new Set(["id", "updatedAt"]);

const SCENARIO_SCRIPT_HOOKS = new Set([
  "sharedLibrary",
  "onInput",
  "onModelContext",
  "onOutput"
]);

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

function parseBooleanText(raw: string, path: string): boolean {
  const trimmed = raw.trim();
  if (/^(true|1)$/i.test(trimmed)) return true;
  if (/^(false|0)$/i.test(trimmed)) return false;
  throw VFSError.einval(path, `EINVAL: expected boolean ('true'/'false') for '${path}'`);
}

function findCardEntry<T extends AidStoryCardLike>(
  entries: ReadonlyArray<{ fileName: string; card: T }>,
  segment: string
): { fileName: string; card: T } | undefined {
  const byName = entries.find((item) => item.fileName === segment);
  if (byName) return byName;
  if (/^(?:0|[1-9]\d*)$/.test(segment)) {
    const idx = Number(segment);
    if (idx >= 0 && idx < entries.length) {
      return entries[idx];
    }
  }
  return undefined;
}

function getStoryCardFieldValue(
  card: AidStoryCardLike,
  field: string
): { value: string; readOnly: boolean } | null {
  switch (field) {
    case "id":
      return { value: String(card.id), readOnly: true };
    case "updatedAt":
      return { value: card.updatedAt ?? "null", readOnly: true };
    case "title":
      return { value: card.title ?? "", readOnly: false };
    case "type":
      return { value: card.type ?? "Custom", readOnly: false };
    case "keys":
      return { value: card.keys ?? "", readOnly: false };
    case "value":
      return { value: card.value ?? "", readOnly: false };
    case "description":
      return { value: card.description ?? "", readOnly: false };
    case "isPinned":
      return { value: String(Boolean(card.isPinned)), readOnly: false };
    case "isSpoiler":
      return { value: String(Boolean(card.isSpoiler)), readOnly: false };
    case "showInStoryCards":
      return {
        value: String(
          card.showInStoryCards !== undefined && card.showInStoryCards !== null
            ? Boolean(card.showInStoryCards)
            : true
        ),
        readOnly: false
      };
    case "useForCharacterCreation":
      return { value: String(Boolean(card.useForCharacterCreation)), readOnly: false };
    case "factionName":
      return { value: card.factionName ?? "null", readOnly: false };
    default:
      return null;
  }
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
  readonly statColumns: ReadonlyArray<DriverStatColumnSpec> = [
    { key: "plays", header: "PLAYS", align: "right", unit: "p", defaultSortDesc: true },
    { key: "actions", aliases: ["acts"], header: "ACTS", align: "right", unit: "a", defaultSortDesc: true },
    { key: "votes", header: "VOTES", align: "right", unit: "v", defaultSortDesc: true },
    { key: "saves", header: "SAVES", align: "right", unit: "s", defaultSortDesc: true },
    { key: "comments", aliases: ["cmts"], header: "CMTS", align: "right", unit: "c", defaultSortDesc: true },
    {
      key: "rating",
      aliases: ["rate"],
      header: "RATE",
      align: "left",
      sortOrder: { everyone: 1, teen: 2, mature: 3, unrated: 4 },
      defaultSortDesc: false
    }
  ];
  readonly flagBadges: ReadonlyArray<DriverFlagBadgeSpec> = [
    { metadataKey: "usesScripts", badge: "+scr", aliases: ["scripts", "usesscripts"] },
    { metadataKey: "thirdPerson", badge: "3p", aliases: ["3p", "thirdperson"] },
    { metadataKey: "pinned", badge: "pin", aliases: ["pin", "pinned"] },
    { metadataKey: "characterCreation", badge: "cc", aliases: ["cc", "charactercreation"] }
  ];
  readonly manualTopics: ReadonlyArray<DriverManualTopicSpec> = [
    {
      name: "aid",
      summary: "AI Dungeon GraphQL Schema Driver VFS layout and workflows",
      synopsis: [
        "cd ~/adventures/active",
        "ls -lH -O plays,actions,votes,flags ~/scenarios",
        "cd /search/scenarios/popular"
      ],
      notes: [
        "Authenticated user creations live under /home/<user>/adventures and /home/<user>/scenarios, with ~/adventures/active symlinked to the active or continue adventure.",
        "Story Cards are projected under storyCards/ as j:rw JSON records with pinned/ and by-type/<Type>/ symlink views.",
        "Public publishing is blocked by default; edits target safe draft state unless explicitly allowed."
      ],
      examples: [
        "ls -lH -O plays,votes,flags ~/scenarios",
        "ls -1 -w 'plays>=1k' -w scripts /search/scenarios/popular",
        "json -r .keys ~/adventures/active/storyCards/Molly",
        "cd $(originof ~/adventures/active)"
      ]
    }
  ];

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
  private adventuresTrashCache?: TimedEntry<AidSearchItem[]>;
  private scenariosTrashCache?: TimedEntry<AidSearchItem[]>;
  private readonly publicUserCache = new Map<string, TimedEntry<AidUserRecord | null>>();
  private readonly creatorCatalogCache = new Map<string, TimedEntry<AidSearchItem[]>>();
  private readonly searchLaneCache = new Map<string, TimedEntry<AidSearchItem[]>>();
  private readonly adventureDetailCache = new Map<string, TimedEntry<AidAdventureDetail | null>>();
  private readonly adventureScriptsCache = new Map<string, TimedEntry<AidAdventureScript[]>>();
  private readonly scenarioDetailCache = new Map<string, TimedEntry<AidScenarioDetail | null>>();
  private readonly scenarioPublishedCache = new Map<string, TimedEntry<AidScenarioDetail | null>>();
  private readonly inflightAdventures = new Map<string, Promise<AidAdventureDetail | null>>();
  private readonly inflightScenarios = new Map<string, Promise<AidScenarioDetail | null>>();
  private readonly containerEpochs = new Map<string, number>();
  private readonly visitedCreators = new Set<string>();
  private readonly visitedSearchTags = new Set<string>([
    "cyberpunk",
    "fantasy",
    "horror",
    "mystery",
    "romance",
    "scifi"
  ]);
  private readonly visitedSearchQueries = new Set<string>();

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

  /**
   * Synchronously invalidates only cached records matching `path` so live polling (`watch`, `tail -f`)
   * observes fresh backend state without flushing unrelated cached entries.
   */
  invalidatePath(path: string): void {
    const norm = normalizePath(path);
    const segments = splitPath(norm);
    if (segments.length === 0) return;

    const findCachedShortId = (items: ReadonlyArray<AidSearchItem> | undefined, seg: string): string => {
      if (items && items.length > 0) {
        return this.resolveShortIdFromItems(items, seg);
      }
      return extractShortIdFromSegment(seg);
    };

    if (segments[0] === "home") {
      if (segments.length === 1) return;
      const userSeg = segments[1];
      const selfUser = this.userCache?.value?.username;
      const isSelf = selfUser ? userSeg.toLowerCase() === selfUser.toLowerCase() : true;

      if (segments.length === 2 || (segments.length === 3 && (segments[2] === "profile" || segments[2] === "settings"))) {
        if (isSelf) {
          this.userCache = undefined;
        }
        this.publicUserCache.delete(userSeg.toLowerCase());
        return;
      }

      const area = segments[2];
      if (area === "trash") {
        if (segments[3] === "adventures") {
          if (segments.length <= 4) {
            this.adventuresTrashCache = undefined;
          } else {
            const sid = findCachedShortId(this.adventuresTrashCache?.value, segments[4]);
            if (sid) this.invalidateAdventure(sid);
          }
        } else if (segments[3] === "scenarios") {
          if (segments.length <= 4) {
            this.scenariosTrashCache = undefined;
          } else {
            const sid = findCachedShortId(this.scenariosTrashCache?.value, segments[4]);
            if (sid) this.invalidateScenario(sid);
          }
        }
        return;
      }

      if (area === "adventures" || area === "scenarios") {
        const isScenario = area === "scenarios";
        if (segments.length === 3) {
          if (isSelf) {
            if (isScenario) this.scenariosCache = undefined;
            else this.adventuresCache = undefined;
          } else {
            this.creatorCatalogCache.delete(`${userSeg.toLowerCase()}:${isScenario ? "scenario" : "adventure"}`);
          }
          return;
        }

        const sub = segments[3];
        if (!isScenario && sub === "active") {
          const activeSid =
            this.getActiveAdventureShortId() ?? this.userCache?.value?.continueAdventure?.shortId;
          if (activeSid) {
            this.invalidateAdventure(activeSid);
          }
          return;
        }

        if (sub === "trash") {
          if (segments.length === 4) {
            if (isScenario) this.scenariosTrashCache = undefined;
            else this.adventuresTrashCache = undefined;
          } else {
            const trashItems = isScenario ? this.scenariosTrashCache?.value : this.adventuresTrashCache?.value;
            const sid = findCachedShortId(trashItems, segments[4]);
            if (sid) {
              if (isScenario) this.invalidateScenario(sid);
              else this.invalidateAdventure(sid);
            }
          }
          return;
        }

        const targetSeg = sub === "by-tag" ? segments[5] : sub;
        if (!targetSeg) return;
        const catalog = isSelf
          ? (isScenario ? this.scenariosCache?.value : this.adventuresCache?.value)
          : this.creatorCatalogCache.get(`${userSeg.toLowerCase()}:${isScenario ? "scenario" : "adventure"}`)?.value;
        const sid = findCachedShortId(catalog, targetSeg);
        if (sid) {
          if (isScenario) this.invalidateScenario(sid);
          else this.invalidateAdventure(sid);
        }
        return;
      }
      return;
    }

    if (segments[0] === "search") {
      if (segments[1] === "by-id" && segments[2]) {
        this.invalidateAdventure(segments[2]);
        this.invalidateScenario(segments[2]);
        return;
      }
      if (segments[1] === "scenarios" && segments[2]) {
        const lane = segments[2];
        if (lane === "popular" || lane === "trending" || lane === "newest") {
          const key = `lane:${lane}`;
          if (segments.length === 3) {
            this.searchLaneCache.delete(key);
          } else if (segments[3]) {
            const sid = findCachedShortId(this.searchLaneCache.get(key)?.value, segments[3]);
            if (sid) this.invalidateScenario(sid);
          }
        } else if ((lane === "by-tag" || lane === "query") && segments[3]) {
          const key = `${lane === "by-tag" ? "tag" : "query"}:${segments[3]}`;
          if (segments.length === 4) {
            this.searchLaneCache.delete(key);
          } else if (segments[4]) {
            const sid = findCachedShortId(this.searchLaneCache.get(key)?.value, segments[4]);
            if (sid) this.invalidateScenario(sid);
          }
        }
      }
    }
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
    this.inflightScenarios.delete(`${shortId}:draft`);
    this.inflightScenarios.delete(`${shortId}:pub`);
    this.scenarioDetailCache.delete(shortId);
    this.scenarioPublishedCache.delete(shortId);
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
      this.adventuresTrashCache = undefined;
    } else {
      this.scenariosCache = undefined;
      this.scenariosTrashCache = undefined;
    }
    for (const key of this.creatorCatalogCache.keys()) {
      if (key.endsWith(`:${contentType}`)) {
        this.creatorCatalogCache.delete(key);
      }
    }
  }

  private async getUser(signal?: AbortSignal): Promise<AidUserRecord | null> {
    const hit = this.getCached(this.userCache);
    if (hit !== undefined) return hit;
    const user = (await this.sdk.getCurrentUser(signal)) as AidUserRecord | null;
    this.userCache = this.makeTimed(user ?? null);
    return user ?? null;
  }

  private async getPublicUser(username: string, signal?: AbortSignal): Promise<AidUserRecord | null> {
    const key = username.toLowerCase();
    const hit = this.getCached(this.publicUserCache.get(key));
    if (hit !== undefined) return hit;
    const user = (await this.sdk.getUserByUsername(username, signal)) as AidUserRecord | null;
    this.publicUserCache.set(key, this.makeTimed(user ?? null));
    return user ?? null;
  }

  async resolveHomeDirectory(signal?: AbortSignal): Promise<{ username: string; homePath: string }> {
    const user = await this.getUser(signal);
    const raw = user?.username?.trim() || "me";
    const username = raw.replace(/[/\\\0]+/g, "_");
    return { username, homePath: `/home/${username}` };
  }

  private async listCatalog(
    contentType: "adventure" | "scenario",
    signal?: AbortSignal
  ): Promise<AidSearchItem[]> {
    const cache = contentType === "adventure" ? this.adventuresCache : this.scenariosCache;
    const hit = this.getCached(cache);
    if (hit !== undefined) return hit;

    let currentUsername: string | undefined;
    try {
      const user = await this.getUser(signal);
      currentUsername = user?.username?.trim() || undefined;
    } catch {
      currentUsername = undefined;
    }

    const input: Record<string, unknown> = {
      isCurrentUser: true,
      contentType,
      limit: this.searchLimit,
      offset: 0
    };
    if (currentUsername) {
      input.username = currentUsername;
    }

    const searchRes = (await this.sdk.searchContent(input, signal)) as {
      items?: AidSearchItem[] | null;
    } | null;

    const items = (searchRes?.items ?? []).filter((item): item is AidSearchItem => {
      if (!item?.shortId) return false;
      if (
        contentType === "scenario" &&
        currentUsername &&
        item.user?.username &&
        item.user.username.toLowerCase() !== currentUsername.toLowerCase()
      ) {
        return false;
      }
      return true;
    });

    const timed = this.makeTimed(items);
    if (contentType === "adventure") {
      this.adventuresCache = timed;
    } else {
      this.scenariosCache = timed;
    }
    return items;
  }

  private async listTrashCatalog(
    contentType: "adventure" | "scenario",
    signal?: AbortSignal
  ): Promise<AidSearchItem[]> {
    const cache =
      contentType === "adventure" ? this.adventuresTrashCache : this.scenariosTrashCache;
    const hit = this.getCached(cache);
    if (hit !== undefined) return hit;

    let currentUsername: string | undefined;
    try {
      const user = await this.getUser(signal);
      currentUsername = user?.username?.trim() || undefined;
    } catch {
      currentUsername = undefined;
    }

    const input: Record<string, unknown> = {
      isCurrentUser: true,
      contentType,
      contentFilters: ["deleted"],
      limit: this.searchLimit,
      offset: 0
    };
    if (currentUsername) {
      input.username = currentUsername;
    }

    const searchRes = (await this.sdk.searchContent(input, signal)) as {
      items?: AidSearchItem[] | null;
    } | null;

    const items = (searchRes?.items ?? []).filter((item): item is AidSearchItem => {
      if (!item?.shortId || !item.deletedAt) return false;
      if (
        contentType === "scenario" &&
        currentUsername &&
        item.user?.username &&
        item.user.username.toLowerCase() !== currentUsername.toLowerCase()
      ) {
        return false;
      }
      return true;
    });

    const timed = this.makeTimed(items);
    if (contentType === "adventure") {
      this.adventuresTrashCache = timed;
    } else {
      this.scenariosTrashCache = timed;
    }
    return items;
  }

  private async listCreatorCatalog(
    username: string,
    contentType: "adventure" | "scenario",
    signal?: AbortSignal
  ): Promise<AidSearchItem[]> {
    const cacheKey = `${username.toLowerCase()}:${contentType}`;
    const hit = this.getCached(this.creatorCatalogCache.get(cacheKey));
    if (hit !== undefined) return hit;

    const searchRes = (await this.sdk.searchContent(
      {
        username,
        profileSurface: true,
        published: true,
        contentType,
        limit: this.searchLimit,
        offset: 0
      },
      signal
    )) as { items?: AidSearchItem[] | null } | null;

    const items = (searchRes?.items ?? []).filter((item): item is AidSearchItem =>
      Boolean(item?.shortId && !item.deletedAt)
    );
    this.creatorCatalogCache.set(cacheKey, this.makeTimed(items));
    return items;
  }

  private async listSearchLane(
    cacheKey: string,
    input: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<AidSearchItem[]> {
    const hit = this.getCached(this.searchLaneCache.get(cacheKey));
    if (hit !== undefined) return hit;

    const searchRes = (await this.sdk.searchContent(
      {
        contentType: "scenario",
        published: true,
        limit: this.searchLimit,
        offset: 0,
        ...input
      },
      signal
    )) as { items?: AidSearchItem[] | null } | null;

    const items = (searchRes?.items ?? []).filter((item): item is AidSearchItem =>
      Boolean(item?.shortId && !item.deletedAt)
    );
    this.searchLaneCache.set(cacheKey, this.makeTimed(items));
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

  private async getScenario(
    shortId: string,
    viewPublished = false,
    signal?: AbortSignal
  ): Promise<AidScenarioDetail | null> {
    if (signal?.aborted) {
      throw VFSError.eintr("", "EINTR: operation aborted");
    }
    const cacheMap = viewPublished ? this.scenarioPublishedCache : this.scenarioDetailCache;
    const hit = this.getCached(cacheMap.get(shortId));
    if (hit !== undefined) return hit;

    const inflightKey = `${shortId}:${viewPublished ? "pub" : "draft"}`;
    let pending = this.inflightScenarios.get(inflightKey);
    if (!pending) {
      const epoch = this.getContainerEpoch("scenario", shortId);
      pending = (this.sdk.getScenario(shortId, viewPublished) as Promise<AidScenarioDetail | null>)
        .then((scn) => {
          const normalized = scn ?? null;
          if (this.getContainerEpoch("scenario", shortId) === epoch) {
            cacheMap.set(shortId, this.makeTimed(normalized));
          }
          return normalized;
        })
        .finally(() => {
          if (this.inflightScenarios.get(inflightKey) === pending) {
            this.inflightScenarios.delete(inflightKey);
          }
        });
      this.inflightScenarios.set(inflightKey, pending);
    }

    return raceWithAbort(pending, signal);
  }

  private async getCurrentUsername(signal?: AbortSignal): Promise<string> {
    try {
      const { username } = await this.resolveHomeDirectory(signal);
      return username;
    } catch {
      return "me";
    }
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

  private async resolveActiveAdventureDir(
    username: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    const targetShortId = await this.resolveActiveShortId(signal);
    if (!targetShortId) return null;

    const items = await this.listCatalog("adventure", signal);
    const liveItems = items.filter((item) => !item.deletedAt);
    const mapped = buildContainerDirMap(liveItems);
    const match = mapped.find((e) => e.item.shortId === targetShortId);
    if (match) {
      return `/home/${username}/adventures/${match.dirName}`;
    }

    const detail = await this.getAdventure(targetShortId, signal);
    if (!detail) return null;
    return `/home/${username}/adventures/${sanitizeSegment(detail.title, detail.shortId)}`;
  }

  private resolveShortIdFromItems(items: ReadonlyArray<AidSearchItem>, segment: string): string {
    const mapped = buildContainerDirMap(items);
    const byDir = mapped.find((e) => e.dirName === segment);
    if (byDir) return byDir.item.shortId;
    const byShortId = items.find((it) => it.shortId === segment);
    if (byShortId) return byShortId.shortId;
    return extractShortIdFromSegment(segment);
  }

  private async resolveShortIdFromSegment(
    contentType: "adventure" | "scenario",
    segment: string,
    signal?: AbortSignal,
    inTrash = false
  ): Promise<string> {
    if (inTrash) {
      const trashed = await this.listTrashCatalog(contentType, signal);
      return this.resolveShortIdFromItems(trashed, segment);
    }
    const items = await this.listCatalog(contentType, signal);
    const live = items.filter((it) => !it.deletedAt);
    return this.resolveShortIdFromItems(live.length > 0 ? live : items, segment);
  }

  private buildContainerEntries(
    items: ReadonlyArray<AidSearchItem>,
    ownerFallback: string | undefined,
    isScenario: boolean
  ): VFSDirEntry[] {
    const mapped = buildContainerDirMap(items);
    return mapped.map(({ dirName, item }) => {
      const mtime = parseDate(item.deletedAt ?? item.editedAt ?? item.updatedAt ?? item.createdAt);
      const modeTag = item.published ? (item.unlisted ? "j:unl" : "j:pub") : "j:prv";
      const owner = item.user?.username ?? ownerFallback;
      const metric = isScenario
        ? { value: item.adventuresPlayed ?? 0, unit: "p" }
        : { value: item.actionCount ?? 0, unit: "a" };
      const canonicalPath =
        owner && owner !== "unknown"
          ? `/home/${owner}/${isScenario ? "scenarios" : "adventures"}/${dirName}`
          : undefined;
      return {
        name: dirName,
        type: "directory" as const,
        size: 0,
        mtime,
        modeTag,
        owner,
        metric,
        metadata: {
          shortId: item.shortId,
          canonicalPath,
          published: Boolean(item.published),
          unlisted: Boolean(item.unlisted),
          rating: item.contentRating ?? undefined,
          usesScripts: item.usesScripts ?? undefined,
          thirdPerson: item.thirdPerson ?? undefined,
          plays: item.adventuresPlayed ?? undefined,
          actions: item.actionCount ?? undefined,
          votes: item.voteCount ?? undefined,
          saves: item.saveCount ?? undefined,
          comments: item.commentCount ?? undefined,
          deletedAt: item.deletedAt ?? undefined,
          tags: item.tags && item.tags.length > 0 ? item.tags : undefined
        },
        entityId: item.shortId
      };
    });
  }

  private buildContainerNodeMeta(
    item: AidSearchItem | undefined,
    fallbackId: string,
    isScenario: boolean,
    publishedFlag?: boolean | null,
    unlistedFlag?: boolean | null,
    ownerName?: string | null
  ): NodeDisplayProps {
    const published = item?.published ?? publishedFlag ?? false;
    const unlisted = item?.unlisted ?? unlistedFlag ?? false;
    const modeTag = published ? (unlisted ? "j:unl" : "j:pub") : "j:prv";
    const metric = item
      ? {
          value: isScenario ? item.adventuresPlayed ?? 0 : item.actionCount ?? 0,
          unit: isScenario ? "p" : "a"
        }
      : undefined;
    return {
      modeTag,
      owner: item?.user?.username ?? ownerName ?? undefined,
      metric,
      metadata: {
        shortId: fallbackId,
        published: Boolean(published),
        unlisted: Boolean(unlisted),
        rating: item?.contentRating ?? undefined,
        usesScripts: item?.usesScripts ?? undefined,
        thirdPerson: item?.thirdPerson ?? undefined,
        plays: item?.adventuresPlayed ?? undefined,
        actions: item?.actionCount ?? undefined,
        votes: item?.voteCount ?? undefined,
        saves: item?.saveCount ?? undefined,
        comments: item?.commentCount ?? undefined,
        deletedAt: item?.deletedAt ?? undefined,
        tags: item?.tags && item.tags.length > 0 ? item.tags : undefined
      }
    };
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
    defaultMtime: Date,
    readOnly = false,
    owner?: string
  ): VirtualNode {
    const cardEntries = buildCardFileMap(cards);
    const jsonMode = readOnly ? "j:ro" : "j:rw";
    const scalarMode = readOnly ? "f:ro" : "f:rw";

    if (subSegments.length === 0) {
      const entries: VFSDirEntry[] = [
        { name: "by-type", type: "directory", size: 0, mtime: defaultMtime, modeTag: "d:dir", owner },
        { name: "pinned", type: "directory", size: 0, mtime: defaultMtime, modeTag: "d:dir", owner }
      ];
      for (const item of cardEntries) {
        const jsonText = serializeStoryCardJson(item.card);
        entries.push({
          name: item.fileName,
          type: "file",
          size: byteLength(jsonText),
          mtime: parseDate(item.card.updatedAt ?? undefined),
          modeTag: jsonMode,
          owner,
          metadata: {
            id: String(item.card.id),
            kind: "record",
            type: item.card.type ?? "Custom",
            pinned: Boolean(item.card.isPinned),
            characterCreation: Boolean(item.card.useForCharacterCreation),
            keys: item.card.keys ?? ""
          },
          entityId: String(item.card.id)
        });
      }
      const collectionJson = toJsonText(cardEntries.map((item) => buildStoryCardJsonObject(item.card)));
      return {
        kind: "dir",
        entries,
        jsonContent: collectionJson,
        mtime: defaultMtime,
        modeTag: jsonMode,
        owner
      };
    }

    const head = subSegments[0];

    if (head === "pinned") {
      const pinned = cardEntries.filter((c) => Boolean(c.card.isPinned));
      if (subSegments.length === 1) {
        return {
          kind: "dir",
          mtime: defaultMtime,
          modeTag: "d:dir",
          unbounded: true,
          owner,
          entries: pinned.map((item) => ({
            name: item.fileName,
            type: "symlink",
            target: `../${item.fileName}`,
            modeTag: "link",
            owner,
            entityId: String(item.card.id)
          }))
        };
      }
      const match = findCardEntry(pinned, subSegments[1]);
      if (!match) throw VFSError.enoent(fullPath);
      if (subSegments.length === 2) {
        return {
          kind: "symlink",
          target: `../${match.fileName}`,
          mtime: parseDate(match.card.updatedAt ?? undefined),
          modeTag: "link",
          owner,
          entityId: String(match.card.id)
        };
      }
      return this.resolveCardsNode(
        cards,
        [match.fileName, ...subSegments.slice(2)],
        fullPath,
        defaultMtime,
        readOnly,
        owner
      );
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
          modeTag: "d:dir",
          unbounded: true,
          owner,
          entries: Array.from(byType.keys())
            .sort()
            .map((typeName) => ({
              name: typeName,
              type: "directory",
              size: 0,
              mtime: defaultMtime,
              modeTag: "d:dir",
              owner
            }))
        };
      }

      const bucket = byType.get(subSegments[1]);
      if (!bucket) throw VFSError.enoent(fullPath);

      if (subSegments.length === 2) {
        return {
          kind: "dir",
          mtime: defaultMtime,
          modeTag: "d:dir",
          unbounded: true,
          owner,
          entries: bucket.map((item) => ({
            name: item.fileName,
            type: "symlink",
            target: `../../${item.fileName}`,
            modeTag: "link",
            owner,
            entityId: String(item.card.id)
          }))
        };
      }

      const match = findCardEntry(bucket, subSegments[2]);
      if (!match) throw VFSError.enoent(fullPath);
      if (subSegments.length === 3) {
        return {
          kind: "symlink",
          target: `../../${match.fileName}`,
          mtime: parseDate(match.card.updatedAt ?? undefined),
          modeTag: "link",
          owner,
          entityId: String(match.card.id)
        };
      }

      return this.resolveCardsNode(
        cards,
        [match.fileName, ...subSegments.slice(3)],
        fullPath,
        defaultMtime,
        readOnly,
        owner
      );
    }

    const match = findCardEntry(cardEntries, head);
    if (!match) throw VFSError.enoent(fullPath);

    if (subSegments.length === 1) {
      const jsonText = serializeStoryCardJson(match.card);
      return {
        kind: "file",
        content: jsonText,
        mtime: parseDate(match.card.updatedAt ?? undefined),
        modeTag: jsonMode,
        owner,
        metadata: {
          id: String(match.card.id),
          kind: "record",
          type: match.card.type ?? "Custom",
          pinned: Boolean(match.card.isPinned),
          characterCreation: Boolean(match.card.useForCharacterCreation),
          keys: match.card.keys ?? ""
        },
        entityId: String(match.card.id)
      };
    }

    if (subSegments.length === 2) {
      const fieldInfo = getStoryCardFieldValue(match.card, subSegments[1]);
      if (!fieldInfo) throw VFSError.enoent(fullPath);
      return {
        kind: "file",
        content: fieldInfo.value,
        mtime: parseDate(match.card.updatedAt ?? undefined),
        modeTag: fieldInfo.readOnly ? "f:ro" : scalarMode,
        owner,
        entityId: String(match.card.id)
      };
    }

    throw VFSError.enoent(fullPath);
  }

  private async resolveAdventureSubtreeByShortId(
    shortId: string,
    subSegments: string[],
    fullPath: string,
    readOnly: boolean,
    catalogItem?: AidSearchItem,
    signal?: AbortSignal,
    fallbackOwner?: string
  ): Promise<VirtualNode> {
    const adv = await this.getAdventure(shortId, signal);
    if (!adv) {
      throw VFSError.enoent(fullPath);
    }

    const mtime = parseDate(adv.editedAt ?? adv.createdAt);
    const scalarMode = readOnly ? "f:ro" : "f:rw";
    const jsonMode = readOnly ? "j:ro" : "j:rw";
    const owner =
      adv.user?.username ??
      catalogItem?.user?.username ??
      fallbackOwner ??
      (adv.isOwner !== false ? await this.getCurrentUsername(signal) : undefined);
    const metaProps = this.buildContainerNodeMeta(
      catalogItem,
      adv.shortId,
      false,
      undefined,
      undefined,
      owner
    );
    const advCanonicalPath = computeCanonicalContainerPath(
      fullPath,
      subSegments.length,
      owner,
      "adventures",
      adv.title,
      adv.shortId
    );
    metaProps.metadata = {
      ...metaProps.metadata,
      canonicalPath: advCanonicalPath,
      originId: adv.scenario?.shortId ?? undefined
    };

    const instructionsText = extractInstructionsText(adv.state?.instructions, adv.instructions);
    const scalarFiles: Record<string, string> = {
      title: adv.title ?? "",
      description: adv.description ?? "",
      memory: adv.memory ?? "",
      authorsNote: adv.authorsNote ?? "",
      instructions: instructionsText,
      storySummary: adv.state?.storySummary ?? "",
      storyCardInstructions: adv.state?.storyCardInstructions ?? "",
      storyCardStoryInformation: adv.state?.storyCardStoryInformation ?? "",
      thirdPerson: String(Boolean(adv.thirdPerson))
    };

    const gameStateText = toJsonText(adv.gameState ?? {});
    const actionWindowText = toJsonText(adv.actionWindow ?? []);
    const advCards = adv.storyCards ?? [];

    if (subSegments.length === 0) {
      const adventureJson = toJsonText({
        id: adv.id,
        publicId: adv.publicId ?? null,
        shortId: adv.shortId,
        scenarioId: adv.scenarioId ?? null,
        title: adv.title ?? "",
        description: adv.description ?? "",
        memory: adv.memory ?? "",
        authorsNote: adv.authorsNote ?? "",
        instructions: instructionsText,
        storySummary: adv.state?.storySummary ?? "",
        storyCardInstructions: adv.state?.storyCardInstructions ?? "",
        storyCardStoryInformation: adv.state?.storyCardStoryInformation ?? "",
        thirdPerson: Boolean(adv.thirdPerson),
        gameState: adv.gameState ?? {},
        storyCards: advCards.map((c) => buildStoryCardJsonObject(c)),
        actionWindow: adv.actionWindow ?? [],
        createdAt: adv.createdAt ?? null,
        editedAt: adv.editedAt ?? null,
        deletedAt: adv.deletedAt ?? null,
        tags: adv.tags ?? []
      });

      return {
        kind: "dir",
        mtime,
        entityId: adv.shortId,
        jsonContent: adventureJson,
        ...metaProps,
        entries: [
          ...Object.entries(scalarFiles).map(([name, text]) => ({
            name,
            type: "file" as const,
            size: byteLength(text),
            mtime,
            modeTag: scalarMode,
            owner
          })),
          { name: "gameState", type: "file", size: byteLength(gameStateText), mtime, modeTag: jsonMode, owner },
          { name: "storyCards", type: "directory", size: 0, mtime, modeTag: jsonMode, owner },
          { name: "scripts", type: "file", size: 0, mtime, modeTag: "j:ro", owner },
          { name: "actionWindow", type: "file", size: byteLength(actionWindowText), mtime, modeTag: "j:ro", owner }
        ]
      };
    }

    const section = subSegments[0];
    if (section === "storyCards") {
      return this.resolveCardsNode(advCards, subSegments.slice(1), fullPath, mtime, readOnly, owner);
    }

    if (section in scalarFiles) {
      if (subSegments.length === 1) {
        return { kind: "file", content: scalarFiles[section], mtime, modeTag: scalarMode, owner };
      }
      throw VFSError.enotdir(fullPath);
    }

    if (section === "gameState" && subSegments.length === 1) {
      return { kind: "file", content: gameStateText, mtime, modeTag: jsonMode, owner };
    }

    if (section === "actionWindow" && subSegments.length === 1) {
      return { kind: "file", content: actionWindowText, mtime, modeTag: "j:ro", owner };
    }

    if (section === "scripts" && subSegments.length === 1) {
      const scripts = await this.getAdventureScripts(adv.shortId, signal);
      return { kind: "file", content: toJsonText(scripts), mtime, modeTag: "j:ro", owner };
    }

    throw VFSError.enoent(fullPath);
  }

  private async resolveScenarioSubtreeByShortId(
    shortId: string,
    subSegments: string[],
    fullPath: string,
    readOnly: boolean,
    viewPublished: boolean,
    catalogItem?: AidSearchItem,
    signal?: AbortSignal,
    fallbackOwner?: string
  ): Promise<VirtualNode> {
    const scn = await this.getScenario(shortId, viewPublished, signal);
    if (!scn) {
      throw VFSError.enoent(fullPath);
    }

    const mtime = parseDate(scn.updatedAt ?? scn.createdAt);
    const state = scn.state ?? {};
    const scalarMode = readOnly ? "f:ro" : "f:rw";
    const jsonMode = readOnly ? "j:ro" : "j:rw";
    const owner = scn.user?.username ?? catalogItem?.user?.username ?? fallbackOwner;
    const metaProps = this.buildContainerNodeMeta(
      catalogItem,
      scn.shortId,
      true,
      scn.published,
      scn.unlisted,
      owner
    );
    const scnCanonicalPath = computeCanonicalContainerPath(
      fullPath,
      subSegments.length,
      owner,
      "scenarios",
      scn.title,
      scn.shortId
    );
    metaProps.metadata = {
      ...metaProps.metadata,
      canonicalPath: scnCanonicalPath
    };

    const instructionsText = extractInstructionsText(state.instructions);
    const scalarFiles: Record<string, string> = {
      title: scn.title ?? "",
      description: scn.description ?? "",
      prompt: state.prompt ?? "",
      plotEssentials: state.plotEssentials ?? "",
      authorsNote: state.authorsNote ?? "",
      instructions: instructionsText,
      storySummary: state.storySummary ?? "",
      storyCardInstructions: state.storyCardInstructions ?? "",
      storyCardStoryInformation: state.storyCardStoryInformation ?? ""
    };

    const scriptsObj = {
      sharedLibrary: state.scripts?.sharedLibrary ?? "",
      onInput: state.scripts?.onInput ?? "",
      onModelContext: state.scripts?.onModelContext ?? "",
      onOutput: state.scripts?.onOutput ?? ""
    };
    const scnCards = state.storyCards ?? [];

    if (subSegments.length === 0) {
      const scenarioJson = toJsonText({
        id: scn.id,
        shortId: scn.shortId,
        title: scn.title ?? "",
        description: scn.description ?? "",
        published: Boolean(scn.published),
        unlisted: Boolean(scn.unlisted),
        prompt: scalarFiles.prompt,
        plotEssentials: scalarFiles.plotEssentials,
        authorsNote: scalarFiles.authorsNote,
        instructions: instructionsText,
        storySummary: scalarFiles.storySummary,
        storyCardInstructions: scalarFiles.storyCardInstructions,
        storyCardStoryInformation: scalarFiles.storyCardStoryInformation,
        storyCards: scnCards.map((c) => buildStoryCardJsonObject(c)),
        scripts: scriptsObj,
        createdAt: scn.createdAt ?? null,
        updatedAt: scn.updatedAt ?? null,
        tags: scn.tags ?? []
      });

      return {
        kind: "dir",
        mtime,
        entityId: scn.shortId,
        jsonContent: scenarioJson,
        ...metaProps,
        entries: [
          ...Object.entries(scalarFiles).map(([name, text]) => ({
            name,
            type: "file" as const,
            size: byteLength(text),
            mtime,
            modeTag: scalarMode,
            owner
          })),
          { name: "storyCards", type: "directory", size: 0, mtime, modeTag: jsonMode, owner },
          { name: "scripts", type: "directory", size: 0, mtime, modeTag: jsonMode, owner }
        ]
      };
    }

    const section = subSegments[0];
    if (section in scalarFiles) {
      if (subSegments.length === 1) {
        return { kind: "file", content: scalarFiles[section], mtime, modeTag: scalarMode, owner };
      }
      throw VFSError.enotdir(fullPath);
    }

    if (section === "storyCards") {
      return this.resolveCardsNode(scnCards, subSegments.slice(1), fullPath, mtime, readOnly, owner);
    }

    if (section === "scripts") {
      const scriptsJson = toJsonText(scriptsObj);
      if (subSegments.length === 1) {
        return {
          kind: "dir",
          mtime,
          modeTag: jsonMode,
          jsonContent: scriptsJson,
          owner,
          entries: Object.entries(scriptsObj).map(([name, text]) => ({
            name,
            type: "file",
            size: byteLength(text),
            mtime,
            modeTag: scalarMode,
            owner,
            metadata: {
              extension: "js",
              mimeType: "application/javascript"
            }
          }))
        };
      }
      if (subSegments.length === 2 && subSegments[1] in scriptsObj) {
        const hookName = subSegments[1] as keyof typeof scriptsObj;
        return {
          kind: "file",
          content: scriptsObj[hookName],
          mtime,
          modeTag: scalarMode,
          owner,
          metadata: {
            extension: "js",
            mimeType: "application/javascript"
          }
        };
      }
      throw VFSError.enoent(fullPath);
    }

    throw VFSError.enoent(fullPath);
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
        modeTag: "d:dir",
        owner: "root",
        entries: [
          { name: "home", type: "directory", size: 0, modeTag: "d:dir", owner: "root" },
          { name: "search", type: "directory", size: 0, modeTag: "d:dir", owner: "root" }
        ]
      };
    }

    const rootSection = segments[0];

    if (rootSection === "home") {
      const currentUsername = await this.getCurrentUsername(signal);
      if (segments.length === 1) {
        const names = new Set<string>([currentUsername, ...this.visitedCreators]);
        return {
          kind: "dir",
          modeTag: "d:dir",
          unbounded: true,
          owner: "root",
          entries: Array.from(names)
            .sort((a, b) => a.localeCompare(b))
            .map((name) => ({ name, type: "directory", size: 0, modeTag: "d:dir", owner: name }))
        };
      }

      const targetUserSeg = segments[1];
      const isSelf = targetUserSeg.toLowerCase() === currentUsername.toLowerCase();

      if (isSelf) {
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
        const settingsText = toJsonText(projectUserSettings(user?.settings));
        const mtime = parseDate(user?.createdAt);

        if (segments.length === 2) {
          return {
            kind: "dir",
            mtime,
            modeTag: "j:rw",
            jsonContent: profileText,
            owner: currentUsername,
            entityId: user?.id,
            entries: [
              { name: "adventures", type: "directory", size: 0, mtime, modeTag: "d:dir", owner: currentUsername },
              { name: "profile", type: "file", size: byteLength(profileText), mtime, modeTag: "j:ro", owner: currentUsername },
              { name: "scenarios", type: "directory", size: 0, mtime, modeTag: "d:dir", owner: currentUsername },
              { name: "settings", type: "file", size: byteLength(settingsText), mtime, modeTag: "j:rw", owner: currentUsername },
              { name: "trash", type: "directory", size: 0, mtime, modeTag: "d:dir", owner: currentUsername }
            ]
          };
        }

        const area = segments[2];
        if (area === "profile" && segments.length === 3) {
          return { kind: "file", content: profileText, mtime, modeTag: "j:ro", owner: currentUsername, entityId: user?.id };
        }
        if (area === "settings" && segments.length === 3) {
          return { kind: "file", content: settingsText, mtime, modeTag: "j:rw", owner: currentUsername, entityId: user?.id };
        }
        if (area === "trash") {
          if (segments.length === 3) {
            return {
              kind: "dir",
              mtime,
              modeTag: "d:dir",
              unbounded: true,
              owner: currentUsername,
              entries: [
                { name: "adventures", type: "symlink", target: "../adventures/trash", modeTag: "link", owner: currentUsername },
                { name: "scenarios", type: "symlink", target: "../scenarios/trash", modeTag: "link", owner: currentUsername }
              ]
            };
          }
          const trashArea = segments[3];
          if (trashArea === "adventures" || trashArea === "scenarios") {
            if (segments.length === 4 && !followFinalSymlink) {
              return { kind: "symlink", target: `../${trashArea}/trash`, modeTag: "link", owner: currentUsername };
            }
            const rest = segments.slice(4);
            const targetAbs = joinPath(`/home/${currentUsername}/${trashArea}/trash`, ...rest);
            return this.resolveNode(targetAbs, followFinalSymlink, signal, depth + 1);
          }
          throw VFSError.enoent(norm);
        }

        if (area === "adventures" || area === "scenarios") {
          const contentType = area === "adventures" ? "adventure" : "scenario";
          const isScenario = contentType === "scenario";
          const items = await this.listCatalog(contentType, signal);
          const liveItems = items.filter((item) => !item.deletedAt);
          const byTag = this.buildTagIndex(items);

          if (segments.length === 3) {
            const entries: VFSDirEntry[] = [];
            if (!isScenario) {
              const activeTarget = await this.resolveActiveAdventureDir(currentUsername, signal);
              if (activeTarget) {
                entries.push({ name: "active", type: "symlink", target: activeTarget, modeTag: "link", owner: currentUsername });
              }
            }
            entries.push({ name: "by-tag", type: "directory", size: 0, modeTag: "d:dir", owner: currentUsername });
            entries.push({ name: "trash", type: "directory", size: 0, modeTag: "d:dir", owner: currentUsername });
            entries.push(...this.buildContainerEntries(liveItems, currentUsername, isScenario));
            return { kind: "dir", modeTag: "d:dir", unbounded: true, owner: currentUsername, entries };
          }

          const sub = segments[3];
          if (!isScenario && sub === "active") {
            const activeTarget = await this.resolveActiveAdventureDir(currentUsername, signal);
            if (!activeTarget) throw VFSError.enoent(norm);
            if (segments.length === 4 && !followFinalSymlink) {
              return { kind: "symlink", target: activeTarget, modeTag: "link", owner: currentUsername };
            }
            const rest = segments.slice(4);
            const redirected = rest.length > 0 ? joinPath(activeTarget, ...rest) : activeTarget;
            return this.resolveNode(redirected, followFinalSymlink, signal, depth + 1);
          }

          if (sub === "trash") {
            const trashItems = await this.listTrashCatalog(contentType, signal);
            if (segments.length === 4) {
              return {
                kind: "dir",
                modeTag: "d:dir",
                unbounded: true,
                owner: currentUsername,
                entries: this.buildContainerEntries(trashItems, currentUsername, isScenario)
              };
            }
            const shortId = this.resolveShortIdFromItems(trashItems, segments[4]);
            const catItem = trashItems.find((it) => it.shortId === shortId);
            const resolvedSub = isScenario
              ? await this.resolveScenarioSubtreeByShortId(
                  shortId,
                  segments.slice(5),
                  norm,
                  false,
                  false,
                  catItem,
                  signal,
                  currentUsername
                )
              : await this.resolveAdventureSubtreeByShortId(
                  shortId,
                  segments.slice(5),
                  norm,
                  false,
                  catItem,
                  signal,
                  currentUsername
                );
            if (resolvedSub.kind === "symlink" && followFinalSymlink) {
              const targetAbs = resolvedSub.target.startsWith("/")
                ? normalizePath(resolvedSub.target)
                : joinPath(dirname(norm), resolvedSub.target);
              return this.resolveNode(targetAbs, true, signal, depth + 1);
            }
            return resolvedSub;
          }

          if (sub === "by-tag") {
            if (segments.length === 4) {
              return {
                kind: "dir",
                modeTag: "d:dir",
                unbounded: true,
                owner: currentUsername,
                entries: Array.from(byTag.keys())
                  .sort()
                  .map((tag) => ({ name: tag, type: "directory", size: 0, modeTag: "d:dir", owner: currentUsername }))
              };
            }
            const tagBucket = byTag.get(segments[4]);
            if (!tagBucket) throw VFSError.enoent(norm);
            const tagMapped = buildContainerDirMap(tagBucket);
            if (segments.length === 5) {
              return {
                kind: "dir",
                modeTag: "d:dir",
                unbounded: true,
                owner: currentUsername,
                entries: tagMapped.map(({ dirName, item }) => ({
                  name: dirName,
                  type: "symlink",
                  target: `../../${dirName}`,
                  modeTag: "link",
                  owner: item.user?.username ?? currentUsername,
                  entityId: item.shortId
                }))
              };
            }
            const match = tagMapped.find(
              (entry) => entry.dirName === segments[5] || entry.item.shortId === segments[5]
            );
            if (!match) throw VFSError.enoent(norm);
            const liveMapped = buildContainerDirMap(liveItems);
            const targetDir =
              liveMapped.find((e) => e.item.shortId === match.item.shortId)?.dirName ?? match.dirName;
            if (segments.length === 6 && !followFinalSymlink) {
              return {
                kind: "symlink",
                target: `../../${targetDir}`,
                modeTag: "link",
                owner: match.item.user?.username ?? currentUsername,
                entityId: match.item.shortId
              };
            }
            const targetAbs = `/home/${currentUsername}/${area}/${targetDir}`;
            const rest = segments.slice(6);
            return this.resolveNode(
              rest.length > 0 ? joinPath(targetAbs, ...rest) : targetAbs,
              followFinalSymlink,
              signal,
              depth + 1
            );
          }

          const shortId = this.resolveShortIdFromItems(liveItems, sub);
          const catItem = liveItems.find((it) => it.shortId === shortId);
          const resolvedSub = isScenario
            ? await this.resolveScenarioSubtreeByShortId(
                shortId,
                segments.slice(4),
                norm,
                false,
                false,
                catItem,
                signal,
                currentUsername
              )
            : await this.resolveAdventureSubtreeByShortId(
                shortId,
                segments.slice(4),
                norm,
                false,
                catItem,
                signal,
                currentUsername
              );
          if (resolvedSub.kind === "symlink" && followFinalSymlink) {
            const targetAbs = resolvedSub.target.startsWith("/")
              ? normalizePath(resolvedSub.target)
              : joinPath(dirname(norm), resolvedSub.target);
            return this.resolveNode(targetAbs, true, signal, depth + 1);
          }
          return resolvedSub;
        }

        throw VFSError.enoent(norm);
      }

      // Autofs-like public creator directory: /home/<other_username>
      const pubUser = await this.getPublicUser(targetUserSeg, signal);
      if (!pubUser) {
        throw VFSError.enoent(norm);
      }
      const canonicalUser = pubUser.username || targetUserSeg;
      this.visitedCreators.add(canonicalUser);

      const profileText = toJsonText({
        id: pubUser.id,
        publicId: pubUser.publicId ?? null,
        username: canonicalUser,
        createdAt: pubUser.createdAt ?? null,
        publishedCreationsCount: pubUser.publishedCreationsCount ?? 0
      });
      const userMtime = parseDate(pubUser.createdAt);

      if (segments.length === 2) {
        return {
          kind: "dir",
          mtime: userMtime,
          modeTag: "j:ro",
          jsonContent: profileText,
          owner: canonicalUser,
          entityId: pubUser.id,
          entries: [
            { name: "adventures", type: "directory", size: 0, mtime: userMtime, modeTag: "d:dir", owner: canonicalUser },
            { name: "profile", type: "file", size: byteLength(profileText), mtime: userMtime, modeTag: "j:ro", owner: canonicalUser },
            { name: "scenarios", type: "directory", size: 0, mtime: userMtime, modeTag: "d:dir", owner: canonicalUser }
          ]
        };
      }

      const area = segments[2];
      if (area === "profile" && segments.length === 3) {
        return { kind: "file", content: profileText, mtime: userMtime, modeTag: "j:ro", owner: canonicalUser, entityId: pubUser.id };
      }

      if (area === "adventures" || area === "scenarios") {
        const isScenario = area === "scenarios";
        const items = await this.listCreatorCatalog(
          canonicalUser,
          isScenario ? "scenario" : "adventure",
          signal
        );
        if (segments.length === 3) {
          return {
            kind: "dir",
            modeTag: "d:dir",
            unbounded: true,
            owner: canonicalUser,
            entries: this.buildContainerEntries(items, canonicalUser, isScenario)
          };
        }
        const shortId = this.resolveShortIdFromItems(items, segments[3]);
        const catItem = items.find((it) => it.shortId === shortId);
        const resolvedSub = isScenario
          ? await this.resolveScenarioSubtreeByShortId(
              shortId,
              segments.slice(4),
              norm,
              true,
              true,
              catItem,
              signal,
              canonicalUser
            )
          : await this.resolveAdventureSubtreeByShortId(
              shortId,
              segments.slice(4),
              norm,
              true,
              catItem,
              signal,
              canonicalUser
            );
        if (resolvedSub.kind === "symlink" && followFinalSymlink) {
          const targetAbs = resolvedSub.target.startsWith("/")
            ? normalizePath(resolvedSub.target)
            : joinPath(dirname(norm), resolvedSub.target);
          return this.resolveNode(targetAbs, true, signal, depth + 1);
        }
        return resolvedSub;
      }

      throw VFSError.enoent(norm);
    }

    if (rootSection === "search") {
      if (segments.length === 1) {
        return {
          kind: "dir",
          modeTag: "d:dir",
          unbounded: true,
          owner: "root",
          entries: [
            { name: "by-id", type: "directory", size: 0, modeTag: "d:dir", owner: "root" },
            { name: "scenarios", type: "directory", size: 0, modeTag: "d:dir", owner: "root" }
          ]
        };
      }

      if (segments[1] === "by-id") {
        if (segments.length === 2) {
          return { kind: "dir", modeTag: "d:dir", unbounded: true, owner: "root", entries: [] };
        }
        const targetId = segments[2];
        const rest = segments.slice(3);
        const scn = await this.getScenario(targetId, true, signal).catch(() => null);
        if (scn) {
          const resolved = await this.resolveScenarioSubtreeByShortId(
            targetId,
            rest,
            norm,
            true,
            true,
            undefined,
            signal
          );
          if (resolved.kind === "symlink" && followFinalSymlink) {
            const targetAbs = resolved.target.startsWith("/")
              ? normalizePath(resolved.target)
              : joinPath(dirname(norm), resolved.target);
            return this.resolveNode(targetAbs, true, signal, depth + 1);
          }
          return resolved;
        }
        const adv = await this.getAdventure(targetId, signal).catch(() => null);
        if (adv) {
          const resolved = await this.resolveAdventureSubtreeByShortId(
            targetId,
            rest,
            norm,
            true,
            undefined,
            signal
          );
          if (resolved.kind === "symlink" && followFinalSymlink) {
            const targetAbs = resolved.target.startsWith("/")
              ? normalizePath(resolved.target)
              : joinPath(dirname(norm), resolved.target);
            return this.resolveNode(targetAbs, true, signal, depth + 1);
          }
          return resolved;
        }
        throw VFSError.enoent(norm);
      }

      if (segments[1] === "scenarios") {
        if (segments.length === 2) {
          return {
            kind: "dir",
            modeTag: "d:dir",
            unbounded: true,
            owner: "root",
            entries: [
              { name: "by-tag", type: "directory", size: 0, modeTag: "d:dir", owner: "root" },
              { name: "newest", type: "directory", size: 0, modeTag: "d:dir", owner: "root" },
              { name: "popular", type: "directory", size: 0, modeTag: "d:dir", owner: "root" },
              { name: "query", type: "directory", size: 0, modeTag: "d:dir", owner: "root" },
              { name: "trending", type: "directory", size: 0, modeTag: "d:dir", owner: "root" }
            ]
          };
        }

        const lane = segments[2];
        let items: AidSearchItem[] | null = null;
        let containerOffset = 3;

        if (lane === "popular" || lane === "trending" || lane === "newest") {
          items = await this.listSearchLane(`lane:${lane}`, { sortOrder: lane }, signal);
          containerOffset = 3;
        } else if (lane === "by-tag") {
          if (segments.length === 3) {
            return {
              kind: "dir",
              modeTag: "d:dir",
              unbounded: true,
              owner: "root",
              entries: Array.from(this.visitedSearchTags)
                .sort()
                .map((tag) => ({ name: tag, type: "directory", size: 0, modeTag: "d:dir", owner: "root" }))
            };
          }
          const tag = segments[3];
          this.visitedSearchTags.add(tag);
          items = await this.listSearchLane(
            `tag:${tag}`,
            { tags: [tag], sortOrder: "popular" },
            signal
          );
          containerOffset = 4;
        } else if (lane === "query") {
          if (segments.length === 3) {
            return {
              kind: "dir",
              modeTag: "d:dir",
              unbounded: true,
              owner: "root",
              entries: Array.from(this.visitedSearchQueries)
                .sort()
                .map((q) => ({ name: q, type: "directory", size: 0, modeTag: "d:dir", owner: "root" }))
            };
          }
          const term = segments[3];
          this.visitedSearchQueries.add(term);
          items = await this.listSearchLane(`query:${term}`, { searchTerm: term }, signal);
          containerOffset = 4;
        }

        if (!items) {
          throw VFSError.enoent(norm);
        }

        if (segments.length === containerOffset) {
          return {
            kind: "dir",
            modeTag: "d:dir",
            unbounded: true,
            owner: "root",
            entries: this.buildContainerEntries(items, "unknown", true)
          };
        }

        const shortId = this.resolveShortIdFromItems(items, segments[containerOffset]);
        const catItem = items.find((it) => it.shortId === shortId);
        const resolved = await this.resolveScenarioSubtreeByShortId(
          shortId,
          segments.slice(containerOffset + 1),
          norm,
          true,
          true,
          catItem,
          signal
        );
        if (resolved.kind === "symlink" && followFinalSymlink) {
          const targetAbs = resolved.target.startsWith("/")
            ? normalizePath(resolved.target)
            : joinPath(dirname(norm), resolved.target);
          return this.resolveNode(targetAbs, true, signal, depth + 1);
        }
        return resolved;
      }

      throw VFSError.enoent(norm);
    }

    throw VFSError.enoent(norm);
  }

  /**
   * Parses a virtual AID path under `/home/<self>/...` into a mutable target descriptor.
   */
  private async parseMutableTarget(rawPath: string, signal?: AbortSignal): Promise<ParsedTarget> {
    const norm = normalizePath(rawPath);
    const segments = splitPath(norm);

    if (segments[0] === "search") {
      throw VFSError.erofs(rawPath);
    }

    if (segments.length < 3 || segments[0] !== "home") {
      throw VFSError.enotsup("mutate", rawPath);
    }

    const currentUsername = await this.getCurrentUsername(signal);
    if (segments[1].toLowerCase() !== currentUsername.toLowerCase()) {
      throw VFSError.erofs(rawPath);
    }

    const area = segments[2];
    if (area === "settings") {
      if (segments.length === 3) {
        return { kind: "settings" };
      }
      throw VFSError.enotdir(rawPath);
    }
    if (area === "profile") {
      throw VFSError.erofs(rawPath);
    }
    if (segments.length < 4) {
      throw VFSError.enotsup("mutate", rawPath);
    }
    if (area === "trash") {
      const trashArea = segments[3];
      if (trashArea === "adventures" || trashArea === "scenarios") {
        const delegatedPath = joinPath(
          `/home/${currentUsername}/${trashArea}/trash`,
          ...segments.slice(4)
        );
        return this.parseMutableTarget(delegatedPath, signal);
      }
      throw VFSError.enotsup("mutate trash root", rawPath);
    }
    if (area !== "adventures" && area !== "scenarios") {
      throw VFSError.enotsup("mutate", rawPath);
    }

    const contentType = area === "adventures" ? "adventure" : "scenario";
    let inTrash = false;
    let rawSegment = segments[3];
    let rest = segments.slice(4);
    let shortId: string;

    if (contentType === "adventure" && rawSegment === "active") {
      const resolved = await this.resolveActiveShortId(signal);
      if (!resolved) throw VFSError.enoent(rawPath);
      shortId = resolved;
    } else if (rawSegment === "trash") {
      if (segments.length < 5) {
        throw VFSError.enotsup("mutate trash root", rawPath);
      }
      inTrash = true;
      rawSegment = segments[4];
      rest = segments.slice(5);
      shortId = await this.resolveShortIdFromSegment(contentType, rawSegment, signal, true);
    } else if (rawSegment === "by-tag") {
      if (segments.length < 6) {
        throw VFSError.enotsup("mutate by-tag directory", rawPath);
      }
      rawSegment = segments[5];
      rest = segments.slice(6);
      shortId = await this.resolveShortIdFromSegment(contentType, rawSegment, signal);
    } else {
      shortId = await this.resolveShortIdFromSegment(contentType, rawSegment, signal);
    }

    if (rest.length === 0) {
      return { kind: "container", contentType, shortId, rawSegment, inTrash };
    }

    const section = rest[0];

    if (contentType === "adventure" && (section === "actionWindow" || section === "scripts")) {
      throw VFSError.erofs(rawPath);
    }

    if (section === "storyCards") {
      if (rest.length === 2 && rest[1] !== "pinned" && rest[1] !== "by-type") {
        return {
          kind: "card",
          contentType,
          shortId,
          section: "storyCards-root",
          fileName: rest[1]
        };
      }
      if (rest.length === 3 && rest[1] !== "pinned" && rest[1] !== "by-type") {
        return {
          kind: "card",
          contentType,
          shortId,
          section: "storyCards-root",
          fileName: rest[1],
          field: rest[2]
        };
      }
      if ((rest.length === 3 || rest.length === 4) && rest[1] === "pinned") {
        return {
          kind: "card",
          contentType,
          shortId,
          section: "pinned",
          fileName: rest[2],
          field: rest.length === 4 ? rest[3] : undefined
        };
      }
      if ((rest.length === 4 || rest.length === 5) && rest[1] === "by-type") {
        return {
          kind: "card",
          contentType,
          shortId,
          section: "by-type",
          cardType: rest[2],
          fileName: rest[3],
          field: rest.length === 5 ? rest[4] : undefined
        };
      }
      throw VFSError.enotsup("mutate storyCards path", rawPath);
    }

    if (contentType === "adventure") {
      if (rest.length === 1 && ADVENTURE_SCALAR_FIELDS.has(section as AdventureScalarField)) {
        return {
          kind: "adventureScalar",
          contentType: "adventure",
          shortId,
          field: section as AdventureScalarField
        };
      }
      if (rest.length === 1 && section === "gameState") {
        return {
          kind: "state",
          contentType: "adventure",
          shortId,
          fileName: "gameState"
        };
      }
      throw VFSError.enotsup("write", rawPath);
    }

    if (rest.length === 1 && SCENARIO_SCALAR_FIELDS.has(section as ScenarioScalarField)) {
      return {
        kind: "scenarioScalar",
        contentType: "scenario",
        shortId,
        field: section as ScenarioScalarField
      };
    }

    if (section === "scripts" && rest.length === 1) {
      return {
        kind: "scriptsJson",
        contentType: "scenario",
        shortId
      };
    }

    if (
      section === "scripts" &&
      rest.length === 2 &&
      SCENARIO_SCRIPT_HOOKS.has(rest[1])
    ) {
      return {
        kind: "script",
        contentType: "scenario",
        shortId,
        fileName: rest[1] as "sharedLibrary" | "onInput" | "onModelContext" | "onOutput"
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
    const scn = await this.getScenario(shortId, false, signal);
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
    const extra = {
      modeTag: node.modeTag,
      owner: node.owner,
      metric: node.metric,
      metadata: node.metadata
    };
    if (node.kind === "dir") {
      return {
        type: "directory",
        size: node.jsonContent !== undefined ? byteLength(node.jsonContent) : 0,
        mtime,
        entityId: node.entityId,
        ...extra
      };
    }
    if (node.kind === "symlink") {
      return {
        type: "symlink",
        size: byteLength(node.target),
        mtime,
        target: node.target,
        entityId: node.entityId,
        ...extra
      };
    }
    return {
      type: "file",
      size: byteLength(node.content),
      mtime,
      entityId: node.entityId,
      ...extra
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
      if (node.jsonContent !== undefined) {
        return encoding === "binary" ? textEncoder.encode(node.jsonContent) : node.jsonContent;
      }
      if (node.unbounded) {
        throw VFSError.e2big(path);
      }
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

    if (target.kind === "settings") {
      let nextProjected: Record<string, unknown>;
      try {
        const parsed = JSON.parse(text);
        if (!isPlainRecord(parsed)) {
          throw new Error("Expected JSON object");
        }
        nextProjected = parsed;
      } catch (err) {
        throw VFSError.einval(
          path,
          `EINVAL: Invalid JSON for settings: ${err instanceof Error ? err.message : String(err)}`
        );
      }

      const user = await this.getUser(signal);
      const prevRaw: Record<string, unknown> = isPlainRecord(user?.settings)
        ? { ...user.settings }
        : {};
      const prevProjected = projectUserSettings(prevRaw);

      // Translate `settings.schemanix` into the repurposed string transport key (`voyage_tts_engine`)
      // and diff against previous values so read-only AID keys are not needlessly resent.
      const nextRaw: Record<string, unknown> = { ...nextProjected };
      const hasSchemanixNext = "schemanix" in nextRaw;
      const nextSchemanixVal = nextRaw.schemanix;
      delete nextRaw.schemanix;
      if (hasSchemanixNext && nextSchemanixVal !== null && nextSchemanixVal !== undefined) {
        if (!isPlainRecord(nextSchemanixVal)) {
          throw VFSError.einval(path, "EINVAL: settings.schemanix must be a JSON object");
        }
        nextRaw[SCHEMANIX_SETTINGS_TRANSPORT_KEY] = JSON.stringify({
          [SCHEMANIX_SETTINGS_MARKER]: true,
          ...nextSchemanixVal
        });
      } else if (
        !(SCHEMANIX_SETTINGS_TRANSPORT_KEY in nextRaw) &&
        "schemanix" in prevProjected
      ) {
        nextRaw[SCHEMANIX_SETTINGS_TRANSPORT_KEY] = null;
      }

      const patch: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(nextRaw)) {
        if (READONLY_USER_SETTINGS_KEYS.has(key)) continue;
        if (JSON.stringify(val) !== JSON.stringify(prevRaw[key])) {
          patch[key] = val;
        }
      }
      for (const key of Object.keys(prevRaw)) {
        if (READONLY_USER_SETTINGS_KEYS.has(key)) continue;
        if (!(key in nextRaw)) {
          patch[key] = null;
        }
      }

      if (Object.keys(patch).length === 0) {
        return;
      }

      const res = await this.sdk.request<{
        saveSettings?: {
          code?: string | null;
          success?: boolean | null;
          message?: string | null;
          user?: { id?: string; settings?: Record<string, unknown> | null } | null;
        } | null;
      }>("SaveUserSettings", SAVE_USER_SETTINGS_MUTATION, { settings: patch }, signal);

      const outcome = res?.saveSettings;
      if (outcome && outcome.success === false) {
        throw VFSError.einval(path, outcome.message || "Failed to save settings");
      }

      if (this.userCache?.value) {
        const mergedSettings = isPlainRecord(outcome?.user?.settings)
          ? outcome.user.settings
          : { ...prevRaw, ...patch };
        for (const [k, v] of Object.entries(mergedSettings)) {
          if (v === null) {
            delete mergedSettings[k];
          }
        }
        this.userCache = {
          ...this.userCache,
          value: {
            ...this.userCache.value,
            settings: mergedSettings
          }
        };
      } else {
        this.invalidatePath(path);
      }
      return;
    }

    if (target.kind === "card") {
      const cards = await this.getContainerCards(target.contentType, target.shortId, path, signal);
      const cardEntries = buildCardFileMap(cards);
      const existing = findCardEntry(cardEntries, target.fileName);

      if (target.field) {
        if (!existing) throw VFSError.enoent(path);
        if (READONLY_CARD_FIELDS.has(target.field)) {
          throw VFSError.erofs(path);
        }
        if (!WRITABLE_CARD_FIELDS.has(target.field)) {
          throw VFSError.enoent(path);
        }

        const updates: Record<string, unknown> = { contentType: target.contentType };
        if (BOOLEAN_CARD_FIELDS.has(target.field)) {
          updates[target.field] = parseBooleanText(text, path);
        } else {
          updates[target.field] = text;
        }

        const res = await this.sdk.updateStoryCard(
          target.shortId,
          existing.card as SdkStoryCardLike,
          updates,
          signal
        );

        const authoritativeCard: AidStoryCardLike = res?.storyCard
          ? {
              ...existing.card,
              ...res.storyCard,
              ...(target.field === "isSpoiler" ||
              target.field === "showInStoryCards" ||
              target.field === "factionName"
                ? { [target.field]: updates[target.field] }
                : {})
            }
          : {
              ...existing.card,
              [target.field]: updates[target.field]
            };

        if (
          !this.applyCachedCardUpdate(target.contentType, target.shortId, (list) =>
            list.map((c) => (c.id === existing.card.id ? authoritativeCard : c))
          )
        ) {
          this.invalidateContainer(target.contentType, target.shortId);
        }
        this.emitMutation(target.contentType, target.shortId, "card", "write", path);
        return;
      }

      const rawTitleFromSegment = unsanitizeSegment(target.fileName);
      const inferredType = target.section === "by-type" ? target.cardType : undefined;
      const inferredPinned = target.section === "pinned" ? true : undefined;

      let parsed;
      if (text.trim() === "") {
        parsed = {
          title: existing?.card.title ?? rawTitleFromSegment,
          type: inferredType ?? existing?.card.type ?? "Custom",
          keys: existing?.card.keys ?? rawTitleFromSegment.toLowerCase(),
          value: "",
          description: existing?.card.description ?? "",
          isPinned: inferredPinned ?? Boolean(existing?.card.isPinned),
          useForCharacterCreation: Boolean(existing?.card.useForCharacterCreation)
        };
      } else {
        try {
          parsed = parseStoryCardJson(text);
        } catch (err) {
          throw VFSError.einval(path, err instanceof Error ? err.message : String(err));
        }
      }

      if (existing) {
        const nextTitle = parsed.title || existing.card.title || rawTitleFromSegment;
        const nextType = inferredType ?? (parsed.type || existing.card.type || "Custom");
        const nextDescription = parsed.description ?? existing.card.description ?? "";
        const nextPinned = inferredPinned ?? (parsed.isPinned ?? Boolean(existing.card.isPinned));
        const nextCharCreate =
          parsed.useForCharacterCreation ?? Boolean(existing.card.useForCharacterCreation);

        const res = await this.sdk.updateStoryCard(
          target.shortId,
          existing.card as SdkStoryCardLike,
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
          parsed.id && sanitizeSegment(parsed.title) !== target.fileName
            ? rawTitleFromSegment
            : parsed.title || rawTitleFromSegment;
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
      if (target.kind === "adventureScalar") {
        switch (target.field) {
          case "title":
            await this.sdk.updateAdventureDetails({ shortId: target.shortId, title: text }, signal);
            this.invalidateAdventure(target.shortId);
            this.invalidateCatalog("adventure");
            this.emitMutation("adventure", target.shortId, "container", "write", path);
            return;
          case "description":
            await this.sdk.updateAdventureDetails({ shortId: target.shortId, description: text }, signal);
            this.invalidateAdventure(target.shortId);
            this.invalidateCatalog("adventure");
            this.emitMutation("adventure", target.shortId, "context", "write", path);
            return;
          case "memory":
            await this.sdk.updateAdventurePlot({ shortId: target.shortId, memory: text }, signal);
            this.invalidateAdventure(target.shortId);
            this.emitMutation("adventure", target.shortId, "context", "write", path);
            return;
          case "authorsNote":
            await this.sdk.updateAdventurePlot({ shortId: target.shortId, authorsNote: text }, signal);
            this.invalidateAdventure(target.shortId);
            this.emitMutation("adventure", target.shortId, "context", "write", path);
            return;
          case "thirdPerson": {
            const thirdPerson = parseBooleanText(text, path);
            await this.sdk.updateAdventurePlot({ shortId: target.shortId, thirdPerson }, signal);
            this.invalidateAdventure(target.shortId);
            this.emitMutation("adventure", target.shortId, "context", "write", path);
            return;
          }
          case "instructions": {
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
          case "storySummary":
          case "storyCardInstructions":
          case "storyCardStoryInformation":
            await this.sdk.updateAdventureState(
              { shortId: target.shortId, state: { [target.field]: text } },
              signal
            );
            this.invalidateAdventure(target.shortId);
            this.emitMutation("adventure", target.shortId, "context", "write", path);
            return;
        }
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
            `EINVAL: Invalid JSON for gameState: ${err instanceof Error ? err.message : String(err)}`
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
    if (target.kind === "scenarioScalar") {
      switch (target.field) {
        case "title":
          await this.sdk.updateScenario({ shortId: target.shortId, title: text }, signal);
          this.invalidateScenario(target.shortId);
          this.invalidateCatalog("scenario");
          this.emitMutation("scenario", target.shortId, "container", "write", path);
          return;
        case "description":
          await this.sdk.updateScenario({ shortId: target.shortId, description: text }, signal);
          this.invalidateScenario(target.shortId);
          this.invalidateCatalog("scenario");
          this.emitMutation("scenario", target.shortId, "context", "write", path);
          return;
        case "prompt":
          await this.sdk.updateScenario({ shortId: target.shortId, prompt: text }, signal);
          this.invalidateScenario(target.shortId);
          this.emitMutation("scenario", target.shortId, "prompt", "write", path);
          return;
        case "plotEssentials":
          await this.sdk.updateScenario({ shortId: target.shortId, memory: text }, signal);
          this.invalidateScenario(target.shortId);
          this.emitMutation("scenario", target.shortId, "context", "write", path);
          return;
        case "authorsNote":
          await this.sdk.updateScenario({ shortId: target.shortId, authorsNote: text }, signal);
          this.invalidateScenario(target.shortId);
          this.emitMutation("scenario", target.shortId, "context", "write", path);
          return;
        case "instructions":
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
        case "storySummary":
        case "storyCardInstructions":
        case "storyCardStoryInformation":
          await this.sdk.updateScenario(
            {
              shortId: target.shortId,
              [target.field]: text,
              details: { [target.field]: text }
            },
            signal
          );
          this.invalidateScenario(target.shortId);
          this.emitMutation("scenario", target.shortId, "context", "write", path);
          return;
      }
    }

    if (target.kind === "scriptsJson") {
      let parsedObj: Record<string, unknown>;
      try {
        const val = JSON.parse(text);
        if (!val || typeof val !== "object" || Array.isArray(val)) {
          throw new Error("Expected JSON object");
        }
        parsedObj = val as Record<string, unknown>;
      } catch (err) {
        throw VFSError.einval(
          path,
          `EINVAL: Invalid JSON for scripts: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      const scn = await this.getScenario(target.shortId, false, signal);
      if (!scn) throw VFSError.enoent(path);
      const existing = scn.state?.scripts ?? {};
      await this.sdk.updateScenarioScripts(
        target.shortId,
        {
          sharedLibrary:
            typeof parsedObj.sharedLibrary === "string"
              ? parsedObj.sharedLibrary
              : existing.sharedLibrary ?? "",
          onInput:
            typeof parsedObj.onInput === "string" ? parsedObj.onInput : existing.onInput ?? "",
          onModelContext:
            typeof parsedObj.onModelContext === "string"
              ? parsedObj.onModelContext
              : existing.onModelContext ?? "",
          onOutput:
            typeof parsedObj.onOutput === "string" ? parsedObj.onOutput : existing.onOutput ?? ""
        },
        signal
      );
      this.invalidateScenario(target.shortId);
      this.emitMutation("scenario", target.shortId, "script", "write", path);
      return;
    }

    if (target.kind === "script") {
      const scn = await this.getScenario(target.shortId, false, signal);
      if (!scn) throw VFSError.enoent(path);
      const existing = scn.state?.scripts ?? {};

      await this.sdk.updateScenarioScripts(
        target.shortId,
        {
          sharedLibrary: existing.sharedLibrary ?? "",
          onInput: existing.onInput ?? "",
          onModelContext: existing.onModelContext ?? "",
          onOutput: existing.onOutput ?? "",
          [target.fileName]: text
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
      if (oldTarget.field || newTarget.field) {
        throw VFSError.enotsup("rename storyCard field", oldPath);
      }
      if (
        oldTarget.contentType !== newTarget.contentType ||
        oldTarget.shortId !== newTarget.shortId
      ) {
        throw VFSError.enotsup("cross-container rename", oldPath);
      }

      const cards = await this.getContainerCards(
        oldTarget.contentType,
        oldTarget.shortId,
        oldPath,
        signal
      );
      const cardEntries = buildCardFileMap(cards);
      const existing = findCardEntry(cardEntries, oldTarget.fileName);
      if (!existing) throw VFSError.enoent(oldPath);

      const updates: Record<string, unknown> = {
        contentType: oldTarget.contentType
      };
      if (newTarget.fileName !== oldTarget.fileName) {
        updates.title = unsanitizeSegment(newTarget.fileName);
      }
      if (newTarget.section === "by-type" && newTarget.cardType) {
        updates.type = newTarget.cardType;
      } else if (newTarget.section === "pinned") {
        updates.isPinned = true;
      } else if (newTarget.section === "storyCards-root" && oldTarget.section === "pinned") {
        updates.isPinned = false;
      }

      const res = await this.sdk.updateStoryCard(
        oldTarget.shortId,
        existing.card as SdkStoryCardLike,
        updates,
        signal
      );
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
        const newTitle = unsanitizeSegment(rawTitle || newTarget.rawSegment);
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
      if (target.field) {
        throw VFSError.enotsup("unlink storyCard field", path);
      }
      const cards = await this.getContainerCards(target.contentType, target.shortId, path, signal);
      const cardEntries = buildCardFileMap(cards);
      const existing = findCardEntry(cardEntries, target.fileName);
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

  async resolveEntity(id: string, signal?: AbortSignal): Promise<string | null> {
    const cleanId = id.trim();
    if (!cleanId || cleanId.includes("/")) return null;

    const findDirNameInItems = (
      items: ReadonlyArray<AidSearchItem>,
      shortId: string,
      fallbackTitle?: string | null
    ): string => {
      const mapped = buildContainerDirMap(items);
      const hit = mapped.find((e) => e.item.shortId === shortId);
      return hit ? hit.dirName : sanitizeSegment(fallbackTitle, shortId);
    };

    const scn = await this.getScenario(cleanId, true, signal).catch(() => null);
    if (scn) {
      const owner = scn.user?.username;
      if (owner) {
        const currentUsername = await this.getCurrentUsername(signal);
        if (owner.toLowerCase() === currentUsername.toLowerCase()) {
          if (scn.deletedAt) {
            const trashed = await this.listTrashCatalog("scenario", signal).catch(() => []);
            const dirName = findDirNameInItems(trashed, scn.shortId, scn.title);
            return `/home/${currentUsername}/scenarios/trash/${dirName}`;
          }
          const items = (await this.listCatalog("scenario", signal).catch(() => [])).filter(
            (i) => !i.deletedAt
          );
          const dirName = findDirNameInItems(items, scn.shortId, scn.title);
          return `/home/${currentUsername}/scenarios/${dirName}`;
        }
        const items = await this.listCreatorCatalog(owner, "scenario", signal).catch(() => []);
        const dirName = findDirNameInItems(items, scn.shortId, scn.title);
        return `/home/${owner}/scenarios/${dirName}`;
      }
      return `/search/by-id/${scn.shortId}`;
    }

    const adv = await this.getAdventure(cleanId, signal).catch(() => null);
    if (adv) {
      const currentUsername = await this.getCurrentUsername(signal);
      const owner = adv.user?.username ?? (adv.isOwner !== false ? currentUsername : undefined);
      if (owner) {
        if (owner.toLowerCase() === currentUsername.toLowerCase()) {
          if (adv.deletedAt) {
            const trashed = await this.listTrashCatalog("adventure", signal).catch(() => []);
            const dirName = findDirNameInItems(trashed, adv.shortId, adv.title);
            return `/home/${currentUsername}/adventures/trash/${dirName}`;
          }
          const items = (await this.listCatalog("adventure", signal).catch(() => [])).filter(
            (i) => !i.deletedAt
          );
          const dirName = findDirNameInItems(items, adv.shortId, adv.title);
          return `/home/${currentUsername}/adventures/${dirName}`;
        }
        return `/home/${owner}/adventures/${sanitizeSegment(adv.title, adv.shortId)}`;
      }
      return `/search/by-id/${adv.shortId}`;
    }

    return null;
  }
}
