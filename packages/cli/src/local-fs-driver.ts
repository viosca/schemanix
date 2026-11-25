import fs from "node:fs";
import path from "node:path";
import {
  VFSError,
  normalizePath,
  type DriverCapabilities,
  type SchemanixDriver,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";

export interface NodeLocalFsDriverOptions {
  rootDir: string;
  readOnly?: boolean;
}

const textDecoder = new TextDecoder();

function checkAborted(signal: AbortSignal | undefined, vfsPath: string): void {
  if (signal?.aborted) {
    throw VFSError.eintr(vfsPath, "EINTR: operation aborted");
  }
}

function isWithinRoot(rootPath: string, candidatePath: string): boolean {
  const rel = path.relative(rootPath, candidatePath);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(`..${path.sep}`)) return false;
  if (path.isAbsolute(rel)) return false;
  return true;
}

function mapNodeFsError(err: unknown, vfsPath: string): Error {
  if (err instanceof VFSError) return err;
  const code = (err as { code?: string } | null)?.code;
  switch (code) {
    case "ENOENT":
      return VFSError.enoent(vfsPath);
    case "EEXIST":
      return VFSError.eexist(vfsPath);
    case "ENOTEMPTY":
      return new VFSError("EEXIST", vfsPath, `ENOTEMPTY: directory not empty, '${vfsPath}'`);
    case "ENOTDIR":
      return VFSError.enotdir(vfsPath);
    case "EISDIR":
      return VFSError.eisdir(vfsPath);
    case "EACCES":
      return VFSError.eacces(vfsPath);
    case "EPERM":
      return VFSError.eperm(vfsPath);
    case "EINVAL":
      return VFSError.einval(vfsPath);
    case "ELOOP":
      return VFSError.eloop(vfsPath);
    case "EROFS":
      return VFSError.erofs(vfsPath);
    default:
      return err instanceof Error ? err : new Error(String(err));
  }
}

function statsToVfsStat(st: fs.Stats, linkTarget?: string): VFSStat {
  if (st.isSymbolicLink()) {
    return {
      type: "symlink",
      size: st.size,
      mtime: st.mtime,
      ctime: st.ctime,
      mode: st.mode,
      target: linkTarget
    };
  }
  if (st.isDirectory()) {
    return {
      type: "directory",
      size: 0,
      mtime: st.mtime,
      ctime: st.ctime,
      mode: st.mode
    };
  }
  return {
    type: "file",
    size: st.size,
    mtime: st.mtime,
    ctime: st.ctime,
    mode: st.mode
  };
}

/**
 * Node.js host filesystem driver sandboxed under a configured root directory.
 */
export class NodeLocalFsDriver implements SchemanixDriver {
  readonly id = "local-node";
  readonly name = "Node Local Filesystem Driver";
  readonly capabilities: DriverCapabilities;
  readonly rootDir: string;
  private readonly canonicalRoot: string;

  constructor(options: NodeLocalFsDriverOptions) {
    this.rootDir = path.resolve(options.rootDir);
    try {
      this.canonicalRoot = fs.realpathSync(this.rootDir);
    } catch {
      this.canonicalRoot = this.rootDir;
    }
    this.capabilities = {
      readOnly: Boolean(options.readOnly),
      supportsRename: true,
      supportsSymlinks: true,
      supportsMkdir: true
    };
  }

  private assertWritable(vfsPath: string): void {
    if (this.capabilities.readOnly) {
      throw VFSError.erofs(vfsPath);
    }
  }

