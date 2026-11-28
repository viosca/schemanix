import crypto from "node:crypto";

export interface WebDavLock {
  token: string;
  path: string;
  scope: "exclusive" | "shared";
  type: "write";
  depth: "0" | "infinity";
  owner?: string;
  timeoutSeconds: number;
  expiresAt: number;
}

export interface LockManagerOptions {
  defaultTimeoutSeconds?: number;
  maxTimeoutSeconds?: number;
  now?: () => number;
}

function parseTimeoutHeader(header: string | undefined, defaultSec: number, maxSec: number): number {
  if (!header) return defaultSec;
  const parts = header.split(",");
  for (const raw of parts) {
    const part = raw.trim();
    if (/^infinite$/i.test(part)) {
      return maxSec;
    }
    const match = part.match(/^Second-(\d+)$/i);
    if (match) {
      const val = Number(match[1]);
      if (Number.isFinite(val) && val > 0) {
        return Math.min(maxSec, val);
      }
    }
  }
  return defaultSec;
}

function normalizeLockPath(osPath: string): string {
  const trimmed = osPath.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

/**
 * Extracts lock tokens (`opaquelocktoken:...`) referenced in an RFC 4918 `If` header.
 */
export function extractIfTokens(ifHeader: string | undefined): string[] {
  if (!ifHeader) return [];
  const tokens: string[] = [];
  const re = /<([^>\s]+)>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(ifHeader)) !== null) {
    if (match[1].startsWith("opaquelocktoken:")) {
      tokens.push(match[1]);
    }
  }
  return tokens;
}

export function normalizeLockTokenHeader(header: string | undefined): string | null {
  if (!header) return null;
  const stripped = header.trim().replace(/^<|>$/g, "");
  return stripped || null;
}

/**
 * In-memory RFC 4918 Class 2 lock manager for Windows Explorer and editor WebDAV clients.
 */
export class WebDavLockManager {
  private readonly defaultTimeoutSeconds: number;
  private readonly maxTimeoutSeconds: number;
  private readonly now: () => number;
  private readonly locks = new Map<string, WebDavLock>();

  constructor(options: LockManagerOptions = {}) {
    this.defaultTimeoutSeconds = Math.max(1, options.defaultTimeoutSeconds ?? 600);
    this.maxTimeoutSeconds = Math.max(this.defaultTimeoutSeconds, options.maxTimeoutSeconds ?? 3600);
    this.now = options.now ?? (() => Date.now());
  }

  private pruneExpired(): void {
    const t = this.now();
    for (const [token, lock] of this.locks.entries()) {
      if (t >= lock.expiresAt) {
        this.locks.delete(token);
      }
    }
  }

  getLocksForPath(osPath: string): WebDavLock[] {
    this.pruneExpired();
    const norm = normalizeLockPath(osPath);
    const matches: WebDavLock[] = [];
    for (const lock of this.locks.values()) {
      if (lock.path === norm) {
        matches.push(lock);
        continue;
      }
      if (lock.depth === "infinity") {
        const prefix = lock.path === "/" ? "/" : `${lock.path}/`;
        if (norm.startsWith(prefix)) {
          matches.push(lock);
        }
      }
    }
    return matches;
  }

  acquire(
    osPath: string,
    opts: {
      scope?: "exclusive" | "shared";
      depth?: "0" | "infinity";
      owner?: string;
      timeoutHeader?: string;
      ifHeader?: string;
    } = {}
  ): { ok: true; lock: WebDavLock; refreshed: boolean } | { ok: false; status: 423 } {
    this.pruneExpired();
    const norm = normalizeLockPath(osPath);
    const scope = opts.scope ?? "exclusive";
    const depth = opts.depth === "0" ? "0" : "infinity";
    const timeoutSeconds = parseTimeoutHeader(
      opts.timeoutHeader,
      this.defaultTimeoutSeconds,
      this.maxTimeoutSeconds
    );
    const suppliedTokens = extractIfTokens(opts.ifHeader);

    // Refresh existing lock if caller supplied a valid token via If header
    for (const tok of suppliedTokens) {
      const existing = this.locks.get(tok);
      if (existing && (existing.path === norm || (existing.depth === "infinity" && norm.startsWith(`${existing.path}/`)))) {
        existing.timeoutSeconds = timeoutSeconds;
        existing.expiresAt = this.now() + timeoutSeconds * 1000;
        return { ok: true, lock: existing, refreshed: true };
      }
    }

    const active = this.getLocksForPath(norm);
    for (const existing of active) {
      if (existing.scope === "exclusive" || scope === "exclusive") {
        return { ok: false, status: 423 };
      }
    }

    const token = `opaquelocktoken:${crypto.randomUUID()}`;
    const lock: WebDavLock = {
      token,
      path: norm,
      scope,
      type: "write",
      depth,
      owner: opts.owner,
      timeoutSeconds,
      expiresAt: this.now() + timeoutSeconds * 1000
    };
    this.locks.set(token, lock);
    return { ok: true, lock, refreshed: false };
  }

  unlock(osPath: string, lockTokenHeader: string | undefined): "ok" | "missing" | "not_found" {
    this.pruneExpired();
    const token = normalizeLockTokenHeader(lockTokenHeader);
    if (!token) return "missing";
    const lock = this.locks.get(token);
    if (!lock) return "not_found";
    const norm = normalizeLockPath(osPath);
    if (lock.path !== norm) {
      return "not_found";
    }
    this.locks.delete(token);
    return "ok";
  }

  canModify(osPath: string, ifHeader: string | undefined): boolean {
    const active = this.getLocksForPath(osPath);
    if (active.length === 0) return true;
    const supplied = new Set(extractIfTokens(ifHeader));
    if (supplied.size === 0) return false;
    return active.some((lock) => supplied.has(lock.token));
  }

  clear(): void {
    this.locks.clear();
  }
}
