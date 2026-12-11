import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import type { SchemanixFileSystem } from "@schemanix/core";
import type {
  JsonProjectionMode,
  RecordsProjectionMode
} from "./projection.js";
import { SchemanixWebDavServer } from "./server.js";

export interface RcloneDetectionResult {
  available: boolean;
  bin: string;
  versionLine?: string;
}

export interface SpawnedMountProcess {
  pid?: number;
  stdout?: NodeJS.ReadableStream | null;
  stderr?: NodeJS.ReadableStream | null;
  kill(signal?: NodeJS.Signals | number): boolean;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: "error", listener: (err: Error) => void): this;
  removeAllListeners?(event?: string): this;
}

export interface MountWithRcloneOptions {
  vfs: SchemanixFileSystem;
  target?: string;
  port?: number;
  readOnly?: boolean;
  osExtensions?: boolean;
  recordsAs?: RecordsProjectionMode;
  jsonAs?: JsonProjectionMode;
  showFields?: boolean;
  volname?: string;
  cacheMode?: string;
  dirCacheTime?: string;
  rcloneBin?: string;
  platform?: NodeJS.Platform;
  signal?: AbortSignal;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  detectRcloneImpl?: (bin: string) => RcloneDetectionResult;
  spawnImpl?: (command: string, args: string[]) => SpawnedMountProcess;
  onMounted?: (info: { target: string; serverUrl: string; port: number }) => void;
}

/**
 * Normalizes a Windows drive letter (`s`, `S:`, `S:\`) or POSIX mountpoint path.
 */
export function normalizeMountTarget(
  rawTarget: string | undefined,
  platform: NodeJS.Platform = process.platform
): string {
  const trimmed = rawTarget?.trim();
  if (!trimmed) {
    return platform === "win32" ? "S:" : "./schemanix-mount";
  }
  if (platform === "win32") {
    const driveMatch = trimmed.match(/^([A-Za-z]):?[\\/]*$/);
    if (driveMatch) {
      return `${driveMatch[1].toUpperCase()}:`;
    }
  }
  return trimmed;
}

/**
 * Checks whether `rclone` is available in PATH (or at `--rclone-bin`).
 */
