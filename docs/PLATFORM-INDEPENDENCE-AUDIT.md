# Schemanix Platform-Independence Audit & Multi-Site Readiness

**Baseline Evaluated:** `v0.6.0` (`main` @ `a3f8e8f`)  
**Reference Standard:** [GOLDEN_RULES.md](../GOLDEN_RULES.md) & [ARCHITECTURE.md](../ARCHITECTURE.md)

---

## 1. Executive Summary

> **Bottom line:** Schemanix's core architecture **held up**. `@schemanix/core` has **zero** domain leakage, and `@schemanix/shell` has **zero** imports of `@schemanix/driver-aid` or `aid-connector`. You can instantiate a new `SchemanixDriver` (REST, GraphQL, ATProto, or MediaWiki) and mount it into `SchemanixVFS` + `ShellSession` **today** with zero changes to the kernel or shell execution engine.
>
> What stands between `v0.6.0` and shipping a second platform cleanly to end users is **not** a kernel rewrite—it is **~4–6 hours of targeted decoupling** across CLI/Web bootstrap wiring and minor AI Dungeon vocabulary drift in `ls`/`help` defaults.

### Package Scorecard

| Package | Grade | Golden Rules Status | Summary |
| :--- | :---: | :--- | :--- |
| `@schemanix/core` | **A** | Compliant (Rules 1–6) | 100% domain-free & Node-free; supports both `HttpTransport` and `GraphQLTransport`. Two small ergonomic refinements noted below. |
| `@schemanix/shell` | **A-** | Minor Rule 1 vocabulary drift | Zero driver imports; generic metadata fallbacks already work. Minor AID-specific column names/badges in `ls` and AID-flavored examples in `help` / `/bin`. |
| `@schemanix/cli` | **B+** | Bootstrap hardcoded to AID | REPL, `NodeLocalFsDriver`, `rclone`, and 99% of WebDAV are generic; `createCliSession()` hardcodes `AidDriver` and WebDAV projection has one `"storyCards"` fallback. |
| `@schemanix/web` | **B** | Bootstrap & deps coupled to AID | Xterm modal, readline, CSS isolation, and `BrowserLocalFsDriver` are 100% site-agnostic, but `package.json`, `index.ts`, and `userscript.ts` hardwire `AidDriver` + `aid-bridge.ts`. |
| `@schemanix/driver-aid` | **A** | Properly isolated (Rule 1 & 4) | All AI Dungeon GraphQL queries, serialization, and safety guards live cleanly inside the driver package. |

---

## 2. Detailed Findings by Package

### 2.1 `@schemanix/core` — VFS Kernel & Transports

