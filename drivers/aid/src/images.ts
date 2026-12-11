import {
  InodeCache,
  VFSError,
  collectCursorPages,
  fetchBinaryAsset,
  type GraphQLTransport,
  type HttpTransport,
  type VFSDirEntry,
  type VFSStat
} from "@schemanix/core";
import { AIDGraphQLClient, QUERIES } from "aid-connector/sdk";
import { sanitizeSegment } from "./slug.js";

export interface AidImageLibraryOrigin {
  contentType: string;
  shortId: string;
  title: string;
  url: string;
}

export interface AidImageLibraryItem {
  id: string;
  url: string;
  thumbnailUrl: string;
  fallbackUrls: string[];
  title: string;
  description?: string | null;
  createdAt?: string | null;
  source: "GENERATED" | "UPLOADED" | string;
  favorite: boolean;
  origin?: AidImageLibraryOrigin | null;
  usageType: string;
  usageLabel: string;
  width?: number | null;
  height?: number | null;
  bytes?: number | null;
  extension?: string | null;
  model?: string | null;
  collections: string[];
  field?: string | null;
}

export interface AidImageLibraryFacetCount {
  value: string;
  label: string;
  count: number;
  recentRank?: number | null;
}

export interface AidImageLibraryFacets {
  total: number;
  partial: boolean;
  origins: AidImageLibraryFacetCount[];
  usageTypes: AidImageLibraryFacetCount[];
  models: AidImageLibraryFacetCount[];
  extensions: AidImageLibraryFacetCount[];
  orientations: AidImageLibraryFacetCount[];
  collections: AidImageLibraryFacetCount[];
}

export interface AidImageLibrarySnapshot {
  items: AidImageLibraryItem[];
  dirMap?: ImageDirEntry[];
  endCursor: string | null;
  hasNextPage: boolean;
  limit: number;
}

export type AidImageVirtualNode =
  | ({
      kind: "dir";
      entries: VFSDirEntry[];
      jsonContent?: string;
      unbounded?: boolean;
      mtime?: Date;
      entityId?: string;
    } & Pick<VFSStat, "modeTag" | "owner" | "metric" | "metadata">)
  | ({
      kind: "file";
      content: string;
      size?: number;
      loadBinary?: () => Promise<Uint8Array>;
      mtime?: Date;
      entityId?: string;
    } & Pick<VFSStat, "modeTag" | "owner" | "metric" | "metadata">)
  | ({
      kind: "symlink";
      target: string;
      mtime?: Date;
      entityId?: string;
    } & Pick<VFSStat, "modeTag" | "owner" | "metric" | "metadata">);

export const QUERY_IMAGE_LIBRARY = QUERIES.IMAGE_LIBRARY_QUERY;
export const QUERY_IMAGE_LIBRARY_FACETS = QUERIES.IMAGE_LIBRARY_FACETS_QUERY;
export const MUTATION_UPDATE_IMAGE_LIBRARY_IMAGES = QUERIES.UPDATE_IMAGE_LIBRARY_IMAGES_MUTATION;
export const MUTATION_SET_IMAGE_LIBRARY_FAVORITE = QUERIES.SET_IMAGE_LIBRARY_FAVORITE_MUTATION;
export const MUTATION_SET_IMAGE_LIBRARY_REMOVED = QUERIES.SET_IMAGE_LIBRARY_REMOVED_MUTATION;
export const MUTATION_DELETE_IMAGE_LIBRARY_COLLECTION = QUERIES.DELETE_IMAGE_LIBRARY_COLLECTION_MUTATION;

const textEncoder = new TextEncoder();

function byteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

function toJsonText(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

function parseDate(raw?: string | null): Date {
  if (raw) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date(0);
}

const MUTABLE_IMAGE_FIELDS = new Set(["title", "favorite", "collections"]);

const RESERVED_IMAGE_NAMES = new Set([
  ".",
  "..",
  "facets",
  "files",
  "meta",
  "generated",
  "uploaded",
  "favorites",
  "collections",
  "folder.jpg",
  "folder.gif"
]);

const EXTENSION_MIME_MAP: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  avif: "image/avif"
};

