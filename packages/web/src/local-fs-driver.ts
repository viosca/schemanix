import {
  VFSError,
  basename,
  dirname,
  joinPath,
  normalizePath,
  splitPath,
  type DriverCapabilities,
  type SchemanixDriver,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";

export interface FileSystemWritableFileStreamLike {
  write(data: string | Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export interface FileSystemFileLike {
  size?: number;
  lastModified?: number;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface FileSystemHandleLike {
  readonly kind: "file" | "directory";
  readonly name: string;
}

export interface FileSystemFileHandleLike extends FileSystemHandleLike {
  readonly kind: "file";
  getFile(): Promise<FileSystemFileLike>;
  createWritable(): Promise<FileSystemWritableFileStreamLike>;
}

export interface FileSystemDirectoryHandleLike extends FileSystemHandleLike {
  readonly kind: "directory";
  getFileHandle(
    name: string,
    options?: { create?: boolean }
  ): Promise<FileSystemFileHandleLike>;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean }
  ): Promise<FileSystemDirectoryHandleLike>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  values(): AsyncIterable<FileSystemHandleLike>;
}

export interface StagedLocalFile {
  path: string;
  content: string | Uint8Array;
  lastModified?: number;
}

export interface BrowserLocalFsDriverOptions {
  directoryHandle?: FileSystemDirectoryHandleLike;
  readOnly?: boolean;
  onDownload?: (filename: string, content: string | Uint8Array, mimeType: string) => void;
}

interface MemoryFileEntry {
  kind: "file";
  bytes: Uint8Array;
  mtime: Date;
}

interface MemoryDirEntry {
  kind: "directory";
  mtime: Date;
}

type MemoryNode = MemoryFileEntry | MemoryDirEntry;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function checkAborted(signal: AbortSignal | undefined, path: string): void {
  if (signal?.aborted) {
    throw VFSError.eintr(path, "EINTR: operation aborted");
  }
}

function toBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? textEncoder.encode(content) : new Uint8Array(content);
}

function isNotFoundError(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name;
  return name === "NotFoundError";
}

function isTypeMismatchError(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name;
  return name === "TypeMismatchError";
}

/**
 * Browser-safe `/local` filesystem driver supporting Chromium File System Access API
 * (`showDirectoryPicker()`) with an in-memory staging tree & download/upload helpers.
 */
export class BrowserLocalFsDriver implements SchemanixDriver {
  readonly id = "local-browser";
  readonly name = "Browser Local Filesystem Driver";
  readonly capabilities: DriverCapabilities;

  private directoryHandle?: FileSystemDirectoryHandleLike;
  private readonly onDownloadHook?: (
    filename: string,
    content: string | Uint8Array,
    mimeType: string
  ) => void;
  private readonly memNodes = new Map<string, MemoryNode>();

  constructor(options: BrowserLocalFsDriverOptions = {}) {
    this.directoryHandle = options.directoryHandle;
    this.onDownloadHook = options.onDownload;
    this.capabilities = {
      readOnly: Boolean(options.readOnly),
      supportsRename: true,
      supportsSymlinks: false,
      supportsMkdir: true
    };
    this.memNodes.set("/", { kind: "directory", mtime: new Date(0) });
  }

  get hasDirectoryHandle(): boolean {
    return this.directoryHandle !== undefined;
  }

  attachDirectoryHandle(handle: FileSystemDirectoryHandleLike | undefined): void {
    this.directoryHandle = handle;
  }

  async pickDirectory(
    picker?: () => Promise<FileSystemDirectoryHandleLike>
  ): Promise<FileSystemDirectoryHandleLike> {
    const pickerFn =
      picker ??
      (globalThis as unknown as { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandleLike> })
        .showDirectoryPicker;
    if (typeof pickerFn !== "function") {
      throw new Error(
        "File System Access API (showDirectoryPicker) is unavailable in this browser; using staging fallback."
      );
    }
    const handle = await pickerFn();
    this.directoryHandle = handle;
    return handle;
  }

  private assertWritable(path: string): void {
    if (this.capabilities.readOnly) {
      throw VFSError.erofs(path);
    }
  }

  private async resolveHandleNode(
    root: FileSystemDirectoryHandleLike,
    vfsPath: string
  ): Promise<FileSystemHandleLike> {
    const norm = normalizePath(vfsPath);
    if (norm === "/") return root;
    const segments = splitPath(norm);
    let currentDir = root;

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const isLast = i === segments.length - 1;
      try {
        currentDir = await currentDir.getDirectoryHandle(seg, { create: false });
        if (isLast) return currentDir;
      } catch (dirErr) {
        if (!isLast) {
          if (isTypeMismatchError(dirErr)) {
            throw VFSError.enotdir(vfsPath);
          }
          throw VFSError.enoent(vfsPath);
        }
        try {
          return await currentDir.getFileHandle(seg, { create: false });
        } catch (fileErr) {
          if (isNotFoundError(fileErr)) {
            throw VFSError.enoent(vfsPath);
          }
          throw fileErr instanceof Error ? fileErr : new Error(String(fileErr));
        }
      }
    }

    return currentDir;
  }

  private async resolveOrCreateParentHandle(
    root: FileSystemDirectoryHandleLike,
    vfsPath: string,
    createParents: boolean
  ): Promise<{ parent: FileSystemDirectoryHandleLike; name: string }> {
    const norm = normalizePath(vfsPath);
    if (norm === "/") {
      throw VFSError.einval(vfsPath);
    }
    const segments = splitPath(norm);
    let current = root;
    for (let i = 0; i < segments.length - 1; i++) {
      try {
        current = await current.getDirectoryHandle(segments[i], { create: createParents });
      } catch (err) {
        if (isTypeMismatchError(err)) {
          throw VFSError.enotdir(vfsPath);
        }
        if (isNotFoundError(err)) {
          throw VFSError.enoent(vfsPath);
        }
        throw err instanceof Error ? err : new Error(String(err));
      }
    }
    return { parent: current, name: segments[segments.length - 1] };
  }

  private ensureMemParentDirs(vfsPath: string): void {
    const parent = dirname(normalizePath(vfsPath));
    const segments = splitPath(parent);
    let cur = "/";
    for (const seg of segments) {
      cur = joinPath(cur, seg);
      const existing = this.memNodes.get(cur);
      if (!existing) {
        this.memNodes.set(cur, { kind: "directory", mtime: new Date() });
      } else if (existing.kind !== "directory") {
        throw VFSError.enotdir(vfsPath);
      }
    }
  }

  async stat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    checkAborted(signal, path);
    const norm = normalizePath(path);

    if (this.directoryHandle) {
      const handle = await this.resolveHandleNode(this.directoryHandle, norm);
      if (handle.kind === "directory") {
        return { type: "directory", size: 0, mtime: new Date(0) };
      }
      const file = await (handle as FileSystemFileHandleLike).getFile();
      return {
        type: "file",
        size: file.size ?? (await file.arrayBuffer()).byteLength,
        mtime: file.lastModified ? new Date(file.lastModified) : new Date(0)
      };
    }

    const node = this.memNodes.get(norm);
    if (!node) throw VFSError.enoent(path);
    if (node.kind === "directory") {
      return { type: "directory", size: 0, mtime: node.mtime };
    }
    return { type: "file", size: node.bytes.byteLength, mtime: node.mtime };
  }

  async lstat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    return this.stat(path, signal);
  }

  async readdir(path: string, signal?: AbortSignal): Promise<VFSDirEntry[]> {
    checkAborted(signal, path);
    const norm = normalizePath(path);

    if (this.directoryHandle) {
      const handle = await this.resolveHandleNode(this.directoryHandle, norm);
      if (handle.kind !== "directory") {
        throw VFSError.enotdir(path);
      }
      const entries: VFSDirEntry[] = [];
      for await (const child of (handle as FileSystemDirectoryHandleLike).values()) {
        checkAborted(signal, path);
        if (child.kind === "directory") {
          entries.push({ name: child.name, type: "directory", size: 0 });
        } else {
          const file = await (child as FileSystemFileHandleLike).getFile().catch(() => null);
          entries.push({
            name: child.name,
            type: "file",
            size: file?.size,
            mtime: file?.lastModified ? new Date(file.lastModified) : undefined
          });
        }
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      return entries;
    }

    const node = this.memNodes.get(norm);
    if (!node) throw VFSError.enoent(path);
    if (node.kind !== "directory") throw VFSError.enotdir(path);

    const prefix = norm === "/" ? "/" : `${norm}/`;
    const entries: VFSDirEntry[] = [];
    for (const [candidate, entry] of this.memNodes.entries()) {
      if (candidate === "/" || !candidate.startsWith(prefix)) continue;
      const rest = candidate.slice(prefix.length);
      if (!rest || rest.includes("/")) continue;
      entries.push({
        name: rest,
        type: entry.kind,
        size: entry.kind === "directory" ? 0 : entry.bytes.byteLength,
        mtime: entry.mtime
      });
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
    const norm = normalizePath(path);

    if (this.directoryHandle) {
      const handle = await this.resolveHandleNode(this.directoryHandle, norm);
      if (handle.kind === "directory") throw VFSError.eisdir(path);
      const file = await (handle as FileSystemFileHandleLike).getFile();
      if (encoding === "binary") {
        return new Uint8Array(await file.arrayBuffer());
      }
      return file.text();
    }

    const node = this.memNodes.get(norm);
    if (!node) throw VFSError.enoent(path);
    if (node.kind === "directory") throw VFSError.eisdir(path);
    if (encoding === "binary") {
      return new Uint8Array(node.bytes);
    }
    return textDecoder.decode(node.bytes);
  }

  async readlink(linkPath: string, _signal?: AbortSignal): Promise<string> {
    throw VFSError.enotsup("readlink", linkPath);
  }

  async writeFile(
    path: string,
    content: string | Uint8Array,
    signal?: AbortSignal
  ): Promise<void> {
    checkAborted(signal, path);
    this.assertWritable(path);
    const norm = normalizePath(path);
    if (norm === "/") throw VFSError.eisdir(path);

    if (this.directoryHandle) {
      const { parent, name } = await this.resolveOrCreateParentHandle(
        this.directoryHandle,
        norm,
        true
      );
      const fileHandle = await parent.getFileHandle(name, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(content);
      await writable.close();
      return;
    }

    this.ensureMemParentDirs(norm);
    const existing = this.memNodes.get(norm);
    if (existing?.kind === "directory") {
      throw VFSError.eisdir(path);
    }
    this.memNodes.set(norm, {
      kind: "file",
      bytes: toBytes(content),
      mtime: new Date()
    });
  }

  async rename(oldPath: string, newPath: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, oldPath);
    this.assertWritable(oldPath);
    const fromNorm = normalizePath(oldPath);
    const toNorm = normalizePath(newPath);
    if (fromNorm === toNorm) return;

    if (this.directoryHandle) {
      const st = await this.stat(fromNorm, signal);
      if (st.type === "directory") {
        await this.mkdir(toNorm, signal).catch((err) => {
          if (!(err instanceof VFSError && err.code === "EEXIST")) throw err;
        });
        const entries = await this.readdir(fromNorm, signal);
        for (const e of entries) {
          await this.rename(joinPath(fromNorm, e.name), joinPath(toNorm, e.name), signal);
        }
        await this.rmdir(fromNorm, signal);
        return;
      }
      const data = await this.readFile(fromNorm, "binary", signal);
      await this.writeFile(toNorm, data, signal);
      await this.unlink(fromNorm, signal);
      return;
    }

    const fromNode = this.memNodes.get(fromNorm);
    if (!fromNode) throw VFSError.enoent(oldPath);
    this.ensureMemParentDirs(toNorm);

    if (fromNode.kind === "file") {
      this.memNodes.delete(fromNorm);
      this.memNodes.set(toNorm, {
        kind: "file",
        bytes: fromNode.bytes,
        mtime: new Date()
      });
      return;
    }

    const prefix = `${fromNorm}/`;
    const movedEntries: Array<[string, MemoryNode]> = [];
    for (const [k, v] of this.memNodes.entries()) {
      if (k === fromNorm || k.startsWith(prefix)) {
        movedEntries.push([k, v]);
      }
    }
    for (const [k] of movedEntries) {
      this.memNodes.delete(k);
    }
    for (const [k, v] of movedEntries) {
      const suffix = k.slice(fromNorm.length);
      this.memNodes.set(`${toNorm}${suffix}`, v);
    }
  }

  async unlink(path: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, path);
    this.assertWritable(path);
    const norm = normalizePath(path);
    if (norm === "/") throw VFSError.eisdir(path);

    if (this.directoryHandle) {
      const st = await this.stat(norm, signal);
      if (st.type === "directory") throw VFSError.eisdir(path);
      const { parent, name } = await this.resolveOrCreateParentHandle(
        this.directoryHandle,
        norm,
        false
      );
      await parent.removeEntry(name, { recursive: false });
      return;
    }

    const node = this.memNodes.get(norm);
    if (!node) throw VFSError.enoent(path);
    if (node.kind === "directory") throw VFSError.eisdir(path);
    this.memNodes.delete(norm);
  }

  async mkdir(path: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, path);
    this.assertWritable(path);
    const norm = normalizePath(path);
    if (norm === "/") throw VFSError.eexist(path);

    if (this.directoryHandle) {
      const { parent, name } = await this.resolveOrCreateParentHandle(
        this.directoryHandle,
        norm,
        false
      );
      try {
        await parent.getDirectoryHandle(name, { create: false });
        throw VFSError.eexist(path);
      } catch (err) {
        if (err instanceof VFSError) throw err;
        if (isTypeMismatchError(err)) throw VFSError.eexist(path);
      }
      await parent.getDirectoryHandle(name, { create: true });
      return;
    }

    if (this.memNodes.has(norm)) throw VFSError.eexist(path);
    const parent = this.memNodes.get(dirname(norm));
    if (!parent) throw VFSError.enoent(path);
    if (parent.kind !== "directory") throw VFSError.enotdir(path);
    this.memNodes.set(norm, { kind: "directory", mtime: new Date() });
  }

  async rmdir(path: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, path);
    this.assertWritable(path);
    const norm = normalizePath(path);
    if (norm === "/") throw VFSError.eperm(path);

    if (this.directoryHandle) {
      const entries = await this.readdir(norm, signal);
      if (entries.length > 0) {
        throw new VFSError("EEXIST", path, `ENOTEMPTY: directory not empty, '${path}'`);
      }
      const { parent, name } = await this.resolveOrCreateParentHandle(
        this.directoryHandle,
        norm,
        false
      );
      await parent.removeEntry(name, { recursive: false });
      return;
    }

    const node = this.memNodes.get(norm);
    if (!node) throw VFSError.enoent(path);
    if (node.kind !== "directory") throw VFSError.enotdir(path);
    const prefix = `${norm}/`;
    for (const k of this.memNodes.keys()) {
      if (k.startsWith(prefix)) {
        throw new VFSError("EEXIST", path, `ENOTEMPTY: directory not empty, '${path}'`);
      }
    }
    this.memNodes.delete(norm);
  }

  async symlink(_target: string, linkPath: string): Promise<void> {
    throw VFSError.enotsup("symlink", linkPath);
  }

  /**
   * Imports staged/dropped browser files into the local driver tree.
   */
  async importFiles(files: ReadonlyArray<StagedLocalFile>, targetDir = "/"): Promise<number> {
    const baseDir = normalizePath(targetDir);
    let count = 0;
    for (const file of files) {
      const rel = file.path.replace(/^\/+/, "");
      const dest = baseDir === "/" ? `/${rel}` : joinPath(baseDir, rel);
      await this.writeFile(dest, file.content);
      count++;
    }
    return count;
  }

  /**
   * Collects all files under a subpath as UTF-8/binary pairs for download or archive export.
   */
  async exportFiles(subPath = "/"): Promise<Array<{ path: string; content: Uint8Array }>> {
    const norm = normalizePath(subPath);
    const st = await this.stat(norm);
    if (st.type === "file") {
      const data = await this.readFile(norm, "binary");
      return [
        {
          path: basename(norm),
          content: typeof data === "string" ? textEncoder.encode(data) : data
        }
      ];
    }

    const out: Array<{ path: string; content: Uint8Array }> = [];
    const walk = async (dirPath: string, relPrefix: string): Promise<void> => {
      const entries = await this.readdir(dirPath);
      for (const entry of entries) {
        const childPath = joinPath(dirPath, entry.name);
        const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (entry.type === "directory") {
          await walk(childPath, childRel);
        } else {
          const data = await this.readFile(childPath, "binary");
          out.push({
            path: childRel,
            content: typeof data === "string" ? textEncoder.encode(data) : data
          });
        }
      }
    };

    await walk(norm, "");
    return out;
  }

  async exportJsonArchive(subPath = "/"): Promise<string> {
    const files = await this.exportFiles(subPath);
    return (
      JSON.stringify(
        {
          schemanixArchive: 1,
          format: "json",
          exportedAt: new Date().toISOString(),
          root: normalizePath(subPath),
          files: files.map((f) => ({
            path: f.path,
            content: textDecoder.decode(f.content)
          }))
        },
        null,
        2
      ) + "\n"
    );
  }

  triggerBrowserDownload(
    filename: string,
    content: string | Uint8Array,
    mimeType = "application/json"
  ): boolean {
    if (this.onDownloadHook) {
      this.onDownloadHook(filename, content, mimeType);
      return true;
    }

    const g = globalThis as unknown as {
      Blob?: new (parts: Array<string | ArrayBuffer>, opts?: { type?: string }) => unknown;
      URL?: { createObjectURL?: (blob: unknown) => string; revokeObjectURL?: (url: string) => void };
      document?: {
        createElement?: (tag: string) => {
          href: string;
          download: string;
          style?: { display?: string };
          click: () => void;
          remove?: () => void;
        };
        body?: { appendChild?: (el: unknown) => void };
      };
    };

    if (!g.Blob || !g.URL?.createObjectURL || !g.document?.createElement) {
      return false;
    }

    const payload =
      typeof content === "string"
        ? content
        : content.slice().buffer;
    const blob = new g.Blob([payload], { type: mimeType });
    const url = g.URL.createObjectURL(blob);
    const link = g.document.createElement("a");
    link.href = url;
    link.download = filename;
    if (link.style) link.style.display = "none";
    g.document.body?.appendChild?.(link);
    link.click();
    link.remove?.();
    g.URL.revokeObjectURL?.(url);
    return true;
  }
}
