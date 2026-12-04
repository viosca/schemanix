import type {
  NormalizedWikibaseEntity,
  NormalizedWikibaseQualifier,
  NormalizedWikibaseSitelink,
  NormalizedWikibaseStatement
} from "./types.js";

export interface RawWikibaseSnak {
  snaktype?: string;
  property?: string;
  datatype?: string;
  datavalue?: {
    type?: string;
    value?: unknown;
  };
}

export interface RawWikibaseStatement {
  id?: string;
  type?: string;
  rank?: string;
  mainsnak?: RawWikibaseSnak;
  qualifiers?: Record<string, RawWikibaseSnak[]>;
  "qualifiers-order"?: string[];
}

export interface RawWikibaseEntity {
  id?: string;
  type?: string;
  missing?: string | boolean;
  modified?: string;
  redirects?: { from?: string; to?: string };
  labels?: Record<string, { language?: string; value?: string }>;
  descriptions?: Record<string, { language?: string; value?: string }>;
  aliases?: Record<string, Array<{ language?: string; value?: string }>>;
  claims?: Record<string, RawWikibaseStatement[]>;
  sitelinks?: Record<
    string,
    {
      site?: string;
      title?: string;
      badges?: string[];
      url?: string;
    }
  >;
}

const WIKIBASE_ID_RE = /^([QPL][1-9]\d*)$/i;
const ENTITY_URI_RE = /\/entity\/([QPL][1-9]\d*)(?:[#/?]|$)/i;

/**
 * Normalizes a Wikibase entity/property/lexeme ID (e.g. `"q7251"` -> `"Q7251"`).
 */
export function normalizeWikibaseId(raw: string): string | null {
  const m = raw.trim().match(WIKIBASE_ID_RE);
  return m ? m[1].toUpperCase() : null;
}

/**
 * Extracts a Wikibase entity ID from a Wikidata/Wikibase URL such as
 * `https://www.wikidata.org/entity/Q7251` or `https://www.wikidata.org/wiki/Q7251`.
 */
export function extractWikibaseIdFromUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl.trim());
    const match = u.pathname.match(
      /^\/(?:wiki\/(?:Item:|Property:|Lexeme:)?|entity\/)([QPL][1-9]\d*)$/i
    );
    return match ? match[1].toUpperCase() : null;
  } catch {
    return null;
  }
}

/**
 * Converts a property label such as `"date of birth"` into `"date_of_birth"`.
 */
export function slugifyPropertyLabel(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function extractEntityIdFromUri(uri: string): string | null {
  const match = uri.match(ENTITY_URI_RE);
  return match ? match[1].toUpperCase() : null;
}

function extractEntityIdFromDatavalue(val: unknown): string | null {
  if (!val || typeof val !== "object") return null;
  const rec = val as Record<string, unknown>;
  if (typeof rec.id === "string") {
    return normalizeWikibaseId(rec.id);
  }
  const entityType = typeof rec["entity-type"] === "string" ? rec["entity-type"] : undefined;
  const numId = typeof rec["numeric-id"] === "number" ? rec["numeric-id"] : undefined;
  if (entityType && typeof numId === "number" && numId > 0) {
    if (entityType === "item") return `Q${numId}`;
    if (entityType === "property") return `P${numId}`;
    if (entityType === "lexeme") return `L${numId}`;
  }
  return null;
}

function collectSnakTargetIds(snak: RawWikibaseSnak | undefined, targetIds: Set<string>): void {
  if (!snak || snak.snaktype !== "value" || !snak.datavalue) return;
  const { type, value } = snak.datavalue;
  if (type === "wikibase-entityid") {
    const id = extractEntityIdFromDatavalue(value);
    if (id) targetIds.add(id);
  } else if (type === "quantity" && value && typeof value === "object") {
    const unit = (value as { unit?: unknown }).unit;
    if (typeof unit === "string" && unit !== "1") {
      const unitId = extractEntityIdFromUri(unit);
      if (unitId) targetIds.add(unitId);
    }
  }
}

/**
 * Collects property IDs (prioritized first) and referenced entity/unit IDs from a raw
 * Wikibase entity, capped at `maxIds` for a single batched `wbgetentities` label lookup.
 */
export function collectReferencedWikibaseIds(
  rawEntity: RawWikibaseEntity,
  maxIds = 50
): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const targetIds = new Set<string>();

  const pushId = (id: string | null) => {
    if (!id || seen.has(id) || ordered.length >= maxIds) return;
    seen.add(id);
    ordered.push(id);
  };

  for (const [propKey, statements] of Object.entries(rawEntity.claims ?? {})) {
    pushId(normalizeWikibaseId(propKey));
    for (const stmt of statements ?? []) {
      collectSnakTargetIds(stmt.mainsnak, targetIds);
      for (const [qualProp, qualSnaks] of Object.entries(stmt.qualifiers ?? {})) {
        pushId(normalizeWikibaseId(qualProp));
        for (const qSnak of qualSnaks ?? []) {
          collectSnakTargetIds(qSnak, targetIds);
        }
      }
    }
  }

  for (const id of targetIds) {
    pushId(id);
    if (ordered.length >= maxIds) break;
  }

  return ordered;
}

