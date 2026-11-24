# Schemanix System Architecture

This document outlines the technical design, subsystem boundaries, data models, and driver abstractions of **Schemanix**.

> [!IMPORTANT]
> **Adherence to Golden Rules**: Every subsystem and driver design in this architecture must strictly conform to the tenets established in **[GOLDEN_RULES.md](GOLDEN_RULES.md)**. Specifically, **Rule 1 (Zero Domain Leakage)** and **Rule 2 (Strict POSIX Syscall Boundary)** guarantee that Schemanix remains a generic, portable schema operating system rather than a single-platform tool.

---

## 1. Core Architectural Model

Schemanix models a remote Graph or GraphQL backend as a virtual POSIX operating system. The system divides into four decoupled layers:

```
┌────────────────────────────────────────────────────────┐
│ Layer 1: Presentation / Terminal UI ("The Glass")      │
│   - Xterm.js (ANSI grid, themes, cursor, input capture)│
│   - Draggable / Resizable Window Modal Host (Browser)  │
│   - Native TTY / Readline Interface (Node.js CLI)      │
└───────────────────────────┬────────────────────────────┘
                            │ Raw keystrokes & command strings
┌───────────────────────────▼────────────────────────────┐
│ Layer 2: Shell Interpreter & Execution Environment     │
│   - AST Parser / Lexer (quotes, flags, environment)    │
│   - Command Pipeline & Redirection (`|`, `>`, `<`)     │
│   - Builtin POSIX Utilities (ls, cd, cat, grep, cp, rm)│
│   - Process State: cwd, env ($USER, $PROMPT), history  │
└───────────────────────────┬────────────────────────────┘
                            │ Standard VFS Syscalls (readdir, readFile, writeFile, unlink, stat)
┌───────────────────────────▼────────────────────────────┐
│ Layer 3: Schemanix VFS Kernel & Caching Engine         │
│   - In-memory Virtual Filesystem Tree                  │
│   - Path Resolver (resolves absolute `/`, `~`, `..`)   │
│   - Inode / Entry Cache (LRU cache with TTL)           │
│   - Mount Manager (mounts drivers at designated paths) │
│   - Mutation Queue & Rate Limiter                      │
└───────────────────────────┬────────────────────────────┘
                            │ Domain Operations (fetchEntities, queryNode, mutateNode)
┌───────────────────────────▼────────────────────────────┐
│ Layer 4: Schema Drivers                                │
│   - AID Driver (`aid-driver` for AI Dungeon GraphQL)   │
│   - Future: Generic GraphQL Driver, GitHub Driver      │
└────────────────────────────────────────────────────────┘
```

---

## 2. Layer Details

### Layer 1: Terminal Display
* **Engine**: `@xterm/xterm` (v5+).
* **Addons**:
  * `@xterm/addon-fit`: Dynamically resizes terminal columns/rows when modal is dragged or resized.
  * `@xterm/addon-web-links`: Makes URLs clickable.
* **Themes**: Styled to inherit AID game theme accents (amber, electric cyan, oled black).

### Layer 2: Shell Interpreter
* **Engine**: Virtual Bash interpreter (leveraging `just-bash` or custom POSIX lexer).
* **Responsibilities**:
  * Lexing and tokenizing user input.
  * Resolving glob patterns (e.g. `rm *.yaml`, `ls cards/Molly*`).
  * Handling pipes (e.g. `cat memory.txt | grep "Dragon"`).
  * Maintaining current working directory (`cwd`) state.

### Layer 3: The Schemanix VFS Kernel
The VFS Kernel exposes the standard filesystem syscall contract:

```typescript
interface SchemanixFileSystem {
  stat(path: string): Promise<VFSStat>;
  readdir(path: string): Promise<string[]>;
  readFile(path: string, encoding?: string): Promise<string | Uint8Array>;
  writeFile(path: string, content: string | Uint8Array): Promise<void>;
  unlink(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  rmdir(path: string): Promise<void>;
}
```

