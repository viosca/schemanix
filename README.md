# Schemanix 🌌

**The Schema-Native Virtual Operating System & POSIX Filesystem**

```
   ____      __                                 _      
  / __/_____/ /  ___ __ _  ___ _ ___  (_)__ __ (_)___ _
 _\ \ / __/ _ \ / -_)  ' \/ _ `/ / _ \/ / \ \ // / _ `/
/___/ \__/_//_/ \__/_/_/_/\_,_/_/_//_/_/_/_\_\/_/\_, / 
                                                 /___/  
```

> *"In Unix, everything is a file. In Schemanix, every schema node is an operating system entity."*

---

## 🌟 What is Schemanix?

**Schemanix** is a portable virtual operating system layer and POSIX-compliant shell that mounts structured remote backends (GraphQL schemas, REST APIs, and object graphs) as a navigable hierarchical file system.

Instead of clicking through nested web forms and rigid dashboards, Schemanix lets developers and power users manage remote platforms with standard Unix tools:

* `ls -la` and `cd` to explore collections, entities, and tag/type views (projected like Gmail labels into virtual folders).
* `cat` and `grep -i` to inspect and search across dozens of records in milliseconds.
* `mv`, `cp -r`, and `rm` to rename, batch-clone lore/entities, or prune clutter safely.
* Mount `/local` (or run `export` / `import`) to back up and sync remote entities directly with your local disk.

Schemanix is architected as a **5-package TypeScript/ESM monorepo** targeting two execution environments from one universal core:
1. **Embedded Web Shell (`@schemanix/web`)**: Runs inside browser userscripts like **[AID-QoL-Tool](https://github.com/viosca/AID-QoL-Tool)** in a lazy-loaded, keyboard-isolated, draggable Xterm.js modal (~80 KB gzipped).
2. **Standalone Desktop CLI (`@schemanix/cli`)**: Runs via `snx` / `schemanix` in Node.js for terminal workflows, CI/CD automation, and direct local filesystem syncing.

---

## 🖥️ Example Session (`@schemanix/driver-aid`)

Pressing ``Alt+Ctrl+` `` in AI Dungeon (or running `snx` in your desktop terminal):

```bash
schemanix:~$ cd /adventures/active/cards
schemanix:~/adventures/active/cards$ ls -la
drwxr-xr-x  1 viosca     -  Nov 24 14:00  by-type/
drwxr-xr-x  1 viosca     -  Nov 24 14:00  pinned/
-rw-r--r--  1 viosca  420B  Nov 23 16:30  Molly.yaml
-rw-r--r--  1 viosca  180B  Nov 23 15:10  High_Keep.yaml
-rw-r--r--  1 viosca   95B  Nov 23 12:45  Sword_of_Dawn.yaml

schemanix:~/adventures/active/cards$ cat Molly.yaml
id: "894102"
title: Molly
type: Person
keys: molly, apprentice, herbalist
isPinned: false
value: A quiet herbalist apprentice who carries a silver satchel...

# Search across all story cards instantly:
schemanix:~/adventures/active/cards$ grep -i "herbalist" *.yaml
Molly.yaml:4:keys: molly, apprentice, herbalist

# Browse cards automatically grouped by type (Gmail-label style symlinks):
schemanix:~/adventures/active/cards$ ls by-type/Person/
Molly.yaml

# Batch clone lore from a draft scenario (rate-limited automatically):
schemanix:~/adventures/active/cards$ cp /scenarios/Fantasy_Core--s8K2mLp9/cards/*.yaml .
[+] Copied 14 cards into active adventure.

# Sync cards directly to a mounted local backup folder:
schemanix:~/adventures/active$ cp cards/*.yaml /local/AID-Backups/
[+] Synced 28 cards to /local/AID-Backups/.
```

---

## 🏗️ Architectural Foundations

Schemanix combines clean custom kernel abstractions with focused, zero-bloat open-source building blocks:

* **Terminal UI ("The Glass")**: **[Xterm.js](https://xtermjs.org/)** (`@xterm/xterm` + `@xterm/addon-fit`) renders VT100/ANSI output at 60 FPS inside a keyboard-isolated container.
* **Pluggable Shell Engine (`@schemanix/shell`)**: Normalizes shell syntax into a lightweight **Schemanix Shell IR** behind a swappable `ShellParser` interface—powered by **`unbash`** (0-dep POSIX/Bash AST parser), **`picomatch`** (0-dep Bash globbing), and **`aid-getopt`** (POSIX short-flag clustering & GNU long options).
* **VFS Kernel (`@schemanix/core`)**: Async POSIX syscall layer (`stat`, `lstat`, `readdir`, `readFile`, `writeFile`, `rename`, `unlink`, `symlink`, `readlink`) with LRU inode caching, collision-safe entity ID mapping, `AbortSignal` (`Ctrl+C`) cancellation, and token-bucket rate limiting.
* **Schema Serialization**: **`js-yaml`** provides fast, pure-JS bidirectional YAML ⟷ entity serialization across both Node.js and Tampermonkey.

---

## 📚 Documentation & Guidelines

* **[GOLDEN_RULES.md](GOLDEN_RULES.md)**: **Mandatory Developer Tenets** — 7 golden rules guaranteeing cross-platform portability, zero kernel domain leakage, universal runtime compatibility, and safety guardrails.
* **[ARCHITECTURE.md](ARCHITECTURE.md)**: Monorepo topology, 4-layer architecture, swappable `ShellParser` IR, VFS syscall contract, and `@schemanix/driver-aid` design.
* **[PLANNING.md](PLANNING.md)**: Session-by-session implementation roadmap, `aid-getopt` POSIX mode prerequisite, and verification checkpoints.

---

## 📜 License

MIT License. Designed and developed by Randy Viosca.
