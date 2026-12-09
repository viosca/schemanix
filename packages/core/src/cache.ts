import { dirname, normalizePath } from "./path.js";
import type { VFSDirEntry, VFSStat } from "./index.js";

export interface InodeCacheOptions {
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * TTL-aware LRU cache for VFS inode metadata, directory listings, symlinks,
 * and virtualPath -> backendEntityId mappings.
 */
export class InodeCache {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly entityIds = new Map<string, string>();
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(options: InodeCacheOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 1000);
    this.ttlMs = Math.max(0, options.ttlMs ?? 30_000);
    this.now = options.now ?? (() => Date.now());
  }

  get<T>(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (this.now() >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs = this.ttlMs): void {
    if (ttlMs <= 0) return;
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {
      value,
      expiresAt: this.now() + ttlMs
    });
  }

  /**
   * Returns a cached value if fresh, or deduplicates concurrent `loader()` calls for the same key.
   */
  async getOrLoad<T>(key: string, loader: () => Promise<T>, ttlMs = this.ttlMs): Promise<T> {
    const cached = this.get<T>(key);
    if (cached !== undefined) return cached;

    const pending = this.inFlight.get(key) as Promise<T> | undefined;
    if (pending) return pending;

    const promise = loader()
      .then((value) => {
        this.set(key, value, ttlMs);
        return value;
      })
      .finally(() => {
        if (this.inFlight.get(key) === promise) {
          this.inFlight.delete(key);
        }
      });

    this.inFlight.set(key, promise);
    return promise;
  }

  getStat(path: string): VFSStat | undefined {
    return this.get<VFSStat>(`stat:${normalizePath(path)}`);
  }

  setStat(path: string, stat: VFSStat, ttlMs?: number): void {
    const norm = normalizePath(path);
    this.set(`stat:${norm}`, stat, ttlMs);
    if (stat.entityId) {
      this.setEntityId(norm, stat.entityId);
    }
  }

  getLstat(path: string): VFSStat | undefined {
    return this.get<VFSStat>(`lstat:${normalizePath(path)}`);
  }

  setLstat(path: string, stat: VFSStat, ttlMs?: number): void {
    const norm = normalizePath(path);
    this.set(`lstat:${norm}`, stat, ttlMs);
    if (stat.entityId) {
      this.setEntityId(norm, stat.entityId);
    }
  }

  getDir(path: string): VFSDirEntry[] | undefined {
    return this.get<VFSDirEntry[]>(`dir:${normalizePath(path)}`);
  }

  setDir(path: string, entries: VFSDirEntry[], ttlMs?: number): void {
    const norm = normalizePath(path);
    this.set(`dir:${norm}`, entries, ttlMs);
    for (const entry of entries) {
      if (entry.entityId) {
        const childPath = norm === "/" ? `/${entry.name}` : `${norm}/${entry.name}`;
        this.setEntityId(childPath, entry.entityId);
      }
    }
  }

  getLink(path: string): string | undefined {
    return this.get<string>(`link:${normalizePath(path)}`);
  }

  setLink(path: string, target: string, ttlMs?: number): void {
    this.set(`link:${normalizePath(path)}`, target, ttlMs);
  }

  setEntityId(virtualPath: string, entityId: string): void {
    this.entityIds.set(normalizePath(virtualPath), entityId);
  }

  getEntityId(virtualPath: string): string | undefined {
    return this.entityIds.get(normalizePath(virtualPath));
  }

  invalidatePath(path: string): void {
    const norm = normalizePath(path);
    const parent = dirname(norm);
    const childPrefix = norm === "/" ? "/" : `${norm}/`;

    for (const key of Array.from(this.store.keys())) {
      const colonIdx = key.indexOf(":");
      if (colonIdx === -1) continue;
      const keyPath = key.slice(colonIdx + 1);
      if (
        keyPath === norm ||
        keyPath === parent ||
        (norm === "/" ? keyPath.startsWith("/") : keyPath.startsWith(childPrefix))
      ) {
        this.store.delete(key);
      }
    }

    for (const keyPath of Array.from(this.entityIds.keys())) {
      if (keyPath === norm || keyPath.startsWith(childPrefix)) {
        this.entityIds.delete(keyPath);
      }
    }
  }

  /**
   * Invalidates cached symlink entries (and their cached stats/dirs) whose target points to `targetPath`.
   */
  invalidateSymlinksTo(targetPath: string): void {
    const normTarget = normalizePath(targetPath);
    const targetPrefix = normTarget === "/" ? "/" : `${normTarget}/`;
    const matchedLinkPaths: string[] = [];

    for (const [key, entry] of this.store.entries()) {
      if (!key.startsWith("link:") || typeof entry.value !== "string") continue;
      const linkPath = key.slice(5);
      const rawTarget = entry.value;
      const resolvedTarget = rawTarget.startsWith("/")
        ? normalizePath(rawTarget)
        : normalizePath(`${dirname(linkPath)}/${rawTarget}`);
      if (resolvedTarget === normTarget || resolvedTarget.startsWith(targetPrefix)) {
        matchedLinkPaths.push(linkPath);
      }
    }

    for (const linkPath of matchedLinkPaths) {
      this.invalidatePath(linkPath);
    }
  }

  clear(): void {
    this.store.clear();
    this.entityIds.clear();
    this.inFlight.clear();
  }
}