#### Inode Cache & Rate Limiting:
* Graph APIs often impose strict rate limits. The kernel maintains an in-memory cache:
  * Directory listings have a configurable TTL (e.g., 30 seconds).
  * Explicit mutations (`writeFile`, `unlink`) immediately invalidate corresponding cache entries.
  * Bulk operations (`cp -r`) pass through a token-bucket rate limiter (e.g., maximum 5 concurrent GraphQL mutations).

---

## 3. Reference Implementation: The AI Dungeon Schema Driver (`aid-driver`)

The first production driver maps AI Dungeon's production GraphQL schema into the Schemanix VFS.

### Virtual Directory Layout:
```
/
├── adventures/
│   ├── [active] -> symlink to current adventure
│   ├── PPAY-feOMK7X-she-chose-you/
│   │   ├── cards/
│   │   │   ├── Molly.yaml
│   │   │   ├── High_Keep.yaml
│   │   │   └── Sword_of_Dawn.yaml
│   │   ├── context/
│   │   │   ├── memory.txt
│   │   │   ├── authors_note.txt
│   │   │   └── instructions.txt
│   │   ├── scripts/
│   │   │   └── adventureScripts.json
│   │   ├── state/
│   │   │   └── gameState.json
│   │   └── history.log
│   └── tLJwChUc2IK_-mixy-and-susan/
│       └── ...
├── scenarios/
│   ├── fantasy-core/
│   │   ├── prompt.txt
│   │   ├── cards/
│   │   └── scripts/
│   │       ├── sharedLibrary.js
│   │       ├── onInput.js
│   │       ├── onModelContext.js
│   │       └── onOutput.js
└── user/
    ├── profile.json
    └── settings.json
```

### Syscall to GraphQL Mapping Table:

| Virtual Path | Syscall | GraphQL Operation | Backend Mapping |
| :--- | :--- | :--- | :--- |
| `/adventures/` | `readdir()` | `query SearchMyContent` | `search(input: { isCurrentUser: true, contentType: "adventure" })` |
| `/adventures/:id` | `stat()` | `query GetGameplayAdventure` | `adventure(shortId: $shortId)` |
| `.../cards/` | `readdir()` | `query GetStoryCards` | `adventure.storyCards.map(c => sanitize(c.title) + ".yaml")` |
| `.../cards/:name.yaml` | `readFile()` | `query GetStoryCards` | Formats `title`, `type`, `keys`, `value`, `isPinned` as YAML/prose |
| `.../cards/:name.yaml` | `writeFile()` | `mutation UpdateStoryCard` | Parses YAML/prose and commits `updateStoryCard(input: ...)` |
| `.../cards/:name.yaml` | `unlink()` | `mutation DeleteStoryCard` | Commits `deleteStoryCard(input: ...)` |
| `.../context/memory.txt` | `readFile()` | `query GetGameplayAdventure` | Returns `adventure.memory` |
| `.../context/memory.txt` | `writeFile()`| `mutation UpdateAdventure` | Commits updated `memory` |
| `.../scripts/sharedLibrary.js` | `readFile()` | `query GetScenarioDetails` | Returns `scenario.state.scripts.sharedLibrary` |
| `.../scripts/sharedLibrary.js` | `writeFile()`| `mutation UpdateScenarioScripts`| Commits updated code to scenario |

---

## 4. Multi-Target Deployment Strategy

Schemanix is authored as a single TypeScript/ESM codebase that compiles into two distributions:

### Target A: `schemanix-web` (Embedded Browser Bundle)
* Bundled into a standalone userscript module or directly consumed by `AID-QoL-Tool`.
* Uses browser `fetch` with the active Firebase Bearer token extracted from IndexedDB.
* Renders into an AID-native styled DOM modal powered by Xterm.js.

### Target B: `schemanix-cli` (Node.js Desktop Binary)
* Installed globally (`npm install -g schemanix` or run via `npx snx`).
* Reads authentication from `.env` or local credential store.
* Can pipe output directly to host OS tools (e.g. `snx cat /adventures/active/cards/Molly.yaml > ./local_molly.yaml`).