/**
 * Formats a Wikibase ISO-like timestamp (e.g. `"+1912-06-23T00:00:00Z"`) according to precision.
 */
export function formatWikibaseTime(time: string, precision?: number): string {
  const match = time.match(/^([+-]?)(\d{4,})-(\d{2})-(\d{2})T/);
  if (!match) return time;
  const sign = match[1] === "-" ? "-" : "";
  const year = match[2];
  const month = match[3];
  const day = match[4];

  if (precision === undefined || precision >= 11) {
    return month === "00" || day === "00" ? `${sign}${year}` : `${sign}${year}-${month}-${day}`;
  }
  if (precision === 10) {
    return month === "00" ? `${sign}${year}` : `${sign}${year}-${month}`;
  }
  if (precision === 9) {
    return `${sign}${year}`;
  }
  return time;
}

function pickLocalizedValue(
  record: Record<string, { value?: string }> | undefined,
  lang: string
): string | null {
  if (!record) return null;
  const direct = record[lang]?.value;
  if (typeof direct === "string") return direct;
  const en = record.en?.value;
  if (typeof en === "string") return en;
  for (const entry of Object.values(record)) {
    if (typeof entry?.value === "string") return entry.value;
  }
  return null;
}

function pickLocalizedAliases(
  record: Record<string, Array<{ value?: string }>> | undefined,
  lang: string
): string[] {
  if (!record) return [];
  const list = record[lang] ?? record.en ?? Object.values(record)[0] ?? [];
  return list.map((a) => a.value).filter((v): v is string => typeof v === "string");
}