**Status:** **Zero Rule Violations.**  
All files in `packages/core/src/` (`index.ts`, `vfs.ts`, `path.ts`, `cache.ts`, `throttler.ts`, `transport.ts`) are completely free of AI Dungeon domain terms and Node-only modules. Notably:
- `SchemanixDriver` ([packages/core/src/index.ts](../packages/core/src/index.ts#L157-L161)) only requires VFS syscalls—**GraphQL is not required**. REST, Action API, IndexedDB, or ATProto drivers are first-class citizens via `HttpTransport` or native Web `fetch`.
- Traversable JSON documents (`j:ro` / `j:rw` in [packages/core/src/vfs.ts](../packages/core/src/vfs.ts#L33-L125)) work automatically for *any* driver returning JSON files.

#### Recommended Multi-Site Refinements in `core`
1. **Make `x-gql-operation-name` header opt-in/configurable in `FetchGraphQLTransport`**
   - **Location:** [packages/core/src/transport.ts](../packages/core/src/transport.ts#L47-L51)
   - **Issue:** `FetchGraphQLTransport` unconditionally sends `"x-gql-operation-name": operationName`. AI Dungeon's Apollo gateway requires this header, and most server-to-server endpoints ignore unknown headers, **but** in a browser userscript (`window.fetch`), non-standard request headers trigger CORS preflight `Access-Control-Request-Headers` checks that strict third-party GraphQL APIs (e.g., `api.github.com/graphql`) can reject if not explicitly allowlisted.
   - **Fix:** Add `operationNameHeader?: string | false` to `FetchGraphQLTransportOptions` (defaulting to `false` or configurable per driver, with `AidDriver` / `aid-bridge` passing `"x-gql-operation-name"`).
2. **Promote `resolveHomeDirectory?()` to an optional `SchemanixDriver` method**
   - **Location:** [packages/core/src/index.ts](../packages/core/src/index.ts#L133-L161)
   - **Issue:** Both `@schemanix/cli` ([packages/cli/src/index.ts](../packages/cli/src/index.ts#L278-L297)) and `@schemanix/web` ([packages/web/src/aid-bridge.ts](../packages/web/src/aid-bridge.ts#L410)) resolve the logged-in user's `~` directory by duck-typing `driver.resolveHomeDirectory()`. Adding `resolveHomeDirectory?(signal?: AbortSignal): Promise<{ username: string; homePath?: string } | null>` alongside `resolveEntity?()` on `SchemanixFileSystem` / `SchemanixDriver` formalizes authenticated and anonymous home resolution across all drivers.

---

### 2.2 `@schemanix/shell` — Virtual POSIX Shell & Builtins

**Status:** **Mechanically platform-independent, with minor Rule 1 vocabulary drift.**  
`@schemanix/shell` already handles arbitrary third-party driver metadata out of the box because `normalizeStatCol`, `formatStatCell`, `ls -s` sorting, and `ls -w` filtering all fall back to generic `entry.metadata?.[key]` lookups! However, several AI Dungeon field names and examples were baked directly into shell defaults:

1. **AI Dungeon stat columns, flag badges, sort keys, and `-w` shorthands in `ls`**
   - **Locations:**
     - [packages/shell/src/builtins.ts](../packages/shell/src/builtins.ts#L137-L233) (`normalizeStatCol`, `formatStatCell`, `ALL_VERBOSE_CANDIDATES`)
     - [packages/shell/src/builtins.ts](../packages/shell/src/builtins.ts#L449-L505) (`getEntrySortValue`, `evalBooleanShorthand`)
   - **Details:**
     - `ALL_VERBOSE_CANDIDATES` (`ls -v` / `ls -O all`) hardcodes `["plays", "actions", "votes", "saves", "comments", "rating", "type", "flags", "tags"]` with unit suffixes (`p`, `a`, `v`, `s`, `c`).
     - `flags` column badge rendering checks `md.usesScripts` (`+scr`), `md.thirdPerson` (`3p`), and `md.characterCreation` (`cc`).
     - `ls -w` boolean shorthands include `scripts`/`usesscripts`, `3p`/`thirdperson`, and `cc`/`charactercreation`.
   - **Impact:** Harmless on other platforms (missing metadata keys are skipped or render `-`), but violates **Rule 1** (*Zero Domain Leakage into the Kernel & Shell*) and prevents a GitHub driver (`stars`, `forks`, `openIssues`) or Wikipedia driver (`revisions`, `watchers`, `wikidataId`) from getting first-class `ls -v` / unit-formatted columns without editing `@schemanix/shell`.
   - **Fix:**
     - Keep universal concepts in `@schemanix/shell` (`owner`, `type`, `tags`, `flags`, `pin`/`pinned`, `pub`/`prv`/`unl`, `json`, `dir`, `file`, `link`).
     - Let `ls -v` / `-O all` dynamically discover non-internal keys present on `entries[].metadata` **or** read optional column/badge descriptors exposed by `SchemanixDriver` (e.g., `driver.statColumns?: DriverStatColumnSpec[]` and generic `md.flags: string[]` badges).

2. **AI Dungeon wording in `help` VFS scope table**
   - **Location:** [packages/shell/src/builtins.ts](../packages/shell/src/builtins.ts#L2903-L2908)
   - **Details:**
     - `/home/<user> (~)` is described as `"User adventures, scenarios, creators, and ~/.bashrc"`.
     - `/search` is described as `"Global public scenario catalog (popular, trending, query)"`.
   - **Fix:** Use neutral descriptions by default (`"User workspace, profile, settings, and ~/.bashrc"` / `"Public catalog & discovery queries"`), optionally enriched by driver-provided mount descriptions.

3. **AI Dungeon examples in `/bin` command specs & default `~/.bashrc` comment**
   - **Locations:**
     - [packages/shell/src/bin-driver.ts](../packages/shell/src/bin-driver.ts#L29-L119) and [#L279-L398](../packages/shell/src/bin-driver.ts#L279-L398)
     - [packages/shell/src/rc-driver.ts](../packages/shell/src/rc-driver.ts#L35)
   - **Details:** `man` / `--help` examples reference `~/scenarios/...`, `~/adventures/active`, `storyCards/Molly`, and `alias lsa='ls -l -O plays,actions,votes'`.
   - **Fix:** Use universal examples in `COMMAND_SPECS` (e.g., `~/projects`, `/etc/bashrc`, `.title`, `ls -v`) and allow drivers to register a platform manual topic (e.g., `man aid`, `man wikipedia`, `man github`).

---

### 2.3 `@schemanix/web` — Browser Terminal Modal & Userscript

**Status:** **UI components are 100% reusable; package entrypoint & dependencies are coupled to AI Dungeon.**

#### What is already 100% platform-independent
- [packages/web/src/modal.ts](../packages/web/src/modal.ts) — Floating Xterm.js host, Shadow/scoped CSS, resize/drag, keyboard event trapping (`Alt+Ctrl+\``).
- [packages/web/src/readline.ts](../packages/web/src/readline.ts) — Line editor, history, Tab completion, interactive pager, inline editor, `Ctrl+C` `AbortController`.
- [packages/web/src/styles.ts](../packages/web/src/styles.ts) — Scoped terminal styling.
- [packages/web/src/local-fs-driver.ts](../packages/web/src/local-fs-driver.ts) — Chromium File System Access API (`showDirectoryPicker`) `/local` mount + fallback upload/download.

#### Where AI Dungeon coupling lives
- [packages/web/package.json](../packages/web/package.json#L14-L22): Hard runtime dependencies on `"@schemanix/driver-aid": "*"` and `"aid-connector": "*"`.
- [packages/web/src/index.ts](../packages/web/src/index.ts#L2-L8) & [#L37-L41](../packages/web/src/index.ts#L37-L41): Top-level barrel imports `aid-connector/browser-auth` and re-exports `./aid-bridge.js`.
- [packages/web/src/aid-bridge.ts](../packages/web/src/aid-bridge.ts): Combines generic browser app assembly (`SchemanixVFS` + `BrowserLocalFsDriver` + `ShellSession` + `XtermReadlineController` + `SchemanixModalHost`) with AI Dungeon-specific logic (URL `adventure`/`scenario` parsing, Firebase token header, `AID-QoL-Tool` drawer conflict checks, `__APOLLO_CLIENT__` refetch).
- [packages/web/src/userscript.ts](../packages/web/src/userscript.ts) & [packages/web/tsup.config.ts](../packages/web/tsup.config.ts#L3-L18): Userscript header hardcodes `@match https://*.aidungeon.com/*` and boots `createWebSchemanixApp()` unconditionally.

#### Fix Strategy for `@schemanix/web`
1. Extract a generic **`createWebSchemanixHost({ driver, vfs, windowObj, ... })`** in `@schemanix/web` that wires `SchemanixVFS`, `BrowserLocalFsDriver`, `ShellSession`, `XtermReadlineController`, and `SchemanixModalHost` for **any** `SchemanixDriver`, plus an optional `WebSiteAdapter` hook (`getStatusText?()`, `onUrlChange?()`, `onMutation?()`).
2. Move `aid-bridge.ts` (and the `aid-connector` dependency) out of `@schemanix/web`'s core barrel—either into `@schemanix/driver-aid/web` or an isolated site-adapter module—so importing `@schemanix/web` never pulls in AI Dungeon code.
3. Support either:
   - **Per-site lightweight userscripts** (`schemanix-aid.user.js`, `schemanix-wiki.user.js`), **or**
   - **One universal `schemanix.user.js`** with a hostname/API detector (`*.aidungeon.com`, `*.wikipedia.org`, MediaWiki `window.mw` / `<meta name="generator" content="MediaWiki ...">`, `github.com`) that instantiates the matching driver! *(Notably, MediaWiki detection via `<meta name="generator" content="MediaWiki">` lets a userscript work on **any** MediaWiki wiki automatically.)*

---

### 2.4 `@schemanix/cli` — Desktop REPL, LocalFS & WebDAV Mount

**Status:** **95% platform-independent; only driver selection and one WebDAV heuristic are AID-specific.**

#### What is already 100% platform-independent
- Interactive REPL, Tab completion, raw-mode pager, and `$VISUAL`/`$EDITOR` external file editing ([packages/cli/src/index.ts](../packages/cli/src/index.ts#L619-L895)).
- `NodeLocalFsDriver` (`/local` host directory mount).
- Loopback WebDAV server, lock manager, write shield, XML/PROPFIND serializer, and `rclone` + WinFsp drive mounting (`packages/cli/src/webdav/`).

#### Where AI Dungeon coupling lives
1. **Hardcoded `AidDriver` instantiation & CLI flags**
   - **Locations:** [packages/cli/src/index.ts](../packages/cli/src/index.ts#L7), [#L16](../packages/cli/src/index.ts#L16), [#L116-L133](../packages/cli/src/index.ts#L116-L133), [#L166](../packages/cli/src/index.ts#L166), [#L309](../packages/cli/src/index.ts#L309), and [packages/cli/src/auth.ts](../packages/cli/src/auth.ts).
   - **Details:** `createCliSession()` always constructs `AidDriver` + `createAidClient()`. Top-level CLI options include `-a, --adventure <id>` and Firebase token wording.
   - **Fix:** Introduce a CLI **Driver Registry** (`--driver <aid|mediawiki|github|...>` or `--url <siteUrl>` with config profile support in `~/.config/schemanix/config.json` and `SNX_DRIVER`), passing driver-specific options cleanly to the selected factory while preserving `aid` (or auto-detected profile) behavior seamlessly.

2. **WebDAV `--cards-as` flag name and `"storyCards"` directory fallback**
   - **Location:** [packages/cli/src/webdav/projection.ts](../packages/cli/src/webdav/projection.ts#L131-L142)
   - **Details:**
     ```ts
     function isExpandableCardRecord(stat, parentVfsPath, cardsAs): boolean {
       if (cardsAs !== "dirs" || stat.type !== "file") return false;
       if (!isJsonModeTag(stat.modeTag)) return false;
       if (stat.metadata && ("keys" in stat.metadata || stat.metadata.kind === "record")) {
         return true;
       }
       return basename(parentVfsPath) === "storyCards";
     }
     ```
   - **Notice:** Line 138 *already* supports generic `stat.metadata.kind === "record"`!
   - **Fix:** Have `AidDriver` stamp `metadata: { ...md, kind: "record" }` on story card entries, remove the `"keys" in stat.metadata` and `basename(parentVfsPath) === "storyCards"` special cases from `projection.ts`, and introduce `--records-as <files|dirs>` (keeping `--cards-as` as a backwards-compatible alias).

---

## 3. Prioritized Decoupling Roadmap

None of these items require breaking existing workflows or rewriting VFS/shell internals. They can be executed incrementally right alongside building Driver #2:

| Step | Scope | Effort | Description |
| :---: | :--- | :---: | :--- |
| **1** | `@schemanix/core` | ~30 min | Add optional `resolveHomeDirectory?()` (and optional `statColumns?` / mount summary metadata) to `SchemanixDriver`; make `FetchGraphQLTransport`'s `x-gql-operation-name` header configurable rather than hardcoded. |
| **2** | `@schemanix/cli` | ~1.5 hrs | Add a pluggable Driver Registry (`--driver` / `--site`, e.g. `snx --driver mediawiki --endpoint https://en.wikipedia.org`); generalize `--records-as` (aliasing `--cards-as`) using `metadata.kind === "record"`. |
| **3** | `@schemanix/web` | ~2 hrs | Split `createWebSchemanixHost` (pure Xterm + VFS + `/local`) from `aid-bridge.ts`; remove `@schemanix/driver-aid` & `aid-connector` from `@schemanix/web`'s core library entry; add site-router support for userscripts. |
| **4** | `@schemanix/shell` | ~1.5 hrs | Move AID-specific `ls` stat columns/badges (`plays`, `votes`, `saves`, `+scr`, `3p`, `cc`) to driver-provided metadata descriptors + dynamic `entry.metadata` discovery; make `help` and `/bin` examples platform-neutral. |

---

## 4. What Driver #2 Will Exercise & Prove

Building a second driver (for example, `@schemanix/driver-mediawiki` for Wikipedia / MediaWiki + Wikidata, or `@schemanix/driver-github`) immediately validates every layer of the architecture:

1. **Transport neutrality (Rule 5):** Proves a REST / Action API driver using `HttpTransport` / `fetch` is just as ergonomic as `AidDriver`'s GraphQL transport.
2. **Anonymous + Authenticated modes:** Exercises zero-auth public browsing (`resolveHomeDirectory() -> null`, `~` defaults gracefully to `/`) alongside authenticated `~/watchlist` & `User:<name>/sandbox` read/write mounts.
3. **Unbounded / virtual directory namespaces:** Proves `stat('/articles/Alan_Turing')` and `cd /articles/Alan_Turing` work lazily on collections with millions of entries where `readdir('/articles')` returns curated entrypoints or `E2BIG` hints rather than enumerating the entire database.
4. **Cross-platform shell & WebDAV power:** Proves `ls -l`, `grep`, `json`, `cat -y`, `pathof`/`idof`, and `snx mount` work identically on non-AI-Dungeon schemas with zero kernel changes.
