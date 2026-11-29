import type { WebDavLock } from "./locks.js";

export type PropfindRequest =
  | { mode: "allprop" }
  | { mode: "propname" }
  | { mode: "prop"; props: RequestedProp[] };

export interface RequestedProp {
  localName: string;
  namespace?: string;
}

export interface PropfindResourceItem {
  href: string;
  displayName: string;
  isCollection: boolean;
  size: number;
  mtime: Date;
  etag: string;
  contentType: string;
  readOnly: boolean;
  locks: WebDavLock[];
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function stripXmlComments(xml: string): string {
  return xml.replace(/<!--[\s\S]*?-->/g, "");
}

function extractTagLocalName(rawTag: string): string {
  const colonIdx = rawTag.indexOf(":");
  return colonIdx === -1 ? rawTag : rawTag.slice(colonIdx + 1);
}

/**
 * Parses an RFC 4918 `PROPFIND` XML request body (allprop, propname, or explicit prop list).
 */
export function parsePropfindRequest(xmlBody: string): PropfindRequest {
  const cleaned = stripXmlComments(xmlBody).trim();
  if (!cleaned) {
    return { mode: "allprop" };
  }
  if (/<(?:[A-Za-z_][\w.-]*:)?propname\b[^>]*\/?>/i.test(cleaned)) {
    return { mode: "propname" };
  }
  if (/<(?:[A-Za-z_][\w.-]*:)?allprop\b[^>]*\/?>/i.test(cleaned)) {
    return { mode: "allprop" };
  }

  const propBlockMatch = cleaned.match(
    /<(?:[A-Za-z_][\w.-]*:)?prop\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?prop\s*>/i
  );
  if (!propBlockMatch) {
    return { mode: "allprop" };
  }

  const inner = propBlockMatch[1];
  const props: RequestedProp[] = [];
  const seen = new Set<string>();
  const tagRe = /<([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)([^>]*)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(inner)) !== null) {
    const fullName = match[1];
    if (fullName.startsWith("/")) continue;
    const attrs = match[2] ?? "";
    const nsMatch = attrs.match(/\bxmlns(?::[A-Za-z_][\w.-]*)?=["']([^"']+)["']/);
    const localName = extractTagLocalName(fullName);
    const key = `${nsMatch?.[1] ?? "DAV:"}:${localName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    props.push({
      localName,
      namespace: nsMatch?.[1]
    });
  }

  return props.length > 0 ? { mode: "prop", props } : { mode: "allprop" };
}

/**
 * Parses an RFC 4918 `LOCK` XML body.
 */
export function parseLockRequest(xmlBody: string): { scope: "exclusive" | "shared"; owner?: string } {
  const cleaned = stripXmlComments(xmlBody).trim();
  if (!cleaned) {
    return { scope: "exclusive" };
  }
  const isShared = /<(?:[A-Za-z_][\w.-]*:)?shared\b/i.test(cleaned);
  let owner: string | undefined;
  const ownerMatch = cleaned.match(
    /<(?:[A-Za-z_][\w.-]*:)?owner\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?owner\s*>/i
  );
  if (ownerMatch) {
    owner = ownerMatch[1].replace(/<[^>]+>/g, "").trim() || undefined;
  }
  return { scope: isShared ? "shared" : "exclusive", owner };
}

/**
 * Extracts target property tags from an RFC 4918 `PROPPATCH` `<set>`/`<remove>` XML body.
 */
export function parseProppatchProps(xmlBody: string): string[] {
  const cleaned = stripXmlComments(xmlBody).trim();
  const names: string[] = [];
  const propBlocks = cleaned.matchAll(
    /<(?:[A-Za-z_][\w.-]*:)?prop\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?prop\s*>/gi
  );
  for (const block of propBlocks) {
    const inner = block[1];
    const tagRe = /<([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)\b[^>]*>/g;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(inner)) !== null) {
      const name = extractTagLocalName(m[1]);
      if (!names.includes(name)) names.push(name);
    }
  }
  return names;
}

export function renderActiveLockXml(lock: WebDavLock): string {
  const ownerXml = lock.owner ? `<D:owner>${escapeXml(lock.owner)}</D:owner>` : "";
  return [
    "<D:activelock>",
    `<D:locktype><D:write/></D:locktype>`,
    `<D:lockscope><D:${lock.scope}/></D:lockscope>`,
    `<D:depth>${lock.depth}</D:depth>`,
    ownerXml,
    `<D:timeout>Second-${lock.timeoutSeconds}</D:timeout>`,
    `<D:locktoken><D:href>${escapeXml(lock.token)}</D:href></D:locktoken>`,
    "</D:activelock>"
  ].join("");
}

export function buildLockResponseXml(lock: WebDavLock): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<D:prop xmlns:D="DAV:">',
    "<D:lockdiscovery>",
    renderActiveLockXml(lock),
    "</D:lockdiscovery>",
    "</D:prop>"
  ].join("\n");
}

function renderSupportedLockXml(): string {
  return [
    "<D:supportedlock>",
    "<D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry>",
    "<D:lockentry><D:lockscope><D:shared/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry>",
    "</D:supportedlock>"
  ].join("");
}

function renderPropertyValue(item: PropfindResourceItem, localName: string): string | null {
  const safeMtime = Number.isNaN(item.mtime.getTime()) ? new Date(0) : item.mtime;
  switch (localName) {
    case "displayname":
      return `<D:displayname>${escapeXml(item.displayName)}</D:displayname>`;
    case "resourcetype":
      return item.isCollection
        ? "<D:resourcetype><D:collection/></D:resourcetype>"
        : "<D:resourcetype/>";
    case "getlastmodified":
      return `<D:getlastmodified>${safeMtime.toUTCString()}</D:getlastmodified>`;
    case "creationdate":
      return `<D:creationdate>${safeMtime.toISOString()}</D:creationdate>`;
    case "getetag":
      return `<D:getetag>${escapeXml(item.etag)}</D:getetag>`;
    case "getcontentlength":
      return item.isCollection || item.size < 0
        ? null
        : `<D:getcontentlength>${Math.max(0, Math.floor(item.size))}</D:getcontentlength>`;
    case "getcontenttype":
      return item.isCollection
        ? null
        : `<D:getcontenttype>${escapeXml(item.contentType)}</D:getcontenttype>`;
    case "supportedlock":
      return renderSupportedLockXml();
    case "lockdiscovery":
      return item.locks.length > 0
        ? `<D:lockdiscovery>${item.locks.map(renderActiveLockXml).join("")}</D:lockdiscovery>`
        : "<D:lockdiscovery/>";
    case "quota-available-bytes":
      return "<D:quota-available-bytes>10737418240</D:quota-available-bytes>";
    case "quota-used-bytes":
      return "<D:quota-used-bytes>0</D:quota-used-bytes>";
    case "iscollection":
      return `<D:iscollection>${item.isCollection ? "1" : "0"}</D:iscollection>`;
    case "ishidden":
      return `<D:ishidden>${item.displayName.startsWith(".") ? "1" : "0"}</D:ishidden>`;
    case "isreadonly":
      return `<D:isreadonly>${item.readOnly ? "1" : "0"}</D:isreadonly>`;
    default:
      return null;
  }
}

const ALLPROP_NAMES = [
  "displayname",
  "resourcetype",
  "getlastmodified",
  "creationdate",
  "getetag",
  "getcontentlength",
  "getcontenttype",
  "supportedlock",
  "lockdiscovery",
  "quota-available-bytes",
  "quota-used-bytes"
];

/**
 * Serializes an RFC 4918 `207 Multi-Status` XML response for `PROPFIND`.
 */
export function buildPropfindMultistatusXml(
  items: ReadonlyArray<PropfindResourceItem>,
  req: PropfindRequest
): string {
  const responses: string[] = [];

  for (const item of items) {
    if (req.mode === "propname") {
      const names = ALLPROP_NAMES.filter((name) => renderPropertyValue(item, name) !== null)
        .map((name) => `<D:${name}/>`)
        .join("");
      responses.push(
        [
          "<D:response>",
          `<D:href>${escapeXml(item.href)}</D:href>`,
          "<D:propstat>",
          `<D:prop>${names}</D:prop>`,
          "<D:status>HTTP/1.1 200 OK</D:status>",
          "</D:propstat>",
          "</D:response>"
        ].join("")
      );
      continue;
    }

    if (req.mode === "allprop") {
      const found = ALLPROP_NAMES.map((name) => renderPropertyValue(item, name))
        .filter((x): x is string => x !== null)
        .join("");
      responses.push(
        [
          "<D:response>",
          `<D:href>${escapeXml(item.href)}</D:href>`,
          "<D:propstat>",
          `<D:prop>${found}</D:prop>`,
          "<D:status>HTTP/1.1 200 OK</D:status>",
          "</D:propstat>",
          "</D:response>"
        ].join("")
      );
      continue;
    }

    const okXml: string[] = [];
    const missingXml: string[] = [];
    for (const prop of req.props) {
      const rendered = renderPropertyValue(item, prop.localName);
      if (rendered !== null) {
        okXml.push(rendered);
      } else if (prop.namespace && prop.namespace !== "DAV:") {
        missingXml.push(`<ns0:${prop.localName} xmlns:ns0="${escapeXml(prop.namespace)}"/>`);
      } else {
        missingXml.push(`<D:${prop.localName}/>`);
      }
    }

    const propstats: string[] = [];
    if (okXml.length > 0) {
      propstats.push(
        `<D:propstat><D:prop>${okXml.join("")}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>`
      );
    }
    if (missingXml.length > 0) {
      propstats.push(
        `<D:propstat><D:prop>${missingXml.join("")}</D:prop><D:status>HTTP/1.1 404 Not Found</D:status></D:propstat>`
      );
    }

    responses.push(
      [
        "<D:response>",
        `<D:href>${escapeXml(item.href)}</D:href>`,
        ...propstats,
        "</D:response>"
      ].join("")
    );
  }

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<D:multistatus xmlns:D="DAV:">',
    ...responses,
    "</D:multistatus>"
  ].join("\n");
}

export function buildProppatchMultistatusXml(href: string, propNames: ReadonlyArray<string>): string {
  const propsXml = propNames.map((name) => `<D:${name}/>`).join("");
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<D:multistatus xmlns:D="DAV:">',
    "<D:response>",
    `<D:href>${escapeXml(href)}</D:href>`,
    "<D:propstat>",
    `<D:prop>${propsXml}</D:prop>`,
    "<D:status>HTTP/1.1 200 OK</D:status>",
    "</D:propstat>",
    "</D:response>",
    "</D:multistatus>"
  ].join("\n");
}
