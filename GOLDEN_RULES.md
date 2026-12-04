# Schemanix Developer Golden Rules 📜

> **Core Tenet**: *Schemanix is a Universal Schema Operating System, not a single-platform tool. Domain backends (like AI Dungeon, GitHub, or Wikipedia) are merely interchangeable drivers.*

To maintain absolute portability, modularity, and runtime resilience across both embedded browser runtimes and desktop terminal environments, all contributors (human and AI) must strictly abide by these **Seven Golden Rules**.

---

## Rule 1: Zero Domain Leakage into the Kernel & Shell
* **The Principle**: The Schemanix Kernel (`@schemanix/core`) and the Virtual POSIX Shell (`@schemanix/shell`) must **never** import, reference, or hardcode domain terminology or schema types from any specific target platform.
* **The Litmus Test**: Can someone mount GitHub, Wikipedia, Linear, or an arbitrary GraphQL/REST endpoint using `@schemanix/core` and `@schemanix/shell` without encountering a single line of AI Dungeon code or domain assumptions?
* **Physical Enforcement (Monorepo Isolation)**:
  * ❌ *Forbidden in Core & Shell*: References to `adventure`, `storyCard`, `repo`, `issue`, `article`, or `Firebase`.
  * ✅ *Allowed in Core & Shell*: Inodes, paths, file descriptors, syscall interfaces, byte streams, POSIX error codes, shell IR nodes, and generic driver mount registries.
  * 📦 *Domain Placement*: All domain-specific schema logic lives exclusively inside isolated workspace driver packages under `drivers/` (e.g., `drivers/aid`, `drivers/mediawiki`, `drivers/arxiv`), which depend on `@schemanix/core`—never the reverse.

---

## Rule 2: Strict POSIX Syscall Boundary
* **The Principle**: Communication between the Shell/Kernel and any schema driver must proceed **exclusively through standard async VFS syscall contracts**:
  * `stat(path: string): Promise<VFSStat>` *(resolves symlinks)*
  * `lstat(path: string): Promise<VFSStat>` *(inspects symlink itself without following)*
  * `readdir(path: string): Promise<VFSDirEntry[]>`
  * `readFile(path: string, encoding?: string): Promise<string | Uint8Array>`
  * `writeFile(path: string, content: string | Uint8Array): Promise<void>`
  * `rename(oldPath: string, newPath: string): Promise<void>` *(atomic server-side rename/move without destructive create+delete)*
  * `unlink(path: string): Promise<void>`
  * `mkdir(path: string): Promise<void>`
  * `rmdir(path: string): Promise<void>`
  * `symlink(target: string, linkPath: string): Promise<void>`
  * `readlink(linkPath: string): Promise<string>`
* **Handling Platform Heterogeneity**: Remote APIs support different operations:
  * If a target is read-only (e.g., public Wikipedia or locked records), the driver must throw POSIX `EROFS` (Read-only file system).
  * If an operation cannot exist in the target schema (e.g., nesting GitHub issues via `mkdir`), the driver must throw POSIX `ENOTSUP` (Operation not supported).
  * Shell utilities (`touch`, `mkdir`, `mv`, `rm`) must gracefully inspect these standard error codes and present clean, informative feedback to the user.

---

## Rule 3: The Universal "Graph-to-Tree" Projection Standard
* **The Principle**: Because remote APIs are usually flat relational records or object graphs with metadata (and often allow duplicate human-readable titles), drivers must project their backend graphs into hierarchical directory trees following this standard:
  1. **Queries / Collections ➔ Root & Intermediate Directories** (e.g., `/adventures`, `/repos`, `/categories`).
  2. **Entity Nodes ➔ Deterministic Directories or Files** (e.g., `/adventures/She_Chose_You--PPAY-feOMK7X/` or `/issues/142.md`).
  3. **Collision-Safe Filenames & Inode Mapping**:
     * Path-breaking characters (`/`, NUL, control chars) must be sanitized.
     * Duplicate entity titles within the same directory must be deterministically disambiguated (e.g., `Guard.yaml`, `Guard__2.yaml`) and backed by an **Inode Map (`virtualPath ➔ backendEntityId`)** so edits never collide or overwrite sibling records.
  4. **Entity Attributes / Scalars ➔ Virtual Files** (e.g., `memory.txt`, `README.md`, or serialized `.yaml`/`.json` records).
  5. **Tags / Labels / Metadata ➔ Virtual Filter Directories & Symlinks** (The "Gmail Labels as Folders" model):
     * AID Driver: `/cards/by-type/Person/Molly.yaml`, `/adventures/trash/`
     * GitHub Driver: `/issues/by-label/bug/142.md`, `/pulls/open/`
     * Wikipedia Driver: `/categories/Physics/Quantum.md`

