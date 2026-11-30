# Schemanix Model Context Protocol (MCP) Server Plan

**Target Package:** `@schemanix/mcp` (`packages/mcp`) + `snx mcp` CLI subcommand integration  
**Architectural Standards:** [GOLDEN_RULES.md](../GOLDEN_RULES.md), [ARCHITECTURE.md](../ARCHITECTURE.md), [PLAN-MEDIAWIKI.md](PLAN-MEDIAWIKI.md)

---

## 1. Vision & Strategic Goals ("One Universal OS Surface Instead of 50 API Tools")

Rather than wrapping individual GraphQL queries or REST endpoints into dozens of custom MCP tools, `@schemanix/mcp` exposes **Schemanix's unified POSIX shell and JSON-tree VFS** as a compact, agent-native MCP server.

### Why Schemanix + MCP Is a Force Multiplier for AI Agents
1. **Near-Zero Context-Window Overhead:** Traditional MCP servers register 30–80 endpoint-specific tools (`get_page`, `get_section`, `search_wiki`, `get_wikidata_claims`, `update_story_card`, ...), burning thousands of prompt tokens on every turn. `@schemanix/mcp` exposes *every* current and future Schemanix driver through **2 compact tools** (`snx_exec`, `snx_sites`), **`snx://` MCP Resources**, and **MCP Prompts**.
2. **Zero-Shot POSIX Fluency & Progressive Disclosure:** LLMs are deeply fluent in `ls`, `cat`, `grep`, `json`, `yaml`, `diff`, `patch`, `cp`, `mv`, `originof`, and `pathof`. Lazy section reads (`ls '/pages/Alan Turing/sections'`) and `j:*` scalar updates (`json -i -s .keys='...'`) eliminate giant payload dumps and full-document rewrite truncation.
3. **Cross-Platform Workflows via Shared `/local` Scratchpad:** A single registered MCP server lets an agent research on `wikipedia`, pull structured claims from `wikidata`, stage transformations in `/local`, and update Story Cards or sandboxes in `aid` or a team wiki in one conversation.
4. **Zero-Auth Instant Onboarding:** Running `npx -y @schemanix/mcp` with zero environment variables works immediately against Wikipedia/Wikidata (while automatically enabling authenticated AI Dungeon or MediaWiki sessions when `AID_TOKEN` or `MW_*` credentials are configured).

---

## 2. Package & Dependency Architecture (Acyclic & Golden-Rules Compliant)

- **Monorepo Placement:** `packages/mcp` (`@schemanix/mcp`), keeping `@schemanix/core` and `@schemanix/shell` 100% untouched by MCP concerns (**Rule 1**) and keeping browser userscript bundles (`@schemanix/web`) completely free of MCP SDK dependencies.
- **Two Internal Layers inside `packages/mcp`:**
  1. **Transport-Neutral MCP Core (`src/server.ts`, `src/session-pool.ts`, `src/memory-local-driver.ts`, `src/readonly-driver.ts`):**
     - Built on `@modelcontextprotocol/sdk` (`McpServer`) + `zod`, `@schemanix/core`, and `@schemanix/shell`.
     - Accepts an injected `McpSiteResolver` callback so unit tests (`InMemoryTransport`) and alternative JS runtimes (Web Workers, Deno, Bun) can host `createSchemanixMcpServer()` without Node-only couplings.
  2. **Node / Stdio CLI Host (`src/cli.ts`, `src/bin.ts`):**
     - Uses `StdioServerTransport` from `@modelcontextprotocol/sdk/server/stdio.js` and delegates driver resolution, `.env` loading, and optional host `--local <dir>` mounting to `@schemanix/cli` (`resolveCliDriver`, `loadCliEnv`, `NodeLocalFsDriver`).
     - Exposes binaries `schemanix-mcp` and `snx-mcp`.
- **Acyclic Workspace DAG:**
  - `@schemanix/mcp` depends on `@schemanix/cli` (reusing the driver registry with zero duplication).
  - In `@schemanix/cli`, an optional `snx mcp` subcommand resolves `@schemanix/mcp` via dynamic runtime `import(specifier)` (no static `tsconfig` project-reference cycle).
