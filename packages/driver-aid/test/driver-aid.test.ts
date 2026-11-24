import { describe, expect, it } from "vitest";
import {
  AID_DEFAULT_ENDPOINT,
  assertPublishAllowed,
  parseStoryCardYaml,
  serializeStoryCardYaml
} from "@schemanix/driver-aid";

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
});
