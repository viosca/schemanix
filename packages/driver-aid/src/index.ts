import yaml from "js-yaml";

export * from "./slug.js";
export * from "./queries.js";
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
  useForCharacterCreation?: boolean;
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

/**
 * Serializes an AI Dungeon StoryCard into clean YAML text for VFS virtual files.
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
 * Parses YAML virtual file text back into a StoryCard record, accepting
 * standard camelCase keys as well as capitalized/legacy aliases (Title, Entry, Pinned).
 */
export function parseStoryCardYaml(yamlText: string): StoryCardYamlRecord {
  const parsed = getYamlEngine().load(yamlText);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid StoryCard YAML: expected an object mapping");
  }
  const obj = parsed as Record<string, unknown>;

  const rawId = pickField(obj, "id");
  const rawTitle = pickField(obj, "title");
  const rawType = pickField(obj, "type");
  const rawKeys = pickField(obj, "keys", "triggers");
  const rawValue = pickField(obj, "value", "entry");
  const rawDesc = pickField(obj, "description");
  const rawPinned = pickField(obj, "isPinned", "pinned");
  const rawCharCreate = pickField(obj, "useForCharacterCreation");

  return {
    id: rawId !== undefined && rawId !== null ? String(rawId) : undefined,
    title: typeof rawTitle === "string" ? rawTitle : rawTitle !== undefined ? String(rawTitle) : "",
    type: typeof rawType === "string" ? rawType : "Custom",
    keys: typeof rawKeys === "string" ? rawKeys : Array.isArray(rawKeys) ? rawKeys.join(", ") : "",
    value: typeof rawValue === "string" ? rawValue : "",
    description: typeof rawDesc === "string" ? rawDesc : undefined,
    isPinned: rawPinned !== undefined ? Boolean(rawPinned) : false,
    useForCharacterCreation: rawCharCreate !== undefined ? Boolean(rawCharCreate) : undefined
  };
}
