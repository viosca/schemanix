import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  VFSError,
  basename,
  dirname,
  isJsonModeTag,
  joinPath,
  type SchemanixFileSystem,
  type VFSStat
} from "@schemanix/core";
import {
  WebDavHttpError,
  decodeUrlSegments,
  decodeWinSegment,
  parseDestinationSegments
} from "./codec.js";
import { WebDavLockManager } from "./locks.js";
import {
  buildResourceHref,
  inferContentType,
  listFieldsRootEntries,
  listProjectedDirectory,
  normalizeProjectionOptions,
  resolveDestinationVfsPathForTransfer,
  resolveOsPath,
  type CardsProjectionMode,
  type JsonProjectionMode,
  type NormalizedProjectionOptions,
  type RecordsProjectionMode
} from "./projection.js";
import { StagingBuffer, hasOsProbeSegment, isTempSaveFilename } from "./shield.js";
import {
  buildLockResponseXml,
  buildPropfindMultistatusXml,
  buildProppatchMultistatusXml,
  parseLockRequest,
  parsePropfindRequest,
  parseProppatchProps,
  type PropfindResourceItem
} from "./xml.js";

const textDecoder = new TextDecoder();
const DEFAULT_MAX_BODY_BYTES = 32 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export interface SchemanixWebDavServerOptions {
  vfs: SchemanixFileSystem;
  port?: number;
  host?: string;
  readOnly?: boolean;
  osExtensions?: boolean;
  recordsAs?: RecordsProjectionMode;
  cardsAs?: CardsProjectionMode;
  jsonAs?: JsonProjectionMode;
  showFields?: boolean;
  mountPrefix?: string;
  maxBodyBytes?: number;
  stagingTtlMs?: number;
  onLog?: (entry: { method: string; path: string; status: number }) => void;
}

function makeEtag(size: number, mtime: Date): string {
  const ms = Number.isNaN(mtime.getTime()) ? 0 : mtime.getTime();
  return `"${Math.max(0, size)}-${ms}"`;
}

function parseOverwriteHeader(header: string | undefined): boolean {
  if (!header) return true;
  return header.trim().toUpperCase() !== "F";
}

function formatOsPathFromSegments(segments: ReadonlyArray<string>): string {
  return segments.length === 0 ? "/" : `/${segments.join("/")}`;
}

function isLoopbackAddress(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

function mapVfsErrorToHttp(err: unknown): { status: number; message: string; headers?: Record<string, string> } {
  if (err instanceof WebDavHttpError) {
    return { status: err.status, message: err.message, headers: err.headers };
  }
  if (err instanceof VFSError) {
    switch (err.code) {
      case "ENOENT":
        return { status: 404, message: err.message };
      case "EEXIST":
        return { status: 409, message: err.message };
      case "ENOTDIR":
        return { status: 409, message: err.message };
      case "EISDIR":
        return { status: 405, message: err.message };
      case "EROFS":
      case "EACCES":
      case "EPERM":
        return { status: 403, message: err.message };
      case "ENOTSUP":
        return { status: 405, message: err.message };
      case "EINVAL":
        return { status: 400, message: err.message };
      case "E2BIG":
        return { status: 413, message: err.message };
      case "ELOOP":
        return { status: 508, message: err.message };
      case "EINTR":
        return { status: 503, message: err.message };
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/\b429\b|rate.?limit/i.test(msg)) {
    return { status: 503, message: msg, headers: { "Retry-After": "1" } };
  }
  return { status: 500, message: msg };
}

async function readRequestBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new WebDavHttpError(413, "Content Too Large");
    }
    chunks.push(buf);
  }
  return chunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(chunks);
}

function isStatReadOnly(stat: VFSStat | undefined, serverReadOnly: boolean): boolean {
  if (serverReadOnly) return true;
  return stat?.modeTag === "f:ro" || stat?.modeTag === "j:ro";
}

function parseByteRange(
  rangeHeader: string | undefined,
  totalLength: number
): { start: number; end: number } | "invalid" | null {
  if (!rangeHeader) return null;
  const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return "invalid";
  if (totalLength === 0) return "invalid";

  let start: number;
  let end: number;
  if (rawStart === "") {
    const suffixLen = Number(rawEnd);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return "invalid";
    start = Math.max(0, totalLength - suffixLen);
    end = totalLength - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === "" ? totalLength - 1 : Math.min(totalLength - 1, Number(rawEnd));
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalLength) {
    return "invalid";
  }
  return { start, end };
}

/**
 * Pure TypeScript RFC 4918 WebDAV server wrapping any `SchemanixFileSystem` over
 * built-in `node:http`, bound strictly to loopback (`127.0.0.1`).
 */
export class SchemanixWebDavServer {
  readonly vfs: SchemanixFileSystem;
  readonly host: string;
  readonly requestedPort: number;
  readonly readOnly: boolean;
  readonly projection: NormalizedProjectionOptions;
  readonly mountPrefix: string;
  readonly staging: StagingBuffer;
  readonly locks: WebDavLockManager;

  private readonly maxBodyBytes: number;
  private readonly onLog?: (entry: { method: string; path: string; status: number }) => void;
  private server: http.Server | null = null;
  private boundPort: number | null = null;

  constructor(options: SchemanixWebDavServerOptions) {
    const host = options.host ?? "127.0.0.1";
    if (!isLoopbackAddress(host)) {
      throw new Error(
        `SchemanixWebDavServer strictly requires a loopback bind address (received '${host}').`
      );
    }
    this.vfs = options.vfs;
    this.host = host;
    this.requestedPort = options.port ?? 8765;
    this.readOnly = Boolean(options.readOnly);
    this.projection = normalizeProjectionOptions({
      osExtensions: options.osExtensions,
      recordsAs: options.recordsAs,
      cardsAs: options.cardsAs,
      jsonAs: options.jsonAs,
      showFields: options.showFields
    });
    this.mountPrefix = options.mountPrefix ?? "";
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    this.staging = new StagingBuffer({ ttlMs: options.stagingTtlMs });
    this.locks = new WebDavLockManager();
    this.onLog = options.onLog;
  }

