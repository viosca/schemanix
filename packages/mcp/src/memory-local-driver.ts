import {
  VFSError,
  dirname,
  joinPath,
  normalizePath,
  resolvePath,
  splitPath,
  type DriverCapabilities,
  type SchemanixDriver,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";

export const DEFAULT_LOCAL_SCRATCH_MAX_BYTES = 32 * 1024 * 1024;

export interface InMemoryLocalFsDriverOptions {
  maxBytes?: number;
  readOnly?: boolean;
}

interface MemoryFileNode {
  kind: "file";
  bytes: Uint8Array;
  mtime: Date;
}

interface MemoryDirNode {
  kind: "directory";
  mtime: Date;
}

interface MemorySymlinkNode {
  kind: "symlink";
  target: string;
  targetBytes: Uint8Array;
  mtime: Date;
}

type MemoryNode = MemoryFileNode | MemoryDirNode | MemorySymlinkNode;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const MAX_SYMLINK_HOPS = 16;

function checkAborted(signal: AbortSignal | undefined, path: string): void {
  if (signal?.aborted) {
    throw VFSError.eintr(path, "EINTR: operation aborted");
  }
}

function toBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? textEncoder.encode(content) : new Uint8Array(content);
}

/**
 * Quota-bounded, web-standard in-memory POSIX filesystem driver for `/local`
 * staging in MCP and sandboxed runtimes (zero `node:*` imports).
 */
export class InMemoryLocalFsDriver implements SchemanixDriver {
  readonly id = "local-memory";
  readonly name = "In-Memory Local Scratchpad Driver";
  readonly capabilities: DriverCapabilities;

  private readonly _maxBytes: number;
  private _usedBytes = 0;
  private readonly nodes = new Map<string, MemoryNode>();

  constructor(options: InMemoryLocalFsDriverOptions = {}) {
    const rawMax = options.maxBytes ?? DEFAULT_LOCAL_SCRATCH_MAX_BYTES;
    this._maxBytes = Number.isFinite(rawMax) && rawMax >= 0 ? Math.floor(rawMax) : DEFAULT_LOCAL_SCRATCH_MAX_BYTES;
    this.capabilities = {
      readOnly: Boolean(options.readOnly),
      supportsRename: true,
      supportsSymlinks: true,
      supportsMkdir: true
    };
    this.nodes.set("/", { kind: "directory", mtime: new Date(0) });
  }

  get maxBytes(): number {
    return this._maxBytes;
  }

  get usedBytes(): number {
    return this._usedBytes;
  }

  /**
   * Clears all staged files, directories, and symlinks, resetting `usedBytes` to 0.
   */
  clear(): void {
    this.nodes.clear();
    this.nodes.set("/", { kind: "directory", mtime: new Date() });
    this._usedBytes = 0;
  }

  private assertWritable(path: string): void {
    if (this.capabilities.readOnly) {
      throw VFSError.erofs(path);
    }
  }

  private fileModeTag(normPath: string): string {
    const isJson = normPath.toLowerCase().endsWith(".json");
    if (this.capabilities.readOnly) {
      return isJson ? "j:ro" : "f:ro";
    }
    return isJson ? "j:rw" : "f:rw";
  }

  private nodeToStat(normPath: string, node: MemoryNode): VFSStat {
    if (node.kind === "directory") {
      return { type: "directory", size: 0, mtime: node.mtime, modeTag: "d:dir" };
    }
    if (node.kind === "symlink") {
      return {
        type: "symlink",
        size: node.targetBytes.byteLength,
        mtime: node.mtime,
        modeTag: "l:lnk",
        target: node.target
      };
    }
    return {
      type: "file",
      size: node.bytes.byteLength,
      mtime: node.mtime,
      modeTag: this.fileModeTag(normPath)
    };
  }

  private resolveInternalPath(
    rawPath: string,
    followFinalSymlink: boolean
  ): { normPath: string; node: MemoryNode } {
    let currentPath = normalizePath(rawPath);
    let hops = 0;

    while (true) {
      if (currentPath === "/") {
        const root = this.nodes.get("/")!;
        return { normPath: "/", node: root };
      }

      const segments = splitPath(currentPath);
      let walked = "/";
      let restarted = false;

      for (let i = 0; i < segments.length; i++) {
        walked = joinPath(walked, segments[i]);
        const node = this.nodes.get(walked);
        if (!node) {
          throw VFSError.enoent(rawPath);
        }
        const isLast = i === segments.length - 1;

        if (node.kind === "symlink" && (!isLast || followFinalSymlink)) {
          hops++;
          if (hops > MAX_SYMLINK_HOPS) {
            throw VFSError.eloop(rawPath);
          }
          const resolvedTarget = resolvePath(dirname(walked), node.target);
          const rest = segments.slice(i + 1);
          currentPath = rest.length > 0 ? joinPath(resolvedTarget, ...rest) : resolvedTarget;
          restarted = true;
          break;
        }

        if (!isLast && node.kind !== "directory") {
          throw VFSError.enotdir(rawPath);
        }

        if (isLast) {
          return { normPath: walked, node };
        }
      }

      if (!restarted) {
        throw VFSError.enoent(rawPath);
      }
    }
  }

