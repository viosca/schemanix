import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "aid-connector";

/**
 * Loads CLI environment variables from `.env` and `~/.config/schemanix/.env`
 * (and optional `aid-connector` locations).
 */
export function loadCliEnv(cwd = process.cwd()): void {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(cwd, ".env"),
    path.join(os.homedir(), ".config", "schemanix", ".env"),
    path.resolve(cwd, "submodules", "aid-connector", ".env"),
    path.resolve(moduleDir, "..", "..", "..", "submodules", "aid-connector", ".env"),
    path.resolve(cwd, "..", "aid-connector", ".env"),
    path.resolve(moduleDir, "..", "..", "..", "aid-connector", ".env"),
    path.resolve(moduleDir, "..", "..", "..", "..", "aid-connector", ".env")
  ];

  config.loadEnvFromPaths?.(candidates);
}