---

## Rule 4: Universal Runtime Compatibility (Zero Node-Exclusive Core)
* **The Principle**: `@schemanix/core`, `@schemanix/shell`, and universal drivers (`@schemanix/driver-aid`) must execute identically across four distinct runtime environments:
  1. An embedded browser userscript (e.g., Tampermonkey).
  2. A sandboxed Web Worker / Webview / iframe.
  3. A desktop Node.js CLI binary (`@schemanix/cli`).
  4. Alternative JS runtimes (Bun, Deno).
* **Implementation Directives**:
  * **Never** import native Node modules (`node:fs`, `node:path`, `node:child_process`, `node:crypto`) inside `core`, `shell`, or universal schema drivers. (Host-specific drivers such as a Node `LocalFsDriver` belong strictly in `@schemanix/cli`).
  * Rely exclusively on web-standard primitives (`Uint8Array`, `TextEncoder`/`TextDecoder`, `AbortSignal`, Web `fetch`, ES Modules).
  * Avoid heavy WASM/compiler monoliths in browser-targeted packages; prefer lightweight, zero-dependency, pure-JS libraries (`unbash`, `picomatch`, `ungetopt`, `js-yaml`).

---

## Rule 5: Pluggable, Protocol-Neutral Transport & Auth Adapters
* **The Principle**: Drivers must never hardcode the mechanism used to dispatch network requests or retrieve authentication credentials, nor should core assume every backend is GraphQL.
* **Implementation Directives**:
  * Core exposes clean protocol interfaces (`HttpTransport` for REST/generic APIs and `GraphQLTransport` for GraphQL endpoints, including `operationName` metadata required by gateways like AI Dungeon's `x-gql-operation-name` header):
    ```typescript
    export interface HttpTransport {
      fetch(url: string, init?: RequestInit): Promise<Response>;
    }

    export interface GraphQLTransport {
      request<T>(
        operationName: string,
        query: string,
        variables?: Record<string, unknown>,
        signal?: AbortSignal
      ): Promise<T>;
    }
    ```
  * In the browser (`@schemanix/web`): Transport uses `unsafeWindow.fetch` / `window.fetch` or `GM_xmlhttpRequest` with credentials acquired from active session storage or IndexedDB.
  * In desktop Node (`@schemanix/cli`): Transport uses native `fetch` reading environment variables (`AID_TOKEN`, `GITHUB_TOKEN`) or local config files (`~/.config/schemanix/auth.json`).

---

## Rule 6: Remote APIs Are Not Local SSDs (Rate Limits, Caching & Cancellation)
* **The Principle**: Disk syscalls on a remote API incur latency, network overhead, and strict rate-limiting quotas. The kernel and drivers must protect the backend from abuse.
* **Implementation Directives**:
  * **Inode / Stat Caching**: Read operations (`ls`, `stat`, tab-completion) must be backed by an in-memory LRU cache with a configurable TTL, fetching shallow metadata on `readdir` and deferring heavy body fetches until `readFile`.
  * **Token-Bucket Throttling**: Batch file operations (`cp -r`, `rm *`, mass imports) must pass through a concurrency pool / token-bucket limiter to prevent rate-limit bans or HTTP 429 throttling.
  * **Abortable Operations (`Ctrl+C`)**: Long-running pipelines and batch syscalls must honor `AbortSignal` so pressing `Ctrl+C` cleanly halts queued network mutations.
  * **Cache Invalidation on Mutation**: Any successful mutating syscall (`writeFile`, `rename`, `unlink`, `rmdir`) must immediately invalidate relevant cached paths.

---

## Rule 7: Fail Safe, Confirm Destruction & Guard Production State
* **The Principle**: Remote databases rarely offer hardware trash cans or instantaneous `Ctrl+Z` undo capabilities, and automated mutations can impact live public listings.
* **Implementation Directives**:
  * Destructive commands (`rm`, `rmdir`) must operate in interactive confirmation mode (`-i`) by default unless the user explicitly passes the force flag (`-f`).
  * Where the underlying backend supports soft-deletion (e.g., AID's `deletedAt` field or GitHub issue closing), the driver must prefer soft-deletion over irreversible hard deletes.
  * Public catalog operations (such as AI Dungeon's `publishScenario`) must be **hard-blocked by default** in drivers unless explicitly overridden by a deliberate publish flag, defaulting all edits to safe draft state (`viewPublished: false`).
