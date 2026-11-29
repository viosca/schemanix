import { InodeCache } from "./cache.js";
import { basename, dirname, joinPath, normalizePath, splitPath } from "./path.js";
import { TokenBucketLimiter } from "./throttler.js";
import {
  VFSError,
  isJsonModeTag,
  type DriverHomeResolution,
  type SchemanixDriver,
  type SchemanixFileSystem,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "./index.js";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

function isPlainJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  return typeof value === "object" && value !== null;
}

function isArrayIndexSegment(segment: string): boolean {
  return /^(?:0|[1-9]\d*)$/.test(segment);
}

function isJsonDocumentCandidate(stat: VFSStat, virtualPath: string): boolean {
  return stat.type === "file" && (isJsonModeTag(stat.modeTag) || virtualPath.toLowerCase().endsWith(".json"));
}

function isReadOnlyStat(stat: VFSStat, driver: SchemanixDriver): boolean {
  return Boolean(driver.capabilities.readOnly) || stat.modeTag === "j:ro" || stat.modeTag === "f:ro";
}

function decorateJsonStat(stat: VFSStat, virtualPath: string, readOnlyMount: boolean): VFSStat {
  if (
    stat.type === "file" &&
    virtualPath.toLowerCase().endsWith(".json") &&
    !isJsonModeTag(stat.modeTag)
  ) {
    return {
      ...stat,
      modeTag: stat.modeTag === "f:ro" || readOnlyMount ? "j:ro" : "j:rw"
    };
  }
  return stat;
}

function decorateJsonDirEntry(entry: VFSDirEntry, readOnlyMount: boolean): VFSDirEntry {
  if (
    entry.type === "file" &&
    entry.name.toLowerCase().endsWith(".json") &&
    !isJsonModeTag(entry.modeTag)
  ) {
    return {
      ...entry,
      modeTag: entry.modeTag === "f:ro" || readOnlyMount ? "j:ro" : "j:rw"
    };
  }
  return entry;
}

function formatJsonValue(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

function formatScalarLeaf(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null) return "null";
  return String(value);
}

