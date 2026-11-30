import { AIDClient, auth, config } from "aid-connector";
import { loadCliEnv } from "./env.js";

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
