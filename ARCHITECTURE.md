# Schemanix System Architecture

This document outlines the monorepo package structure, subsystem boundaries, VFS contracts, shell pipeline, and driver specifications of **Schemanix**.

> [!IMPORTANT]
> **Adherence to Golden Rules**: Every subsystem and driver design in this architecture must strictly conform to **[GOLDEN_RULES.md](GOLDEN_RULES.md)**. Specifically, **Rule 1 (Zero Domain Leakage)** and **Rule 2 (Strict POSIX Syscall Boundary)** are physically enforced via isolated monorepo workspace packages.

---

## 1. Monorepo Package Topology

Schemanix is organized as an isolated TypeScript/ESM monorepo with OS/runtime workspaces under `packages/` and backend schema drivers under `drivers/` so compiler boundaries prevent domain leakage into the kernel or shell:

```
schemanix/
├── dist/
│   ├── schemanix-aid.user.js          # Standalone AI Dungeon Tampermonkey bundle
│   └── schemanix-mediawiki.user.js    # Standalone Wikipedia / MediaWiki Tampermonkey bundle
├── packages/
│   ├── core/                          # @schemanix/core — VFS Kernel, Inode Cache, Mounts, Rate Limiter, Transports
│   ├── shell/                         # @schemanix/shell — Pluggable Shell IR, AST Adapters, picomatch, ungetopt, Builtins
│   ├── cli/                           # @schemanix/cli — Node.js Terminal REPL, Driver Registry, WebDAV/rclone Mount, LocalFS
│   ├── mcp/                           # @schemanix/mcp — MCP Stdio Server, Multi-Site Session Pool, snx:// Resources, Prompts
│   ├── web/                           # @schemanix/web — Xterm.js UI, Scoped Modal Host, Key-Trap, Site Bridges, Browser FSA
│   └── schemanix/                     # schemanix — Unscoped CLI + MCP convenience wrapper
├── drivers/
│   ├── aid/                           # @schemanix/driver-aid — AI Dungeon GraphQL Schema Driver + js-yaml Serializer
│   └── mediawiki/                     # @schemanix/driver-mediawiki — Universal MediaWiki Action API + Wikibase Driver
├── GOLDEN_RULES.md
├── ARCHITECTURE.md
├── MANUAL-AID.md
├── MANUAL-MEDIAWIKI.md
├── MANUAL-MCP.md
├── PLANNING.md
└── package.json                       # NPM Workspaces root
```

---

## 2. Four-Layer Architectural Model

Schemanix models any structured remote Graph or REST backend as a virtual POSIX operating system across four decoupled layers:

```
┌──────────────────────────────────────────────────────────────────┐
│ Layer 1: Presentation / Terminal UI ("The Glass")                │
│   - Browser (@schemanix/web): Xterm.js + FitAddon + Scoped Modal │
│   - Desktop (@schemanix/cli): Node TTY / Readline REPL           │
│   - AI Agents (@schemanix/mcp): MCP Tools, snx:// URIs & Prompts │
└────────────────────────────────┬─────────────────────────────────┘
                                 │ Keystrokes, Signals (Ctrl+C AbortSignal), ANSI stdout/stderr
┌────────────────────────────────▼─────────────────────────────────┐
│ Layer 2: Shell Interpreter (@schemanix/shell)                    │
│   - Pluggable ShellParser Adapter ➔ Normalized Shell IR          │
│     • Default: UnbashParser (`unbash`, 0-dep POSIX/Bash AST)     │
│     • Future Lite Adapters: `shell-quote` or Custom Tokenizer    │
│   - Globbing (`picomatch`) & Option Parsing (`ungetopt` POSIX)   │
│   - Async Pipeline Executor (`|`, `>`, `>>`, `&&`, `||`, `;`)    │
│   - Builtins: pwd, cd, ls, cat, grep, cp, mv, rm, ln, echo, edit │
└────────────────────────────────┬─────────────────────────────────┘
                                 │ Standard Async VFS Syscalls
┌────────────────────────────────▼─────────────────────────────────┐
│ Layer 3: Schemanix VFS Kernel (@schemanix/core)                  │
│   - Mount Registry (mounts schema drivers & `/local` host FS)    │
│   - Path & Symlink Resolver (`/`, `~`, `..`, `lstat`/`readlink`) │
│   - Inode Map (`virtualPath ➔ backendId`) & LRU Cache with TTL   │
│   - Token-Bucket Rate Limiter & Abortable Mutation Queue         │
└────────────────────────────────┬─────────────────────────────────┘
                                 │ Pluggable HttpTransport / GraphQLTransport
┌────────────────────────────────▼─────────────────────────────────┐
│ Layer 4: Schema & Host Drivers                                   │
│   - `@schemanix/driver-aid` (AI Dungeon GraphQL)                 │
│   - `@schemanix/driver-mediawiki` (MediaWiki Action API/Wikibase)│
│   - Host `/local` Driver (Node `node:fs` / Browser FSA Picker)   │
│   - Future: `@schemanix/driver-github`                             │
└──────────────────────────────────────────────────────────────────┘
```

---

