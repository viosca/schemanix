import { resolvePath } from "@schemanix/core";
import { parsePosixFlags } from "./index.js";
import type { ShellCommandHandler } from "./session.js";
import { BATCH_COPY_CONCURRENCY, batchTextDecoder, runWithWorkerPool } from "./utils.js";

type PathToken =
  | { kind: "key"; value: string }
  | { kind: "index"; value: number }
  | { kind: "iter" };

interface JsonStreamResult {
  __jsonStream: true;
  items: unknown[];
}

function isJsonStream(value: unknown): value is JsonStreamResult {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as { __jsonStream?: unknown }).__jsonStream === true &&
      Array.isArray((value as { items?: unknown }).items)
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Tokenizes a JSON path expression supporting keys, integer/negative array indices, and `[]` iteration.
 */
export function tokenizeJsonQueryPath(query: string): PathToken[] {
  const trimmed = query.trim();
  if (!trimmed || trimmed === ".") return [];
  const src = trimmed.startsWith(".") ? trimmed.slice(1) : trimmed;
  const tokens: PathToken[] = [];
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
      if (inner === "") {
        tokens.push({ kind: "iter" });
      } else if (
        (inner.startsWith('"') && inner.endsWith('"')) ||
        (inner.startsWith("'") && inner.endsWith("'"))
      ) {
        tokens.push({ kind: "key", value: inner.slice(1, -1) });
      } else if (/^-?(?:0|[1-9]\d*)$/.test(inner)) {
        tokens.push({ kind: "index", value: Number(inner) });
      } else {
        tokens.push({ kind: "key", value: inner });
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
      if (/^-?(?:0|[1-9]\d*)$/.test(seg)) {
        tokens.push({ kind: "index", value: Number(seg) });
      } else {
        tokens.push({ kind: "key", value: seg });
      }
    }
    i = end;
  }

  return tokens;
}

function splitTopLevelPipes(query: string): string[] {
  const stages: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < query.length; i++) {
    const ch = query[i];
    if (quote) {
      if (ch === "\\" && i + 1 < query.length) {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "(") {
      parenDepth++;
    } else if (ch === ")" && parenDepth > 0) {
      parenDepth--;
    } else if (ch === "[") {
      bracketDepth++;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
    } else if (ch === "|" && parenDepth === 0 && bracketDepth === 0) {
      stages.push(query.slice(start, i).trim());
      start = i + 1;
    }
  }
  stages.push(query.slice(start).trim());
  return stages.filter(Boolean);
}

function stepPathToken(item: unknown, tok: PathToken): { stream: boolean; values: unknown[] } {
  if (tok.kind === "iter") {
    if (Array.isArray(item)) return { stream: true, values: item };
    if (isPlainRecord(item)) return { stream: true, values: Object.values(item) };
    return { stream: true, values: [] };
  }
  if (item === null || item === undefined) {
    return { stream: false, values: [null] };
  }
  if (Array.isArray(item)) {
    if (tok.kind === "index") {
      const idx = tok.value < 0 ? item.length + tok.value : tok.value;
      return { stream: false, values: [idx >= 0 && idx < item.length ? item[idx] : null] };
    }
    return { stream: false, values: [null] };
  }
  if (typeof item === "object") {
    const key = String(tok.value);
    const val = Object.prototype.hasOwnProperty.call(item, key)
      ? (item as Record<string, unknown>)[key]
      : null;
    return { stream: false, values: [val] };
  }
  return { stream: false, values: [null] };
}

function evaluateSinglePath(item: unknown, pathExpr: string): { isStream: boolean; values: unknown[] } {
  const tokens = tokenizeJsonQueryPath(pathExpr);
  let currentValues: unknown[] = [item];
  let isStream = false;

  for (const tok of tokens) {
    const nextValues: unknown[] = [];
    for (const val of currentValues) {
      const step = stepPathToken(val, tok);
      if (step.stream) isStream = true;
      nextValues.push(...step.values);
    }
    currentValues = nextValues;
  }

  return { isStream, values: currentValues };
}

function isTruthyJson(val: unknown): boolean {
  if (val === null || val === undefined || val === false || val === 0 || val === "") {
    return false;
  }
  return true;
}