  private async resolveHostPath(
    vfsPath: string,
    followFinalSymlink: boolean
  ): Promise<string> {
    if (vfsPath.includes("\0")) {
      throw VFSError.einval(vfsPath, "EINVAL: null byte in path");
    }

    const rawRel = vfsPath.replace(/\\/g, "/").replace(/^\/+/, "");
    const rawCandidate = path.resolve(this.canonicalRoot, rawRel);
    if (!isWithinRoot(this.canonicalRoot, rawCandidate)) {
      throw VFSError.eacces(vfsPath, `EACCES: path '${vfsPath}' escapes sandbox root`);
    }

    const norm = normalizePath(vfsPath);
    const relFromRoot = norm === "/" ? "" : norm.slice(1);
    const lexicalTarget = path.resolve(this.canonicalRoot, relFromRoot);

    if (!isWithinRoot(this.canonicalRoot, lexicalTarget)) {
      throw VFSError.eacces(vfsPath, `EACCES: path '${vfsPath}' escapes sandbox root`);
    }
    if (lexicalTarget === this.canonicalRoot) {
      return this.canonicalRoot;
    }

    // Verify existing ancestor path does not escape via symlinks outside root
    let probe = followFinalSymlink ? lexicalTarget : path.dirname(lexicalTarget);
    const maxAscent = 64;
    for (let i = 0; i < maxAscent; i++) {
      try {
        const real = await fs.promises.realpath(probe);
        if (!isWithinRoot(this.canonicalRoot, real)) {
          throw VFSError.eacces(
            vfsPath,
            `EACCES: resolved path for '${vfsPath}' escapes sandbox root`
          );
        }
        break;
      } catch (err) {
        if ((err as { code?: string } | null)?.code === "ENOENT") {
          const parent = path.dirname(probe);
          if (parent === probe) break;
          probe = parent;
          continue;
        }
        if (err instanceof VFSError) throw err;
        break;
      }
    }

    return lexicalTarget;
  }

  private formatLinkTarget(rawTarget: string, linkHostPath: string, vfsPath: string): string {
    const cleaned = rawTarget.replace(/^\\\\\?\\/, "");
    if (path.isAbsolute(cleaned)) {
      if (!isWithinRoot(this.canonicalRoot, cleaned)) {
        throw VFSError.eacces(vfsPath, `EACCES: symlink target '${rawTarget}' escapes sandbox root`);
      }
      const rel = path.relative(this.canonicalRoot, cleaned);
      return rel === "" ? "/" : `/${rel.split(path.sep).join("/")}`;
    }

    const resolvedRel = path.resolve(path.dirname(linkHostPath), cleaned);
    if (!isWithinRoot(this.canonicalRoot, resolvedRel)) {
      throw VFSError.eacces(vfsPath, `EACCES: symlink target '${rawTarget}' escapes sandbox root`);
    }
    return cleaned.split(path.sep).join("/");
  }

  async stat(vfsPath: string, signal?: AbortSignal): Promise<VFSStat> {
    checkAborted(signal, vfsPath);
    try {
      const hostPath = await this.resolveHostPath(vfsPath, true);
      const st = await fs.promises.stat(hostPath);
      return statsToVfsStat(st);
    } catch (err) {
      throw mapNodeFsError(err, vfsPath);
    }
  }

  async lstat(vfsPath: string, signal?: AbortSignal): Promise<VFSStat> {
    checkAborted(signal, vfsPath);
    try {
      const hostPath = await this.resolveHostPath(vfsPath, false);
      const st = await fs.promises.lstat(hostPath);
      let target: string | undefined;
      if (st.isSymbolicLink()) {
        const rawTarget = await fs.promises.readlink(hostPath);
        target = this.formatLinkTarget(rawTarget, hostPath, vfsPath);
      }
      return statsToVfsStat(st, target);
    } catch (err) {
      throw mapNodeFsError(err, vfsPath);
    }
  }

  async readdir(vfsPath: string, signal?: AbortSignal): Promise<VFSDirEntry[]> {
    checkAborted(signal, vfsPath);
    try {
      const hostPath = await this.resolveHostPath(vfsPath, true);
      const dirents = await fs.promises.readdir(hostPath, { withFileTypes: true });
      const entries: VFSDirEntry[] = [];

      for (const dirent of dirents) {
        checkAborted(signal, vfsPath);
        const childHost = path.join(hostPath, dirent.name);
        try {
          const st = await fs.promises.lstat(childHost);
          let type: VFSDirEntry["type"] = "file";
          let target: string | undefined;
          if (st.isSymbolicLink()) {
            type = "symlink";
            const rawTarget = await fs.promises.readlink(childHost).catch(() => undefined);
            target =
              rawTarget !== undefined
                ? this.formatLinkTarget(rawTarget, childHost, `${vfsPath}/${dirent.name}`)
                : undefined;
          } else if (st.isDirectory()) {
            type = "directory";
          }
          entries.push({
            name: dirent.name,
            type,
            size: type === "directory" ? 0 : st.size,
            mtime: st.mtime,
            target
          });
        } catch {
          entries.push({
            name: dirent.name,
            type: dirent.isDirectory() ? "directory" : dirent.isSymbolicLink() ? "symlink" : "file"
          });
        }
      }

      entries.sort((a, b) => a.name.localeCompare(b.name));
      return entries;
    } catch (err) {
      throw mapNodeFsError(err, vfsPath);
    }
  }