export function inferImageMimeType(
  extension?: string | null,
  url?: string | null
): { extension: string; mimeType: string } {
  let ext = (extension ?? "").trim().replace(/^\./, "").toLowerCase();
  if (!ext && url) {
    const match = url.split(/[?#]/)[0]?.match(/\.([a-zA-Z0-9]{2,5})$/);
    if (match) ext = match[1].toLowerCase();
  }
  if (!ext) ext = "png";
  return {
    extension: ext,
    mimeType: EXTENSION_MIME_MAP[ext] ?? "application/octet-stream"
  };
}

/**
 * Inspects leading magic bytes of a binary image buffer and returns its extension/MIME type,
 * or `null` if the payload does not match a known image signature.
 */
export function detectImageBytes(bytes: Uint8Array): { extension: string; mimeType: string } | null {
  if (bytes.byteLength >= 8) {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return { extension: "png", mimeType: "image/png" };
    }
  }
  if (bytes.byteLength >= 3) {
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return { extension: "jpg", mimeType: "image/jpeg" };
    }
  }
  if (bytes.byteLength >= 6) {
    // GIF87a / GIF89a
    if (
      bytes[0] === 0x47 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x38 &&
      (bytes[4] === 0x37 || bytes[4] === 0x39) &&
      bytes[5] === 0x61
    ) {
      return { extension: "gif", mimeType: "image/gif" };
    }
  }
  if (bytes.byteLength >= 12) {
    // WebP: RIFF....WEBP
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return { extension: "webp", mimeType: "image/webp" };
    }
  }
  return null;
}

export interface UploadedImageResult {
  fileId: string;
  filePath: string;
  imageUrl: string;
  extension: string;
  mimeType: string;
  bytes: number;
  dailyUploadCount?: number;
}

