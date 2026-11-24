# Schemanix Implementation Plan & Roadmap

This document outlines the phased development roadmap, technical milestones, deliverable definitions, and verification criteria for **Schemanix**.

---

## 📅 Roadmap Overview

```
Phase 1: Read-Only VFS & Shell MVP ─────┐
                                        ├──► Phase 2: CRUD & Story Card Engine ──► Phase 3: Bulk Ops, Import/Export & SCP ──► Phase 4: Integration
Phase 1b: Terminal UI & Modal Host ─────┘
```

---

## 🎯 Phase Breakdown

### Phase 1: Read-Only VFS & Shell MVP (Working Session 1)
*Goal: Create an interactive shell that can browse, navigate, and inspect adventures, scenarios, and story cards.*

- [ ] **Milestone 1.1: Core VFS Abstraction & Inode Cache**
  - Implement base `SchemanixVFS` class.
  - Implement Path Resolver (`/`, `~`, `..`, relative navigation).
  - Implement in-memory node cache with configurable TTL.
- [ ] **Milestone 1.2: AI Dungeon Driver (`aid-driver`) Read-Only Operations**
  - Connect to `aid-connector` transport.
  - Implement `/adventures` listing via `search(contentType: "adventure", isCurrentUser: true)`.
  - Implement `/scenarios` listing via `search(contentType: "scenario", isCurrentUser: true)`.
  - Implement `/adventures/:id/cards` mapping to `adventure.storyCards`.
  - Implement `/adventures/:id/context` mapping to `memory`, `authorsNote`, `instructions`.
- [ ] **Milestone 1.3: Shell Interpreter & Core Builtins**
  - Integrate `just-bash` or custom POSIX lexer.
  - Implement `pwd`, `cd`, `ls`, `ls -l`, `ls -a`.
  - Implement `cat` (with YAML/prose formatting for story cards).
  - Implement `grep` (search trigger keys and card entries).
  - Implement `clear`, `help`, and `history`.
- [ ] **Milestone 1.4: Node CLI Harness**
  - Provide an interactive terminal REPL via `bin/schemanix.js`.
  - **Verification**: Run `node bin/schemanix.js`, type `cd /adventures`, `ls -l`, `cd <id>/cards`, and `cat <card>.yaml`.

---

### Phase 2: Mutation Engine & Card Management (Working Session 2)
*Goal: Support full create, update, and delete operations across story cards, context, and adventure attributes.*

- [ ] **Milestone 2.1: Card Mutation Syscalls & YAML Integration**
  - Integrate **`js-yaml`** for lightweight, zero-dependency Card ⟷ YAML bidirectional conversion (`load` / `dump`).
  - Support dual-environment loading (Node `require('js-yaml')` and browser `window.jsyaml`).
  - Implement `writeFile` on `.../cards/:name.yaml` ➔ parses YAML and commits `updateStoryCard`.
  - Implement `unlink` on `.../cards/:name.yaml` ➔ commits `deleteStoryCard`.
  - Auto-generate card structure from YAML header (`Title`, `Type`, `Keys`, `Value`, `isPinned`).
- [ ] **Milestone 2.2: Context & Text Editing**
  - Implement `writeFile` on `.../context/memory.txt`.
  - Implement `writeFile` on `.../context/authors_note.txt`.
- [ ] **Milestone 2.3: Shell File Operations**
  - Implement `rm` (with `-i` interactive confirmation flag and `-f` force).
  - Implement `mv` (rename story cards, update trigger keys).
  - Implement `cp` (copy a card within an adventure).
  - Implement output redirection (`echo "..." > memory.txt` or `cat card1.yaml > card2.yaml`).
- [ ] **Milestone 2.4: Interactive In-Terminal Editor**
  - Implement `edit <file>` or `nano <file>` launching an in-terminal or modal editor.
  - **Verification**: Create a new card via `cat > Test.yaml`, verify it appears in the AI Dungeon web interface, edit it, and delete it with `rm`.

---

### Phase 3: Bulk Operations, SCP & Local Sync (Working Session 3)
*Goal: High-productivity power-user workflows: cross-adventure cloning, batch migrations, and local backups.*

- [ ] **Milestone 3.1: Token-Bucket Rate Limiter & Concurrency Pool**
  - Queue batch mutations to stay safely within AI Dungeon GraphQL rate limits.
  - Add visual progress bar for batch operations in the shell.
- [ ] **Milestone 3.2: Cross-Adventure Copy (`cp -r`)**
  - Enable copying cards across scenarios and adventures:  
    `cp ~/scenarios/fantasy-core/cards/* ~/adventures/active/cards/`
- [ ] **Milestone 3.3: Import / Export & SCP Engine**
  - `export /adventures/active/cards` ➔ dumps all cards to local directory or JSON/YAML zip.
  - `import ./my-cards/ /adventures/active/cards` ➔ batch creates story cards from local files.
  - `scp` syntax support for remote accounts or local disk sync.
- [ ] **Milestone 3.4: Script Deployment Pipeline**
  - Push scenario script files (`onInput.js`, `sharedLibrary.js`) directly into scenarios.

---

### Phase 4: Frontend UI & QoL Tool Integration (Working Session 4)
*Goal: Seamless integration into the AI Dungeon browser client via AID-QoL-Tool.*

- [ ] **Milestone 4.1: Xterm.js Browser Bundle**
  - Package Xterm.js and FitAddon into the browser distribution.
- [ ] **Milestone 4.2: Floating Window Modal Host**
  - Mount terminal inside `AID-QoL-Tool`'s existing draggable and resizable modal framework.
  - Bind global hotkey toggle (default: ``Alt+Ctrl+` ``).
- [ ] **Milestone 4.3: Auth Bridge Auto-Hook**
  - Automatically acquire active session token from `DevBridgeModule` / IndexedDB.
  - Symlink `/adventures/active` dynamically to the currently open adventure in the game.
- [ ] **Milestone 4.4: End-to-End Verification & Documentation Release**
  - Full regression testing in browser.
  - Publish documentation and usage guides.

---

## 🔒 Safety & Guardrail Rules

All development must strictly adhere to **[GOLDEN_RULES.md](GOLDEN_RULES.md)**:
1. **Zero Domain Leakage**: Core kernel and shell packages must never import or reference driver-specific entities (Rule 1).
2. **Destructive Command Confirmation**: By default, `rm` without `-f` must prompt for confirmation when deleting story cards or adventures (Rule 7).
3. **Rate Limit Defense**: Under no circumstances should bulk operations fire unthrottled concurrent requests against the GraphQL endpoint (Rule 6).
4. **Universal Runtime Compatibility**: Pure JS/TS implementation runnable in browser userscripts and Node CLI without native Node dependencies in core (Rule 4).
5. **Draft Safety**: Scenario updates should target draft state (`viewPublished: false`) unless explicitly instructed.
