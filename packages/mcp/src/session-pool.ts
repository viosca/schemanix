import {
  SchemanixVFS,
  VFSError,
  resolvePath,
  type DriverCapabilities,
  type DriverFlagBadgeSpec,
  type DriverHomeResolution,
  type DriverManualTopicSpec,
  type DriverStatColumnSpec,
  type SchemanixDriver,
  type VFSDirEntry,
  type VFSEncoding,
  type VFSStat
} from "@schemanix/core";
import { ShellSession, normalizeSnxFormat, type SnxOutputFormat } from "@schemanix/shell";
import { InMemoryLocalFsDriver } from "./memory-local-driver.js";
import { ReadOnlyDriverWrapper } from "./readonly-driver.js";

export const DEFAULT_MCP_TIMEOUT_MS = 30_000;
export const MAX_MCP_TIMEOUT_MS = 120_000;
export const DEFAULT_MCP_MAX_OUTPUT_BYTES = 65_536;
export const DEFAULT_MCP_MAX_SESSIONS = 8;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: false });

export interface McpResolvedSite {
  siteKey: string;
  driverId: string;
  driver: SchemanixDriver;
}

export type McpSiteResolver = (req: {
  site: string;
  driver?: string;
  allowPublicEdit: boolean;
  allowPublish?: boolean;
}) => McpResolvedSite | Promise<McpResolvedSite>;

export interface McpSessionPoolOptions {
  resolveSite: McpSiteResolver;
  defaultSite?: string;
  defaultDriver?: string;
  defaultFormat?: SnxOutputFormat;
  lockSite?: boolean;
  readOnly?: boolean;
  allowPublicEdit?: boolean;
  allowPublish?: boolean;
  localDriver?: SchemanixDriver | null;
  localMode?: "memory" | "host" | "disabled";
  localMaxBytes?: number;
  maxSessions?: number;
  defaultTimeoutMs?: number;
  maxTimeoutMs?: number;
  maxOutputBytes?: number;
}

export interface McpPooledSessionEntry {
  siteKey: string;
  driverId: string;
  driver: SchemanixDriver;
  vfs: SchemanixVFS;
  session: ShellSession;
  lastUsedAt: number;
}

export interface McpExecRequest {
  command: string;
  site?: string;
  cwd?: string;
  stdin?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

export interface McpExecResult {
  site: string;
  driverId: string;
  cwd: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  formattedText: string;
}

export interface McpSessionDescriptor {
  site: string;
  driverId: string;
  cwd: string;
  home: string;
  format: SnxOutputFormat;
  readOnly: boolean;
  scopes: Record<string, string>;
}

export interface McpSitesSummary {
  defaultSite: string;
  defaultFormat: SnxOutputFormat;
  lockSite: boolean;
  readOnly: boolean;
  allowPublicEdit: boolean;
  allowPublish: boolean;
  local: {
    mode: "memory" | "host" | "disabled";
    usedBytes?: number;
    maxBytes?: number;
  };
  activeSessions: McpSessionDescriptor[];
  probedSession?: McpSessionDescriptor;
}

/**
 * Normalizes a site preset, driver alias, or wiki URL into a canonical pool key.
 */
export function normalizeMcpSiteKey(rawSite: string | undefined, fallbackSite: string): string {
  const trimmed = rawSite?.trim() || "";
  if (!trimmed) {
    return fallbackSite === "" ? "wikipedia" : normalizeMcpSiteKey(fallbackSite, "wikipedia");
  }
  if (/^(aid|aidungeon|ai-dungeon)$/i.test(trimmed)) {
    return "aid";
  }
  if (/^(mw|wiki|mediawiki|en\.wikipedia)$/i.test(trimmed)) {
    return "wikipedia";
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const origin = u.origin.toLowerCase();
      const pathname = u.pathname.replace(/\/+$/, "");
      return pathname ? `${origin}${pathname}` : origin;
    } catch {
      return trimmed.toLowerCase();
    }
  }
  return trimmed.toLowerCase();
}

/**
 * Delegating wrapper that blocks shell-level privilege escalation via protected env keys
 * (`SNX_MW_ALLOW_PUBLIC_EDIT`, `SNX_AID_ALLOW_PUBLISH`) while forwarding benign variables.
 */