  async readFile(
    vfsPath: string,
    encoding: VFSEncoding = "utf-8",
    signal?: AbortSignal
  ): Promise<string | Uint8Array> {
    checkAborted(signal, vfsPath);
    try {
      const hostPath = await this.resolveHostPath(vfsPath, true);
      const buf = await fs.promises.readFile(hostPath, { signal });
      if (encoding === "binary") {
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      }
      return textDecoder.decode(buf);
    } catch (err) {
      throw mapNodeFsError(err, vfsPath);
    }
  }

  async readlink(linkPath: string, signal?: AbortSignal): Promise<string> {
    checkAborted(signal, linkPath);
    try {
      const hostPath = await this.resolveHostPath(linkPath, false);
      const rawTarget = await fs.promises.readlink(hostPath);
      return this.formatLinkTarget(rawTarget, hostPath, linkPath);
    } catch (err) {
      throw mapNodeFsError(err, linkPath);
    }
  }

  async writeFile(
    vfsPath: string,
    content: string | Uint8Array,
    signal?: AbortSignal
  ): Promise<void> {
    checkAborted(signal, vfsPath);
    this.assertWritable(vfsPath);
    try {
      const hostPath = await this.resolveHostPath(vfsPath, true);
      await fs.promises.mkdir(path.dirname(hostPath), { recursive: true });
      await fs.promises.writeFile(hostPath, content, { signal });
    } catch (err) {
      throw mapNodeFsError(err, vfsPath);
    }
  }

  async rename(oldPath: string, newPath: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, oldPath);
    this.assertWritable(oldPath);
    try {
      const oldHost = await this.resolveHostPath(oldPath, false);
      const newHost = await this.resolveHostPath(newPath, false);
      await fs.promises.mkdir(path.dirname(newHost), { recursive: true });
      await fs.promises.rename(oldHost, newHost);
    } catch (err) {
      throw mapNodeFsError(err, oldPath);
    }
  }

  async unlink(vfsPath: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, vfsPath);
    this.assertWritable(vfsPath);
    try {
      const hostPath = await this.resolveHostPath(vfsPath, false);
      await fs.promises.unlink(hostPath);
    } catch (err) {
      throw mapNodeFsError(err, vfsPath);
    }
  }

  async mkdir(vfsPath: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, vfsPath);
    this.assertWritable(vfsPath);
    try {
      const hostPath = await this.resolveHostPath(vfsPath, false);
      await fs.promises.mkdir(hostPath);
    } catch (err) {
      throw mapNodeFsError(err, vfsPath);
    }
  }

  async rmdir(vfsPath: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, vfsPath);
    this.assertWritable(vfsPath);
    try {
      const hostPath = await this.resolveHostPath(vfsPath, false);
      await fs.promises.rmdir(hostPath);
    } catch (err) {
      throw mapNodeFsError(err, vfsPath);
    }
  }

  async symlink(target: string, linkPath: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, linkPath);
    this.assertWritable(linkPath);
    try {
      const linkHost = await this.resolveHostPath(linkPath, false);
      let osTarget = target;
      if (target.startsWith("/")) {
        osTarget = await this.resolveHostPath(target, false);
      } else {
        const resolvedRel = path.resolve(path.dirname(linkHost), target);
        if (!isWithinRoot(this.canonicalRoot, resolvedRel)) {
          throw VFSError.eacces(linkPath, `EACCES: symlink target '${target}' escapes sandbox root`);
        }
      }
      await fs.promises.mkdir(path.dirname(linkHost), { recursive: true });
      await fs.promises.symlink(osTarget, linkHost);
    } catch (err) {
      throw mapNodeFsError(err, linkPath);
    }
  }
}
