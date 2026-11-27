import yaml from "js-yaml";
import {
  VFSError,
  basename,
  dirname,
  isJsonModeTag,
  joinPath,
  normalizePath,
  resolvePath,
  splitPath,
  type SchemanixFileSystem,
  type VFSDirEntry
} from "@schemanix/core";
import { COMMAND_MANUALS } from "./bin-driver.js";
import { matchGlob, parsePosixFlags, shellQuoteName } from "./index.js";
import type { BatchProgressEvent, ShellCommandContext, ShellCommandHandler } from "./session.js";

function getYamlEngine(): typeof yaml {
  const globalYaml = (globalThis as { jsyaml?: typeof yaml }).jsyaml;
  return globalYaml ?? yaml;
}

function tryParseJsonStructure(text: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = text.trim();
  if (!trimmed || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) {
    return { ok: false };
  }
  try {
    const val = JSON.parse(trimmed);
    if (val !== null && typeof val === "object") {
      return { ok: true, value: val };
    }
  } catch {
    // Not valid JSON
  }
  return { ok: false };
}

function parseJsonOrYaml(text: string, preferred: "json" | "yaml"): unknown {
  if (preferred === "json") {
    return JSON.parse(text);
  }
  const parsed = getYamlEngine().load(text);
  return parsed === undefined ? null : parsed;
}

function convertJsonYaml(content: string, from: "json" | "yaml", to: "json" | "yaml"): string {
  if (from === to) return content;
  if (content.trim() === "") return "";
  const val = parseJsonOrYaml(content, from);
  if (to === "yaml") {
    return getYamlEngine().dump(val, { lineWidth: 100, noRefs: true });
  }
  return JSON.stringify(val, null, 2) + "\n";
}

function tokenizeJsonPath(query: string): Array<string | number> {
  const trimmed = query.trim();
  if (!trimmed || trimmed === ".") return [];
  let src = trimmed.startsWith(".") ? trimmed.slice(1) : trimmed;
  const tokens: Array<string | number> = [];
  let i = 0;
  while (i < src.length) {
    if (src[i] === ".") {
      i++;
      continue;
    }
    if (src[i] === "[") {
      const close = src.indexOf("]", i + 1);
      if (close === -1) {
        throw new Error(`Invalid JSON path: unclosed '[' in '${query}'`);
      }
      const inner = src.slice(i + 1, close).trim();
      if (
        (inner.startsWith('"') && inner.endsWith('"')) ||
        (inner.startsWith("'") && inner.endsWith("'"))
      ) {
        tokens.push(inner.slice(1, -1));
      } else if (/^(?:0|[1-9]\d*)$/.test(inner)) {
        tokens.push(Number(inner));
      } else {
        tokens.push(inner);
      }
      i = close + 1;
      continue;
    }
    let end = i;
    while (end < src.length && src[end] !== "." && src[end] !== "[") {
      end++;
    }
    const seg = src.slice(i, end);
    if (seg) {
      tokens.push(/^(?:0|[1-9]\d*)$/.test(seg) ? Number(seg) : seg);
    }
    i = end;
  }
  return tokens;
}

function evaluateJsonPath(root: unknown, query: string): unknown {
  const tokens = tokenizeJsonPath(query);
  let cur: unknown = root;
  for (const tok of tokens) {
    if (cur === null || cur === undefined) return null;
    if (Array.isArray(cur)) {
      if (typeof tok === "number" && tok >= 0 && tok < cur.length) {
        cur = cur[tok];
      } else {
        return null;
      }
    } else if (typeof cur === "object") {
      const key = String(tok);
      cur = Object.prototype.hasOwnProperty.call(cur, key)
        ? (cur as Record<string, unknown>)[key]
        : null;
    } else {
      return null;
    }
  }
  return cur;
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, "");
}

function formatByteSize(bytes: number, human: boolean): string {
  if (!human) return `${bytes}B`;
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

function formatMetricOrSize(entry: VFSDirEntry, human: boolean): string {
  if (entry.metric !== undefined) {
    const val = entry.metric.value;
    const unit = entry.metric.unit ?? "";
    if (!human) return `${val}${unit}`;
    if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M${unit}`;
    if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K${unit}`;
    return `${val}${unit}`;
  }
  if (entry.type === "file") {
    return formatByteSize(entry.size ?? 0, human);
  }
  return "-";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function getShortTimeZone(date: Date, tzEnv?: string): string {
  if (tzEnv === "UTC") return "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZoneName: "short" }).formatToParts(date);
    const tzPart = parts.find((p) => p.type === "timeZoneName")?.value?.trim();
    if (tzPart) {
      return tzPart.replace(/[^A-Za-z0-9_+-]/g, "");
    }
  } catch {
    // Fall back to numeric offset if Intl timeZoneName is unavailable
  }
  const offsetMin = -date.getTimezoneOffset();
  if (offsetMin === 0) return "UTC";
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const oh = String(Math.floor(abs / 60)).padStart(2, "0");
  const om = String(abs % 60).padStart(2, "0");
  return `UTC${sign}${oh}:${om}`;
}

function formatDate(date?: Date, fullTime = false, tzEnv?: string): string {
  const d = date && !Number.isNaN(date.getTime()) ? date : new Date(0);
  const useUtc = tzEnv === "UTC";
  const year = useUtc ? d.getUTCFullYear() : d.getFullYear();
  const monthIdx = useUtc ? d.getUTCMonth() : d.getMonth();
  const dom = useUtc ? d.getUTCDate() : d.getDate();
  const hours = useUtc ? d.getUTCHours() : d.getHours();
  const mins = useUtc ? d.getUTCMinutes() : d.getMinutes();
  const secs = useUtc ? d.getUTCSeconds() : d.getSeconds();

  const hh = String(hours).padStart(2, "0");
  const mm = String(mins).padStart(2, "0");

  if (fullTime) {
    const monNum = String(monthIdx + 1).padStart(2, "0");
    const day2 = String(dom).padStart(2, "0");
    const ss = String(secs).padStart(2, "0");
    const tz = getShortTimeZone(d, tzEnv);
    return `${year}-${monNum}-${day2}-${hh}:${mm}:${ss}.${tz}`;
  }

  const mon = MONTHS[monthIdx];
  const day = String(dom).padStart(2, " ");
  return `${mon} ${day} ${year} ${hh}:${mm}`;
}

function colorizeName(entry: VFSDirEntry, useColor: boolean, displayName = entry.name): string {
  if (!useColor) return displayName;
  if (entry.type === "symlink") return `\x1b[36m${displayName}\x1b[0m`;
  if (isJsonModeTag(entry.modeTag)) return `\x1b[1;33m${displayName}\x1b[0m`;
  if (entry.type === "directory") return `\x1b[1;34m${displayName}\x1b[0m`;
  return displayName;
}

function formatModeTag(entry: VFSDirEntry): string {
  if (entry.modeTag) return entry.modeTag.padEnd(5, " ");
  if (entry.type === "directory") return "d:dir";
  if (entry.type === "symlink") return "link ";
  return "f:rw ";
}

interface StatColumnDef {
  key: string;
  header: string;
  align: "left" | "right";
}

function normalizeStatCol(raw: string): StatColumnDef {
  const clean = raw.trim().toLowerCase();
  switch (clean) {
    case "owner":
      return { key: "owner", header: "OWNER", align: "left" };
    case "plays":
      return { key: "plays", header: "PLAYS", align: "right" };
    case "actions":
    case "acts":
      return { key: "actions", header: "ACTS", align: "right" };
    case "votes":
      return { key: "votes", header: "VOTES", align: "right" };
    case "saves":
      return { key: "saves", header: "SAVES", align: "right" };
    case "comments":
    case "cmts":
      return { key: "comments", header: "CMTS", align: "right" };
    case "rating":
    case "rate":
      return { key: "rating", header: "RATE", align: "left" };
    case "type":
      return { key: "type", header: "TYPE", align: "left" };
    case "flags":
    case "scripts":
      return { key: "flags", header: "FLAGS", align: "left" };
    case "tags":
      return { key: "tags", header: "TAGS", align: "left" };
    default:
      return { key: raw.trim(), header: raw.trim().toUpperCase(), align: "left" };
  }
}

function formatScaledCount(val: number, unit: string, human: boolean): string {
  if (!human) return `${val}${unit}`;
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M${unit}`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K${unit}`;
  return `${val}${unit}`;
}

function formatStatCell(entry: VFSDirEntry, key: string, human: boolean): string {
  if (key === "owner") return entry.owner ?? "-";
  const md = entry.metadata;
  if (!md) return "-";

  switch (key) {
    case "plays":
      return typeof md.plays === "number" ? formatScaledCount(md.plays, "p", human) : "-";
    case "actions":
      return typeof md.actions === "number" ? formatScaledCount(md.actions, "a", human) : "-";
    case "votes":
      return typeof md.votes === "number" ? formatScaledCount(md.votes, "v", human) : "-";
    case "saves":
      return typeof md.saves === "number" ? formatScaledCount(md.saves, "s", human) : "-";
    case "comments":
      return typeof md.comments === "number" ? formatScaledCount(md.comments, "c", human) : "-";
    case "rating":
      return md.rating !== undefined && md.rating !== null && md.rating !== "" ? String(md.rating) : "-";
    case "type":
      return md.type !== undefined && md.type !== null && md.type !== "" ? String(md.type) : "-";
    case "flags": {
      const badges: string[] = [];
      if (md.usesScripts === true) badges.push("+scr");
      if (md.thirdPerson === true) badges.push("3p");
      if (md.pinned === true) badges.push("pin");
      if (md.characterCreation === true) badges.push("cc");
      return badges.length > 0 ? badges.join(",") : "-";
    }
    case "tags": {
      if (Array.isArray(md.tags) && md.tags.length > 0) {
        const joined = md.tags.join(",");
        return joined.length > 24 ? `${joined.slice(0, 22)}..` : joined;
      }
      if (typeof md.tags === "string" && md.tags) {
        return md.tags.length > 24 ? `${md.tags.slice(0, 22)}..` : md.tags;
      }
      return "-";
    }
    default: {
      const raw = md[key];
      if (raw === undefined || raw === null || raw === "") return "-";
      if (Array.isArray(raw)) return raw.join(",");
      return String(raw);
    }
  }
}

const ALL_VERBOSE_CANDIDATES = [
  "plays",
  "actions",
  "votes",
  "saves",
  "comments",
  "rating",
  "type",
  "flags",
  "tags"
];

function resolveStatColumns(
  entries: VFSDirEntry[],
  verbose: boolean,
  rawStats: string,
  includeOwnerAlready: boolean
): StatColumnDef[] {
  const cols: StatColumnDef[] = [];
  const seen = new Set<string>();
  const addCol = (col: StatColumnDef) => {
    if (col.key === "owner" && includeOwnerAlready) return;
    if (seen.has(col.key)) return;
    seen.add(col.key);
    cols.push(col);
  };

  const tokens = rawStats
    ? rawStats
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const expandAll = verbose || tokens.some((t) => t.toLowerCase() === "all");

  for (const tok of tokens) {
    if (tok.toLowerCase() === "all") continue;
    addCol(normalizeStatCol(tok));
  }

  if (expandAll) {
    for (const candidate of ALL_VERBOSE_CANDIDATES) {
      const hasData = entries.some((e) => formatStatCell(e, candidate, false) !== "-");
      if (hasData) {
        addCol(normalizeStatCol(candidate));
      }
    }
  }

  return cols;
}

function formatLongEntries(
  entries: VFSDirEntry[],
  options: {
    showInode: boolean;
    human: boolean;
    useColor: boolean;
    fullTime: boolean;
    verbose: boolean;
    rawStats: string;
    isPiped: boolean;
    literal: boolean;
    tzEnv?: string;
  }
): string {
  if (entries.length === 0) return "";
  const { showInode, human, useColor, fullTime, verbose, rawStats, isPiped, literal, tzEnv } = options;
  const includeId = showInode || entries.some((e) => Boolean(e.entityId));
  const includeOwner = true;
  const extraCols = resolveStatColumns(entries, verbose, rawStats, includeOwner);
  const showHeader = (verbose || extraCols.length > 0) && !isPiped;

  const tags = entries.map((e) => formatModeTag(e));
  const ids = entries.map((e) => e.entityId ?? "-");
  const owners = entries.map((e) => e.owner ?? "-");
  const sizes = entries.map((e) => formatMetricOrSize(e, human));
  const dates = entries.map((e) => formatDate(e.mtime, fullTime, tzEnv));
  const extraMatrix = extraCols.map((col) => entries.map((e) => formatStatCell(e, col.key, human)));

  const maxTagWidth = Math.max(showHeader ? 4 : 0, ...tags.map((t) => t.length));
  const maxIdWidth = includeId ? Math.max(showHeader ? 2 : 1, ...ids.map((id) => id.length)) : 0;
  const maxOwnerWidth = includeOwner
    ? Math.max(showHeader ? 5 : 1, ...owners.map((o) => o.length))
    : 0;
  const maxSizeWidth = Math.max(showHeader ? 4 : 1, ...sizes.map((s) => s.length));
  const maxDateWidth = Math.max(showHeader ? 8 : 1, ...dates.map((d) => d.length));
  const extraWidths = extraCols.map((col, ci) =>
    Math.max(showHeader ? col.header.length : 1, ...extraMatrix[ci].map((v) => v.length))
  );

  const lines: string[] = [];
  if (showHeader) {
    const hdrParts: string[] = ["MODE".padEnd(maxTagWidth, " ")];
    if (includeId) hdrParts.push("ID".padEnd(maxIdWidth, " "));
    if (includeOwner) hdrParts.push("OWNER".padEnd(maxOwnerWidth, " "));
    hdrParts.push("SIZE".padStart(maxSizeWidth, " "));
    for (let ci = 0; ci < extraCols.length; ci++) {
      const col = extraCols[ci];
      hdrParts.push(
        col.align === "right"
          ? col.header.padStart(extraWidths[ci], " ")
          : col.header.padEnd(extraWidths[ci], " ")
      );
    }
    hdrParts.push("MODIFIED".padEnd(maxDateWidth, " "));
    hdrParts.push("NAME");
    lines.push(hdrParts.join("  "));
  }

  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    const parts: string[] = [tags[idx].padEnd(maxTagWidth, " ")];
    if (includeId) {
      parts.push(ids[idx].padEnd(maxIdWidth, " "));
    }
    if (includeOwner) {
      parts.push(owners[idx].padEnd(maxOwnerWidth, " "));
    }
    parts.push(sizes[idx].padStart(maxSizeWidth, " "));
    for (let ci = 0; ci < extraCols.length; ci++) {
      const val = extraMatrix[ci][idx];
      parts.push(
        extraCols[ci].align === "right"
          ? val.padStart(extraWidths[ci], " ")
          : val.padEnd(extraWidths[ci], " ")
      );
    }
    parts.push(dates[idx].padEnd(maxDateWidth, " "));
    const quotedName = !isPiped && !literal ? shellQuoteName(entry.name) : entry.name;
    const display = colorizeName(entry, useColor, quotedName);
    const linkSuffix = entry.type === "symlink" && entry.target ? ` -> ${entry.target}` : "";
    parts.push(`${display}${linkSuffix}`);
    lines.push(parts.join("  "));
  }

  return lines.join("\n") + "\n";
}