  private resolveParentDir(rawPath: string, createMissing: boolean): { parentPath: string; name: string } {
    const norm = normalizePath(rawPath);
    if (norm === "/") {
      throw VFSError.einval(rawPath);
    }
    const segments = splitPath(norm);
    let cur = "/";
    for (let i = 0; i < segments.length - 1; i++) {
      cur = joinPath(cur, segments[i]);
      const existing = this.nodes.get(cur);
      if (!existing) {
        if (createMissing) {
          this.nodes.set(cur, { kind: "directory", mtime: new Date() });
        } else {
          throw VFSError.enoent(rawPath);
        }
      } else if (existing.kind === "symlink") {
        const resolved = this.resolveInternalPath(cur, true);
        if (resolved.node.kind !== "directory") {
          throw VFSError.enotdir(rawPath);
        }
        cur = resolved.normPath;
      } else if (existing.kind !== "directory") {
        throw VFSError.enotdir(rawPath);
      }
    }
    return { parentPath: cur, name: segments[segments.length - 1] };
  }

  private nodeByteSize(node: MemoryNode | undefined): number {
    if (!node) return 0;
    if (node.kind === "file") return node.bytes.byteLength;
    if (node.kind === "symlink") return node.targetBytes.byteLength;
    return 0;
  }

  private assertQuotaForDelta(path: string, oldBytes: number, newBytes: number): void {
    const nextUsed = this._usedBytes - oldBytes + newBytes;
    if (nextUsed > this._maxBytes) {
      throw VFSError.e2big(
        path,
        `E2BIG: /local scratchpad quota exceeded (${nextUsed} > ${this._maxBytes} bytes)`
      );
    }
  }