function findTopLevelOperator(expr: string, ops: string[]): { index: number; op: string } | null {
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (quote) {
      if (ch === "\\" && i + 1 < expr.length) i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "(") parenDepth++;
    else if (ch === ")" && parenDepth > 0) parenDepth--;
    else if (ch === "[") bracketDepth++;
    else if (ch === "]" && bracketDepth > 0) bracketDepth--;
    else if (parenDepth === 0 && bracketDepth === 0) {
      for (const op of ops) {
        if (!expr.startsWith(op, i)) continue;
        if (op === "and" || op === "or") {
          const prev = i > 0 ? expr[i - 1] : " ";
          const next = i + op.length < expr.length ? expr[i + op.length] : " ";
          if (!/\s|\)/.test(prev) || !/\s|\(/.test(next)) continue;
        }
        return { index: i, op };
      }
    }
  }
  return null;
}

function hasMatchingOuterParens(expr: string): boolean {
  if (!expr.startsWith("(") || !expr.endsWith(")")) return false;
  let depth = 0;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (quote) {
      if (ch === "\\" && i + 1 < expr.length) i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0 && i < expr.length - 1) return false;
    }
  }
  return depth === 0;
}

function evalOperandTerm(item: unknown, rawTerm: string): unknown {
  const term = rawTerm.trim();
  if (
    (term.startsWith('"') && term.endsWith('"')) ||
    (term.startsWith("'") && term.endsWith("'"))
  ) {
    if (term.startsWith('"')) {
      try {
        return JSON.parse(term);
      } catch {
        return term.slice(1, -1);
      }
    }
    return term.slice(1, -1);
  }
  if (term === "true") return true;
  if (term === "false") return false;
  if (term === "null") return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(term)) {
    return Number(term);
  }
  if (term.startsWith(".")) {
    const res = evaluateSinglePath(item, term);
    return res.isStream ? res.values : res.values[0];
  }
  return term;
}