function normalizeSnakValue(
  snak: RawWikibaseSnak | undefined,
  labels?: ReadonlyMap<string, string>
): {
  snaktype: "value" | "somevalue" | "novalue";
  value: unknown;
  entityId?: string;
  language?: string;
  unit?: string;
  rawTime?: string;
  precision?: number;
} {
  if (!snak) {
    return { snaktype: "novalue", value: null };
  }
  if (snak.snaktype === "somevalue") {
    return { snaktype: "somevalue", value: "unknown" };
  }
  if (snak.snaktype === "novalue" || !snak.datavalue) {
    return { snaktype: "novalue", value: null };
  }

  const dvType = snak.datavalue.type;
  const dvVal = snak.datavalue.value;

  if (dvType === "string") {
    return { snaktype: "value", value: typeof dvVal === "string" ? dvVal : String(dvVal ?? "") };
  }

  if (dvType === "monolingualtext" && dvVal && typeof dvVal === "object") {
    const rec = dvVal as { text?: unknown; language?: unknown };
    return {
      snaktype: "value",
      value: typeof rec.text === "string" ? rec.text : String(rec.text ?? ""),
      language: typeof rec.language === "string" ? rec.language : undefined
    };
  }

  if (dvType === "wikibase-entityid") {
    const id = extractEntityIdFromDatavalue(dvVal);
    if (id) {
      const label = labels?.get(id);
      return {
        snaktype: "value",
        value: label || id,
        entityId: id
      };
    }
    return { snaktype: "value", value: dvVal };
  }

  if (dvType === "time" && dvVal && typeof dvVal === "object") {
    const rec = dvVal as { time?: unknown; precision?: unknown };
    const rawTime = typeof rec.time === "string" ? rec.time : "";
    const precision = typeof rec.precision === "number" ? rec.precision : undefined;
    return {
      snaktype: "value",
      value: rawTime ? formatWikibaseTime(rawTime, precision) : null,
      rawTime: rawTime || undefined,
      precision
    };
  }

  if (dvType === "quantity" && dvVal && typeof dvVal === "object") {
    const rec = dvVal as { amount?: unknown; unit?: unknown };
    const amountRaw = typeof rec.amount === "string" ? rec.amount : String(rec.amount ?? "");
    const normalizedStr = amountRaw.startsWith("+") ? amountRaw.slice(1) : amountRaw;
    const num = Number(normalizedStr);
    const value = normalizedStr !== "" && Number.isFinite(num) ? num : normalizedStr;
    let unit: string | undefined;
    if (typeof rec.unit === "string" && rec.unit !== "1") {
      const unitId = extractEntityIdFromUri(rec.unit);
      unit = unitId ? (labels?.get(unitId) || unitId) : rec.unit;
    }
    return {
      snaktype: "value",
      value,
      ...(unit ? { unit } : {})
    };
  }

  if (dvType === "globecoordinate" && dvVal && typeof dvVal === "object") {
    const rec = dvVal as { latitude?: unknown; longitude?: unknown; precision?: unknown };
    return {
      snaktype: "value",
      value: {
        latitude: rec.latitude,
        longitude: rec.longitude,
        ...(typeof rec.precision === "number" ? { precision: rec.precision } : {})
      }
    };
  }

  return { snaktype: "value", value: dvVal };
}

