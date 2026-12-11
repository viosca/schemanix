import {
  VFSError,
  isJsonModeTag,
  joinPath,
  type SchemanixFileSystem,
  type VFSDirEntry,
  type VFSStat
} from "@schemanix/core";
import { decodeWinSegment, encodeHrefPath, encodeWinSegment } from "./codec.js";
import {
  hasOsProbeSegment,
  isFolderCoverProbeFilename,
  isTempSaveFilename
} from "./shield.js";

export type RecordsProjectionMode = "files" | "dirs";
export type JsonProjectionMode = "files" | "dirs";

export interface WebDavProjectionOptions {
  osExtensions?: boolean;
  recordsAs?: RecordsProjectionMode;
  jsonAs?: JsonProjectionMode;
  showFields?: boolean;
}

export interface NormalizedProjectionOptions {
  osExtensions: boolean;
  recordsAs: RecordsProjectionMode;
  jsonAs: JsonProjectionMode;
  showFields: boolean;
}

export function normalizeProjectionOptions(
  opts: WebDavProjectionOptions = {}
): NormalizedProjectionOptions {
  const recordsMode: RecordsProjectionMode = opts.recordsAs === "dirs" ? "dirs" : "files";
  return {
    osExtensions: opts.osExtensions ?? true,
    recordsAs: recordsMode,
    jsonAs: opts.jsonAs === "dirs" ? "dirs" : "files",
    showFields: Boolean(opts.showFields)
  };
}

export interface ProjectedEntry {
  vfsName: string;
  vfsPath: string;
  osName: string;
  isCollection: boolean;
  syntheticExt: string;
  stat: VFSStat;
}

export type ResolvedOsResource =
  | { kind: "probe" }
  | {
      kind: "temp";
      parentVfsPath: string;
      parentOsSegments: string[];
      fileName: string;
      parentViaFieldsView: boolean;
    }
  | {
      kind: "fields-root";
      parentVfsPath: string;
      osSegments: string[];
      mtime: Date;
    }
  | {
      kind: "vfs";
      vfsPath: string;
      osSegments: string[];
      isCollection: boolean;
      syntheticExt: string;
      stat: VFSStat;
      viaFieldsView: boolean;
      insideJsonDoc: boolean;
      hasJsonCollectionAncestor: boolean;
    }
  | {
      kind: "missing";
      parentVfsPath: string;
      parentStat: VFSStat | null;
      parentOsSegments: string[];
      leafOsSegment: string;
      candidateVfsPath: string;
      parentViaFieldsView: boolean;
    };

export function inferContentType(osName: string, isCollection: boolean, stat?: VFSStat): string {
  if (isCollection) return "httpd/unix-directory";
  const mime = stat?.metadata?.mimeType;
  if (typeof mime === "string" && mime) {
    const isBinary =
      stat?.metadata?.binary === true ||
      /^(image|audio|video)\//i.test(mime) ||
      /^application\/octet-stream/i.test(mime);
    if (isBinary || mime.includes("charset")) return mime;
    return `${mime}; charset=utf-8`;
  }
  if (stat?.metadata?.binary === true) {
    return "application/octet-stream";
  }
  const lower = osName.toLowerCase();
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) {
    return "application/javascript; charset=utf-8";
  }
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "application/yaml; charset=utf-8";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html; charset=utf-8";
  if (lower.endsWith(".md")) return "text/markdown; charset=utf-8";
  if (lower.endsWith(".txt") || lower.endsWith(".log") || stat?.modeTag?.startsWith("f:")) {
    return "text/plain; charset=utf-8";
  }
  return "application/octet-stream";
}

export function determineSyntheticExtension(
  vfsName: string,
  stat: Pick<VFSStat, "type" | "modeTag" | "metadata">,
  osExtensions: boolean
): string {
  if (!osExtensions || stat.type !== "file") return "";

  const metaExt = stat.metadata?.extension;
  if (typeof metaExt === "string" && metaExt.trim()) {
    const ext = metaExt.startsWith(".") ? metaExt : `.${metaExt}`;
    return vfsName.toLowerCase().endsWith(ext.toLowerCase()) ? "" : ext;
  }

  if (isJsonModeTag(stat.modeTag)) {
    return vfsName.toLowerCase().endsWith(".json") ? "" : ".json";
  }

  if (stat.modeTag === "f:rw" || stat.modeTag === "f:ro") {
    if (vfsName.startsWith(".")) return "";
    if (/\.[A-Za-z0-9]{1,10}$/.test(vfsName)) return "";
    return ".txt";
  }

  return "";
}