  async stat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    checkAborted(signal, path);
    const { normPath, node } = this.resolveInternalPath(path, true);
    return this.nodeToStat(normPath, node);
  }

  async lstat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    checkAborted(signal, path);
    const { normPath, node } = this.resolveInternalPath(path, false);
    return this.nodeToStat(normPath, node);
  }

  async readdir(path: string, signal?: AbortSignal): Promise<VFSDirEntry[]> {
    checkAborted(signal, path);
    const { normPath, node } = this.resolveInternalPath(path, true);
    if (node.kind !== "directory") {
      throw VFSError.enotdir(path);
    }

    const prefix = normPath === "/" ? "/" : `${normPath}/`;
    const entries: VFSDirEntry[] = [];

    for (const [childPath, childNode] of this.nodes.entries()) {
      if (childPath === normPath || !childPath.startsWith(prefix)) continue;
      const remainder = childPath.slice(prefix.length);
      if (!remainder || remainder.includes("/")) continue;

      if (childNode.kind === "directory") {
        entries.push({
          name: remainder,
          type: "directory",
          size: 0,
          mtime: childNode.mtime,
          modeTag: "d:dir"
        });
      } else if (childNode.kind === "symlink") {
        entries.push({
          name: remainder,
          type: "symlink",
          size: childNode.targetBytes.byteLength,
          mtime: childNode.mtime,
          modeTag: "l:lnk",
          target: childNode.target
        });
      } else {
        entries.push({
          name: remainder,
          type: "file",
          size: childNode.bytes.byteLength,
          mtime: childNode.mtime,
          modeTag: this.fileModeTag(childPath)
        });
      }
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));
    return entries;
  }

  async readFile(
    path: string,
    encoding: VFSEncoding = "utf-8",
    signal?: AbortSignal
  ): Promise<string | Uint8Array> {
    checkAborted(signal, path);
    const { node } = this.resolveInternalPath(path, true);
    if (node.kind === "directory") {
      throw VFSError.eisdir(path);
    }
    if (node.kind === "symlink") {
      throw VFSError.enoent(path);
    }
    if (encoding === "binary") {
      return new Uint8Array(node.bytes);
    }
    return textDecoder.decode(node.bytes);
  }

  async writeFile(
    path: string,
    content: string | Uint8Array,
    signal?: AbortSignal
  ): Promise<void> {
    checkAborted(signal, path);
    this.assertWritable(path);
    const norm = normalizePath(path);
    if (norm === "/") {
      throw VFSError.eisdir(path);
    }

    const bytes = toBytes(content);
    const { parentPath, name } = this.resolveParentDir(norm, true);
    const targetPath = joinPath(parentPath, name);
    const existing = this.nodes.get(targetPath);

    if (existing?.kind === "directory") {
      throw VFSError.eisdir(path);
    }

    let writePath = targetPath;
    let existingNode = existing;
    if (existing?.kind === "symlink") {
      const resolved = this.resolveInternalPath(targetPath, true);
      if (resolved.node.kind === "directory") {
        throw VFSError.eisdir(path);
      }
      writePath = resolved.normPath;
      existingNode = resolved.node;
    }

    const oldBytes = this.nodeByteSize(existingNode);
    this.assertQuotaForDelta(path, oldBytes, bytes.byteLength);

    this.nodes.set(writePath, {
      kind: "file",
      bytes,
      mtime: new Date()
    });
    this._usedBytes = this._usedBytes - oldBytes + bytes.byteLength;
  }

  async rename(oldPath: string, newPath: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, oldPath);
    this.assertWritable(oldPath);
    const fromResolved = this.resolveInternalPath(oldPath, false);
    const fromNorm = fromResolved.normPath;
    if (fromNorm === "/") {
      throw VFSError.einval(oldPath);
    }

    const { parentPath, name } = this.resolveParentDir(newPath, true);
    const toNorm = joinPath(parentPath, name);
    if (fromNorm === toNorm) return;

    if (fromResolved.node.kind === "directory" && toNorm.startsWith(`${fromNorm}/`)) {
      throw VFSError.einval(newPath, `EINVAL: cannot move directory '${oldPath}' into itself`);
    }

    const existingDest = this.nodes.get(toNorm);
    if (existingDest) {
      if (existingDest.kind === "directory") {
        throw VFSError.eisdir(newPath);
      }
      if (fromResolved.node.kind === "directory") {
        throw VFSError.eexist(newPath);
      }
      this._usedBytes -= this.nodeByteSize(existingDest);
      this.nodes.delete(toNorm);
    }

    if (fromResolved.node.kind !== "directory") {
      this.nodes.delete(fromNorm);
      this.nodes.set(toNorm, {
        ...fromResolved.node,
        mtime: new Date()
      });
      return;
    }

    const prefix = `${fromNorm}/`;
    const movedEntries: Array<[string, MemoryNode]> = [];
    for (const [k, v] of this.nodes.entries()) {
      if (k === fromNorm || k.startsWith(prefix)) {
        movedEntries.push([k, v]);
      }
    }

    for (const [k] of movedEntries) {
      this.nodes.delete(k);
    }
    const now = new Date();
    for (const [k, v] of movedEntries) {
      const suffix = k.slice(fromNorm.length);
      this.nodes.set(`${toNorm}${suffix}`, { ...v, mtime: now });
    }
  }

  async unlink(path: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, path);
    this.assertWritable(path);
    const { normPath, node } = this.resolveInternalPath(path, false);
    if (node.kind === "directory") {
      throw VFSError.eisdir(path);
    }
    this._usedBytes -= this.nodeByteSize(node);
    this.nodes.delete(normPath);
  }

  async mkdir(path: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, path);
    this.assertWritable(path);
    const norm = normalizePath(path);
    if (norm === "/") {
      throw VFSError.eexist(path);
    }
    const { parentPath, name } = this.resolveParentDir(norm, true);
    const targetPath = joinPath(parentPath, name);
    if (this.nodes.has(targetPath)) {
      throw VFSError.eexist(path);
    }
    this.nodes.set(targetPath, { kind: "directory", mtime: new Date() });
  }

  async rmdir(path: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, path);
    this.assertWritable(path);
    const { normPath, node } = this.resolveInternalPath(path, false);
    if (normPath === "/") {
      throw VFSError.einval(path);
    }
    if (node.kind !== "directory") {
      throw VFSError.enotdir(path);
    }
    const prefix = `${normPath}/`;
    for (const k of this.nodes.keys()) {
      if (k.startsWith(prefix)) {
        throw new VFSError("EEXIST", path, `ENOTEMPTY: directory not empty, '${path}'`);
      }
    }
    this.nodes.delete(normPath);
  }

  async symlink(target: string, linkPath: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, linkPath);
    this.assertWritable(linkPath);
    const norm = normalizePath(linkPath);
    if (norm === "/") {
      throw VFSError.eexist(linkPath);
    }
    const { parentPath, name } = this.resolveParentDir(norm, true);
    const targetPath = joinPath(parentPath, name);
    if (this.nodes.has(targetPath)) {
      throw VFSError.eexist(linkPath);
    }
    const targetBytes = textEncoder.encode(target);
    this.assertQuotaForDelta(linkPath, 0, targetBytes.byteLength);

    this.nodes.set(targetPath, {
      kind: "symlink",
      target,
      targetBytes,
      mtime: new Date()
    });
    this._usedBytes += targetBytes.byteLength;
  }

  async readlink(linkPath: string, signal?: AbortSignal): Promise<string> {
    checkAborted(signal, linkPath);
    const { node } = this.resolveInternalPath(linkPath, false);
    if (node.kind !== "symlink") {
      throw VFSError.einval(linkPath, `EINVAL: not a symbolic link, '${linkPath}'`);
    }
    return node.target;
  }
}
