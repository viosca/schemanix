# Schemanix 🌌

![Schemanix Hero Banner](assets/schemanix-banner.jpg)

[![Version](https://img.shields.io/badge/version-v0.6.5-blue.svg)]()
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![TypeScript ESM](https://img.shields.io/badge/TypeScript-ESM_Monorepo-3178c6.svg)]()
[![Tests](https://img.shields.io/badge/tests-100%25_passing-brightgreen.svg)]()

**The Schema-Native Virtual Operating System & POSIX Filesystem**

> *"In Unix, everything is a file. In Schemanix, every schema node is an operating system entity."*

---

> [!TIP]
> **Already have [Tampermonkey](https://www.tampermonkey.net/)? In a hurry? 1-Click Browser Install** *(no Node.js or API tokens required)*:
> * 🎮 **AI Dungeon (`play.aidungeon.com`):** **[Install `schemanix-aid.user.js`](https://github.com/viosca/schemanix/raw/main/dist/schemanix-aid.user.js)** · [AI Dungeon Manual](MANUAL-AID.md)
> * 🌐 **Wikipedia, Wikidata & MediaWiki:** **[Install `schemanix-mediawiki.user.js`](https://github.com/viosca/schemanix/raw/main/dist/schemanix-mediawiki.user.js)** · [MediaWiki Manual](MANUAL-MEDIAWIKI.md)
>
> *Once installed, open any supported page and press **`Alt+Ctrl+\``** (or click the Tampermonkey menu item) to toggle the terminal.*

---

## ⚡ Quick Install (CLI & MCP)

Run Schemanix immediately with Node.js 20+ (zero auth needed for Wikipedia, Wikidata & MediaWiki):

```bash
# Launch interactive POSIX shell or run a one-shot query:
npx -y schemanix --site wikipedia
npx -y schemanix --site wikipedia -c "cat '/pages/Alan Turing/summary'"

# Or install globally (`snx`, `schemanix`, `snx-mcp`, `schemanix-mcp`):
npm install -g schemanix
```

Add `@schemanix/mcp` to Claude Desktop, Antigravity, Cursor, VS Code Copilot, Windsurf, or Claude Code (see [MANUAL-MCP.md](MANUAL-MCP.md)):

```json
{
  "mcpServers": {
    "schemanix": {
      "command": "npx",
      "args": ["-y", "@schemanix/mcp"]
    }
  }
}
```

---

## 🌟 What is Schemanix?

**Schemanix** is a portable virtual operating system layer and POSIX-compliant shell that mounts structured remote backends (GraphQL schemas, REST APIs, and object graphs) as a navigable hierarchical JSON-tree filesystem.

Instead of clicking through nested web forms and rigid dashboards, Schemanix lets developers and power users manage remote platforms with standard Unix tools:

* `ls -l`, `cd`, and `pushd`/`popd` to explore collections, verbatim-titled entities, `j:*` dual file+directory JSON-tree nodes, and virtual `by-type/` / `pinned/` symlink views.
* `/bin/json` & `/bin/yaml` (projections `.[].title`, `select(...)`, atomic `-i -s .path=val`), `patch`, and rate-limited `sed -i` / `xargs` for single-mutation multi-field refactors.
* `diff -r` across `j:*` trees and mounts, `less`/`more` with `/pattern` regex search and `y` JSON ⇄ YAML toggle, and `nano`/`edit` with `Alt+D` pre-save diff preview.
* Live `watch` (`-n 3` default) and `tail -f` with per-tick target path cache invalidation, plus `/local` host sync and `export` / `import`.

Schemanix is architected as a **7-package TypeScript/ESM monorepo** (`@schemanix/core`, `@schemanix/shell`, `@schemanix/driver-aid`, `@schemanix/driver-mediawiki`, `@schemanix/cli`, `@schemanix/mcp`, `@schemanix/web`) targeting three execution environments from one universal core:
1. **Embedded Web Shell (`@schemanix/web`)**: Runs inside browser userscripts — **`dist/schemanix-aid.user.js`** for AI Dungeon (standalone or alongside **[AID-QoL-Tool](https://github.com/viosca/AID-QoL-Tool)**) and **`dist/schemanix-mediawiki.user.js`** for Wikipedia, Wikidata, and any MediaWiki site — in a lazy-loaded, keyboard-isolated, draggable Xterm.js modal (`Alt+Ctrl+\``).
2. **Standalone Desktop CLI (`@schemanix/cli`)**: Runs via `snx` / `schemanix` in Node.js (e.g. `snx` for AI Dungeon, `snx --site wikipedia` for zero-auth Wikipedia/MediaWiki browsing, or `snx mount W: --site wikipedia -p 8766` for WebDAV drive mounting) for terminal workflows, CI/CD automation, and direct local filesystem syncing.
3. **Model Context Protocol Server (`@schemanix/mcp`)**: Exposes every Schemanix driver to AI agents (Claude Desktop, Antigravity, Cursor, VS Code, Claude Code) via `schemanix-mcp` / `snx mcp` using a compact 2-tool surface (`snx_exec`, `snx_sites`), `snx://` resources, driver-aware prompts, and a shared `/local` scratchpad.

---

## 🖥️ Example Session (`@schemanix/driver-aid`)

Pressing ``Alt+Ctrl+` `` in AI Dungeon (or running `snx` in your desktop terminal):

```bash
viosca@schemanix:~$ cd ~/adventures/active/storyCards
viosca@schemanix:~/adventures/active/storyCards$ ls -l
d:dir  -       viosca     -  Nov 27 2026 14:00  by-type
d:dir  -       viosca     -  Nov 27 2026 14:00  pinned
j:rw   c2      viosca  312B  Nov 27 2026 14:00  'Chiba Clinic'
j:rw   c1      viosca  420B  Nov 27 2026 14:00  Molly

# Traverse directly into any j:* JSON-tree node and read raw unescaped scalar leaves:
viosca@schemanix:~/adventures/active/storyCards$ cd Molly
viosca@schemanix:~/adventures/active/storyCards/Molly$ cat keys
molly, herbalist, razor

# Self-rename atomically (preserves card ID and auto-syncs $PWD):
viosca@schemanix:~/adventures/active/storyCards/Molly$ mv . '../Molly Prime'
viosca@schemanix:~/adventures/active/storyCards/Molly Prime$ pwd
/home/viosca/adventures/active/storyCards/Molly Prime

# Query sibling records and commit multi-field updates in a single writeFile mutation:
viosca@schemanix:~/adventures/active/storyCards/Molly Prime$ json 'select(.isPinned) | .title' ..
[
  "Molly Prime"
]
viosca@schemanix:~/adventures/active/storyCards/Molly Prime$ json -i -s .isPinned=true -s .keys='molly, razor, blade' .

# Live-watch gameplay state and sync backups directly to /local:
viosca@schemanix:~/adventures/active/storyCards$ watch cat ~/adventures/active/actionWindow
viosca@schemanix:~/adventures/active/storyCards$ cp 'Molly Prime' /local/backup/
[+] Copied 1 file.
```

---

## 🌐 Example Session (`@schemanix/driver-mediawiki`)

Pressing ``Alt+Ctrl+` `` on Wikipedia / MediaWiki (or running `npx snx --site wikipedia` with zero auth):

```bash
snx:/$ ls -lH -O rev,watchers,qid,flags /pages/Alan\ Turing
snx:/$ cat '/pages/Alan Turing/summary'
Alan Mathison Turing OBE FRS (23 June 1912 – 7 June 1954) was an English mathematician, computer scientist, logician, cryptanalyst, philosopher, and theoretical biologist.

# Lazy per-section reading without fetching massive reference lists:
snx:/$ ls -1N '/pages/Alan Turing/sections'
00 Lead
01 Early life and education
02 Career and research
...
snx:/$ cat '/pages/Alan Turing/sections/01 Early life and education' | grep -i Sherborne

# Follow #REDIRECT symlinks and jump to linked Wikidata JSON trees:
snx:/$ ls -ld -O rev,flags /pages/AI
l:lnk  r3921  -  -  Nov 29 2026 12:00  AI -> /pages/Artificial intelligence  [redir]
snx:/$ originof '/pages/Alan Turing'
/wikidata/Q7251
snx:/$ json '.claims' /wikidata/Q7251

# Or mount Wikipedia as a local Explorer / VS Code / Obsidian drive:
# npx snx mount W: --site wikipedia -p 8766 --page "Alan Turing"
```

---

## 📊 AI Agent Token Efficiency Benchmarks

Conventional API-backed MCP servers trigger **two compounding token drains**: (1) registering 30–60 endpoint-specific tool schemas on **every turn** regardless of whether they are called, and (2) returning raw, unprojected JSON/wikitext payloads that force multi-turn client filtering.

`@schemanix/mcp` replaces sprawling endpoint catalogs with **2 tools (`snx_exec`, `snx_sites`)**, lazy `j:*` subtree traversal, server-side Unix pipes, and compact `toon`/`gron` serialization:

### Per-Turn MCP Schema Footprint

| Surface | Tool Count | Schema + Instructions (UTF-8) | Est. Input Tokens (`bytes/4`) | Over a 10-Turn Session |
| --- | ---: | ---: | ---: | ---: |
| Conventional multi-endpoint REST/GraphQL MCP *(illustrative 50 tools @ ~1–1.4 KB each)* | ~50 tools | ~50–70 KB | ~12,500–17,500 / turn | ~125,000–175,000 |
| **`@schemanix/mcp` v0.6.3** *(measured live via `tools/list` + `InitializeResult`)* | **2 tools** | **3,708 B** (`2,472 B` tools + `1,236 B` instructions) | **~927 / turn** (**−93% to −95%**) | **~9,270** |

### Live Payload & Serialization Reductions

All measurements below were captured directly from `@schemanix/mcp` v0.6.3 over stdio JSON-RPC (token estimates use `ceil(UTF-8 bytes / 4)`):

| Scenario | Unfiltered Baseline | Schemanix Operation | Returned Payload | Savings |
| --- | ---: | --- | ---: | ---: |
| **Wikipedia article** (`/pages/Alan Turing/source`) | 176,564 B (`~44,141 tok`) | `cat '/pages/Alan Turing/summary'` | 2,631 B (`~658 tok`) | **−98.5%** |
| **Wikipedia outline** (`/pages/Alan Turing`) | 176,564 B (`~44,141 tok`) | `ls -1N '/pages/Alan Turing/sections'` | 746 B (`~187 tok`) | **−99.6%** |
| **Wikipedia targeted section** | 176,564 B (`~44,141 tok`) | `cat '/pages/Alan Turing/sections/01 Early life and education'` | 17,170 B (`~4,293 tok`) | **−90.3%** |
| **Wikipedia server-side `grep` pipe** | 176,564 B (`~44,141 tok`) | `cat '.../01 Early life and education' \| grep -i Sherborne` | 2,371 B (`~593 tok`) | **−98.7%** |
| **Wikidata scalar leaf** (`/wikidata/Q7251`) | 117,023 B (`~29,256 tok`) | `cat /wikidata/Q7251/descriptions/en` | 76 B (`~19 tok`) | **−99.9%** |
| **Wikidata subtree JSON** (`/wikidata/Q7251`) | 117,023 B (`~29,256 tok`) | `cat /wikidata/Q7251/claims/P69` | 2,689 B (`~673 tok`) | **−97.7%** |
| **Wikidata subtree TOON** (`/wikidata/Q7251`) | 117,023 B (`~29,256 tok`) | `cat -t /wikidata/Q7251/claims/P69` | 1,617 B (`~405 tok`) | **−98.6%** *(−39.9% vs. subtree JSON)* |
| **25-entity collection** (`/local/cards.json`) | 4,832 B (`~1,208 tok`, pretty JSON) | `cat -y /local/cards.json` (`YAML`) | 3,766 B (`~942 tok`) | **−22.1%** |
| **25-entity collection** (`/local/cards.json`) | 4,832 B (`~1,208 tok`, pretty JSON) | `cat -t /local/cards.json` (`TOON`) | 2,461 B (`~616 tok`) | **−49.1%** |

> Re-run these live checks anytime against your local build via `npm run bench:tokens` ([`scripts/benchmark-tokens.mjs`](scripts/benchmark-tokens.mjs), or pass `--offline` to skip network calls).

---

## 🏗️ Architectural Foundations

Schemanix combines clean custom kernel abstractions with focused, zero-bloat open-source building blocks:

* **Terminal UI ("The Glass")**: **[Xterm.js](https://xtermjs.org/)** (`@xterm/xterm` + `@xterm/addon-fit`) renders VT100/ANSI output at 60 FPS inside a keyboard-isolated container with a built-in `Alt+Y` JSON/YAML and `Alt+D` pre-save diff editor modal.
* **Pluggable Shell Engine (`@schemanix/shell`)**: Normalizes shell syntax into a lightweight **Schemanix Shell IR** behind a swappable `ShellParser` interface—powered by **`unbash`** (0-dep POSIX/Bash AST parser), **`picomatch`** (0-dep Bash globbing), and **[`ungetopt`](https://github.com/viosca/ungetopt)** (0-dep POSIX/GNU & Perl `Getopt::Long` option parser).
* **VFS Kernel (`@schemanix/core`)**: Async POSIX syscall layer (`stat`, `lstat`, `readdir`, `readFile`, `writeFile`, `rename`, `unlink`, `symlink`, `readlink`) with universal `j:*` JSON-tree traversal, LRU inode caching, collision-safe entity ID mapping, `AbortSignal` (`Ctrl+C`) cancellation, and token-bucket rate limiting.
* **Schema & User-Space Views**: Universal JSON-tree lens in `@schemanix/core` paired with **`js-yaml`** (`yaml`), **`toon`** (LLM token-compact tabular view), and **`gron`** (`path = value` flattening/ungron) across `/bin/json`, `/bin/yaml`, `/bin/toon`, `/bin/gron`, `cat -y/-t`, `less -y`, and `nano -y` in both Node.js and browser userscripts.

---

## 📚 Documentation & Guidelines

* **[MANUAL-AID.md](MANUAL-AID.md)**: **AI Dungeon User Manual & Getting Started Guide** — Browser web shell (`schemanix-aid.user.js`, `Alt+Ctrl+\``), Windows `snx` CLI, `/local` host mounts, WebDAV + WinFsp + `rclone` drive mounting, `$PATH` scripts, and `~/settings` environment persistence.
* **[MANUAL-MEDIAWIKI.md](MANUAL-MEDIAWIKI.md)**: **Wikipedia, Wikidata & MediaWiki User Manual** — Zero-auth browser terminal (`schemanix-mediawiki.user.js`) & `snx --site` CLI, lazy section piping, Wikidata JSON-tree queries, WebDAV drive mounting (`W:`), `User:` sandboxes, and safe editing.
* **[docs/MEDIAWIKI-SITES.md](docs/MEDIAWIKI-SITES.md)**: **Supported MediaWiki Sites Directory** — Presets, Wikimedia sister projects, wiki farms (`wiki.gg`, Miraheze, Fandom, Liquipedia), and major gaming, Linux/dev, and science wikis.
* **[MANUAL-MCP.md](MANUAL-MCP.md)**: **MCP Server & AI Agent Guide** — Connect Claude Desktop, Antigravity, Cursor, VS Code, or Claude Code via `schemanix-mcp` / `snx mcp` with multi-site sessions, `snx://` resources, `/local` cross-site staging, and sandboxing flags.
* **[GOLDEN_RULES.md](GOLDEN_RULES.md)**: **Mandatory Developer Tenets** — 7 golden rules guaranteeing cross-platform portability, zero kernel domain leakage, universal runtime compatibility, and safety guardrails.
* **[ARCHITECTURE.md](ARCHITECTURE.md)**: Monorepo topology, 4-layer architecture, swappable `ShellParser` IR, VFS syscall contract, and `@schemanix/driver-aid` design.
* **[PLANNING.md](PLANNING.md)**: Initial monorepo implementation roadmap and verification checkpoints.
* **[docs/ROADMAP-DRIVERS.md](docs/ROADMAP-DRIVERS.md)**: **Planned Public-Knowledge & Archival Drivers** — Proposed `drivers/` specs for arXiv, Internet Archive, Wayback Machine, Library of Congress, and Public Radio & TV.
* **[docs/PLAN-MEDIAWIKI.md](docs/PLAN-MEDIAWIKI.md)**: Multi-platform decoupling & universal MediaWiki + Wikibase driver architecture and milestone checklist.
* **[docs/PLAN-MCP.md](docs/PLAN-MCP.md)**: Model Context Protocol server (`@schemanix/mcp`) architecture, security model, and milestone checklist.

---

## 📜 License

MIT License. Designed and developed by Randy Viosca.
