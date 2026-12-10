# Schemanix Implementation Plan & Roadmap

This document outlines the phased development roadmap, workspace package milestones, prerequisite enhancements, and verification criteria for **Schemanix**.

---

## 📅 Roadmap Overview

```
Pre-Phase: Monorepo Scaffold & aid-getopt POSIX Mode
   │
   ▼
Session 1: Core VFS + Pluggable Shell + Read-Only AID Driver + Node CLI
   │
   ▼
Session 2: Mutation Engine, Atomic Rename & js-yaml Card CRUD
   │
   ▼
Session 3: Rate Limiter, Cross-Adventure Copy & /local Host Sync
   │
   ▼
Session 4: Xterm.js Scoped Browser Modal & AID-QoL-Tool Integration
   │
   ▼
Session 4.5: Unix Toolkit, /home & /search Scopes & Emacs Readline (Completed)
   │
   ▼
Session 5: Unified JSON-Tree VFS, Verbatim Titles & GraphQL-Native Schema (Completed)
   │
   ▼
Session 5.5: Relative JSON-Tree Operations, Batch Refactor Tools & Live Modal UX
   │
   ▼
Session 6: Localhost WebDAV Server & WinFsp/rclone Explorer Mount (Route A)
```

---

## 🎯 Phase Breakdown

### Pre-Phase: Workspace Scaffolding & `aid-getopt` POSIX Mode
*Goal: Establish compiler-enforced package boundaries and add opt-in POSIX flag parsing to `aid-getopt` without affecting deployed AI Dungeon scripts.*

- [x] **Milestone 0.1: `aid-getopt` Opt-In POSIX Mode (`c:\git\aid-getopt`)**
  - Keep **default mode as `"aid"`** (`{ mode: "aid" }`) so `Entity-Cards`, `Inner-Entity`, and all existing AI Dungeon scripts require **zero changes or rereleases**.
  - Add opt-in **`{ mode: "posix" }`** to `AIDGetopt.getopt()`:
    - Bypass AI Dungeon Say/Do dialogue unwrapping and trailing punctuation stripping (preserving literal `.`, `..`, and path operands).
    - Enable POSIX short-flag clustering (`-la` ➔ `-l -a`, `-rf` ➔ `-r -f`, `-n5` ➔ `-n 5`).
    - Require `--` prefix for multi-character long options (`--help`, `--force`) while keeping single-dash strictly for short flags.
  - Add unit tests verifying 100% backward compatibility in `"aid"` mode alongside new `"posix"` mode tests.
- [x] **Milestone 0.2: Option A Monorepo Workspace Setup (`c:\git\schemanix`)**
  - Configure root `package.json` with `workspaces: ["packages/*"]`, shared `tsconfig.base.json`, and bundler/test runner (`tsup` + `vitest`).
  - Scaffold isolated packages:
    - `packages/core` (`@schemanix/core`)
    - `packages/shell` (`@schemanix/shell`)
    - `packages/driver-aid` (`@schemanix/driver-aid`)
    - `packages/cli` (`@schemanix/cli`)
    - `packages/web` (`@schemanix/web`)

---

### Session 1: Read-Only VFS, Pluggable Shell & Node CLI MVP
*Goal: Browse, navigate, search, and inspect AI Dungeon adventures, scenarios, and story cards interactively from a terminal.*

- [x] **Milestone 1.1: Core VFS Kernel & Inode Cache (`@schemanix/core`)**
  - Define full async `SchemanixFileSystem` syscall contract (`stat`, `lstat`, `readdir`, `readFile`, `writeFile`, `rename`, `unlink`, `mkdir`, `rmdir`, `symlink`, `readlink`) and POSIX error classes (`ENOENT`, `ENOTDIR`, `EISDIR`, `EROFS`, `ENOTSUP`).
  - Implement Path & Symlink Resolver (`/`, `~`, `.`, `..`, symlink loop protection) and Mount Registry.
  - Implement LRU Inode Cache with configurable TTL and `virtualPath ➔ backendId` mapping.
  - Define protocol-neutral `HttpTransport` and `GraphQLTransport` interfaces.
