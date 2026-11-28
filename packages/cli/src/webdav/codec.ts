/**
 * Bijective Windows filename character codec and URL path utilities for WebDAV.
 * Applied strictly at the WebDAV/Explorer OS boundary so ASCII titles round-trip
 * losslessly without polluting Schemanix core/shell VFS names.
 */

const CHAR_ENCODE_MAP = new Map<string, string>([
  [":", "\uFF1A"], // ：
  ["?", "\uFF1F"], // ？
  ["*", "\uFF0A"], // ＊
  ['"', "\uFF02"], // ＂
  ["<", "\uFF1C"], // ＜
  [">", "\uFF1E"], // ＞
  ["|", "\uFF5C"], // ｜
  ["\\", "\uFF3C"] // ＼
]);

const CHAR_DECODE_MAP = new Map<string, string>(
  Array.from(CHAR_ENCODE_MAP.entries(), ([ascii, full]) => [full, ascii])
);

const TRAILING_WIN_FORBIDDEN_RE = /[ .]+$/;
const TRAILING_ENCODED_DOT_SPACE_RE = /[\u2420\uFF0E]+$/;

/**
 * Encodes a VFS filename segment into a Windows-NT-safe segment using a
 * bijective 1-to-1 fullwidth/control-picture substitution table:
 * `:` <-> `：`, `?` <-> `？`, `*` <-> `＊`, `"` <-> `＂`, `<` <-> `＜`,
 * `>` <-> `＞`, `|` <-> `｜`, `\` <-> `＼`, `\n` <-> `␊`, `\r` <-> `␍`,
 * control chars `0x00..0x1F`/`0x7F` <-> Unicode Control Pictures,
 * and trailing space/dot runs <-> `␠`/`．`.
 */
export function encodeWinSegment(segment: string): string {
  if (!segment) return segment;

  let body = "";
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    const mapped = CHAR_ENCODE_MAP.get(ch);
    if (mapped !== undefined) {
      body += mapped;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code < 0x20) {
      body += String.fromCharCode(0x2400 + code);
      continue;
    }
    if (code === 0x7f) {
      body += "\u2421";
      continue;
    }
    body += ch;
  }

  return body.replace(TRAILING_WIN_FORBIDDEN_RE, (run) =>
    run
      .replace(/ /g, "\u2420")
      .replace(/\./g, "\uFF0E")
  );
}

/**
 * Decodes a Windows-safe WebDAV filename segment back to the exact original VFS segment.
 */
export function decodeWinSegment(segment: string): string {
  if (!segment) return segment;

  const withTrailing = segment.replace(TRAILING_ENCODED_DOT_SPACE_RE, (run) =>
    run
      .replace(/\u2420/g, " ")
      .replace(/\uFF0E/g, ".")
  );

  let out = "";
  for (let i = 0; i < withTrailing.length; i++) {
    const ch = withTrailing[i];
    const mapped = CHAR_DECODE_MAP.get(ch);
    if (mapped !== undefined) {
      out += mapped;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code >= 0x2400 && code <= 0x241f) {
      out += String.fromCharCode(code - 0x2400);
      continue;
    }
    if (code === 0x2421) {
      out += "\x7f";
      continue;
    }
    out += ch;
  }

  return out;
}

export class WebDavHttpError extends Error {
  readonly status: number;
  readonly headers?: Record<string, string>;

  constructor(status: number, message: string, headers?: Record<string, string>) {
    super(message);
    this.name = "WebDavHttpError";
    this.status = status;
    this.headers = headers;
  }
}

/**
 * Decodes a URL pathname into validated path segments.
 * Rejects malformed percent-encoding, embedded slashes (`%2F`), NUL bytes, and `..` traversal.
 */
export function decodeUrlSegments(pathname: string, mountPrefix = ""): string[] {
  const cleanPath = pathname.split("?")[0] ?? "/";
  let effectivePath = cleanPath;
  if (mountPrefix && mountPrefix !== "/") {
    const normPrefix = mountPrefix.endsWith("/") ? mountPrefix.slice(0, -1) : mountPrefix;
    if (effectivePath === normPrefix) {
      effectivePath = "/";
    } else if (effectivePath.startsWith(`${normPrefix}/`)) {
      effectivePath = effectivePath.slice(normPrefix.length);
    }
  }

  const rawParts = effectivePath.split("/");
  const segments: string[] = [];

  for (const raw of rawParts) {
    if (!raw || raw === ".") continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      throw new WebDavHttpError(400, "Bad Request: malformed percent-encoding in URL");
    }
    if (!decoded || decoded === ".") continue;
    if (decoded === ".." || decoded.includes("/") || decoded.includes("\0")) {
      throw new WebDavHttpError(400, "Bad Request: invalid path segment");
    }
    segments.push(decoded);
  }

  return segments;
}

/**
 * Formats decoded OS path segments into a percent-encoded RFC 4918 `<D:href>` path.
 */
export function encodeHrefPath(
  segments: ReadonlyArray<string>,
  isCollection: boolean,
  mountPrefix = ""
): string {
  const prefix =
    mountPrefix && mountPrefix !== "/"
      ? `/${mountPrefix.replace(/^\/+|\/+$/g, "")}`
      : "";

  if (segments.length === 0) {
    return prefix ? `${prefix}/` : "/";
  }

  const encoded = segments.map((seg) => encodeURIComponent(seg)).join("/");
  return `${prefix}/${encoded}${isCollection ? "/" : ""}`;
}

function normalizeLoopbackHost(hostname: string): string {
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower === "127.0.0.1" || lower === "[::1]" || lower === "::1") {
    return "127.0.0.1";
  }
  return lower;
}

/**
 * Parses and validates the WebDAV `Destination` header for `MOVE` and `COPY`.
 */
export function parseDestinationSegments(
  destinationHeader: string | undefined,
  requestHostHeader: string | undefined,
  mountPrefix = ""
): string[] {
  if (!destinationHeader || !destinationHeader.trim()) {
    throw new WebDavHttpError(400, "Bad Request: missing Destination header");
  }

  const baseHost = requestHostHeader?.trim() || "127.0.0.1";
  const baseUrl = new URL(`http://${baseHost}/`);
  let destUrl: URL;
  try {
    destUrl = new URL(destinationHeader.trim(), baseUrl);
  } catch {
    throw new WebDavHttpError(400, "Bad Request: malformed Destination URL");
  }

  if (/^https?:$/i.test(destUrl.protocol) === false) {
    throw new WebDavHttpError(502, "Bad Gateway: unsupported Destination protocol");
  }

  if (destinationHeader.includes("://")) {
    const reqHostNorm = normalizeLoopbackHost(baseUrl.hostname);
    const dstHostNorm = normalizeLoopbackHost(destUrl.hostname);
    const reqPort = baseUrl.port || "80";
    const dstPort = destUrl.port || (destUrl.protocol === "https:" ? "443" : "80");
    if (reqHostNorm !== dstHostNorm || reqPort !== dstPort) {
      throw new WebDavHttpError(502, "Bad Gateway: cross-server Destination is not supported");
    }
  }

  return decodeUrlSegments(destUrl.pathname, mountPrefix);
}