class PrivilegeLockedDriverWrapper implements SchemanixDriver {
  readonly inner: SchemanixDriver;
  readonly id: string;
  readonly name: string;
  readonly capabilities: DriverCapabilities;
  readonly statColumns?: ReadonlyArray<DriverStatColumnSpec>;
  readonly flagBadges?: ReadonlyArray<DriverFlagBadgeSpec>;
  readonly manualTopics?: ReadonlyArray<DriverManualTopicSpec>;
  readonly scopeDescriptions?: Readonly<Record<string, string>>;
  private readonly blockedEnvKeys: ReadonlySet<string>;

  constructor(inner: SchemanixDriver, blockedEnvKeys: ReadonlySet<string>) {
    this.inner = inner;
    this.blockedEnvKeys = blockedEnvKeys;
    this.id = inner.id;
    this.name = inner.name;
    this.capabilities = inner.capabilities;
    this.statColumns = inner.statColumns;
    this.flagBadges = inner.flagBadges;
    this.manualTopics = inner.manualTopics;
    this.scopeDescriptions = inner.scopeDescriptions;
  }

  bindEnv(getEnv: (key: string) => string | undefined): void {
    this.inner.bindEnv?.((key: string) =>
      this.blockedEnvKeys.has(key) ? undefined : getEnv(key)
    );
  }

  invalidatePath(path: string): void {
    this.inner.invalidatePath?.(path);
  }

  resolveEntity(id: string, signal?: AbortSignal): Promise<string | null> {
    return this.inner.resolveEntity ? this.inner.resolveEntity(id, signal) : Promise.resolve(null);
  }

  resolveHomeDirectory(signal?: AbortSignal): Promise<DriverHomeResolution | null> {
    return this.inner.resolveHomeDirectory
      ? this.inner.resolveHomeDirectory(signal)
      : Promise.resolve(null);
  }

  completePath(dirPath: string, prefix: string, signal?: AbortSignal): Promise<string[] | null> {
    return this.inner.completePath
      ? this.inner.completePath(dirPath, prefix, signal)
      : Promise.resolve(null);
  }

  stat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    return this.inner.stat(path, signal);
  }

  lstat(path: string, signal?: AbortSignal): Promise<VFSStat> {
    return this.inner.lstat(path, signal);
  }

  readdir(path: string, signal?: AbortSignal): Promise<VFSDirEntry[]> {
    return this.inner.readdir(path, signal);
  }

  readFile(
    path: string,
    encoding: VFSEncoding = "utf-8",
    signal?: AbortSignal
  ): Promise<string | Uint8Array> {
    return this.inner.readFile(path, encoding, signal);
  }

  writeFile(
    path: string,
    content: string | Uint8Array,
    signal?: AbortSignal
  ): Promise<void> {
    return this.inner.writeFile(path, content, signal);
  }

  rename(oldPath: string, newPath: string, signal?: AbortSignal): Promise<void> {
    return this.inner.rename(oldPath, newPath, signal);
  }

  unlink(path: string, signal?: AbortSignal): Promise<void> {
    return this.inner.unlink(path, signal);
  }

  mkdir(path: string, signal?: AbortSignal): Promise<void> {
    return this.inner.mkdir(path, signal);
  }

  rmdir(path: string, signal?: AbortSignal): Promise<void> {
    return this.inner.rmdir(path, signal);
  }

  symlink(target: string, linkPath: string, signal?: AbortSignal): Promise<void> {
    return this.inner.symlink(target, linkPath, signal);
  }

  readlink(linkPath: string, signal?: AbortSignal): Promise<string> {
    return this.inner.readlink(linkPath, signal);
  }
}

/**
 * Enforces operator-configured write & privilege locks on a resolved `SchemanixDriver`.
 */
export function lockDriverPrivileges(
  driver: SchemanixDriver,
  options: { allowPublicEdit: boolean; allowPublish?: boolean; readOnly: boolean }
): SchemanixDriver {
  let out: SchemanixDriver = driver;
  const blockedKeys = new Set<string>();
  if (!options.allowPublicEdit) blockedKeys.add("SNX_MW_ALLOW_PUBLIC_EDIT");
  if (!options.allowPublish) blockedKeys.add("SNX_AID_ALLOW_PUBLISH");
  if (blockedKeys.size > 0 && typeof driver.bindEnv === "function") {
    out = new PrivilegeLockedDriverWrapper(out, blockedKeys);
  }
  if (options.readOnly && !out.capabilities.readOnly) {
    out = new ReadOnlyDriverWrapper(out);
  } else if (options.readOnly) {
    out = new ReadOnlyDriverWrapper(out);
  }
  return out;
}

