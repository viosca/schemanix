import type { SchemanixDriver } from "@schemanix/core";
import { BrowserAidAuth, type BrowserAidAuthOptions } from "aid-connector/browser-auth";

export * from "./local-fs-driver.js";
export * from "./styles.js";
export * from "./readline.js";
export * from "./modal.js";
export * from "./aid-bridge.js";

export const SCHEMANIX_WEB_VERSION = "0.6.1";
export const DEFAULT_TOGGLE_HOTKEY = "Alt+Ctrl+`";

export interface SchemanixWebConfig {
  hotkey?: string;
  trapKeyboardEvents?: boolean;
  mountRoot?: string;
  driver?: SchemanixDriver;
}

/**
 * Resolves normalized web modal options with keyboard event trapping enabled by default.
 */
export function resolveWebConfig(config: SchemanixWebConfig = {}): Required<Omit<SchemanixWebConfig, "driver">> & {
  driver?: SchemanixDriver;
} {
  return {
    hotkey: config.hotkey ?? DEFAULT_TOGGLE_HOTKEY,
    trapKeyboardEvents: config.trapKeyboardEvents ?? true,
    mountRoot: config.mountRoot ?? "/",
    driver: config.driver
  };
}

/**
 * Creates a browser-safe AI Dungeon token resolver backed by `aid-connector/browser-auth`.
 */
export function createBrowserAidAuth(options?: BrowserAidAuthOptions): BrowserAidAuth {
  return new BrowserAidAuth(options);
}

export { BrowserAidAuth, type BrowserAidAuthOptions };