## 3. Layer Specifications

### Layer 1: Terminal Display & Browser Isolation (`@schemanix/web` & `@schemanix/cli`)
* **Engine**: `@xterm/xterm` (v5+) with `@xterm/addon-fit` and `@xterm/addon-web-links`.
* **Browser Userscript Safeguards**:
  * **CSS Encapsulation**: Bundles and scopes `xterm.css` (via Shadow DOM or scoped `GM_addStyle`) so Xterm's hidden helper `<textarea>` and character cell metrics never break on host pages.
  * **Keyboard Event Trapping**: Captures `keydown`/`keypress`/`keyup` inside the modal (`e.stopPropagation()`) while terminal focus is active so typing commands, `Backspace`, `Escape`, or `Enter` never leaks into host page hotkeys or editors (such as AI Dungeon's React hotkeys or MediaWiki's search/edit shortcuts).
  * **Lazy Initialization**: Deferred DOM/canvas instantiation until first hotkey invocation (``Alt+Ctrl+` ``).

### Layer 2: Pluggable Shell Interpreter (`@schemanix/shell`)
* **Swappable Parser Boundary**:
  ```typescript
  export interface ShellParser {
    parse(commandLine: string): ShellStatement[];
  }
  ```
  All builtins, glob expansion, redirection, and pipeline execution consume Schemanix's lightweight **Shell IR** (`ShellStatement` ➔ `ShellPipeline` ➔ `ShellCommand`), decoupling the shell from any single parser library:
  * **Primary Parser**: `UnbashParser` wrapping **`unbash`** (pure ESM, zero dependencies, ~30 KB minified).
  * **Alternative Lite Slots**: Easy ~100-line drop-in adapters for `shell-quote` or a custom micro-lexer if ultra-minimal builds are desired later.
* **Globbing**: **`picomatch`** (zero dependencies) expands `*`, `?`, `[...]`, and `{a,b}` against cached `readdir()` entries.
* **Flag Parsing**: **`ungetopt`** (zero dependencies, pure ESM/CJS) in strict POSIX/GNU mode (enabling clustered short flags like `ls -la` and `rm -rf`, attached arguments like `-n10`, strict `--long` options, Perl `Getopt::Long` compact specs, and literal `.` / `..` path operands with zero domain coupling).

### Layer 3: The Schemanix VFS Kernel (`@schemanix/core`)
Exposes the async POSIX-like syscall contract:

```typescript
export interface SchemanixFileSystem {
  stat(path: string, signal?: AbortSignal): Promise<VFSStat>;
  lstat(path: string, signal?: AbortSignal): Promise<VFSStat>;
  readdir(path: string, signal?: AbortSignal): Promise<VFSDirEntry[]>;
  readFile(path: string, encoding?: BufferEncoding, signal?: AbortSignal): Promise<string | Uint8Array>;
  writeFile(path: string, content: string | Uint8Array, signal?: AbortSignal): Promise<void>;
  rename(oldPath: string, newPath: string, signal?: AbortSignal): Promise<void>;
  unlink(path: string, signal?: AbortSignal): Promise<void>;
  mkdir(path: string, signal?: AbortSignal): Promise<void>;
  rmdir(path: string, signal?: AbortSignal): Promise<void>;
  symlink(target: string, linkPath: string, signal?: AbortSignal): Promise<void>;
  readlink(linkPath: string, signal?: AbortSignal): Promise<string>;
}
```

* **Atomic `rename()`**: Prevents `mv` from degrading into destructive `writeFile` + `unlink` pairs, preserving remote database IDs, creation timestamps, and halving mutation calls.
* **Symlink Awareness (`lstat` / `readlink`)**: Powers dynamic pointers (`/adventures/active`) and Gmail-style virtual label/type views (`/cards/by-type/Person/Molly.yaml`).
* **Inode Cache & Rate Limiting**:
  * Shallow `readdir()` listings are cached with configurable TTL; mutations (`writeFile`, `rename`, `unlink`) immediately invalidate affected cache keys.
  * Batch operations pass through a token-bucket rate limiter (e.g., max 5 requests/sec) wired to `AbortSignal` (`Ctrl+C`).

---

## 4. Reference Implementation: AI Dungeon Schema Driver (`@schemanix/driver-aid`)

Maps AI Dungeon's flat relational GraphQL backend (`https://api.aidungeon.com/graphql`) into a virtual POSIX tree.

### Virtual Directory Layout
```
/
├── bin/                                        # Read-only builtin manuals & executables (/bin/json, /bin/yaml, ...)
├── etc/                                        # Persistent system defaults (/etc/bashrc, /etc/motd, /etc/shells)
├── home/
│   ├── <user>/ (~, j:rw)                       # cat ~ returns user profile JSON
│   │   ├── .bashrc                             # Persistent user startup script (localStorage / ~/.schemanix/storage.json)
│   │   ├── profile                             # User profile JSON (j:ro)
│   │   ├── settings                            # User settings JSON (j:ro)
│   │   ├── trash/                              # Symlinks to ../adventures/trash & ../scenarios/trash
│   │   ├── adventures/ (d:dir -> E2BIG on cat)
│   │   │   ├── active -> /home/<user>/adventures/She Chose You?!
│   │   │   ├── by-tag/
│   │   │   ├── trash/                          # Soft-deleted adventures (contentFilters: ["deleted"])
│   │   │   └── She Chose You?!/ (j:prv|pub|unl) # Verbatim title; cat serializes adventure JSON
│   │   │       ├── title / description / memory / authorsNote / instructions / storySummary
│   │   │       ├── storyCardInstructions / storyCardStoryInformation / thirdPerson
│   │   │       ├── gameState (j:rw)            # Dual file + traversable JSON tree
│   │   │       ├── scripts (j:ro)              # Attached adventure scripts JSON array
│   │   │       ├── actionWindow (j:ro)         # Recent action log JSON array
│   │   │       └── storyCards/ (j:rw)          # cat serializes ordered StoryCard[] JSON array
│   │   │           ├── Molly (j:rw)            # Dual file + traversable JSON fields (id, title, type, keys, value, isPinned, ...)
│   │   │           ├── Guard (j:rw)
│   │   │           ├── Guard__2 (j:rw)         # Deterministic duplicate-title disambiguation
│   │   │           ├── pinned/                 # Virtual symlink view (isPinned == true)
│   │   │           └── by-type/Person/Molly -> ../../Molly
│   │   └── scenarios/ (d:dir -> E2BIG on cat)
│   │       └── Fantasy Core/ (j:prv|pub|unl)   # Defaults to draft state (viewPublished: false)
│   │           ├── title / description / prompt / plotEssentials / authorsNote / instructions / storySummary
│   │           ├── storyCardInstructions / storyCardStoryInformation
│   │           ├── storyCards/ (j:rw)
│   │           └── scripts/ (j:rw)             # Editable QuickJS scenario hooks (sharedLibrary, onInput, onModelContext, onOutput)
│   └── <creator>/ (j:ro)                       # Autofs-style public creator profiles & published creations
├── search/ (d:dir -> E2BIG on cat)             # Global public scenario feeds (popular, trending, newest, by-tag, query) & by-id/
└── local/                                      # Host Bridge Mount (Node fs OR Browser FSA Picker; *.json files also j:rw)
```

### Key Driver Safeguards & Gotcha Protections
1. **Required GraphQL Headers**: Dispatches `operationName` both in JSON body and `x-gql-operation-name` HTTP header.
2. **Hard-Blocked Public Publishing**: Mirrors `aid-connector`'s safety guard—`publishScenario` is strictly blocked unless an explicit `--publish-force` intent is invoked; all scenario reads/writes default to `viewPublished: false` (draft state).
3. **Collision-Safe Card Identity**: Serializes `id` alongside `title`, `type`, `keys`, `value`, `description`, and `isPinned` via **`js-yaml`**, backed by the driver's `filename ➔ card.id` Inode Map so renaming a card or editing duplicate-titled cards always mutates the exact GraphQL `StoryCard.id`.
4. **Live Browser UI Cache Coordination**: When mutating `/adventures/active` inside `@schemanix/web`, AI Dungeon's React/Apollo client holds its own in-memory cache. Phase 4 includes hooks to notify the user if native editor drawers are open or trigger cache refresh/re-sync cleanly.

---

## 5. Multi-Target Deployment & Host Local Sync

1. **`@schemanix/web` (Isolated Site Userscript Bundles)**:
   * Emits **`dist/schemanix-aid.user.js`** (AI Dungeon, standalone or alongside `AID-QoL-Tool` via `window.Schemanix`) and **`dist/schemanix-mediawiki.user.js`** (Wikipedia, Wikidata, and MediaWiki sites), plus matching `.dev.user.js` local-dev loaders in `packages/web/`.
   * Mounts `/local` via Chromium's **File System Access API (`window.showDirectoryPicker()`)**, with automatic fallback to `.json` archive download & upload on browsers without FSA support.
2. **`@schemanix/cli` (Node.js Desktop Binary & WebDAV Drive Mounter)**:
   * Executable as `schemanix` or `snx` with pluggable `--driver` / `--site` selection (`aid`, `wikipedia`, `uesp`, any MediaWiki `api.php` URL).
   * Supports `snx serve` and `snx mount` (`rclone` + WinFsp) with driver/site-qualified Explorer volume labels (`Schemanix-AID`, `Schemanix-Wikipedia`, ...).
   * Mounts a designated local host directory at `/local` via `node:fs` so standard `cp -r ... /local/backup/` works out of the box.
3. **`@schemanix/mcp` (Model Context Protocol Stdio Server)**:
   * Executable as `schemanix-mcp`, `snx-mcp`, or `snx mcp` for Claude Desktop, Antigravity, Cursor, VS Code, and Claude Code.
   * Hosts a stateful multi-site `McpSessionPool` exposing `snx_exec` and `snx_sites`, `snx://{site}/{+path}` MCP Resources, and driver-aware MCP Prompts, with an isolated `InMemoryLocalFsDriver` `/local` scratchpad by default and operator-locked Rule-7 sandboxing.