- **Strict Stdout Hygiene:** All diagnostic and startup logs in `bin.ts` write strictly to `process.stderr` (`console.error`), keeping `process.stdout` 100% pure JSON-RPC 2.0 frames.

---

## 3. MCP Protocol Surface Specification

### 3.1 Tools (`tools/list` & `tools/call`)

1. **`snx_exec`** — *Execute a POSIX / JSON-tree shell command or pipeline in Schemanix VFS*
   - **Input Schema:**
     - `command: string` *(required)* — Shell command or pipeline (e.g., `ls -l /pages`, `cat '/pages/Alan Turing/summary'`, `json '.claims."date of birth"' /wikidata/Q7251`).
     - `site?: string` *(optional)* — Target site preset, driver ID, or wiki URL (e.g., `"wikipedia"`, `"fr.wikipedia"`, `"wikidata"`, `"uesp"`, `"aid"`, `"https://coppermind.net"`). Omit to use the server's default site. Blocked with `EACCES` if `--lock-site` is enabled and `site` differs from the locked target.
     - `cwd?: string` *(optional)* — Temporary or new working directory override before executing `command`.
     - `stdin?: string` *(optional)* — Standard input text piped into the command (for clean multi-line `cat > file`, `patch`, or `json` payloads without complex shell quoting).
     - `timeoutMs?: number` *(optional)* — Per-call timeout override (`1000`–`120000`, default `30000`).
   - **Behavior & Output Envelope:**
     - Stateful per-`site` `ShellSession` preserves `cwd`, aliases, and VFS LRU cache across turns.
     - Forces `color: false` (zero ANSI escape noise).
     - Returns `stdout` + `stderr` (if non-empty) + concise `[exit: <code> | site: <site> | cwd: <cwd>]` status trailer, setting MCP `isError: true` when `exitCode !== 0`.

2. **`snx_sites`** — *Inspect active & available Schemanix sites, drivers, capabilities, and root VFS scopes*
   - **Input Schema:** `{ site?: string }` *(optional site to probe/describe)*.
   - **Output:** JSON summary of default site, `--lock-site` / `--read-only` / `/local` mode, active pooled sessions (`site`, `driverId`, `cwd`, `home`), registered driver IDs + presets, and `scopeDescriptions`.

### 3.2 Resources & Resource Templates (`resources/*`)

- **URI Scheme:** `snx://<site><vfsPath>`
  - Examples: `snx://wikipedia/pages/Alan%20Turing/summary`, `snx://wikidata/wikidata/Q7251`, `snx://aid/home/viosca/adventures/active/storyCards/Molly`, `snx://local/notes.md`.
- **Resource Templates (`resources/templates/list`):**
  - `snx://{site}/{+path}` — Read any VFS file or `j:*` JSON-tree node on any allowed site.
- **Concrete Listed Resources (`resources/list`):**
  - Exposes high-signal entrypoints for the default/active sessions (`/site`, `/pages/active` if bound, `~/adventures/active` if authenticated on AID, and top-level files currently staged in `/local`).
- **MIME Inference (`resources/read`):**
  - Maps `isJsonModeTag(stat.modeTag)` ➔ `application/json`, `metadata.extension === ".md"` ➔ `text/markdown`, `.wiki` ➔ `text/x-wiki`, `.html` ➔ `text/html`, `.yaml`/`.yml` ➔ `application/yaml`, default `text/plain`.
  - Directories without `j:*` JSON serialization (`d:dir`) return a clean directory listing preview (`ls -la` equivalent) or helpful hint rather than failing cryptically.

### 3.3 Prompts (`prompts/list` & `prompts/get`)

- **`schemanix-quickstart`:** Compact POSIX + `j:*` JSON-tree + `/bin/json` & `/bin/yaml` cheatsheet for agents.
- **Driver-Contributed Prompts (`driver-<id>`):** Dynamically synthesized from `driver.manualTopics` and `driver.scopeDescriptions` (e.g., `mediawiki-guide`, `aid-guide`).

