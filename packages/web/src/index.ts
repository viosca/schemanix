import type { SchemanixDriver } from "@schemanix/core";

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
