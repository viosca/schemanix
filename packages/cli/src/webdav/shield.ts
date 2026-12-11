/**
 * Explorer Shield & Atomic Editor Safe-Save Staging Buffer.
 * - Short-circuits OS metadata noise (desktop.ini, Thumbs.db, .DS_Store, ._*, etc.) in memory.
 * - Buffers temp-save files (.Card.json.tmp, Card.json~, *.swp, ~$*, etc.) in memory so
 *   editors performing write-temp + MOVE commit cleanly as one atomic VFS writeFile.
 */

const UNCONDITIONAL_OS_PROBES = new Set([
  "desktop.ini",
  "thumbs.db",
  "ehthumbs.db",
  "ehthumbs_vista.db",
  "autorun.inf",
  ".ds_store",
  ".localized",
  ".spotlight-v100",
  ".trashes",
  ".fseventsd",
  ".temporaryitems",
  "icon\r",
  "icon\u240d"
]);

const CONDITIONAL_FOLDER_COVER_PROBES = new Set(["folder.jpg", "folder.gif"]);

export interface OsProbeCheckOptions {
  /**
   * When true, `folder.jpg` / `folder.gif` are not short-circuited unconditionally so WebDAV
   * path resolution can serve genuine cover thumbnails in directories that expose them.
   */
  allowFolderCover?: boolean;
}

/**
 * Returns true if `name` is a conditional Windows Explorer folder cover filename.
 */
export function isFolderCoverProbeFilename(name: string): boolean {
  if (!name) return false;
  return CONDITIONAL_FOLDER_COVER_PROBES.has(name.toLowerCase());
}

/**
 * Returns true if `name` is a known Windows/macOS desktop metadata probe filename.
 */
export function isOsProbeFilename(name: string, options: OsProbeCheckOptions = {}): boolean {
  if (!name) return false;
  if (name.startsWith("._")) return true;
  const lower = name.toLowerCase();
  if (UNCONDITIONAL_OS_PROBES.has(lower)) return true;
  if (!options.allowFolderCover && CONDITIONAL_FOLDER_COVER_PROBES.has(lower)) return true;
  return false;
}

/**
 * Returns true if any segment in `segments` is a desktop metadata probe filename.
 */
export function hasOsProbeSegment(
  segments: ReadonlyArray<string>,
  options: OsProbeCheckOptions = {}
): boolean {
  return segments.some((seg) => isOsProbeFilename(seg, options));
}

const TEMP_SAVE_PATTERNS: RegExp[] = [
  /\.tmp$/i,
  /\.tmp\.[A-Za-z0-9_-]+$/i,
  /\.temp$/i,
  /~$/,
  /\.sw[opnx]$/i,
  /^~\$/,
  /^\.#/,
  /^#.*#$/,
  /^\.goutputstream-/,
  /\.sb-[A-Za-z0-9]+-[A-Za-z0-9]+$/
];

/**
 * Returns true if `name` matches an editor/OS temporary safe-save pattern
 * (e.g. `.Card.json.tmp`, `Card.json~`, `.Card.json.swp`, `~$Card.json`).
 */
export function isTempSaveFilename(name: string): boolean {
  if (!name) return false;
  return TEMP_SAVE_PATTERNS.some((re) => re.test(name));
}

export interface StagedFileEntry {
  key: string;
  parentVfsPath: string;
  fileName: string;
  content: Uint8Array;
  mtime: Date;
  etag: string;
}

export interface StagingBufferOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

/**
 * In-memory staging buffer for editor safe-save temp files.
 */
export class StagingBuffer {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly entries = new Map<string, { entry: StagedFileEntry; expiresAt: number }>();
  private seq = 0;

  constructor(options: StagingBufferOptions = {}) {
    this.ttlMs = Math.max(1000, options.ttlMs ?? 10 * 60_000);
    this.maxEntries = Math.max(10, options.maxEntries ?? 500);
    this.now = options.now ?? (() => Date.now());
  }

  private makeKey(parentVfsPath: string, fileName: string): string {
    const base = parentVfsPath === "/" ? "" : parentVfsPath;
    return `${base}/${fileName}`;
  }

  private pruneExpired(): void {
    const t = this.now();
    for (const [k, rec] of this.entries.entries()) {
      if (t >= rec.expiresAt) {
        this.entries.delete(k);
      }
    }
  }

  get(parentVfsPath: string, fileName: string): StagedFileEntry | undefined {
    this.pruneExpired();
    const key = this.makeKey(parentVfsPath, fileName);
    const rec = this.entries.get(key);
    if (!rec) return undefined;
    // Refresh LRU order and expiration on access
    this.entries.delete(key);
    rec.expiresAt = this.now() + this.ttlMs;
    this.entries.set(key, rec);
    return rec.entry;
  }

  set(
    parentVfsPath: string,
    fileName: string,
    content: Uint8Array
  ): { created: boolean; entry: StagedFileEntry } {
    this.pruneExpired();
    const key = this.makeKey(parentVfsPath, fileName);
    const existed = this.entries.has(key);
    if (existed) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }

    const nowMs = this.now();
    this.seq += 1;
    const copy = new Uint8Array(content.byteLength);
    copy.set(content);
    const entry: StagedFileEntry = {
      key,
      parentVfsPath,
      fileName,
      content: copy,
      mtime: new Date(nowMs),
      etag: `"staged-${copy.byteLength}-${nowMs}-${this.seq}"`
    };
    this.entries.set(key, {
      entry,
      expiresAt: nowMs + this.ttlMs
    });
    return { created: !existed, entry };
  }

  delete(parentVfsPath: string, fileName: string): boolean {
    this.pruneExpired();
    return this.entries.delete(this.makeKey(parentVfsPath, fileName));
  }

  listDir(parentVfsPath: string): StagedFileEntry[] {
    this.pruneExpired();
    const out: StagedFileEntry[] = [];
    for (const rec of this.entries.values()) {
      if (rec.entry.parentVfsPath === parentVfsPath) {
        out.push(rec.entry);
      }
    }
    return out;
  }

  get size(): number {
    this.pruneExpired();
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}
