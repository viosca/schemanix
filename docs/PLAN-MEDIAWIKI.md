# Schemanix MediaWiki / Wikipedia (+ Wikidata) Port Plan

**Target Package:** `@schemanix/driver-mediawiki` (`packages/driver-mediawiki`)  
**Companion Prerequisites:** [PLATFORM-INDEPENDENCE-AUDIT.md](PLATFORM-INDEPENDENCE-AUDIT.md)  
**Architectural Standards:** [GOLDEN_RULES.md](../GOLDEN_RULES.md), [ARCHITECTURE.md](../ARCHITECTURE.md), [PLANNING.md](../PLANNING.md)

---

## 1. Vision & Strategic Goals

Rather than building a single-site scraper hardcoded to `en.wikipedia.org`, this plan targets **MediaWiki** as a universal schema driver (`@schemanix/driver-mediawiki`) with automatic **Wikibase / Wikidata** enrichment whenever linked structured entities are present.

### Why MediaWiki + Wikipedia Is the Ideal Driver #2
1. **Zero-Setup Onboarding (`npx snx --site wikipedia`):** Works anonymously out of the box with **zero API keys, tokens, or account creation**—giving Schemanix an instant, universally accessible demo for both the interactive shell and `snx mount`.
2. **One Driver = Thousands of Sites:** Standardizing on the MediaWiki Action API (`api.php`) unlocks:
   - **Wikimedia projects:** Wikipedia (300+ languages), Wiktionary, Wikisource, Wikibooks, Wikiversity, Wikidata, Wikimedia Commons.
   - **Lore, gaming & community wikis:** UESP, Bulbapedia, Coppermind, Liquipedia, Miraheze, Wiki.gg, Fandom (`api.php`), PCGamingWiki.
   - **Self-hosted & team wikis:** Any standard MediaWiki 1.31+ installation.
3. **Proves Platform Independence End-to-End:** Exercises REST/Action API transport (non-GraphQL), unbounded lazy namespaces (6.9M+ articles), anonymous + authenticated sessions, browser CORS (`?origin=*`), and universal userscript site detection (`<meta name="generator" content="MediaWiki ...">`).
4. **High-Leverage Workflows (Including AI Dungeon Crossover):**
   - Pipe clean article summaries, individual sections, category trees, or structured Wikidata JSON directly into scripts, local files (`/local`), coding agents, or AI Dungeon Story Cards.
   - Mount any wiki as a desktop drive (`snx mount W: --site wikipedia`) to browse articles, sections (`.wiki` / `.md`), and Wikidata JSON in VS Code, Obsidian, or Windows Explorer.

---

## 2. Protocol & API Architecture

### 2.1 Primary Transport: MediaWiki Action API (`api.php`)
While Wikimedia hosts a specialized REST gateway (`/api/rest_v1`), many third-party MediaWiki installations either disable RESTBase or run older REST routes. By contrast, **`api.php?format=json&formatversion=2`** is present on virtually 100% of MediaWiki sites and acts much like GraphQL batching:

| Capability | MediaWiki Action API Query / Module | Notes |
| :--- | :--- | :--- |
| **Site & Namespace Discovery** | `action=query&meta=siteinfo&siprop=general\|namespaces\|namespacealiases` | Discovers wiki name, script/article paths, custom namespaces (e.g., `Lore:`), case rules, and Wikibase config. Cached for session lifetime. |
| **Current User Inspection** | `action=query&meta=userinfo&uiprop=groups\|rights\|editcount` | Detects logged-in username vs. anonymous session (`anon: true`). |
| **Page Metadata & Intro** | `action=query&prop=info\|extracts\|pageprops\|categories\|description&inprop=protection\|url&exintro=1&explaintext=1&redirects=0` | Fetches `pageid`, `lastrevid`, byte `length`, `touched` (`mtime`), protection levels, redirect status, plain-text summary, categories, and `wikibase_item` (`Q`-ID) in **one round-trip** (up to 50 titles per batch!). |
| **Raw Wikitext & Revisions** | `action=query&prop=revisions&rvprop=ids\|timestamp\|user\|size\|comment\|content&rvslots=main` | Fetches current source or historical revision (`rvstartid` / `revids`). |
| **Section Tree & HTML** | `action=parse&page=<Title>&prop=sections\|links\|templates` (and `&prop=wikitext&section=<N>` or `&prop=text`) | Lazily parses section hierarchy and reads individual section wikitext without downloading huge appendices/references. |
| **Category Members** | `action=query&list=categorymembers&cmtitle=Category:<Name>&cmprop=ids\|title\|type\|timestamp\|size` | Separates `subcat` entries from `page` entries cleanly. |
| **Search & Prefix Completion** | `action=query&list=search&srsearch=<q>` & `list=prefixsearch&pssearch=<pfx>` | Powers `/search/query/<q>`, `/search/prefix/<pfx>`, and `Tab` completion! |
| **Authenticated Mutations** | `meta=tokens&type=csrf\|watch` ➔ `action=edit`, `action=move`, `action=watch` | Supports optimistic concurrency (`baserevid`), section-level edits (`section=<N>`), atomic page moves (`rename`), and watchlist management. |