/**
 * Truncates text at a UTF-8 byte boundary without splitting multi-byte characters,
 * appending an actionable narrowing hint when truncated.
 */
export function truncateUtf8Output(
  text: string,
  maxBytes: number
): { text: string; truncated: boolean; totalBytes: number } {
  const bytes = textEncoder.encode(text);
  const limit = Math.max(0, Math.floor(maxBytes));
  if (bytes.byteLength <= limit) {
    return { text, truncated: false, totalBytes: bytes.byteLength };
  }
  let sliced = textDecoder.decode(bytes.subarray(0, limit));
  while (sliced.endsWith("\uFFFD")) {
    sliced = sliced.slice(0, -1);
  }
  const notice = `\n...[output truncated at ${limit} of ${bytes.byteLength} bytes — narrow with 'head', 'tail', 'grep', 'json <query>', or read individual 'sections/']\n`;
  return {
    text: `${sliced}${notice}`,
    truncated: true,
    totalBytes: bytes.byteLength
  };
}

function formatExecOutput(
  stdout: string,
  stderr: string,
  exitCode: number,
  site: string,
  cwd: string
): string {
  const parts: string[] = [];
  if (stdout) {
    parts.push(stdout.endsWith("\n") ? stdout : `${stdout}\n`);
  }
  if (stderr) {
    const cleanErr = stderr.endsWith("\n") ? stderr : `${stderr}\n`;
    parts.push(stdout ? `[stderr]\n${cleanErr}` : cleanErr);
  }
  parts.push(`[exit: ${exitCode} | site: ${site} | cwd: ${cwd}]`);
  return parts.join("");
}

/**
 * Stateful, LRU-bounded pool of Schemanix `ShellSession` instances keyed by
 * normalized site name, sharing a single `/local` driver across all sites.
 */
export class McpSessionPool {
  readonly defaultSite: string;
  readonly defaultDriver?: string;
  readonly defaultFormat: SnxOutputFormat;
  readonly lockSite: boolean;
  readonly readOnly: boolean;
  readonly allowPublicEdit: boolean;
  readonly allowPublish: boolean;
  readonly localDriver: SchemanixDriver | null;
  readonly localMode: "memory" | "host" | "disabled";
  readonly maxSessions: number;
  readonly defaultTimeoutMs: number;
  readonly maxTimeoutMs: number;
  readonly maxOutputBytes: number;

  private readonly hasExplicitDefaultFormat: boolean;
  private readonly resolveSite: McpSiteResolver;
  private readonly sessions = new Map<string, McpPooledSessionEntry>();

  constructor(options: McpSessionPoolOptions) {
    this.resolveSite = options.resolveSite;
    this.defaultSite = normalizeMcpSiteKey(options.defaultSite, "wikipedia");
    this.defaultDriver = options.defaultDriver;
    this.hasExplicitDefaultFormat = options.defaultFormat !== undefined;
    this.defaultFormat = normalizeSnxFormat(options.defaultFormat);
    this.lockSite = Boolean(options.lockSite);
    this.readOnly = Boolean(options.readOnly);
    this.allowPublicEdit = Boolean(options.allowPublicEdit);
    this.allowPublish = Boolean(options.allowPublish);

    if (options.localDriver === null) {
      this.localDriver = null;
      this.localMode = options.localMode ?? "disabled";
    } else if (options.localDriver === undefined) {
      this.localDriver = new InMemoryLocalFsDriver({
        maxBytes: options.localMaxBytes,
        readOnly: this.readOnly
      });
      this.localMode = options.localMode ?? "memory";
    } else {
      this.localDriver =
        this.readOnly && !options.localDriver.capabilities.readOnly
          ? new ReadOnlyDriverWrapper(options.localDriver)
          : options.localDriver;
      this.localMode =
        options.localMode ??
        (options.localDriver instanceof InMemoryLocalFsDriver ? "memory" : "host");
    }

    this.maxSessions = Math.max(1, Math.floor(options.maxSessions ?? DEFAULT_MCP_MAX_SESSIONS));
    this.maxTimeoutMs = Math.max(100, Math.floor(options.maxTimeoutMs ?? MAX_MCP_TIMEOUT_MS));
    this.defaultTimeoutMs = Math.min(
      this.maxTimeoutMs,
      Math.max(100, Math.floor(options.defaultTimeoutMs ?? DEFAULT_MCP_TIMEOUT_MS))
    );
    this.maxOutputBytes = Math.max(
      256,
      Math.floor(options.maxOutputBytes ?? DEFAULT_MCP_MAX_OUTPUT_BYTES)
    );
  }

