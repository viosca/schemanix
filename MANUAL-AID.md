# Schemanix for AI Dungeon — User Manual & Getting Started Guide

Welcome to **Schemanix (`snx`)** — a general-purpose, schema-native Virtual Filesystem (VFS) and POSIX-like shell. This guide covers using Schemanix with the **AI Dungeon driver (`@schemanix/driver-aid`)** to project your cloud scenarios, adventures, story cards, scripts, profile, and settings alongside your local files under one unified hierarchy.

> [!TIP]
> **You do not need to set up everything in this manual!** Schemanix offers several ways to work depending on how tightly you want AI Dungeon integrated with your local machine. Pick the single workflow below that matches what you want, and skip the rest until you need them.

## Table of Contents

* [Choose Your Workflow](#choose-your-workflow)
* [1. Unified VFS Overview](#1-unified-vfs-overview)
* [2. Getting Started: Built-in Browser Web Shell (`@schemanix/web`)](#2-getting-started-built-in-browser-web-shell-schemanixweb)
* [3. Getting Started: Windows `npm` & `npx snx` CLI](#3-getting-started-windows-npm--npx-snx-cli)
* [4. Setting Up & Using `/local`](#4-setting-up--using-local)
* [5. Setting Up WebDAV, WinFsp & `rclone` (`snx serve` / `snx mount`)](#5-setting-up-webdav-winfsp--rclone-snx-serve--snx-mount)
* [6. Environment Variables, `$PATH` Scripts & Self-Describing `/bin`](#6-environment-variables-path-scripts--self-describing-bin)
* [7. Command Substitution, Quoted Tildes & Entity Resolvers](#7-command-substitution-quoted-tildes--entity-resolvers)

---

## Choose Your Workflow

| If you want to... | Follow these sections | What you need |
| --- | --- | --- |
| **Run an interactive shell directly inside AI Dungeon** | **[Section 2](#2-getting-started-built-in-browser-web-shell-schemanixweb)** | Only Tampermonkey + 1-click `schemanix-aid.user.js`. No Node.js, no CLI, no manual API token. |
| **Use a standalone desktop terminal / CLI & local scripts** | **[Section 3](#3-getting-started-windows-npm--npx-snx-cli)** | Node.js 20+, Git, and your AI Dungeon token in `.env`. |
| **Browse & edit remote Story Cards/scripts in File Explorer, VS Code, or Notepad++** | **[Section 3](#3-getting-started-windows-npm--npx-snx-cli)** + **[Section 5](#5-setting-up-webdav-winfsp--rclone-snx-serve--snx-mount)** | Node.js/CLI + WinFsp + `rclone` (lets you mount `S:\` without needing to live in a shell). |
| **Copy backups & files between your PC and AI Dungeon inside the shell** | Add **[Section 4](#4-setting-up--using-local)** | Uses `/local` (`mount-local` / `upload` in browser, or automatic cwd mount in CLI). |

*(Once you're up and running, **[Section 1](#1-unified-vfs-overview)** explains the folder layout, and **[Section 6](#6-environment-variables-path-scripts--self-describing-bin)** + **[Section 7](#7-command-substitution-quoted-tildes--entity-resolvers)** cover optional power features.)*

---

## 1. Unified VFS Overview

* **What this is for:** A quick reference map showing where your adventures, scenarios, Story Cards, scripts, settings, and public search results live inside Schemanix.
* **Applies to:** Everyone — whether you browse from the web shell, desktop CLI, or a mounted Windows Explorer drive (`S:\`).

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

* **What this is for:** Opening an interactive terminal (`Alt+Ctrl+\``) directly inside `play.aidungeon.com` using your active browser session — zero Node.js, zero CLI setup, and zero manual API tokens required.
* **Skip this section if:** You only want the Windows CLI (`snx`) or Windows Explorer WebDAV drive (`S:\`).

Schemanix's browser terminal is packaged as a standalone Tampermonkey userscript (`dist/schemanix-aid.user.js`) and is **not** bundled inside `AID-QoL-Tool.user.js`.

### Step 1: Install Tampermonkey
1. Download the **Tampermonkey** extension for your browser from [tampermonkey.net](https://www.tampermonkey.net/) (Chrome, Edge, Brave, Opera, or Firefox).
2. **Chrome / Edge / Chromium (Manifest V3 note)**: Open `chrome://extensions` (or `edge://extensions`), open **Details** on Tampermonkey, and enable **Allow User Scripts** (or Developer Mode if prompted) so the browser permits local/userscript execution.

### Step 2: Install `schemanix-aid.user.js` (Required)
1. **1-Click Install (No Node.js / `npm` required):** Open [schemanix-aid.user.js](https://github.com/viosca/schemanix/raw/main/dist/schemanix-aid.user.js) *(Tampermonkey intercepts `.user.js` links, prompts **Install**, and automatically receives updates via `@updateURL`)*.
   * *(Offline alternative: import [dist/schemanix-aid.user.js](dist/schemanix-aid.user.js) from a local checkout via Tampermonkey **Dashboard -> Utilities -> Import from file**, or paste it into **+** -> Create a new script and press `Ctrl+S`.)*
2. Open [play.aidungeon.com](https://play.aidungeon.com) and press **`Alt+Ctrl+\``** (or click **`⌨️ Toggle Schemanix AI Dungeon Terminal (Alt+Ctrl+\`)`** in the Tampermonkey extension menu) to open or hide the terminal modal.

### Step 3: Optional Companion — `AID-QoL-Tool`
If you also install [AID-QoL-Tool](https://github.com/viosca/AID-QoL-Tool) (`AID-QoL-Tool.user.js`) in Tampermonkey alongside `schemanix-aid.user.js`, both scripts coordinate automatically via `window.Schemanix`:
* **Companion Badge & Button**: QoL-Tool's bridge menu displays **`Schemanix Companion: ✓ Connected`** and enables its **`⌨️ Toggle Schemanix Terminal (Alt+Ctrl+\`)`** button.
* **Input & Sync Coordination**: QoL-Tool suppresses its own hotkeys while the Schemanix terminal modal is focused and warns if Schemanix modifies an adventure while a QoL editor modal is open.

> [!IMPORTANT]
> Make sure **both** `schemanix-aid.user.js` and `AID-QoL-Tool.user.js` are enabled in Tampermonkey when using the companion integration. Installing `AID-QoL-Tool.user.js` alone does not include the Schemanix terminal.

### Handy Web Shell Features
* **Built-in Editor**: `nano card` or `nano -y card` opens in-browser (`Alt+Y` toggles JSON ⇄ YAML, `Alt+D` previews diffs before saving).
* **Live Synchronization**: Mutations saved inside Schemanix notify the AI Dungeon UI bridge (`useActiveAdventureSync`) and clear target cache entries.

### Local Development Mode *(Optional — Contributors & Local Git Checkout)*
Skip this unless you are testing a local git checkout or editing `@schemanix/web` source code and want Tampermonkey to load your local build directly from disk without re-importing after every rebuild using [packages/web/schemanix-aid.dev.user.js](packages/web/schemanix-aid.dev.user.js):
1. Run `npm install` and `npm run build` in `c:\git\schemanix` (or `npm run build -w @schemanix/web` on subsequent edits). Root `dist/schemanix-aid.user.js` is also git-tracked and refreshed on every build, so a fresh `git clone` / `git pull` works immediately.
2. In `chrome://extensions` (or `edge://extensions`) -> **Details** on Tampermonkey, enable **Allow access to file URLs** (in addition to **Allow User Scripts**).
3. Import [packages/web/schemanix-aid.dev.user.js](packages/web/schemanix-aid.dev.user.js) into Tampermonkey (update the `@require file:///C:/git/schemanix/dist/schemanix-aid.user.js` line if your repo lives at a different path), and disable any non-dev copy of `Schemanix Terminal for AI Dungeon` so it isn't loaded twice.
4. Refresh [play.aidungeon.com](https://play.aidungeon.com) after rebuilding or pulling — Tampermonkey will execute the updated `dist/schemanix-aid.user.js` straight from your git `dist/` folder.

---

## 3. Getting Started: Windows `npm` & `npx snx` CLI

* **What this is for:** Running Schemanix from PowerShell / Windows Terminal, executing one-off automation commands, or running the local WebDAV / drive mounter in [Section 5](#5-setting-up-webdav-winfsp--rclone-snx-serve--snx-mount).
* **Skip this section if:** You only want the in-browser Tampermonkey web shell ([Section 2](#2-getting-started-built-in-browser-web-shell-schemanixweb)).

### Prerequisites & Installation
1. Install **Node.js 20+** and **Git**.
2. Clone the repository with its `aid-connector` submodule, install dependencies, and build:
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

* **What this is for:** Moving files, JSON exports, and folder backups between your PC and AI Dungeon directly from inside the Schemanix shell (`cp`, `scp`, `export`, `import`, `diff`, and `$PATH` scripts).
* **Skip this section if:** You only edit AI Dungeon creations in place inside the shell, or you use the Windows Explorer drive (`S:\` in [Section 5](#5-setting-up-webdav-winfsp--rclone-snx-serve--snx-mount)) to drag-and-drop files directly.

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

* **What this is for:** Browsing and editing your AI Dungeon scenarios, Story Cards, scripts, and `gameState` as a real Windows folder or drive letter (`S:\`) so you can use **File Explorer, VS Code, Notepad++, or `git`** instead of shell commands. *(Requires the CLI in [Section 3](#3-getting-started-windows-npm--npx-snx-cli).)*
* **Skip this section if:** You are happy working inside the browser or CLI shell and don't need a Windows drive letter.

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
| `--records-as files\|dirs` | `files` | Expose Story Cards as `.json` files (`files`) or folders of scalar field files (`dirs`). |
| `--json-as files\|dirs` | `files` | Expose `j:*` JSON nodes (`profile`, `settings`, `gameState`, `/bin/*`) as `.json` files or folders. |
| `--show-fields` | Off | Expose virtual `.fields/` subdirectories alongside `.json` files in directory listings. |
| `-r`, `--read-only` | Read-write | Block all WebDAV mutations (`MKCOL`, `PUT`, `MOVE`, `DELETE`). |
| `-p`, `--port <port>` | `8765` | Loopback port on `127.0.0.1`. |

Example — mount scenarios with Story Cards & JSON nodes projected as directories in read-only mode:
```powershell
npx snx mount S: --records-as dirs --json-as dirs -r
```

### Desktop Shortcut (One-Click Mount & Open Explorer)
If you want a Desktop icon that mounts `S:` (if not already mounted) and opens File Explorer straight to it:

1. Save a small launcher script (for example `C:\Users\<you>\bin\Mount-Schemanix-AID.ps1`):
   ```powershell
   $drive = "S:"
   $localBin = "C:\git\schemanix\packages\cli\dist\bin.js"
   if (-not (Test-Path "$drive\")) {
     if (Get-Command snx -ErrorAction SilentlyContinue) {
       $cmd = "snx mount $drive"
     } elseif (Test-Path $localBin) {
       $cmd = "node `"$localBin`" mount $drive"
     } else {
       $cmd = "npx schemanix mount $drive"
     }
     Start-Process powershell -ArgumentList "-NoExit", "-Command", $cmd -WindowStyle Minimized
     for ($i = 0; $i -lt 30; $i++) {
       if (Test-Path "$drive\") { break }
       Start-Sleep -Milliseconds 500
     }
   }
   if (Test-Path "$drive\home") {
     Start-Process explorer.exe "$drive\home"
   } else {
     Start-Process explorer.exe "$drive\"
   }
   ```
   *(Prefers a global `snx` install if present, otherwise runs your local built repo `C:\git\schemanix\packages\cli\dist\bin.js`, and falls back to `npx schemanix`—note the npm package name is `schemanix`, not `snx`. To unmount later, restore the minimized PowerShell window and press `Ctrl+C`.)*

2. Create the Desktop shortcut (`.lnk`) with PowerShell:
   ```powershell
   $desktop = [Environment]::GetFolderPath("Desktop")
   $ws = New-Object -ComObject WScript.Shell
   $sc = $ws.CreateShortcut("$desktop\Schemanix AID.lnk")
   $sc.TargetPath = "powershell.exe"
   $sc.Arguments = "-ExecutionPolicy Bypass -WindowStyle Hidden -File `"$env:USERPROFILE\bin\Mount-Schemanix-AID.ps1`""
   $sc.IconLocation = "$env:SystemRoot\System32\shell32.dll,9"
   $sc.Description = "Mount AI Dungeon WebDAV drive (S:) and open Explorer"
   $sc.Save()
   ```

### Image CDN & `rclone` Caching (`~/.config/schemanix/.env`)
WebDAV/Explorer thumbnail previews (`folder.jpg`, `~/images/files/`) can be cached on disk in `~/.config/schemanix/.env` so repeated folder openings and server restarts stay fast:

```env
# Schemanix CDN disk cache: off | meta | full (default: full)
#   meta = cache HEAD sizes & MIME only (tiny JSON index)
#   full = cache HEAD metadata + 200 OK CDN image bytes across restarts
SNX_IMAGE_CACHE=full
# SNX_IMAGE_CACHE_DIR=~/.config/schemanix/cache/images
# SNX_IMAGE_CACHE_TTL_MS=0
# Cache 404/410 HEAD probes for 1h (0 disables) so dead primary URLs aren't re-probed
# SNX_IMAGE_CACHE_NEGATIVE_TTL_MS=3600000

# rclone mount VFS cache mode: off | minimal | writes | full (default: writes)
SNX_RCLONE_CACHE_MODE=writes
SNX_RCLONE_DIR_CACHE_TIME=5s

# In-memory GraphQL / stat TTL in ms (default: 30000) and image cache capacity (default: 2048)
# SNX_AID_CACHE_TTL_MS=30000
# SNX_AID_CACHE_MAX_ENTRIES=2048
# Optional comma-separated extra AID creators pinned under /home/ (followed & followers appear automatically)
# SNX_AID_CREATORS=
# Optional comma-separated content rating filters for creator/search queries (defaults to user.settings)
# SNX_AID_CONTENT_RATINGS=Everyone,Teen,Mature,Unrated
```

> [!NOTE]
> Avoid setting **both** `SNX_IMAGE_CACHE=full` and `SNX_RCLONE_CACHE_MODE=full` at the same time—they work together without errors, but store duplicate copies of image bytes on disk. The recommended pairing is `SNX_IMAGE_CACHE=full` + `SNX_RCLONE_CACHE_MODE=writes` (or `meta` + `full`).
>
> For visualizing live WebDAV (`mitmweb`) and outbound AID/CDN (`chrome://inspect`) traffic, see [DEBUGGING-WEBDAV.md](./DEBUGGING-WEBDAV.md).

---

## 6. Environment Variables, `$PATH` Scripts & Self-Describing `/bin`

* **What this is for:** Looking up command help (`-h` / `man`), saving persistent shell variables across sessions (`export -s`), and running your own reusable scripts from `$PATH`.
* **Skip this section if:** You only need basic browsing/editing commands (`ls`, `cd`, `cat`, `nano`, or `S:\` drive access).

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

* **What this is for:** Power-navigation shortcuts — e.g., seeing a scenario ID in `ls -l /search/scenarios/popular` and jumping straight to its creator's profile or an adventure's parent scenario in one command.
* **Skip this section if:** You prefer navigating manually with `cd`, `ls`, or Windows File Explorer.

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

---

## 8. Designing, Testing & Publishing Scenarios in the VFS

With `@schemanix/driver-aid`, you can script an entire scenario authoring and testing lifecycle directly from the shell (or `snx_exec`):

```sh
# 1. Create a new unpublished draft scenario & inspect draft vs. live snapshots
mkdir ~/scenarios/My_Test_Lab
diff -r ~/scenarios/Fantasy_Core/scripts ~/scenarios/Fantasy_Core/published/scripts

# 2. Check Script Manager slots (detect runtime .error or stale attached versions) & refresh stale caches
json 'select(.latestVersion > .version)' ~/scenarios/My_Test_Lab/attachedScripts
echo refresh-stale > ~/scenarios/My_Test_Lab/attachedScripts

# 3. Spawn an isolated test adventure & capture its explicit path (never touches open tabs)
echo draft > ~/scenarios/My_Test_Lab/play
ADV=$(json -r .path ~/scenarios/My_Test_Lab/play)
cd "$ADV"
echo "/ec -v" > act/do
json -r .text act/last
json 'select(.error != null)' scripts
ls storyCards/by-type/SysConfig
```

* **`act/{do,say,story,continue,see}`**: Submits a turn (or image generation via `act/see`, including JSON `{"actionId":"...","imageText":"..."}` regeneration), polls until complete (`Ctrl+C` calls `cancelActionRequest`), and refreshes `act/last`, `actionWindow`, `storyCards`, and `scripts`.
* **`~/images/` & cover `image` (`f:rw` / `j:rw`)**: Browse `~/images` (`facets`, `generated/`, `uploaded/`, `favorites/`, `collections/<name>/`, `<Title>/file` binary downloads), rename/favorite/tag/soft-delete images, and upload binary images via `cp local.png ~/images/<name>.png` or `cp cover.png ~/scenarios/<Title>/image` (`~/adventures/<Title>/image`).
* **`play` (`j:rw`) & `~/adventures/active`**: `echo draft > ~/scenarios/<slug>/play` spawns an adventure and exposes `{ id, shortId, title, scenarioShortId, path }` on both `play` and `~/adventures/new` without rebinding `~/adventures/active`; `~/adventures/active` only exists when explicitly bound (`/adventure/<id>` browser URL, `snx -a <shortId>`, or `$SNX_AID_ACTIVE`).
* **`scripts` & `attachedScripts` (`j:rw`)**: Toggle `.enabled` (`echo false > scripts/2/enabled`), reorder/attach/detach via JSON arrays (`["shortId1", "shortId2"]`), or write `refresh` / `refresh-stale` to re-snapshot updated scripts.
* **`--allow-publish`**: `~/scenarios/<slug>/publish` is locked (`EROFS`) by default; pass `--allow-publish` (to `snx` / `schemanix-mcp`) to run moderation + silent `"unlisted"` updates (transitioning to `"public"` requires explicit `confirmPublic: true`).
