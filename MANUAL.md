# Schemanix User Manual & Getting Started Guide

Welcome to **Schemanix (`snx`)** — a schema-native Virtual Filesystem (VFS) and POSIX-like shell that projects cloud AI Dungeon entities (scenarios, adventures, story cards, scripts, profile, and settings) alongside your local files under one unified hierarchy.

## Table of Contents

* [1. Unified VFS Overview](#1-unified-vfs-overview)
* [2. Getting Started: Built-in Browser Web Shell (`@schemanix/web`)](#2-getting-started-built-in-browser-web-shell-schemanixweb)
* [3. Getting Started: Windows `npm` & `npx snx` CLI](#3-getting-started-windows-npm--npx-snx-cli)
* [4. Setting Up & Using `/local`](#4-setting-up--using-local)
* [5. Setting Up WebDAV, WinFsp & `rclone` (`snx serve` / `snx mount`)](#5-setting-up-webdav-winfsp--rclone-snx-serve--snx-mount)
* [6. Environment Variables, `$PATH` Scripts & Self-Describing `/bin`](#6-environment-variables-path-scripts--self-describing-bin)
* [7. Command Substitution, Quoted Tildes & Entity Resolvers](#7-command-substitution-quoted-tildes--entity-resolvers)

---

## 1. Unified VFS Overview

| Mount Point | Purpose | Mode / Notes |
| --- | --- | --- |
| `/bin` | Self-describing command specs (`ls`, `cat`, `json`, ...) | `j:ro` JSON specs (`cat -y /bin/ls`, `man ls`) |
| `/etc` | System shell config (`bashrc`, `shells`, `motd`) | `f:rw` persistent startup defaults |
| `/home/<user>` (`~`) | Your adventures, scenarios, `profile` (`j:ro`), `settings` (`j:rw`), `trash`, `.bashrc` | Private to the authenticated account |
| `/home/<creator>` (`~creator`) | Other creators' public scenarios | Read-only (`j:ro` / `f:ro`) |
| `/search` | Global public scenario search (`popular`, `trending`, `newest`, `by-tag`, `query`, `by-id`) | Read-only (`d:dir` / `f:ro`) |
| `/local` | Host directory (CLI) or browser-staged / Chromium host folder (Web Shell) | Read-write local filesystem bridge |

### Dual JSON Lens (`j:ro` / `j:rw`)

Nodes marked `j:ro` or `j:rw` work **both as JSON files and as directories**:
* **As a file**: `cat card`, `cat -y card` (YAML), `json .keys card`, `nano -y card`, `patch`
* **As a directory**: `cd storyCards/Molly`, `ls`, `cat value`, `echo "molly, npc" > keys`

---

## 2. Getting Started: Built-in Browser Web Shell (`@schemanix/web`)

The browser terminal runs directly inside AI Dungeon (`play.aidungeon.com`) over the page's authenticated session — no manual API token copy required. It is packaged as a standalone Tampermonkey userscript (`packages/web/dist/schemanix.user.js`) and is **not** bundled inside `AID-QoL-Tool.user.js`.

### Step 1: Install Tampermonkey
1. Download the **Tampermonkey** extension for your browser from [tampermonkey.net](https://www.tampermonkey.net/) (Chrome, Edge, Brave, Opera, or Firefox).
2. **Chrome / Edge / Chromium (Manifest V3 note)**: Open `chrome://extensions` (or `edge://extensions`), open **Details** on Tampermonkey, and enable **Allow User Scripts** (or Developer Mode if prompted) so the browser permits local/userscript execution.

### Step 2: Install `schemanix.user.js` (Required)
**Option 1 — Prebuilt 1-Click Install (No Node.js / `npm` required):**
1. Install directly from GitHub via [schemanix.user.js](https://github.com/viosca/schemanix/raw/main/dist/schemanix.user.js) *(Tampermonkey intercepts `.user.js` links and prompts **Install**; it also receives automatic updates via `@updateURL`)*.
2. Or import the prebuilt [dist/schemanix.user.js](dist/schemanix.user.js) file from a local checkout via Tampermonkey **Dashboard -> Utilities -> Import from file** (or paste it into **+** -> *Create a new script* and press `Ctrl+S`).

**Option 2 — Open in AI Dungeon:**
* Open [play.aidungeon.com](https://play.aidungeon.com) and press **`Alt+Ctrl+\``** (or click **`⌨️ Toggle Schemanix Terminal (Alt+Ctrl+\`)`** in the Tampermonkey extension menu) to open or hide the terminal modal.

### Local Development Mode (Run Directly from Git Checkout)
If you want Tampermonkey to load your local build directly from disk without re-importing after every edit, use the tracked dev loader [packages/web/schemanix.dev.user.js](packages/web/schemanix.dev.user.js):
1. Run `npm install` and `npm run build` in `c:\git\schemanix` (or `npm run build -w @schemanix/web` on subsequent edits).
2. In `chrome://extensions` (or `edge://extensions`) -> **Details** on Tampermonkey, enable **Allow access to file URLs** (in addition to **Allow User Scripts**).
3. Import [packages/web/schemanix.dev.user.js](packages/web/schemanix.dev.user.js) into Tampermonkey (update the `@require file:///C:/git/schemanix/packages/web/dist/schemanix.user.js` line if your repo lives at a different path), and disable any non-dev copy of `Schemanix Terminal` so it isn't loaded twice.
4. Refresh [play.aidungeon.com](https://play.aidungeon.com) after rebuilding — Tampermonkey will execute the updated `dist/schemanix.user.js` straight from your working tree.

### Step 3: Optional Companion — `AID-QoL-Tool`
If you also install [AID-QoL-Tool](https://github.com/viosca/AID-QoL-Tool) (`AID-QoL-Tool.user.js`) in Tampermonkey alongside `schemanix.user.js`, both scripts coordinate automatically via `window.Schemanix`:
* **Companion Badge & Button**: QoL-Tool's bridge menu displays **`Schemanix Companion: ✓ Connected`** and enables its **`⌨️ Toggle Schemanix Terminal (Alt+Ctrl+\`)`** button.
* **Input & Sync Coordination**: QoL-Tool suppresses its own hotkeys while the Schemanix terminal modal is focused and warns if Schemanix modifies an adventure while a QoL editor modal is open.

> [!IMPORTANT]
> Make sure **both** `schemanix.user.js` and `AID-QoL-Tool.user.js` are enabled in Tampermonkey when using the companion integration. Installing `AID-QoL-Tool.user.js` alone does not include the Schemanix terminal.

### Handy Web Shell Features
* **Built-in Editor**: `nano card` or `nano -y card` opens in-browser (`Alt+Y` toggles JSON ⇄ YAML, `Alt+D` previews diffs before saving).
* **Live Synchronization**: Mutations saved inside Schemanix notify the AI Dungeon UI bridge (`useActiveAdventureSync`) and clear target cache entries.

---

## 3. Getting Started: Windows `npm` & `npx snx` CLI

### Prerequisites & Installation
1. Install **Node.js 20+** and **Git**.
2. Clone the repository with submodules (`aid-connector` and `aid-getopt`), install dependencies, and build:
   ```powershell
   git clone --recurse-submodules https://github.com/viosca/schemanix.git
   cd schemanix
   npm install
   npm run build
   ```
   *(If you already cloned without `--recurse-submodules`, run `git submodule update --init --recursive` before `npm install`.)*
3. *(Optional)* Make `snx` and `schemanix` available globally from any directory:
   ```powershell
   npm link -w @schemanix/cli
   ```
   Without linking globally, run it from `c:\git\schemanix` using `npx snx ...`.

### Authentication Setup
`@schemanix/cli` loads credentials automatically from the first `.env` file found in:
1. `./.env` (current working directory)
2. `~/.config/schemanix/.env` (`C:\Users\<you>\.config\schemanix\.env`)
3. `./submodules/aid-connector/.env` or `../aid-connector/.env`

Create `C:\Users\<you>\.config\schemanix\.env` with your Firebase auth token (or pass `--token <jwt>` on the command line).

### Running the CLI
```powershell
# Interactive REPL shell
npx snx

# One-shot command execution
npx snx -c "ls -lH ~/scenarios"
npx snx -c "cat -y ~/settings"

# Custom /local mount root or active adventure override
npx snx -l C:\my-worlds -a <shortId>
```

---

## 4. Setting Up & Using `/local`

The `/local` mount bridges your machine's real files with the VFS so you can run `cp`, `scp`, `export`, `import`, `diff`, and `$PATH` scripts across local disk and cloud creations.

### On Windows CLI (`snx`)
* `/local` automatically mounts your **current working directory** by default.
* Point `/local` at a specific folder with `-l` / `--local`:
  ```powershell
  npx snx -l D:\AID-Backups
  ```
* Disable `/local` completely with `--no-local`.

### In the Browser Web Shell (`@schemanix/web`)
* **Attach a real folder (Chromium browsers — Chrome / Edge)**:
  Run `mount-local` inside the web terminal to grant read/write access to a local directory via the File System Access API (`showDirectoryPicker`).
* **Stage files without folder permissions (Firefox / quick uploads)**:
  Run `upload` (or `upload /local/subdir`) to pick files, or drag-and-drop files directly onto the terminal pane.

### Common `/local` Workflows
```sh
# Export an entire scenario as a single JSON archive to disk
export -f json ~/scenarios/Fantasy_Core /local/fantasy-core.json

# Export as a real folder hierarchy
export -f dir ~/scenarios/Fantasy_Core /local/fantasy-core

# Copy a local script or card back into a scenario
cp /local/Molly.json ~/scenarios/Fantasy_Core/storyCards/Molly

# Restore a backup archive
import /local/fantasy-core.json ~/scenarios/Fantasy_Core
```

---

## 5. Setting Up WebDAV, WinFsp & `rclone` (`snx serve` / `snx mount`)

Schemanix can expose the entire VFS as a local WebDAV share (`snx serve`) or mount it directly as a native Windows drive letter like `S:` (`snx mount S:`), allowing VS Code, Notepad++, File Explorer, or `git` to edit Story Cards, Scripts, and `gameState` directly.

### Installing WinFsp & `rclone` on Windows
1. **Install WinFsp** *(provides the Windows kernel FUSE/filesystem driver required by `rclone mount`)*:
   ```powershell
   winget install WinFsp.WinFsp
   ```
   Or download the installer (`.msi`) from the official WinFsp releases page.
2. **Install `rclone`**:
   ```powershell
   winget install Rclone.Rclone
   ```
   Alternatively, download `rclone-*-windows-amd64.zip`, extract `rclone.exe` into a folder on your `PATH` (for example `C:\Users\<you>\bin`), or pass `--rclone-bin C:\path\to\rclone.exe` to `snx mount`.

### Mounting as a Windows Drive (`S:`)
From `c:\git\schemanix` (or anywhere if globally linked):
```powershell
npx snx mount S:
```
By default this starts the loopback WebDAV server on `http://127.0.0.1:8765` and launches `rclone mount` onto `S:\`. Press **`Ctrl+C`** in the terminal to cleanly unmount `S:` and stop the server.

> [!NOTE]
> When `rclone` starts, you may see:
> * `NOTICE: Config file "...\rclone.conf" not found - using defaults` — Normal; `snx mount` supplies all WebDAV flags on the command line so no `rclone.conf` is needed.
> * `ERROR : symlinks not supported without the --links flag: /` — Benign notice because Windows drive mounts without `--links` skip VFS symlink entries (`adventures/active`, `trash/...`).

### Running Loopback WebDAV Only (`snx serve`)
If you want to connect your own WebDAV client (or map manually to `http://127.0.0.1:8765`):
```powershell
npx snx serve -p 8765
```

### Projection & Safety Options (`serve` & `mount`)
| Flag | Default | Description |
| --- | --- | --- |
| `--os-extensions` / `--no-os-extensions` | Enabled | Adds `.json` / `.js` / `.txt` extensions so Windows editors recognize file types cleanly (bijectively stripped back to canonical VFS names on write). |
| `--cards-as files\|dirs` | `files` | Expose Story Cards as `.json` files (`files`) or folders of scalar field files (`dirs`). |
| `--json-as files\|dirs` | `files` | Expose `j:*` JSON nodes (`profile`, `settings`, `gameState`, `/bin/*`) as `.json` files or folders. |
| `--show-fields` | Off | Expose virtual `.fields/` subdirectories alongside `.json` files in directory listings. |
| `-r`, `--read-only` | Read-write | Block all WebDAV mutations (`MKCOL`, `PUT`, `MOVE`, `DELETE`). |
| `-p`, `--port <port>` | `8765` | Loopback port on `127.0.0.1`. |

Example — mount scenarios with Story Cards & JSON nodes projected as directories in read-only mode:
```powershell
npx snx mount S: --cards-as dirs --json-as dirs -r
```

---

## 6. Environment Variables, `$PATH` Scripts & Self-Describing `/bin`

### Universal `-h` / `--help` & `ls -H`
* Every builtin supports **`-h`** or **`--help`** (combine with **`-y`** for YAML or **`-j`** for JSON, e.g. `ls --help -y`). *(Exception: `echo -h` prints `-h`.)*
* Because `-h` is universal help, **`ls` uses capital `-H`** (`--human-readable`) for human-formatted sizes/counts (`ls -lH ~/scenarios`).
* Read any command's self-describing JSON spec directly:
  ```sh
  cat /bin/ls
  cat -y /bin/json          # render JSON as YAML
  json .options /bin/ls     # traverse /bin/ls as a JSON tree
  man ls                    # formatted manual page
  man -y json               # YAML manual specification
  man schemanix             # overview manual topic
  ```

### `$PATH` Lookup & Executable VFS Scripts
* Default `PATH` is `/bin:/local/bin`.
* Invoke builtins by explicit path (`/bin/ls`) or by name (`ls`).
* Put shell scripts anywhere on `$PATH` (such as `/local/bin/backup`) or execute by path (`./script.sh`, `/local/tools/check.sh`).
* Inside scripts, positional arguments and counts expand automatically:
  * `$0` — script path
  * `$1`, `$2`, ..., `${10}` — positional arguments
  * `$#` — argument count
  * `$@`, `$*` — all arguments
* Locate any builtin or script across `$PATH`:
  ```sh
  which ls backup
  ```

### Persistent Environment Variables (`export -s`)
Save environment variables across sessions with `export -s KEY=VAL`:
```sh
export -s EDITOR=nano MY_WORLD=/home/user/scenarios/Fantasy_Core
```
* **Where variables are stored**:
  1. When logged in with `~/settings` (`j:rw`), Schemanix writes them under `settings.schemanix.env` (persisted via AI Dungeon's `saveSettings` mutation using the repurposed `voyage_tts_engine` transport field).
  2. When `~/settings` is unavailable or read-only, `export -s` falls back cleanly to updating `export KEY=VAL` lines in `~/.bashrc`.
* On startup (`loadStartupFiles()`), `ShellSession` loads `~/settings` (`schemanix.env`), then `/etc/bashrc`, then `~/.bashrc`.

---

## 7. Command Substitution, Quoted Tildes & Entity Resolvers

### Command Substitution & Space-Safe Usernames
* Standard Bash command substitution **`$(command ...)`** and backticks **`` `command ...` ``** expand inside unquoted words, double-quoted strings, assignments (`ID=$(idof)`), and redirects.
* **Newline-default `IFS`**: Unquoted substitution splits on newlines (`\n`) by default instead of spaces, so usernames and titles containing spaces (e.g. `/home/Lionhearted Ricky` or `You, the Dark Lord`) remain a single argument without requiring extra quotes. Set `IFS` explicitly if you want standard space/tab splitting.
* **Usernames with spaces via tilde**: Quote the username right after `~` — `cd ~'Lionhearted Ricky'/scenarios` or `ls ~"Lionhearted Ricky"`.

### Resolver Commands (`ownerof`, `pathof`, `idof`, `originof`)
Each resolver accepts a VFS path, symlink, or bare entity ID (`shortId`) from anywhere in the shell (defaulting to `.` when omitted):

| Command | Output | Example |
| --- | --- | --- |
| `ownerof [-n] [path\|id]` | `/home/<owner>` (or bare username with `-n`) | `cd $(ownerof pzzlwxJzsz-N)` |
| `pathof [path\|id]` (`realpath`) | Canonical `/home/...` VFS path | `cd $(pathof ~/adventures/active)` |
| `idof [path\|id]` | `shortId` / `entityId` | `ID=$(idof 'You, the Dark Lord')` |
| `originof [path\|id]` | Source template scenario path for an adventure (walks upward if called inside a child directory like `storyCards`) | `diff storyCards $(originof)/storyCards` |
| `cd -o [path\|id]` | Shortcut to `cd` straight to `/home/<owner>` | `cd -o pzzlwxJzsz-N` |
