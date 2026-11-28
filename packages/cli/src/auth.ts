import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AIDClient, auth, config } from "aid-connector";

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

export function createAidClient(options: { endpoint?: string; token?: string; allowPublish?: boolean } = {}): AIDClient {
  loadCliEnv();
  return new AIDClient({
    endpoint: options.endpoint || config.graphqlEndpoint,
    token: options.token || undefined,
    allowPublish: options.allowPublish
  });
}

export async function resolveAidAuthHeader(options: { explicitToken?: string } = {}): Promise<string> {
  loadCliEnv();
  if (options.explicitToken) {
    return auth.formatFirebaseHeader(options.explicitToken);
  }
  return auth.getAuthHeader();
}

export { AIDClient, auth, config };
