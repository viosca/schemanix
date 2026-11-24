# Schemanix Developer Golden Rules 📜

> **Core Tenet**: *Schemanix is a Universal Schema Operating System, not a single-platform tool. Domain backends (like AI Dungeon, GitHub, or Wikipedia) are merely interchangeable drivers.*

To maintain absolute portability, modularity, and runtime resilience across both embedded browser runtimes and desktop terminal environments, all contributors (human and AI) must strictly abide by these **Seven Golden Rules**.

---

## Rule 1: Zero Domain Leakage into the Kernel
* **The Principle**: The Schemanix Kernel (`schemanix-core`), the Virtual POSIX Shell interpreter, and the core VFS engine must **never** import, reference, or hardcode domain terminology or schema types from any specific target platform.
* **The Litmus Test**: Can someone mount GitHub, Wikipedia, Linear, or an arbitrary GraphQL/REST endpoint using this exact core bundle without encountering a single line of AI Dungeon code or domain assumptions?
* **Subsystem Boundary**:
  * ❌ *Forbidden in Core*: References to `adventure`, `storyCard`, `repo`, `issue`, `article`, or `Firebase`.
  * ✅ *Allowed in Core*: Inodes, paths, file descriptors, syscall interfaces, byte streams, and generic driver mount registries.
  * 📦 *Domain Placement*: All domain-specific schema logic lives exclusively inside isolated driver modules (e.g., `packages/driver-aid`, `packages/driver-github`).

---

## Rule 2: Strict POSIX Syscall Boundary
* **The Principle**: Communication between the Shell/Kernel and any schema driver must proceed **exclusively through standard VFS syscall contracts**:
  * `readdir(path: string): Promise<string[]>`
  * `stat(path: string): Promise<VFSStat>`
  * `readFile(path: string, encoding?: string): Promise<string | Uint8Array>`
  * `writeFile(path: string, content: string | Uint8Array): Promise<void>`
  * `unlink(path: string): Promise<void>`
  * `mkdir(path: string): Promise<void>`
  * `rmdir(path: string): Promise<void>`
  * `symlink(target: string, linkpath: string): Promise<void>`
* **Handling Platform Heterogeneity**: Remote APIs support different operations:
  * If a target is read-only (e.g., public Wikipedia or locked records), the driver must throw POSIX `EROFS` (Read-only file system).
  * If an operation cannot exist in the target schema (e.g., nesting GitHub issues via `mkdir`), the driver must throw POSIX `ENOTSUP` (Operation not supported).
  * Shell utilities (`touch`, `mkdir`, `rm`) must gracefully inspect these standard error codes and present clean, informative feedback to the user.

---

## Rule 3: The Universal "Graph-to-Tree" Projection Standard
* **The Principle**: Because remote APIs are usually flat relational records or object graphs with metadata, drivers must project their backend graphs into hierarchical directory trees following this standard:
  1. **Queries / Collections ➔ Root & Intermediate Directories** (e.g., `/adventures`, `/repos`, `/categories`).
  2. **Entity Nodes ➔ Directories or Files** (e.g., `/adventures/:id/` or `/issues/142.md`).
  3. **Entity Attributes / Scalars ➔ Virtual Files** (e.g., `memory.txt`, `README.md`, or serialized `.yaml`/`.json` records).
  4. **Tags / Labels / Metadata ➔ Virtual Filter Directories & Symlinks** (The "Gmail Labels as Folders" model):
     * AID Driver: `/cards/by-type/Person/Molly.yaml`, `/adventures/trash/`
     * GitHub Driver: `/issues/by-label/bug/142.md`, `/pulls/open/`
     * Wikipedia Driver: `/categories/Physics/Quantum.md`

---

## Rule 4: Universal Runtime Compatibility (Zero Node-Exclusive Core)
* **The Principle**: The Core Kernel and Shell must execute identically across four distinct runtime environments:
  1. An embedded browser userscript (e.g., Tampermonkey).
  2. A sandboxed Web Worker / Webview / iframe.
  3. A desktop Node.js CLI binary.
  4. Alternative JS runtimes (Bun, Deno).
* **Implementation Directives**:
  * **Never** import native Node modules (`fs`, `path`, `child_process`, `crypto`) directly into core packages.
  * Rely exclusively on web-standard primitives (`Uint8Array`, `TextEncoder`/`TextDecoder`, Web `fetch`, ES Modules).
  * For serialization and parsing, prefer lightweight, zero-dependency, pure-JS libraries that run seamlessly in both Node and browsers (e.g., `js-yaml`).

---

## Rule 5: Pluggable Transport & Auth Adapters
* **The Principle**: Drivers must never hardcode the mechanism used to dispatch HTTP/network requests or retrieve authentication credentials.
* **Implementation Directives**:
  * Drivers must accept a pluggable `Transport` interface:
    ```typescript
    interface SchemanixTransport {
      request<T>(query: string, variables?: Record<string, any>): Promise<T>;
      fetchRaw?(url: string, options?: RequestInit): Promise<Response>;
    }
    ```
  * In the browser: Transport uses `window.fetch` or `GM_xmlhttpRequest` with credentials extracted from active session storage or IndexedDB.
  * In desktop Node: Transport uses native `fetch` reading environment variables (`AID_TOKEN`, `GITHUB_TOKEN`) or local config files (`~/.config/schemanix/auth.json`).

---

## Rule 6: Remote APIs Are Not Local SSDs (Rate Limits & Caching by Default)
* **The Principle**: Disk syscalls on a remote API incur latency, network overhead, and strict rate-limiting quotas. The kernel and drivers must protect the backend from abuse.
* **Implementation Directives**:
  * **Inode / Stat Caching**: Read operations (`ls`, `stat`, tab-completion) must be backed by an in-memory LRU cache with a configurable TTL so browsing directories does not hammer remote APIs.
  * **Token-Bucket Throttling**: Batch file operations (`cp -r`, `rm *`, mass exports) must pass through a concurrency pool / token-bucket limiter to prevent rate-limit bans or HTTP 429 throttling.
  * **Cache Invalidation on Mutation**: Any successful mutating syscall (`writeFile`, `unlink`, `rmdir`) must immediately invalidate relevant cached paths.

---

## Rule 7: Fail Safe, Confirm Destruction
* **The Principle**: Remote databases rarely offer hardware trash cans or instantaneous `Ctrl+Z` undo capabilities.
* **Implementation Directives**:
  * Destructive commands (`rm`, `rmdir`) must operate in interactive confirmation mode (`-i`) by default unless the user explicitly passes the force flag (`-f`).
  * Where the underlying backend supports soft-deletion (e.g., AID's `deletedAt` field or GitHub issue closing), the driver must prefer soft-deletion over irreversible hard deletes.