  getActiveSessions(): McpPooledSessionEntry[] {
    return Array.from(this.sessions.values());
  }

  private describeEntry(entry: McpPooledSessionEntry): McpSessionDescriptor {
    return {
      site: entry.siteKey,
      driverId: entry.driverId,
      cwd: entry.session.cwd,
      home: entry.session.env.HOME || "/",
      format: normalizeSnxFormat(entry.session.env.SNX_FORMAT),
      readOnly: Boolean(entry.driver.capabilities.readOnly),
      scopes: entry.driver.scopeDescriptions ? { ...entry.driver.scopeDescriptions } : {}
    };
  }

  async getOrCreateSession(
    rawSite?: string,
    signal?: AbortSignal
  ): Promise<McpPooledSessionEntry> {
    const siteKey = normalizeMcpSiteKey(rawSite, this.defaultSite);
    if (this.lockSite && siteKey !== this.defaultSite) {
      throw VFSError.eacces(
        siteKey,
        `EACCES: MCP server is locked to site '${this.defaultSite}'; access to '${siteKey}' is denied.`
      );
    }

    const existing = this.sessions.get(siteKey);
    if (existing) {
      existing.lastUsedAt = Date.now();
      // Refresh LRU insertion order
      this.sessions.delete(siteKey);
      this.sessions.set(siteKey, existing);
      return existing;
    }

    const resolved = await this.resolveSite({
      site: siteKey,
      driver: siteKey === this.defaultSite ? this.defaultDriver : undefined,
      allowPublicEdit: this.allowPublicEdit,
      allowPublish: this.allowPublish
    });

    const lockedDriver = lockDriverPrivileges(resolved.driver, {
      allowPublicEdit: this.allowPublicEdit,
      allowPublish: this.allowPublish,
      readOnly: this.readOnly
    });

    const vfs = new SchemanixVFS();
    vfs.mount("/", lockedDriver);
    if (this.localDriver !== null) {
      vfs.mount("/local", this.localDriver);
    }

    const session = new ShellSession({
      vfs,
      color: false,
      env: { SNX_FORMAT: this.defaultFormat }
    });
    try {
      const homeRes = await vfs.resolveHomeDirectory?.(signal);
      if (homeRes?.username) {
        session.setHomeUser(homeRes.username);
      }
    } catch {
      // Anonymous or offline fallback keeps '/'
    }

    try {
      await session.loadStartupFiles(signal);
    } catch {
      // Ignore missing or offline startup files cleanly
    }
    if (this.hasExplicitDefaultFormat) {
      session.env.SNX_FORMAT = this.defaultFormat;
    }

    if (this.sessions.size >= this.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey !== undefined) {
        this.sessions.delete(oldestKey);
      }
    }