function isExpandableRecord(
  stat: Pick<VFSStat, "type" | "modeTag" | "metadata">,
  recordsAs: RecordsProjectionMode
): boolean {
  if (recordsAs !== "dirs" || stat.type !== "file") return false;
  if (!isJsonModeTag(stat.modeTag)) return false;
  return stat.metadata?.kind === "record";
}

function entryToStat(entry: VFSDirEntry): VFSStat {
  return {
    type: entry.type,
    size: entry.size ?? -1,
    mtime: entry.mtime ?? new Date(0),
    modeTag: entry.modeTag,
    owner: entry.owner,
    metric: entry.metric,
    metadata: entry.metadata,
    entityId: entry.entityId,
    target: entry.target
  };
}

function projectNode(
  vfsName: string,
  vfsPath: string,
  parentVfsPath: string,
  stat: VFSStat,
  viaFieldsView: boolean,
  insideJsonDoc: boolean,
  opts: NormalizedProjectionOptions
): ProjectedEntry {
  const expandAsDir =
    stat.type === "directory" ||
    (stat.type === "file" &&
      isJsonModeTag(stat.modeTag) &&
      (opts.jsonAs === "dirs" || viaFieldsView || insideJsonDoc)) ||
    isExpandableRecord(stat, opts.recordsAs);
  void parentVfsPath;

  if (expandAsDir) {
    return {
      vfsName,
      vfsPath,
      osName: encodeWinSegment(vfsName),
      isCollection: true,
      syntheticExt: "",
      stat
    };
  }

  const syntheticExt = determineSyntheticExtension(vfsName, stat, opts.osExtensions);
  return {
    vfsName,
    vfsPath,
    osName: `${encodeWinSegment(vfsName)}${syntheticExt}`,
    isCollection: false,
    syntheticExt,
    stat
  };
}

/**
 * Lists a VFS directory and projects each entry into its single-kind OS representation,
 * dereferencing symlinks and resolving deferred JSON sizes.
 */
export async function listProjectedDirectory(
  vfs: SchemanixFileSystem,
  dirVfsPath: string,
  viaFieldsView: boolean,
  opts: NormalizedProjectionOptions,
  signal?: AbortSignal,
  insideJsonDoc = false
): Promise<ProjectedEntry[]> {
  const rawEntries = await vfs.readdir(dirVfsPath, signal);
  const out: ProjectedEntry[] = [];

  for (const entry of rawEntries) {
    const childVfsPath = joinPath(dirVfsPath, entry.name);
    let effectiveStat: VFSStat;

    const needsStat =
      entry.type === "symlink" ||
      (entry.type === "file" &&
        (isJsonModeTag(entry.modeTag) || entry.metadata?.binary === true) &&
        (entry.size === undefined || entry.size <= 0));

    if (needsStat) {
      try {
        effectiveStat = await vfs.stat(childVfsPath, signal);
      } catch (err) {
        if (
          err instanceof VFSError &&
          (err.code === "ENOENT" || err.code === "ELOOP" || err.code === "ENOTDIR")
        ) {
          continue;
        }
        throw err;
      }
    } else {
      effectiveStat = entryToStat(entry);
    }

    out.push(
      projectNode(
        entry.name,
        childVfsPath,
        dirVfsPath,
        effectiveStat,
        viaFieldsView,
        insideJsonDoc,
        opts
      )
    );
  }

  return out;
}

/**
 * Lists the virtual `.fields/` root directory containing all `j:*` file entries in `parentVfsPath`.
 */