- [x] **Milestone 1.2: AI Dungeon Driver Read-Only Operations (`@schemanix/driver-aid`)**
  - Implement pure ESM/TS `AidDriver` (zero Node-only dependencies; injects `x-gql-operation-name` header and hard-blocks `publishScenario`).
  - Implement `/adventures` and `/scenarios` directory listings (`search` query) with collision-safe `Slug--shortId` naming and raw `shortId` resolution.
  - Implement `/adventures/:id/cards` (`storyCards` with duplicate-title disambiguation `Guard__2.yaml`, plus virtual `pinned/` and `by-type/:type/` symlink views).
  - Implement `/adventures/:id/context` (`memory.txt`, `authors_note.txt`, `instructions.txt`) and `history.log`.
  - Implement `/scenarios/:id` (`prompt.txt`, `context/`, `cards/`, and editable `scripts/*.js` targeting draft state `viewPublished: false`).
- [x] **Milestone 1.3: Pluggable Shell Interpreter & Read Builtins (`@schemanix/shell`)**
  - Define normalized **Shell IR** (`ShellStatement`, `ShellPipeline`, `ShellCommand`) and `ShellParser` adapter interface.
  - Implement default `UnbashParser` (`unbash`), glob expansion (`picomatch`), and `aid-getopt` (`{ mode: "posix" }`) integration.
  - Implement async pipeline (`|`), environment variables (`$PWD`, `$USER`), and `AbortSignal` (`Ctrl+C`) propagation.
  - Implement read/navigation builtins: `pwd`, `cd`, `ls` (`-l`, `-a`, `-la`), `cat`, `grep` (`-i`, `-n`, `-r`), `echo`, `clear`, `history`, `help`.
- [x] **Milestone 1.4: Desktop Node CLI Harness (`@schemanix/cli`)**
  - Implement `snx` / `schemanix` REPL using `node:readline` and Node `fetch` transport (reading `.env` / `AID_TOKEN`).
  - **Verification**: Run automated unit tests against mock GraphQL transport + live smoke test browsing `/adventures`, `ls -la`, `cd cards/by-type`, `cat *.yaml`, and `grep`.

---

### Session 2: Mutation Engine, Atomic Rename & Card CRUD
*Goal: Support full create, update, rename, and delete operations across story cards, context files, and scenario draft scripts.*

- [x] **Milestone 2.1: Story Card YAML Engine & Mutation Syscalls (`@schemanix/driver-aid` + `aid-connector/sdk`)**
  - Integrate **`js-yaml`** (`load` / `dump`) supporting both Node ESM and browser `window.jsyaml` (plus case-insensitive YAML field aliases).
  - Share GraphQL queries/mutations and `BrowserAidAuth` via `aid-connector/sdk` and `aid-connector/browser-auth`.
  - Implement `writeFile` on `.../cards/:name.yaml` ➔ resolves existing `card.id` for `updateStoryCard`, or dispatches `createStoryCard` for new files.
  - Implement atomic `rename` on `.../cards/:old.yaml` ➔ updates `card.title` (or `card.type` when moved across `by-type/` folders, or `isPinned` for `pinned/`) in a single GraphQL mutation without destroying `card.id`.
  - Implement `unlink` on `.../cards/:name.yaml` ➔ commits `deleteStoryCard` (or unpins when unlinking inside `pinned/`) and invalidates directory cache.
- [x] **Milestone 2.2: Context & Scenario Script Editing**
  - Implement `writeFile` on adventure `memory.txt`, `authors_note.txt`, `instructions.txt`, `story_summary.txt`, and `gameState.json` (`updateAdventurePlot` / `updateAdventureState`).
  - Implement `writeFile` on scenario draft `prompt.txt`, context files, and `scripts/{sharedLibrary,onInput,onModelContext,onOutput}.js` (`updateScenario` / `updateScenarioScripts` with `viewPublished: false`).
- [x] **Milestone 2.3: Mutating Shell Builtins, Redirection & Editor (`@schemanix/shell` & `@schemanix/cli`)**
  - Implement output redirection (`>` overwrite and `>>` append).
  - Implement `rm` (defaulting to `-i` interactive confirmation unless `-f` is passed), `mv` (calling atomic `rename()` when on same mount), `cp`, and `touch`.
  - Implement in-terminal / external `$EDITOR` command (`edit <file>` / `nano <file>`).
  - **Verification**: Created a test card via redirection, renamed it with `mv` (verified `card.id` was preserved), and deleted it with `rm -f` on live testbed `SZ1zBOCRiLjj`.

