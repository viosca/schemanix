# Schemanix 🌌

![Schemanix Hero Banner](assets/schemanix-banner.jpg)

[![Version](https://img.shields.io/badge/version-v0.5.0-blue.svg)]()
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![TypeScript ESM](https://img.shields.io/badge/TypeScript-ESM_Monorepo-3178c6.svg)]()
[![Tests](https://img.shields.io/badge/tests-100%25_passing-brightgreen.svg)]()

**The Schema-Native Virtual Operating System & POSIX Filesystem**

> *"In Unix, everything is a file. In Schemanix, every schema node is an operating system entity."*

---

## 🌟 What is Schemanix?

**Schemanix** is a portable virtual operating system layer and POSIX-compliant shell that mounts structured remote backends (GraphQL schemas, REST APIs, and object graphs) as a navigable hierarchical JSON-tree filesystem.

Instead of clicking through nested web forms and rigid dashboards, Schemanix lets developers and power users manage remote platforms with standard Unix tools:

* `ls -l`, `cd`, and `pushd`/`popd` to explore collections, verbatim-titled entities, `j:*` dual file+directory JSON-tree nodes, and virtual `by-type/` / `pinned/` symlink views.
* `/bin/json` & `/bin/yaml` (projections `.[].title`, `select(...)`, atomic `-i -s .path=val`), `patch`, and rate-limited `sed -i` / `xargs` for single-mutation multi-field refactors.
* `diff -r` across `j:*` trees and mounts, `less`/`more` with `/pattern` regex search and `y` JSON ⇄ YAML toggle, and `nano`/`edit` with `Alt+D` pre-save diff preview.
* Live `watch` (`-n 3` default) and `tail -f` with per-tick target path cache invalidation, plus `/local` host sync and `export` / `import`.

Schemanix is architected as a **5-package TypeScript/ESM monorepo** targeting two execution environments from one universal core:
1. **Embedded Web Shell (`@schemanix/web`)**: Runs inside browser userscripts like **[AID-QoL-Tool](https://github.com/viosca/AID-QoL-Tool)** (or standalone `schemanix.user.js`) in a lazy-loaded, keyboard-isolated, draggable Xterm.js modal.
2. **Standalone Desktop CLI (`@schemanix/cli`)**: Runs via `snx` / `schemanix` in Node.js for terminal workflows, CI/CD automation, and direct local filesystem syncing.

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

## 🏗️ Architectural Foundations

Schemanix combines clean custom kernel abstractions with focused, zero-bloat open-source building blocks:

* **Terminal UI ("The Glass")**: **[Xterm.js](https://xtermjs.org/)** (`@xterm/xterm` + `@xterm/addon-fit`) renders VT100/ANSI output at 60 FPS inside a keyboard-isolated container with a built-in `Alt+Y` JSON/YAML and `Alt+D` pre-save diff editor modal.
* **Pluggable Shell Engine (`@schemanix/shell`)**: Normalizes shell syntax into a lightweight **Schemanix Shell IR** behind a swappable `ShellParser` interface—powered by **`unbash`** (0-dep POSIX/Bash AST parser), **`picomatch`** (0-dep Bash globbing), and **`aid-getopt`** (POSIX short-flag clustering & GNU long options).
* **VFS Kernel (`@schemanix/core`)**: Async POSIX syscall layer (`stat`, `lstat`, `readdir`, `readFile`, `writeFile`, `rename`, `unlink`, `symlink`, `readlink`) with universal `j:*` JSON-tree traversal, LRU inode caching, collision-safe entity ID mapping, `AbortSignal` (`Ctrl+C`) cancellation, and token-bucket rate limiting.
* **Schema & User-Space Views**: Universal JSON-tree lens in `@schemanix/core` paired with **`js-yaml`** user-space `JSON ⇄ YAML` conversion across `/bin/json`, `/bin/yaml`, `less -y`, and `nano -y` (`Alt+Y` + `Alt+D` diff preview) in both Node.js and browser userscripts.

---

## 📚 Documentation & Guidelines

* **[MANUAL-AID.md](MANUAL-AID.md)**: **AI Dungeon User Manual & Getting Started Guide** — Browser web shell (`Alt+Ctrl+\``), Windows `snx` CLI, `/local` host mounts, WebDAV + WinFsp + `rclone` drive mounting, `$PATH` scripts, and `~/settings` environment persistence.
* **[GOLDEN_RULES.md](GOLDEN_RULES.md)**: **Mandatory Developer Tenets** — 7 golden rules guaranteeing cross-platform portability, zero kernel domain leakage, universal runtime compatibility, and safety guardrails.
* **[ARCHITECTURE.md](ARCHITECTURE.md)**: Monorepo topology, 4-layer architecture, swappable `ShellParser` IR, VFS syscall contract, and `@schemanix/driver-aid` design.
* **[PLANNING.md](PLANNING.md)**: Session-by-session implementation roadmap, `aid-getopt` POSIX mode prerequisite, and verification checkpoints.

---

## 📜 License

MIT License. Designed and developed by Randy Viosca.
