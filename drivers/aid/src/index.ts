import yaml from "js-yaml";
import type { AidStoryCardLike } from "./slug.js";

export * from "./slug.js";
export * from "./queries.js";
export * from "./images.js";
export * from "./AidDriver.js";
export { assertPublishAllowed } from "aid-connector/sdk";

export const AID_DEFAULT_ENDPOINT = "https://api.aidungeon.com/graphql";

export interface StoryCardYamlRecord {
  id?: string;
  title: string;
  type: string;
  keys: string;
  value: string;
  description?: string;
  isPinned?: boolean;
  isSpoiler?: boolean;
  showInStoryCards?: boolean;
  useForCharacterCreation?: boolean;
  factionName?: string;
  updatedAt?: string;
}

function getYamlEngine(): typeof yaml {
  const globalYaml = (globalThis as { jsyaml?: typeof yaml }).jsyaml;
  return globalYaml ?? yaml;
}

function pickField(obj: Record<string, unknown>, ...names: string[]): unknown {
  for (const name of names) {
    if (obj[name] !== undefined) return obj[name];
  }
  const lowerMap = new Map<string, unknown>();
  for (const [k, v] of Object.entries(obj)) {
    lowerMap.set(k.toLowerCase(), v);
  }
  for (const name of names) {
    const hit = lowerMap.get(name.toLowerCase());
    if (hit !== undefined) return hit;
  }
  return undefined;
}

function normalizeStoryCardObject(obj: Record<string, unknown>): StoryCardYamlRecord {
  const rawId = pickField(obj, "id");
  const rawTitle = pickField(obj, "title");
  const rawType = pickField(obj, "type");
  const rawKeys = pickField(obj, "keys", "triggers");
  const rawValue = pickField(obj, "value", "entry");
  const rawDesc = pickField(obj, "description");
  const rawPinned = pickField(obj, "isPinned", "pinned");
  const rawSpoiler = pickField(obj, "isSpoiler");
  const rawShowInCards = pickField(obj, "showInStoryCards");
  const rawCharCreate = pickField(obj, "useForCharacterCreation");
  const rawFaction = pickField(obj, "factionName");
  const rawUpdatedAt = pickField(obj, "updatedAt");

  return {
    id: rawId !== undefined && rawId !== null ? String(rawId) : undefined,
    title: typeof rawTitle === "string" ? rawTitle : rawTitle !== undefined && rawTitle !== null ? String(rawTitle) : "",
    type: typeof rawType === "string" ? rawType : "Custom",
    keys: typeof rawKeys === "string" ? rawKeys : Array.isArray(rawKeys) ? rawKeys.join(", ") : "",
    value: typeof rawValue === "string" ? rawValue : "",
    description: typeof rawDesc === "string" ? rawDesc : undefined,
    isPinned: rawPinned !== undefined ? Boolean(rawPinned) : false,
    isSpoiler: rawSpoiler !== undefined ? Boolean(rawSpoiler) : undefined,
    showInStoryCards: rawShowInCards !== undefined ? Boolean(rawShowInCards) : undefined,
    useForCharacterCreation: rawCharCreate !== undefined ? Boolean(rawCharCreate) : undefined,
    factionName: typeof rawFaction === "string" ? rawFaction : undefined,
    updatedAt: typeof rawUpdatedAt === "string" ? rawUpdatedAt : undefined
  };
}

/**
 * Builds the canonical GraphQL-native StoryCard JSON payload object.
 */
export function buildStoryCardJsonObject(card: AidStoryCardLike): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: String(card.id),
    title: card.title ?? "",
    type: card.type ?? "Custom",
    keys: card.keys ?? "",
    value: card.value ?? "",
    description: card.description ?? "",
    isPinned: Boolean(card.isPinned),
    isSpoiler: Boolean(card.isSpoiler),
    showInStoryCards: card.showInStoryCards !== undefined && card.showInStoryCards !== null ? Boolean(card.showInStoryCards) : true,
    useForCharacterCreation: Boolean(card.useForCharacterCreation),
    factionName: card.factionName ?? null,
    updatedAt: card.updatedAt ?? null
  };
  return payload;
}

/**
 * Serializes an AI Dungeon StoryCard into GraphQL-native pretty JSON.
 */
export function serializeStoryCardJson(card: AidStoryCardLike): string {
  return JSON.stringify(buildStoryCardJsonObject(card), null, 2) + "\n";
}

/**
 * Parses a JSON StoryCard document back into a normalized StoryCard record.
 */
export function parseStoryCardJson(jsonText: string): StoryCardYamlRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`Invalid StoryCard JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid StoryCard JSON: expected a JSON object");
  }
  return normalizeStoryCardObject(parsed as Record<string, unknown>);
}

/**
 * Serializes an AI Dungeon StoryCard into clean YAML text (for YAML tools/views).
 */
export function serializeStoryCardYaml(card: StoryCardYamlRecord): string {
  const payload: Record<string, unknown> = {};
  if (card.id !== undefined) payload.id = String(card.id);
  payload.title = card.title;
  payload.type = card.type || "Custom";
  payload.keys = card.keys || "";
  if (card.description) payload.description = card.description;
  payload.isPinned = Boolean(card.isPinned);
  if (card.useForCharacterCreation !== undefined) {
    payload.useForCharacterCreation = Boolean(card.useForCharacterCreation);
  }
  payload.value = card.value || "";

  return getYamlEngine().dump(payload, { lineWidth: 100, noRefs: true });
}

/**
 * Parses YAML text back into a StoryCard record, accepting standard camelCase keys
 * as well as capitalized/legacy aliases (Title, Entry, Pinned).
 */
export function parseStoryCardYaml(yamlText: string): StoryCardYamlRecord {
  const parsed = getYamlEngine().load(yamlText);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid StoryCard YAML: expected an object mapping");
  }
  return normalizeStoryCardObject(parsed as Record<string, unknown>);
}
