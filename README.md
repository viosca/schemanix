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

**Schemanix** is a virtual operating system layer and POSIX-compliant shell that mounts structured graph backends (GraphQL schemas, object graphs, and remote APIs) as a navigable hierarchical file system.

Instead of navigating rigid web dashboards or clicking through nested forms, Schemanix allows developers and power users to interact with remote services using standard command-line tools:

* `ls` and `cd` to explore adventures, scenarios, or API endpoints.
* `cat` and `less` to inspect story cards, prompts, or configuration files.
* `grep` to instantly search across dozens of cards and adventures.
* `cp` and `rm` to batch copy lore, clone scenarios, or prune clutter.
* `scp` and `sync` to back up, export, or transfer entities between accounts and local disk.

Schemanix is designed as a **pluggable, dual-target library**:
1. **Embedded Web Shell**: Runs inside browser tools like **[AID-QoL-Tool](https://github.com/viosca/AID-QoL-Tool)** inside a floating, draggable modal.
2. **Standalone CLI / Node Service**: Runs in your desktop terminal via Node.js for automated scripting, CI/CD, local backups, and batch workflows.

---

## 🖥️ Example Session

Pressing ``Alt+Ctrl+` `` in AI Dungeon (or typing `snx` in your terminal):

```bash
schemanix:~$ cd /adventures/active/cards
schemanix:~/adventures/active/cards$ ls -l
-rw-r--r--  1 viosca  420 tokens  Nov 23 16:30  Molly.yaml
-rw-r--r--  1 viosca  180 tokens  Nov 23 15:10  High_Keep.yaml
-rw-r--r--  1 viosca   95 tokens  Nov 23 12:45  Sword_of_Dawn.yaml

schemanix:~/adventures/active/cards$ cat Molly.yaml
Title: Molly
Type: Person
MBTI: INFP
Keys: molly, apprentice, herbalist
Entry: A quiet herbalist apprentice who carries a silver satchel...

# Search all story cards in seconds:
schemanix:~/adventures/active/cards$ grep -i "herbalist" *
Molly.yaml: Keys: molly, apprentice, herbalist

# Batch clone lore from another scenario:
schemanix:~/adventures/active/cards$ cp ~/scenarios/fantasy-core/cards/* .
[+] Copied 14 cards into active adventure.

# Quick deletion of temporary cards:
schemanix:~/adventures/active/cards$ rm temp_* test_npc.yaml
[+] Removed 3 cards.

# Backup to local filesystem:
schemanix:~/adventures/active$ scp cards/* backup@local:/AID-Backups/
[+] Exported 28 cards to local storage.
```

---

## 🏗️ Architectural Foundations

Rather than reinventing established systems wheels, Schemanix builds directly upon battle-tested open-source primitives:

* **Terminal UI ("The Glass")**: **[Xterm.js](https://xtermjs.org/)** handles VT100/ANSI rendering, keyboard input, copy/paste, and themes.
* **Shell & Command Engine**: Virtual Bash interpreters (such as **`just-bash`**) provide standard POSIX syntax parsing, pipes (`|`), redirects (`>`), environment variables, and globbing (`*`).
* **VFS Interface**: Implements a standard Node `fs` / `ZenFS` contract (`readdir`, `readFile`, `writeFile`, `unlink`, `stat`).
* **The Schemanix Kernel**: Translates abstract filesystem syscalls into concrete GraphQL queries, mutations, in-memory caches, and rate-limited request queues.

---

## 📚 Documentation & Guidelines

* **[GOLDEN_RULES.md](GOLDEN_RULES.md)**: **Mandatory Developer Tenets** — 7 golden rules guaranteeing cross-platform portability, zero kernel domain leakage, runtime agnosticism, and safety guardrails.
* **[ARCHITECTURE.md](ARCHITECTURE.md)**: In-depth technical design, data structures, driver specifications, and VFS contract.
* **[PLANNING.md](PLANNING.md)**: Phased implementation roadmap, milestone deliverables, and verification checkpoints.

---

## 📜 License

MIT License. Designed and developed by Randy Viosca.
