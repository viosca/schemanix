import { describe, expect, it } from "vitest";
import {
  DEFAULT_TOGGLE_HOTKEY,
  createBrowserAidAuth,
  resolveWebConfig
} from "@schemanix/web";

describe("@schemanix/web", () => {
  it("exports default hotkey, keyboard-trap defaults, and BrowserAidAuth", () => {
    expect(DEFAULT_TOGGLE_HOTKEY).toBe("Alt+Ctrl+`");
    const cfg = resolveWebConfig();
    expect(cfg.hotkey).toBe(DEFAULT_TOGGLE_HOTKEY);
    expect(cfg.trapKeyboardEvents).toBe(true);
    expect(cfg.mountRoot).toBe("/");

    const auth = createBrowserAidAuth();
    expect(auth.apiEndpoint).toBe("https://api.aidungeon.com/graphql");
  });
});