export async function listFieldsRootEntries(
  vfs: SchemanixFileSystem,
  parentVfsPath: string,
  signal?: AbortSignal
): Promise<ProjectedEntry[]> {
  const rawEntries = await vfs.readdir(parentVfsPath, signal);
  const out: ProjectedEntry[] = [];

  for (const entry of rawEntries) {
    const childVfsPath = joinPath(parentVfsPath, entry.name);
    let st: VFSStat;
    if (entry.type === "symlink") {
      try {
        st = await vfs.stat(childVfsPath, signal);
      } catch (err) {
        if (err instanceof VFSError && (err.code === "ENOENT" || err.code === "ELOOP")) {
          continue;
        }
        throw err;
      }
    } else {
      st = entryToStat(entry);
    }

    if (st.type === "file" && isJsonModeTag(st.modeTag)) {
      out.push({
        vfsName: entry.name,
        vfsPath: childVfsPath,
        osName: encodeWinSegment(entry.name),
        isCollection: true,
        syntheticExt: "",
        stat: st
      });
    }
  }

  return out;
}

function buildMissingCandidateVfsPath(
  parentVfsPath: string,
  parentStat: VFSStat,
  leafOsSegment: string,
  parentViaFieldsView: boolean,
  hasJsonCollectionAncestor: boolean,
  opts: NormalizedProjectionOptions
): string {
  let baseSegment = leafOsSegment;
  const parentIsExpandedJsonDoc =
    parentViaFieldsView || (parentStat.type === "file" && isJsonModeTag(parentStat.modeTag));
  if (opts.osExtensions) {
    if (parentIsExpandedJsonDoc) {
      if (/\.(txt|json)$/i.test(baseSegment)) {
        baseSegment = baseSegment.replace(/\.(txt|json)$/i, "");
      }
    } else if (
      hasJsonCollectionAncestor &&
      parentStat.modeTag !== undefined &&
      /\.json$/i.test(baseSegment)
    ) {
      baseSegment = baseSegment.slice(0, -5);
    }
  }
  return joinPath(parentVfsPath, decodeWinSegment(baseSegment));
}

/**
 * Maps an OS WebDAV path (decoded URL segments) onto Schemanix VFS, handling
 * Explorer Shield probes, temp-save staging paths, `.fields/` views, symlinks,
 * and `--os-extensions` / `--records-as=dirs` / `--json-as=dirs`.
 */
