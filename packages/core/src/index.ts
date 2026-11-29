export * from "./path.js";
export * from "./cache.js";
export * from "./transport.js";
export * from "./throttler.js";
export * from "./vfs.js";

export type VFSErrorCode =
  | "ENOENT"
  | "EEXIST"
  | "ENOTDIR"
  | "EISDIR"
  | "EROFS"
  | "ENOTSUP"
  | "EPERM"
  | "EINVAL"
  | "ELOOP"
  | "EACCES"
  | "EINTR"
  | "E2BIG";

/**
 * Standardized POSIX filesystem error thrown by kernel and schema drivers.
 */
export class VFSError extends Error {
  readonly code: VFSErrorCode;
  readonly path: string;

  constructor(code: VFSErrorCode, path: string, message?: string) {
    super(message ?? `${code}: ${path}`);
    this.name = "VFSError";
    this.code = code;
    this.path = path;
  }

  static enoent(path: string, message?: string): VFSError {
    return new VFSError("ENOENT", path, message ?? `ENOENT: no such file or directory, '${path}'`);
  }

  static eexist(path: string, message?: string): VFSError {
    return new VFSError("EEXIST", path, message ?? `EEXIST: file already exists, '${path}'`);
  }

  static enotdir(path: string, message?: string): VFSError {
    return new VFSError("ENOTDIR", path, message ?? `ENOTDIR: not a directory, '${path}'`);
  }

  static eisdir(path: string, message?: string): VFSError {
    return new VFSError("EISDIR", path, message ?? `EISDIR: illegal operation on a directory, '${path}'`);
  }

  static erofs(path: string, message?: string): VFSError {
    return new VFSError("EROFS", path, message ?? `EROFS: read-only file system, '${path}'`);
  }

  static enotsup(op: string, path: string, message?: string): VFSError {
    return new VFSError("ENOTSUP", path, message ?? `ENOTSUP: operation '${op}' not supported on '${path}'`);
  }

  static einval(path: string, message?: string): VFSError {
    return new VFSError("EINVAL", path, message ?? `EINVAL: invalid argument, '${path}'`);
  }

  static eloop(path: string, message?: string): VFSError {
    return new VFSError("ELOOP", path, message ?? `ELOOP: too many levels of symbolic links, '${path}'`);
  }

  static eacces(path: string, message?: string): VFSError {
    return new VFSError("EACCES", path, message ?? `EACCES: permission denied, '${path}'`);
  }

  static eperm(path: string, message?: string): VFSError {
    return new VFSError("EPERM", path, message ?? `EPERM: operation not permitted, '${path}'`);
  }

  static eintr(path = "", message?: string): VFSError {
    return new VFSError("EINTR", path, message ?? `EINTR: interrupted system call${path ? `, '${path}'` : ""}`);
  }

  static e2big(path: string, message?: string): VFSError {
    return new VFSError(
      "E2BIG",
      path,
      message ?? `E2BIG: result or collection too large to serialize, '${path}'`
    );
  }
}

export function isJsonModeTag(modeTag?: string): boolean {
  return Boolean(modeTag && modeTag.trim().startsWith("j:"));
}

export type VFSNodeType = "file" | "directory" | "symlink";

export type VFSEncoding = "utf-8" | "utf8" | "binary";

export interface VFSMetric {
  value: number;
  unit?: string;
}

export type VFSMetadataValue = string | number | boolean | string[] | null | undefined;

export interface VFSStat {
  type: VFSNodeType;
  size: number;
  mtime: Date;
  ctime?: Date;
  mode?: number;
  modeTag?: string;
  owner?: string;
  metric?: VFSMetric;
  metadata?: Record<string, VFSMetadataValue>;
  entityId?: string;
  target?: string;
}

export interface VFSDirEntry {
  name: string;
  type: VFSNodeType;
  size?: number;
  mtime?: Date;
  modeTag?: string;
  owner?: string;
  metric?: VFSMetric;
  metadata?: Record<string, VFSMetadataValue>;
  entityId?: string;
  target?: string;
}

export interface DriverHomeResolution {
  username: string;
  homePath: string;
}

export interface DriverStatColumnSpec {
  key: string;
  aliases?: ReadonlyArray<string>;
  header: string;
  align?: "left" | "right";
  unit?: string;
  sortOrder?: Readonly<Record<string, number>>;
  defaultSortDesc?: boolean;
}

export interface DriverFlagBadgeSpec {
  metadataKey: string;
  badge: string;
  aliases?: ReadonlyArray<string>;
}

export interface DriverManualTopicSpec {
  name: string;
  summary: string;
  synopsis: string | string[];
  options?: Array<{ flags: string; description: string }>;
  notes?: string[];
  examples?: string[];
}

/**
 * Standard async POSIX-like VFS syscall contract implemented by kernel and drivers.
 */
export interface SchemanixFileSystem {
  stat(path: string, signal?: AbortSignal): Promise<VFSStat>;
  lstat(path: string, signal?: AbortSignal): Promise<VFSStat>;
  readdir(path: string, signal?: AbortSignal): Promise<VFSDirEntry[]>;
  readFile(path: string, encoding?: VFSEncoding, signal?: AbortSignal): Promise<string | Uint8Array>;
  writeFile(path: string, content: string | Uint8Array, signal?: AbortSignal): Promise<void>;
  rename(oldPath: string, newPath: string, signal?: AbortSignal): Promise<void>;
  unlink(path: string, signal?: AbortSignal): Promise<void>;
  mkdir(path: string, signal?: AbortSignal): Promise<void>;
  rmdir(path: string, signal?: AbortSignal): Promise<void>;
  symlink(target: string, linkPath: string, signal?: AbortSignal): Promise<void>;
  readlink(linkPath: string, signal?: AbortSignal): Promise<string>;
  invalidatePath?(path: string): void;
  resolveEntity?(id: string, signal?: AbortSignal): Promise<string | null>;
  resolveHomeDirectory?(signal?: AbortSignal): Promise<DriverHomeResolution | null>;
  completePath?(dirPath: string, prefix: string, signal?: AbortSignal): Promise<string[] | null>;
}

export interface DriverCapabilities {
  readOnly?: boolean;
  supportsRename?: boolean;
  supportsSymlinks?: boolean;
  supportsMkdir?: boolean;
  maxRequestsPerSecond?: number;
}

export interface SchemanixDriver extends SchemanixFileSystem {
  readonly id: string;
  readonly name: string;
  readonly capabilities: DriverCapabilities;
  readonly statColumns?: ReadonlyArray<DriverStatColumnSpec>;
  readonly flagBadges?: ReadonlyArray<DriverFlagBadgeSpec>;
  readonly manualTopics?: ReadonlyArray<DriverManualTopicSpec>;
  readonly scopeDescriptions?: Readonly<Record<string, string>>;
  bindEnv?(getEnv: (key: string) => string | undefined): void;
}

export interface HttpTransport {
  fetch(url: string, init?: RequestInit): Promise<Response>;
}

export interface GraphQLTransport {
  request<T = unknown>(
    operationName: string,
    query: string,
    variables?: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<T>;
}
