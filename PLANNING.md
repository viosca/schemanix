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

- [ ] **Milestone 4.1: Scoped Xterm.js & Readline Controller (`@schemanix/web`)**
  - Bundle `@xterm/xterm`, `@xterm/addon-fit`, inline scoped `xterm.css`, and an async Readline controller supporting history (`↑`/`↓`), cursor editing, `Ctrl+C`, and VFS `Tab` completion.
- [ ] **Milestone 4.2: Draggable Modal Host & Key-Trap Isolation**
  - Mount inside a floating, resizable dark-themed modal with `keydown`/`keyup` event propagation trapping so typing never leaks into AI Dungeon's React UI.
  - Lazy-load terminal UI on global hotkey toggle (default: ``Alt+Ctrl+` ``).
- [ ] **Milestone 4.3: `AID-QoL-Tool` Submodule & Live Session Hook**
  - Wire Firebase token retrieval via `DevBridgeModule` / IndexedDB and dynamically bind `/adventures/active` to the current URL shortId.
  - Add Apollo cache sync / open-drawer overwrite warning when mutating the currently open adventure.
  - **Verification**: Full end-to-end browser test inside AI Dungeon.

---

## 🔒 Safety & Guardrail Checklist

All development must strictly adhere to **[GOLDEN_RULES.md](GOLDEN_RULES.md)**:
1. **Zero Domain Leakage**: `@schemanix/core` and `@schemanix/shell` never import driver-specific entities (Rule 1).
2. **Atomic Identity Preservation**: `mv` uses `rename()` rather than destructive `create + delete` on same-driver moves (Rule 2).
3. **Collision-Safe Filenames**: Duplicate entity titles never clobber each other in `readdir` or `writeFile` (Rule 3).
4. **Universal Runtime Compatibility**: Zero Node-only imports in `core`, `shell`, or `driver-aid`; lightweight zero-bloat dependencies (Rule 4).
5. **Rate Limit Defense**: Bulk operations always route through the token-bucket queue with `AbortSignal` support (Rule 6).
6. **Destructive Confirmation & Draft Safety**: `rm` defaults to `-i` confirmation; `publishScenario` is hard-blocked unless explicitly forced, targeting `viewPublished: false` drafts by default (Rule 7).