export async function resolveOsPath(
  osSegments: ReadonlyArray<string>,
  vfs: SchemanixFileSystem,
  opts: NormalizedProjectionOptions,
  signal?: AbortSignal
): Promise<ResolvedOsResource> {
  if (hasOsProbeSegment(osSegments, { allowFolderCover: true })) {
    return { kind: "probe" };
  }

  const rootStat = await vfs.stat("/", signal);
  if (osSegments.length === 0) {
    return {
      kind: "vfs",
      vfsPath: "/",
      osSegments: [],
      isCollection: true,
      syntheticExt: "",
      stat: rootStat,
      viaFieldsView: false,
      insideJsonDoc: false,
      hasJsonCollectionAncestor: isJsonModeTag(rootStat.modeTag)
    };
  }

  let curVfsPath = "/";
  let curStat = rootStat;
  let curIsCollection = true;
  let curSyntheticExt = "";
  let viaFieldsView = false;
  let insideJsonDoc = false;
  let inFieldsRoot = false;
  let hasJsonCollectionAncestor = isJsonModeTag(rootStat.modeTag);

  for (let i = 0; i < osSegments.length; i++) {
    const seg = osSegments[i];
    const isLast = i === osSegments.length - 1;

    if (!curIsCollection) {
      return {
        kind: "missing",
        parentVfsPath: curVfsPath,
        parentStat: null,
        parentOsSegments: osSegments.slice(0, i),
        leafOsSegment: seg,
        candidateVfsPath: joinPath(curVfsPath, decodeWinSegment(seg)),
        parentViaFieldsView: viaFieldsView || insideJsonDoc
      };
    }

    if (isLast && !inFieldsRoot && isTempSaveFilename(seg)) {
      return {
        kind: "temp",
        parentVfsPath: curVfsPath,
        parentOsSegments: osSegments.slice(0, i),
        fileName: seg,
        parentViaFieldsView: viaFieldsView || insideJsonDoc
      };
    }

    if (isFolderCoverProbeFilename(seg)) {
      if (!isLast || inFieldsRoot || viaFieldsView || insideJsonDoc || curStat.type === "file") {
        return { kind: "probe" };
      }
      if (curStat.metadata?.folderCover === false) {
        return { kind: "probe" };
      }
      if (curStat.metadata?.folderCover === true) {
        const directCandidate = joinPath(curVfsPath, decodeWinSegment(seg));
        let directStat: VFSStat | null = null;
        try {
          directStat = await vfs.stat(directCandidate, signal);
        } catch (err) {
          if (
            !(
              err instanceof VFSError &&
              (err.code === "ENOENT" || err.code === "ENOTDIR")
            )
          ) {
            throw err;
          }
        }
        if (directStat && directStat.type === "file") {
          const projected = projectNode(
            decodeWinSegment(seg),
            directCandidate,
            curVfsPath,
            directStat,
            viaFieldsView,
            insideJsonDoc,
            opts
          );
          if (projected.osName.toLowerCase() === seg.toLowerCase()) {
            curVfsPath = projected.vfsPath;
            curStat = projected.stat;
            curIsCollection = projected.isCollection;
            curSyntheticExt = projected.syntheticExt;
            continue;
          }
        }
        return { kind: "probe" };
      }
    }

    if (inFieldsRoot) {
      const fieldsEntries = await listFieldsRootEntries(vfs, curVfsPath, signal);
      const match =
        fieldsEntries.find((e) => e.osName === seg) ??
        fieldsEntries.find((e) => `${e.osName}.json` === seg);

      if (!match) {
        return {
          kind: "missing",
          parentVfsPath: curVfsPath,
          parentStat: null,
          parentOsSegments: osSegments.slice(0, i),
          leafOsSegment: seg,
          candidateVfsPath: joinPath(curVfsPath, decodeWinSegment(seg)),
          parentViaFieldsView: true
        };
      }

      curVfsPath = match.vfsPath;
      curStat = match.stat;
      curIsCollection = true;
      curSyntheticExt = "";
      viaFieldsView = true;
      insideJsonDoc = true;
      inFieldsRoot = false;
      hasJsonCollectionAncestor = true;
      continue;
    }

    let projectedEntries: ProjectedEntry[] | null = null;
    try {
      projectedEntries = await listProjectedDirectory(
        vfs,
        curVfsPath,
        viaFieldsView,
        opts,
        signal,
        insideJsonDoc
      );
    } catch (err) {
      if (err instanceof VFSError && (err.code === "ENOTDIR" || err.code === "ENOENT")) {
        projectedEntries = null;
      } else {
        throw err;
      }
    }

    const matched = projectedEntries?.find((entry) => entry.osName === seg);
    if (matched) {
      curVfsPath = matched.vfsPath;
      curStat = matched.stat;
      curIsCollection = matched.isCollection;
      curSyntheticExt = matched.syntheticExt;
      if (matched.stat.type === "file" && matched.isCollection) {
        insideJsonDoc = true;
      }
      if (isJsonModeTag(matched.stat.modeTag)) {
        hasJsonCollectionAncestor = true;
      }
      continue;
    }

    // Never fall through to unenumerated vfs.stat() probes for folder.jpg / folder.gif
    if (isFolderCoverProbeFilename(seg)) {
      return { kind: "probe" };
    }

    // Virtual `.fields/` directory fallback (only if no real `.fields` entry matched above)
    if (seg === ".fields" && !viaFieldsView && !insideJsonDoc) {
      if (isLast) {
        return {
          kind: "fields-root",
          parentVfsPath: curVfsPath,
          osSegments: osSegments.slice(0, i + 1),
          mtime: curStat.mtime
        };
      }
      inFieldsRoot = true;
      continue;
    }

    // Fallback for autofs-style unenumerated entries (/home/<creator>, /search/by-id/<id>, etc.)
    const decoded = decodeWinSegment(seg);
    const directCandidate = joinPath(curVfsPath, decoded);
    let directStat: VFSStat | null = null;
    try {
      directStat = await vfs.stat(directCandidate, signal);
    } catch (err) {
      if (
        !(
          err instanceof VFSError &&
          (err.code === "ENOENT" || err.code === "ENOTDIR")
        )
      ) {
        throw err;
      }
    }

    if (directStat) {
      const projected = projectNode(
        decoded,
        directCandidate,
        curVfsPath,
        directStat,
        viaFieldsView,
        insideJsonDoc,
        opts
      );
      if (projected.osName === seg || (projected.syntheticExt === "" && decodeWinSegment(seg) === decoded)) {
        curVfsPath = projected.vfsPath;
        curStat = projected.stat;
        curIsCollection = projected.isCollection;
        curSyntheticExt = projected.syntheticExt;
        if (projected.stat.type === "file" && projected.isCollection) {
          insideJsonDoc = true;
        }
        if (isJsonModeTag(projected.stat.modeTag)) {
          hasJsonCollectionAncestor = true;
        }
        continue;
      }
    } else if (opts.osExtensions) {
      const dotIdx = decoded.lastIndexOf(".");
      if (dotIdx > 0) {
        const strippedName = decoded.slice(0, dotIdx);
        const strippedCandidate = joinPath(curVfsPath, strippedName);
        let strippedStat: VFSStat | null = null;
        try {
          strippedStat = await vfs.stat(strippedCandidate, signal);
        } catch (err) {
          if (
            !(
              err instanceof VFSError &&
              (err.code === "ENOENT" || err.code === "ENOTDIR")
            )
          ) {
            throw err;
          }
        }
        if (strippedStat) {
          const projected = projectNode(
            strippedName,
            strippedCandidate,
            curVfsPath,
            strippedStat,
            viaFieldsView,
            insideJsonDoc,
            opts
          );
          if (projected.osName === seg) {
            curVfsPath = projected.vfsPath;
            curStat = projected.stat;
            curIsCollection = projected.isCollection;
            curSyntheticExt = projected.syntheticExt;
            if (projected.stat.type === "file" && projected.isCollection) {
              insideJsonDoc = true;
            }
            if (isJsonModeTag(projected.stat.modeTag)) {
              hasJsonCollectionAncestor = true;
            }
            continue;
          }
        }
      }
    }

    if (isLast) {
      return {
        kind: "missing",
        parentVfsPath: curVfsPath,
        parentStat: curStat,
        parentOsSegments: osSegments.slice(0, i),
        leafOsSegment: seg,
        candidateVfsPath: buildMissingCandidateVfsPath(
          curVfsPath,
          curStat,
          seg,
          viaFieldsView || insideJsonDoc,
          hasJsonCollectionAncestor,
          opts
        ),
        parentViaFieldsView: viaFieldsView || insideJsonDoc
      };
    }

    return {
      kind: "missing",
      parentVfsPath: curVfsPath,
      parentStat: null,
      parentOsSegments: osSegments.slice(0, i),
      leafOsSegment: seg,
      candidateVfsPath: joinPath(curVfsPath, decoded),
      parentViaFieldsView: viaFieldsView || insideJsonDoc
    };
  }

  if (
    !curIsCollection &&
    (curStat.size < 0 ||
      (curStat.size === 0 &&
        (isJsonModeTag(curStat.modeTag) || curStat.metadata?.binary === true)))
  ) {
    curStat = await vfs.stat(curVfsPath, signal);
  }

  return {
    kind: "vfs",
    vfsPath: curVfsPath,
    osSegments: [...osSegments],
    isCollection: curIsCollection,
    syntheticExt: curSyntheticExt,
    stat: curStat,
    viaFieldsView,
    insideJsonDoc,
    hasJsonCollectionAncestor
  };
}

