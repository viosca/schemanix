import { InodeCache } from "./cache.js";
import { dirname, joinPath, normalizePath, splitPath } from "./path.js";
import { TokenBucketLimiter } from "./throttler.js";
import {
  VFSError,
  type SchemanixDriver,
  type SchemanixFileSystem,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "./index.js";

export interface SchemanixVFSOptions {
  cacheTtlMs?: number;
  maxCacheEntries?: number;
  maxSymlinkDepth?: number;
  disableRateLimiting?: boolean;
  defaultMaxConcurrent?: number;
}

export interface VFSMount {
  mountPoint: string;
  driver: SchemanixDriver;
}

interface ResolvedMount {
  mountPoint: string;
  driver: SchemanixDriver;
  subPath: string;
}

interface ResolvedTarget {
  virtualPath: string;
  mount: ResolvedMount | null;
}

/**
 * Schemanix VFS Kernel: manages driver mounts, symlink resolution, and inode caching.
 */
export class SchemanixVFS implements SchemanixFileSystem {
  readonly cache: InodeCache;
  private readonly maxSymlinkDepth: number;
  private readonly disableRateLimiting: boolean;
  private readonly defaultMaxConcurrent: number;
  private readonly limiters = new WeakMap<SchemanixDriver, TokenBucketLimiter>();
  private mounts: VFSMount[] = [];

  constructor(options: SchemanixVFSOptions = {}) {
    this.cache = new InodeCache({
      ttlMs: options.cacheTtlMs ?? 30_000,
      maxEntries: options.maxCacheEntries ?? 1000
    });
    this.maxSymlinkDepth = options.maxSymlinkDepth ?? 16;
    this.disableRateLimiting = Boolean(options.disableRateLimiting);
    this.defaultMaxConcurrent = Math.max(1, Math.floor(options.defaultMaxConcurrent ?? 4));
  }

  private getDriverLimiter(driver: SchemanixDriver): TokenBucketLimiter | null {
    if (this.disableRateLimiting) return null;
    const rps = driver.capabilities.maxRequestsPerSecond;
    if (typeof rps !== "number" || !Number.isFinite(rps) || rps <= 0) {
      return null;
    }
    let limiter = this.limiters.get(driver);
    if (!limiter) {
      limiter = new TokenBucketLimiter({
        requestsPerSecond: rps,
        burstCapacity: Math.max(1, Math.ceil(rps)),
        maxConcurrent: this.defaultMaxConcurrent
      });
      this.limiters.set(driver, limiter);
    }
    return limiter;
  }

  private async runMutation<T>(
    driver: SchemanixDriver,
    fn: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    if (signal?.aborted) {
      throw VFSError.eintr("", "EINTR: operation aborted");
    }
    const limiter = this.getDriverLimiter(driver);
    if (!limiter) {
      return fn();
    }
    return limiter.schedule(fn, signal);
  }

  mount(mountPoint: string, driver: SchemanixDriver): void {
    const norm = normalizePath(mountPoint);
    this.mounts = this.mounts.filter((m) => m.mountPoint !== norm);
    this.mounts.push({ mountPoint: norm, driver });
    this.mounts.sort((a, b) => b.mountPoint.length - a.mountPoint.length);
    this.cache.invalidatePath(norm);
  }

  unmount(mountPoint: string): void {
    const norm = normalizePath(mountPoint);
    this.mounts = this.mounts.filter((m) => m.mountPoint !== norm);
    this.cache.invalidatePath(norm);
  }

  getMounts(): ReadonlyArray<VFSMount> {
    return [...this.mounts];
  }

  private matchMount(virtualPath: string): ResolvedMount | null {
    const norm = normalizePath(virtualPath);
    for (const m of this.mounts) {
      if (m.mountPoint === "/") {
        return { mountPoint: "/", driver: m.driver, subPath: norm };
      }
      if (norm === m.mountPoint) {
        return { mountPoint: m.mountPoint, driver: m.driver, subPath: "/" };
      }
      if (norm.startsWith(`${m.mountPoint}/`)) {
        return {
          mountPoint: m.mountPoint,
          driver: m.driver,
          subPath: norm.slice(m.mountPoint.length)
        };
      }
    }
    return null;
  }

  private isMountAncestor(virtualPath: string): boolean {
    const norm = normalizePath(virtualPath);
    if (norm === "/") return this.mounts.length > 0;
    const prefix = `${norm}/`;
    return this.mounts.some((m) => m.mountPoint === norm || m.mountPoint.startsWith(prefix));
  }

  private async childMountEntries(dirPath: string, signal?: AbortSignal): Promise<Array<{ entry: VFSDirEntry; isDirect: boolean }>> {
    const norm = normalizePath(dirPath);
    const prefix = norm === "/" ? "/" : `${norm}/`;
    const grouped = new Map<string, { directMount?: SchemanixDriver; hasNested: boolean }>();

    for (const m of this.mounts) {
      if (m.mountPoint === norm) continue;
      if (!m.mountPoint.startsWith(prefix)) continue;
      const rest = m.mountPoint.slice(prefix.length);
      const slashIdx = rest.indexOf("/");
      const firstSeg = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
      if (!firstSeg) continue;
      const existing = grouped.get(firstSeg) ?? { hasNested: false };
      if (slashIdx === -1) {
        existing.directMount = m.driver;
      } else {
        existing.hasNested = true;
      }
      grouped.set(firstSeg, existing);
    }

    const entries: Array<{ entry: VFSDirEntry; isDirect: boolean }> = [];
    for (const [name, info] of grouped.entries()) {
      if (info.directMount) {
        try {
          const st = await info.directMount.lstat("/", signal);
          entries.push({
            isDirect: true,
            entry: {
              name,
              type: st.type,
              size: st.size,
              mtime: st.mtime,
              modeTag: st.modeTag,
              owner: st.owner,
              metric: st.metric,
              metadata: st.metadata,
              entityId: st.entityId,
              target: st.target
            }
          });
        } catch (err) {
          if (err instanceof VFSError && err.code === "ENOENT") {
            if (info.hasNested) {
              entries.push({ isDirect: false, entry: { name, type: "directory", size: 0, modeTag: "d:dir" } });
            }
            continue;
          }
          entries.push({ isDirect: true, entry: { name, type: "directory", size: 0, modeTag: "d:dir" } });
        }
      } else if (info.hasNested) {
        entries.push({
          isDirect: false,
          entry: { name, type: "directory", size: 0, modeTag: "d:dir" }
        });
      }
    }

    return entries;
  }

  private async driverLstat(
    mount: ResolvedMount,
    virtualPath: string,
    signal?: AbortSignal
  ): Promise<VFSStat> {
    const cached = this.cache.getLstat(virtualPath);
    if (cached) return cached;
    const stat = await mount.driver.lstat(mount.subPath, signal);
    this.cache.setLstat(virtualPath, stat);
    return stat;
  }

  private async driverReadlink(
    mount: ResolvedMount,
    virtualPath: string,
    signal?: AbortSignal
  ): Promise<string> {
    const cached = this.cache.getLink(virtualPath);
    if (cached !== undefined) return cached;
    const rawTarget = await mount.driver.readlink(mount.subPath, signal);
    const target =
      rawTarget.startsWith("/") && mount.mountPoint !== "/"
        ? joinPath(mount.mountPoint, rawTarget)
        : rawTarget;
    this.cache.setLink(virtualPath, target);
    return target;
  }

  private async resolveDriverTarget(
    virtualPath: string,
    followFinalSymlink: boolean,
    signal?: AbortSignal,
    depth = 0,
    allowMissingLeaf = false
  ): Promise<ResolvedTarget> {
    if (depth > this.maxSymlinkDepth) {
      throw VFSError.eloop(virtualPath);
    }

    const norm = normalizePath(virtualPath);
    const segments = splitPath(norm);

    if (segments.length === 0) {
      return { virtualPath: "/", mount: this.matchMount("/") };
    }

    let current = "/";
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      current = current === "/" ? `/${seg}` : `${current}/${seg}`;
      const isLast = i === segments.length - 1;
      const mount = this.matchMount(current);

      if (!mount) {
        if (this.isMountAncestor(current)) {
          continue;
        }
        throw VFSError.enoent(norm);
      }

      if (isLast && !followFinalSymlink) {
        return { virtualPath: current, mount };
      }

      let st: VFSStat;
      try {
        st = await this.driverLstat(mount, current, signal);
      } catch (err) {
        if (this.isMountAncestor(current) && err instanceof VFSError && err.code === "ENOENT") {
          continue;
        }
        if (isLast && allowMissingLeaf && err instanceof VFSError && err.code === "ENOENT") {
          return { virtualPath: current, mount };
        }
        throw err;
      }

      if (st.type === "symlink") {
        const linkTarget = await this.driverReadlink(mount, current, signal);
        const resolvedBase = linkTarget.startsWith("/")
          ? normalizePath(linkTarget)
          : joinPath(dirname(current), linkTarget);
        const remaining = segments.slice(i + 1);
        const nextPath = remaining.length > 0 ? joinPath(resolvedBase, ...remaining) : resolvedBase;
        return this.resolveDriverTarget(nextPath, followFinalSymlink, signal, depth + 1, allowMissingLeaf);
      }
    }

    return { virtualPath: current, mount: this.matchMount(current) };
  }

  async stat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    const norm = normalizePath(path);
    const cached = this.cache.getStat(norm);
    if (cached) return cached;

    const resolved = await this.resolveDriverTarget(norm, true, signal);
    if (!resolved.mount) {
      if (this.isMountAncestor(resolved.virtualPath)) {
        const synthetic: VFSStat = { type: "directory", size: 0, mtime: new Date(0) };
        this.cache.setStat(norm, synthetic);
        return synthetic;
      }
      throw VFSError.enoent(norm);
    }

    try {
      const st = await resolved.mount.driver.stat(resolved.mount.subPath, signal);
      this.cache.setStat(norm, st);
      if (resolved.virtualPath !== norm) {
        this.cache.setStat(resolved.virtualPath, st);
      }
      return st;
    } catch (err) {
      if (
        this.isMountAncestor(resolved.virtualPath) &&
        err instanceof VFSError &&
        err.code === "ENOENT"
      ) {
        const synthetic: VFSStat = { type: "directory", size: 0, mtime: new Date(0) };
        this.cache.setStat(norm, synthetic);
        return synthetic;
      }
      throw err;
    }
  }

  async lstat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    const norm = normalizePath(path);
    const cached = this.cache.getLstat(norm);
    if (cached) return cached;

    const resolved = await this.resolveDriverTarget(norm, false, signal);
    if (!resolved.mount) {
      if (this.isMountAncestor(resolved.virtualPath)) {
        const synthetic: VFSStat = { type: "directory", size: 0, mtime: new Date(0) };
        this.cache.setLstat(norm, synthetic);
        return synthetic;
      }
      throw VFSError.enoent(norm);
    }

    try {
      const st = await this.driverLstat(resolved.mount, resolved.virtualPath, signal);
      if (resolved.virtualPath !== norm) {
        this.cache.setLstat(norm, st);
      }
      return st;
    } catch (err) {
      if (
        this.isMountAncestor(resolved.virtualPath) &&
        err instanceof VFSError &&
        err.code === "ENOENT"
      ) {
        const synthetic: VFSStat = { type: "directory", size: 0, mtime: new Date(0) };
        this.cache.setLstat(norm, synthetic);
        return synthetic;
      }
      throw err;
    }
  }

  async readdir(path: string, signal?: AbortSignal): Promise<VFSDirEntry[]> {
    const norm = normalizePath(path);
    const cached = this.cache.getDir(norm);
    if (cached) return cached;

    const resolved = await this.resolveDriverTarget(norm, true, signal);
    const mountEntries = await this.childMountEntries(resolved.virtualPath, signal);

    let driverEntries: VFSDirEntry[] = [];
    if (resolved.mount) {
      try {
        driverEntries = await resolved.mount.driver.readdir(resolved.mount.subPath, signal);
      } catch (err) {
        if (
          mountEntries.length > 0 &&
          err instanceof VFSError &&
          err.code === "ENOENT"
        ) {
          driverEntries = [];
        } else {
          throw err;
        }
      }
    } else if (!this.isMountAncestor(resolved.virtualPath)) {
      throw VFSError.enoent(norm);
    }

    const merged = new Map<string, VFSDirEntry>();
    for (const entry of driverEntries) {
      merged.set(entry.name, entry);
    }
    for (const { entry, isDirect } of mountEntries) {
      if (isDirect || !merged.has(entry.name)) {
        merged.set(entry.name, entry);
      }
    }

    const entries = Array.from(merged.values());
    this.cache.setDir(norm, entries);
    if (resolved.virtualPath !== norm) {
      this.cache.setDir(resolved.virtualPath, entries);
    }
    return entries;
  }

  async readFile(
    path: string,
    encoding: VFSEncoding = "utf-8",
    signal?: AbortSignal
  ): Promise<string | Uint8Array> {
    const resolved = await this.resolveDriverTarget(path, true, signal);
    if (!resolved.mount) {
      if (this.isMountAncestor(resolved.virtualPath)) {
        throw VFSError.eisdir(path);
      }
      throw VFSError.enoent(path);
    }
    return resolved.mount.driver.readFile(resolved.mount.subPath, encoding, signal);
  }

  async writeFile(
    path: string,
    content: string | Uint8Array,
    signal?: AbortSignal
  ): Promise<void> {
    const resolved = await this.resolveDriverTarget(path, true, signal, 0, true);
    if (!resolved.mount) {
      throw VFSError.erofs(path);
    }
    await this.runMutation(
      resolved.mount.driver,
      () => resolved.mount!.driver.writeFile(resolved.mount!.subPath, content, signal),
      signal
    );
    this.cache.invalidatePath(path);
    this.cache.invalidatePath(resolved.virtualPath);
  }

  async rename(oldPath: string, newPath: string, signal?: AbortSignal): Promise<void> {
    const from = await this.resolveDriverTarget(oldPath, false, signal);
    const to = await this.resolveDriverTarget(newPath, false, signal);
    if (!from.mount || !to.mount) {
      throw VFSError.enoent(oldPath);
    }
    if (from.mount.driver !== to.mount.driver || from.mount.mountPoint !== to.mount.mountPoint) {
      throw VFSError.enotsup("cross-mount rename", oldPath);
    }
    await this.runMutation(
      from.mount.driver,
      () => from.mount!.driver.rename(from.mount!.subPath, to.mount!.subPath, signal),
      signal
    );
    this.cache.invalidatePath(oldPath);
    this.cache.invalidatePath(newPath);
    this.cache.invalidatePath(from.virtualPath);
    this.cache.invalidatePath(to.virtualPath);
  }

  async unlink(path: string, signal?: AbortSignal): Promise<void> {
    const resolved = await this.resolveDriverTarget(path, false, signal);
    if (!resolved.mount) {
      throw VFSError.enoent(path);
    }
    await this.runMutation(
      resolved.mount.driver,
      () => resolved.mount!.driver.unlink(resolved.mount!.subPath, signal),
      signal
    );
    this.cache.invalidatePath(path);
    this.cache.invalidatePath(resolved.virtualPath);
  }

  async mkdir(path: string, signal?: AbortSignal): Promise<void> {
    const resolved = await this.resolveDriverTarget(path, false, signal);
    if (!resolved.mount) {
      throw VFSError.erofs(path);
    }
    await this.runMutation(
      resolved.mount.driver,
      () => resolved.mount!.driver.mkdir(resolved.mount!.subPath, signal),
      signal
    );
    this.cache.invalidatePath(path);
    this.cache.invalidatePath(resolved.virtualPath);
  }

  async rmdir(path: string, signal?: AbortSignal): Promise<void> {
    const resolved = await this.resolveDriverTarget(path, false, signal);
    if (!resolved.mount) {
      throw VFSError.enoent(path);
    }
    await this.runMutation(
      resolved.mount.driver,
      () => resolved.mount!.driver.rmdir(resolved.mount!.subPath, signal),
      signal
    );
    this.cache.invalidatePath(path);
    this.cache.invalidatePath(resolved.virtualPath);
  }

  async symlink(target: string, linkPath: string, signal?: AbortSignal): Promise<void> {
    const resolved = await this.resolveDriverTarget(linkPath, false, signal);
    if (!resolved.mount) {
      throw VFSError.erofs(linkPath);
    }
    await this.runMutation(
      resolved.mount.driver,
      () => resolved.mount!.driver.symlink(target, resolved.mount!.subPath, signal),
      signal
    );
    this.cache.invalidatePath(linkPath);
    this.cache.invalidatePath(resolved.virtualPath);
  }

  async readlink(linkPath: string, signal?: AbortSignal): Promise<string> {
    const norm = normalizePath(linkPath);
    const resolved = await this.resolveDriverTarget(norm, false, signal);
    if (!resolved.mount) {
      throw VFSError.enoent(norm);
    }
    return this.driverReadlink(resolved.mount, resolved.virtualPath, signal);
  }
}