---

### Session 3: Rate Limiter, Bulk Operations & `/local` Host Sync
*Goal: High-productivity batch workflows: cross-adventure lore cloning, local backups, and script deployment.*

- [x] **Milestone 3.1: Token-Bucket Rate Limiter & Progress Reporting (`@schemanix/core`)**
  - Implement concurrency-limited token-bucket queue for mutating driver calls with `Ctrl+C` cancellation and live terminal progress indicators.
- [x] **Milestone 3.2: Cross-Adventure & Scenario Cloning (`cp -r`)**
  - Support batch copying cards across scenarios and adventures (`cp /scenarios/Fantasy_Core/cards/*.yaml /adventures/active/cards/`).
- [x] **Milestone 3.3: Host `/local` Mount & Import/Export**
  - In `@schemanix/cli`: Implement `NodeLocalFsDriver` mounted at `/local` so `cp -r /adventures/active/cards/* /local/backup/` syncs directly with host disk.
  - In `@schemanix/web`: Implement `BrowserLocalFsDriver` using Chromium's `showDirectoryPicker()` (with `.zip`/`.yaml` download & drag-and-drop upload fallback) plus convenience `export` / `import` commands.

---

### Session 4: Scoped Xterm.js Modal & `AID-QoL-Tool` Integration
*Goal: Seamless, zero-conflict terminal modal inside the AI Dungeon web client.*

- [x] **Milestone 4.1: Scoped Xterm.js & Readline Controller (`@schemanix/web`)**
  - Bundle `@xterm/xterm`, `@xterm/addon-fit`, inline scoped `xterm.css`, and an async Readline controller supporting history (`↑`/`↓`), cursor editing, `Ctrl+C`, and VFS `Tab` completion.
