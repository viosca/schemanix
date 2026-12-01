import {
  VFSError,
  type DriverCapabilities,
  type SchemanixDriver,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";

export interface KeyValuePersistence {
  getItem(key: string): string | null | undefined;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export const DEFAULT_ETC_BASHRC = [
  "# /etc/bashrc — Schemanix system defaults",
  "alias ll='ls -l'",
  "alias la='ls -la'",
  "alias lv='ls -v'",
  "export PAGER=less",
  "# export SNX_FORMAT=json  # Default unpiped view: json | yaml | toon | gron",
  ""
].join("\n");

export const DEFAULT_ETC_MOTD = [
  "Welcome to Schemanix VFS Shell.",
  "Type 'help' for commands, 'ls /bin' for utilities, or edit '~/.bashrc' to persist aliases.",
  ""
].join("\n");

export const DEFAULT_USER_BASHRC = [
  "# ~/.bashrc — Personal Schemanix startup file (persisted locally)",
  "# Examples:",
  "#   alias l='ls -laT'",
  "#   alias lsv='ls -vH'",
  "#   export SNX_FORMAT=yaml  # json | yaml | toon | gron (unpiped stdout)",
  ""
].join("\n");

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

interface StoredFileRecord {
  content: string;
  mtime: number;
}

const ETC_STATE_KEY = "schemanix:etc:files";

const DEFAULT_ETC_FILES: Record<string, string> = {
  bashrc: DEFAULT_ETC_BASHRC,
  motd: DEFAULT_ETC_MOTD,
  shells: "/bin/sh\n/bin/schemanix\n"
};

/**
 * Writable `/etc` configuration driver seeded with system defaults and persisted
 * through an optional host key-value backend (`localStorage` in Web, `~/.schemanix/storage.json` in CLI).
 */
export class ShellEtcDriver implements SchemanixDriver {
  readonly id = "etc";
  readonly name = "System Configuration Driver";
  readonly capabilities: DriverCapabilities = {
    readOnly: false,
    supportsRename: true,
    supportsSymlinks: false,
    supportsMkdir: false
  };

  private readonly persistence?: KeyValuePersistence;
  private readonly files = new Map<string, StoredFileRecord>();

  constructor(persistence?: KeyValuePersistence) {
    this.persistence = persistence;
    const now = Date.now();
    for (const [name, content] of Object.entries(DEFAULT_ETC_FILES)) {
      this.files.set(name, { content, mtime: now });
    }
    this.loadFromPersistence();
  }

  private loadFromPersistence(): void {
    if (!this.persistence) return;
    try {
      const raw = this.persistence.getItem(ETC_STATE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, { content?: unknown; mtime?: unknown } | null>;
      if (!parsed || typeof parsed !== "object") return;
      for (const [name, rec] of Object.entries(parsed)) {
        if (!name || name.includes("/")) continue;
        if (rec === null) {
          this.files.delete(name);
        } else if (typeof rec.content === "string") {
          this.files.set(name, {
            content: rec.content,
            mtime: typeof rec.mtime === "number" ? rec.mtime : Date.now()
          });
        }
      }
    } catch {
      // Ignore corrupt persisted /etc JSON cleanly
    }
  }

  private saveToPersistence(): void {
    if (!this.persistence) return;
    try {
      const payload: Record<string, StoredFileRecord | null> = {};
      for (const defaultName of Object.keys(DEFAULT_ETC_FILES)) {
        if (!this.files.has(defaultName)) {
          payload[defaultName] = null;
        }
      }
      for (const [name, rec] of this.files.entries()) {
        if (name in DEFAULT_ETC_FILES && rec.content === DEFAULT_ETC_FILES[name]) {
          continue;
        }
        payload[name] = rec;
      }
      this.persistence.setItem(ETC_STATE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or serialization errors
    }
  }

  private normalizeName(path: string): string {
    return path.replace(/^\/+/, "");
  }

  async stat(path: string): Promise<VFSStat> {
    if (path === "/" || path === "") {
      return {
        type: "directory",
        size: 0,
        mtime: new Date(),
        modeTag: "d:dir",
        owner: "root"
      };
    }
    const name = this.normalizeName(path);
    if (name.includes("/")) throw VFSError.enoent(path);
    const rec = this.files.get(name);
    if (!rec) throw VFSError.enoent(path);
    return {
      type: "file",
      size: textEncoder.encode(rec.content).byteLength,
      mtime: new Date(rec.mtime),
      modeTag: "f:rw",
      owner: "root"
    };
  }

  async lstat(path: string): Promise<VFSStat> {
    return this.stat(path);
  }

  async readdir(path: string): Promise<VFSDirEntry[]> {
    const name = this.normalizeName(path);
    if (name) {
      if (this.files.has(name)) throw VFSError.enotdir(path);
      throw VFSError.enoent(path);
    }
    return Array.from(this.files.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([entryName, rec]) => ({
        name: entryName,
        type: "file" as const,
        size: textEncoder.encode(rec.content).byteLength,
        mtime: new Date(rec.mtime),
        modeTag: "f:rw",
        owner: "root"
      }));
  }

  async readFile(path: string, encoding: VFSEncoding = "utf-8"): Promise<string | Uint8Array> {
    const name = this.normalizeName(path);
    if (!name) throw VFSError.eisdir(path);
    if (name.includes("/")) throw VFSError.enoent(path);
    const rec = this.files.get(name);
    if (!rec) throw VFSError.enoent(path);
    return encoding === "binary" ? textEncoder.encode(rec.content) : rec.content;
  }

  async writeFile(path: string, content: string | Uint8Array): Promise<void> {
    const name = this.normalizeName(path);
    if (!name) throw VFSError.eisdir(path);
    if (name.includes("/")) throw VFSError.enoent(path);
    const text = typeof content === "string" ? content : textDecoder.decode(content);
    this.files.set(name, { content: text, mtime: Date.now() });
    this.saveToPersistence();
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const oldName = this.normalizeName(oldPath);
    const newName = this.normalizeName(newPath);
    if (!oldName || !newName || oldName.includes("/") || newName.includes("/")) {
      throw VFSError.einval(newPath);
    }
    const existing = this.files.get(oldName);
    if (!existing) throw VFSError.enoent(oldPath);
    this.files.delete(oldName);
    this.files.set(newName, { content: existing.content, mtime: Date.now() });
    this.saveToPersistence();
  }

  async unlink(path: string): Promise<void> {
    const name = this.normalizeName(path);
    if (!name) throw VFSError.eisdir(path);
    if (!this.files.delete(name)) throw VFSError.enoent(path);
    this.saveToPersistence();
  }

  async mkdir(path: string): Promise<void> {
    throw VFSError.enotsup("mkdir", path);
  }

  async rmdir(path: string): Promise<void> {
    throw VFSError.enotsup("rmdir", path);
  }

  async symlink(_target: string, linkPath: string): Promise<void> {
    throw VFSError.enotsup("symlink", linkPath);
  }

  async readlink(linkPath: string): Promise<string> {
    throw VFSError.einval(linkPath);
  }
}

export interface SingleFilePersistenceOptions {
  storageKey: string;
  defaultContent: string;
  owner?: string;
  persistence?: KeyValuePersistence;
}

const DELETED_SENTINEL = "__SCHEMANIX_DELETED__";

/**
 * Single-file bind-mount driver (e.g. `~/.bashrc`) backed by local host/browser persistence.
 */
export class SingleFilePersistenceDriver implements SchemanixDriver {
  readonly id = "rcfile";
  readonly name = "Persistent Single-File Mount Driver";
  readonly capabilities: DriverCapabilities = {
    readOnly: false,
    supportsRename: false,
    supportsSymlinks: false,
    supportsMkdir: false
  };

  private readonly storageKey: string;
  private readonly defaultContent: string;
  private readonly owner: string;
  private readonly persistence?: KeyValuePersistence;
  private content: string | null;
  private mtime: number;

  constructor(options: SingleFilePersistenceOptions) {
    this.storageKey = options.storageKey;
    this.defaultContent = options.defaultContent;
    this.owner = options.owner ?? "root";
    this.persistence = options.persistence;
    this.content = options.defaultContent;
    this.mtime = Date.now();
    this.loadFromPersistence();
  }

  private loadFromPersistence(): void {
    if (!this.persistence) return;
    try {
      const raw = this.persistence.getItem(this.storageKey);
      if (raw === null || raw === undefined) return;
      if (raw === DELETED_SENTINEL) {
        this.content = null;
        return;
      }
      try {
        const parsed = JSON.parse(raw) as { deleted?: boolean; content?: unknown; mtime?: unknown };
        if (parsed && typeof parsed === "object") {
          if (parsed.deleted) {
            this.content = null;
            return;
          }
          if (typeof parsed.content === "string") {
            this.content = parsed.content;
            this.mtime = typeof parsed.mtime === "number" ? parsed.mtime : Date.now();
            return;
          }
        }
      } catch {
        this.content = raw;
      }
    } catch {
      // Keep default content on persistence read failure
    }
  }

  private saveToPersistence(): void {
    if (!this.persistence) return;
    try {
      if (this.content === null) {
        this.persistence.setItem(this.storageKey, JSON.stringify({ deleted: true, mtime: this.mtime }));
      } else {
        this.persistence.setItem(
          this.storageKey,
          JSON.stringify({ content: this.content, mtime: this.mtime })
        );
      }
    } catch {
      // Ignore persistence write errors
    }
  }

  private ensureRootPath(path: string): void {
    if (path !== "/" && path !== "") {
      throw VFSError.enoent(path);
    }
  }

  async stat(path: string): Promise<VFSStat> {
    this.ensureRootPath(path);
    if (this.content === null) {
      throw VFSError.enoent(path);
    }
    return {
      type: "file",
      size: textEncoder.encode(this.content).byteLength,
      mtime: new Date(this.mtime),
      modeTag: "f:rw",
      owner: this.owner
    };
  }

  async lstat(path: string): Promise<VFSStat> {
    return this.stat(path);
  }

  async readdir(path: string): Promise<VFSDirEntry[]> {
    this.ensureRootPath(path);
    if (this.content === null) throw VFSError.enoent(path);
    throw VFSError.enotdir(path);
  }

  async readFile(path: string, encoding: VFSEncoding = "utf-8"): Promise<string | Uint8Array> {
    this.ensureRootPath(path);
    if (this.content === null) throw VFSError.enoent(path);
    return encoding === "binary" ? textEncoder.encode(this.content) : this.content;
  }

  async writeFile(path: string, content: string | Uint8Array): Promise<void> {
    this.ensureRootPath(path);
    this.content = typeof content === "string" ? content : textDecoder.decode(content);
    this.mtime = Date.now();
    this.saveToPersistence();
  }

  async rename(oldPath: string): Promise<void> {
    throw VFSError.enotsup("rename", oldPath);
  }

  async unlink(path: string): Promise<void> {
    this.ensureRootPath(path);
    if (this.content === null) throw VFSError.enoent(path);
    this.content = null;
    this.mtime = Date.now();
    this.saveToPersistence();
  }

  async mkdir(path: string): Promise<void> {
    throw VFSError.enotsup("mkdir", path);
  }

  async rmdir(path: string): Promise<void> {
    throw VFSError.enotsup("rmdir", path);
  }

  async symlink(_target: string, linkPath: string): Promise<void> {
    throw VFSError.enotsup("symlink", linkPath);
  }

  async readlink(linkPath: string): Promise<string> {
    throw VFSError.einval(linkPath);
  }
}
