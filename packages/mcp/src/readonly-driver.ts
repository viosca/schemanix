import {
  VFSError,
  type DriverCapabilities,
  type DriverFlagBadgeSpec,
  type DriverHomeResolution,
  type DriverManualTopicSpec,
  type DriverStatColumnSpec,
  type SchemanixDriver,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";

function downgradeModeTag(modeTag?: string): string | undefined {
  if (modeTag === "j:rw") return "j:ro";
  if (modeTag === "f:rw") return "f:ro";
  return modeTag;
}

function checkAborted(signal: AbortSignal | undefined, path: string): void {
  if (signal?.aborted) {
    throw VFSError.eintr(path, "EINTR: operation aborted");
  }
}

/**
 * Wraps any `SchemanixDriver` in a strict read-only boundary (`EROFS` on all
 * mutating syscalls, with writable mode tags downgraded to `j:ro`/`f:ro`).
 */
export class ReadOnlyDriverWrapper implements SchemanixDriver {
  readonly inner: SchemanixDriver;
  readonly id: string;
  readonly name: string;
  readonly capabilities: DriverCapabilities;
  readonly statColumns?: ReadonlyArray<DriverStatColumnSpec>;
  readonly flagBadges?: ReadonlyArray<DriverFlagBadgeSpec>;
  readonly manualTopics?: ReadonlyArray<DriverManualTopicSpec>;
  readonly scopeDescriptions?: Readonly<Record<string, string>>;

  constructor(inner: SchemanixDriver) {
    this.inner = inner;
    this.id = inner.id;
    this.name = `${inner.name} (Read-Only)`;
    this.capabilities = {
      ...inner.capabilities,
      readOnly: true
    };
    this.statColumns = inner.statColumns;
    this.flagBadges = inner.flagBadges;
    this.manualTopics = inner.manualTopics;
    this.scopeDescriptions = inner.scopeDescriptions;
  }

  bindEnv(getEnv: (key: string) => string | undefined): void {
    this.inner.bindEnv?.(getEnv);
  }

  invalidatePath(path: string): void {
    this.inner.invalidatePath?.(path);
  }

  resolveEntity(id: string, signal?: AbortSignal): Promise<string | null> {
    return this.inner.resolveEntity ? this.inner.resolveEntity(id, signal) : Promise.resolve(null);
  }

  resolveHomeDirectory(signal?: AbortSignal): Promise<DriverHomeResolution | null> {
    return this.inner.resolveHomeDirectory
      ? this.inner.resolveHomeDirectory(signal)
      : Promise.resolve(null);
  }

  completePath(dirPath: string, prefix: string, signal?: AbortSignal): Promise<string[] | null> {
    return this.inner.completePath
      ? this.inner.completePath(dirPath, prefix, signal)
      : Promise.resolve(null);
  }

  async stat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    const st = await this.inner.stat(path, signal);
    return {
      ...st,
      modeTag: downgradeModeTag(st.modeTag)
    };
  }

  async lstat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    const st = await this.inner.lstat(path, signal);
    return {
      ...st,
      modeTag: downgradeModeTag(st.modeTag)
    };
  }

  async readdir(path: string, signal?: AbortSignal): Promise<VFSDirEntry[]> {
    const entries = await this.inner.readdir(path, signal);
    return entries.map((entry) => ({
      ...entry,
      modeTag: downgradeModeTag(entry.modeTag)
    }));
  }

  readFile(
    path: string,
    encoding: VFSEncoding = "utf-8",
    signal?: AbortSignal
  ): Promise<string | Uint8Array> {
    return this.inner.readFile(path, encoding, signal);
  }

  readlink(linkPath: string, signal?: AbortSignal): Promise<string> {
    return this.inner.readlink(linkPath, signal);
  }

  async writeFile(
    path: string,
    _content: string | Uint8Array,
    signal?: AbortSignal
  ): Promise<void> {
    checkAborted(signal, path);
    throw VFSError.erofs(path);
  }

  async rename(oldPath: string, _newPath: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, oldPath);
    throw VFSError.erofs(oldPath);
  }

  async unlink(path: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, path);
    throw VFSError.erofs(path);
  }

  async mkdir(path: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, path);
    throw VFSError.erofs(path);
  }

  async rmdir(path: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, path);
    throw VFSError.erofs(path);
  }

  async symlink(_target: string, linkPath: string, signal?: AbortSignal): Promise<void> {
    checkAborted(signal, linkPath);
    throw VFSError.erofs(linkPath);
  }
}