function parseJsonRoot(rawText: string, ancestorPath: string): Record<string, unknown> | unknown[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw VFSError.einval(
      ancestorPath,
      `EINVAL: invalid JSON in '${ancestorPath}': ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!isJsonContainer(parsed)) {
    throw VFSError.enotdir(ancestorPath);
  }
  return parsed;
}

function traverseJsonPath(
  root: unknown,
  keySegments: string[],
  fullPath: string
): unknown {
  let current: unknown = root;
  for (let i = 0; i < keySegments.length; i++) {
    const seg = keySegments[i];
    if (Array.isArray(current)) {
      if (!isArrayIndexSegment(seg)) {
        throw VFSError.enoent(fullPath);
      }
      const idx = Number(seg);
      if (idx >= current.length) {
        throw VFSError.enoent(fullPath);
      }
      current = current[idx];
      continue;
    }
    if (isPlainJsonRecord(current)) {
      if (!Object.prototype.hasOwnProperty.call(current, seg)) {
        throw VFSError.enoent(fullPath);
      }
      current = current[seg];
      continue;
    }
    throw VFSError.enotdir(fullPath);
  }
  return current;
}

function coerceJsonLeafWrite(
  rawText: string,
  existingVal: unknown,
  hasExisting: boolean,
  path: string
): unknown {
  const trimmed = rawText.trim();
  if (hasExisting && isJsonContainer(existingVal)) {
    try {
      return JSON.parse(rawText);
    } catch (err) {
      throw VFSError.einval(
        path,
        `EINVAL: expected valid JSON for '${path}': ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  if (hasExisting && typeof existingVal === "boolean") {
    if (/^(true|1)$/i.test(trimmed)) return true;
    if (/^(false|0)$/i.test(trimmed)) return false;
    throw VFSError.einval(path, `EINVAL: expected boolean ('true'/'false') for '${path}'`);
  }
  if (hasExisting && typeof existingVal === "number") {
    if (trimmed !== "" && Number.isFinite(Number(trimmed))) {
      return Number(trimmed);
    }
    throw VFSError.einval(path, `EINVAL: expected finite number for '${path}'`);
  }
  if (hasExisting && typeof existingVal === "string") {
    return rawText;
  }

  // New key or previously null leaf
  if (/^true$/i.test(trimmed)) return true;
  if (/^false$/i.test(trimmed)) return false;
  if (trimmed === "null") return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(rawText);
    } catch {
      // Treat as raw string if not valid JSON
    }
  }
  return rawText;
}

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

  getDriverForPath(path: string): SchemanixDriver | null {
    return this.matchMount(path)?.driver ?? null;
  }

  private resolveCachedSymlinkPrefix(virtualPath: string): string | null {
    const segments = splitPath(virtualPath);
    let current = "";
    for (let i = 0; i < segments.length; i++) {
      current = `${current}/${segments[i]}`;
      const cachedTarget = this.cache.getLink(current);
      if (cachedTarget !== undefined) {
        const base = cachedTarget.startsWith("/")
          ? normalizePath(cachedTarget)
          : joinPath(dirname(current), cachedTarget);
        const rest = segments.slice(i + 1);
        return rest.length > 0 ? joinPath(base, ...rest) : base;
      }
    }
    return null;
  }

  /**
   * Invalidates cached metadata for `path` (and its mounted driver entry, if supported)
   * without clearing unrelated cached VFS paths.
   */
  invalidatePath(path: string): void {
    const norm = normalizePath(path);
    const aliasTarget = this.resolveCachedSymlinkPrefix(norm);
    this.cache.invalidatePath(norm);

    if (aliasTarget && aliasTarget !== norm) {
      this.cache.invalidatePath(aliasTarget);
    }

    const mount = this.matchMount(norm);
    mount?.driver.invalidatePath?.(mount.subPath);

    if (aliasTarget && aliasTarget !== norm) {
      const aliasMount = this.matchMount(aliasTarget);
      if (
        aliasMount &&
        (aliasMount.driver !== mount?.driver || aliasMount.subPath !== mount?.subPath)
      ) {
        aliasMount.driver.invalidatePath?.(aliasMount.subPath);
      }
    }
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
    const rawStat = await mount.driver.lstat(mount.subPath, signal);
    const stat = decorateJsonStat(rawStat, virtualPath, Boolean(mount.driver.capabilities.readOnly));
    this.cache.setLstat(virtualPath, stat);
    return stat;
  }

  private async findJsonAncestor(
    mount: ResolvedMount,
    virtualPath: string,
    allowExactMatch: boolean,
    signal?: AbortSignal
  ): Promise<{
    ancestorSubPath: string;
    ancestorVirtualPath: string;
    ancestorStat: VFSStat;
    keySegments: string[];
  } | null> {
    const subSegments = splitPath(mount.subPath);
    const maxPrefixLen = allowExactMatch ? subSegments.length : subSegments.length - 1;

    for (let len = 1; len <= maxPrefixLen; len++) {
      const prefixSegs = subSegments.slice(0, len);
      const ancestorSubPath = `/${prefixSegs.join("/")}`;
      const ancestorVirtualPath =
        mount.mountPoint === "/" ? ancestorSubPath : joinPath(mount.mountPoint, ancestorSubPath);
      try {
        const rawStat = await mount.driver.lstat(ancestorSubPath, signal);
        const st =
          rawStat.type === "symlink"
            ? await mount.driver.stat(ancestorSubPath, signal)
            : rawStat;
        const decorated = decorateJsonStat(
          st,
          ancestorVirtualPath,
          Boolean(mount.driver.capabilities.readOnly)
        );
        if (isJsonDocumentCandidate(decorated, ancestorVirtualPath)) {
          return {
            ancestorSubPath,
            ancestorVirtualPath,
            ancestorStat: decorated,
            keySegments: subSegments.slice(len)
          };
        }
        if (decorated.type === "file") {
          return null;
        }
      } catch (err) {
        if (err instanceof VFSError && err.code === "ENOENT") {
          continue;
        }
        if (err instanceof VFSError && err.code === "ENOTDIR") {
          return null;
        }
        throw err;
      }
    }

    void virtualPath;
    return null;
  }

  private async readJsonRoot(
    mount: ResolvedMount,
    ancestorSubPath: string,
    ancestorVirtualPath: string,
    signal?: AbortSignal
  ): Promise<Record<string, unknown> | unknown[]> {
    const raw = await mount.driver.readFile(ancestorSubPath, "utf-8", signal);
    const text = typeof raw === "string" ? raw : textDecoder.decode(raw);
    return parseJsonRoot(text, ancestorVirtualPath);
  }

  private async statJsonPath(
    mount: ResolvedMount,
    virtualPath: string,
    signal?: AbortSignal
  ): Promise<VFSStat | null> {
    const ancestor = await this.findJsonAncestor(mount, virtualPath, false, signal);
    if (!ancestor || ancestor.keySegments.length === 0) {
      return null;
    }
    const root = await this.readJsonRoot(
      mount,
      ancestor.ancestorSubPath,
      ancestor.ancestorVirtualPath,
      signal
    );
    const val = traverseJsonPath(root, ancestor.keySegments, virtualPath);
    const readOnly = isReadOnlyStat(ancestor.ancestorStat, mount.driver);
    const rendered = isJsonContainer(val) ? formatJsonValue(val) : formatScalarLeaf(val);
    return {
      type: "file",
      size: utf8ByteLength(rendered),
      mtime: ancestor.ancestorStat.mtime,
      modeTag: isJsonContainer(val) ? (readOnly ? "j:ro" : "j:rw") : readOnly ? "f:ro" : "f:rw",
      owner: ancestor.ancestorStat.owner
    };
  }

  private async readdirJsonPath(
    mount: ResolvedMount,
    virtualPath: string,
    signal?: AbortSignal
  ): Promise<VFSDirEntry[] | null> {
    const ancestor = await this.findJsonAncestor(mount, virtualPath, true, signal);
    if (!ancestor) {
      return null;
    }
    const root = await this.readJsonRoot(
      mount,
      ancestor.ancestorSubPath,
      ancestor.ancestorVirtualPath,
      signal
    );
    const targetVal = traverseJsonPath(root, ancestor.keySegments, virtualPath);
    if (!isJsonContainer(targetVal)) {
      throw VFSError.enotdir(virtualPath);
    }
    const readOnly = isReadOnlyStat(ancestor.ancestorStat, mount.driver);
    const childEntries: Array<[string, unknown]> = Array.isArray(targetVal)
      ? targetVal.map((item, idx) => [String(idx), item])
      : Object.entries(targetVal);

    return childEntries.map(([name, val]) => {
      const container = isJsonContainer(val);
      const rendered = container ? formatJsonValue(val) : formatScalarLeaf(val);
      return {
        name,
        type: "file",
        size: utf8ByteLength(rendered),
        mtime: ancestor.ancestorStat.mtime,
        modeTag: container ? (readOnly ? "j:ro" : "j:rw") : readOnly ? "f:ro" : "f:rw",
        owner: ancestor.ancestorStat.owner
      };
    });
  }

  private async readJsonLeafFile(
    mount: ResolvedMount,
    virtualPath: string,
    encoding: VFSEncoding,
    signal?: AbortSignal
  ): Promise<string | Uint8Array | null> {
    const ancestor = await this.findJsonAncestor(mount, virtualPath, false, signal);
    if (!ancestor || ancestor.keySegments.length === 0) {
      return null;
    }
    const root = await this.readJsonRoot(
      mount,
      ancestor.ancestorSubPath,
      ancestor.ancestorVirtualPath,
      signal
    );
    const val = traverseJsonPath(root, ancestor.keySegments, virtualPath);
    const rendered = isJsonContainer(val) ? formatJsonValue(val) : formatScalarLeaf(val);
    return encoding === "binary" ? textEncoder.encode(rendered) : rendered;
  }

  private async writeJsonLeafFile(
    mount: ResolvedMount,
    virtualPath: string,
    content: string | Uint8Array,
    signal?: AbortSignal
  ): Promise<string | null> {
    const ancestor = await this.findJsonAncestor(mount, virtualPath, false, signal);
    if (!ancestor || ancestor.keySegments.length === 0) {
      return null;
    }
    if (isReadOnlyStat(ancestor.ancestorStat, mount.driver)) {
      throw VFSError.erofs(virtualPath);
    }

    const root = await this.readJsonRoot(
      mount,
      ancestor.ancestorSubPath,
      ancestor.ancestorVirtualPath,
      signal
    );
    const parentSegs = ancestor.keySegments.slice(0, -1);
    const leafSeg = ancestor.keySegments[ancestor.keySegments.length - 1];
    const parentVal = traverseJsonPath(root, parentSegs, virtualPath);

    const rawText = typeof content === "string" ? content : textDecoder.decode(content);

    if (Array.isArray(parentVal)) {
      if (!isArrayIndexSegment(leafSeg)) {
        throw VFSError.einval(virtualPath, `EINVAL: invalid array index '${leafSeg}'`);
      }
      const idx = Number(leafSeg);
      if (idx > parentVal.length) {
        throw VFSError.enoent(virtualPath);
      }
      const hasExisting = idx < parentVal.length;
      const nextVal = coerceJsonLeafWrite(
        rawText,
        hasExisting ? parentVal[idx] : undefined,
        hasExisting,
        virtualPath
      );
      parentVal[idx] = nextVal;
    } else if (isPlainJsonRecord(parentVal)) {
      const hasExisting = Object.prototype.hasOwnProperty.call(parentVal, leafSeg);
      const nextVal = coerceJsonLeafWrite(
        rawText,
        hasExisting ? parentVal[leafSeg] : undefined,
        hasExisting,
        virtualPath
      );
      parentVal[leafSeg] = nextVal;
    } else {
      throw VFSError.enotdir(virtualPath);
    }

    const nextJson = formatJsonValue(root);
    await this.runMutation(
      mount.driver,
      () => mount.driver.writeFile(ancestor.ancestorSubPath, nextJson, signal),
      signal
    );
    return ancestor.ancestorVirtualPath;
  }

  private async unlinkJsonLeafFile(
    mount: ResolvedMount,
    virtualPath: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    const ancestor = await this.findJsonAncestor(mount, virtualPath, false, signal);
    if (!ancestor || ancestor.keySegments.length === 0) {
      return null;
    }
    if (isReadOnlyStat(ancestor.ancestorStat, mount.driver)) {
      throw VFSError.erofs(virtualPath);
    }
    const root = await this.readJsonRoot(
      mount,
      ancestor.ancestorSubPath,
      ancestor.ancestorVirtualPath,
      signal
    );
    const parentSegs = ancestor.keySegments.slice(0, -1);
    const leafSeg = ancestor.keySegments[ancestor.keySegments.length - 1];
    const parentVal = traverseJsonPath(root, parentSegs, virtualPath);

    if (Array.isArray(parentVal)) {
      if (!isArrayIndexSegment(leafSeg)) throw VFSError.enoent(virtualPath);
      const idx = Number(leafSeg);
      if (idx >= parentVal.length) throw VFSError.enoent(virtualPath);
      parentVal.splice(idx, 1);
    } else if (isPlainJsonRecord(parentVal)) {
      if (!Object.prototype.hasOwnProperty.call(parentVal, leafSeg)) {
        throw VFSError.enoent(virtualPath);
      }
      delete parentVal[leafSeg];
    } else {
      throw VFSError.enotdir(virtualPath);
    }

    const nextJson = formatJsonValue(root);
    await this.runMutation(
      mount.driver,
      () => mount.driver.writeFile(ancestor.ancestorSubPath, nextJson, signal),
      signal
    );
    return ancestor.ancestorVirtualPath;
  }

  private async renameJsonLeafPath(
    oldMount: ResolvedMount,
    newMount: ResolvedMount,
    oldVirtualPath: string,
    newVirtualPath: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    const oldAnc = await this.findJsonAncestor(oldMount, oldVirtualPath, false, signal);
    const newAnc = await this.findJsonAncestor(newMount, newVirtualPath, false, signal);
    if (!oldAnc || oldAnc.keySegments.length === 0) {
      return null;
    }
    if (
      !newAnc ||
      newAnc.keySegments.length === 0 ||
      oldAnc.ancestorVirtualPath !== newAnc.ancestorVirtualPath
    ) {
      throw VFSError.enotsup("cross-document json rename", oldVirtualPath);
    }
    if (isReadOnlyStat(oldAnc.ancestorStat, oldMount.driver)) {
      throw VFSError.erofs(oldVirtualPath);
    }

    const root = await this.readJsonRoot(
      oldMount,
      oldAnc.ancestorSubPath,
      oldAnc.ancestorVirtualPath,
      signal
    );
    const oldParent = traverseJsonPath(root, oldAnc.keySegments.slice(0, -1), oldVirtualPath);
    const oldLeaf = oldAnc.keySegments[oldAnc.keySegments.length - 1];

    let movedValue: unknown;
    if (Array.isArray(oldParent)) {
      if (!isArrayIndexSegment(oldLeaf)) throw VFSError.enoent(oldVirtualPath);
      const idx = Number(oldLeaf);
      if (idx >= oldParent.length) throw VFSError.enoent(oldVirtualPath);
      movedValue = oldParent[idx];
      oldParent.splice(idx, 1);
    } else if (isPlainJsonRecord(oldParent)) {
      if (!Object.prototype.hasOwnProperty.call(oldParent, oldLeaf)) {
        throw VFSError.enoent(oldVirtualPath);
      }
      movedValue = oldParent[oldLeaf];
      delete oldParent[oldLeaf];
    } else {
      throw VFSError.enotdir(oldVirtualPath);
    }

    const newParent = traverseJsonPath(root, newAnc.keySegments.slice(0, -1), newVirtualPath);
    const newLeaf = newAnc.keySegments[newAnc.keySegments.length - 1];
    if (Array.isArray(newParent)) {
      if (!isArrayIndexSegment(newLeaf)) {
        throw VFSError.einval(newVirtualPath, `EINVAL: invalid array index '${newLeaf}'`);
      }
      const idx = Number(newLeaf);
      if (idx > newParent.length) throw VFSError.enoent(newVirtualPath);
      newParent.splice(idx, 0, movedValue);
    } else if (isPlainJsonRecord(newParent)) {
      newParent[newLeaf] = movedValue;
    } else {
      throw VFSError.enotdir(newVirtualPath);
    }

    const nextJson = formatJsonValue(root);
    await this.runMutation(
      oldMount.driver,
      () => oldMount.driver.writeFile(oldAnc.ancestorSubPath, nextJson, signal),
      signal
    );
    return oldAnc.ancestorVirtualPath;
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
    let jsonAncestorMount: ResolvedMount | null = null;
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
        if (
          jsonAncestorMount &&
          mount.driver === jsonAncestorMount.driver &&
          mount.mountPoint === jsonAncestorMount.mountPoint &&
          err instanceof VFSError &&
          (err.code === "ENOENT" || err.code === "ENOTDIR")
        ) {
          const leafMount = this.matchMount(norm);
          return { virtualPath: norm, mount: leafMount ?? mount };
        }
        if (
          !isLast &&
          err instanceof VFSError &&
          err.code === "ENOENT" &&
          this.matchMount(norm)?.driver === mount.driver
        ) {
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

      if (isJsonDocumentCandidate(st, current)) {
        jsonAncestorMount = mount;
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
      const rawStat = await resolved.mount.driver.stat(resolved.mount.subPath, signal);
      const st = decorateJsonStat(
        rawStat,
        resolved.virtualPath,
        Boolean(resolved.mount.driver.capabilities.readOnly)
      );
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
      if (err instanceof VFSError && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
        const jsonStat = await this.statJsonPath(resolved.mount, resolved.virtualPath, signal);
        if (jsonStat) {
          this.cache.setStat(norm, jsonStat);
          if (resolved.virtualPath !== norm) {
            this.cache.setStat(resolved.virtualPath, jsonStat);
          }
          return jsonStat;
        }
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
      if (err instanceof VFSError && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
        const jsonStat = await this.statJsonPath(resolved.mount, resolved.virtualPath, signal);
        if (jsonStat) {
          this.cache.setLstat(norm, jsonStat);
          if (resolved.virtualPath !== norm) {
            this.cache.setLstat(resolved.virtualPath, jsonStat);
          }
          return jsonStat;
        }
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
        const rawEntries = await resolved.mount.driver.readdir(resolved.mount.subPath, signal);
        const readOnlyMount = Boolean(resolved.mount.driver.capabilities.readOnly);
        driverEntries = rawEntries.map((entry) => decorateJsonDirEntry(entry, readOnlyMount));
      } catch (err) {
        if (
          mountEntries.length > 0 &&
          err instanceof VFSError &&
          err.code === "ENOENT"
        ) {
          driverEntries = [];
        } else if (err instanceof VFSError && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
          const jsonEntries = await this.readdirJsonPath(resolved.mount, resolved.virtualPath, signal);
          if (!jsonEntries) throw err;
          driverEntries = jsonEntries;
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
    try {
      return await resolved.mount.driver.readFile(resolved.mount.subPath, encoding, signal);
    } catch (err) {
      if (err instanceof VFSError && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
        const jsonData = await this.readJsonLeafFile(resolved.mount, resolved.virtualPath, encoding, signal);
        if (jsonData !== null) return jsonData;
      }
      throw err;
    }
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
    try {
      await this.runMutation(
        resolved.mount.driver,
        () => resolved.mount!.driver.writeFile(resolved.mount!.subPath, content, signal),
        signal
      );
    } catch (err) {
      if (
        err instanceof VFSError &&
        (err.code === "ENOENT" || err.code === "ENOTDIR" || err.code === "ENOTSUP")
      ) {
        const ancestorPath = await this.writeJsonLeafFile(
          resolved.mount,
          resolved.virtualPath,
          content,
          signal
        );
        if (!ancestorPath) throw err;
        this.cache.invalidatePath(ancestorPath);
      } else {
        throw err;
      }
    }
    this.cache.invalidatePath(path);
    this.cache.invalidatePath(resolved.virtualPath);
    const leafName = basename(resolved.virtualPath);
    if (leafName === "title" || leafName === "type" || leafName === "isPinned") {
      this.cache.invalidatePath(dirname(dirname(normalizePath(path))));
      this.cache.invalidatePath(dirname(dirname(resolved.virtualPath)));
      if (leafName === "title") {
        this.cache.invalidateSymlinksTo(dirname(resolved.virtualPath));
      }
    }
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
    try {
      await this.runMutation(
        from.mount.driver,
        () => from.mount!.driver.rename(from.mount!.subPath, to.mount!.subPath, signal),
        signal
      );
    } catch (err) {
      if (
        err instanceof VFSError &&
        (err.code === "ENOENT" || err.code === "ENOTDIR" || err.code === "ENOTSUP")
      ) {
        const ancestorPath = await this.renameJsonLeafPath(
          from.mount,
          to.mount,
          from.virtualPath,
          to.virtualPath,
          signal
        );
        if (!ancestorPath) throw err;
        this.cache.invalidatePath(ancestorPath);
      } else {
        throw err;
      }
    }
    this.cache.invalidatePath(oldPath);
    this.cache.invalidatePath(newPath);
    this.cache.invalidatePath(from.virtualPath);
    this.cache.invalidatePath(to.virtualPath);
    this.cache.invalidateSymlinksTo(from.virtualPath);
  }

  async unlink(path: string, signal?: AbortSignal): Promise<void> {
    const resolved = await this.resolveDriverTarget(path, false, signal);
    if (!resolved.mount) {
      throw VFSError.enoent(path);
    }
    try {
      await this.runMutation(
        resolved.mount.driver,
        () => resolved.mount!.driver.unlink(resolved.mount!.subPath, signal),
        signal
      );
    } catch (err) {
      if (
        err instanceof VFSError &&
        (err.code === "ENOENT" || err.code === "ENOTDIR" || err.code === "ENOTSUP")
      ) {
        const ancestorPath = await this.unlinkJsonLeafFile(
          resolved.mount,
          resolved.virtualPath,
          signal
        );
        if (!ancestorPath) throw err;
        this.cache.invalidatePath(ancestorPath);
      } else {
        throw err;
      }
    }
    this.cache.invalidatePath(path);
    this.cache.invalidatePath(resolved.virtualPath);
    const leafName = basename(resolved.virtualPath);
    if (leafName === "title" || leafName === "type" || leafName === "isPinned") {
      this.cache.invalidatePath(dirname(dirname(normalizePath(path))));
      this.cache.invalidatePath(dirname(dirname(resolved.virtualPath)));
    }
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
    const leafName = basename(resolved.virtualPath);
    if (leafName === "title" || leafName === "type" || leafName === "isPinned") {
      this.cache.invalidatePath(dirname(dirname(normalizePath(path))));
      this.cache.invalidatePath(dirname(dirname(resolved.virtualPath)));
    }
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

  async resolveEntity(id: string, signal?: AbortSignal): Promise<string | null> {
    const cleanId = id.trim();
    if (!cleanId || (cleanId.includes("/") && !/^https?:\/\//i.test(cleanId))) return null;
    for (const m of this.mounts) {
      if (typeof m.driver.resolveEntity !== "function") continue;
      const res = await this.runMutation(
        m.driver,
        () => m.driver.resolveEntity!(cleanId, signal),
        signal
      );
      if (res) {
        return m.mountPoint === "/" ? normalizePath(res) : joinPath(m.mountPoint, res);
      }
    }
    return null;
  }

  async resolveHomeDirectory(signal?: AbortSignal): Promise<DriverHomeResolution | null> {
    const ordered: VFSMount[] = [];
    const rootMount = this.mounts.find((m) => m.mountPoint === "/");
    if (rootMount) ordered.push(rootMount);
    for (const m of this.mounts) {
      if (m !== rootMount) ordered.push(m);
    }

    for (const m of ordered) {
      if (typeof m.driver.resolveHomeDirectory !== "function") continue;
      const res = await m.driver.resolveHomeDirectory(signal);
      if (!res) return null;
      const homePath =
        m.mountPoint === "/" || res.homePath.startsWith(m.mountPoint)
          ? normalizePath(res.homePath)
          : joinPath(m.mountPoint, res.homePath);
      return { username: res.username, homePath };
    }
    return null;
  }

  async completePath(
    dirPath: string,
    prefix: string,
    signal?: AbortSignal
  ): Promise<string[] | null> {
    const norm = normalizePath(dirPath);
    const resolved = await this.resolveDriverTarget(norm, true, signal);
    if (!resolved.mount || typeof resolved.mount.driver.completePath !== "function") {
      return null;
    }
    return resolved.mount.driver.completePath(resolved.mount.subPath, prefix, signal);
  }
}