export function detectRclone(rcloneBin = "rclone"): RcloneDetectionResult {
  try {
    const res = spawnSync(rcloneBin, ["version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    });
    if (res.error || res.status !== 0) {
      return { available: false, bin: rcloneBin };
    }
    const firstLine = (res.stdout || "").split(/\r?\n/)[0]?.trim();
    return {
      available: true,
      bin: rcloneBin,
      versionLine: firstLine || undefined
    };
  } catch {
    return { available: false, bin: rcloneBin };
  }
}

const KNOWN_MOUNT_VOLUME_LABELS: Readonly<Record<string, string>> = {
  aid: "AID",
  aidungeon: "AID",
  "ai-dungeon": "AID",
  wikipedia: "Wikipedia",
  wiktionary: "Wiktionary",
  wikidata: "Wikidata",
  wikisource: "Wikisource",
  wikibooks: "Wikibooks",
  wikiversity: "Wikiversity",
  wikiquote: "Wikiquote",
  wikivoyage: "Wikivoyage",
  wikinews: "Wikinews",
  mediawiki: "MediaWiki",
  uesp: "UESP",
  archwiki: "ArchWiki",
  pcgamingwiki: "PCGamingWiki",
  bulbapedia: "Bulbapedia",
  coppermind: "Coppermind",
  liquipedia: "Liquipedia"
};

/**
 * Computes a Windows Explorer / rclone `--volname` label (<= 32 chars) distinguishing mounted drivers/sites.
 */
export function resolveMountVolumeName(info: { driverId?: string; site?: string } = {}): string {
  const rawSite = info.site?.trim();
  if (rawSite) {
    const lower = rawSite.toLowerCase();
    const known = KNOWN_MOUNT_VOLUME_LABELS[lower];
    if (known) {
      return `Schemanix-${known}`.slice(0, 32);
    }
    let label = rawSite;
    if (/^https?:\/\//i.test(rawSite)) {
      try {
        label = new URL(rawSite).hostname.replace(/^www\./i, "");
      } catch {
        label = rawSite;
      }
    } else if (rawSite.includes(".") && !rawSite.includes("/")) {
      label = rawSite.replace(/^www\./i, "");
    }
    const sanitized = label.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    if (sanitized) {
      return `Schemanix-${sanitized}`.slice(0, 32);
    }
  }

  const rawDriver = info.driverId?.trim();
  if (rawDriver) {
    const lower = rawDriver.toLowerCase();
    const known = KNOWN_MOUNT_VOLUME_LABELS[lower];
    if (known) {
      return `Schemanix-${known}`.slice(0, 32);
    }
    const sanitized = rawDriver.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    if (sanitized) {
      return `Schemanix-${sanitized}`.slice(0, 32);
    }
  }

  return "Schemanix";
}

const VALID_RCLONE_CACHE_MODES = new Set(["off", "minimal", "writes", "full"]);

/**
 * Resolves `SNX_RCLONE_CACHE_MODE` (`off` | `minimal` | `writes` | `full`), defaulting to `"writes"`.
 */
export function resolveRcloneCacheMode(raw?: string | null): string {
  const val = raw?.trim().toLowerCase() ?? "";
  if (VALID_RCLONE_CACHE_MODES.has(val)) {
    return val;
  }
  return "writes";
}

/**
 * Builds `rclone mount` arguments targeting the loopback WebDAV server with
 * `--vfs-cache-mode` (default `writes`, or `SNX_RCLONE_CACHE_MODE`) and `--dir-cache-time`.
 */
export function buildRcloneMountArgs(
  serverUrl: string,
  target: string,
  options: {
    readOnly?: boolean;
    volname?: string;
    cacheMode?: string;
    dirCacheTime?: string;
  } = {}
): string[] {
  const volname = options.volname?.trim() || "Schemanix";
  const cacheMode = resolveRcloneCacheMode(options.cacheMode ?? process.env.SNX_RCLONE_CACHE_MODE);
  const dirCacheTime =
    options.dirCacheTime?.trim() || process.env.SNX_RCLONE_DIR_CACHE_TIME?.trim() || "5s";
  const args = [
    "mount",
    ":webdav:",
    target,
    "--webdav-url",
    serverUrl,
    "--webdav-vendor",
    "other",
    "--vfs-cache-mode",
    cacheMode,
    "--volname",
    volname,
    "--dir-cache-time",
    dirCacheTime
  ];
  if (options.readOnly) {
    args.push("--read-only");
  }
  return args;
}

/**
 * Formats actionable setup and fallback guidance when `rclone` or WinFsp is missing.
 */
export function formatMountFallbackGuidance(
  target: string,
  port: number,
  platform: NodeJS.Platform = process.platform,
  reason: "missing-rclone" | "winfsp-error" = "missing-rclone"
): string {
  const lines: string[] = [];
  if (reason === "missing-rclone") {
    lines.push("rclone was not found in PATH.");
  } else {
    lines.push("rclone mount failed (WinFsp may not be installed or the drive letter is in use).");
  }

  lines.push("");
  if (platform === "win32") {
    lines.push("Recommended setup (Route A: rclone + WinFsp):");
    lines.push("  1. winget install WinFsp.WinFsp");
    lines.push("  2. winget install Rclone.Rclone");
    lines.push(`  3. snx mount ${target}`);
    lines.push("");
    lines.push("Alternative native Windows WebDAV fallback (no WinFsp required):");
    lines.push(`  1. Start the server:   snx serve --port ${port}`);
    lines.push("  2. Ensure WebClient:   net start WebClient");
    lines.push(`  3. Map drive:          net use ${target} http://localhost@${port}/DavWWWRoot`);
  } else {
    lines.push("Install rclone and FUSE, then run:");
    lines.push(`  snx mount ${target}`);
    lines.push("");
    lines.push(`Or run standalone WebDAV access: snx serve --port ${port}`);
  }
  return lines.join("\n") + "\n";
}

function defaultSpawnMount(command: string, args: string[]): SpawnedMountProcess {
  const child: ChildProcess = spawn(command, args, {
    stdio: ["ignore", "pipe", "pipe"]
  });
  return child as unknown as SpawnedMountProcess;
}

/**
 * Starts an in-process loopback WebDAV server and mounts `SchemanixVFS` using
 * `rclone mount --vfs-cache-mode writes`, unmounting cleanly on Ctrl+C / AbortSignal.
 */
export async function mountWithRclone(options: MountWithRcloneOptions): Promise<number> {
  const platform = options.platform ?? process.platform;
  const target = normalizeMountTarget(options.target, platform);
  const rcloneBin = options.rcloneBin || "rclone";
  const writeOut = options.writeOut ?? ((t: string) => process.stdout.write(t));
  const writeErr = options.writeErr ?? ((t: string) => process.stderr.write(t));
  const detect = options.detectRcloneImpl ?? detectRclone;
  const spawnMount = options.spawnImpl ?? defaultSpawnMount;

  const rcloneInfo = detect(rcloneBin);
  const requestedPort = options.port ?? 8765;
  if (!rcloneInfo.available) {
    writeErr(formatMountFallbackGuidance(target, requestedPort, platform, "missing-rclone"));
    return 1;
  }

  // Start WebDAV server on requested port (falling back to ephemeral port if default port is busy)
  let server = new SchemanixWebDavServer({
    vfs: options.vfs,
    port: requestedPort,
    readOnly: options.readOnly,
    osExtensions: options.osExtensions,
    recordsAs: options.recordsAs,
    jsonAs: options.jsonAs,
    showFields: options.showFields
  });

  try {
    await server.start();
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (options.port === undefined && code === "EADDRINUSE") {
      server = new SchemanixWebDavServer({
        vfs: options.vfs,
        port: 0,
        readOnly: options.readOnly,
        osExtensions: options.osExtensions,
        recordsAs: options.recordsAs,
        jsonAs: options.jsonAs,
        showFields: options.showFields
      });
      await server.start();
    } else {
      throw err;
    }
  }

  const rcloneArgs = buildRcloneMountArgs(server.url, target, {
    readOnly: options.readOnly,
    volname: options.volname,
    cacheMode: options.cacheMode,
    dirCacheTime: options.dirCacheTime
  });
  writeOut(`Schemanix WebDAV listening on ${server.url}\n`);
  writeOut(`Mounting ${target} via ${rcloneInfo.bin} (${rcloneArgs.join(" ")})...\n`);

  let childStderr = "";
  let exited = false;
  let exitCode = 0;

  try {
    const child = spawnMount(rcloneInfo.bin, rcloneArgs);

    child.stdout?.on("data", (chunk: Buffer | string) => {
      writeOut(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      childStderr += text;
      writeErr(text);
    });

    options.onMounted?.({ target, serverUrl: server.url, port: server.port });

    exitCode = await new Promise<number>((resolve) => {
      let stopping = false;

      const cleanup = () => {
        process.removeListener("SIGINT", onStopSignal);
        process.removeListener("SIGTERM", onStopSignal);
        options.signal?.removeEventListener("abort", onStopSignal);
      };

      const shutdownChild = () => {
        if (stopping || exited) return;
        stopping = true;
        writeOut(`\nUnmounting ${target} and stopping WebDAV server...\n`);
        try {
          child.kill("SIGINT");
        } catch {
          try {
            child.kill();
          } catch {
            // Child already gone
          }
        }
        const forceTimer = setTimeout(() => {
          if (!exited) {
            try {
              child.kill("SIGKILL");
            } catch {
              // Ignore
            }
          }
        }, 3000);
        forceTimer.unref?.();
      };

      const onStopSignal = () => shutdownChild();

      process.on("SIGINT", onStopSignal);
      process.on("SIGTERM", onStopSignal);
      options.signal?.addEventListener("abort", onStopSignal, { once: true });

      if (options.signal?.aborted) {
        shutdownChild();
      }

      child.on("error", (err) => {
        exited = true;
        cleanup();
        writeErr(`Failed to start rclone: ${err.message}\n`);
        resolve(1);
      });

      child.on("exit", (code) => {
        exited = true;
        cleanup();
        if (stopping) {
          resolve(0);
          return;
        }
        resolve(code ?? 0);
      });
    });

    if (exitCode !== 0 && /winfsp|cgofuse|cannot find.*dll/i.test(childStderr)) {
      writeErr("\n" + formatMountFallbackGuidance(target, server.port, platform, "winfsp-error"));
    }

    return exitCode;
  } finally {
    await server.stop();
  }
}