function formatColumns(items: string[], maxWidth: number): string {
  if (items.length === 0) return "";
  const widths = items.map((item) => stripAnsi(item).length);
  const gap = 2;

  let bestCols = 1;
  let bestColWidths: number[] = [Math.max(...widths)];

  for (let cols = items.length; cols >= 1; cols--) {
    const rows = Math.ceil(items.length / cols);
    const colWidths: number[] = [];
    for (let c = 0; c < cols; c++) {
      let maxW = 0;
      for (let r = 0; r < rows; r++) {
        const idx = c * rows + r;
        if (idx < items.length) {
          maxW = Math.max(maxW, widths[idx]);
        }
      }
      if (maxW > 0) colWidths.push(maxW);
    }
    const totalW = colWidths.reduce((a, b) => a + b, 0) + gap * (colWidths.length - 1);
    if (totalW <= maxWidth) {
      bestCols = colWidths.length;
      bestColWidths = colWidths;
      break;
    }
  }

  const rows = Math.ceil(items.length / bestCols);
  const outLines: string[] = [];
  for (let r = 0; r < rows; r++) {
    const rowParts: string[] = [];
    for (let c = 0; c < bestCols; c++) {
      const idx = c * rows + r;
      if (idx >= items.length) break;
      const item = items[idx];
      const hasMoreInRow = (c + 1) * rows + r < items.length;
      if (hasMoreInRow) {
        const pad = Math.max(0, bestColWidths[c] - widths[idx]) + gap;
        rowParts.push(item + " ".repeat(pad));
      } else {
        rowParts.push(item);
      }
    }
    outLines.push(rowParts.join(""));
  }
  return outLines.join("\n") + "\n";
}

function parseFilterNumber(raw: string): number | null {
  const m = raw.trim().match(/^(-?\d+(?:\.\d+)?)\s*([kmb])?$/i);
  if (!m) return null;
  const base = Number.parseFloat(m[1]);
  if (!Number.isFinite(base)) return null;
  const unit = (m[2] ?? "").toLowerCase();
  if (unit === "k") return base * 1_000;
  if (unit === "m") return base * 1_000_000;
  return base;
}

function wildcardToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

function getEntryFieldValue(entry: VFSDirEntry, rawField: string): unknown {
  const f = rawField.trim().toLowerCase();
  switch (f) {
    case "name":
      return entry.name;
    case "owner":
    case "creator":
    case "user":
      return entry.owner;
    case "mode":
    case "visibility":
      return formatModeTag(entry).trim();
    case "type":
      return entry.metadata?.type ?? entry.type;
    case "id":
    case "shortid":
      return entry.entityId;
    case "size":
    case "metric":
      return entry.metric?.value ?? entry.size ?? 0;
    case "plays":
      return entry.metadata?.plays;
    case "actions":
    case "acts":
      return entry.metadata?.actions;
    case "votes":
      return entry.metadata?.votes;
    case "saves":
      return entry.metadata?.saves;
    case "comments":
    case "cmts":
      return entry.metadata?.comments;
    case "rating":
    case "rate":
      return entry.metadata?.rating;
    case "tag":
    case "tags":
      return entry.metadata?.tags;
    case "keys":
      return entry.metadata?.keys;
    default:
      return entry.metadata?.[rawField.trim()];
  }
}

function evalBooleanShorthand(entry: VFSDirEntry, token: string): { matched: boolean; valid: boolean } {
  const f = token.trim().toLowerCase();
  const md = entry.metadata;
  const tag = (entry.modeTag ?? "").trim();
  switch (f) {
    case "pub":
    case "published":
      return { matched: md?.published === true || tag === "d:pub" || tag === "j:pub", valid: true };
    case "prv":
    case "private":
    case "draft":
      return {
        matched: (md?.published === false && !md?.unlisted) || tag === "d:prv" || tag === "j:prv",
        valid: true
      };
    case "unl":
    case "unlisted":
      return { matched: md?.unlisted === true || tag === "d:unl" || tag === "j:unl", valid: true };
    case "json":
      return { matched: isJsonModeTag(entry.modeTag), valid: true };
    case "scripts":
    case "usesscripts":
      return { matched: md?.usesScripts === true, valid: true };
    case "3p":
    case "thirdperson":
      return { matched: md?.thirdPerson === true, valid: true };
    case "pin":
    case "pinned":
      return { matched: md?.pinned === true, valid: true };
    case "cc":
    case "charactercreation":
      return { matched: md?.characterCreation === true, valid: true };
    case "dir":
    case "directory":
      return { matched: entry.type === "directory", valid: true };
    case "file":
      return { matched: entry.type === "file", valid: true };
    case "link":
    case "symlink":
      return { matched: entry.type === "symlink", valid: true };
    default: {
      if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(token.trim())) {
        return { matched: false, valid: false };
      }
      return { matched: Boolean(md?.[token.trim()]), valid: true };
    }
  }
}

