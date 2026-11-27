import yaml from "js-yaml";
import { VFSError, dirname, joinPath, normalizePath, splitPath, isJsonModeTag, type SchemanixFileSystem } from "@schemanix/core";
import type { BatchProgressEvent, ShellCommandContext } from "./session.js";

export const BATCH_COPY_CONCURRENCY = 4;
export const batchTextDecoder = new TextDecoder();
export const batchTextEncoder = new TextEncoder();

export function getYamlEngine(): typeof yaml {
  const globalYaml = (globalThis as { jsyaml?: typeof yaml }).jsyaml;
  return globalYaml ?? yaml;
}

export function tryParseJsonStructure(text: string): { ok: true; value: unknown } | { ok: false } {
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

export function parseJsonOrYaml(text: string, preferred: "json" | "yaml"): unknown {
  if (preferred === "json") {
    return JSON.parse(text);
  }
  const parsed = getYamlEngine().load(text);
  return parsed === undefined ? null : parsed;
}

export function convertJsonYaml(content: string, from: "json" | "yaml", to: "json" | "yaml"): string {
  if (from === to) return content;
  if (content.trim() === "") return "";
  const val = parseJsonOrYaml(content, from);
  if (to === "yaml") {
    return getYamlEngine().dump(val, { lineWidth: 100, noRefs: true });
  }
  return JSON.stringify(val, null, 2) + "\n";
}

export function isTraversableJsonOrDir(type: string, modeTag?: string): boolean {
  return type === "directory" || isJsonModeTag(modeTag);
}

export async function ensureDirRecursive(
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
      if (!isTraversableJsonOrDir(st.type, st.modeTag)) {
        throw VFSError.enotdir(cur);
      }
    } catch (err) {
      if (err instanceof VFSError && err.code === "ENOENT") {
        try {
          await vfs.mkdir(cur, signal);
        } catch (mkdirErr) {
          if (
            !(mkdirErr instanceof VFSError && (mkdirErr.code === "EEXIST" || mkdirErr.code === "ENOTSUP"))
          ) {
            throw mkdirErr;
          }
        }
      } else {
        throw err;
      }
    }
  }
}

export interface BatchFileJob {
  srcPath: string;
  dstPath: string;
  relLabel?: string;
}

export async function runWithWorkerPool<T>(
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

export async function runBatchFileJobs(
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

export async function runBatchWriteJobs(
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

export { dirname };