---

## 4. Security, Sandboxing & Context-Window Guardrails

1. **Privilege Escalation Lock (Operator vs. Agent Boundary):**
   - Operator CLI flags (`--read-only`, `--lock-site`, `--allow-public-edit`) are enforced outside shell user-space:
     - When `--allow-public-edit` is **not** passed at MCP server startup, `MediaWikiDriver` ignores `SNX_MW_ALLOW_PUBLIC_EDIT` in `session.env` so a prompt-injected LLM cannot unlock live Wikipedia edits via `export SNX_MW_ALLOW_PUBLIC_EDIT=1`.
     - When `--read-only` is passed, `ReadOnlyDriverWrapper` intercepts `writeFile`, `rename`, `unlink`, `mkdir`, `rmdir`, and `symlink` across all drivers with POSIX `EROFS`.
2. **Safe `/local` Default (`InMemoryLocalFsDriver`):**
   - Desktop MCP hosts (Claude Desktop, Cursor, Antigravity) frequently spawn stdio servers with `cwd = $HOME` or system directories. Unlike interactive `snx`, `@schemanix/mcp` **never** mounts `process.cwd()` automatically.
   - By default, `/local` mounts a shared, quota-bounded (`32 MB` default) `InMemoryLocalFsDriver` (supporting full file/dir CRUD and `j:rw` `.json` traversal for cross-site staging).
   - Host disk access is enabled **only** when the user explicitly passes `--local <dir>` (and disabled completely with `--no-local`).
3. **Non-Interactive Execution & Timeout Enforcement:**
   - Interactive-only hooks (`confirm`, `openEditor`, `readPagerAction`) are omitted (`rm` without `-f` refuses safely; `less`/`more` acts like `cat`; `nano`/`edit` exits non-zero with a tip to use `stdin`, `json -i`, `sed -i`, or `patch`).
   - Every `snx_exec` call combines the MCP request cancellation `AbortSignal` with a bounded timer (`defaultTimeoutMs = 30_000`, max `120_000`), cleanly aborting unbounded `watch` / `tail -f` loops with an actionable timeout message.
4. **Output Bounding (Context-Window Shield):**
   - `stdout` and `stderr` are capped (`defaultMaxOutputBytes = 65_536`, configurable via `--max-output-bytes`). Truncated outputs append a clear byte count + narrowing hint (`head`, `tail`, `grep`, `json`, `sections/`).
5. **Session Pool Eviction:**
   - Caps active pooled site sessions (`maxSessions = 8` LRU) while keeping the shared `/local` mount intact.

---

## 5. Phased Implementation Roadmap

### Phase 1: Package Scaffold, Guardrails & Core MCP Tools (`snx_exec`, `snx_sites`)
*Goal: Safe, stateful multi-site MCP server core verified end-to-end over `InMemoryTransport`.*

- [x] **Milestone 1.1: Workspace Scaffold, `InMemoryLocalFsDriver` & `ReadOnlyDriverWrapper`**
  - Create `packages/mcp` (`@schemanix/mcp`), wire root `package.json`, `tsconfig.json`, and `vitest.config.ts`.
  - Implement quota-bounded `InMemoryLocalFsDriver` (matching `BrowserLocalFsDriver` / `NodeLocalFsDriver` `.json` `j:rw` semantics) and `ReadOnlyDriverWrapper`.
- [x] **Milestone 1.2: `McpSessionPool` & Privilege-Locked Driver Factory**
  - Implement lazy multi-site `ShellSession` pool with shared `/local`, `--lock-site` enforcement, operator-locked `allowPublicEdit` (blocking shell-env privilege escalation), default zero-auth site fallback (`wikipedia` when no `--site`/`--driver`/`AID_TOKEN` is set), per-call `cwd` & `stdin` support, `AbortSignal` + timeout cancellation, and UTF-8-safe output truncation.
