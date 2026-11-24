import yaml from "js-yaml";
import type { GraphQLTransport } from "@schemanix/core";

export const AID_DEFAULT_ENDPOINT = "https://api.aidungeon.com/graphql";

export interface AidDriverOptions {
  transport: GraphQLTransport;
  endpoint?: string;
  activeAdventureShortId?: string;
  allowPublish?: boolean;
}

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
 * Parses YAML virtual file text back into a StoryCard record.
 */
export function parseStoryCardYaml(yamlText: string): StoryCardYamlRecord {
  const parsed = getYamlEngine().load(yamlText);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid StoryCard YAML: expected an object mapping");
  }
  const obj = parsed as Record<string, unknown>;
  return {
    id: obj.id !== undefined ? String(obj.id) : undefined,
    title: typeof obj.title === "string" ? obj.title : "",
    type: typeof obj.type === "string" ? obj.type : "Custom",
    keys: typeof obj.keys === "string" ? obj.keys : "",
    value: typeof obj.value === "string" ? obj.value : "",
    description: typeof obj.description === "string" ? obj.description : undefined,
    isPinned: obj.isPinned !== undefined ? Boolean(obj.isPinned) : false,
    useForCharacterCreation:
      obj.useForCharacterCreation !== undefined ? Boolean(obj.useForCharacterCreation) : undefined
  };
}

/**
 * Safety guard blocking accidental public scenario publishing unless explicitly forced.
 */
export function assertPublishAllowed(query: string, force = false): void {
  if (query.includes("publishScenario") && !force) {
    throw new Error(
      "[AidDriver] SAFETY GUARD: Execution of 'publishScenario' was blocked. " +
        "Scenario edits default to unpublished draft state (viewPublished: false). " +
        "Pass force=true explicitly to publish."
    );
  }
}