function evalSelectPredicate(item: unknown, rawExpr: string): boolean {
  let expr = rawExpr.trim();
  while (hasMatchingOuterParens(expr)) {
    expr = expr.slice(1, -1).trim();
  }
  if (!expr) return true;

  const orMatch = findTopLevelOperator(expr, ["||", "or"]);
  if (orMatch) {
    return (
      evalSelectPredicate(item, expr.slice(0, orMatch.index)) ||
      evalSelectPredicate(item, expr.slice(orMatch.index + orMatch.op.length))
    );
  }

  const andMatch = findTopLevelOperator(expr, ["&&", "and"]);
  if (andMatch) {
    return (
      evalSelectPredicate(item, expr.slice(0, andMatch.index)) &&
      evalSelectPredicate(item, expr.slice(andMatch.index + andMatch.op.length))
    );
  }

  if (expr.startsWith("!")) {
    return !evalSelectPredicate(item, expr.slice(1));
  }
  if (/^not(?:\s+|\()/i.test(expr)) {
    return !evalSelectPredicate(item, expr.replace(/^not\s*/i, ""));
  }

  // Support `.field | contains("sub")` or `contains("sub")`
  const pipeContains = expr.match(/^(.+?)\|\s*contains\((.+)\)$/);
  if (pipeContains) {
    const targetVal = evalOperandTerm(item, pipeContains[1]);
    const needle = evalOperandTerm(item, pipeContains[2]);
    if (Array.isArray(targetVal)) {
      return targetVal.includes(needle);
    }
    return String(targetVal ?? "").includes(String(needle ?? ""));
  }
  const directContains = expr.match(/^contains\((.+)\)$/);
  if (directContains) {
    const needle = evalOperandTerm(item, directContains[1]);
    if (Array.isArray(item)) return item.includes(needle);
    return String(item ?? "").includes(String(needle ?? ""));
  }

  const cmpMatch = findTopLevelOperator(expr, ["==", "!=", ">=", "<=", "=~", ">", "<", "~", "="]);
  if (cmpMatch) {
    const lhs = evalOperandTerm(item, expr.slice(0, cmpMatch.index));
    const rhsRaw = expr.slice(cmpMatch.index + cmpMatch.op.length).trim();
    const rhs = evalOperandTerm(item, rhsRaw);
    const op = cmpMatch.op;

    if (op === "==" || op === "=") return lhs === rhs;
    if (op === "!=") return lhs !== rhs;
    if (op === ">") return Number(lhs) > Number(rhs);
    if (op === ">=") return Number(lhs) >= Number(rhs);
    if (op === "<") return Number(lhs) < Number(rhs);
    if (op === "<=") return Number(lhs) <= Number(rhs);
    if (op === "~" || op === "=~") {
      const rhsStr = String(rhs ?? "");
      if (op === "=~") {
        const regex = new RegExp(rhsStr);
        return regex.test(String(lhs ?? ""));
      }
      if (Array.isArray(lhs)) {
        return lhs.some((v) => String(v).toLowerCase().includes(rhsStr.toLowerCase()));
      }
      return String(lhs ?? "").toLowerCase().includes(rhsStr.toLowerCase());
    }
  }

  return isTruthyJson(evalOperandTerm(item, expr));
}

function evaluateStage(
  inputItems: unknown[],
  inStreamMode: boolean,
  stage: string
): { items: unknown[]; isStream: boolean } {
  const trimmed = stage.trim();
  if (!trimmed || trimmed === ".") {
    return { items: inputItems, isStream: inStreamMode };
  }

  if (trimmed === "keys") {
    const out = inputItems.map((item) =>
      Array.isArray(item)
        ? item.map((_, idx) => idx)
        : isPlainRecord(item)
          ? Object.keys(item)
          : []
    );
    return { items: out, isStream: inStreamMode };
  }

  if (trimmed === "length") {
    const out = inputItems.map((item) => {
      if (typeof item === "string" || Array.isArray(item)) return item.length;
      if (isPlainRecord(item)) return Object.keys(item).length;
      if (item === null || item === undefined) return 0;
      return 1;
    });
    return { items: out, isStream: inStreamMode };
  }

  const selectMatch = trimmed.match(/^select\s*\(([\s\S]*)\)$/);
  if (selectMatch) {
    const pred = selectMatch[1];
    const matched: unknown[] = [];
    for (const item of inputItems) {
      if (!inStreamMode && Array.isArray(item)) {
        for (const el of item) {
          if (evalSelectPredicate(el, pred)) {
            matched.push(el);
          }
        }
      } else if (evalSelectPredicate(item, pred)) {
        matched.push(item);
      }
    }
    return { items: matched, isStream: true };
  }

  const mapMatch = trimmed.match(/^map\s*\(([\s\S]*)\)$/);
  if (mapMatch) {
    const innerQuery = mapMatch[1].trim();
    const out = inputItems.map((item) => {
      if (Array.isArray(item)) {
        return item.map((el) => evaluateJsonPath(el, innerQuery));
      }
      return evaluateJsonPath(item, innerQuery);
    });
    return { items: out, isStream: inStreamMode };
  }

  if (!trimmed.startsWith(".")) {
    throw new Error(`Unsupported JSON query stage: '${trimmed}'`);
  }

  const out: unknown[] = [];
  let producedStream = inStreamMode;
  for (const item of inputItems) {
    const res = evaluateSinglePath(item, trimmed);
    if (res.isStream) producedStream = true;
    out.push(...res.values);
  }
  return { items: out, isStream: producedStream };
}

/**
 * Evaluates a JSON query pipeline supporting paths, `.[]` projection, and `select(...)` filters.
 * Returns either a single value or a `JsonStreamResult` (for projections/filters).
 */
export function evaluateJsonQuery(root: unknown, query: string): unknown {
  const stages = splitTopLevelPipes(query);
  if (stages.length === 0) return root;

  let currentItems: unknown[] = [root];
  let isStream = false;

  for (const stage of stages) {
    const next = evaluateStage(currentItems, isStream, stage);
    currentItems = next.items;
    isStream = next.isStream;
  }

  if (isStream) {
    return { __jsonStream: true, items: currentItems } satisfies JsonStreamResult;
  }
  return currentItems.length > 0 ? currentItems[0] : null;
}

/**
 * Evaluates a JSON query returning plain JS values (unwrapping stream arrays).
 */
export function evaluateJsonPath(root: unknown, query: string): unknown {
  const res = evaluateJsonQuery(root, query);
  return isJsonStream(res) ? res.items : res;
}

function coerceSetFieldValue(rawVal: string, existingVal: unknown, hasExisting: boolean, pathExpr: string): unknown {
  const trimmed = rawVal.trim();
  if (hasExisting && typeof existingVal === "boolean") {
    if (/^(true|1)$/i.test(trimmed)) return true;
    if (/^(false|0)$/i.test(trimmed)) return false;
    throw new Error(`Expected boolean ('true'/'false') for '${pathExpr}'`);
  }
  if (hasExisting && typeof existingVal === "number") {
    if (trimmed !== "" && Number.isFinite(Number(trimmed))) {
      return Number(trimmed);
    }
    throw new Error(`Expected finite number for '${pathExpr}'`);
  }
  if (hasExisting && typeof existingVal === "string") {
    return rawVal;
  }
  if (hasExisting && existingVal !== null && typeof existingVal === "object") {
    return JSON.parse(rawVal);
  }

  // New key or previously null leaf
  if (/^true$/i.test(trimmed)) return true;
  if (/^false$/i.test(trimmed)) return false;
  if (trimmed === "null") return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Fall back to raw string
    }
  }
  return rawVal;
}

