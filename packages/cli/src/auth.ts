import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_FIREBASE_API_KEY = "AIzaSyCnvo_XFPmAabrDkOKBRpbivp5UH8r_3mg";
const FIREBASE_SIGN_IN_URL = "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword";

let cachedToken: string | null = null;
let cachedExpiresAt = 0;

function parseEnvFile(filePath: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  if (!fs.existsSync(filePath)) return parsed;

  const content = fs.readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    parsed[key] = val;
  }
  return parsed;
}

/**
 * Loads environment variables read-only from .env candidates without mutating external files.
 */
export function loadCliEnv(cwd = process.cwd()): Record<string, string> {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(cwd, ".env"),
    path.join(os.homedir(), ".config", "schemanix", ".env"),
    path.resolve(cwd, "..", "aid-connector", ".env"),
    path.resolve(moduleDir, "..", "..", "..", "aid-connector", ".env")
  ];

  const env: Record<string, string> = {};
  for (const filePath of candidates) {
    try {
      const loaded = parseEnvFile(filePath);
      for (const [k, v] of Object.entries(loaded)) {
        if (!(k in env)) {
          env[k] = v;
        }
      }
    } catch {
      // Ignore unreadable candidate .env files
    }
  }

  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) {
      env[k] = v;
    }
  }

  return env;
}

export function isJwtExpired(token: string, nowMs = Date.now()): boolean {
  try {
    const raw = token.replace(/^firebase\s+/i, "").replace(/^bearer\s+/i, "").trim();
    const parts = raw.split(".");
    if (parts.length !== 3) return false;
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as {
      exp?: number;
    };
    if (!payload.exp) return false;
    return nowMs >= payload.exp * 1000 - 60_000;
  } catch {
    return false;
  }
}

export function formatFirebaseHeader(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return "";
  if (/^(firebase|bearer)\s+/i.test(trimmed)) {
    return `firebase ${trimmed.replace(/^(firebase|bearer)\s+/i, "")}`;
  }
  return `firebase ${trimmed}`;
}

export interface AuthResolverOptions {
  explicitToken?: string;
  env?: Record<string, string>;
  fetchImpl?: typeof fetch;
}

/**
 * Resolves a valid `firebase <jwt>` Authorization header for AI Dungeon GraphQL requests.
 */
export async function resolveAidAuthHeader(options: AuthResolverOptions = {}): Promise<string> {
  if (options.explicitToken) {
    return formatFirebaseHeader(options.explicitToken);
  }

  const env = options.env ?? loadCliEnv();
  const envToken = env.AID_TOKEN || env.AID_ACCESS_TOKEN || "";
  if (envToken && !isJwtExpired(envToken)) {
    return formatFirebaseHeader(envToken);
  }

  if (cachedToken && Date.now() < cachedExpiresAt) {
    return formatFirebaseHeader(cachedToken);
  }

  const email = env.AID_EMAIL || "";
  const password = env.AID_PASSWORD || "";
  if (email && password) {
    const apiKey = env.AID_FIREBASE_API_KEY || DEFAULT_FIREBASE_API_KEY;
    const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const res = await fetchFn(`${FIREBASE_SIGN_IN_URL}?key=${apiKey}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://play.aidungeon.com",
        Referer: "https://play.aidungeon.com/"
      },
      body: JSON.stringify({
        email,
        password,
        returnSecureToken: true
      })
    });

    const data = (await res.json()) as {
      idToken?: string;
      expiresIn?: string;
      error?: { message?: string };
    };
    if (!res.ok || !data.idToken) {
      throw new Error(`Firebase sign-in failed (${res.status}): ${data.error?.message ?? res.statusText}`);
    }

    cachedToken = data.idToken;
    const ttlSec = Number.parseInt(data.expiresIn ?? "3600", 10);
    cachedExpiresAt = Date.now() + Math.max(60, ttlSec - 60) * 1000;
    return formatFirebaseHeader(cachedToken);
  }

  return "";
}