function normalizeQualifiers(
  rawQualifiers: Record<string, RawWikibaseSnak[]> | undefined,
  order: string[] | undefined,
  labels?: ReadonlyMap<string, string>
): Record<string, NormalizedWikibaseQualifier[]> | undefined {
  if (!rawQualifiers) return undefined;
  const keys = order && order.length > 0 ? order : Object.keys(rawQualifiers);
  if (keys.length === 0) return undefined;

  const out: Record<string, NormalizedWikibaseQualifier[]> = {};
  const usedSlugs = new Set<string>();

  for (const propKey of keys) {
    const snaks = rawQualifiers[propKey];
    if (!snaks || snaks.length === 0) continue;
    const pid = normalizeWikibaseId(propKey) ?? propKey;
    const propLabel = labels?.get(pid);
    const baseSlug = propLabel ? slugifyPropertyLabel(propLabel) : "";
    let outKey = baseSlug || pid;
    if (usedSlugs.has(outKey) && outKey !== pid) {
      outKey = `${outKey}_${pid}`;
    }
    usedSlugs.add(outKey);

    out[outKey] = snaks.map((snak) => {
      const parsed = normalizeSnakValue(snak, labels);
      return {
        property: pid,
        ...(propLabel ? { label: propLabel } : {}),
        ...(snak.datatype ? { datatype: snak.datatype } : {}),
        ...parsed
      };
    });
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Normalizes a raw `wbgetentities` Wikibase entity into a clean, readable JSON tree.
 */
export function normalizeWikibaseEntity(
  rawEntity: RawWikibaseEntity | undefined,
  options: {
    requestedId?: string;
    lang?: string;
    preferredSite?: string;
    labels?: ReadonlyMap<string, string>;
  } = {}
): NormalizedWikibaseEntity | null {
  if (!rawEntity || (rawEntity.missing !== undefined && rawEntity.missing !== false)) {
    return null;
  }

  const id = normalizeWikibaseId(rawEntity.id ?? options.requestedId ?? "") ?? rawEntity.id ?? "";
  if (!id) return null;

  const lang = options.lang || "en";
  const labelsMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawEntity.labels ?? {})) {
    if (typeof v?.value === "string") labelsMap[k] = v.value;
  }
  const descriptionsMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawEntity.descriptions ?? {})) {
    if (typeof v?.value === "string") descriptionsMap[k] = v.value;
  }

  const claims: Record<string, NormalizedWikibaseStatement[]> = {};
  const propertyIds: Record<string, string> = {};
  const usedClaimKeys = new Set<string>();

  for (const [rawPid, rawStatements] of Object.entries(rawEntity.claims ?? {})) {
    if (!rawStatements || rawStatements.length === 0) continue;
    const pid = normalizeWikibaseId(rawPid) ?? rawPid;
    const propLabel = options.labels?.get(pid);
    const baseSlug = propLabel ? slugifyPropertyLabel(propLabel) : "";
    let claimKey = baseSlug || pid;
    if (usedClaimKeys.has(claimKey) && claimKey !== pid) {
      claimKey = `${claimKey}_${pid}`;
    }
    usedClaimKeys.add(claimKey);
    propertyIds[pid] = claimKey;

    const hasNonDeprecated = rawStatements.some((s) => s.rank !== "deprecated");
    const filtered = hasNonDeprecated
      ? rawStatements.filter((s) => s.rank !== "deprecated")
      : rawStatements;

    const sorted = [...filtered].sort((a, b) => {
      const rankScore = (r?: string) => (r === "preferred" ? 0 : r === "normal" ? 1 : 2);
      return rankScore(a.rank) - rankScore(b.rank);
    });

    claims[claimKey] = sorted.map((stmt) => {
      const parsed = normalizeSnakValue(stmt.mainsnak, options.labels);
      const qualifiers = normalizeQualifiers(
        stmt.qualifiers,
        stmt["qualifiers-order"],
        options.labels
      );
      const rank: "preferred" | "normal" | "deprecated" =
        stmt.rank === "preferred" || stmt.rank === "deprecated" ? stmt.rank : "normal";

      return {
        property: pid,
        ...(propLabel ? { label: propLabel } : {}),
        ...(stmt.mainsnak?.datatype ? { datatype: stmt.mainsnak.datatype } : {}),
        rank,
        ...parsed,
        ...(qualifiers ? { qualifiers } : {})
      };
    });
  }

  const sitelinks: Record<string, NormalizedWikibaseSitelink> = {};
  const rawSitelinks = rawEntity.sitelinks ?? {};
  const orderedSites = Object.keys(rawSitelinks);
  if (options.preferredSite && rawSitelinks[options.preferredSite]) {
    const idx = orderedSites.indexOf(options.preferredSite);
    if (idx > 0) {
      orderedSites.splice(idx, 1);
      orderedSites.unshift(options.preferredSite);
    }
  }
  for (const siteKey of orderedSites) {
    const sl = rawSitelinks[siteKey];
    if (!sl || typeof sl.title !== "string") continue;
    sitelinks[siteKey] = {
      site: sl.site ?? siteKey,
      title: sl.title,
      ...(sl.badges && sl.badges.length > 0 ? { badges: sl.badges } : {}),
      ...(sl.url ? { url: sl.url } : {})
    };
  }

  const redirectFrom =
    rawEntity.redirects?.from && rawEntity.redirects.from !== id
      ? normalizeWikibaseId(rawEntity.redirects.from) ?? rawEntity.redirects.from
      : undefined;

  return {
    id,
    ...(redirectFrom ? { redirectFrom } : {}),
    type: rawEntity.type ?? "item",
    ...(rawEntity.modified ? { modified: rawEntity.modified } : {}),
    label: pickLocalizedValue(rawEntity.labels, lang),
    description: pickLocalizedValue(rawEntity.descriptions, lang),
    aliases: pickLocalizedAliases(rawEntity.aliases, lang),
    labels: labelsMap,
    descriptions: descriptionsMap,
    claims,
    propertyIds,
    sitelinks
  };
}