/**
 * Applies `.path=value` mutation in memory onto a parsed JSON root, preserving existing scalar types.
 */
export function applyJsonSetExpression(root: unknown, setExpr: string): unknown {
  const eqIdx = setExpr.indexOf("=");
  if (eqIdx <= 0) {
    throw new Error(`Invalid --set expression '${setExpr}' (expected .path=value)`);
  }
  const pathExpr = setExpr.slice(0, eqIdx).trim();
  const rawVal = setExpr.slice(eqIdx + 1);
  if (!pathExpr.startsWith(".")) {
    throw new Error(`Invalid JSON path '${pathExpr}' in --set (must start with '.')`);
  }

  const tokens = tokenizeJsonQueryPath(pathExpr);
  if (tokens.length === 0) {
    return coerceSetFieldValue(rawVal, root, true, pathExpr);
  }
  const concreteTokens: Array<{ kind: "key"; value: string } | { kind: "index"; value: number }> = [];
  for (const t of tokens) {
    if (t.kind === "iter") {
      throw new Error(`Wildcard '[]' cannot be used as target of --set '${pathExpr}'`);
    }
    concreteTokens.push(t);
  }

  let cur: unknown = root;
  for (let i = 0; i < concreteTokens.length - 1; i++) {
    const tok = concreteTokens[i];
    const nextTok = concreteTokens[i + 1];
    if (Array.isArray(cur)) {
      if (tok.kind !== "index") {
        throw new Error(`Cannot index array with key '${String(tok.value)}' in '${pathExpr}'`);
      }
      const idx = tok.value < 0 ? cur.length + tok.value : tok.value;
      if (idx < 0 || idx >= cur.length) {
        throw new Error(`Array index ${tok.value} out of bounds in '${pathExpr}'`);
      }
      if (cur[idx] === null || typeof cur[idx] !== "object") {
        throw new Error(`Cannot traverse through primitive at index ${idx} in '${pathExpr}'`);
      }
      cur = cur[idx];
    } else if (isPlainRecord(cur)) {
      const key = String(tok.value);
      if (!Object.prototype.hasOwnProperty.call(cur, key) || cur[key] === undefined) {
        cur[key] = nextTok.kind === "index" ? [] : {};
      } else if (cur[key] === null || typeof cur[key] !== "object") {
        throw new Error(`Cannot traverse through primitive at '${key}' in '${pathExpr}'`);
      }
      cur = cur[key];
    } else {
      throw new Error(`Cannot traverse through non-container in '${pathExpr}'`);
    }
  }

  const leaf = concreteTokens[concreteTokens.length - 1];
  if (Array.isArray(cur)) {
    if (leaf.kind !== "index") {
      throw new Error(`Invalid array index '${String(leaf.value)}' in '${pathExpr}'`);
    }
    const idx = leaf.value < 0 ? cur.length + leaf.value : leaf.value;
    if (idx < 0 || idx > cur.length) {
      throw new Error(`Array index ${leaf.value} out of bounds in '${pathExpr}'`);
    }
    const hasExisting = idx < cur.length;
    cur[idx] = coerceSetFieldValue(rawVal, hasExisting ? cur[idx] : undefined, hasExisting, pathExpr);
    return root;
  }

  if (isPlainRecord(cur)) {
    const key = String(leaf.value);
    const hasExisting = Object.prototype.hasOwnProperty.call(cur, key);
    cur[key] = coerceSetFieldValue(rawVal, hasExisting ? cur[key] : undefined, hasExisting, pathExpr);
    return root;
  }

  throw new Error(`Target parent in '${pathExpr}' is not an object or array`);
}

/**
 * Recursively merges `patch` object fields into `target` object, returning a new object.
 */
