import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FetchHttpTransport, type HttpTransport } from "@schemanix/core";

export type ImageCacheMode = "off" | "meta" | "full";

export interface ImageCacheConfig {
  mode: ImageCacheMode;
  cacheDir: string;
  ttlMs: number;
  negativeTtlMs: number;
}

interface DiskImageMetaRecord {
  url: string;
  status?: number;
  contentType: string;
  contentLength: number;
  cachedAt: number;
}

const DEFAULT_NEGATIVE_CACHE_TTL_MS = 60 * 60 * 1000;

const IMAGE_URL_EXT_RE = /\.(png|jpe?g|webp|gif|avif|svg)(?:[?#]|$)/i;

/**
 * Parses `SNX_IMAGE_CACHE` (`off` | `meta` | `full`), defaulting to `"full"`.
 */
export function resolveImageCacheMode(raw?: string | null): ImageCacheMode {
  const val = raw?.trim().toLowerCase() ?? "";
  if (!val || val === "full" || val === "true" || val === "1" || val === "on") {
    return "full";
  }
  if (val === "meta" || val === "head") {
    return "meta";
  }
  if (val === "off" || val === "false" || val === "0" || val === "none") {
    return "off";
  }
  return "full";
}

/**
 * Resolves disk image cache configuration from environment variables
 * (`SNX_IMAGE_CACHE`, `SNX_IMAGE_CACHE_DIR`, `SNX_IMAGE_CACHE_TTL_MS`,
 * `SNX_IMAGE_CACHE_NEGATIVE_TTL_MS`).
 */
export function resolveImageCacheConfig(
  env: Record<string, string | undefined> = process.env
): ImageCacheConfig {
  const mode = resolveImageCacheMode(env.SNX_IMAGE_CACHE);
  const customDir = env.SNX_IMAGE_CACHE_DIR?.trim();
  const cacheDir = customDir
    ? path.resolve(customDir)
    : path.join(os.homedir(), ".config", "schemanix", "cache", "images");
  const rawTtl = env.SNX_IMAGE_CACHE_TTL_MS?.trim();
  const parsedTtl = rawTtl !== undefined && rawTtl !== "" ? Number(rawTtl) : NaN;
  const ttlMs = Number.isFinite(parsedTtl) && parsedTtl >= 0 ? parsedTtl : 0;
  const rawNegTtl = env.SNX_IMAGE_CACHE_NEGATIVE_TTL_MS?.trim();
  const parsedNegTtl = rawNegTtl !== undefined && rawNegTtl !== "" ? Number(rawNegTtl) : NaN;
  const negativeTtlMs =
    Number.isFinite(parsedNegTtl) && parsedNegTtl >= 0 ? parsedNegTtl : DEFAULT_NEGATIVE_CACHE_TTL_MS;
  return { mode, cacheDir, ttlMs, negativeTtlMs };
}

function isCacheableImageContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const lower = contentType.trim().toLowerCase();
  return lower.startsWith("image/") || lower.startsWith("application/octet-stream");
}

/**
 * Disk-backed `HttpTransport` wrapper for `@schemanix/cli` that caches read-only image CDN
 * `HEAD` metadata (`meta` mode) and optionally `200 OK` binary image bodies (`full` mode).
 */
export class DiskCachedHttpTransport implements HttpTransport {
  readonly mode: ImageCacheMode;
  readonly cacheDir: string;
  readonly ttlMs: number;
  readonly negativeTtlMs: number;
  private readonly inner: HttpTransport;
  private dirEnsured = false;

  constructor(
    options: Partial<ImageCacheConfig> & { inner?: HttpTransport } = {}
  ) {
    this.mode = options.mode ?? "full";
    this.cacheDir =
      options.cacheDir ?? path.join(os.homedir(), ".config", "schemanix", "cache", "images");
    this.ttlMs = Math.max(0, options.ttlMs ?? 0);
    this.negativeTtlMs = Math.max(0, options.negativeTtlMs ?? DEFAULT_NEGATIVE_CACHE_TTL_MS);
    this.inner = options.inner ?? new FetchHttpTransport();
  }

  private getKeyPaths(url: string): { metaPath: string; binPath: string } {
    const hash = createHash("sha256").update(url).digest("hex");
    return {
      metaPath: path.join(this.cacheDir, `${hash}.meta.json`),
      binPath: path.join(this.cacheDir, `${hash}.bin`)
    };
  }

  private ensureCacheDir(): void {
    if (this.dirEnsured) return;
    fs.mkdirSync(this.cacheDir, { recursive: true });
    this.dirEnsured = true;
  }

  private isExpired(cachedAt: number, isNegative = false): boolean {
    if (isNegative) {
      if (this.negativeTtlMs <= 0) return true;
      return Date.now() - cachedAt > this.negativeTtlMs;
    }
    if (this.ttlMs <= 0) return false;
    return Date.now() - cachedAt > this.ttlMs;
  }

  private readMeta(metaPath: string): DiskImageMetaRecord | null {
    try {
      if (!fs.existsSync(metaPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Partial<DiskImageMetaRecord>;
      if (
        typeof parsed?.url !== "string" ||
        typeof parsed?.contentType !== "string" ||
        typeof parsed?.contentLength !== "number" ||
        typeof parsed?.cachedAt !== "number"
      ) {
        return null;
      }
      const isNegative = parsed.status === 404 || parsed.status === 410;
      if (this.isExpired(parsed.cachedAt, isNegative)) return null;
      return parsed as DiskImageMetaRecord;
    } catch {
      return null;
    }
  }

  private writeMetaSafe(metaPath: string, record: DiskImageMetaRecord): void {
    try {
      this.ensureCacheDir();
      fs.writeFileSync(metaPath, JSON.stringify(record), "utf8");
    } catch {
      // Cache persistence is best-effort
    }
  }

  private writeBinarySafe(binPath: string, metaPath: string, record: DiskImageMetaRecord, bytes: Uint8Array): void {
    try {
      this.ensureCacheDir();
      fs.writeFileSync(binPath, bytes);
      fs.writeFileSync(metaPath, JSON.stringify(record), "utf8");
    } catch {
      // Cache persistence is best-effort
    }
  }

  async fetch(url: string, init?: RequestInit): Promise<Response> {
    if (this.mode === "off") {
      return this.inner.fetch(url, init);
    }

    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return this.inner.fetch(url, init);
    }

    if (!/^https?:\/\//i.test(url)) {
      return this.inner.fetch(url, init);
    }

    const { metaPath, binPath } = this.getKeyPaths(url);
    const cachedMeta = this.readMeta(metaPath);

    if (method === "HEAD") {
      if (cachedMeta) {
        if ((cachedMeta.status === 404 || cachedMeta.status === 410) && this.negativeTtlMs > 0) {
          return new Response(null, {
            status: cachedMeta.status,
            headers: { "x-schemanix-cache": "negative-hit" }
          });
        }
        if (cachedMeta.contentLength > 0) {
          return new Response(null, {
            status: 200,
            headers: {
              "content-type": cachedMeta.contentType,
              "content-length": String(cachedMeta.contentLength),
              "x-schemanix-cache": "hit"
            }
          });
        }
      }

      const res = await this.inner.fetch(url, init);
      if (res.ok) {
        const contentType = res.headers.get("content-type") ?? "";
        const lenRaw = res.headers.get("content-length");
        const contentLength = lenRaw ? Number.parseInt(lenRaw, 10) : NaN;
        if (
          Number.isFinite(contentLength) &&
          contentLength > 0 &&
          (isCacheableImageContentType(contentType) || IMAGE_URL_EXT_RE.test(url))
        ) {
          this.writeMetaSafe(metaPath, {
            url,
            status: 200,
            contentType: contentType || "application/octet-stream",
            contentLength,
            cachedAt: Date.now()
          });
        }
      } else if ((res.status === 404 || res.status === 410) && this.negativeTtlMs > 0 && IMAGE_URL_EXT_RE.test(url)) {
        this.writeMetaSafe(metaPath, {
          url,
          status: res.status,
          contentType: "",
          contentLength: 0,
          cachedAt: Date.now()
        });
      }
      return res;
    }

    // GET
    if (this.mode === "full" && cachedMeta && cachedMeta.status !== 404 && cachedMeta.status !== 410) {
      try {
        if (fs.existsSync(binPath)) {
          const bytes = fs.readFileSync(binPath);
          if (bytes.byteLength > 0) {
            return new Response(bytes, {
              status: 200,
              headers: {
                "content-type": cachedMeta.contentType,
                "content-length": String(bytes.byteLength),
                "x-schemanix-cache": "hit"
              }
            });
          }
        }
      } catch {
        // Fall through to network fetch on read error
      }
    }

    const res = await this.inner.fetch(url, init);
    if (
      res.ok &&
      (isCacheableImageContentType(res.headers.get("content-type")) || IMAGE_URL_EXT_RE.test(url))
    ) {
      const contentType = res.headers.get("content-type") || "application/octet-stream";
      if (this.mode === "full") {
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.byteLength > 0) {
          this.writeBinarySafe(
            binPath,
            metaPath,
            {
              url,
              contentType,
              contentLength: buf.byteLength,
              cachedAt: Date.now()
            },
            buf
          );
        }
        const headers = new Headers(res.headers);
        headers.set("content-length", String(buf.byteLength));
        return new Response(buf, {
          status: res.status,
          statusText: res.statusText,
          headers
        });
      }

      // In "meta" mode, still record byte length/MIME from GET response headers if present
      const lenRaw = res.headers.get("content-length");
      const contentLength = lenRaw ? Number.parseInt(lenRaw, 10) : NaN;
      if (Number.isFinite(contentLength) && contentLength > 0) {
        this.writeMetaSafe(metaPath, {
          url,
          contentType,
          contentLength,
          cachedAt: Date.now()
        });
      }
    }

    return res;
  }
}

export function createCliHttpTransport(
  env: Record<string, string | undefined> = process.env
): HttpTransport {
  const cfg = resolveImageCacheConfig(env);
  if (cfg.mode === "off") {
    return new FetchHttpTransport();
  }
  return new DiskCachedHttpTransport(cfg);
}