    const entry: McpPooledSessionEntry = {
      siteKey,
      driverId: resolved.driverId || lockedDriver.id,
      driver: lockedDriver,
      vfs,
      session,
      lastUsedAt: Date.now()
    };
    this.sessions.set(siteKey, entry);
    return entry;
  }

  async execute(request: McpExecRequest): Promise<McpExecResult> {
    const effectiveTimeoutMs = Math.min(
      this.maxTimeoutMs,
      Math.max(25, Math.floor(request.timeoutMs ?? this.defaultTimeoutMs))
    );
    const maxOutputBytes = Math.max(
      256,
      Math.floor(request.maxOutputBytes ?? this.maxOutputBytes)
    );

    const controller = new AbortController();
    let didTimeout = false;
    const timer = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, effectiveTimeoutMs);

    const onExternalAbort = (): void => {
      controller.abort();
    };
    if (request.signal) {
      if (request.signal.aborted) {
        controller.abort();
      } else {
        request.signal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    let entry: McpPooledSessionEntry;
    try {
      entry = await this.getOrCreateSession(request.site, controller.signal);
    } catch (err) {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", onExternalAbort);
      const site = normalizeMcpSiteKey(request.site, this.defaultSite);
      const errText = `${err instanceof Error ? err.message : String(err)}\n`;
      return {
        site,
        driverId: "unknown",
        cwd: "/",
        exitCode: 1,
        stdout: "",
        stderr: errText,
        timedOut: false,
        truncated: false,
        formattedText: formatExecOutput("", errText, 1, site, "/")
      };
    }

    try {
      if (request.cwd !== undefined && request.cwd.trim() !== "") {
        const targetCwd = resolvePath(
          entry.session.cwd,
          request.cwd.trim(),
          entry.session.env.HOME
        );
        const st = await entry.vfs.stat(targetCwd, controller.signal);
        if (st.type !== "directory") {
          throw VFSError.enotdir(targetCwd);
        }
        entry.session.setCwd(targetCwd);
      }

      const execRes = await entry.session.execute(request.command, {
        stdin: request.stdin,
        signal: controller.signal,
        color: false,
        recordHistory: true
      });

      let exitCode = execRes.exitCode;
      let rawStderr = execRes.stderr;
      if (didTimeout) {
        exitCode = 124;
        const timeoutMsg = `[snx_exec timed out after ${effectiveTimeoutMs}ms — avoid unbounded 'watch' or 'tail -f' loops in MCP calls]\n`;
        rawStderr = rawStderr ? `${rawStderr.trimEnd()}\n${timeoutMsg}` : timeoutMsg;
      }

      const outTrunc = truncateUtf8Output(execRes.stdout, maxOutputBytes);
      const errTrunc = truncateUtf8Output(rawStderr, maxOutputBytes);
      const truncated = outTrunc.truncated || errTrunc.truncated;

      return {
        site: entry.siteKey,
        driverId: entry.driverId,
        cwd: entry.session.cwd,
        exitCode,
        stdout: outTrunc.text,
        stderr: errTrunc.text,
        timedOut: didTimeout,
        truncated,
        formattedText: formatExecOutput(
          outTrunc.text,
          errTrunc.text,
          exitCode,
          entry.siteKey,
          entry.session.cwd
        )
      };
    } catch (err) {
      const exitCode = didTimeout ? 124 : 1;
      const errMsg = didTimeout
        ? `[snx_exec timed out after ${effectiveTimeoutMs}ms — avoid unbounded 'watch' or 'tail -f' loops in MCP calls]\n`
        : `${err instanceof Error ? err.message : String(err)}\n`;
      const errTrunc = truncateUtf8Output(errMsg, maxOutputBytes);
      return {
        site: entry.siteKey,
        driverId: entry.driverId,
        cwd: entry.session.cwd,
        exitCode,
        stdout: "",
        stderr: errTrunc.text,
        timedOut: didTimeout,
        truncated: errTrunc.truncated,
        formattedText: formatExecOutput("", errTrunc.text, exitCode, entry.siteKey, entry.session.cwd)
      };
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  async describeSites(probeSite?: string, signal?: AbortSignal): Promise<McpSitesSummary> {
    let probedSession: McpSessionDescriptor | undefined;
    if (probeSite !== undefined && probeSite.trim() !== "") {
      const entry = await this.getOrCreateSession(probeSite, signal);
      probedSession = this.describeEntry(entry);
    }

    const memLocal =
      this.localDriver instanceof InMemoryLocalFsDriver ? this.localDriver : undefined;

    return {
      defaultSite: this.defaultSite,
      defaultFormat: this.defaultFormat,
      lockSite: this.lockSite,
      readOnly: this.readOnly,
      allowPublicEdit: this.allowPublicEdit,
      allowPublish: this.allowPublish,
      local: {
        mode: this.localMode,
        ...(memLocal ? { usedBytes: memLocal.usedBytes, maxBytes: memLocal.maxBytes } : {})
      },
      activeSessions: this.getActiveSessions().map((entry) => this.describeEntry(entry)),
      ...(probedSession ? { probedSession } : {})
    };
  }
}