export function dedupeUrls(urls: ReadonlyArray<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export interface ImageDirEntry {
  dirName: string;
  fileName: string;
  item: AidImageLibraryItem;
}

function buildCollisionSafeImageFileName(
  dirName: string,
  ext: string,
  used: Set<string>
): string {
  const extSuffix = `.${ext.toLowerCase()}`;
  let candidate: string;
  const dupMatch = dirName.match(/^(.*?)(__[0-9]+)$/);
  if (dirName.toLowerCase().endsWith(extSuffix)) {
    candidate = dirName;
  } else if (dupMatch && dupMatch[1].toLowerCase().endsWith(extSuffix)) {
    const stem = dupMatch[1].slice(0, -extSuffix.length);
    candidate = `${stem}${dupMatch[2]}${extSuffix}`;
  } else {
    const stem = dirName.endsWith(".") && !dirName.endsWith("..") ? dirName.slice(0, -1) : dirName;
    candidate = `${stem || dirName}${extSuffix}`;
  }

  if (!used.has(candidate)) {
    used.add(candidate);
    return candidate;
  }

  const baseStem = candidate.slice(0, -extSuffix.length);
  let suffix = 2;
  while (used.has(`${baseStem}__${suffix}${extSuffix}`)) {
    suffix += 1;
  }
  const unique = `${baseStem}__${suffix}${extSuffix}`;
  used.add(unique);
  return unique;
}

export function buildImageDirMap(items: ReadonlyArray<AidImageLibraryItem>): ImageDirEntry[] {
  const usedDirs = new Set<string>();
  const usedFiles = new Set<string>();
  const result: ImageDirEntry[] = [];

  for (const item of items) {
    let base = sanitizeSegment(item.title, item.id);
    if (RESERVED_IMAGE_NAMES.has(base)) {
      base = `${base}_item`;
    }
    let candidate = base;
    if (usedDirs.has(candidate)) {
      let suffix = 2;
      while (usedDirs.has(`${base}__${suffix}`)) {
        suffix += 1;
      }
      candidate = `${base}__${suffix}`;
    }
    usedDirs.add(candidate);
    const { extension } = inferImageMimeType(item.extension, item.url);
    const fileName = buildCollisionSafeImageFileName(candidate, extension, usedFiles);
    result.push({ dirName: candidate, fileName, item });
  }

  return result;
}

export function resolveImageOriginUrl(rawUrl: string, webOrigin?: string): string {
  if (!rawUrl || !webOrigin) return rawUrl;
  if (rawUrl.startsWith("/")) {
    return `${webOrigin.replace(/\/+$/, "")}${rawUrl}`;
  }
  return rawUrl;
}

export function projectImageJson(item: AidImageLibraryItem, webOrigin?: string): Record<string, unknown> {
  return {
    id: item.id,
    title: item.title,
    description: item.description ?? null,
    url: item.url,
    thumbnailUrl: item.thumbnailUrl,
    fallbackUrls: item.fallbackUrls ?? [],
    source: item.source,
    favorite: item.favorite,
    collections: item.collections ?? [],
    origin: item.origin
      ? {
          ...item.origin,
          url: resolveImageOriginUrl(item.origin.url, webOrigin)
        }
      : null,
    usageType: item.usageType,
    usageLabel: item.usageLabel,
    width: item.width ?? null,
    height: item.height ?? null,
    bytes: item.bytes ?? null,
    extension: item.extension ?? null,
    model: item.model ?? null,
    field: item.field ?? null,
    createdAt: item.createdAt ?? null
  };
}

export interface AidImageLibraryServiceOptions {
  graphql: GraphQLTransport;
  sdk?: AIDGraphQLClient;
  http: HttpTransport;
  cacheTtlMs: number;
  cacheMaxEntries?: number;
  imageLibraryLimit: number;
  getWebOrigin?: () => string | undefined;
  now?: () => number;
}

/**
 * Encapsulates AI Dungeon `imageLibrary` GraphQL queries, mutations, and VFS projection
 * so `AidDriver` stays modular and binary fetches route cleanly through `HttpTransport`.
 */
export class AidImageLibraryService {
  private readonly sdk: AIDGraphQLClient;
  private readonly http: HttpTransport;
  private readonly cache: InodeCache;
  private readonly imageLibraryLimit: number;
  private readonly getWebOrigin?: () => string | undefined;
  private readonly recentUploads: AidImageLibraryItem[] = [];

  constructor(options: AidImageLibraryServiceOptions) {
    this.sdk = options.sdk ?? new AIDGraphQLClient({ transport: options.graphql });
    this.http = options.http;
    this.imageLibraryLimit = Math.max(1, options.imageLibraryLimit);
    this.getWebOrigin = options.getWebOrigin;
    this.cache = new InodeCache({
      maxEntries: Math.max(64, options.cacheMaxEntries ?? 2048),
      ttlMs: options.cacheTtlMs,
      now: options.now
    });
  }

  invalidateAll(): void {
    this.cache.clear();
  }

  /**
   * Requests an AI Dungeon direct-upload grant via `uploadAllowance` and PUTs raw image bytes
   * to `directUploadUrl`, returning the allocated `fileId` and CDN `imageUrl`.
   */
  async uploadBinaryImage(
    bytes: Uint8Array,
    filename: string,
    virtualPath: string,
    signal?: AbortSignal
  ): Promise<UploadedImageResult> {
    if (bytes.byteLength === 0) {
      throw VFSError.einval(virtualPath, "EINVAL: cannot upload empty image payload");
    }
    const detected = detectImageBytes(bytes);
    const inferred = inferImageMimeType(undefined, filename);
    const extension = detected?.extension ?? inferred.extension;
    const mimeType = detected?.mimeType ?? inferred.mimeType;
    if (!mimeType.startsWith("image/")) {
      throw VFSError.einval(virtualPath, `EINVAL: unsupported image type '${mimeType}'`);
    }

    const allowance = await this.sdk.getUploadAllowance(
      {
        mimeType,
        purpose: "OPENAI_MODERATED_ASSET_IMAGE",
        filename
      },
      signal
    );
    if (allowance?.fileUploadCooldown) {
      throw VFSError.eacces(virtualPath, "EACCES: AI Dungeon image upload cooldown active");
    }
    if (!allowance?.directUploadUrl || !allowance?.fileId) {
      throw VFSError.einval(virtualPath, "EINVAL: uploadAllowance did not return a directUploadUrl");
    }

    const bodyCopy = new Uint8Array(bytes.byteLength);
    bodyCopy.set(bytes);
    const putResponse = await this.http.fetch(allowance.directUploadUrl, {
      method: "PUT",
      headers: { "Content-Type": mimeType },
      body: bodyCopy,
      signal
    });
    if (!putResponse.ok) {
      const errText = await putResponse.text().catch(() => "");
      throw VFSError.einval(
        virtualPath,
        `EINVAL: image upload failed (${putResponse.status}): ${errText || putResponse.statusText}`
      );
    }

    let filePath = "";
    try {
      const json = (await putResponse.json()) as { filePath?: string };
      filePath = typeof json?.filePath === "string" ? json.filePath.trim() : "";
    } catch {
      filePath = "";
    }
    if (!filePath) {
      throw VFSError.einval(virtualPath, "EINVAL: directUploadUrl did not return a filePath");
    }

    const imageUrl = /^https?:\/\//i.test(filePath)
      ? filePath
      : `https://images.aidungeon.com/${filePath.replace(/^\/+/, "")}`;

    return {
      fileId: allowance.fileId,
      filePath,
      imageUrl,
      extension,
      mimeType,
      bytes: bytes.byteLength,
      dailyUploadCount: allowance.dailyUploadCount
    };
  }

  /**
   * Records a newly uploaded image in the session's `~/images` view and caches its bytes so
   * `ls`/`cat` reflect the upload immediately even before server-side origin attachment.
   */
  recordUploadedImage(title: string, uploaded: UploadedImageResult, bytes: Uint8Array): AidImageLibraryItem {
    const item: AidImageLibraryItem = {
      id: uploaded.fileId,
      url: uploaded.imageUrl,
      thumbnailUrl: uploaded.imageUrl,
      fallbackUrls: [],
      title: title || `upload.${uploaded.extension}`,
      description: null,
      createdAt: new Date().toISOString(),
      source: "UPLOADED",
      favorite: false,
      origin: null,
      usageType: "other",
      usageLabel: "Uploaded via Schemanix",
      width: null,
      height: null,
      bytes: uploaded.bytes,
      extension: uploaded.extension,
      model: null,
      collections: [],
      field: null
    };
    const existingIdx = this.recentUploads.findIndex((u) => u.id === item.id || u.url === item.url);
    if (existingIdx >= 0) {
      this.recentUploads.splice(existingIdx, 1);
    }
    this.recentUploads.unshift(item);
    this.cache.clear();
    this.cache.set(`url-blob:${item.url}`, bytes);
    this.cache.set(`url-size:${item.url}`, bytes.byteLength);
    return item;
  }

  async listLibrary(ownerId: string, signal?: AbortSignal): Promise<AidImageLibrarySnapshot> {
    return this.cache.getOrLoad(`library:${ownerId}`, async () => {
      const pageSize = Math.min(100, this.imageLibraryLimit);
      const collected = await collectCursorPages<AidImageLibraryItem>(
        async (cursor) => {
          const page = await this.sdk.getImageLibrary(
            ownerId,
            { first: pageSize, ...(cursor ? { after: cursor } : {}) },
            signal
          );
          return {
            items: (page?.items ?? []) as AidImageLibraryItem[],
            endCursor: page?.endCursor ?? null,
            hasNextPage: Boolean(page?.hasNextPage)
          };
        },
        { limit: this.imageLibraryLimit, signal }
      );
      const seenIds = new Set(collected.items.map((item) => item.id));
      const seenUrls = new Set(collected.items.map((item) => item.url));
      const merged = [
        ...this.recentUploads.filter((u) => !seenIds.has(u.id) && !seenUrls.has(u.url)),
        ...collected.items
      ];
      return {
        items: merged,
        dirMap: buildImageDirMap(merged),
        endCursor: collected.endCursor,
        hasNextPage: collected.hasNextPage,
        limit: this.imageLibraryLimit
      };
    });
  }

  async getFacets(ownerId: string, signal?: AbortSignal): Promise<AidImageLibraryFacets | null> {
    return this.cache.getOrLoad(`facets:${ownerId}`, async () => {
      const facets = await this.sdk.getImageLibraryFacets(ownerId, signal);
      return (facets as AidImageLibraryFacets | null) ?? null;
    });
  }

  async loadUrlBytes(
    urls: ReadonlyArray<string | null | undefined>,
    cacheKey: string,
    virtualPath: string,
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    const candidates = dedupeUrls(urls);
    const primaryHit = candidates[0] ? this.cache.get<Uint8Array>(`url-blob:${candidates[0]}`) : undefined;
    if (primaryHit) return primaryHit;
    const inflightKey = candidates[0] ? `url-blob:${candidates[0]}` : `blob:${cacheKey}`;
    return this.cache.getOrLoad(inflightKey, async () => {
      const result = await fetchBinaryAsset(this.http, candidates, signal, virtualPath);
      const winnerUrl = result.url || candidates[0];
      if (winnerUrl) {
        this.cache.set(`url-blob:${winnerUrl}`, result.bytes);
        this.cache.set(`url-size:${winnerUrl}`, result.bytes.byteLength);
      }
      return result.bytes;
    });
  }

  /**
   * Resolves an arbitrary image URL list's byte length without forcing a full body download when
   * known up front or when the CDN returns `Content-Length` on a fast `HEAD` probe.
   */
  async getUrlByteLength(
    urls: ReadonlyArray<string | null | undefined>,
    cacheKey: string,
    virtualPath: string,
    signal?: AbortSignal,
    options: { knownBytes?: number | null; headOnly?: boolean } = {}
  ): Promise<number> {
    const headOnly = options.headOnly ?? true;
    const candidates = dedupeUrls(urls);
    if (candidates[0]) {
      const cachedBlob = this.cache.get<Uint8Array>(`url-blob:${candidates[0]}`);
      if (cachedBlob) return cachedBlob.byteLength;
      const cachedSize = this.cache.get<number>(`url-size:${candidates[0]}`);
      if (typeof cachedSize === "number" && cachedSize > 0) return cachedSize;
    }

    if (typeof options.knownBytes === "number" && options.knownBytes > 0) {
      if (candidates[0]) {
        this.cache.set(`url-size:${candidates[0]}`, options.knownBytes);
      }
      return options.knownBytes;
    }

    if (candidates.length === 0) return 0;

    const inflightKey = `url-size:${candidates[0]}`;
    return this.cache.getOrLoad(inflightKey, async () => {
      for (const url of candidates) {
        try {
          const res = await this.http.fetch(url, { method: "HEAD", signal });
          if (res.ok) {
            const lenRaw = res.headers.get("content-length");
            const len = lenRaw ? Number.parseInt(lenRaw, 10) : NaN;
            if (Number.isFinite(len) && len > 0) {
              this.cache.set(`url-size:${url}`, len);
              return len;
            }
          }
        } catch (err) {
          if (signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
            throw err;
          }
        }
      }

      if (headOnly) {
        return 0;
      }

      try {
        const bytes = await this.loadUrlBytes(candidates, cacheKey, virtualPath, signal);
        return bytes.byteLength;
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
          throw err;
        }
        return 0;
      }
    });
  }

  private getThumbnailCacheKey(item: AidImageLibraryItem): string {
    if (!item.thumbnailUrl || item.thumbnailUrl === item.url) {
      return item.id;
    }
    return `thumb:${item.id}`;
  }

  async loadImageBytes(
    item: AidImageLibraryItem,
    virtualPath: string,
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    return this.loadUrlBytes(
      [item.url, ...(item.fallbackUrls ?? []), item.thumbnailUrl],
      item.id,
      virtualPath,
      signal
    );
  }

  async loadThumbnailBytes(
    item: AidImageLibraryItem,
    virtualPath: string,
    signal?: AbortSignal
  ): Promise<Uint8Array> {
    return this.loadUrlBytes(
      [item.thumbnailUrl, item.url, ...(item.fallbackUrls ?? [])],
      this.getThumbnailCacheKey(item),
      virtualPath,
      signal
    );
  }

  /**
   * Resolves an image's byte length without forcing a full body download when `item.bytes`
   * is populated or the CDN returns `Content-Length` on a fast `HEAD` probe.
   */
  async getImageByteLength(
    item: AidImageLibraryItem,
    virtualPath: string,
    signal?: AbortSignal,
    options: { headOnly?: boolean } = {}
  ): Promise<number> {
    return this.getUrlByteLength(
      [item.url, ...(item.fallbackUrls ?? []), item.thumbnailUrl],
      item.id,
      virtualPath,
      signal,
      { knownBytes: item.bytes, headOnly: options.headOnly }
    );
  }

  async getThumbnailByteLength(
    item: AidImageLibraryItem,
    virtualPath: string,
    signal?: AbortSignal,
    options: { headOnly?: boolean } = {}
  ): Promise<number> {
    const thumbKey = this.getThumbnailCacheKey(item);
    return this.getUrlByteLength(
      [item.thumbnailUrl, item.url, ...(item.fallbackUrls ?? [])],
      thumbKey,
      virtualPath,
      signal,
      {
        knownBytes: thumbKey === item.id ? item.bytes : undefined,
        headOnly: options.headOnly
      }
    );
  }

  async prefetchByteLengths(
    entries: ReadonlyArray<ImageDirEntry>,
    fullPathPrefix: string,
    signal?: AbortSignal,
    concurrency = 16
  ): Promise<number[]> {
    const results = new Array<number>(entries.length).fill(0);
    let idx = 0;
    const workerCount = Math.max(1, Math.min(concurrency, entries.length));
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (idx < entries.length) {
          const cur = idx++;
          const entry = entries[cur];
          results[cur] = await this.getImageByteLength(
            entry.item,
            `${fullPathPrefix.replace(/\/+$/, "")}/${entry.fileName}`,
            signal,
            { headOnly: true }
          );
        }
      })
    );
    return results;
  }

  async resolveItemBySegment(
    ownerId: string,
    segment: string,
    signal?: AbortSignal
  ): Promise<ImageDirEntry | undefined> {
    const snapshot = await this.listLibrary(ownerId, signal);
    const dirMap = snapshot.dirMap ?? buildImageDirMap(snapshot.items);
    return (
      dirMap.find((entry) => entry.dirName === segment) ??
      dirMap.find((entry) => entry.fileName === segment) ??
      dirMap.find((entry) => entry.item.id === segment)
    );
  }

  async updateImageMetadata(
    ownerId: string,
    item: AidImageLibraryItem,
    patch: { title?: string; favorite?: boolean; collections?: string[] },
    signal?: AbortSignal
  ): Promise<void> {
    const hasTitleOrFav = patch.title !== undefined || patch.favorite !== undefined;
    if (hasTitleOrFav) {
      await this.sdk.updateImageLibraryImages(
        {
          ownerId,
          ids: [item.id],
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.favorite !== undefined ? { favorite: patch.favorite } : {})
        },
        signal
      );
    }

    if (patch.collections !== undefined) {
      const prev = new Set(item.collections ?? []);
      const next = new Set(patch.collections);
      for (const col of next) {
        if (!prev.has(col)) {
          await this.sdk.updateImageLibraryImages(
            { ownerId, ids: [item.id], addToCollection: col },
            signal
          );
        }
      }
      for (const col of prev) {
        if (!next.has(col)) {
          await this.sdk.updateImageLibraryImages(
            { ownerId, ids: [item.id], removeFromCollection: col },
            signal
          );
        }
      }
    }

    this.invalidateAll();
  }

  async renameImage(
    ownerId: string,
    oldSegment: string,
    newTitle: string,
    signal?: AbortSignal
  ): Promise<void> {
    const match = await this.resolveItemBySegment(ownerId, oldSegment, signal);
    if (!match) {
      throw VFSError.enoent(oldSegment);
    }
    await this.sdk.updateImageLibraryImages(
      { ownerId, ids: [match.item.id], title: newTitle },
      signal
    );
    this.invalidateAll();
  }

  async setFavorite(id: string, favorite: boolean, signal?: AbortSignal): Promise<void> {
    await this.sdk.setImageLibraryFavorite(id, favorite, signal);
    this.invalidateAll();
  }

  async softRemoveImage(ownerId: string, id: string, signal?: AbortSignal): Promise<void> {
    await this.sdk.setImageLibraryRemoved(id, ownerId, true, signal);
    const idx = this.recentUploads.findIndex((u) => u.id === id);
    if (idx >= 0) {
      this.recentUploads.splice(idx, 1);
    }
    this.invalidateAll();
  }

  async deleteCollection(ownerId: string, name: string, signal?: AbortSignal): Promise<void> {
    await this.sdk.deleteImageLibraryCollection(ownerId, name, undefined, signal);
    this.invalidateAll();
  }

  private async resolveViewSubtree(
    ownerId: string,
    ownerUsername: string,
    entriesInView: ImageDirEntry[],
    viewSubSegments: string[],
    rootPrefix: string,
    fullPath: string,
    followFinalSymlink: boolean,
    unbounded: boolean,
    signal?: AbortSignal,
    skipDirEntrySizes = false
  ): Promise<AidImageVirtualNode> {
    if (viewSubSegments.length === 0) {
      return {
        kind: "dir",
        modeTag: "d:dir",
        unbounded,
        owner: ownerUsername,
        metadata: { folderCover: false },
        entries: [
          { name: "files", type: "directory", size: 0, modeTag: "d:dir", owner: ownerUsername, metadata: { folderCover: false } },
          { name: "meta", type: "directory", size: 0, modeTag: "d:dir", owner: ownerUsername, metadata: { folderCover: false } }
        ]
      };
    }

    const bucketKind = viewSubSegments[0];
    if (bucketKind !== "files" && bucketKind !== "meta") {
      throw VFSError.enoent(fullPath);
    }

    if (viewSubSegments.length === 1) {
      if (bucketKind === "files" && !skipDirEntrySizes && entriesInView.length > 0) {
        await this.prefetchByteLengths(entriesInView, fullPath, signal);
      }
      return {
        kind: "dir",
        modeTag: "d:dir",
        unbounded,
        owner: ownerUsername,
        metadata: { folderCover: false },
        entries: entriesInView.map((entry) => {
          const item = entry.item;
          const name = bucketKind === "files" ? entry.fileName : entry.dirName;
          return {
            name,
            type: "symlink",
            target: `${rootPrefix}${bucketKind}/${name}`,
            mtime: parseDate(item.createdAt),
            modeTag: "link",
            owner: ownerUsername,
            entityId: item.id
          };
        })
      };
    }

    const itemSeg = viewSubSegments[1];
    const match =
      bucketKind === "files"
        ? entriesInView.find((entry) => entry.fileName === itemSeg) ??
          entriesInView.find((entry) => entry.dirName === itemSeg || entry.item.id === itemSeg)
        : entriesInView.find((entry) => entry.dirName === itemSeg) ??
          entriesInView.find((entry) => entry.item.id === itemSeg);

    if (!match) {
      throw VFSError.enoent(fullPath);
    }

    const canonicalSeg = bucketKind === "files" ? match.fileName : match.dirName;
    if (viewSubSegments.length === 2 && !followFinalSymlink) {
      return {
        kind: "symlink",
        target: `${rootPrefix}${bucketKind}/${canonicalSeg}`,
        mtime: parseDate(match.item.createdAt),
        modeTag: "link",
        owner: ownerUsername,
        entityId: match.item.id
      };
    }

    return this.resolveNode(
      ownerId,
      ownerUsername,
      [bucketKind, canonicalSeg, ...viewSubSegments.slice(2)],
      fullPath,
      followFinalSymlink,
      signal,
      skipDirEntrySizes
    );
  }

  async resolveNode(
    ownerId: string,
    ownerUsername: string,
    subSegments: string[],
    fullPath: string,
    followFinalSymlink: boolean,
    signal?: AbortSignal,
    skipDirEntrySizes = false
  ): Promise<AidImageVirtualNode> {
    const snapshot = await this.listLibrary(ownerId, signal);
    const dirMap = snapshot.dirMap ?? buildImageDirMap(snapshot.items);
    const webOrigin = this.getWebOrigin?.();

    const makeFacetsJson = async (): Promise<string> => {
      const facets = await this.getFacets(ownerId, signal);
      return toJsonText({
        ...(facets ?? {}),
        loadedCount: snapshot.items.length,
        hasNextPage: snapshot.hasNextPage,
        limit: snapshot.limit
      });
    };

    if (subSegments.length === 0) {
      const entries: VFSDirEntry[] = [
        { name: "collections", type: "directory", size: 0, modeTag: "d:dir", owner: ownerUsername, metadata: { folderCover: false } },
        { name: "facets", type: "file", size: 0, modeTag: "j:ro", owner: ownerUsername },
        { name: "favorites", type: "directory", size: 0, modeTag: "d:dir", owner: ownerUsername, metadata: { folderCover: false } },
        { name: "files", type: "directory", size: 0, modeTag: "d:dir", owner: ownerUsername, metadata: { folderCover: false } },
        { name: "generated", type: "directory", size: 0, modeTag: "d:dir", owner: ownerUsername, metadata: { folderCover: false } },
        { name: "meta", type: "directory", size: 0, modeTag: "d:dir", owner: ownerUsername, metadata: { folderCover: false } },
        { name: "uploaded", type: "directory", size: 0, modeTag: "d:dir", owner: ownerUsername, metadata: { folderCover: false } }
      ];
      return {
        kind: "dir",
        modeTag: "d:dir",
        unbounded: snapshot.hasNextPage,
        owner: ownerUsername,
        metadata: { folderCover: false },
        entries
      };
    }

    const head = subSegments[0];

    if (head === "facets" && subSegments.length === 1) {
      return {
        kind: "file",
        content: await makeFacetsJson(),
        modeTag: "j:ro",
        owner: ownerUsername
      };
    }

    if (head === "generated" || head === "uploaded" || head === "favorites") {
      const filtered = dirMap.filter(({ item }) => {
        if (head === "generated") return item.source === "GENERATED";
        if (head === "uploaded") return item.source === "UPLOADED";
        return Boolean(item.favorite);
      });
      return this.resolveViewSubtree(
        ownerId,
        ownerUsername,
        filtered,
        subSegments.slice(1),
        "../../",
        fullPath,
        followFinalSymlink,
        snapshot.hasNextPage,
        signal,
        skipDirEntrySizes
      );
    }

    if (head === "collections") {
      const collectionMap = new Map<string, ImageDirEntry[]>();
      for (const entry of dirMap) {
        for (const col of entry.item.collections ?? []) {
          const safeCol = sanitizeSegment(col, "collection");
          const bucket = collectionMap.get(safeCol);
          if (bucket) bucket.push(entry);
          else collectionMap.set(safeCol, [entry]);
        }
      }

      if (subSegments.length === 1) {
        const entries: VFSDirEntry[] = Array.from(collectionMap.keys())
          .sort((a, b) => a.localeCompare(b))
          .map((name) => ({
            name,
            type: "directory",
            size: 0,
            modeTag: "d:dir",
            owner: ownerUsername
          }));
        return { kind: "dir", modeTag: "d:dir", owner: ownerUsername, entries };
      }

      const colName = subSegments[1];
      const bucket = collectionMap.get(colName);
      if (!bucket) {
        throw VFSError.enoent(fullPath);
      }
      return this.resolveViewSubtree(
        ownerId,
        ownerUsername,
        bucket,
        subSegments.slice(2),
        "../../../",
        fullPath,
        followFinalSymlink,
        false,
        signal,
        skipDirEntrySizes
      );
    }

    if (head === "files") {
      if (subSegments.length === 1) {
        const sizes = skipDirEntrySizes
          ? dirMap.map(() => 0)
          : await this.prefetchByteLengths(dirMap, fullPath, signal);
        return {
          kind: "dir",
          modeTag: "d:dir",
          unbounded: snapshot.hasNextPage,
          owner: ownerUsername,
          entries: dirMap.map(({ fileName, item }, idx): VFSDirEntry => {
            const { extension, mimeType } = inferImageMimeType(item.extension, item.url);
            return {
              name: fileName,
              type: "file",
              size: sizes[idx] ?? 0,
              mtime: parseDate(item.createdAt),
              modeTag: "f:ro",
              owner: ownerUsername,
              entityId: item.id,
              metadata: { extension, mimeType, binary: true }
            };
          })
        };
      }

      if (subSegments.length === 2) {
        const seg = subSegments[1];
        const match =
          dirMap.find((entry) => entry.fileName === seg) ??
          dirMap.find((entry) => entry.dirName === seg || entry.item.id === seg);
        if (!match) {
          throw VFSError.enoent(fullPath);
        }
        const item = match.item;
        const { extension, mimeType } = inferImageMimeType(item.extension, item.url);
        const fileSize = await this.getImageByteLength(item, fullPath, signal);
        return {
          kind: "file",
          content: "",
          size: fileSize,
          loadBinary: () => this.loadImageBytes(item, fullPath, signal),
          mtime: parseDate(item.createdAt),
          modeTag: "f:ro",
          owner: ownerUsername,
          entityId: item.id,
          metadata: { extension, mimeType, binary: true }
        };
      }

      throw VFSError.enotdir(fullPath);
    }

    if (head === "meta") {
      if (subSegments.length === 1) {
        const entries: VFSDirEntry[] = dirMap.map(({ dirName, item }): VFSDirEntry => {
          const jsonText = toJsonText(projectImageJson(item, webOrigin));
          return {
            name: dirName,
            type: "directory",
            size: byteLength(jsonText),
            mtime: parseDate(item.createdAt),
            modeTag: "j:rw",
            owner: ownerUsername,
            entityId: item.id,
            metadata: {
              folderCover: Boolean(item.thumbnailUrl || item.url)
            }
          };
        });
        return {
          kind: "dir",
          modeTag: "d:dir",
          unbounded: snapshot.hasNextPage,
          owner: ownerUsername,
          metadata: { folderCover: false },
          entries
        };
      }

      const itemSeg = subSegments[1];
      const match =
        dirMap.find((entry) => entry.dirName === itemSeg) ??
        dirMap.find((e) => e.item.id === itemSeg);
      if (!match) {
        throw VFSError.enoent(fullPath);
      }

      const item = match.item;
      const mtime = parseDate(item.createdAt);
      const projected = projectImageJson(item, webOrigin);
      const jsonText = toJsonText(projected);
      const { extension, mimeType } = inferImageMimeType(item.extension, item.url);
      const thumbMime = inferImageMimeType(item.extension, item.thumbnailUrl || item.url).mimeType;

      if (subSegments.length === 2) {
        const [fileSize, thumbSize] = skipDirEntrySizes
          ? [0, 0]
          : await Promise.all([
              this.getImageByteLength(item, `${fullPath.replace(/\/+$/, "")}/file`, signal),
              this.getThumbnailByteLength(item, `${fullPath.replace(/\/+$/, "")}/folder.jpg`, signal)
            ]);
        const scalarEntries: VFSDirEntry[] = [
          {
            name: "file",
            type: "file",
            size: fileSize,
            mtime,
            modeTag: "f:ro",
            owner: ownerUsername,
            entityId: item.id,
            metadata: { extension, mimeType, binary: true }
          },
          {
            name: "folder.jpg",
            type: "file",
            size: thumbSize,
            mtime,
            modeTag: "f:ro",
            owner: ownerUsername,
            entityId: item.id,
            metadata: { extension: "jpg", mimeType: thumbMime, binary: true }
          },
          ...Object.entries(projected).map(([key, val]): VFSDirEntry => {
            const isObj = typeof val === "object" && val !== null;
            const isWritable = MUTABLE_IMAGE_FIELDS.has(key);
            const serialized = isObj ? toJsonText(val) : String(val ?? "");
            return {
              name: key,
              type: "file",
              size: byteLength(serialized),
              mtime,
              modeTag: isObj ? (isWritable ? "j:rw" : "j:ro") : isWritable ? "f:rw" : "f:ro",
              owner: ownerUsername
            };
          })
        ];
        return {
          kind: "dir",
          modeTag: "j:rw",
          jsonContent: jsonText,
          mtime,
          owner: ownerUsername,
          entityId: item.id,
          metadata: {
            folderCover: Boolean(item.thumbnailUrl || item.url)
          },
          entries: scalarEntries
        };
      }

      const child = subSegments[2];
      if (child === "file" && subSegments.length === 3) {
        const fileSize = await this.getImageByteLength(item, fullPath, signal);
        return {
          kind: "file",
          content: "",
          size: fileSize,
          loadBinary: () => this.loadImageBytes(item, fullPath, signal),
          mtime,
          modeTag: "f:ro",
          owner: ownerUsername,
          entityId: item.id,
          metadata: { extension, mimeType, binary: true }
        };
      }

      if (child === "folder.jpg" && subSegments.length === 3) {
        const thumbSize = await this.getThumbnailByteLength(item, fullPath, signal);
        return {
          kind: "file",
          content: "",
          size: thumbSize,
          loadBinary: () => this.loadThumbnailBytes(item, fullPath, signal),
          mtime,
          modeTag: "f:ro",
          owner: ownerUsername,
          entityId: item.id,
          metadata: { extension: "jpg", mimeType: thumbMime, binary: true }
        };
      }

      if (subSegments.length === 3 && child in projected) {
        const val = projected[child];
        const isObj = typeof val === "object" && val !== null;
        const isWritable = MUTABLE_IMAGE_FIELDS.has(child);
        return {
          kind: "file",
          content: isObj ? toJsonText(val) : String(val ?? ""),
          mtime,
          modeTag: isObj ? (isWritable ? "j:rw" : "j:ro") : isWritable ? "f:rw" : "f:ro",
          owner: ownerUsername
        };
      }

      throw VFSError.enoent(fullPath);
    }

    throw VFSError.enoent(fullPath);
  }
}