> **Graceful Extension Fallback:** If a minimal third-party MediaWiki instance does not have the `TextExtracts` extension installed (`extracts` omitted in response), `MediaWikiDriver` automatically synthesizes `summary` by stripping Wikitext markup from section `0` (lead section) of `source`.

### 2.2 Secondary Enrichment: Wikibase / Wikidata JSON (`j:ro`)
When `siteinfo` or `pageprops.wikibase_item` indicates a linked Wikibase entity (e.g., `Q7251` on Wikipedia's *Alan Turing* article), the driver lazily fetches structured JSON via:
- **Wikibase REST API:** `https://www.wikidata.org/w/rest.php/wikibase/v1/entities/items/<QID>` (or `action=wbgetentities&ids=<QID>&format=json`), filtered to the wiki's language (`en` by default) plus compact claims/statements so `@schemanix/core`'s JSON-tree lens (`cd`, `ls`, `cat`, `json`) can traverse labels, aliases, descriptions, sitelinks, and properties effortlessly.

### 2.3 Endpoint Auto-Discovery & Presets
Users should never have to guess `/w/api.php` vs. `/api.php`:
- **Built-in Site Presets (`--site <name>`):**
  - `wikipedia` (or `<lang>.wikipedia`, e.g., `fr.wikipedia`, `ja.wikipedia`) ➔ `https://<lang>.wikipedia.org/w/api.php`
  - `wiktionary` ➔ `https://en.wiktionary.org/w/api.php`
  - `wikisource` ➔ `https://en.wikisource.org/w/api.php`
  - `wikidata` ➔ `https://www.wikidata.org/w/api.php`
  - `commons` ➔ `https://commons.wikimedia.org/w/api.php`
  - `uesp` ➔ `https://en.uesp.net/w/api.php`
- **Arbitrary Wiki URL Auto-Probe (`--site https://coppermind.net`):**
  1. In browser userscript: reads `window.mw?.config?.get("wgScriptPath") + "/api.php"` or `<link rel="EditURI" type="application/rsd+xml" href=".../api.php?action=rsd">`.
  2. In CLI: if URL already ends in `api.php`, use directly; otherwise probe `/w/api.php` then `/api.php` via `meta=siteinfo`.

---

## 3. Virtual Filesystem Schema & Projection Contract

Every node adheres strictly to Schemanix's **Session 5 Unified JSON-Tree** and **Session 6 WebDAV Projection** contracts:

```text
/
├── site                                         # (j:ro) Wiki metadata JSON (sitename, dbname, lang, base, generator, namespaces)
├── pages/ (d:dir -> E2BIG on cat)               # Mainspace (ns=0) articles — lazy stat/cd on ANY title!
│   ├── active -> /pages/Alan Turing             # Dynamic symlink (browser URL article or CLI --page)
│   ├── random/ (d:dir)                          # Ephemeral sample of random articles (refreshable via watch / ls)
│   ├── Ada Lovelace -> /pages/Ada Lovelace      # Visited / cached mainspace pages appear in ls /pages
│   └── Alan Turing/ (type: dir, modeTag: j:ro)  # Verbatim title; `cat` outputs canonical page JSON
│       ├── title                                # (f:ro|f:rw) Verbatim page title
│       ├── summary                              # (f:ro, ext: .md) Clean plain-text lead summary
│       ├── source                               # (f:ro|f:rw, ext: .wiki) Raw Wikitext (main slot)
│       ├── html                                 # (f:ro, ext: .html) Rendered parser HTML (lazy)
│       ├── sections/ (type: dir, modeTag: j:ro) # `cat` outputs section TOC JSON; children are individual sections!
│       │   ├── 00 Lead                          # (f:ro|f:rw, ext: .wiki) Lead section (section=0)
│       │   ├── 01 Early life and education      # (f:ro|f:rw, ext: .wiki) Section 1 wikitext
│       │   └── 02 Cryptanalysis                 # (f:ro|f:rw, ext: .wiki) Section 2 wikitext
│       ├── categories/ (d:dir)                  # Symlinks -> /categories/<Category Name>
│       ├── links                                # (j:ro) Outbound internal wiki links JSON array
│       ├── templates                            # (j:ro) Transcluded templates JSON array
│       ├── revisions/ (type: dir, modeTag: j:ro)# `cat` outputs recent revision metadata JSON array
│       │   └── 1258491022                       # (f:ro, ext: .wiki) Historical revision wikitext snapshot
│       ├── talk -> /namespaces/Talk/Alan Turing # Symlink to companion Talk page node
│       └── wikidata                             # (j:ro) Linked Wikibase item (e.g. Q7251) — traversable JSON tree!
├── categories/ (d:dir -> E2BIG on cat)          # Category hierarchy browser (ns=14, stripped of "Category:" prefix)
│   └── Cryptography/ (type: dir, modeTag: j:ro)
│       ├── source                               # (f:ro|f:rw, ext: .wiki) Category page description wikitext
│       ├── subcategories/ (d:dir)               # Symlinks -> /categories/<Subcategory>
│       └── pages/ (d:dir)                       # Symlinks -> /pages/<Member Title>
├── namespaces/ (d:dir)                          # All non-main namespaces from siteinfo (Talk, Project, Template, Help, File, ...)
│   ├── Talk/<Title>/...                         # Same page node structure as /pages/<Title>
│   └── Template/<Title>/...
├── search/ (d:dir -> E2BIG on cat)              # Discovery & query lanes
│   ├── recent/ (d:dir)                          # Recent wiki changes as symlinks (list=recentchanges)
│   ├── query/<search terms>/ (d:dir)            # Full-text search results (srsearch) as symlinks + snippet metadata
│   ├── prefix/<title prefix>/ (d:dir)           # Prefix/title match directory
│   └── by-id/<pageid> -> /pages/<Title>         # Numeric pageid symlink resolver
├── wikidata/ (d:dir, enabled when Wikibase present)
│   └── Q7251                                    # (j:ro) Direct traversable Wikidata entity JSON
├── home/ (d:dir -> E2BIG on cat)
│   ├── <username>/ (~, type: dir, modeTag: j:rw)# Logged-in user's workspace (or public contributor view)
│   │   ├── .bashrc                              # Persistent local shell config
│   │   ├── settings                             # (j:rw) Persistent local/driver settings (`export -s`)
│   │   ├── profile                              # (j:ro) MediaWiki user metadata (userid, editcount, groups, registration)
│   │   ├── source                               # (f:rw, ext: .wiki) User:<username> root userpage wikitext
│   │   ├── talk                                 # (f:rw, ext: .wiki) User talk:<username> wikitext
│   │   ├── sandbox/                             # (j:rw) User:<username>/sandbox page node (safe default write target!)
│   │   ├── subpages/ (d:dir)                    # User:<username>/* subpages (list=allpages&appnamespace=2&apprefix=<user>/)
│   │   ├── contributions                        # (j:ro) Recent edits JSON array (list=usercontribs)
│   │   └── watchlist/ (d:dir)                   # Authenticated watchlist (`ln -s` watches, `rm` unwatches!)
│   └── <contributor>/ (j:ro)                    # Autofs-style public user inspection (`~Jimbo_Wales` or `cd -o`)
├── bin/                                         # Self-describing builtin manuals & executables
├── etc/                                         # System shell configuration
└── local/                                       # Host disk (CLI) or Browser FSA mount
```

### Key Schema Design Decisions & Edge Cases

#### 1. Unbounded `/pages` Directory + Prefix Tab Completion
Wikipedia has 6.9M+ English articles, so `readdir("/pages")` cannot enumerate all pages:
- `cat /pages` throws `VFSError.e2big("/pages")` (per Session 5 contract).
- `ls /pages` returns `active` (when bound), `random/`, and **recently visited/cached page entries** from the current session's LRU table so `ls /pages` is immediately useful without spamming the network.
- `stat("/pages/Alan Turing")` and `cd "/pages/Alan Turing"` resolve **lazily on demand** against `api.php` for *any* valid article title!
- **Bonus — Live Prefix Tab-Completion:** Optional driver hook `completeEntries?(dirPath, prefix)` allows `cd /pages/Alan_T<Tab>` or `cd '/pages/Alan T'<Tab>` to query `list=prefixsearch&pssearch=Alan T&pslimit=20` (debounced/cached) for live encyclopedia autocomplete!

#### 2. Redirects as Native POSIX Symlinks (`#REDIRECT [[Target]]`)
MediaWiki redirect pages (`redirect: true` on `prop=info`) map directly to POSIX symlinks:
- `lstat("/pages/AI")` returns `{ type: "symlink", target: "/pages/Artificial intelligence", modeTag: "l:lnk" }`.
- `readlink("/pages/AI")` resolves the redirect target via `action=query&titles=AI&redirects=1`.
- Because `@schemanix/core`'s `SchemanixVFS` resolves symlinks natively on `stat`, `cd`, and `readFile`, running `cat /pages/AI/summary` or `cd /pages/AI` transparently lands on `/pages/Artificial intelligence`, while `ls -l` and `pathof /pages/AI` show the true canonical target!

#### 3. Titles Containing Literal Slashes (`TCP/IP`, `AC/DC`, Subpages)
MediaWiki allows `/` in article titles and uses `/` for subpages in namespaces like `User:` and `Wikipedia:`:
- **In `readdir()` listings:** Literal `/` inside a single-segment entry name is encoded as `∕` (`U+2215` DIVISION SLASH, matching `AidDriver`), e.g., `TCP∕IP`, which decodes back to `/` when querying MediaWiki.
- **Typed multi-segment fallback:** When resolving `/pages/<seg1>/<seg2>/...`, if `<seg2>` is **not** one of the reserved page attribute names (`title`, `summary`, `source`, `html`, `sections`, `categories`, `links`, `templates`, `revisions`, `talk`, `wikidata`), the path parser resolves `<seg1>/<seg2>` as a slash-containing MediaWiki title (`"TCP/IP"`), with any trailing reserved child (e.g., `/pages/TCP/IP/summary`) bound to that page's attribute! Both `cd '/pages/TCP∕IP'` and `cd /pages/TCP/IP` work seamlessly.

#### 4. Per-Section Addressing & Editing (`sections/`)
Large Wikipedia articles can exceed 250 KB of Wikitext, 60% of which may be citations and navboxes:
- `sections/` lists deterministically numbered entries (`00 Lead`, `01 Early life and education`, `02 Cryptanalysis`, disambiguating duplicate heading names if needed while mapping back to MediaWiki's integer `section` index via the Inode Map).
- Reading a section (`cat '/pages/Alan Turing/sections/02 Cryptanalysis'`) fetches **only** that section (`action=parse&prop=wikitext&section=2`).
- Writing to a section (`nano` or `>`) commits `action=edit&section=2&baserevid=<revid>`, editing just that section cleanly!

#### 5. Entity Resolvers (`idof`, `pathof`, `ownerof`, `originof`)
- **`idof <path>`:** Returns `String(pageid)` for wiki pages (or `Q`-ID on `/wikidata/Q...` nodes).
- **`pathof <ref>` (`resolveEntity`):**
  - Numeric ID (`"1208"`): Queries `pageids=1208` ➔ `/pages/Alan Turing` (or `/namespaces/<NS>/<Title>`).
  - Wikibase ID (`"Q7251"`): Resolves the current wiki's sitelink (e.g., `enwiki` ➔ `/pages/Alan Turing`), falling back to `/wikidata/Q7251`.
  - Wiki URL (`https://en.wikipedia.org/wiki/Alan_Turing`): Extracts and normalizes `/pages/Alan Turing`.
- **`ownerof <path>`:** Resolves the most recent revision author (`lastrev.user`) ➔ `/home/<user>` (so `cd -o` jumps to that editor's user space & contribution history).
- **`originof <path>`:** Resolves `/pages/<Title>` ➔ `/wikidata/<QID>` when a Wikibase item exists!

#### 6. WebDAV & Windows Explorer Projection (`snx mount`)
- Page containers (`Alan Turing`, `sections`, `revisions`) have `type: "directory"`, so Explorer renders them as normal folders.
- Scalar content files set `metadata.extension` (`source` ➔ `.wiki`, `summary` ➔ `.md`, `html` ➔ `.html`, revision snapshots ➔ `.wiki`), which `projection.ts` (`--os-extensions` default on) already converts into `source.wiki`, `summary.md`, and `html.html` on mounted drives—giving automatic syntax highlighting in VS Code and Obsidian while keeping shell names extension-free!

---

## 4. Safety, Etiquette & Authentication Model (Rules 5, 6 & 7)

### 4.1 Wikimedia API Etiquette & Throttling (Rule 6)
1. **Descriptive User-Agent:**
   - **Node CLI / WebDAV:** Sends `User-Agent: Schemanix/0.7.0 (https://github.com/viosca/schemanix; schemanix-cli)`. (Wikimedia blocks generic/missing `User-Agent` headers with HTTP `403`.)
   - **Browser Userscript:** Sends `Api-User-Agent: Schemanix/0.7.0 (https://github.com/viosca/schemanix)` (browsers forbid overriding `User-Agent` in `fetch`, and Wikimedia specifically documents `Api-User-Agent` for JS clients).
2. **Rate Limiting & `maxlag`:**
   - Default `TokenBucketLimiter`: `10 req/s` read concurrency, **`1 req/s` serial queue on mutations** (per Wikimedia bot/tool edit rate guidelines).
   - Appends `maxlag=5` on batch mutations and honors HTTP `429` / `Retry-After` backoff.
   - Aggressive TTL caching on `siteinfo` (session-long), page metadata batches (60s TTL, invalidated immediately on write), and immutable historical revision IDs (infinite/LRU TTL).

### 4.2 Public Namespace Write Guard (Rule 7 — Fail Safe & Guard Production State)
Just as `AidDriver` hard-blocks accidental `publishScenario`, `MediaWikiDriver` protects live public wikis from accidental shell redirections (`echo foo > /pages/Earth/source`):
1. **Anonymous Mode:** Whole mount is `readOnly: true` (`EROFS` on any write/rename/unlink).
2. **Authenticated Default Mode (`publicEditPolicy: "user-only"`):**
   - **Writable (`f:rw` / `j:rw`):** The logged-in user's own `User:<username>` space (`/home/<me>/source`, `/home/<me>/sandbox/...`, `/home/<me>/subpages/...`), `User talk:<username>`, and `/home/<me>/watchlist` (`ln -s` / `rm`).
   - **Read-Only Guarded (`EROFS`):** Mainspace (`/pages/*`), `Category:*`, `Template:*`, and other users' pages return `EROFS` with a clear hint: *"Public namespace writes are locked by default; pass `--allow-public-edit` (or `export SNX_MW_ALLOW_PUBLIC_EDIT=1`) to edit live wiki pages."*
3. **Explicit Unlocked Mode (`--allow-public-edit`):**
   - Unlocks writes and atomic `mv` (`action=move`) across namespaces where `inprop=protection` permits the current user's rights (`autoconfirmed`, `sysop`, etc.), ideal for maintaining your own MediaWiki, Miraheze/Fandom wiki, or deliberate Wikipedia editing.
4. **Optimistic Concurrency (`baserevid`) & Edit Summaries:**
   - Every `writeFile` passes `baserevid=<lastSeenRevId>` so server-side edit conflicts throw `EEXIST` (*"Edit conflict: remote revision changed"*) instead of silently overwriting concurrent editors.
   - Supports edit summary via `$SNX_EDIT_SUMMARY` (defaulting to `"Edited via Schemanix"`).

### 4.3 Authentication Modes
| Environment | Auth Mechanism | Configuration |
| :--- | :--- | :--- |
| **CLI / WebDAV (Anonymous)** | None (`origin` omitted, `User-Agent` set) | Zero config (`snx --site wikipedia`) |
| **CLI / WebDAV (OAuth 2.0)** | `Authorization: Bearer <token>` | `--token <tok>` or `MW_OAUTH_TOKEN` in `.env` / `~/.config/schemanix/.env` |
| **CLI / WebDAV (BotPassword)** | `Special:BotPasswords` login (`action=login` cookie session) | `MW_USERNAME` + `MW_PASSWORD` |
| **Browser Userscript** | Same-origin session cookies (`credentials: "include"`) on current wiki; `origin=*` for cross-origin Wikidata lookups | Automatic from active browser login |

---

## 5. Phased Implementation Plan

### Phase 0: Multi-Platform Kernel, CLI, Web & Shell Decoupling
*Prerequisite cleanups from [PLATFORM-INDEPENDENCE-AUDIT.md](PLATFORM-INDEPENDENCE-AUDIT.md) so `@schemanix/driver-mediawiki` plugs in with zero hacks.*

- [x] **Milestone 0.1 (`@schemanix/core`):**
  - Add optional `resolveHomeDirectory?(signal?: AbortSignal): Promise<{ username: string; homePath: string } | null>`, `completePath?(dirPath: string, prefix: string, signal?: AbortSignal): Promise<string[] | null>`, and `statColumns?: DriverStatColumnSpec[]` to `SchemanixDriver`.
  - Make `FetchGraphQLTransport`'s `x-gql-operation-name` header configurable (`operationNameHeader?: string | false`, defaulting to `"x-gql-operation-name"` in `AidDriver` so existing callers don't break, or `false` on generic instances).
  - Add lightweight `FetchHttpTransport` with configurable default headers (`User-Agent` / `Api-User-Agent`), optional cookie-jar/auth callback, and `AbortSignal` propagation.
- [x] **Milestone 0.2 (`@schemanix/shell`):**
  - Refactor `ls` column definitions (`builtins.ts`) so `AidDriver` supplies its own column/badge specs (`plays`, `actions`, `votes`, `saves`, `comments`, `+scr`, `3p`, `cc`) while `@schemanix/shell` retains universal columns (`owner`, `type`, `tags`, `flags`, `pin`, `pub`/`prv`/`unl`) + dynamic `entry.metadata` discovery for `ls -v`.
  - Make `help` scope summary and `/bin` `COMMAND_SPECS` examples domain-neutral; support driver-contributed `man <driver-id>` topic specs.
- [x] **Milestone 0.3 (`@schemanix/cli`):**
  - Extract a clean CLI **Driver Registry** supporting `--driver <aid|mediawiki>` and `--site <preset|url>` (defaulting to `aid` when `AID_TOKEN` / no `--site` is passed so all existing `snx` commands stay 100% backward-compatible).
  - Stamp `metadata.kind = "record"` in `AidDriver` story cards and add `--records-as` (keeping `--cards-as` as alias) in `webdav/projection.ts`, removing the `"storyCards"` path-name check.
- [x] **Milestone 0.4 (`@schemanix/web`):**
  - Extract generic `createWebSchemanixHost()` (`modal` + `readline` + `BrowserLocalFsDriver` + `ShellSession`) from `aid-bridge.ts`.
  - Decouple `@schemanix/web` core exports from `@schemanix/driver-aid` and `aid-connector`, moving site-specific wiring into isolated site adapters (`aid-bridge.ts` for AI Dungeon, `mediawiki-bridge.ts` for MediaWiki).
  - Keep `dist/schemanix.user.js` dedicated to AI Dungeon (preserving existing `@downloadURL`/`@updateURL` compatibility) and build a separate `dist/schemanix-mediawiki.user.js` bundle for Wikipedia / MediaWiki sites.
  - **Verification:** `npm run typecheck`, `npm test` (all existing 56+ tests pass), and `npm run build` succeed cleanly.

---

### Phase 1: `@schemanix/driver-mediawiki` Read-Only Core
*Goal: Full read/navigation/search support across Wikipedia and any MediaWiki site.*

- [x] **Milestone 1.1: Package Scaffold & MediaWiki Action API Client (`packages/driver-mediawiki`)**
  - Create universal ESM/TS package `@schemanix/driver-mediawiki` (zero Node-only imports; obeys Rule 4).
  - Implement `MediaWikiClient` wrapping `HttpTransport` / `fetch`:
    - Endpoint resolver (`--site wikipedia`, `<lang>.wikipedia`, `wiktionary`, `wikidata`, `uesp`, or arbitrary URL auto-probing `/w/api.php` ➔ `/api.php`).
    - Automatic `format=json&formatversion=2`, browser CORS `origin=*` when cross-origin/anonymous, and `User-Agent` / `Api-User-Agent` etiquette headers.
    - Cached `getSiteInfo()` (`general`, `namespaces`, `namespacealiases`) and batched `getPagesByTitle()` / `getPagesById()`.
- [x] **Milestone 1.2: `/site`, `/pages`, `sections/`, `revisions/` & Redirect Symlinks**
  - Implement `/` root, `/site` (`j:ro`), and `/pages` (`d:dir`, `E2BIG` on `cat`, visited LRU + `random/`).
  - Implement `/pages/<Title>` (`type: "directory"`, `modeTag: "j:ro"`, `cat` outputs canonical page JSON) with children:
    - `title`, `summary` (`ext: .md`, with lead-section strip fallback when `TextExtracts` is absent), `source` (`ext: .wiki`), `html` (`ext: .html`), `links` (`j:ro`), `templates` (`j:ro`), `categories/` (symlinks), `sections/` (`00 Lead`, `01 ...`), `revisions/` (`<revid>` snapshots), and `talk` symlink.
  - Implement `#REDIRECT` detection ➔ POSIX symlinks (`lstat` / `readlink` / transparent `stat` & `cd`).
  - Handle `/` in titles (`U+2215` `∕` in `readdir` + multi-segment slash fallback in path resolver).
- [x] **Milestone 1.3: `/categories`, `/namespaces`, `/search` & Entity Resolvers**
  - Implement `/categories/<Name>/{source,subcategories,pages}` with symlink projections.
  - Implement `/namespaces/<Namespace>/<Title>` dynamically driven by `siteinfo.namespaces`.
  - Implement `/search/{recent,query,prefix,by-id}` and optional `completePath()` live prefix completion on `/pages/` and `/categories/`.
  - Implement `resolveEntity()` (`pathof <pageid>`, `pathof <wiki-url>`), `idof`, and `ownerof` (`/home/<lastEditor>`), plus public `/home/<contributor>/{profile,source,talk,subpages,contributions}`.
  - **Verification:** Comprehensive Vitest suite (`packages/driver-mediawiki/test/driver-mediawiki.test.ts`) covering mainspace pages, redirects, slash titles (`TCP/IP`), missing `TextExtracts` fallback, sections, categories, search, and POSIX error codes (`ENOENT`, `ENOTDIR`, `E2BIG`, `EROFS`).

---

### Phase 2: Wikibase / Wikidata JSON-Tree & Shell Ergonomics
*Goal: Turn every Wikipedia article into a structured JSON knowledge graph node and tune `ls` / `man` ergonomics.*

- [x] **Milestone 2.1: Linked `wikidata` Node & `/wikidata/<QID>` Scope**
  - When `pageprops.wikibase_item` is present (or when connected directly to `www.wikidata.org`), expose `/pages/<Title>/wikidata` (`j:ro`) and `/wikidata/<QID>` (`j:ro`).
  - Normalize Wikibase entity JSON for clean interactive traversal (`id`, `label`, `description`, `aliases`, `claims` keyed by human-readable property or P-ID, `sitelinks`) so `json`, `cat -y`, and `cd /pages/Alan\ Turing/wikidata/claims` work seamlessly.
  - Wire `originof '/pages/Alan Turing'` ➔ `/wikidata/Q7251` and `pathof Q7251` ➔ `/pages/Alan Turing` (via current wiki's `dbname` sitelink).
- [x] **Milestone 2.2: MediaWiki `statColumns` & `man mediawiki`**
  - Register MediaWiki stat columns (`rev`/`revisions`, `watchers`, `ns`, `qid`/`wikidata`, `flags` showing `redir`, `semi`, `sysop`) for `ls -v`, `ls -O`, `ls -s`, and `ls -w`.
  - Add `/bin` / `man mediawiki` built-in reference page with idiomatic examples.
  - **Verification:** Unit tests + live read-only CLI smoke test against `en.wikipedia.org` and a third-party MediaWiki wiki (e.g., `en.uesp.net`).

---

### Phase 3: CLI Integration & Desktop Drive Mount (`snx serve` / `snx mount`)
*Goal: Mount Wikipedia or any MediaWiki site as a fast local OS drive.*

- [x] **Milestone 3.1: CLI Flags, Profiles & WebDAV Projection Tuning**
  - Wire `snx --site <preset|url>` / `snx mount W: --site wikipedia` (and `--page <Title>` to bind `/pages/active`) in `@schemanix/cli`.
  - Verify `metadata.extension` projection (`source.wiki`, `summary.md`, `01 Early life.wiki`, `wikidata.json`) in `SchemanixWebDavServer` so Explorer, VS Code, and CLI tools see clean file extensions without polluting shell names.
  - **Verification:** Ephemeral random-port (`port: 0`, never touching `8765`) WebDAV integration tests + live smoke test inspecting `PROPFIND` / `GET` on `/pages/Alan Turing/`.

---

### Phase 4: Authenticated Mode, User Sandboxes & Safe Mutations
*Goal: Full read/write support for personal `User:` sandboxes, watchlists, and opt-in wiki editing.*

- [x] **Milestone 4.1: Auth Transports (Browser Cookies, OAuth2 Bearer & CLI `BotPassword`)**
  - Implement OAuth2 bearer header (`MW_OAUTH_TOKEN`), CLI `BotPassword` login flow (`meta=tokens&type=login` ➔ `action=login` with in-memory session cookie jar), and browser same-origin cookie session mode.
  - Implement `resolveHomeDirectory()` returning `/home/<WikiUsername>` when authenticated (or `null` when anonymous).
- [x] **Milestone 4.2: Mutations (`writeFile`, `mkdir`/`touch` Subpages, `rename`, Watchlist `symlink`/`unlink`)**
  - Enforce **Rule 7 Public Namespace Guard** (`EROFS` outside `/home/<me>/*` unless `--allow-public-edit` is set).
  - Implement `writeFile` on `source` and `sections/<NN Heading>` via `meta=tokens&type=csrf` + `action=edit` with `baserevid` conflict detection and `$SNX_EDIT_SUMMARY`.
  - Implement creating new subpages under `~/sandbox` or `~/subpages/<Name>` via `writeFile` / `touch`.
  - Implement atomic `rename` (`mv`) via `action=move` (preserving revision history!).
  - Implement `~/watchlist` mutations: `ln -s /pages/<Title> ~/watchlist/` (`action=watch`) and `rm ~/watchlist/<Title>` (`action=watch&unwatch=1`).
  - **Verification:** Mocked mutation & conflict (`baserevid` mismatch, `EROFS` guard, CSRF token refresh) unit tests.

---

### Phase 5: Universal / MediaWiki Browser Userscript & Documentation
*Goal: Press ``Alt+Ctrl+` `` on Wikipedia or any MediaWiki wiki to pop open the Schemanix terminal.*

- [ ] **Milestone 5.1: Browser MediaWiki Bridge & Userscript (`dist/schemanix-mediawiki.user.js`)**
  - Build dedicated `dist/schemanix-mediawiki.user.js` (keeping `dist/schemanix.user.js` undisturbed for AI Dungeon, with modular site adapters so a combined bundle remains trivial later).
  - Auto-detect MediaWiki API paths via `window.mw?.config` or `<meta name="generator" content="MediaWiki ...">`.
  - Bind `/pages/active` dynamically to the current page (`wgPageName` or URL `/wiki/<Title>`), updating on SPA/VisualEditor navigation.
  - Display active wiki name + active page in the Schemanix modal header bar.
- [ ] **Milestone 5.2: Documentation (`MANUAL-MEDIAWIKI.md` & `README.md`)**
  - Author `MANUAL-MEDIAWIKI.md` (mirroring `MANUAL-AID.md`) covering zero-auth browsing, section piping, Wikidata JSON queries, mounting wikis with `snx mount`, `User:` sandboxes, and cross-wiki / AI Dungeon lore workflows.

---

## 6. Confirmed Design Decisions

1. **Separate Per-Platform Userscript Bundles First:**
   - Keep `dist/schemanix.user.js` dedicated to AI Dungeon (preserving existing `@downloadURL`/`@updateURL` links and minimal bundle size) and emit **`dist/schemanix-mediawiki.user.js`** as a separate MediaWiki/Wikipedia userscript. Because both share `createWebSchemanixHost()` via modular site adapters, an optional unified bundle can be added anytime later if desired.
2. **Single Canonical Mainspace Directory: `/pages` (No Duplicate Root Alias Symlink):**
   - `page` is MediaWiki's native schema noun across both the Action API (`query.pages`, `pageid`, `wgPageName`, `Special:AllPages`) and REST API (`/v1/page/{title}`), matching Schemanix's **Schema-Native Names** convention (`storyCards`, `actionWindow`).
   - It works naturally across Wikipedia (articles, lists, disambiguations), Wiktionary (entries), Wikisource (texts), Wikidata, and game/team wikis alike.
   - Avoiding a duplicate root symlink (`/articles -> /pages`) also prevents duplicate top-level folders in Windows Explorer (`snx mount`, where WebDAV dereferences symlinks as collections) and avoids double-walking during recursive `find /`.
3. **Default Public Namespace Write Guard (`publicEditPolicy: "user-only"`):**
   - Authenticated sessions default to read/write inside the user's own `User:<me>/*` (`~/sandbox`, `~/source`, `~/subpages`) and `~/watchlist`, while keeping live public namespaces (`EROFS`) locked unless `--allow-public-edit` (or `SNX_MW_ALLOW_PUBLIC_EDIT=1`) is explicitly enabled.
