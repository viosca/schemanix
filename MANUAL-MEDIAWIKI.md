# Schemanix for Wikipedia & MediaWiki — User Manual & Getting Started Guide

Welcome to **Schemanix (`snx`)** — a general-purpose, schema-native Virtual Filesystem (VFS) and POSIX-like shell. This guide covers using Schemanix with the **universal MediaWiki + Wikidata driver (`@schemanix/driver-mediawiki`)** to browse Wikipedia, Wiktionary, Wikidata, UESP, and any MediaWiki `api.php` site as a live POSIX filesystem and JSON tree — either inside your browser, from the desktop CLI, or mounted as a local Windows Explorer drive (`W:\`).

> [!TIP]
> **Zero-auth browsing works out of the box!** You do not need an API token, bot password, or account just to read articles, inspect sections, query Wikidata JSON trees, or mount Wikipedia as a drive. Pick the single workflow below that fits what you want, and skip the rest until you need them.

## Table of Contents

* [Choose Your Workflow](#choose-your-workflow)
* [1. MediaWiki + Wikidata VFS Overview](#1-mediawiki--wikidata-vfs-overview)
* [2. Built-in Browser Web Shell (`dist/schemanix-mediawiki.user.js`)](#2-built-in-browser-web-shell-distschemanix-mediawikiuserjs)
* [3. Desktop CLI (`snx --site ...`) & Site Presets](#3-desktop-cli-snx---site--site-presets)
* [4. High-Leverage Shell, Wikidata & Cross-Platform Workflows](#4-high-leverage-shell-wikidata--cross-platform-workflows)
* [5. Mounting Any Wiki as a Local Drive (`snx serve` / `snx mount`)](#5-mounting-any-wiki-as-a-local-drive-snx-serve--snx-mount)
* [6. Authentication, Personal Sandboxes & Safe Editing (Golden Rule 7)](#6-authentication-personal-sandboxes--safe-editing-golden-rule-7)

---

## Choose Your Workflow

| If you want to... | Follow these sections | What you need |
| --- | --- | --- |
| **Open an interactive shell directly inside Wikipedia / MediaWiki (`Alt+Ctrl+\``)** | **[Section 2](#2-built-in-browser-web-shell-distschemanix-mediawikiuserjs)** | Only Tampermonkey + 1-click `schemanix-mediawiki.user.js`. No Node.js, no CLI, no manual token. |
| **Browse, grep & script wikis from a desktop terminal** | **[Section 3](#3-desktop-cli-snx---site--site-presets)** | Node.js 20+ and `npx snx --site wikipedia` (zero auth required for reading). |
| **Query Wikidata claims, pipe sections & export lore to `/local`** | **[Section 4](#4-high-leverage-shell-wikidata--cross-platform-workflows)** | Built-in shell tools (`ls`, `cat`, `json`, `idof`, `pathof`, `originof`, `cp`). |
| **Open Wikipedia articles & `.wiki` / `.md` / `.json` files in Explorer, VS Code, or Obsidian** | **[Section 3](#3-desktop-cli-snx---site--site-presets)** + **[Section 5](#5-mounting-any-wiki-as-a-local-drive-snx-serve--snx-mount)** | Node.js/CLI + WinFsp + `rclone` (`snx mount W: --site wikipedia -p 8766`). |
| **Edit `User:` sandboxes, manage `~/watchlist`, or make opt-in wiki edits** | **[Section 6](#6-authentication-personal-sandboxes--safe-editing-golden-rule-7)** | Browser login cookies, OAuth 2.0 (`--token`), or `Special:BotPasswords` (`MW_USERNAME` + `MW_PASSWORD`). |

---

## 1. MediaWiki + Wikidata VFS Overview

* **What this is for:** A quick reference map showing how MediaWiki pages, sections, categories, revisions, redirects, and linked Wikidata entities map onto Schemanix paths.
* **Applies to:** Everyone — whether you browse from the browser web shell, desktop CLI, or a mounted local drive (`W:\`).

| Mount Point | Purpose | Mode / Notes |
| --- | --- | --- |
| `/site` | Wiki siteinfo metadata (`sitename`, `dbname`, `lang`, `generator`, `base`, `namespaces`) | `j:ro` JSON tree (`cat -y /site`) |
| `/pages` | Unbounded mainspace directory: `active` symlink, `random/`, `#REDIRECT` POSIX symlinks, recently visited pages, and lazy on-demand resolution of any title | Supports slash titles as `/pages/TCP/IP` or `U+2215` `/pages/TCP∕IP` |
| `/categories/<Name>` | MediaWiki category tree (`subcategories/` + `pages/` symlinks) | `d:dir` / `l:lnk` |
| `/namespaces/<NS>/<Title>` | Non-main namespaces (`Talk`, `User`, `Template`, `Help`, `Project`, ...) | `d:dir` / `f:ro` |
| `/search` | `recent`, `query/<term>`, `prefix/<prefix>`, `by-id/<pageid>` | Read-only search views |
| `/wikidata/<QID>` | Normalized Wikibase / Wikidata entity JSON tree + redirect symlinks (`id`, `type`, `label`, `description`, `aliases`, `claims/<PropertyLabelOrPID>`, `sitelinks/<dbname>`) | `j:ro` dual file + directory |
| `/home/<user>` | `~` when authenticated, or `~ContributorName` for any public contributor: `profile` (`j:ro`), `source`, `talk`, `sandbox`, `subpages/`, `contributions/`, and authenticated `watchlist/` | User space (`~/sandbox`, `~/subpages`, `~/watchlist` writable when authenticated) |
| `/bin`, `/etc`, `/local` | Self-describing commands (`man mediawiki`), shell config, and local host/browser filesystem bridge | Standard Schemanix core mounts |

### Inside `/pages/<Title>/`

Every resolved page exposes clean, lazily fetched children:

| Entry | Type | Notes |
| --- | --- | --- |
| `title` | `f:ro` | Canonical page title |
| `summary` | `f:ro` | Clean lead extract (projected as `summary.md` on WebDAV) |
| `source` | `f:ro` / `f:rw` | Full raw wikitext (projected as `source.wiki` on WebDAV) |
| `html` | `f:ro` | Rendered HTML from `action=parse` (projected as `html.html` on WebDAV) |
| `sections/` | `d:dir` | `00 Lead`, `01 ...` — each section fetched lazily on demand (`.wiki` on WebDAV) |
| `categories/` | `d:dir` | Symlinks to `/categories/<Name>` |
| `links/` | `d:dir` | Outbound mainspace symlinks to `/pages/<Target>` |
| `templates/` | `d:dir` | Transcluded templates |
| `revisions/` | `d:dir` | `NN <revid>` lazy revision snapshots |
| `talk` | `l:lnk` | Symlink to `/namespaces/Talk/<Title>` |
| `wikidata` | `j:ro` | Normalized Wikibase JSON tree when the page has a linked Q-ID (projected as `wikidata.json` on WebDAV) |

### Dual JSON Lens (`j:ro`)

Nodes marked `j:ro` (such as `/site`, `/pages/<Title>/wikidata`, and `/wikidata/<QID>`) work **both as JSON files and as directories**:
* **As a file:** `cat '/pages/Alan Turing/wikidata'`, `cat -y /site` (YAML), `json '.claims' /wikidata/Q7251`
* **As a directory:** `cd /wikidata/Q7251/claims`, `ls`, `cat 'date of birth'`

---

## 2. Built-in Browser Web Shell (`dist/schemanix-mediawiki.user.js`)

* **What this is for:** Pressing **`Alt+Ctrl+\``** on Wikipedia or any supported MediaWiki site to open the Schemanix Xterm.js terminal directly inside the page — zero Node.js and zero manual token setup.
* **Skip this section if:** You only want the desktop CLI (`snx`) or a mounted Windows Explorer drive (`W:\`).

> [!IMPORTANT]
> Schemanix ships **two separate userscripts** so each bundle stays minimal and independent:
> * **`dist/schemanix-aid.user.js`** — AI Dungeon (`play.aidungeon.com`)
> * **`dist/schemanix-mediawiki.user.js`** — Wikipedia, Wikidata, and MediaWiki sites
> You can install either or both in Tampermonkey with zero conflict.

### Step 1: Install Tampermonkey
1. Install **Tampermonkey** from [tampermonkey.net](https://www.tampermonkey.net/) (Chrome, Edge, Brave, Opera, or Firefox).
2. **Chrome / Edge / Chromium (Manifest V3 note):** Open `chrome://extensions` (or `edge://extensions`), open **Details** on Tampermonkey, and enable **Allow User Scripts** (or Developer Mode if prompted).

### Step 2: Install `schemanix-mediawiki.user.js`
1. **1-Click Install (No Node.js / `npm` required):** Open [schemanix-mediawiki.user.js](https://github.com/viosca/schemanix/raw/main/dist/schemanix-mediawiki.user.js) *(Tampermonkey intercepts `.user.js` links and receives updates automatically via `@updateURL`)*.
   * *(Offline alternative: import [dist/schemanix-mediawiki.user.js](dist/schemanix-mediawiki.user.js) from a local checkout via Tampermonkey **Dashboard -> Utilities -> Import from file**.)*
2. Visit any supported wiki (such as [en.wikipedia.org](https://en.wikipedia.org)) and press **`Alt+Ctrl+\``** (or click **`⌨️ Toggle Schemanix MediaWiki Terminal (Alt+Ctrl+\`)`** in the Tampermonkey menu).

### Supported Sites & Custom Self-Hosted Wikis
Out of the box, `dist/schemanix-mediawiki.user.js` matches:
* Wikimedia projects: `*.wikipedia.org`, `*.wiktionary.org`, `*.wikisource.org`, `*.wikibooks.org`, `*.wikiversity.org`, `*.wikiquote.org`, `*.wikivoyage.org`, `*.wikinews.org`, `*.wikidata.org`, `*.wikimedia.org`, `*.mediawiki.org`
* Community & gaming wikis: `*.uesp.net`, `*.wiki.gg`, `*.miraheze.org`, `*.fandom.com`, `bulbapedia.bulbagarden.net`, `coppermind.net`, `liquipedia.net`, `www.pcgamingwiki.com`, `wiki.archlinux.org`

To enable it on a private, corporate, or custom-domain MediaWiki wiki, open the script's **Settings** tab in Tampermonkey and add your wiki URL pattern under **User matches** (for example `https://wiki.example.com/*`). The bridge auto-detects `api.php` via `window.mw.config` or `<meta name="generator" content="MediaWiki ...">`.

> See **[docs/MEDIAWIKI-SITES.md](docs/MEDIAWIKI-SITES.md)** for a full directory of supported Wikimedia projects, wiki farms (`wiki.gg`, Miraheze, Fandom, Liquipedia), and major gaming, Linux/dev, and science MediaWiki sites.

### Dynamic `/pages/active` Tracking
* `/pages/active` automatically tracks the page you are currently viewing (including non-mainspace pages like `Talk:...`, `Category:...`, or `User:...`).
* When you navigate via links, SPA transitions, or VisualEditor hooks (`mw.hook("wikipage.content")`), the terminal header bar updates to show the active wiki and page, and invalidates `/pages/active` automatically.
* On `Special:` pages, the header displays a read-only `Special:*` badge.

### Local Development Mode *(Optional — Contributors & Local Git Checkout)*
Skip this unless you are testing a local git checkout or editing `@schemanix/web` source code and want Tampermonkey to load your local build directly from disk without re-importing after every rebuild using [packages/web/schemanix-mediawiki.dev.user.js](packages/web/schemanix-mediawiki.dev.user.js):
1. Run `npm install` and `npm run build` in `c:\git\schemanix` (or `npm run build -w @schemanix/web` on subsequent edits). Root `dist/schemanix-mediawiki.user.js` is also tracked in git and refreshed on every build, so a fresh `git clone` / `git pull` works immediately.
2. In `chrome://extensions` (or `edge://extensions`) -> **Details** on Tampermonkey, enable **Allow access to file URLs** (in addition to **Allow User Scripts**).
3. Import [packages/web/schemanix-mediawiki.dev.user.js](packages/web/schemanix-mediawiki.dev.user.js) into Tampermonkey (update the `@require file:///C:/git/schemanix/dist/schemanix-mediawiki.user.js` line if your checkout lives at a different path), and disable any non-dev copy of `Schemanix Terminal for Wikipedia & MediaWiki` so it isn't loaded twice.
4. Refresh your Wikipedia / MediaWiki tab after rebuilding or pulling — Tampermonkey will execute the updated `dist/schemanix-mediawiki.user.js` straight from your git `dist/` folder.

---

## 3. Desktop CLI (`snx --site ...`) & Site Presets

* **What this is for:** Running Schemanix from your desktop terminal (`snx`) against Wikipedia, Wikidata, or any MediaWiki site.

### Zero-Auth Quickstart

```powershell
# Interactive shell on English Wikipedia
npx snx --site wikipedia

# Any Wikimedia language subdomain preset (<lang>.wikipedia, wiktionary, wikisource, wikibooks, wikiversity)
npx snx --site fr.wikipedia
npx snx --site wiktionary
npx snx --site wikidata
npx snx --site uesp

# Arbitrary MediaWiki URL (automatically probes /w/api.php and /api.php)
npx snx --site https://coppermind.net

# Explicit api.php endpoint
npx snx --driver mediawiki --endpoint https://example.org/w/api.php

# Pre-bind /pages/active from the CLI
npx snx --site wikipedia --page "Alan Turing"

# Non-interactive one-liner
npx snx --site wikipedia -c "cat '/pages/Alan Turing/summary'"
```

### Built-in Presets

| Preset | Endpoint |
| --- | --- |
| `wikipedia` (or `<lang>.wikipedia`) | `https://en.wikipedia.org/w/api.php` (or `https://<lang>.wikipedia.org/w/api.php`) |
| `wiktionary` (or `<lang>.wiktionary`) | `https://en.wiktionary.org/w/api.php` |
| `wikisource` (or `<lang>.wikisource`) | `https://en.wikisource.org/w/api.php` |
| `wikibooks` (or `<lang>.wikibooks`) | `https://en.wikibooks.org/w/api.php` |
| `wikiversity` (or `<lang>.wikiversity`) | `https://en.wikiversity.org/w/api.php` |
| `wikidata` | `https://www.wikidata.org/w/api.php` |
| `commons` | `https://commons.wikimedia.org/w/api.php` |
| `mediawiki` | `https://www.mediawiki.org/w/api.php` |
| `uesp` | `https://en.uesp.net/w/api.php` |

You can also set defaults via environment variables (`SNX_SITE`, `SNX_PAGE`, `SNX_DRIVER`) or `~/.config/schemanix/config.json`:

```json
{
  "defaultDriver": "mediawiki",
  "defaultSite": "wikipedia"
}
```

---

## 4. High-Leverage Shell, Wikidata & Cross-Platform Workflows

### Lazy Section Reading & Piping
Avoid downloading massive full-article wikitext and reference lists when you only want one section:

```bash
ls -1N '/pages/Alan Turing/sections'
cat '/pages/Alan Turing/sections/01 Early life and education'
cat '/pages/Alan Turing/sections/01 Early life and education' | grep -i Bletchley
```

### MediaWiki Stat Columns, Sorting & Protection Filtering
Use `ls` with MediaWiki's registered `statColumns` (`rev`, `watchers`, `ns`, `qid`, `words`) and `flagBadges` (`redir`, `semi`, `ext`, `sysop`), or run `man mediawiki` / `man wikipedia` inside the shell:

```bash
# Inspect /pages/Alan Turing metadata columns and protection/redirect badges
ls -lH -O rev,watchers,ns,qid,flags /pages

# Check a #REDIRECT symlink without dereferencing
ls -ld -O rev,flags /pages/AI

# Sort a category's pages by watcher count and filter semi-protected articles
ls -l -s watchers -O watchers,qid,flags '/categories/Computer_science/pages'
ls -l -w semi '/categories/Computer_science/pages'
```

### Entity Resolvers (`idof`, `pathof`, `ownerof`, `originof`, `cd -o`)

```bash
# Resolve page ID, URL, or Wikidata Q-ID back into a VFS path
idof '/pages/Alan Turing'
pathof 39182
pathof Q7251
pathof https://en.wikipedia.org/wiki/Alan_Turing

# Jump directly to a page's linked Wikidata item (/wikidata/Q7251)
originof '/pages/Alan Turing'
cd -o '/pages/Alan Turing'

# Inspect the last revision's contributor and jump to their /home/<user>
ownerof '/pages/Alan Turing'
cd -u '/pages/Alan Turing'
ls contributions
```

### Structured Wikidata JSON-Tree Queries (`j:ro`)
Every linked page exposes `/pages/<Title>/wikidata` (and every Q-ID lives at `/wikidata/<QID>`):

```bash
# Browse claims as ordinary directories and files
cd '/pages/Alan Turing/wikidata/claims'
ls
cat 'date of birth'

# Or query with /bin/json and /bin/yaml
json '.claims' '/pages/Alan Turing/wikidata'
cat -y /wikidata/Q7251
```

### Cross-Platform Lore Piping (`/local` & AI Dungeon Story Cards)
Export clean wiki summaries, specific sections, or Wikidata JSON snapshots to `/local` from `snx --site wikipedia`, then load them into your AI Dungeon adventures or local knowledge base:

```bash
# Terminal 1 (Wikipedia -> /local/lore)
npx snx --site wikipedia
snx:/$ mkdir -p /local/lore
snx:/$ cp '/pages/Alan Turing/summary' /local/lore/turing-summary.md
snx:/$ cp '/pages/Alan Turing/sections/02 Career and research' /local/lore/turing-career.wiki
snx:/$ json '.claims' '/pages/Alan Turing/wikidata' > /local/lore/turing-claims.json

# Terminal 2 (AI Dungeon -> create or update Story Card from /local/lore)
npx snx -a <shortId>
snx:/$ cat /local/lore/turing-summary.md > ~/adventures/active/storyCards/'Alan Turing'/value
```

---

## 5. Mounting Any Wiki as a Local Drive (`snx serve` / `snx mount`)

Mount Wikipedia or any MediaWiki site as a native drive (`W:\` on Windows, or a directory on macOS/Linux) so you can open articles in Explorer, VS Code, Obsidian, or `ripgrep`.

### Prerequisites (One-Time Setup on Windows)
1. Install **WinFsp** (`winget install WinFsp.WinFsp`)
2. Install **rclone** (`winget install Rclone.Rclone`)

### One-Command Mount (`snx mount`)

> [!TIP]
> Schemanix's default WebDAV port is `8765` (commonly used for AI Dungeon `S:\`). Pass `-p 8766` when mounting MediaWiki to `W:\` so you can keep **both** `S:\` (AI Dungeon) and `W:\` (Wikipedia) mounted at the same time without port conflicts!

```powershell
# Mount English Wikipedia on drive W:\ (WebDAV port 8766)
npx snx mount W: --site wikipedia -p 8766 --page "Alan Turing"

# Or run the WebDAV server and rclone separately:
npx snx serve --site wikipedia -p 8766
rclone mount :webdav: W: --webdav-url http://127.0.0.1:8766 --vfs-cache-mode full
```

### Clean OS File Extensions on WebDAV
The WebDAV server automatically projects `metadata.extension` so desktop editors recognize file formats without cluttering shell paths:
* `summary` -> `summary.md`
* `source` -> `source.wiki`
* `html` -> `html.html`
* `sections/01 Early life` -> `sections/01 Early life.wiki`
* `wikidata` & `/wikidata/Q7251` -> `wikidata.json` / `Q7251.json`

### Pinning Unvisited Pages, Categories & Users on WebDAV
Because `rclone mount` only browses entries returned by directory listings, you can pre-seed or pin items cleanly:
* In **`~/.config/schemanix/.env`**:
  * `SNX_MW_PAGES=Alan Turing,Quantum mechanics` — pins mainspace articles (including `#REDIRECT` titles + targets) in `/pages/`
  * `SNX_MW_CATEGORIES=Physics` — pins categories in `/categories/`
  * `SNX_MW_USERS=Viosca` — pins contributor profiles under `/users/` (and its `/home/` alias)
  * `SNX_MW_CACHE_TTL_MS=60000` — configures in-memory MediaWiki cache TTL in ms
* At runtime (even when unauthenticated): run `mkdir W:\pages\Alan_Turing`, `mkdir W:\categories\Physics`, or `mkdir W:\users\Viosca` to pin validated entries immediately. When authenticated, mainspace (`ns=0`) watchlist pages also appear in `/pages/` automatically.

---

## 6. Authentication, Personal Sandboxes & Safe Editing (Golden Rule 7)

### Three Supported Auth Modes
1. **Browser Userscript (Zero Config):** When you are logged into Wikipedia or a MediaWiki wiki in your browser, `schemanix-mediawiki.user.js` automatically uses same-origin session cookies (`credentials: "include"`). Cross-origin requests to `www.wikidata.org` automatically omit credentials for privacy and CORS safety.
2. **OAuth 2.0 Bearer Token (CLI):** Pass `--token <token>` or set `MW_OAUTH_TOKEN=<token>` in `.env`. Tokens are scoped strictly to the primary wiki origin and never leaked to cross-origin Wikibase requests.
3. **CLI `Special:BotPasswords`:** Generate a BotPassword on your wiki (`Special:BotPasswords`) and add it to `.env`:

```dotenv
MW_USERNAME=YourUsername@SchemanixCLI
MW_PASSWORD=your-generated-bot-password
```

When authenticated, `resolveHomeDirectory()` binds `~` to `/home/<YourWikiUsername>`.

### Default Public Namespace Write Guard (`EROFS`)
Per **Schemanix Golden Rule 7**, authenticated sessions default to `publicEditPolicy: "user-only"`:
* **Writable by default:** Your own user space under `/home/<YourWikiUsername>/*` (`~/source`, `~/sandbox`, `~/subpages/*`) and `~/watchlist/*`.
* **Read-only by default (`EROFS`):** All live public namespaces (`/pages/*`, `/categories/*`, `/namespaces/Template/*`, and other users' `/home/<other>/*`) return `EROFS: Read-only file system` so accidental `rm`, `mv`, or `sed -i` commands can never modify live public pages.

### Working in `~/sandbox`, `~/subpages` & `~/watchlist`

```bash
# Edit your personal sandbox
nano ~/sandbox
echo "== Sandbox Draft ==" > ~/sandbox

# Create new subpages under ~/subpages
touch ~/subpages/Notes
mkdir ~/subpages/Worldbuilding
echo "Draft content" > ~/subpages/Worldbuilding/Timeline

# Customize the edit summary used for writes and moves
export SNX_EDIT_SUMMARY="Updating research notes via Schemanix"

# Atomically rename/move a user subpage (calls action=move, preserving revision history)
mv ~/subpages/Notes ~/subpages/ArchiveNotes

# Manage your MediaWiki watchlist with standard POSIX links
ln -s '/pages/Alan Turing' ~/watchlist/
ls ~/watchlist
rm -f '~/watchlist/Alan Turing'
```

All `writeFile` mutations track `baserevid` for optimistic concurrency — if the page was edited remotely since you read it, Schemanix aborts with `EEXIST` instead of overwriting someone else's revision.

### Unlocking Public Namespace Edits (Explicit Opt-In)

> [!WARNING]
> Only enable public editing on wikis where you have permission and understand the site's bot/automated-editing policy. Live writes are serialized at `1 req/s` with `maxlag=5` and HTTP `429` retry-after backoff, but **live edits immediately affect the public wiki**.

To allow writes outside `/home/<YourWikiUsername>/*`:
* **CLI flag:** `npx snx --site https://my-team-wiki.example.com --allow-public-edit`
* **Shell environment toggle:** `export SNX_MW_ALLOW_PUBLIC_EDIT=1` (unset or set to `0` to re-lock public namespaces)