export function deepMergeJsonObject(
  target: Record<string, unknown>,
  patch: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [k, patchVal] of Object.entries(patch)) {
    const existing = out[k];
    if (isPlainRecord(existing) && isPlainRecord(patchVal)) {
      out[k] = deepMergeJsonObject(existing, patchVal);
    } else {
      out[k] = patchVal;
    }
  }
  return out;
}

export function isJsonQueryOperand(arg: string, totalArgs: number, stdinNonEmpty: boolean): boolean {
  if (arg === "." || arg === ".." || arg.startsWith("./") || arg.startsWith("../") || arg.startsWith("/")) {
    return arg === "." && totalArgs === 1 && stdinNonEmpty;
  }
  if (/^\.(?:[A-Za-z0-9_[\]*])/.test(arg)) return true;
  if (/^(?:select|map)\s*\(/.test(arg)) return true;
  if (arg === "keys" || arg === "length") return totalArgs > 1 || stdinNonEmpty;
  if (arg.includes("|") && (arg.trim().startsWith(".") || /select\s*\(/.test(arg))) return true;
  return false;
}

function tryParseInlineJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (isPlainRecord(parsed)) return parsed;
  } catch {
    // Not a JSON object literal
  }
  return null;
}

export function createJsonHandler(): ShellCommandHandler {
  return async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "raw|r": false,
      "compact|c": false,
      "in-place|i": false,
      set: {
        type: "string",
        short: "s",
        aliases: ["set"],
        accumulate: "array",
        default: []
      }
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`json: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const rawMode = Boolean(parsed.flags.raw);
    const compact = Boolean(parsed.flags.compact);
    const inPlace = Boolean(parsed.flags["in-place"]);
    const setExprs = Array.isArray(parsed.flags.set)
      ? (parsed.flags.set as string[])
      : parsed.flags.set
        ? [String(parsed.flags.set)]
        : [];

    let pathQuery = ".";
    let fileArgs = [...parsed.operands];

    if (setExprs.length === 0 && fileArgs.length > 0) {
      if (isJsonQueryOperand(fileArgs[0], fileArgs.length, ctx.stdin.trim().length > 0)) {
        pathQuery = fileArgs[0];
        fileArgs = fileArgs.slice(1);
      }
    }

    if (inPlace && (fileArgs.length === 0 || fileArgs.includes("-"))) {
      ctx.writeErr("json: -i requires one or more file operands (cannot edit stdin)\n");
      return 2;
    }

    const targets = fileArgs.length > 0 ? fileArgs : ["-"];
    let exitCode = 0;

    const processTarget = async (target: string): Promise<void> => {
      let text: string;
      let resolvedPath = "";
      if (target === "-") {
        text = ctx.stdin;
      } else {
        resolvedPath = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
        const raw = await ctx.session.vfs.readFile(resolvedPath, "utf-8", ctx.signal);
        text = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
      }

      let root = JSON.parse(text);
      if (setExprs.length > 0) {
        for (const expr of setExprs) {
          root = applyJsonSetExpression(root, expr);
        }
        const outJson = (compact ? JSON.stringify(root) : JSON.stringify(root, null, 2)) + "\n";
        if (inPlace) {
          await ctx.session.vfs.writeFile(resolvedPath, outJson, ctx.signal);
        } else {
          ctx.writeOut(outJson);
        }
        return;
      }

      const result = evaluateJsonQuery(root, pathQuery);
      if (isJsonStream(result)) {
        if (rawMode) {
          for (const item of result.items) {
            if (typeof item !== "object" || item === null) {
              const s = item === null ? "null" : String(item);
              ctx.writeOut(s.endsWith("\n") ? s : `${s}\n`);
            } else {
              ctx.writeOut(JSON.stringify(item) + "\n");
            }
          }
        } else {
          ctx.writeOut((compact ? JSON.stringify(result.items) : JSON.stringify(result.items, null, 2)) + "\n");
        }
        return;
      }

      if (rawMode && (typeof result !== "object" || result === null)) {
        const outStr = result === null ? "null" : String(result);
        ctx.writeOut(outStr.endsWith("\n") ? outStr : `${outStr}\n`);
      } else {
        ctx.writeOut((compact ? JSON.stringify(result) : JSON.stringify(result, null, 2)) + "\n");
      }
    };

    if (inPlace && targets.length > 1) {
      await runWithWorkerPool(
        targets,
        BATCH_COPY_CONCURRENCY,
        async (target) => {
          try {
            await processTarget(target);
          } catch (err) {
            if (ctx.signal?.aborted) throw err;
            ctx.writeErr(`json: ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
            exitCode = 1;
          }
        },
        ctx.signal
      );
      return exitCode;
    }

    for (const target of targets) {
      try {
        await processTarget(target);
      } catch (err) {
        if (ctx.signal?.aborted) throw err;
        ctx.writeErr(`json: ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
        exitCode = 1;
      }
    }

    return exitCode;
  };
}

export function createPatchHandler(): ShellCommandHandler {
  return async (args, ctx) => {
    const parsed = parsePosixFlags(args, {
      "file|f=s": "",
      "data|d=s": "",
      "compact|c": false,
      "dry-run|n": false
    });
    if (parsed.errors.length > 0) {
      ctx.writeErr(`patch: ${parsed.errors.join("; ")}\n`);
      return 2;
    }

    const dryRun = Boolean(parsed.flags["dry-run"]);
    const compact = Boolean(parsed.flags.compact);
    const patchFileFlag = String(parsed.flags.file || "").trim();
    const patchDataFlag = String(parsed.flags.data || "").trim();

    let patchRaw = "";
    let fileTargets = [...parsed.operands];

    if (patchDataFlag) {
      patchRaw = patchDataFlag;
    } else if (patchFileFlag) {
      try {
        const resolvedPatch = resolvePath(ctx.session.cwd, patchFileFlag, ctx.session.env.HOME);
        const raw = await ctx.session.vfs.readFile(resolvedPatch, "utf-8", ctx.signal);
        patchRaw = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
      } catch (err) {
        ctx.writeErr(
          `patch: ${patchFileFlag}: ${err instanceof Error ? err.message : String(err)}\n`
        );
        return 1;
      }
    } else if (ctx.stdin.trim().length > 0) {
      patchRaw = ctx.stdin;
    } else if (fileTargets.length > 0) {
      const firstObj = tryParseInlineJsonObject(fileTargets[0]);
      const lastObj =
        !firstObj && fileTargets.length > 1
          ? tryParseInlineJsonObject(fileTargets[fileTargets.length - 1])
          : null;
      if (firstObj) {
        patchRaw = fileTargets[0];
        fileTargets = fileTargets.slice(1);
      } else if (lastObj) {
        patchRaw = fileTargets[fileTargets.length - 1];
        fileTargets = fileTargets.slice(0, -1);
      }
    }

    if (!patchRaw.trim()) {
      ctx.writeErr("patch: usage: echo '{...}' | patch [target...]  OR  patch <target...> '{...}'\n");
      return 2;
    }

    let patchObj: Record<string, unknown>;
    try {
      const val = JSON.parse(patchRaw);
      if (!isPlainRecord(val)) {
        ctx.writeErr("patch: patch payload must be a JSON object\n");
        return 2;
      }
      patchObj = val;
    } catch (err) {
      ctx.writeErr(`patch: invalid JSON patch: ${err instanceof Error ? err.message : String(err)}\n`);
      return 2;
    }

    const targets = fileTargets.length > 0 ? fileTargets : ["."];
    let exitCode = 0;

    await runWithWorkerPool(
      targets,
      BATCH_COPY_CONCURRENCY,
      async (target) => {
        const resolved = resolvePath(ctx.session.cwd, target, ctx.session.env.HOME);
        try {
          const raw = await ctx.session.vfs.readFile(resolved, "utf-8", ctx.signal);
          const text = typeof raw === "string" ? raw : batchTextDecoder.decode(raw);
          const current = JSON.parse(text);
          if (!isPlainRecord(current)) {
            ctx.writeErr(`patch: ${target}: target must be a JSON object\n`);
            exitCode = 1;
            return;
          }
          const merged = deepMergeJsonObject(current, patchObj);
          const outText =
            (compact ? JSON.stringify(merged) : JSON.stringify(merged, null, 2)) + "\n";
          if (dryRun) {
            ctx.writeOut(outText);
          } else {
            await ctx.session.vfs.writeFile(resolved, outText, ctx.signal);
          }
        } catch (err) {
          if (ctx.signal?.aborted) throw err;
          ctx.writeErr(`patch: ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
          exitCode = 1;
        }
      },
      ctx.signal
    );

    return exitCode;
  };
}
