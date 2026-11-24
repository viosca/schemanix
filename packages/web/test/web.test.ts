import { describe, expect, it } from "vitest";
import { DEFAULT_TOGGLE_HOTKEY, resolveWebConfig } from "@schemanix/web";

describe("@schemanix/web", () => {
  it("exports default hotkey and keyboard-trap defaults", () => {
    expect(DEFAULT_TOGGLE_HOTKEY).toBe("Alt+Ctrl+`");
    const cfg = resolveWebConfig();
    expect(cfg.hotkey).toBe(DEFAULT_TOGGLE_HOTKEY);
    expect(cfg.trapKeyboardEvents).toBe(true);
    expect(cfg.mountRoot).toBe("/");
  });
});