- [x] **Milestone 1.3: `createSchemanixMcpServer()` & In-Memory MCP Test Suite**
  - Wire `@modelcontextprotocol/sdk` (`McpServer`) with `snx_exec` and `snx_sites`.
  - **Verification:** Vitest suite (`packages/mcp/test/mcp.test.ts`) using `@modelcontextprotocol/sdk` `Client` + `InMemoryTransport` testing multi-site execution, shared `/local` cross-site `cp`, `stdin` piping, `--read-only`, `--lock-site`, shell-env privilege escalation blocking, output truncation, and timeout cancellation.

---

### Phase 2: MCP Resources (`snx://`) & MCP Prompts
*Goal: Direct `@`-mentionable VFS resources and driver-aware agent starter prompts.*

- [x] **Milestone 2.1: `snx://{site}/{+path}` Resource Templates, Listings & MIME Inference**
  - Implement `resources/templates/list`, `resources/list` (active site entrypoints + staged `/local` files), and `resources/read` (JSON/Markdown/Wikitext/YAML MIME mapping + directory preview fallback).
- [ ] **Milestone 2.2: Driver-Aware MCP Prompts**
  - Expose `schemanix-quickstart` and dynamic driver manual prompts (`prompts/list`, `prompts/get`) backed by `driver.manualTopics` & `driver.scopeDescriptions`.
  - **Verification:** End-to-end MCP client tests covering `listResources`, `listResourceTemplates`, `readResource` (including `snx://wikipedia/...`, `snx://local/...`, `ENOENT`, and `--lock-site`), and `getPrompt`.

---

### Phase 3: CLI Binary (`schemanix-mcp` / `snx-mcp`), `snx mcp` Alias & Documentation
*Goal: Ready-to-run stdio MCP server for Claude Desktop, Antigravity, Cursor, and VS Code.*

- [ ] **Milestone 3.1: Stdio CLI Entrypoint & `snx mcp` Subcommand**
  - Implement `packages/mcp/src/cli.ts` & `src/bin.ts` (`StdioServerTransport`, strict `stderr`-only logging, all CLI flags & `--help`), plus runtime `snx mcp` subcommand delegation in `@schemanix/cli`.
  - **Verification:** Child-process stdio integration test spawning the built `dist/bin.js` over real stdin/stdout pipes and executing an MCP handshake + `snx_exec` call (verifying zero stdout pollution).
- [ ] **Milestone 3.2: `MANUAL-MCP.md` & Top-Level Docs (`README.md`, `ARCHITECTURE.md`)**
  - Author `MANUAL-MCP.md` with copy-paste configurations for Claude Desktop, Antigravity, Cursor, VS Code, and Windsurf; multi-site agent workflow examples; and sandboxing flag reference.
  - Update `README.md`, `ARCHITECTURE.md`, and `.github/workflows/sync.yml` (if needed — note `sync.yml` already runs `npm test` and `npm run build` across all workspaces).

---

## 6. Confirmed Design Decisions

1. **Canonical Package `@schemanix/mcp` with Minimal 2-Tool Surface:**
   - Exposes `snx_exec` and `snx_sites` alongside `snx://` MCP Resources and Prompts rather than per-endpoint tool sprawl, keeping LLM token overhead flat regardless of how many drivers Schemanix adds.
2. **Multi-Site `McpSessionPool` Sharing `/local` by Default:**
   - Agents can query multiple backends (`wikipedia`, `wikidata`, `aid`, custom wikis) and stage files across them in `/local` within a single server instance, while `--lock-site` restricts an instance to a single target when desired.
3. **Rule-7 Driver Defaults, Operator-Locked Escalation & Isolated `/local`:**
   - Enforces Rule-7 safe defaults (`~/sandbox` / drafts writable, live public namespaces & `publishScenario` locked), blocks shell-level privilege escalation (`SNX_MW_ALLOW_PUBLIC_EDIT`), supports `--read-only`, and defaults `/local` to an in-memory `InMemoryLocalFsDriver` unless `--local <dir>` is explicitly passed.