  get port(): number {
    return this.boundPort ?? this.requestedPort;
  }

  get url(): string {
    const hostPart = this.host.includes(":") ? `[${this.host}]` : this.host;
    return `http://${hostPart}:${this.port}`;
  }

  get isListening(): boolean {
    return Boolean(this.server?.listening);
  }

  async start(): Promise<{ host: string; port: number; url: string }> {
    if (this.server?.listening) {
      return { host: this.host, port: this.port, url: this.url };
    }

    const srv = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    this.server = srv;

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        srv.removeListener("listening", onListening);
        this.server = null;
        reject(err);
      };
      const onListening = () => {
        srv.removeListener("error", onError);
        const addr = srv.address() as AddressInfo | null;
        this.boundPort = addr?.port ?? this.requestedPort;
        resolve();
      };
      srv.once("error", onError);
      srv.once("listening", onListening);
      srv.listen(this.requestedPort, this.host);
    });

    return { host: this.host, port: this.port, url: this.url };
  }

  async stop(): Promise<void> {
    const srv = this.server;
    this.server = null;
    this.boundPort = null;
    this.staging.clear();
    this.locks.clear();
    if (!srv) return;
    await new Promise<void>((resolve, reject) => {
      srv.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  private invalidateParentVfsCache(vfsPath: string): void {
    const cache = (
      this.vfs as SchemanixFileSystem & {
        cache?: { invalidatePath?: (path: string) => void };
      }
    ).cache;
    cache?.invalidatePath?.(vfsPath);
  }

  private getAllowedMethods(): string {
    return this.readOnly
      ? "OPTIONS, PROPFIND, GET, HEAD"
      : "OPTIONS, PROPFIND, GET, HEAD, PUT, DELETE, MKCOL, MOVE, COPY, LOCK, UNLOCK, PROPPATCH";
  }

  private sendResponse(
    res: http.ServerResponse,
    method: string,
    reqPath: string,
    status: number,
    headers: Record<string, string | number> = {},
    body?: string | Buffer | Uint8Array
  ): void {
    const payload =
      body === undefined
        ? undefined
        : typeof body === "string"
          ? Buffer.from(body, "utf8")
          : Buffer.isBuffer(body)
            ? body
            : Buffer.from(body);

    const mergedHeaders: Record<string, string | number> = {
      "X-Content-Type-Options": "nosniff",
      ...headers
    };
    if (payload !== undefined && mergedHeaders["Content-Length"] === undefined) {
      mergedHeaders["Content-Length"] = payload.byteLength;
    }

    res.writeHead(status, mergedHeaders);
    if (method === "HEAD" || payload === undefined) {
      res.end();
    } else {
      res.end(payload);
    }
    this.onLog?.({ method, path: reqPath, status });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const rawUrl = req.url ?? "/";

    const abortController = new AbortController();
    req.on("close", () => {
      if (!req.complete) {
        abortController.abort();
      }
    });

    try {
      if (method === "OPTIONS") {
        this.sendResponse(
          res,
          method,
          rawUrl,
          200,
          {
            DAV: "1, 2",
            "MS-Author-Via": "DAV",
            Allow: this.getAllowedMethods(),
            "Accept-Ranges": "bytes",
            "Content-Length": 0
          }
        );
        return;
      }

      const urlObj = new URL(rawUrl, "http://127.0.0.1");
      const osSegments = decodeUrlSegments(urlObj.pathname, this.mountPrefix);
      const osPath = formatOsPathFromSegments(osSegments);

      if (this.readOnly && !["PROPFIND", "GET", "HEAD"].includes(method)) {
        this.sendResponse(res, method, rawUrl, 403, { "Content-Type": "text/plain; charset=utf-8" }, "Read-only WebDAV mount\n");
        return;
      }

      switch (method) {
        case "PROPFIND":
          await this.handlePropfind(req, res, osSegments, osPath, abortController.signal);
          return;
        case "GET":
        case "HEAD":
          await this.handleGetOrHead(req, res, method, osSegments, abortController.signal);
          return;
        case "PUT":
          await this.handlePut(req, res, osSegments, osPath, abortController.signal);
          return;
        case "MOVE":
          await this.handleMove(req, res, osSegments, osPath, abortController.signal);
          return;
        case "COPY":
          await this.handleCopy(req, res, osSegments, osPath, abortController.signal);
          return;
        case "DELETE":
          await this.handleDelete(req, res, osSegments, osPath, abortController.signal);
          return;
        case "MKCOL":
          await this.handleMkcol(req, res, osSegments, osPath, abortController.signal);
          return;
        case "LOCK":
          await this.handleLock(req, res, osSegments, osPath, abortController.signal);
          return;
        case "UNLOCK":
          await this.handleUnlock(req, res, osSegments, osPath);
          return;
        case "PROPPATCH":
          await this.handleProppatch(req, res, osSegments, osPath, abortController.signal);
          return;
        default:
          this.sendResponse(res, method, rawUrl, 405, { Allow: this.getAllowedMethods() }, "Method Not Allowed\n");
      }
    } catch (err) {
      const mapped = mapVfsErrorToHttp(err);
      this.sendResponse(
        res,
        method,
        rawUrl,
        mapped.status,
        {
          "Content-Type": "text/plain; charset=utf-8",
          ...(mapped.headers ?? {})
        },
        `${mapped.message}\n`
      );
    }
  }

  private async handlePropfind(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    osSegments: string[],
    osPath: string,
    signal: AbortSignal
  ): Promise<void> {
    const rawDepth = req.headers.depth;
    const depth = (Array.isArray(rawDepth) ? rawDepth[0] : rawDepth)?.trim().toLowerCase() ?? "1";
    if (depth === "infinity") {
      this.sendResponse(
        res,
        "PROPFIND",
        osPath,
        403,
        { "Content-Type": "application/xml; charset=utf-8" },
        '<?xml version="1.0" encoding="utf-8"?>\n<D:error xmlns:D="DAV:"><D:propfind-finite-depth/></D:error>'
      );
      return;
    }
    if (depth !== "0" && depth !== "1") {
      throw new WebDavHttpError(400, `Bad Request: invalid Depth '${depth}'`);
    }

    const bodyBuf = await readRequestBody(req, this.maxBodyBytes);
    const propReq = parsePropfindRequest(textDecoder.decode(bodyBuf));
    const resolved = await resolveOsPath(osSegments, this.vfs, this.projection, signal);

    if (resolved.kind === "probe" || resolved.kind === "missing") {
      this.sendResponse(res, "PROPFIND", osPath, 404, { "Content-Type": "text/plain; charset=utf-8" }, "Not Found\n");
      return;
    }

    if (resolved.kind === "temp") {
      const staged = this.staging.get(resolved.parentVfsPath, resolved.fileName);
      if (!staged) {
        this.sendResponse(res, "PROPFIND", osPath, 404, { "Content-Type": "text/plain; charset=utf-8" }, "Not Found\n");
        return;
      }
      const item: PropfindResourceItem = {
        href: buildResourceHref(osSegments, false, this.mountPrefix),
        displayName: resolved.fileName,
        isCollection: false,
        size: staged.content.byteLength,
        mtime: staged.mtime,
        etag: staged.etag,
        contentType: inferContentType(resolved.fileName, false),
        readOnly: this.readOnly,
        locks: this.locks.getLocksForPath(osPath)
      };
      const xml = buildPropfindMultistatusXml([item], propReq);
      this.sendResponse(res, "PROPFIND", osPath, 207, { "Content-Type": "application/xml; charset=utf-8" }, xml);
      return;
    }

    if (resolved.kind === "fields-root") {
      const items: PropfindResourceItem[] = [
        {
          href: buildResourceHref(osSegments, true, this.mountPrefix),
          displayName: ".fields",
          isCollection: true,
          size: 0,
          mtime: resolved.mtime,
          etag: makeEtag(0, resolved.mtime),
          contentType: "httpd/unix-directory",
          readOnly: this.readOnly,
          locks: this.locks.getLocksForPath(osPath)
        }
      ];

      if (depth === "1") {
        const children = await listFieldsRootEntries(this.vfs, resolved.parentVfsPath, signal);
        for (const child of children) {
          const childSegs = [...osSegments, child.osName];
          items.push({
            href: buildResourceHref(childSegs, true, this.mountPrefix),
            displayName: child.osName,
            isCollection: true,
            size: 0,
            mtime: child.stat.mtime,
            etag: makeEtag(0, child.stat.mtime),
            contentType: "httpd/unix-directory",
            readOnly: isStatReadOnly(child.stat, this.readOnly),
            locks: this.locks.getLocksForPath(formatOsPathFromSegments(childSegs))
          });
        }
      }

      const xml = buildPropfindMultistatusXml(items, propReq);
      this.sendResponse(res, "PROPFIND", osPath, 207, { "Content-Type": "application/xml; charset=utf-8" }, xml);
      return;
    }

    const displayName =
      osSegments.length === 0 ? "/" : osSegments[osSegments.length - 1];
    const selfItem: PropfindResourceItem = {
      href: buildResourceHref(osSegments, resolved.isCollection, this.mountPrefix),
      displayName,
      isCollection: resolved.isCollection,
      size: resolved.isCollection ? 0 : resolved.stat.size,
      mtime: resolved.stat.mtime,
      etag: makeEtag(resolved.isCollection ? 0 : resolved.stat.size, resolved.stat.mtime),
      contentType: inferContentType(displayName, resolved.isCollection, resolved.stat),
      readOnly: isStatReadOnly(resolved.stat, this.readOnly),
      locks: this.locks.getLocksForPath(osPath)
    };

    const items: PropfindResourceItem[] = [selfItem];

    if (depth === "1" && resolved.isCollection) {
      const children = await listProjectedDirectory(
        this.vfs,
        resolved.vfsPath,
        resolved.viaFieldsView,
        this.projection,
        signal,
        resolved.insideJsonDoc
      );

      for (const child of children) {
        const childSegs = [...osSegments, child.osName];
        items.push({
          href: buildResourceHref(childSegs, child.isCollection, this.mountPrefix),
          displayName: child.osName,
          isCollection: child.isCollection,
          size: child.isCollection ? 0 : child.stat.size,
          mtime: child.stat.mtime,
          etag: makeEtag(child.isCollection ? 0 : child.stat.size, child.stat.mtime),
          contentType: inferContentType(child.osName, child.isCollection, child.stat),
          readOnly: isStatReadOnly(child.stat, this.readOnly),
          locks: this.locks.getLocksForPath(formatOsPathFromSegments(childSegs))
        });
      }

      if (
        this.projection.showFields &&
        !resolved.viaFieldsView &&
        !resolved.insideJsonDoc &&
        resolved.stat.type === "directory" &&
        !children.some((c) => c.osName === ".fields") &&
        children.some((c) => !c.isCollection && isJsonModeTag(c.stat.modeTag))
      ) {
        const fieldsSegs = [...osSegments, ".fields"];
        items.push({
          href: buildResourceHref(fieldsSegs, true, this.mountPrefix),
          displayName: ".fields",
          isCollection: true,
          size: 0,
          mtime: resolved.stat.mtime,
          etag: makeEtag(0, resolved.stat.mtime),
          contentType: "httpd/unix-directory",
          readOnly: this.readOnly,
          locks: this.locks.getLocksForPath(formatOsPathFromSegments(fieldsSegs))
        });
      }

      for (const staged of this.staging.listDir(resolved.vfsPath)) {
        const childSegs = [...osSegments, staged.fileName];
        items.push({
          href: buildResourceHref(childSegs, false, this.mountPrefix),
          displayName: staged.fileName,
          isCollection: false,
          size: staged.content.byteLength,
          mtime: staged.mtime,
          etag: staged.etag,
          contentType: inferContentType(staged.fileName, false),
          readOnly: this.readOnly,
          locks: this.locks.getLocksForPath(formatOsPathFromSegments(childSegs))
        });
      }
    }

    const xml = buildPropfindMultistatusXml(items, propReq);
    this.sendResponse(res, "PROPFIND", osPath, 207, { "Content-Type": "application/xml; charset=utf-8" }, xml);
  }

  private async handleGetOrHead(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    method: "GET" | "HEAD",
    osSegments: string[],
    signal: AbortSignal
  ): Promise<void> {
    const osPath = formatOsPathFromSegments(osSegments);
    const resolved = await resolveOsPath(osSegments, this.vfs, this.projection, signal);

    if (resolved.kind === "probe" || resolved.kind === "missing") {
      this.sendResponse(res, method, osPath, 404, { "Content-Type": "text/plain; charset=utf-8" }, "Not Found\n");
      return;
    }

    if (resolved.kind === "temp") {
      const staged = this.staging.get(resolved.parentVfsPath, resolved.fileName);
      if (!staged) {
        this.sendResponse(res, method, osPath, 404, { "Content-Type": "text/plain; charset=utf-8" }, "Not Found\n");
        return;
      }
      this.sendFilePayload(req, res, method, osPath, staged.content, {
        mtime: staged.mtime,
        etag: staged.etag,
        contentType: inferContentType(resolved.fileName, false)
      });
      return;
    }

    if (resolved.kind === "fields-root" || resolved.isCollection) {
      this.sendResponse(
        res,
        method,
        osPath,
        405,
        {
          Allow: "OPTIONS, PROPFIND, DELETE, MKCOL, MOVE, COPY, LOCK, UNLOCK",
          "Content-Type": "text/plain; charset=utf-8"
        },
        "Method Not Allowed on collection\n"
      );
      return;
    }

    const leafName = osSegments[osSegments.length - 1] ?? basename(resolved.vfsPath);
    const contentType = inferContentType(leafName, false, resolved.stat);

    if (method === "HEAD") {
      const size = Math.max(0, resolved.stat.size);
      const etag = makeEtag(size, resolved.stat.mtime);
      this.sendResponse(res, "HEAD", osPath, 200, {
        "Content-Type": contentType,
        "Content-Length": size,
        "Accept-Ranges": "bytes",
        "Last-Modified": resolved.stat.mtime.toUTCString(),
        ETag: etag
      });
      return;
    }

    const raw = await this.vfs.readFile(resolved.vfsPath, "binary", signal);
    const buf = typeof raw === "string" ? Buffer.from(raw, "utf8") : Buffer.from(raw);
    const etag = makeEtag(buf.byteLength, resolved.stat.mtime);
    this.sendFilePayload(req, res, method, osPath, buf, {
      mtime: resolved.stat.mtime,
      etag,
      contentType
    });
  }

  private sendFilePayload(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    method: "GET" | "HEAD",
    osPath: string,
    data: Uint8Array,
    meta: { mtime: Date; etag: string; contentType: string }
  ): void {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const rangeHeader = Array.isArray(req.headers.range) ? req.headers.range[0] : req.headers.range;
    const range = parseByteRange(rangeHeader, buf.byteLength);

    if (range === "invalid") {
      this.sendResponse(
        res,
        method,
        osPath,
        416,
        { "Content-Range": `bytes */${buf.byteLength}` },
        "Range Not Satisfiable\n"
      );
      return;
    }

    const safeMtime = Number.isNaN(meta.mtime.getTime()) ? new Date(0) : meta.mtime;
    if (range) {
      const slice = buf.subarray(range.start, range.end + 1);
      this.sendResponse(
        res,
        method,
        osPath,
        206,
        {
          "Content-Type": meta.contentType,
          "Content-Length": slice.byteLength,
          "Content-Range": `bytes ${range.start}-${range.end}/${buf.byteLength}`,
          "Accept-Ranges": "bytes",
          "Last-Modified": safeMtime.toUTCString(),
          ETag: meta.etag
        },
        slice
      );
      return;
    }

    this.sendResponse(
      res,
      method,
      osPath,
      200,
      {
        "Content-Type": meta.contentType,
        "Content-Length": buf.byteLength,
        "Accept-Ranges": "bytes",
        "Last-Modified": safeMtime.toUTCString(),
        ETag: meta.etag
      },
      buf
    );
  }

  private assertLockSatisfied(osPath: string, ifHeader: string | string[] | undefined): void {
    const rawIf = Array.isArray(ifHeader) ? ifHeader.join(" ") : ifHeader;
    if (!this.locks.canModify(osPath, rawIf)) {
      throw new WebDavHttpError(423, "Locked");
    }
  }

  private async handlePut(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    osSegments: string[],
    osPath: string,
    signal: AbortSignal
  ): Promise<void> {
    if (osSegments.length === 0) {
      throw new WebDavHttpError(405, "Method Not Allowed on root");
    }

    const body = await readRequestBody(req, this.maxBodyBytes);
    const resolved = await resolveOsPath(osSegments, this.vfs, this.projection, signal);

    if (resolved.kind === "probe") {
      this.sendResponse(res, "PUT", osPath, 403, { "Content-Type": "text/plain; charset=utf-8" }, "Forbidden\n");
      return;
    }

    this.assertLockSatisfied(osPath, req.headers.if);

    if (resolved.kind === "temp") {
      const { created, entry } = this.staging.set(
        resolved.parentVfsPath,
        resolved.fileName,
        body
      );
      this.sendResponse(res, "PUT", osPath, created ? 201 : 204, { ETag: entry.etag });
      return;
    }

    if (resolved.kind === "fields-root" || (resolved.kind === "vfs" && resolved.isCollection)) {
      throw new WebDavHttpError(405, "Method Not Allowed on collection");
    }

    if (resolved.kind === "missing") {
      if (!resolved.parentStat) {
        throw new WebDavHttpError(409, "Conflict: parent collection does not exist");
      }
      await this.vfs.writeFile(resolved.candidateVfsPath, body, signal);
      this.invalidateParentVfsCache(resolved.parentVfsPath);
      this.sendResponse(res, "PUT", osPath, 201, {
        ETag: makeEtag(body.byteLength, new Date())
      });
      return;
    }

    if (isStatReadOnly(resolved.stat, this.readOnly)) {
      throw new WebDavHttpError(403, "Forbidden: resource is read-only");
    }

    await this.vfs.writeFile(resolved.vfsPath, body, signal);
    this.invalidateParentVfsCache(dirname(resolved.vfsPath));
    this.sendResponse(res, "PUT", osPath, 204, {
      ETag: makeEtag(body.byteLength, new Date())
    });
  }

  private async handleMove(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    osSegments: string[],
    osPath: string,
    signal: AbortSignal
  ): Promise<void> {
    if (osSegments.length === 0) {
      throw new WebDavHttpError(405, "Cannot MOVE root collection");
    }

    const destHeader = Array.isArray(req.headers.destination)
      ? req.headers.destination[0]
      : req.headers.destination;
    const destSegments = parseDestinationSegments(destHeader, req.headers.host, this.mountPrefix);
    if (destSegments.length === 0) {
      throw new WebDavHttpError(403, "Forbidden destination");
    }

    const destOsPath = formatOsPathFromSegments(destSegments);
    const overwrite = parseOverwriteHeader(
      Array.isArray(req.headers.overwrite) ? req.headers.overwrite[0] : req.headers.overwrite
    );

    const srcResolved = await resolveOsPath(osSegments, this.vfs, this.projection, signal);
    if (srcResolved.kind === "probe" || srcResolved.kind === "missing") {
      throw new WebDavHttpError(404, "Source not found");
    }
    if (srcResolved.kind === "fields-root") {
      throw new WebDavHttpError(405, "Cannot MOVE virtual .fields directory");
    }

    const destResolved = await resolveOsPath(destSegments, this.vfs, this.projection, signal);
    if (destResolved.kind === "probe" || destResolved.kind === "fields-root") {
      throw new WebDavHttpError(403, "Forbidden destination");
    }

    this.assertLockSatisfied(osPath, req.headers.if);
    this.assertLockSatisfied(destOsPath, req.headers.if);

    if (osPath === destOsPath) {
      this.sendResponse(res, "MOVE", osPath, 204);
      return;
    }

    // 1. Source is staged temp file (e.g. .Card.json.tmp -> Card.json): atomic writeFile commit!
    if (srcResolved.kind === "temp") {
      const staged = this.staging.get(srcResolved.parentVfsPath, srcResolved.fileName);
      if (!staged) {
        throw new WebDavHttpError(404, "Staged temp file not found");
      }

      if (destResolved.kind === "temp") {
        const destExisting = this.staging.get(destResolved.parentVfsPath, destResolved.fileName);
        if (destExisting && !overwrite) {
          throw new WebDavHttpError(412, "Precondition Failed: destination exists");
        }
        this.staging.set(destResolved.parentVfsPath, destResolved.fileName, staged.content);
        this.staging.delete(srcResolved.parentVfsPath, srcResolved.fileName);
        this.sendResponse(res, "MOVE", osPath, destExisting ? 204 : 201);
        return;
      }

      if (destResolved.kind === "vfs") {
        if (destResolved.isCollection) {
          throw new WebDavHttpError(405, "Cannot overwrite collection with file");
        }
        if (!overwrite) {
          throw new WebDavHttpError(412, "Precondition Failed: destination exists");
        }
        if (isStatReadOnly(destResolved.stat, this.readOnly)) {
          throw new WebDavHttpError(403, "Destination is read-only");
        }
        await this.vfs.writeFile(destResolved.vfsPath, staged.content, signal);
        this.invalidateParentVfsCache(dirname(destResolved.vfsPath));
        this.staging.delete(srcResolved.parentVfsPath, srcResolved.fileName);
        this.sendResponse(res, "MOVE", osPath, 204);
        return;
      }

      if (!destResolved.parentStat) {
        throw new WebDavHttpError(409, "Conflict: destination parent does not exist");
      }
      await this.vfs.writeFile(destResolved.candidateVfsPath, staged.content, signal);
      this.invalidateParentVfsCache(destResolved.parentVfsPath);
      this.staging.delete(srcResolved.parentVfsPath, srcResolved.fileName);
      this.sendResponse(res, "MOVE", osPath, 201);
      return;
    }

    // 2. Real VFS file moved to a backup temp name (e.g. Card.json -> Card.json~):
    // snapshot into staging buffer without deleting/renaming backend entity ID!
    if (destResolved.kind === "temp" || isTempSaveFilename(destSegments[destSegments.length - 1])) {
      if (srcResolved.isCollection) {
        throw new WebDavHttpError(405, "Cannot move collection into temp file");
      }
      const tempParent =
        destResolved.kind === "temp" ? destResolved.parentVfsPath : dirname(srcResolved.vfsPath);
      const tempName = destSegments[destSegments.length - 1];
      const existingTemp = this.staging.get(tempParent, tempName);
      if (existingTemp && !overwrite) {
        throw new WebDavHttpError(412, "Precondition Failed: temp destination exists");
      }
      const raw = await this.vfs.readFile(srcResolved.vfsPath, "binary", signal);
      const bytes = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
      this.staging.set(tempParent, tempName, bytes);
      this.sendResponse(res, "MOVE", osPath, existingTemp ? 204 : 201);
      return;
    }

    // 3. Normal VFS -> VFS atomic MOVE
    if (destResolved.kind === "vfs") {
      if (!overwrite) {
        throw new WebDavHttpError(412, "Precondition Failed: destination exists");
      }
      if (isStatReadOnly(destResolved.stat, this.readOnly)) {
        throw new WebDavHttpError(403, "Destination is read-only");
      }
      if (destResolved.vfsPath === srcResolved.vfsPath) {
        this.sendResponse(res, "MOVE", osPath, 204);
        return;
      }
    } else if (!destResolved.parentStat) {
      throw new WebDavHttpError(409, "Conflict: destination parent collection does not exist");
    }

    const destVfsPath = resolveDestinationVfsPathForTransfer(srcResolved.syntheticExt, destResolved);
    if (!destVfsPath) {
      throw new WebDavHttpError(409, "Conflict: invalid destination path");
    }

    const destExisted = destResolved.kind === "vfs";
    const sameEntityAlias =
      destResolved.kind === "vfs" &&
      srcResolved.stat.entityId !== undefined &&
      destResolved.stat.entityId !== undefined &&
      srcResolved.stat.entityId === destResolved.stat.entityId;

    // On drivers with entityId-backed records (where rename sets title rather than replacing a distinct record),
    // unlink the distinct overwritten target when Overwrite: T so duplicate sibling names aren't created.
    if (
      destResolved.kind === "vfs" &&
      !sameEntityAlias &&
      !srcResolved.isCollection &&
      !destResolved.isCollection &&
      destResolved.stat.entityId !== undefined
    ) {
      await this.vfs.unlink(destResolved.vfsPath, signal);
    }

    try {
      await this.vfs.rename(srcResolved.vfsPath, destVfsPath, signal);
    } catch (err) {
      if (err instanceof VFSError && err.code === "ENOTSUP" && /cross-mount/i.test(err.message)) {
        if (srcResolved.isCollection) {
          throw new WebDavHttpError(502, "Cross-mount directory MOVE is not supported");
        }
        const raw = await this.vfs.readFile(srcResolved.vfsPath, "binary", signal);
        await this.vfs.writeFile(destVfsPath, raw, signal);
        await this.vfs.unlink(srcResolved.vfsPath, signal);
      } else {
        throw err;
      }
    }

    this.invalidateParentVfsCache(dirname(srcResolved.vfsPath));
    this.invalidateParentVfsCache(dirname(destVfsPath));
    this.sendResponse(res, "MOVE", osPath, destExisted ? 204 : 201);
  }

  private async copyVfsRecursive(
    srcVfsPath: string,
    destVfsPath: string,
    isCollection: boolean,
    shallow: boolean,
    signal: AbortSignal
  ): Promise<void> {
    if (!isCollection) {
      const raw = await this.vfs.readFile(srcVfsPath, "binary", signal);
      await this.vfs.writeFile(destVfsPath, raw, signal);
      return;
    }

    await this.vfs.mkdir(destVfsPath, signal);
    if (shallow) return;

    const entries = await this.vfs.readdir(srcVfsPath, signal);
    for (const entry of entries) {
      const childSrc = joinPath(srcVfsPath, entry.name);
      const childDst = joinPath(destVfsPath, entry.name);
      let childStat: VFSStat;
      if (entry.type === "symlink") {
        try {
          childStat = await this.vfs.stat(childSrc, signal);
        } catch {
          continue;
        }
      } else {
        childStat = {
          type: entry.type,
          size: entry.size ?? 0,
          mtime: entry.mtime ?? new Date(0),
          modeTag: entry.modeTag
        };
      }
      await this.copyVfsRecursive(childSrc, childDst, childStat.type === "directory", false, signal);
    }
  }

  private async handleCopy(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    osSegments: string[],
    osPath: string,
    signal: AbortSignal
  ): Promise<void> {
    if (osSegments.length === 0) {
      throw new WebDavHttpError(405, "Cannot COPY root collection");
    }

    const destHeader = Array.isArray(req.headers.destination)
      ? req.headers.destination[0]
      : req.headers.destination;
    const destSegments = parseDestinationSegments(destHeader, req.headers.host, this.mountPrefix);
    if (destSegments.length === 0) {
      throw new WebDavHttpError(403, "Forbidden destination");
    }
    const destOsPath = formatOsPathFromSegments(destSegments);
    const overwrite = parseOverwriteHeader(
      Array.isArray(req.headers.overwrite) ? req.headers.overwrite[0] : req.headers.overwrite
    );
    const rawDepth = req.headers.depth;
    const depth = (Array.isArray(rawDepth) ? rawDepth[0] : rawDepth)?.trim().toLowerCase() ?? "infinity";
    const shallow = depth === "0";

    const srcResolved = await resolveOsPath(osSegments, this.vfs, this.projection, signal);
    if (srcResolved.kind === "probe" || srcResolved.kind === "missing") {
      throw new WebDavHttpError(404, "Source not found");
    }
    if (srcResolved.kind === "fields-root") {
      throw new WebDavHttpError(405, "Cannot COPY virtual .fields directory");
    }

    const destResolved = await resolveOsPath(destSegments, this.vfs, this.projection, signal);
    if (destResolved.kind === "probe" || destResolved.kind === "fields-root") {
      throw new WebDavHttpError(403, "Forbidden destination");
    }

    this.assertLockSatisfied(destOsPath, req.headers.if);

    if (osPath === destOsPath) {
      throw new WebDavHttpError(403, "Cannot copy resource onto itself");
    }

    if (srcResolved.kind === "temp") {
      const staged = this.staging.get(srcResolved.parentVfsPath, srcResolved.fileName);
      if (!staged) throw new WebDavHttpError(404, "Staged temp file not found");
      if (destResolved.kind === "temp") {
        const existed = Boolean(this.staging.get(destResolved.parentVfsPath, destResolved.fileName));
        if (existed && !overwrite) throw new WebDavHttpError(412, "Precondition Failed");
        this.staging.set(destResolved.parentVfsPath, destResolved.fileName, staged.content);
        this.sendResponse(res, "COPY", osPath, existed ? 204 : 201);
        return;
      }
      if (destResolved.kind === "vfs") {
        if (!overwrite) throw new WebDavHttpError(412, "Precondition Failed");
        if (destResolved.isCollection) throw new WebDavHttpError(405, "Cannot overwrite collection");
        await this.vfs.writeFile(destResolved.vfsPath, staged.content, signal);
        this.sendResponse(res, "COPY", osPath, 204);
        return;
      }
      if (!destResolved.parentStat) throw new WebDavHttpError(409, "Conflict: missing parent");
      await this.vfs.writeFile(destResolved.candidateVfsPath, staged.content, signal);
      this.sendResponse(res, "COPY", osPath, 201);
      return;
    }

    if (destResolved.kind === "temp") {
      if (srcResolved.isCollection) {
        throw new WebDavHttpError(405, "Cannot copy collection to temp file");
      }
      const existed = Boolean(this.staging.get(destResolved.parentVfsPath, destResolved.fileName));
      if (existed && !overwrite) throw new WebDavHttpError(412, "Precondition Failed");
      const raw = await this.vfs.readFile(srcResolved.vfsPath, "binary", signal);
      const bytes = typeof raw === "string" ? Buffer.from(raw, "utf8") : raw;
      this.staging.set(destResolved.parentVfsPath, destResolved.fileName, bytes);
      this.sendResponse(res, "COPY", osPath, existed ? 204 : 201);
      return;
    }

    if (destResolved.kind === "vfs") {
      if (!overwrite) {
        throw new WebDavHttpError(412, "Precondition Failed: destination exists");
      }
      if (isStatReadOnly(destResolved.stat, this.readOnly)) {
        throw new WebDavHttpError(403, "Destination is read-only");
      }
    } else if (!destResolved.parentStat) {
      throw new WebDavHttpError(409, "Conflict: destination parent collection does not exist");
    }

    const destVfsPath = resolveDestinationVfsPathForTransfer(srcResolved.syntheticExt, destResolved);
    if (!destVfsPath) {
      throw new WebDavHttpError(409, "Conflict: invalid destination path");
    }

    const destExisted = destResolved.kind === "vfs";
    await this.copyVfsRecursive(
      srcResolved.vfsPath,
      destVfsPath,
      srcResolved.isCollection,
      shallow,
      signal
    );
    this.invalidateParentVfsCache(dirname(destVfsPath));
    this.sendResponse(res, "COPY", osPath, destExisted ? 204 : 201);
  }

  private async deleteDirectoryRecursive(dirVfsPath: string, signal: AbortSignal): Promise<void> {
    try {
      await this.vfs.rmdir(dirVfsPath, signal);
      return;
    } catch (err) {
      if (!(err instanceof VFSError && err.code === "EEXIST")) {
        throw err;
      }
    }

    const entries = await this.vfs.readdir(dirVfsPath, signal);
    for (const entry of entries) {
      const childPath = joinPath(dirVfsPath, entry.name);
      if (entry.type === "directory") {
        await this.deleteDirectoryRecursive(childPath, signal);
      } else {
        await this.vfs.unlink(childPath, signal);
      }
    }
    await this.vfs.rmdir(dirVfsPath, signal);
  }

  private async handleDelete(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    osSegments: string[],
    osPath: string,
    signal: AbortSignal
  ): Promise<void> {
    if (osSegments.length === 0) {
      throw new WebDavHttpError(405, "Cannot DELETE root collection");
    }

    const resolved = await resolveOsPath(osSegments, this.vfs, this.projection, signal);
    if (resolved.kind === "probe" || resolved.kind === "missing") {
      this.sendResponse(res, "DELETE", osPath, 404, { "Content-Type": "text/plain; charset=utf-8" }, "Not Found\n");
      return;
    }
    if (resolved.kind === "fields-root") {
      throw new WebDavHttpError(405, "Cannot DELETE virtual .fields directory");
    }

    this.assertLockSatisfied(osPath, req.headers.if);

    if (resolved.kind === "temp") {
      const removed = this.staging.delete(resolved.parentVfsPath, resolved.fileName);
      if (!removed) {
        this.sendResponse(res, "DELETE", osPath, 404, { "Content-Type": "text/plain; charset=utf-8" }, "Not Found\n");
        return;
      }
      this.sendResponse(res, "DELETE", osPath, 204);
      return;
    }

    if (isStatReadOnly(resolved.stat, this.readOnly)) {
      throw new WebDavHttpError(403, "Forbidden: resource is read-only");
    }

    if (resolved.isCollection && resolved.stat.type === "directory") {
      await this.deleteDirectoryRecursive(resolved.vfsPath, signal);
    } else {
      await this.vfs.unlink(resolved.vfsPath, signal);
    }

    this.invalidateParentVfsCache(dirname(resolved.vfsPath));
    this.sendResponse(res, "DELETE", osPath, 204);
  }

  private async handleMkcol(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    osSegments: string[],
    osPath: string,
    signal: AbortSignal
  ): Promise<void> {
    const body = await readRequestBody(req, this.maxBodyBytes);
    if (body.byteLength > 0) {
      throw new WebDavHttpError(415, "Unsupported Media Type: MKCOL body is not supported");
    }
    if (osSegments.length === 0) {
      throw new WebDavHttpError(405, "Root collection already exists");
    }

    const resolved = await resolveOsPath(osSegments, this.vfs, this.projection, signal);
    if (resolved.kind === "probe" || resolved.kind === "temp") {
      throw new WebDavHttpError(403, "Forbidden collection name");
    }
    if (resolved.kind === "vfs" || resolved.kind === "fields-root") {
      throw new WebDavHttpError(405, "Method Not Allowed: resource already exists");
    }
    if (!resolved.parentStat) {
      throw new WebDavHttpError(409, "Conflict: parent collection does not exist");
    }

    this.assertLockSatisfied(osPath, req.headers.if);

    const decodedDirPath = joinPath(
      resolved.parentVfsPath,
      decodeWinSegment(resolved.leafOsSegment)
    );
    if (resolved.parentStat.type === "file" && isJsonModeTag(resolved.parentStat.modeTag)) {
      if (isStatReadOnly(resolved.parentStat, this.readOnly)) {
        throw new WebDavHttpError(403, "Forbidden: resource is read-only");
      }
      await this.vfs.writeFile(decodedDirPath, "{}\n", signal);
    } else {
      await this.vfs.mkdir(decodedDirPath, signal);
    }
    this.invalidateParentVfsCache(resolved.parentVfsPath);
    this.sendResponse(res, "MKCOL", osPath, 201);
  }

  private async handleLock(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    osSegments: string[],
    osPath: string,
    signal: AbortSignal
  ): Promise<void> {
    const bodyBuf = await readRequestBody(req, this.maxBodyBytes);
    const resolved = await resolveOsPath(osSegments, this.vfs, this.projection, signal);

    if (resolved.kind === "probe") {
      this.sendResponse(res, "LOCK", osPath, 404, { "Content-Type": "text/plain; charset=utf-8" }, "Not Found\n");
      return;
    }

    if (resolved.kind === "missing" && !resolved.parentStat) {
      throw new WebDavHttpError(409, "Conflict: parent collection does not exist");
    }

    const { scope, owner } = parseLockRequest(textDecoder.decode(bodyBuf));
    const rawDepth = req.headers.depth;
    const depth = (Array.isArray(rawDepth) ? rawDepth[0] : rawDepth)?.trim() === "0" ? "0" : "infinity";
    const timeoutHeader = Array.isArray(req.headers.timeout) ? req.headers.timeout[0] : req.headers.timeout;
    const ifHeader = Array.isArray(req.headers.if) ? req.headers.if.join(" ") : req.headers.if;

    const result = this.locks.acquire(osPath, {
      scope,
      depth,
      owner,
      timeoutHeader,
      ifHeader
    });

    if (!result.ok) {
      throw new WebDavHttpError(423, "Locked");
    }

    const xml = buildLockResponseXml(result.lock);
    const status = resolved.kind === "missing" && !result.refreshed ? 201 : 200;
    this.sendResponse(
      res,
      "LOCK",
      osPath,
      status,
      {
        "Content-Type": "application/xml; charset=utf-8",
        "Lock-Token": `<${result.lock.token}>`
      },
      xml
    );
  }

  private async handleUnlock(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    osSegments: string[],
    osPath: string
  ): Promise<void> {
    if (hasOsProbeSegment(osSegments)) {
      this.sendResponse(res, "UNLOCK", osPath, 404, { "Content-Type": "text/plain; charset=utf-8" }, "Not Found\n");
      return;
    }

    const tokenHeader = Array.isArray(req.headers["lock-token"])
      ? req.headers["lock-token"][0]
      : req.headers["lock-token"];

    const outcome = this.locks.unlock(osPath, tokenHeader);
    if (outcome === "missing") {
      throw new WebDavHttpError(400, "Bad Request: missing Lock-Token header");
    }
    if (outcome === "not_found") {
      throw new WebDavHttpError(409, "Conflict: matching active lock not found");
    }
    this.sendResponse(res, "UNLOCK", osPath, 204);
  }

  private async handleProppatch(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    osSegments: string[],
    osPath: string,
    signal: AbortSignal
  ): Promise<void> {
    const bodyBuf = await readRequestBody(req, this.maxBodyBytes);
    const resolved = await resolveOsPath(osSegments, this.vfs, this.projection, signal);
    if (resolved.kind === "probe" || resolved.kind === "missing") {
      this.sendResponse(res, "PROPPATCH", osPath, 404, { "Content-Type": "text/plain; charset=utf-8" }, "Not Found\n");
      return;
    }

    this.assertLockSatisfied(osPath, req.headers.if);

    const props = parseProppatchProps(textDecoder.decode(bodyBuf));
    const isCollection =
      resolved.kind === "fields-root" || (resolved.kind === "vfs" && resolved.isCollection);
    const href = buildResourceHref(osSegments, isCollection, this.mountPrefix);
    const xml = buildProppatchMultistatusXml(href, props);
    this.sendResponse(res, "PROPPATCH", osPath, 207, { "Content-Type": "application/xml; charset=utf-8" }, xml);
  }
}

export function createWebDavServer(options: SchemanixWebDavServerOptions): SchemanixWebDavServer {
  return new SchemanixWebDavServer(options);
}