- [x] **Milestone 4.2: Draggable Modal Host & Key-Trap Isolation**
  - Mount inside a floating, resizable dark-themed modal with `keydown`/`keyup` event propagation trapping so typing never leaks into AI Dungeon's React UI.
  - Lazy-load terminal UI on global hotkey toggle (default: ``Alt+Ctrl+` ``).
- [x] **Milestone 4.3: `AID-QoL-Tool` Submodule & Live Session Hook**
  - Wire Firebase token retrieval via `DevBridgeModule` / IndexedDB and dynamically bind `/adventures/active` to the current URL shortId.
  - Add Apollo cache sync / open-drawer overwrite warning when mutating the currently open adventure.
  - **Verification**: Full end-to-end browser test inside AI Dungeon.

---

### Session 4.5: Scope Redesign, Unix Toolkit & Emacs Readline (`[Done]`)
*Goal: Align VFS root namespaces with API scopes and complete interactive shell ergonomics based on live AI Dungeon testing.*

- [x] **Milestone 4.5.1: Scope Redesign (`/home`, `/search`, `/bin`, `/etc`, `~/trash`)**
  - Restructured root `/` around `home/`, `search/`, `bin/`, `etc/`, and `local/`.
  - Fixed `/scenarios` foreign-scenario leakage via `username` + `isCurrentUser: true`; added `autofs`-style public creator profiles at `/home/<creator>` and global lanes under `/search/scenarios/{popular,trending,newest,by-tag,query}` and `/search/by-id/<shortId>`.
  - Fixed trash enumeration via `contentFilters: ["deleted"]` and exposed top-level `~/trash/{adventures,scenarios}`.
  - Added single-file bind mounts in `@schemanix/core` backing `/etc` and persistent `~/.bashrc` (`localStorage` in Web, `~/.schemanix/storage.json` in CLI).
- [x] **Milestone 4.5.2: `ls` Extensions, Shortcuts & Unix Utilities**
  - Updated `ls` with multi-column TTY grid, always-on `owner`, 4-digit year + `-T`/`--full-time` (`YYYY-MM-DD-HH:MM:SS.TZ`), `-O`/`--stats` + `-v` verbose mode, `-s`/`--sort`, and `-w`/`--where` attribute filtering.
  - Added `cd -o [path]` (jump to owner's `/home/<creator>`) and POSIX `~<user>` tilde expansion + `Tab` completion.
  - Added `/bin`, `which`, `man`, `tree`, `find`, `stat`, `head`, `tail`, `wc`, `diff`, `hexdump`/`hd`, live-streaming `more`/`less`, `alias`/`unalias`/`source`, and GNU Emacs Readline (`Ctrl+P`, `Ctrl+N`, `Ctrl+R`, `Alt+B`/`F`/`D`, kill ring/`Ctrl+Y`).

---

## Cross-Cutting Contract: Unified JSON-Tree, Verbatim Titles & Bijective Renaming (Shell ↔ WebDAV ↔ Explorer)

Sessions 5 and 6 share a single VFS architectural contract so shell navigation, raw binary inspection (`aid-modules` CSCP frames), and desktop file managers (`rclone` + WinFsp over localhost WebDAV) compose without impedance mismatches or duplicate/broken renames.

### 1. Node Classes & `E2BIG` Boundary
- **`d:dir` (Unbounded / Structural Namespace Directories):**
  - Covers `/`, `/home`, `/search/...`, `~/adventures`, `~/scenarios`, `by-tag/`.
  - Navigable via `cd` / `ls` (`ls /home/*` expands cached/visited creators only).
  - Serialization (`cat /home`, `cat /search/scenarios/popular`) fails with POSIX **`E2BIG`** (*Result/collection too large*) rather than attempting multi-thousand-user array dumps; structural mount roots (`/`) return `EISDIR`.
- **`j:*` (`j:rw`, `j:ro`, `j:pub`, `j:unl`, `j:prv` — Bounded JSON Object & Array Nodes):**
  - Rendered with a distinct JSON-node ANSI color in interactive `ls` and `j:*` `modeTag` in `ls -l`.
  - **Dual semantics (File + Tree):**
    - `cd` / `ls` / `ls <node>/` traverses object keys or array elements (`0..N-1` or named records) uniformly via `@schemanix/core` kernel JSON-tree resolution across **all** mounts (AI Dungeon schema nodes, `profile`, `settings`, `gameState`, `storyCards`, individual cards, AND `*.json` files on `/local`).
    - `cat` / `/bin/json` / `/bin/yaml` / `less` / `nano` serializes the node or subtree directly as native JSON (with `-y` / YAML view in tools).
- **`f:rw` / `f:ro` (Scalar Primitive Leaves):**
  - Represents `string`, `number`, `boolean`, `null` leaves (`.../keys`, `.../value`, `.../authorsNote`, `.../scripts/onInput`, `.../isPinned`).
  - `cd` returns `ENOTDIR`.
  - `readFile` / `cat` / `hexdump` / `wc` / `nano` / `>` read and write **raw unescaped bytes/text** (zero surrounding quotes, zero JSON escaping, zero YAML block-folding)—preserving bit-exact CSCP 16-VS/zero-width carrier frames inside `keys`.
  - Writing to a typed leaf preserves existing scalar types (`"true"`/`"false"` ➔ boolean, numeric literals ➔ number on boolean/number leaves).

### 2. GraphQL-Native Schema Projection (Eliminating Synthetic Extensions & `snake_case`)
VFS paths map 1-to-1 to AI Dungeon's live GraphQL schema names:
- **`/home/<user>` (`j:ro` / `j:rw`):** `cat /home/<user>` returns user profile JSON; children include `profile`, `settings` *(self)*, `adventures`, `scenarios`, `trash` *(self)*, `.bashrc` *(self)*.
- **Adventure (`~/adventures/<Title>`, `j:*`):** `memory`, `authorsNote`, `instructions`, `storySummary`, `storyCardInstructions`, `storyCardStoryInformation`, `gameState` (`j:*` tree), `storyCards` (`j:*` ordered array), `scripts` (`attachedScripts`), `actionWindow`.
- **Scenario (`~/scenarios/<Title>`, `j:*`):** `prompt`, `plotEssentials`, `authorsNote`, `instructions`, `storySummary`, `storyCardInstructions`, `storyCardStoryInformation`, `storyCards` (`j:*` ordered array), `scripts/{sharedLibrary,onInput,onModelContext,onOutput}`.
- **Story Card (`.../storyCards/<Title>`, `j:*`):** Exact `StoryCard` GraphQL fields (`id`, `title`, `type`, `keys`, `value`, `description`, `isPinned`, `isSpoiler`, `showInStoryCards`, `useForCharacterCreation`, `factionName`, `updatedAt`), plus virtual `pinned/` and `by-type/` symlink views.

### 3. Verbatim Titles & Shell Quoting (Removing `s/ /_/g`)
- **Zero Underscore Mangling:** Preserve spaces, brackets, quotes, and punctuation in container and card titles (`[DEV] Auto-Cards Integration Testbed`, `She Chose You?!`, `Configure \nSystem Modules`). Map only VFS path-separator `/` ➔ `∕` (`U+2215`) and strip `\0`; disambiguate duplicate sibling titles deterministically (`Title__2`) via `InodeCache`.
- **Shell Rendering & Parsing:**
  - Interactive TTY `ls` applies GNU `shell-escape` quoting (`'She Chose You?!'`, `'Configure '$'\n''System Modules'`); piped `ls` and `ls -N` emit literal unquoted names (1-per-line when piped).
  - Add **`ls -U`** (*unsorted / underlying array order*, revealing true `storyCards[]` index order).
  - `Tab` completion escapes/quotes spaces and shell metacharacters cleanly; `UnbashParser` ignores backslash-escaped `\*`, `\?`, `\[` when detecting `hasUnquotedGlob`.

### 4. Explorer (WebDAV / WinFsp) Projection & Bijective Renaming Contract
Windows Explorer, WebDAV (`<D:collection/>`), and Windows NT (`FILE_ATTRIBUTE_DIRECTORY`) cannot represent one path as both a file and a folder simultaneously, and forbid `\/:*?"<>|`, control characters, and trailing dots/spaces in filenames. The OS bridge enforces four strict invariants:
1. **Single-Kind OS Projection:** WebDAV projects containers (`home`, `adventures`, `scenarios`, `<Adventure>`, `<Scenario>`, `storyCards`, `scripts`) as folders, and leaf records as files (`<Card>.json`, `gameState.json`, `profile.json`, `settings.json`, plus `.js`/`.txt` extensions when `--os-extensions` is enabled—on by default for Explorer/VS Code ergonomics), with optional `--cards-as=dirs` or `.fields/` view.
2. **Bijective Windows Character Codec (`encodeWinSegment` ↔ `decodeWinSegment`):** Applied **only at the WebDAV boundary** using reversible 1-to-1 fullwidth/symbol substitutes (`:` ↔ `：`, `?` ↔ `？`, `*` ↔ `＊`, `"` ↔ `＂`, `<` ↔ `＜`, `>` ↔ `＞`, `|` ↔ `｜`, `\` ↔ `＼`, `\n` ↔ `␊`, `\r` ↔ `␍`, trailing space ↔ `␠`, trailing `.` ↔ `．`) so Explorer `F2` renames round-trip losslessly back to exact ASCII titles in AI Dungeon.
3. **Four-Way Atomic Rename Consistency:**
   - **Shell `mv`:** Calls `vfs.rename()` ➔ single atomic `updateStoryCard` / `updateAdventureDetails` / `updateScenario` mutation preserving `id`/`shortId`.
   - **Explorer `F2` (`MOVE`):** Decodes Windows segment, strips projected OS extension (e.g. `.json`), enforces `Overwrite: F` / `EEXIST` collision safety, and calls `vfs.rename()`.
   - **Field/JSON `title` write (`> title` or editing `"title"` in JSON/YAML):** Mutates `title` on the backend and invalidates parent `readdir` cache so the sibling entry name updates cleanly.
   - **Editor Safe-Save Swap (`PUT` temp + `MOVE`):** Writes matching temp patterns (`.Card.json.tmp`, `Card.json~`, `*.swp`, `~$*`) stay in an in-memory WebDAV staging buffer and commit as one atomic `vfs.writeFile` when `MOVE`d onto `Card.json`, preventing Story Card ID deletion/recreation.

---

### Session 5: Unified JSON-Tree VFS, Verbatim Titles & GraphQL-Native Schema (`[Done]`)
*Goal: Erase the line between schema records and filesystem trees across every mount, keep titles/fields verbatim, and move YAML into user-space tools.*

- [x] **Milestone 5.1: Kernel `E2BIG`, `j:*` Mode Tags & Universal JSON-Tree Lens (`@schemanix/core`)**
  - Add POSIX `E2BIG` error class (`VFSError.e2big`) and distinct `j:*` `modeTag` conventions.
  - Teach `SchemanixVFS` (`stat`, `lstat`, `readdir`, `readFile`, `writeFile`) to traverse into any `j:*` node or `*.json` file across all mounts (`/`, `/local`, `/etc`), returning raw unescaped leaf values and updating parent JSON atomically on leaf writes.
- [x] **Milestone 5.2: Verbatim Titles, Shell Quoting & `ls -U` (`@schemanix/driver-aid` & `@schemanix/shell`)**
  - Remove `s/ /_/g` mangling in `slug.ts` (preserving exact spaces/punctuation; `/` ➔ `∕`).
  - Add GNU `shell-escape` quoting on TTY `ls` (`-N` for literal), distinct ANSI color for `j:*` nodes, `ls -U` for array order, quoted/escaped `Tab` completion, and escaped-glob fix in `UnbashParser`.
- [x] **Milestone 5.3: GraphQL-Native Projection (`@schemanix/driver-aid`)**
  - Replace `.yaml` / `.txt` / `snake_case` synthetic names with exact GraphQL field names (`memory`, `plotEssentials`, `authorsNote`, `storySummary`, `instructions`, `gameState`, `storyCards/<Title>`, `scripts/{sharedLibrary,onInput,onModelContext,onOutput}`, `/home/<user>` JSON).
  - Throw `E2BIG` on bulk serialization attempts against unbounded collections (`/home`, `/search/...`).
- [x] **Milestone 5.4: `/bin/json`, `/bin/yaml` & Switchable Editor/Pager Mode (`@schemanix/shell` & `@schemanix/web`)**
  - Implement `/bin/json` (pretty JSON, `-r .path` raw extraction, array serialization on directories like `storyCards` in underlying order) and `/bin/yaml` (JSON ⇄ YAML conversion, `-j`).
  - Add `-y` / `--yaml` flag and live **`JSON ⇄ YAML` toggle** (`Alt+Y` in `nano`/`edit` modal; `y` key in `less`/`more`), saving edits cleanly back as native JSON.

---

### Session 5.5: Relative JSON-Tree Operations, Batch Refactor Tools & Live Modal UX (`[Done]`)
*Goal: Deepen `j:*` relative-path ergonomics, add rate-limited batch refactor & inspection utilities, and polish interactive pager/editor workflows before desktop WebDAV mounting.*

- [x] **Milestone 5.5.1 (5.5a): Relative `j:*` Operations & Batch Shell Utilities (`@schemanix/core` & `@schemanix/shell`)**
  - Support self-cloning and self-renaming from inside a `j:*` working directory (`cp . ../'Clone Title'`, `mv . ../'New Title'` with automatic `$PWD` re-sync).
  - Add multi-field atomic JSON mutation (`json -s .field=val -i .` / `patch`) so multiple fields on `.` or sibling cards commit in a single driver `writeFile`.
  - Extend `/bin/json` path evaluation with array projection and filtering (`json '.[].title' ..`, `json 'select(.isPinned)' storyCards`).
  - Add `pushd` / `popd` directory stack, recursive `diff -r` across `j:*` trees and mounts, rate-limited `sed -i` + `xargs`, and domain-neutral `/bin/zw` (`hd -u` Unicode / variation-selector carrier inspector).
- [x] **Milestone 5.5.2 (5.5b): Pager Search, Live Watch & Editor Diff Polish (`@schemanix/shell` & `@schemanix/web`)**
  - Add `/pattern` regex search (`n` / `N` navigation + match highlighting) inside `less`/`more` alongside the `y` JSON ⇄ YAML toggle.
  - Add `Alt+D` pre-save unified diff preview in the browser `nano`/`edit` modal before `Ctrl+S` commits.
  - Add `watch` and `tail -f` with `AbortSignal` (`Ctrl+C`) and per-tick VFS path cache invalidation for live inspection of `actionWindow` and `gameState` during gameplay; bump userscript to `v0.5.0`.

---

### Session 6: Localhost WebDAV Server & WinFsp/`rclone` Explorer Mount (Route A) (`[Done]`)
*Goal: Mount `SchemanixVFS` in Windows Explorer and desktop IDEs (VS Code, Notepad++) with zero native C++ binaries in the repository.*

- [x] **Milestone 6.1: Pure-TS WebDAV Protocol Server (`@schemanix/cli` / `@schemanix/webdav`)**
  - Implement RFC 4918 WebDAV server over built-in `node:http` bound strictly to `127.0.0.1`.
  - Support `OPTIONS`, `PROPFIND` (Depth `0`/`1`, XML multistatus), `GET`, `HEAD`, `PUT`, `MOVE` (`Overwrite` header + `vfs.rename`), `COPY`, `DELETE`, `MKCOL`, and in-memory `LOCK`/`UNLOCK`.
- [x] **Milestone 6.2: Explorer Shield, Bijective Codec & Atomic Safe-Save Buffer**
  - Short-circuit Windows/macOS metadata probes (`desktop.ini`, `Thumbs.db`, `autorun.inf`, `Folder.jpg`, `.DS_Store`, `._*`) in memory with `404`.
  - Apply the single-kind projection (`storyCards/<Card>.json`, `--os-extensions`, optional `--cards-as=dirs`), bijective Windows filename codec, symlink dereferencing, and in-memory temp-swap staging buffer for atomic editor saves.
- [x] **Milestone 6.3: `snx serve` & `snx mount [drive:]` CLI Commands (`@schemanix/cli`)**
  - Add `snx serve [--port 8765] [--read-only] [--os-extensions]` for standalone WebDAV access.
  - Add `snx mount [S:]` to start the loopback WebDAV server in-process and spawn `rclone mount` (`--vfs-cache-mode writes`, WinFsp backend) when `rclone` is available, unmounting cleanly on `Ctrl+C` (with `net use` / setup guidance fallback).

---

### Session 7: Cross-Driver Binary Media Assets & AID `~/images` Library (`[Complete]`)
*Goal: Provide a domain-neutral binary asset fetch & WebDAV projection contract in `@schemanix/core` and expose AI Dungeon's `imageLibrary` under `/home/<user>/images` across `play`, `beta`, and `alpha`.*

- [x] **Milestone 7.1 (Checkpoint 1): Core Binary Asset Helper, Cursor Pagination, WebDAV MIME Fix & Web `HttpTransport`**
  - Add domain-neutral `fetchBinaryAsset(transport, urls, signal)` and generic `collectCursorPages(...)` cursor pagination helper in `@schemanix/core` (`transport.ts`) with `AbortSignal` and POSIX `ENOENT`/`EACCES`/`EINTR` mapping (Rules 1, 4, 5).
  - Standardize `VFSStat.metadata` (`mimeType`, `extension`, `binary`) and update `inferContentType` in `@schemanix/cli` WebDAV `projection.ts` so binary assets never get `; charset=utf-8` appended.
  - Wire `HttpTransport` + `getWebOrigin` in `@schemanix/cli` (`driver-registry.ts`) and `@schemanix/web` (`aid-bridge.ts`, with `GM_xmlhttpRequest` fallback for cross-origin CDN fetches across `play`/`beta`/`alpha`).
- [x] **Milestone 7.2 (Checkpoint 2): `~/images` Read, Virtual Views & Binary Download (`@schemanix/driver-aid`)**
  - Add `drivers/aid/src/images.ts` with `imageLibrary` & `imageLibraryFacets` GraphQL queries, bounded `imageLibraryLimit` cursor pagination via `collectCursorPages` (default `200`, Rule 6), and TTL + in-flight dedupe metadata/blob caching.
  - Expose `/home/<user>/images/` (`facets`, `generated/`, `uploaded/`, `favorites/`, `collections/<name>/`, and collision-safe `<Title>` `j:rw` nodes with `<Title>/file` binary `f:ro` download via `fetchBinaryAsset`).
  - Add unit tests against mock GraphQL + `HttpTransport` and verify `play`/`beta`/`alpha` origin-agnostic behavior.
- [x] **Milestone 7.3 (Checkpoint 3): `~/images` Mutations — Rename, Favorite, Collections & Soft-Remove**
  - Implement atomic `rename` (`mv ~/images/<Old> ~/images/<New>`) via `updateImageLibraryImages` preserving `id` (Rule 2).
  - Implement `writeFile` updates for `favorite` and `collections` (`addToCollection`/`removeFromCollection`).
  - Implement `unlink` (`setImageLibraryRemoved(removed: true)` soft-delete on `~/images/<Title>` and `setImageLibraryFavorite(false)` on `favorites/<Title>`) and `rmdir` (`deleteImageLibraryCollection` on `collections/<Col>`) with cache invalidation (Rules 6, 7).
- [x] **Milestone 7.4 (Checkpoint 4): Binary Upload & In-Adventure `act/see`**
  - Verified `uploadAllowance` (`directUploadUrl`) via live probe (`PUT` raw binary with `Content-Type: image/*` returns `200 { filePath }`); wired binary `writeFile` uploads for `~/images/<name>`, `scenarios/<Title>/image` (`updateScenarioUpload` / `updateScenarioImage`), and `adventures/<Title>/image` (`updateAdventureUpload` / `updateAdventureImage`).
  - Verified `actionRequest({ type: "see" })` and `getImage` on an ephemeral draft adventure (`viewPublished: false`) and wired `adventures/<Title>/act/see` (supporting both prompt text and JSON `{ actionId, imageText }` regeneration, plus image fields on `actionWindow`/`act/last`).

---

### Future Horizons: Public-Knowledge & Archival Drivers (`[Planned]`)
*See [`docs/ROADMAP-DRIVERS.md`](docs/ROADMAP-DRIVERS.md) for full VFS tree specs, API throttling rules, and priority criteria (`👍` upvotes / sponsorships).*

- [ ] **`@schemanix/driver-arxiv`**: Scholarly preprints (`/papers/<id>/sections/`, `bibtex`, `versions/`, subject categories, ≤ 1 req/3s throttling).
- [ ] **`@schemanix/driver-archive`**: Internet Archive Digital Library (`/items/<id>/files/`, lazy per-page `_hocr_pageindex` OCR slices, collections).
- [ ] **`@schemanix/driver-wayback`**: Wayback Machine Temporal Web VFS (`/sites/<domain>/<path>/snapshots/`, `digest-index`, cross-era `diff -u`).
- [ ] **`@schemanix/driver-loc`**: Library of Congress & Chronicling America (`/collections/`, `/items/<id>/pages/`, `?fo=json` + IIIF manifests).
- [ ] **`@schemanix/driver-public-media`**: Public Radio & Public Television Archives (AAPB, IA TV News, PBS/NPR/PRX episodes, `segments/` time-sliced transcripts).

### Future Horizons: Cloud Storage & Media Drivers (`[Planned]`)
- [ ] **`@schemanix/driver-gdrive`**: Google Drive API v3 (`files`, folders `d:dir`, shortcuts as symlinks, binary `?alt=media` reads & multipart/resumable uploads, `mv` via `addParents`/`removeParents`, `/trash/`, `/search/`), enabling `cp` between Drive photo directories and AI Dungeon (`~/images`, `~/scenarios/<Title>/image`).

---

## 🔒 Safety & Guardrail Checklist

All development must strictly adhere to **[GOLDEN_RULES.md](GOLDEN_RULES.md)**:
1. **Zero Domain Leakage**: `@schemanix/core` and `@schemanix/shell` never import driver-specific entities (Rule 1).
2. **Atomic Identity Preservation**: `mv` uses `rename()` rather than destructive `create + delete` on same-driver moves (Rule 2).
3. **Collision-Safe Filenames**: Duplicate entity titles never clobber each other in `readdir` or `writeFile` (Rule 3).
4. **Universal Runtime Compatibility**: Zero Node-only imports in `core`, `shell`, or `driver-aid`; lightweight zero-bloat dependencies (Rule 4).
5. **Rate Limit Defense**: Bulk operations always route through the token-bucket queue with `AbortSignal` support (Rule 6).
6. **Destructive Confirmation & Draft Safety**: `rm` defaults to `-i` confirmation; `publishScenario` is hard-blocked unless explicitly forced, targeting `viewPublished: false` drafts by default (Rule 7).