function compileEntryPredicates(rawFilters: string[]): {
  predicates: Array<(entry: VFSDirEntry) => boolean>;
  error?: string;
} {
  const predicates: Array<(entry: VFSDirEntry) => boolean> = [];

  for (const rawExpr of rawFilters) {
    const clauses = rawExpr
      .split(/\s*&&\s*/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (clauses.length === 0) {
      return { predicates: [], error: `empty filter expression '${rawExpr}'` };
    }

    for (const clause of clauses) {
      const opMatch = clause.match(/^(!?)([A-Za-z0-9_.-]+)\s*(>=|<=|!=|==|=|>|<|~)\s*(.+)$/);
      if (opMatch) {
        const negate = opMatch[1] === "!";
        const field = opMatch[2];
        const op = opMatch[3];
        const rawVal = opMatch[4].trim().replace(/^(['"])(.*)\1$/, "$2");
        const normField = field.toLowerCase();

        predicates.push((entry) => {
          const val = getEntryFieldValue(entry, field);
          let pass = false;

          if (op === ">" || op === ">=" || op === "<" || op === "<=") {
            const rhsNum = parseFilterNumber(rawVal);
            const lhsNum =
              typeof val === "number"
                ? val
                : typeof val === "string"
                  ? parseFilterNumber(val)
                  : null;
            if (rhsNum !== null && lhsNum !== null) {
              if (op === ">") pass = lhsNum > rhsNum;
              else if (op === ">=") pass = lhsNum >= rhsNum;
              else if (op === "<") pass = lhsNum < rhsNum;
              else pass = lhsNum <= rhsNum;
            }
          } else if (op === "~") {
            const needle = rawVal.toLowerCase();
            if (Array.isArray(val)) {
              pass = val.some((el) => String(el).toLowerCase().includes(needle));
            } else if (val !== undefined && val !== null) {
              pass = String(val).toLowerCase().includes(needle);
            }
          } else {
            // =, ==, !=
            const isNeq = op === "!=";
            const eqMatch = (): boolean => {
              if (val === undefined || val === null) return false;
              if (typeof val === "number") {
                const rhsNum = parseFilterNumber(rawVal);
                if (rhsNum !== null) return val === rhsNum;
              }
              if (typeof val === "boolean") {
                if (/^(true|1|yes)$/i.test(rawVal)) return val === true;
                if (/^(false|0|no)$/i.test(rawVal)) return val === false;
                return false;
              }
              if (Array.isArray(val)) {
                const hasGlob = /[*?]/.test(rawVal);
                const re = hasGlob ? wildcardToRegex(rawVal) : null;
                return val.some((el) =>
                  re ? re.test(String(el)) : String(el).toLowerCase() === rawVal.toLowerCase()
                );
              }
              const sVal = String(val);
              if (normField === "mode" || normField === "visibility") {
                const shortMode = sVal.includes(":") ? sVal.split(":")[1] : sVal;
                if (!rawVal.includes(":") && shortMode.toLowerCase() === rawVal.toLowerCase()) {
                  return true;
                }
              }
              if (/[*?]/.test(rawVal)) {
                return wildcardToRegex(rawVal).test(sVal);
              }
              return sVal.toLowerCase() === rawVal.toLowerCase();
            };
            const matchedEq = eqMatch();
            pass = isNeq ? !matchedEq : matchedEq;
          }

          return negate ? !pass : pass;
        });
        continue;
      }

      const bareMatch = clause.match(/^(!?)([A-Za-z0-9_-]+)$/);
      if (!bareMatch) {
        return { predicates: [], error: `invalid filter expression '${clause}'` };
      }
      const negate = bareMatch[1] === "!";
      const flagToken = bareMatch[2];
      // Validate syntax up-front with dummy entry
      const check = evalBooleanShorthand({ name: "", type: "file" }, flagToken);
      if (!check.valid) {
        return { predicates: [], error: `invalid filter token '${clause}'` };
      }
      predicates.push((entry) => {
        const res = evalBooleanShorthand(entry, flagToken).matched;
        return negate ? !res : res;
      });
    }
  }

  return { predicates };
}

const RATING_ORDER: Record<string, number> = {
  everyone: 1,
  teen: 2,
  mature: 3,
  unrated: 4
};

function compareSortField(a: VFSDirEntry, b: VFSDirEntry, sortKey: string): { cmp: number; defaultDesc: boolean } {
  const k = sortKey.toLowerCase();
  if (k === "name") {
    return { cmp: a.name.localeCompare(b.name), defaultDesc: false };
  }
  if (k === "time" || k === "mtime" || k === "date") {
    const at = a.mtime ? a.mtime.getTime() : 0;
    const bt = b.mtime ? b.mtime.getTime() : 0;
    return { cmp: at - bt, defaultDesc: true };
  }
  if (k === "size" || k === "metric") {
    const av = a.metric?.value ?? a.size ?? 0;
    const bv = b.metric?.value ?? b.size ?? 0;
    return { cmp: av - bv, defaultDesc: true };
  }
  if (k === "owner" || k === "creator" || k === "user") {
    return {
      cmp: (a.owner ?? "").toLowerCase().localeCompare((b.owner ?? "").toLowerCase()),
      defaultDesc: false
    };
  }
  if (k === "mode" || k === "visibility") {
    return { cmp: formatModeTag(a).localeCompare(formatModeTag(b)), defaultDesc: false };
  }
  if (k === "rating" || k === "rate") {
    const ar = String(a.metadata?.rating ?? "").toLowerCase();
    const br = String(b.metadata?.rating ?? "").toLowerCase();
    const ao = RATING_ORDER[ar] ?? 99;
    const bo = RATING_ORDER[br] ?? 99;
    if (ao !== bo) return { cmp: ao - bo, defaultDesc: false };
    return { cmp: ar.localeCompare(br), defaultDesc: false };
  }

  const av = getEntryFieldValue(a, sortKey);
  const bv = getEntryFieldValue(b, sortKey);
  if (typeof av === "number" || typeof bv === "number") {
    const an = typeof av === "number" ? av : -1;
    const bn = typeof bv === "number" ? bv : -1;
    return { cmp: an - bn, defaultDesc: true };
  }

  const as = Array.isArray(av) ? av.join(",") : String(av ?? "");
  const bs = Array.isArray(bv) ? bv.join(",") : String(bv ?? "");
  return { cmp: as.toLowerCase().localeCompare(bs.toLowerCase()), defaultDesc: false };
}

function sortDirEntries(
  entries: VFSDirEntry[],
  flags: Record<string, unknown>
): VFSDirEntry[] {
  const rawSort = String(flags.sort || "").trim();
  const byTime = Boolean(flags.time);
  const bySize = Boolean(flags.size);
  const reverse = Boolean(flags.reverse);
  const unsorted = Boolean(flags.unsorted);

  let explicitDir: "asc" | "desc" | null = null;
  let sortField = rawSort;
  if (sortField.startsWith("-")) {
    explicitDir = "desc";
    sortField = sortField.slice(1).trim();
  } else if (sortField.startsWith("+")) {
    explicitDir = "asc";
    sortField = sortField.slice(1).trim();
  }

  if (!sortField) {
    if (bySize) sortField = "size";
    else if (byTime) sortField = "time";
  }

  if (unsorted && !sortField) {
    const out = [...entries];
    if (reverse) out.reverse();
    return out;
  }

  const sorted = [...entries].sort((a, b) => {
    if (sortField) {
      const { cmp, defaultDesc } = compareSortField(a, b, sortField);
      if (cmp !== 0) {
        const desc = explicitDir ? explicitDir === "desc" : defaultDesc;
        return desc ? -cmp : cmp;
      }
    }
    return a.name.localeCompare(b.name);
  });

  if (reverse) {
    sorted.reverse();
  }
  return sorted;
}

async function listTarget(
  targetArg: string | undefined,
  flags: Record<string, unknown>,
  predicates: Array<(entry: VFSDirEntry) => boolean>,
  ctx: ShellCommandContext,
  showHeader: boolean
): Promise<string> {
  const { session, signal } = ctx;
  const resolved = resolvePath(session.cwd, targetArg ?? ".", session.env.HOME);
  const linkStat = await session.vfs.lstat(resolved, signal);
  let targetStat = linkStat;
  if (linkStat.type === "symlink") {
    try {
      targetStat = await session.vfs.stat(resolved, signal);
    } catch {
      targetStat = linkStat;
    }
  }

  const useColor = ctx.useColor;
  const verbose = Boolean(flags.verbose);
  const fullTime = Boolean(flags["full-time"]);
  const rawStats = String(flags.stats || "").trim();
  const long = Boolean(flags.long) || verbose || fullTime || rawStats.length > 0;
  const showAll = Boolean(flags.all);
  const human = Boolean(flags["human-readable"]);
  const onePerLine = Boolean(flags.one);
  const showInode = Boolean(flags.inode);
  const literal = Boolean(flags.literal);
  const dirSelf = Boolean(flags.directory);
  const tzEnv = ctx.session.env.TZ;

  const canTraverse =
    !dirSelf && (targetStat.type === "directory" || isJsonModeTag(targetStat.modeTag));

  let rawEntries: VFSDirEntry[] | null = null;
  if (canTraverse) {
    try {
      rawEntries = await session.vfs.readdir(resolved, signal);
    } catch (err) {
      if (
        targetStat.type !== "directory" &&
        err instanceof VFSError &&
        (err.code === "ENOTDIR" || err.code === "EINVAL")
      ) {
        rawEntries = null;
      } else {
        throw err;
      }
    }
  }

  if (rawEntries === null) {
    const entry: VFSDirEntry = {
      name: targetArg ?? resolved,
      type: linkStat.type,
      size: linkStat.size,
      mtime: linkStat.mtime,
      modeTag: linkStat.modeTag,
      owner: linkStat.owner,
      metric: linkStat.metric,
      metadata: linkStat.metadata,
      entityId: linkStat.entityId,
      target: linkStat.target
    };
    if (predicates.length > 0 && !predicates.every((fn) => fn(entry))) {
      return "";
    }
    if (long) {
      return formatLongEntries([entry], {
        showInode,
        human,
        useColor,
        fullTime,
        verbose,
        rawStats,
        isPiped: ctx.isPiped,
        literal,
        tzEnv
      });
    }
    const quotedName = !ctx.isPiped && !literal ? shellQuoteName(entry.name) : entry.name;
    const label = colorizeName(entry, useColor, quotedName);
    return showInode && entry.entityId ? `${entry.entityId} ${label}\n` : `${label}\n`;
  }

  const filtered = rawEntries.filter((e) => {
    if (!showAll && e.name.startsWith(".")) return false;
    return predicates.every((fn) => fn(e));
  });
  const visible = sortDirEntries(filtered, flags);

  const dirOwner = targetStat.owner ?? session.env.USER ?? "-";
  const entries: VFSDirEntry[] =
    showAll && predicates.length === 0
      ? [
          { name: ".", type: "directory", size: 0, mtime: targetStat.mtime, modeTag: "d:dir", owner: dirOwner },
          { name: "..", type: "directory", size: 0, mtime: targetStat.mtime, modeTag: "d:dir", owner: dirOwner },
          ...visible
        ]
      : visible;

  const prefix = showHeader ? `${targetArg}:\n` : "";
  if (entries.length === 0) return prefix;

  if (long) {
    return (
      prefix +
      formatLongEntries(entries, {
        showInode,
        human,
        useColor,
        fullTime,
        verbose,
        rawStats,
        isPiped: ctx.isPiped,
        literal,
        tzEnv
      })
    );
  }

  const formattedItems = entries.map((e) => {
    const quotedName = !ctx.isPiped && !literal ? shellQuoteName(e.name) : e.name;
    const label = colorizeName(e, useColor, quotedName);
    return showInode && e.entityId ? `${e.entityId} ${label}` : label;
  });

  if (onePerLine || ctx.isPiped) {
    return prefix + formattedItems.join("\n") + "\n";
  }

  return prefix + formatColumns(formattedItems, ctx.columns);
}

function formatGrepError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Registers the standard Session 1 read-only & navigation POSIX builtins.
 */
export function createDefaultBuiltins(): Map<string, ShellCommandHandler> {
  const map = new Map<string, ShellCommandHandler>();

  map.set("pwd", async (_args, ctx) => {
    ctx.writeOut(`${ctx.session.cwd}\n`);
    return 0;
  });

  map.set("cd", async (args, ctx) => {
    const verifyTraversable = async (targetPath: string, displayPath: string): Promise<void> => {
      const st = await ctx.session.vfs.stat(targetPath, ctx.signal);
      if (st.type === "directory") return;
      if (isJsonModeTag(st.modeTag)) {
        await ctx.session.vfs.readdir(targetPath, ctx.signal);
        return;
      }
      throw VFSError.enotdir(displayPath);
    };

    if (args.length === 1 && args[0] === "-") {
      const backTarget = ctx.session.env.OLDPWD || ctx.session.cwd;
      await verifyTraversable(backTarget, backTarget);
      ctx.session.setCwd(backTarget);
      ctx.writeOut(`${backTarget}\n`);
      return 0;
    }

    const parsed = parsePosixFlags(args, { "owner|o": false });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`cd: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    if (parsed.operands.length > 1) {
      ctx.writeErr("cd: too many arguments\n");
      return 1;
    }

    if (parsed.flags.owner) {
      const targetArg = parsed.operands[0] ?? ".";
      const resolvedTarget = resolvePath(ctx.session.cwd, targetArg, ctx.session.env.HOME);
      const nodeStat = await ctx.session.vfs
        .stat(resolvedTarget, ctx.signal)
        .catch(() => ctx.session.vfs.lstat(resolvedTarget, ctx.signal));
      const owner = nodeStat.owner?.trim();
      if (!owner || owner === "-" || owner === "unknown" || owner === "root") {
        ctx.writeErr(
          `cd: ${targetArg}: no creator home directory for owner '${owner || "none"}'\n`
        );
        return 1;
      }
      const ownerHome = `/home/${owner}`;
      await verifyTraversable(ownerHome, ownerHome);
      ctx.session.setCwd(ownerHome);
      ctx.writeOut(`${ownerHome}\n`);
      return 0;
    }

    const arg = parsed.operands[0];
    const target = arg
      ? resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME)
      : normalizePath(ctx.session.env.HOME || "/");

    await verifyTraversable(target, arg ?? target);
    ctx.session.setCwd(target);
    return 0;
  });

  map.set("ls", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "long|l": false,
      "all|a": false,
      "one|1": false,
      "human-readable|h": false,
      "inode|i": false,
      "time|t": false,
      "size|S": false,
      "reverse|r": false,
      "full-time|T": false,
      "verbose|v": false,
      "literal|N": false,
      "unsorted|U": false,
      "directory|d": false,
      "stats|O=s": "",
      "sort|s=s": "",
      filter: {
        type: "string",
        short: "w",
        aliases: ["where"],
        accumulate: "array",
        default: []
      }
    });

    if (parsed.errors.length > 0) {
      ctx.writeErr(`ls: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const rawFilters = Array.isArray(parsed.flags.filter)
      ? (parsed.flags.filter as string[])
      : parsed.flags.filter
        ? [String(parsed.flags.filter)]
        : [];
    const compiled = compileEntryPredicates(rawFilters);
    if (compiled.error) {
      ctx.writeErr(`ls: ${compiled.error}\n`);
      return 2;
    }

    const targets = parsed.operands.length > 0 ? parsed.operands : [undefined];
    const multi = targets.length > 1;
    let exitCode = 0;

    for (let i = 0; i < targets.length; i++) {
      try {
        const out = await listTarget(targets[i], parsed.flags, compiled.predicates, ctx, multi);
        ctx.writeOut(out);
        if (multi && i < targets.length - 1 && out) {
          ctx.writeOut("\n");
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.writeErr(`ls: ${msg}\n`);
        exitCode = 1;
      }
    }

    return exitCode;
  });

  map.set("cat", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "number|n": false
    });

    if (parsed.errors.length > 0) {
      ctx.writeErr(`cat: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const numberLines = Boolean(parsed.flags.number);
    let lineCounter = 1;

    const emitText = (text: string) => {
      if (!numberLines) {
        ctx.writeOut(text);
        return;
      }
      const lines = text.split("\n");
      const out: string[] = [];
      for (let i = 0; i < lines.length; i++) {
        if (i === lines.length - 1 && lines[i] === "") {
          out.push("");
        } else {
          out.push(`${String(lineCounter++).padStart(6, " ")}\t${lines[i]}`);
        }
      }
      ctx.writeOut(out.join("\n"));
    };

    const targets = parsed.operands.length > 0 ? parsed.operands : ["-"];
    let exitCode = 0;

    for (const target of targets) {
      if (target === "-") {
        emitText(ctx.stdin);
        continue;
      }
      try {
        const resolved = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
        const content = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
        const str = typeof content === "string" ? content : new TextDecoder().decode(content);
        emitText(str);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.writeErr(`cat: ${msg}\n`);
        exitCode = 1;
      }
    }

    return exitCode;
  });

  map.set("grep", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "ignore-case|i": false,
      "line-number|n": false,
      "recursive|r": false,
      "dereference-recursive|R": false,
      "invert-match|v": false,
      "files-with-matches|l": false,
      "count|c": false
    });

    if (parsed.errors.length > 0) {
      ctx.writeErr(`grep: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    if (parsed.operands.length === 0) {
      ctx.writeErr("grep: missing search pattern\n");
      return 2;
    }

    const pattern = parsed.operands[0];
    const fileArgs = parsed.operands.slice(1);
    const ignoreCase = Boolean(parsed.flags["ignore-case"]);
    const showLineNum = Boolean(parsed.flags["line-number"]);
    const recursive = Boolean(parsed.flags.recursive);
    const derefRecursive = Boolean(parsed.flags["dereference-recursive"]);
    const invert = Boolean(parsed.flags["invert-match"]);
    const filesOnly = Boolean(parsed.flags["files-with-matches"]);
    const countOnly = Boolean(parsed.flags.count);

    let regex: RegExp;
    try {
      regex = new RegExp(pattern, ignoreCase ? "i" : "");
    } catch (err) {
      ctx.writeErr(`grep: invalid regex '${pattern}': ${formatGrepError(err)}\n`);
      return 2;
    }

    let matchedAny = false;
    let hadError = false;

    const searchContent = (label: string | null, content: string) => {
      const lines = content.split(/\r?\n/);
      if (lines.length > 0 && lines[lines.length - 1] === "") {
        lines.pop();
      }
      let count = 0;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const isMatch = regex.test(line) !== invert;
        if (!isMatch) continue;
        count++;
        matchedAny = true;

        if (filesOnly) {
          if (label) ctx.writeOut(`${label}\n`);
          return;
        }
        if (!countOnly) {
          const prefixParts: string[] = [];
          if (label) prefixParts.push(label);
          if (showLineNum) prefixParts.push(String(i + 1));
          const prefix = prefixParts.length > 0 ? `${prefixParts.join(":")}:` : "";
          ctx.writeOut(`${prefix}${line}\n`);
        }
      }

      if (countOnly) {
        ctx.writeOut(label ? `${label}:${count}\n` : `${count}\n`);
      }
    };

    if (fileArgs.length === 0) {
      searchContent(null, ctx.stdin);
      return matchedAny ? 0 : 1;
    }

    const isRecursive = recursive || derefRecursive;
    const filesToSearch: Array<{ display: string; absPath: string }> = [];
    const visitedDirs = new Set<string>();

    const walk = async (display: string, absPath: string, isRootArg: boolean) => {
      const st = derefRecursive
        ? await ctx.session.vfs.stat(absPath, ctx.signal)
        : await ctx.session.vfs.lstat(absPath, ctx.signal);

      if (st.type === "symlink") {
        if (!derefRecursive && !isRootArg) return;
        const targetStat = await ctx.session.vfs.stat(absPath, ctx.signal);
        if (targetStat.type === "directory") {
          if (!isRecursive) {
            ctx.writeErr(`grep: ${display}: Is a directory\n`);
            hadError = true;
            return;
          }
          if (visitedDirs.has(absPath)) return;
          visitedDirs.add(absPath);
          const entries = await ctx.session.vfs.readdir(absPath, ctx.signal);
          for (const e of entries) {
            await walk(joinPath(display, e.name), joinPath(absPath, e.name), false);
          }
          return;
        }
        filesToSearch.push({ display, absPath });
        return;
      }

      if (st.type === "directory") {
        if (!isRecursive) {
          ctx.writeErr(`grep: ${display}: Is a directory\n`);
          hadError = true;
          return;
        }
        if (visitedDirs.has(absPath)) return;
        visitedDirs.add(absPath);
        const entries = await ctx.session.vfs.readdir(absPath, ctx.signal);
        for (const e of entries) {
          const childDisplay = display.endsWith("/") ? `${display}${e.name}` : `${display}/${e.name}`;
          await walk(childDisplay, joinPath(absPath, e.name), false);
        }
        return;
      }

      filesToSearch.push({ display, absPath });
    };

    for (const arg of fileArgs) {
      if (arg === "-") {
        filesToSearch.push({ display: "(standard input)", absPath: "-" });
        continue;
      }
      try {
        const abs = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
        await walk(arg, abs, true);
      } catch (err) {
        ctx.writeErr(`grep: ${arg}: ${formatGrepError(err)}\n`);
        hadError = true;
      }
    }

    const showFilename = fileArgs.length > 1 || isRecursive;
    for (const file of filesToSearch) {
      if (ctx.signal?.aborted) {
        throw new Error("Aborted");
      }
      if (file.absPath === "-") {
        searchContent(showFilename ? file.display : null, ctx.stdin);
        continue;
      }
      try {
        const raw = await ctx.session.vfs.readFile(file.absPath, "utf-8", ctx.signal);
        const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
        searchContent(showFilename ? file.display : null, text);
      } catch (err) {
        ctx.writeErr(`grep: ${file.display}: ${formatGrepError(err)}\n`);
        hadError = true;
      }
    }

    if (hadError && !matchedAny) return 2;
    return matchedAny ? 0 : 1;
  });

  map.set("echo", async (args, ctx) => {
    const parsed = parsePosixFlags(args, { "n": false }, { unknownFlags: "operand" });
    const text = parsed.operands.join(" ");
    ctx.writeOut(parsed.flags.n ? text : `${text}\n`);
    return 0;
  });

  map.set("clear", async (_args, ctx) => {
    if (ctx.session.clearScreen()) {
      return 0;
    }
    ctx.writeOut("\x1b[2J\x1b[H");
    return 0;
  });

  map.set("history", async (_args, ctx) => {
    const lines = ctx.session.history.map((cmd, idx) => `${String(idx + 1).padStart(5, " ")}  ${cmd}`);
    if (lines.length > 0) {
      ctx.writeOut(lines.join("\n") + "\n");
    }
    return 0;
  });

  map.set("env", async (_args, ctx) => {
    const lines = Object.keys(ctx.session.env)
      .sort()
      .map((k) => `${k}=${ctx.session.env[k]}`);
    if (lines.length > 0) {
      ctx.writeOut(lines.join("\n") + "\n");
    }
    return 0;
  });

  map.set("export", async (args, ctx) => {
    if (args.length === 0) {
      const lines = Object.keys(ctx.session.env)
        .sort()
        .map((k) => `export ${k}=${ctx.session.env[k]}`);
      if (lines.length > 0) ctx.writeOut(lines.join("\n") + "\n");
      return 0;
    }

    const isAllEnvAssignments = args.every((arg) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg));
    if (isAllEnvAssignments) {
      for (const arg of args) {
        const eq = arg.indexOf("=");
        const key = arg.slice(0, eq);
        const val = arg.slice(eq + 1);
        ctx.session.env[key] = val;
      }
      return 0;
    }

    const parsed = parsePosixFlags(args, {
      "format|f=s": ""
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`export: ${parsed.errors.join("; ")}\n`);
      return 2;
    }
    if (parsed.operands.length < 1 || parsed.operands.length > 2) {
      ctx.writeErr("export: usage: export [-f json] <src> [dest]\n");
      return 1;
    }

    const srcArg = parsed.operands[0];
    const destArg = parsed.operands[1] ? normalizeScpTarget(parsed.operands[1]) : undefined;
    const resolvedSrc = resolvePath(ctx.session.cwd, normalizeScpTarget(srcArg), ctx.session.env.HOME);
    const resolvedDest = destArg ? resolvePath(ctx.session.cwd, destArg, ctx.session.env.HOME) : undefined;
    const formatFlag = String(parsed.flags.format || "").toLowerCase();
    const wantsJson =
      formatFlag === "json" ||
      !resolvedDest ||
      resolvedDest.toLowerCase().endsWith(".json");

    if (formatFlag && formatFlag !== "json" && formatFlag !== "dir") {
      ctx.writeErr(`export: unsupported format '${formatFlag}' (expected 'json' or 'dir')\n`);
      return 2;
    }

    try {
      const files = await collectExportFiles(ctx.session.vfs, resolvedSrc, ctx.signal);
      if (!wantsJson && resolvedDest) {
        await ensureDirRecursive(ctx.session.vfs, resolvedDest, ctx.signal);
        const dirs = new Set<string>();
        const jobs: BatchFileJob[] = files.map((f) => {
          const dstPath = joinPath(resolvedDest, f.relPath);
          dirs.add(dirname(dstPath));
          return {
            srcPath: f.absPath,
            dstPath,
            relLabel: f.relPath
          };
        });
        for (const d of dirs) {
          await ensureDirRecursive(ctx.session.vfs, d, ctx.signal);
        }
        await runBatchFileJobs(jobs, "export", ctx);
        ctx.writeOut(`[+] Exported ${files.length} file${files.length === 1 ? "" : "s"} to ${destArg}.\n`);
        return 0;
      }

      const exportedEntries: Array<{ path: string; content: string }> = [];
      for (let i = 0; i < files.length; i++) {
        if (ctx.signal?.aborted) throw VFSError.eintr(resolvedSrc);
        const f = files[i];
        const raw = await ctx.session.vfs.readFile(f.absPath, "utf-8", ctx.signal);
        const content = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
        exportedEntries.push({ path: f.relPath, content });
        ctx.session.reportProgress({
          operation: "export",
          completed: i + 1,
          total: files.length,
          currentPath: f.absPath
        });
      }

      const archiveText =
        JSON.stringify(
          {
            schemanixArchive: 1,
            format: "json",
            exportedAt: new Date().toISOString(),
            root: resolvedSrc,
            files: exportedEntries
          },
          null,
          2
        ) + "\n";

      if (resolvedDest) {
        await ensureDirRecursive(ctx.session.vfs, dirname(resolvedDest), ctx.signal);
        await ctx.session.vfs.writeFile(resolvedDest, archiveText, ctx.signal);
        ctx.writeOut(
          `[+] Exported ${exportedEntries.length} file${exportedEntries.length === 1 ? "" : "s"} to ${destArg}.\n`
        );
        return 0;
      }

      const fileName = `${basename(resolvedSrc) || "schemanix-export"}.json`;
      if (
        await ctx.session.triggerDownloadArchive({
          filename: fileName,
          content: archiveText,
          mimeType: "application/json"
        })
      ) {
        ctx.writeOut(
          `[+] Prepared download '${fileName}' (${exportedEntries.length} file${exportedEntries.length === 1 ? "" : "s"}).\n`
        );
        return 0;
      }

      ctx.writeOut(archiveText);
      return 0;
    } catch (err) {
      ctx.writeErr(`export: ${srcArg}: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  });

  map.set("import", async (args, ctx) => {
    if (args.length < 1 || args.length > 2) {
      ctx.writeErr("import: usage: import <src> [dest]\n");
      return 1;
    }

    const srcArg = args[0];
    const destArg = args[1] ? normalizeScpTarget(args[1]) : ctx.session.cwd;
    const resolvedSrc = resolvePath(ctx.session.cwd, normalizeScpTarget(srcArg), ctx.session.env.HOME);
    const resolvedDest = resolvePath(ctx.session.cwd, destArg, ctx.session.env.HOME);

    try {
      const st = await ctx.session.vfs.stat(resolvedSrc, ctx.signal);
      if (st.type === "directory") {
        const files = await collectExportFiles(ctx.session.vfs, resolvedSrc, ctx.signal);
        const jobs: BatchFileJob[] = files.map((f) => ({
          srcPath: f.absPath,
          dstPath: joinPath(resolvedDest, f.relPath),
          relLabel: f.relPath
        }));
        const dirs = new Set<string>();
        for (const job of jobs) {
          dirs.add(dirname(job.dstPath));
        }
        for (const d of dirs) {
          await ensureDirRecursive(ctx.session.vfs, d, ctx.signal);
        }
        await runBatchFileJobs(jobs, "import", ctx);
        ctx.writeOut(`[+] Imported ${jobs.length} file${jobs.length === 1 ? "" : "s"} into ${destArg}.\n`);
        return 0;
      }

      const raw = await ctx.session.vfs.readFile(resolvedSrc, "utf-8", ctx.signal);
      const text = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);

      let parsedArchive: { schemanixArchive?: unknown; files?: Array<{ path?: unknown; content?: unknown }> } | null =
        null;
      if (resolvedSrc.toLowerCase().endsWith(".json") || text.trimStart().startsWith("{")) {
        try {
          const candidate = JSON.parse(text) as {
            schemanixArchive?: unknown;
            files?: Array<{ path?: unknown; content?: unknown }>;
          };
          if (candidate && candidate.schemanixArchive === 1 && Array.isArray(candidate.files)) {
            parsedArchive = candidate;
          }
        } catch {
          parsedArchive = null;
        }
      }

      if (parsedArchive && parsedArchive.files) {
        const writeJobs: Array<{ dstPath: string; content: string }> = [];
        for (const item of parsedArchive.files) {
          if (typeof item?.path !== "string" || typeof item?.content !== "string") {
            throw VFSError.einval(resolvedSrc, "EINVAL: invalid archive entry");
          }
          const cleanRel = sanitizeArchiveRelativePath(item.path);
          writeJobs.push({
            dstPath: joinPath(resolvedDest, cleanRel),
            content: item.content
          });
        }

        const dirs = new Set<string>();
        for (const j of writeJobs) dirs.add(dirname(j.dstPath));
        for (const d of dirs) await ensureDirRecursive(ctx.session.vfs, d, ctx.signal);

        await runBatchWriteJobs(writeJobs, "import", ctx);
        ctx.writeOut(
          `[+] Imported ${writeJobs.length} file${writeJobs.length === 1 ? "" : "s"} from ${srcArg}.\n`
        );
        return 0;
      }

      let targetFile = resolvedDest;
      try {
        const dstStat = await ctx.session.vfs.stat(resolvedDest, ctx.signal);
        if (dstStat.type === "directory") {
          targetFile = joinPath(resolvedDest, basename(resolvedSrc));
        }
      } catch {
        await ensureDirRecursive(ctx.session.vfs, dirname(resolvedDest), ctx.signal);
      }

      await ctx.session.vfs.writeFile(targetFile, text, ctx.signal);
      ctx.session.reportProgress({
        operation: "import",
        completed: 1,
        total: 1,
        currentPath: targetFile
      });
      ctx.writeOut(`[+] Imported 1 file into ${destArg}.\n`);
      return 0;
    } catch (err) {
      ctx.writeErr(`import: ${srcArg}: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  });

  map.set("mkdir", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "parents|p": false
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`mkdir: ${parsed.errors.join("; ")}\n`);
      return 2;
    }
    if (parsed.operands.length === 0) {
      ctx.writeErr("mkdir: missing operand\n");
      return 1;
    }

    const parents = Boolean(parsed.flags.parents);
    let exitCode = 0;

    for (const arg of parsed.operands) {
      const resolved = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
      try {
        if (parents) {
          await ensureDirRecursive(ctx.session.vfs, resolved, ctx.signal);
        } else {
          await ctx.session.vfs.mkdir(resolved, ctx.signal);
        }
      } catch (err) {
        ctx.writeErr(`mkdir: cannot create directory '${arg}': ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }

    return exitCode;
  });

  map.set("rmdir", async (args, ctx) => {
    if (args.length === 0) {
      ctx.writeErr("rmdir: missing operand\n");
      return 1;
    }
    let exitCode = 0;
    for (const arg of args) {
      const resolved = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
      try {
        await ctx.session.vfs.rmdir(resolved, ctx.signal);
      } catch (err) {
        ctx.writeErr(`rmdir: failed to remove '${arg}': ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }
    return exitCode;
  });

  map.set("touch", async (args, ctx) => {
    if (args.length === 0) {
      ctx.writeErr("touch: missing file operand\n");
      return 1;
    }
    let exitCode = 0;
    for (const arg of args) {
      const resolved = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
      try {
        await ctx.session.vfs.stat(resolved, ctx.signal);
      } catch (err) {
        if (err instanceof VFSError && err.code === "ENOENT") {
          await ctx.session.vfs.writeFile(resolved, "", ctx.signal);
        } else {
          ctx.writeErr(`touch: ${arg}: ${err instanceof Error ? err.message : String(err)}\n`);
          exitCode = 1;
        }
      }
    }
    return exitCode;
  });

  map.set("rm", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "force|f": false,
      "interactive|i": false,
      "recursive|r": false,
      "dereference-recursive|R": false
    });

    if (parsed.errors.length > 0) {
      ctx.writeErr(`rm: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    if (parsed.operands.length === 0) {
      if (parsed.flags.force) return 0;
      ctx.writeErr("rm: missing operand\n");
      return 1;
    }

    const force = Boolean(parsed.flags.force);
    const interactive = Boolean(parsed.flags.interactive);
    const recursive = Boolean(parsed.flags.recursive || parsed.flags["dereference-recursive"]);
    const requireConfirm = interactive || !force;
    let exitCode = 0;

    for (const arg of parsed.operands) {
      const resolved = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
      try {
        const st = await ctx.session.vfs.lstat(resolved, ctx.signal);
        if (st.type === "directory" && !recursive) {
          ctx.writeErr(`rm: cannot remove '${arg}': Is a directory\n`);
          exitCode = 1;
          continue;
        }

        if (requireConfirm) {
          const confirmed = await ctx.session.confirmAction(`rm: remove '${arg}'? [y/N] `, ctx.signal);
          if (confirmed === null) {
            ctx.writeErr(
              `rm: refusing to remove '${arg}' without confirmation in non-interactive mode (pass -f to force)\n`
            );
            exitCode = 1;
            continue;
          }
          if (!confirmed) {
            continue;
          }
        }

        if (st.type === "directory") {
          await ctx.session.vfs.rmdir(resolved, ctx.signal);
        } else {
          await ctx.session.vfs.unlink(resolved, ctx.signal);
        }
      } catch (err) {
        if (force && err instanceof VFSError && err.code === "ENOENT") {
          continue;
        }
        ctx.writeErr(`rm: cannot remove '${arg}': ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }

    return exitCode;
  });

  map.set("mv", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "force|f": false,
      "interactive|i": false
    });

    if (parsed.errors.length > 0) {
      ctx.writeErr(`mv: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    if (parsed.operands.length < 2) {
      ctx.writeErr("mv: missing destination file operand\n");
      return 1;
    }

    const srcs = parsed.operands.slice(0, -1);
    const destArg = parsed.operands[parsed.operands.length - 1];
    const resolvedDest = resolvePath(ctx.session.cwd, destArg, ctx.session.env.HOME);

    let destIsDir = false;
    try {
      const destStat = await ctx.session.vfs.stat(resolvedDest, ctx.signal);
      destIsDir = destStat.type === "directory";
    } catch {
      destIsDir = false;
    }

    if (srcs.length > 1 && !destIsDir) {
      ctx.writeErr(`mv: target '${destArg}' is not a directory\n`);
      return 1;
    }

    let exitCode = 0;
    for (const srcArg of srcs) {
      const resolvedSrc = resolvePath(ctx.session.cwd, srcArg, ctx.session.env.HOME);
      const targetPath = destIsDir ? joinPath(resolvedDest, basename(resolvedSrc)) : resolvedSrc === resolvedDest ? resolvedDest : resolvedDest;
      try {
        await ctx.session.vfs.rename(resolvedSrc, targetPath, ctx.signal);
      } catch (err) {
        if (
          err instanceof VFSError &&
          err.code === "ENOTSUP" &&
          /cross-(mount|container)/i.test(err.message)
        ) {
          const data = await ctx.session.vfs.readFile(resolvedSrc, "binary", ctx.signal);
          await ctx.session.vfs.writeFile(targetPath, data, ctx.signal);
          await ctx.session.vfs.unlink(resolvedSrc, ctx.signal);
        } else {
          ctx.writeErr(`mv: ${srcArg}: ${err instanceof Error ? err.message : String(err)}\n`);
          exitCode = 1;
        }
      }
    }

    return exitCode;
  });

const BATCH_COPY_CONCURRENCY = 4;
const batchTextDecoder = new TextDecoder();

interface BatchFileJob {
  srcPath: string;
  dstPath: string;
  relLabel?: string;
}

interface ExportFileEntry {
  absPath: string;
  relPath: string;
}

function normalizeScpTarget(raw: string): string {
  const match = raw.match(/^(?:[A-Za-z0-9_.-]+@)?local:(.*)$/i);
  if (!match) return raw;
  const sub = match[1].replace(/^\/+/, "");
  return sub ? `/local/${sub}` : "/local";
}

function sanitizeArchiveRelativePath(rel: string): string {
  const cleaned = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length === 0 || parts.some((seg) => seg === "." || seg === "..")) {
    throw VFSError.eacces(rel, `EACCES: unsafe archive entry path '${rel}'`);
  }
  return parts.join("/");
}

async function ensureDirRecursive(
  vfs: SchemanixFileSystem,
  targetDir: string,
  signal?: AbortSignal
): Promise<void> {
  const norm = normalizePath(targetDir);
  if (norm === "/") return;
  const segments = splitPath(norm);
  let cur = "/";
  for (const seg of segments) {
    if (signal?.aborted) throw VFSError.eintr(cur);
    cur = joinPath(cur, seg);
    try {
      const st = await vfs.stat(cur, signal);
      if (st.type !== "directory") {
        throw VFSError.enotdir(cur);
      }
    } catch (err) {
      if (err instanceof VFSError && err.code === "ENOENT") {
        try {
          await vfs.mkdir(cur, signal);
        } catch (mkdirErr) {
          if (!(mkdirErr instanceof VFSError && (mkdirErr.code === "EEXIST" || mkdirErr.code === "ENOTSUP"))) {
            throw mkdirErr;
          }
        }
      } else {
        throw err;
      }
    }
  }
}

async function collectExportFiles(
  vfs: SchemanixFileSystem,
  srcPath: string,
  signal?: AbortSignal
): Promise<ExportFileEntry[]> {
  const st = await vfs.stat(srcPath, signal);
  if (st.type !== "directory") {
    return [{ absPath: srcPath, relPath: basename(srcPath) }];
  }

  const out: ExportFileEntry[] = [];
  const walk = async (dirPath: string, relPrefix: string): Promise<void> => {
    if (signal?.aborted) throw VFSError.eintr(dirPath);
    const entries = await vfs.readdir(dirPath, signal);
    for (const e of entries) {
      if (e.type === "symlink") continue;
      const childAbs = joinPath(dirPath, e.name);
      const childRel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      if (e.type === "directory") {
        await walk(childAbs, childRel);
      } else {
        out.push({ absPath: childAbs, relPath: childRel });
      }
    }
  };
  await walk(srcPath, "");
  return out;
}

async function runWithWorkerPool<T>(
  items: ReadonlyArray<T>,
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal
): Promise<void> {
  if (items.length === 0) return;
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  const runners = Array.from({ length: workerCount }, async () => {
    while (true) {
      if (signal?.aborted) {
        throw VFSError.eintr("", "EINTR: operation aborted");
      }
      const current = nextIdx++;
      if (current >= items.length) return;
      await worker(items[current], current);
    }
  });

  await Promise.all(runners);
}

async function runBatchFileJobs(
  jobs: ReadonlyArray<BatchFileJob>,
  operation: BatchProgressEvent["operation"],
  ctx: ShellCommandContext
): Promise<void> {
  let completed = 0;
  const total = jobs.length;
  await runWithWorkerPool(
    jobs,
    BATCH_COPY_CONCURRENCY,
    async (job) => {
      const data = await ctx.session.vfs.readFile(job.srcPath, "binary", ctx.signal);
      await ctx.session.vfs.writeFile(job.dstPath, data, ctx.signal);
      completed++;
      ctx.session.reportProgress({
        operation,
        completed,
        total,
        currentPath: job.dstPath
      });
    },
    ctx.signal
  );
}

async function runBatchWriteJobs(
  jobs: ReadonlyArray<{ dstPath: string; content: string }>,
  operation: BatchProgressEvent["operation"],
  ctx: ShellCommandContext
): Promise<void> {
  let completed = 0;
  const total = jobs.length;
  await runWithWorkerPool(
    jobs,
    BATCH_COPY_CONCURRENCY,
    async (job) => {
      await ctx.session.vfs.writeFile(job.dstPath, job.content, ctx.signal);
      completed++;
      ctx.session.reportProgress({
        operation,
        completed,
        total,
        currentPath: job.dstPath
      });
    },
    ctx.signal
  );
}

async function executeCopyCommand(
  cmdName: "cp" | "scp",
  args: string[],
  ctx: ShellCommandContext
): Promise<number> {
  const parsed = parsePosixFlags(args, {
    "recursive|r": false,
    "dereference-recursive|R": false
  });

  if (parsed.errors.length > 0) {
    ctx.writeErr(`${cmdName}: ${parsed.errors.join("; ")}\n`);
    return 2;
  }

  if (parsed.operands.length < 2) {
    ctx.writeErr(`${cmdName}: missing destination file operand\n`);
    return 1;
  }

  const recursive = Boolean(parsed.flags.recursive);
  const derefRecursive = Boolean(parsed.flags["dereference-recursive"]);
  const allowDir = recursive || derefRecursive;
  const normalizeArg = (raw: string): string => (cmdName === "scp" ? normalizeScpTarget(raw) : raw);

  const srcs = parsed.operands.slice(0, -1);
  const rawDestArg = parsed.operands[parsed.operands.length - 1];
  const normalizedDestArg = normalizeArg(rawDestArg);
  const resolvedDest = resolvePath(ctx.session.cwd, normalizedDestArg, ctx.session.env.HOME);

  let destIsDir = rawDestArg.endsWith("/");
  try {
    const destStat = await ctx.session.vfs.stat(resolvedDest, ctx.signal);
    destIsDir = destStat.type === "directory";
  } catch {
    if (srcs.length > 1 || rawDestArg.endsWith("/")) {
      if (cmdName === "scp" || resolvedDest.startsWith("/local/")) {
        destIsDir = true;
      }
    }
  }

  if (srcs.length > 1 && !destIsDir) {
    ctx.writeErr(`${cmdName}: target '${rawDestArg}' is not a directory\n`);
    return 1;
  }

  const dirsToCreate = new Set<string>();
  const jobs: BatchFileJob[] = [];
  let exitCode = 0;

  const collectEntry = async (srcPath: string, dstPath: string, isRootArg: boolean): Promise<void> => {
    if (ctx.signal?.aborted) throw VFSError.eintr(srcPath);
    const st = derefRecursive
      ? await ctx.session.vfs.stat(srcPath, ctx.signal)
      : await ctx.session.vfs.lstat(srcPath, ctx.signal);

    if (st.type === "symlink") {
      if (!derefRecursive && !isRootArg) return;
      const targetStat = await ctx.session.vfs.stat(srcPath, ctx.signal);
      if (targetStat.type === "directory") {
        if (!allowDir) throw VFSError.eisdir(srcPath);
        dirsToCreate.add(dstPath);
        const entries = await ctx.session.vfs.readdir(srcPath, ctx.signal);
        for (const e of entries) {
          await collectEntry(joinPath(srcPath, e.name), joinPath(dstPath, e.name), false);
        }
        return;
      }
      dirsToCreate.add(dirname(dstPath));
      jobs.push({ srcPath, dstPath });
      return;
    }

    if (st.type === "directory") {
      if (!allowDir) throw VFSError.eisdir(srcPath);
      dirsToCreate.add(dstPath);
      const entries = await ctx.session.vfs.readdir(srcPath, ctx.signal);
      for (const e of entries) {
        await collectEntry(joinPath(srcPath, e.name), joinPath(dstPath, e.name), false);
      }
      return;
    }

    dirsToCreate.add(dirname(dstPath));
    jobs.push({ srcPath, dstPath });
  };

  for (const srcArg of srcs) {
    const resolvedSrc = resolvePath(ctx.session.cwd, normalizeArg(srcArg), ctx.session.env.HOME);
    const targetPath = destIsDir ? joinPath(resolvedDest, basename(resolvedSrc)) : resolvedDest;
    try {
      await collectEntry(resolvedSrc, targetPath, true);
    } catch (err) {
      ctx.writeErr(`${cmdName}: ${srcArg}: ${err instanceof Error ? err.message : String(err)}\n`);
      exitCode = 1;
    }
  }

  for (const dir of dirsToCreate) {
    if (dir === "/") continue;
    try {
      if (allowDir || dir.startsWith("/local")) {
        await ensureDirRecursive(ctx.session.vfs, dir, ctx.signal);
      }
    } catch (err) {
      ctx.writeErr(`${cmdName}: cannot create directory '${dir}': ${err instanceof Error ? err.message : String(err)}\n`);
      exitCode = 1;
    }
  }

  if (jobs.length > 0) {
    try {
      await runBatchFileJobs(jobs, cmdName, ctx);
    } catch (err) {
      if (ctx.signal?.aborted) throw err;
      ctx.writeErr(`${cmdName}: ${err instanceof Error ? err.message : String(err)}\n`);
      exitCode = 1;
    }
  }

  if (jobs.length > 0 && exitCode === 0) {
    ctx.writeOut(`[+] Copied ${jobs.length} file${jobs.length === 1 ? "" : "s"}.\n`);
  }
  return exitCode;
}

  map.set("cp", (args, ctx) => executeCopyCommand("cp", args, ctx));
  map.set("scp", (args, ctx) => executeCopyCommand("scp", args, ctx));

  const editHandler: ShellCommandHandler = async (args, ctx) => {
    const parsed = parsePosixFlags(args, { "yaml|y": false });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`edit: ${parsed.errors.join("; ")}\n`);
      return 2;
    }
    if (parsed.operands.length !== 1) {
      ctx.writeErr("edit: expected a single file operand\n");
      return 1;
    }
    if (!ctx.session.hasEditor) {
      ctx.writeErr("edit: interactive editor requires a terminal UI session\n");
      return 1;
    }

    const arg = parsed.operands[0];
    const resolved = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
    let initial = "";
    let isJsonNode = resolved.toLowerCase().endsWith(".json");

    try {
      const st = await ctx.session.vfs.stat(resolved, ctx.signal);
      if (isJsonModeTag(st.modeTag)) {
        isJsonNode = true;
      }
      const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
      initial = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
      if (!isJsonNode && tryParseJsonStructure(initial).ok) {
        isJsonNode = true;
      }
    } catch (err) {
      if (!(err instanceof VFSError && err.code === "ENOENT")) {
        ctx.writeErr(`edit: ${arg}: ${err instanceof Error ? err.message : String(err)}\n`);
        return 1;
      }
      try {
        const parentStat = await ctx.session.vfs.stat(dirname(resolved), ctx.signal);
        if (isJsonModeTag(parentStat.modeTag)) {
          isJsonNode = true;
        }
      } catch {
        // Ignore missing parent check
      }
    }

    const wantsYaml = Boolean(parsed.flags.yaml) && isJsonNode;
    let editorInitial = initial;
    if (wantsYaml && initial.trim() !== "") {
      try {
        editorInitial = convertJsonYaml(initial, "json", "yaml");
      } catch {
        editorInitial = initial;
      }
    }

    const updated = await ctx.session.editFile(resolved, editorInitial, ctx.signal, {
      initialFormat: wantsYaml ? "yaml" : isJsonNode ? "json" : "raw",
      canToggleYaml: isJsonNode,
      convertFormat: convertJsonYaml
    });
    if (updated === null) {
      ctx.writeOut("Edit cancelled.\n");
      return 0;
    }

    let contentToWrite = updated;
    if (isJsonNode && updated.trim() !== "" && !tryParseJsonStructure(updated).ok) {
      try {
        contentToWrite = convertJsonYaml(updated, "yaml", "json");
      } catch (err) {
        ctx.writeErr(
          `edit: ${arg}: invalid JSON/YAML: ${err instanceof Error ? err.message : String(err)}\n`
        );
        return 1;
      }
    }

    await ctx.session.vfs.writeFile(resolved, contentToWrite, ctx.signal);
    ctx.writeOut(`[+] Saved ${arg}\n`);
    return 0;
  };

  map.set("edit", editHandler);
  map.set("nano", editHandler);

  map.set("which", async (args, ctx) => {
    if (args.length === 0) {
      ctx.writeErr("which: missing command operand\n");
      return 1;
    }
    let exitCode = 0;
    for (const cmd of args) {
      if (ctx.session.hasCommand(cmd)) {
        ctx.writeOut(`/bin/${cmd}\n`);
      } else {
        ctx.writeErr(`which: no ${cmd} in (${ctx.session.env.PATH || "/bin"})\n`);
        exitCode = 1;
      }
    }
    return exitCode;
  });

  map.set("man", async (args, ctx) => {
    if (args.length !== 1) {
      ctx.writeErr("man: usage: man <command>\n");
      return 1;
    }
    const name = args[0];
    if (name in COMMAND_MANUALS) {
      ctx.writeOut(COMMAND_MANUALS[name]);
      return 0;
    }
    try {
      const content = await ctx.session.vfs.readFile(`/bin/${name}`, "utf-8", ctx.signal);
      ctx.writeOut(typeof content === "string" ? content : batchTextDecoder.decode(content));
      return 0;
    } catch {
      ctx.writeErr(`No manual entry for ${name}\n`);
      return 1;
    }
  });

  map.set("stat", async (args, ctx) => {
    if (args.length === 0) {
      ctx.writeErr("stat: missing operand\n");
      return 1;
    }
    let exitCode = 0;
    for (const arg of args) {
      const resolved = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
      try {
        const st = await ctx.session.vfs.lstat(resolved, ctx.signal);
        const lines: string[] = [
          `  Path: ${resolved}`,
          `  Type: ${st.type}${st.modeTag ? ` (${st.modeTag})` : ""}`
        ];
        if (st.entityId) lines.push(`    ID: ${st.entityId}`);
        if (st.owner) lines.push(` Owner: ${st.owner}`);
        if (st.metric) {
          lines.push(`Metric: ${st.metric.value}${st.metric.unit ?? ""}`);
        } else {
          lines.push(`  Size: ${st.size}B`);
        }
        lines.push(`Modify: ${st.mtime.toISOString()}`);
        if (st.target) lines.push(`Target: ${st.target}`);
        if (st.metadata) {
          for (const [k, v] of Object.entries(st.metadata)) {
            if (v === undefined || v === null) continue;
            const formatted = Array.isArray(v) ? v.join(", ") : String(v);
            lines.push(`  ${k}: ${formatted}`);
          }
        }
        ctx.writeOut(lines.join("\n") + "\n");
      } catch (err) {
        ctx.writeErr(`stat: ${arg}: ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }
    return exitCode;
  });

  map.set("tree", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "level|L=s": "",
      "dirs-only|d": false,
      "all|a": false
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`tree: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const dirsOnly = Boolean(parsed.flags["dirs-only"]);
    const showAll = Boolean(parsed.flags.all);
    const levelRaw = String(parsed.flags.level || "");
    let explicitDepth: number | null = null;
    if (levelRaw) {
      const n = Number.parseInt(levelRaw, 10);
      if (!Number.isFinite(n) || n < 1) {
        ctx.writeErr(`tree: invalid level '${levelRaw}'\n`);
        return 2;
      }
      explicitDepth = n;
    }

    const targets = parsed.operands.length > 0 ? parsed.operands : ["."];
    let dirCount = 0;
    let fileCount = 0;
    let exitCode = 0;

    for (const targetArg of targets) {
      const resolved = resolvePath(ctx.session.cwd, targetArg, ctx.session.env.HOME);
      const isBroadRoot =
        resolved === "/" ||
        resolved === "/home" ||
        /^\/home\/[^/]+$/.test(resolved) ||
        resolved === "/search";
      const maxDepth = explicitDepth ?? (isBroadRoot ? 2 : 3);

      try {
        const rootStat = await ctx.session.vfs.stat(resolved, ctx.signal);
        ctx.writeOut(`${colorizeName({ name: targetArg, type: rootStat.type }, ctx.useColor)}\n`);
        if (rootStat.type !== "directory") continue;

        const walkTree = async (dirPath: string, prefix: string, depth: number): Promise<void> => {
          if (ctx.signal?.aborted) throw VFSError.eintr(dirPath);
          if (depth >= maxDepth) return;
          const raw = await ctx.session.vfs.readdir(dirPath, ctx.signal);
          const entries = raw
            .filter((e) => (showAll || !e.name.startsWith(".")) && (!dirsOnly || e.type === "directory"))
            .sort((a, b) => a.name.localeCompare(b.name));

          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const isLast = i === entries.length - 1;
            const connector = isLast ? "└── " : "├── ";
            const nextPrefix = prefix + (isLast ? "    " : "│   ");
            const suffix = entry.type === "symlink" && entry.target ? ` -> ${entry.target}` : "";
            ctx.writeOut(`${prefix}${connector}${colorizeName(entry, ctx.useColor)}${suffix}\n`);

            if (entry.type === "directory") {
              dirCount++;
              await walkTree(joinPath(dirPath, entry.name), nextPrefix, depth + 1);
            } else {
              fileCount++;
            }
          }
        };

        await walkTree(resolved, "", 0);
      } catch (err) {
        ctx.writeErr(`tree: ${targetArg}: ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }

    ctx.writeOut(`\n${dirCount} director${dirCount === 1 ? "y" : "ies"}, ${fileCount} file${fileCount === 1 ? "" : "s"}\n`);
    return exitCode;
  });

  map.set("find", async (args, ctx) => {
    const startPaths: string[] = [];
    let maxDepth = 3;
    let namePattern: string | null = null;
    let ignoreCase = false;
    let typeFilter: "file" | "directory" | "symlink" | null = null;

    let i = 0;
    while (i < args.length && !args[i].startsWith("-")) {
      startPaths.push(args[i]);
      i++;
    }
    while (i < args.length) {
      const tok = args[i];
      if (tok === "-maxdepth" && i + 1 < args.length) {
        const n = Number.parseInt(args[++i], 10);
        if (!Number.isFinite(n) || n < 0) {
          ctx.writeErr(`find: invalid argument to -maxdepth: '${args[i]}'\n`);
          return 2;
        }
        maxDepth = n;
      } else if ((tok === "-name" || tok === "-iname") && i + 1 < args.length) {
        ignoreCase = tok === "-iname";
        namePattern = args[++i];
      } else if (tok === "-type" && i + 1 < args.length) {
        const t = args[++i];
        if (t === "f") typeFilter = "file";
        else if (t === "d") typeFilter = "directory";
        else if (t === "l") typeFilter = "symlink";
        else {
          ctx.writeErr(`find: unknown argument to -type: '${t}'\n`);
          return 2;
        }
      } else {
        ctx.writeErr(`find: unknown predicate '${tok}'\n`);
        return 2;
      }
      i++;
    }

    const roots = startPaths.length > 0 ? startPaths : ["."];
    let exitCode = 0;

    const matches = (entryName: string, entryType: VFSDirEntry["type"]): boolean => {
      if (typeFilter && entryType !== typeFilter) return false;
      if (namePattern) {
        if (ignoreCase) {
          return matchGlob(namePattern.toLowerCase(), [entryName.toLowerCase()]).length > 0;
        }
        return matchGlob(namePattern, [entryName]).length > 0;
      }
      return true;
    };

    for (const rootArg of roots) {
      const resolvedRoot = resolvePath(ctx.session.cwd, rootArg, ctx.session.env.HOME);
      try {
        const st = await ctx.session.vfs
          .stat(resolvedRoot, ctx.signal)
          .catch(() => ctx.session.vfs.lstat(resolvedRoot, ctx.signal));
        const rootBase = basename(resolvedRoot) || "/";
        if (matches(rootBase, st.type)) {
          ctx.writeOut(`${rootArg}\n`);
        }
        if (st.type === "directory" && maxDepth > 0) {
          const walkFind = async (absDir: string, displayPrefix: string, depth: number): Promise<void> => {
            if (ctx.signal?.aborted) throw VFSError.eintr(absDir);
            if (depth >= maxDepth) return;
            const children = await ctx.session.vfs.readdir(absDir, ctx.signal);
            children.sort((a, b) => a.name.localeCompare(b.name));
            for (const child of children) {
              const childDisplay =
                displayPrefix === "/" ? `/${child.name}` : displayPrefix === "." ? `./${child.name}` : `${displayPrefix}/${child.name}`;
              if (matches(child.name, child.type)) {
                ctx.writeOut(`${childDisplay}\n`);
              }
              if (child.type === "directory") {
                await walkFind(joinPath(absDir, child.name), childDisplay, depth + 1);
              }
            }
          };
          await walkFind(resolvedRoot, rootArg.replace(/\/+$/, "") || "/", 0);
        }
      } catch (err) {
        ctx.writeErr(`find: ${rootArg}: ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }

    return exitCode;
  });

  const headTailHandler = (isHead: boolean): ShellCommandHandler => async (args, ctx) => {
    const normalizedArgs = args.flatMap((a) => (/^-\d+$/.test(a) ? ["-n", a.slice(1)] : [a]));
    const parsed = parsePosixFlags(normalizedArgs, { "lines|n=s": "10" });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`${isHead ? "head" : "tail"}: ${parsed.errors.join("; ")}\n`);
      return 2;
    }
    const lineCount = Number.parseInt(String(parsed.flags.lines || "10"), 10);
    if (!Number.isFinite(lineCount) || lineCount < 0) {
      ctx.writeErr(`${isHead ? "head" : "tail"}: invalid line count\n`);
      return 2;
    }

    const sliceText = (text: string): string => {
      if (lineCount === 0) return "";
      const hasTrailing = text.endsWith("\n");
      const lines = text.split(/\r?\n/);
      if (hasTrailing && lines[lines.length - 1] === "") lines.pop();
      const picked = isHead ? lines.slice(0, lineCount) : lines.slice(-lineCount);
      if (picked.length === 0) return "";
      return picked.join("\n") + (hasTrailing || picked.length < lines.length ? "\n" : "");
    };

    const targets = parsed.operands.length > 0 ? parsed.operands : ["-"];
    let exitCode = 0;
    for (let idx = 0; idx < targets.length; idx++) {
      const target = targets[idx];
      if (targets.length > 1) {
        ctx.writeOut(`${idx > 0 ? "\n" : ""}==> ${target} <==\n`);
      }
      if (target === "-") {
        ctx.writeOut(sliceText(ctx.stdin));
        continue;
      }
      try {
        const resolved = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
        const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
        const str = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
        ctx.writeOut(sliceText(str));
      } catch (err) {
        ctx.writeErr(`${isHead ? "head" : "tail"}: ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }
    return exitCode;
  };

  map.set("head", headTailHandler(true));
  map.set("tail", headTailHandler(false));

  map.set("wc", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "lines|l": false,
      "words|w": false,
      "bytes|c": false
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`wc: ${parsed.errors.join("; ")}\n`);
      return 2;
    }
    const anyFlag = Boolean(parsed.flags.lines || parsed.flags.words || parsed.flags.bytes);
    const showL = !anyFlag || Boolean(parsed.flags.lines);
    const showW = !anyFlag || Boolean(parsed.flags.words);
    const showC = !anyFlag || Boolean(parsed.flags.bytes);

    const enc = new TextEncoder();
    const countText = (text: string) => ({
      lines: text.match(/\n/g)?.length ?? 0,
      words: text.trim() ? text.trim().split(/\s+/).length : 0,
      bytes: enc.encode(text).length
    });
    const formatCounts = (c: { lines: number; words: number; bytes: number }, label?: string): string => {
      const cols: string[] = [];
      if (showL) cols.push(String(c.lines).padStart(6, " "));
      if (showW) cols.push(String(c.words).padStart(6, " "));
      if (showC) cols.push(String(c.bytes).padStart(6, " "));
      return label ? `${cols.join(" ")} ${label}\n` : `${cols.join(" ").trimStart()}\n`;
    };

    if (parsed.operands.length === 0) {
      ctx.writeOut(formatCounts(countText(ctx.stdin)));
      return 0;
    }

    let total = { lines: 0, words: 0, bytes: 0 };
    let exitCode = 0;
    for (const arg of parsed.operands) {
      if (arg === "-") {
        const c = countText(ctx.stdin);
        total = { lines: total.lines + c.lines, words: total.words + c.words, bytes: total.bytes + c.bytes };
        ctx.writeOut(formatCounts(c, "-"));
        continue;
      }
      try {
        const resolved = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
        const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
        const str = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
        const c = countText(str);
        total = { lines: total.lines + c.lines, words: total.words + c.words, bytes: total.bytes + c.bytes };
        ctx.writeOut(formatCounts(c, arg));
      } catch (err) {
        ctx.writeErr(`wc: ${arg}: ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }
    if (parsed.operands.length > 1) {
      ctx.writeOut(formatCounts(total, "total"));
    }
    return exitCode;
  });

  map.set("diff", async (args, ctx) => {
    const parsed = parsePosixFlags(args, { "unified|u": false });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`diff: ${parsed.errors.join("; ")}\n`);
      return 2;
    }
    if (parsed.operands.length !== 2) {
      ctx.writeErr("diff: usage: diff [-u] <file1> <file2>\n");
      return 2;
    }
    const [aArg, bArg] = parsed.operands;
    try {
      const readStr = async (arg: string): Promise<string> => {
        if (arg === "-") return ctx.stdin;
        const resolved = resolvePath(ctx.session.cwd, arg, ctx.session.env.HOME);
        const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
        return typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
      };
      const [aText, bText] = await Promise.all([readStr(aArg), readStr(bArg)]);
      if (aText === bText) return 0;

      const splitLines = (s: string): string[] => {
        const lines = s.split(/\r?\n/);
        if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
        return lines;
      };
      const aLines = splitLines(aText);
      const bLines = splitLines(bText);

      // Compute Myers/DP LCS operations
      const m = aLines.length;
      const n = bLines.length;
      const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
      for (let r = m - 1; r >= 0; r--) {
        for (let c = n - 1; c >= 0; c--) {
          dp[r][c] = aLines[r] === bLines[c] ? dp[r + 1][c + 1] + 1 : Math.max(dp[r + 1][c], dp[r][c + 1]);
        }
      }
      const ops: Array<{ type: " " | "-" | "+"; line: string }> = [];
      let r = 0;
      let c = 0;
      while (r < m && c < n) {
        if (aLines[r] === bLines[c]) {
          ops.push({ type: " ", line: aLines[r] });
          r++;
          c++;
        } else if (dp[r + 1][c] >= dp[r][c + 1]) {
          ops.push({ type: "-", line: aLines[r] });
          r++;
        } else {
          ops.push({ type: "+", line: bLines[c] });
          c++;
        }
      }
      while (r < m) ops.push({ type: "-", line: aLines[r++] });
      while (c < n) ops.push({ type: "+", line: bLines[c++] });

      ctx.writeOut(`--- ${aArg}\n+++ ${bArg}\n`);
      ctx.writeOut(`@@ -1,${m} +1,${n} @@\n`);
      for (const op of ops) {
        const prefix = op.type;
        const rendered = `${prefix}${op.line}`;
        if (ctx.useColor && op.type === "-") ctx.writeOut(`\x1b[31m${rendered}\x1b[0m\n`);
        else if (ctx.useColor && op.type === "+") ctx.writeOut(`\x1b[32m${rendered}\x1b[0m\n`);
        else ctx.writeOut(`${rendered}\n`);
      }
      return 1;
    } catch (err) {
      ctx.writeErr(`diff: ${err instanceof Error ? err.message : String(err)}\n`);
      return 2;
    }
  });

  const hexdumpHandler: ShellCommandHandler = async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "canonical|C": false,
      "length|n=s": "",
      "skip|s=s": ""
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`hexdump: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const parseNum = (raw: string): number | null => {
      if (!raw) return null;
      const n = raw.startsWith("0x") || raw.startsWith("0X")
        ? Number.parseInt(raw.slice(2), 16)
        : Number.parseInt(raw, 10);
      return Number.isFinite(n) && n >= 0 ? n : Number.NaN;
    };

    const skipParsed = parseNum(String(parsed.flags.skip || ""));
    const lenParsed = parseNum(String(parsed.flags.length || ""));
    if (Number.isNaN(skipParsed) || Number.isNaN(lenParsed)) {
      ctx.writeErr("hexdump: invalid offset or length\n");
      return 2;
    }

    const skip = skipParsed ?? 0;
    const maxLen = lenParsed ?? Infinity;
    const targets = parsed.operands.length > 0 ? parsed.operands : ["-"];
    const chunks: Uint8Array[] = [];
    const enc = new TextEncoder();

    for (const target of targets) {
      if (target === "-") {
        chunks.push(enc.encode(ctx.stdin));
        continue;
      }
      try {
        const resolved = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
        const raw = await ctx.session.vfs.readFile(resolved, "binary", ctx.signal);
        chunks.push(typeof raw === "string" ? enc.encode(raw) : raw);
      } catch (err) {
        ctx.writeErr(`hexdump: ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
        return 1;
      }
    }

    const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
    const combined = new Uint8Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
      combined.set(c, offset);
      offset += c.byteLength;
    }

    const start = Math.min(skip, combined.byteLength);
    const end = maxLen === Infinity ? combined.byteLength : Math.min(combined.byteLength, start + maxLen);

    for (let pos = start; pos < end; pos += 16) {
      const rowEnd = Math.min(pos + 16, end);
      const addr = pos.toString(16).padStart(8, "0");
      const hexLeft: string[] = [];
      const hexRight: string[] = [];
      let ascii = "";

      for (let j = 0; j < 16; j++) {
        const idx = pos + j;
        if (idx < rowEnd) {
          const byte = combined[idx];
          const hex = byte.toString(16).padStart(2, "0");
          if (j < 8) hexLeft.push(hex);
          else hexRight.push(hex);
          ascii += byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ".";
        } else {
          if (j < 8) hexLeft.push("  ");
          else hexRight.push("  ");
        }
      }

      ctx.writeOut(`${addr}  ${hexLeft.join(" ")}  ${hexRight.join(" ")}  |${ascii}|\n`);
    }

    ctx.writeOut(`${end.toString(16).padStart(8, "0")}\n`);
    return 0;
  };

  map.set("hexdump", hexdumpHandler);
  map.set("hd", hexdumpHandler);

  const createPagerHandler =
    (cmdName: "more" | "less"): ShellCommandHandler =>
    async (args, ctx) => {
      const parsed = parsePosixFlags(args, { "yaml|y": false });
      if (parsed.errors.length > 0) {
        ctx.writeErr(`${cmdName}: ${parsed.errors.join("; ")}\n`);
        return 2;
      }

      const targets = parsed.operands.length > 0 ? parsed.operands : ["-"];
      let fullText = "";

      for (const target of targets) {
        if (target === "-") {
          fullText += ctx.stdin;
          continue;
        }
        try {
          const resolved = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
          const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
          fullText += typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
        } catch (err) {
          ctx.writeErr(`${cmdName}: ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
          return 1;
        }
      }

      const canToggleYaml = tryParseJsonStructure(fullText).ok;
      let viewMode: "json" | "yaml" = canToggleYaml && Boolean(parsed.flags.yaml) ? "yaml" : "json";

      const renderModeText = (): string => {
        if (!canToggleYaml || viewMode === "json") return fullText;
        try {
          return convertJsonYaml(fullText, "json", "yaml");
        } catch {
          return fullText;
        }
      };

      if (ctx.isPiped || !ctx.session.canPage) {
        ctx.writeOut(renderModeText());
        return 0;
      }

      const splitRendered = (rendered: string): { lines: string[]; endedWithNewline: boolean } => {
        const lines = rendered.split(/\r?\n/);
        const endedWithNewline = rendered.endsWith("\n");
        if (endedWithNewline && lines[lines.length - 1] === "") {
          lines.pop();
        }
        return { lines, endedWithNewline };
      };

      let { lines, endedWithNewline } = splitRendered(renderModeText());
      const pageSize = Math.max(5, ctx.rows - 2);
      const labelTitle = cmdName === "less" ? "Less" : "More";
      let idx = 0;
      let remainingBudget = pageSize;
      let lastShownCount = 0;

      while (idx < lines.length || (cmdName === "less" && canToggleYaml && lines.length > 0)) {
        if (idx < lines.length) {
          const end = Math.min(lines.length, idx + remainingBudget);
          const slice = lines.slice(idx, end);
          lastShownCount = slice.length;
          ctx.writeOut(slice.join("\n") + (end < lines.length || endedWithNewline ? "\n" : ""));
          idx = end;
        } else {
          lastShownCount = 0;
        }

        const atEnd = idx >= lines.length;
        if (atEnd && !(cmdName === "less" && canToggleYaml)) {
          break;
        }

        const modeLabel = canToggleYaml ? ` [${viewMode.toUpperCase()}]` : "";
        const toggleHint = canToggleYaml
          ? `/y=${viewMode === "json" ? "YAML" : "JSON"}`
          : "";
        const promptLabel = atEnd
          ? `-- ${labelTitle}${modeLabel} (END) -- [b${toggleHint}/q]`
          : `-- ${labelTitle}${modeLabel} (${Math.round((idx / Math.max(1, lines.length)) * 100)}%) -- [Space/Enter/b${toggleHint}/q]`;

        const action = await ctx.session.pageStep(promptLabel, ctx.signal);
        if (action === "quit" || action === null) break;
        if (action === "toggle-yaml" && canToggleYaml) {
          viewMode = viewMode === "json" ? "yaml" : "json";
          ({ lines, endedWithNewline } = splitRendered(renderModeText()));
          if (!ctx.session.clearScreen()) {
            ctx.writeOut(`\n--- [${viewMode.toUpperCase()}] ---\n`);
          }
          idx = 0;
          remainingBudget = pageSize;
          continue;
        }
        if (atEnd && (action === "page" || action === "line")) {
          break;
        }
        if (action === "line") {
          remainingBudget = 1;
        } else if (action === "back") {
          idx = Math.max(0, idx - lastShownCount - pageSize);
          remainingBudget = pageSize;
        } else {
          remainingBudget = pageSize;
        }
      }

      return 0;
    };

  map.set("more", createPagerHandler("more"));
  map.set("less", createPagerHandler("less"));

  map.set("json", async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "raw|r": false,
      "compact|c": false
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`json: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const rawMode = Boolean(parsed.flags.raw);
    const compact = Boolean(parsed.flags.compact);

    let pathQuery = ".";
    let fileArgs = [...parsed.operands];
    if (fileArgs.length > 0 && fileArgs[0].startsWith(".")) {
      pathQuery = fileArgs[0];
      fileArgs = fileArgs.slice(1);
    }
    const targets = fileArgs.length > 0 ? fileArgs : ["-"];

    let exitCode = 0;
    for (const target of targets) {
      let text: string;
      if (target === "-") {
        text = ctx.stdin;
      } else {
        try {
          const resolved = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
          const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
          text = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
        } catch (err) {
          ctx.writeErr(`json: ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
          exitCode = 1;
          continue;
        }
      }

      try {
        const root = JSON.parse(text);
        const val = evaluateJsonPath(root, pathQuery);
        if (rawMode && (typeof val !== "object" || val === null)) {
          const outStr = val === null ? "null" : String(val);
          ctx.writeOut(outStr.endsWith("\n") ? outStr : `${outStr}\n`);
        } else {
          ctx.writeOut((compact ? JSON.stringify(val) : JSON.stringify(val, null, 2)) + "\n");
        }
      } catch (err) {
        ctx.writeErr(
          `json: ${target}: ${err instanceof Error ? err.message : String(err)}\n`
        );
        exitCode = 1;
      }
    }

    return exitCode;
  });

  map.set("yaml", async (args, ctx) => {
    const parsed = parsePosixFlags(args, { "json|j": false });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`yaml: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const toJson = Boolean(parsed.flags.json);
    const targets = parsed.operands.length > 0 ? parsed.operands : ["-"];
    let exitCode = 0;

    for (const target of targets) {
      let text: string;
      if (target === "-") {
        text = ctx.stdin;
      } else {
        try {
          const resolved = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
          const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
          text = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
        } catch (err) {
          ctx.writeErr(`yaml: ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
          exitCode = 1;
          continue;
        }
      }

      try {
        if (toJson) {
          ctx.writeOut(convertJsonYaml(text, "yaml", "json"));
        } else {
          const obj = tryParseJsonStructure(text).ok
            ? JSON.parse(text)
            : getYamlEngine().load(text);
          ctx.writeOut(getYamlEngine().dump(obj, { lineWidth: 100, noRefs: true }));
        }
      } catch (err) {
        ctx.writeErr(
          `yaml: ${target}: ${err instanceof Error ? err.message : String(err)}\n`
        );
        exitCode = 1;
      }
    }

    return exitCode;
  });

  map.set("alias", async (args, ctx) => {
    if (args.length === 0) {
      const entries = Array.from(ctx.session.aliases.entries()).sort(([a], [b]) => a.localeCompare(b));
      for (const [k, v] of entries) {
        ctx.writeOut(`alias ${k}='${v}'\n`);
      }
      return 0;
    }

    let exitCode = 0;
    for (const arg of args) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        const name = arg.slice(0, eq).trim();
        const val = arg.slice(eq + 1);
        if (!name || /[\s/]/.test(name)) {
          ctx.writeErr(`alias: '${name}': invalid alias name\n`);
          exitCode = 1;
          continue;
        }
        ctx.session.aliases.set(name, val);
      } else {
        const existing = ctx.session.aliases.get(arg);
        if (existing === undefined) {
          ctx.writeErr(`alias: ${arg}: not found\n`);
          exitCode = 1;
        } else {
          ctx.writeOut(`alias ${arg}='${existing}'\n`);
        }
      }
    }
    return exitCode;
  });

  map.set("unalias", async (args, ctx) => {
    const parsed = parsePosixFlags(args, { "all|a": false });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`unalias: ${parsed.errors.join("; ")}\n`);
      return 2;
    }
    if (parsed.flags.all) {
      ctx.session.aliases.clear();
      return 0;
    }
    if (parsed.operands.length === 0) {
      ctx.writeErr("unalias: usage: unalias [-a] name...\n");
      return 2;
    }
    let exitCode = 0;
    for (const name of parsed.operands) {
      if (!ctx.session.aliases.delete(name)) {
        ctx.writeErr(`unalias: ${name}: not found\n`);
        exitCode = 1;
      }
    }
    return exitCode;
  });

  const sourceHandler: ShellCommandHandler = async (args, ctx) => {
    if (args.length < 1) {
      ctx.writeErr("source: filename argument required\n");
      return 2;
    }
    try {
      const res = await ctx.session.sourceFile(args[0], ctx.signal);
      if (res.stdout) ctx.writeOut(res.stdout);
      if (res.stderr) ctx.writeErr(res.stderr);
      return res.exitCode;
    } catch (err) {
      ctx.writeErr(`source: ${args[0]}: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  };

  map.set("source", sourceHandler);
  map.set(".", sourceHandler);

  map.set("help", async (_args, ctx) => {
    const lines = [
      "Schemanix VFS Scopes:",
      "  /bin                     Builtin command executables & manuals",
      "  /etc                     Persistent defaults (/etc/bashrc, /etc/motd)",
      "  /home/<user> (~)         User adventures, scenarios, creators, and ~/.bashrc",
      "  /local                   Host disk (CLI) or browser filesystem staging",
      "  /search                  Global public scenario catalog (popular, trending, query)",
      "",
      "Navigation & Listing:",
      "  pwd                      Print current working directory",
      "  cd [-o] [dir|-|~|~u]   Change directory (-o jumps to owner's /home/<creator>)",
      "  ls [-la1hitSrTvNUd] [-O c] List entries (-U array order, -N literal, -s/-w)",
      "  tree [-L n] [-da] [p...] Render directory tree",
      "  find [p...] [-name|-type] Search files and directories",
      "  stat <path...>           Inspect full node metadata and metrics",
      "  which <cmd...>           Locate commands in $PATH (/bin)",
      "  man <cmd>                Show manual page for a command",
      "",
      "Inspect, Pipeline & Paging:",
      "  cat [-n] [file...]       Print file contents or stdin",
      "  json [-rc] [.path] [f]   Pretty-print or query JSON (-r raw scalar)",
      "  yaml [-j] [file...]      Convert JSON <-> YAML (-j outputs JSON)",
      "  head / tail [-n N] [f]   Print first or last N lines",
      "  grep [-inrRvlc] pat [p]  Search text patterns",
      "  wc [-lwc] [file...]      Count lines, words, and bytes",
      "  diff [-u] <a...> <b>     Show line-by-line unified diff",
      "  hexdump / hd [-Cns] [f]  Canonical hex + ASCII dump (binary-safe)",
      "  more / less [-y] [f...]  Paginate output (Space/Enter/b/y=YAML/q)",
      "",
      "Edit, Aliases & Archives:",
      "  touch / mkdir [-p] / rmdir / cp [-rR] / scp [-rR] / mv / rm [-fi] / edit [-y] / nano [-y]",
      "  alias / unalias / source / export / import / echo / env / history / clear / help"
    ];
    ctx.writeOut(lines.join("\n") + "\n");
    return 0;
  });

  return map;
}