/**
 * Computes the destination VFS path when renaming or copying a resolved source resource.
 */
export function resolveDestinationVfsPathForTransfer(
  sourceSyntheticExt: string,
  destResolved: ResolvedOsResource
): string | null {
  if (destResolved.kind === "vfs") {
    return destResolved.vfsPath;
  }
  if (destResolved.kind !== "missing" || !destResolved.parentStat) {
    return null;
  }

  const { parentVfsPath, leafOsSegment, candidateVfsPath } = destResolved;
  if (sourceSyntheticExt) {
    const extLower = sourceSyntheticExt.toLowerCase();
    const trimmed = leafOsSegment.toLowerCase().endsWith(extLower)
      ? leafOsSegment.slice(0, -sourceSyntheticExt.length)
      : leafOsSegment;
    return joinPath(parentVfsPath, decodeWinSegment(trimmed));
  }

  if (sourceSyntheticExt === "" && !destResolved.parentViaFieldsView) {
    return joinPath(parentVfsPath, decodeWinSegment(leafOsSegment));
  }

  return candidateVfsPath;
}

export function buildResourceHref(
  segments: ReadonlyArray<string>,
  isCollection: boolean,
  mountPrefix = ""
): string {
  return encodeHrefPath(segments, isCollection, mountPrefix);
}
