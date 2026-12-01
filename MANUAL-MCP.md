# Schemanix MCP Server (`@schemanix/mcp`) — AI Agent Guide

**`@schemanix/mcp`** turns Schemanix's POSIX & JSON-tree Virtual Filesystem into a compact **Model Context Protocol (MCP)** stdio server for AI coding assistants and desktop chat hosts (Claude Desktop, Antigravity, Cursor, VS Code Copilot, Windsurf, and Claude Code).

> [!TIP]
> **Two tools instead of fifty:** Instead of registering dozens of endpoint-specific API tools that bloat every turn's context window, `@schemanix/mcp` exposes *every* Schemanix driver through **2 tools** (`snx_exec`, `snx_sites`), **`snx://` MCP Resources**, and **driver-aware MCP Prompts** — with zero-auth Wikipedia & Wikidata access working out of the box.

## Table of Contents

* [Choose Your Setup](#choose-your-setup)
* [1. Connecting MCP Clients](#1-connecting-mcp-clients)
* [2. MCP Tools, `snx://` Resources & Prompts](#2-mcp-tools-snx-resources--prompts)
* [3. Multi-Site Agent Workflows](#3-multi-site-agent-workflows)
* [4. Security, Sandboxing & CLI Flags](#4-security-sandboxing--cli-flags)

---

## Choose Your Setup

| Goal | Recommended Flags / Env | Notes |
| --- | --- | --- |
| **Zero-auth Wikipedia, Wikidata & MediaWiki research** | *(none required)* | Defaults to `wikipedia`; agent can also query `wikidata`, `fr.wikipedia`, `uesp`, or any MediaWiki URL. |
| **Multi-site AI Dungeon + Wikipedia/Wikidata worldbuilding** | `AID_TOKEN` in env or `.env` | Automatically defaults to `aid` when `AID_TOKEN` is set while still allowing `site: "wikipedia"` / `"wikidata"`. |
| **Strict single-site read-only research** | `--site wikipedia --lock-site --read-only` | Blocks other sites (`EACCES`) and hard-locks all writes (`EROFS`). |
| **Bridge live schemas to a host folder** | `--local C:/path/to/folder` | Defaults to an isolated `32 MB` RAM scratchpad unless `--local` is passed. |

---

## 1. Connecting MCP Clients

### Prerequisite (Local Git Checkout)
If you are running directly from a local git checkout (`c:\git\schemanix`), install dependencies and build once so `packages/mcp/dist/bin.js` is compiled:

```powershell
cd c:\git\schemanix
npm install
npm run build
```

*(You can invoke the server via `node C:/git/schemanix/packages/mcp/dist/bin.js`, `schemanix-mcp`, `snx-mcp`, or `npx snx mcp`.)*

### Claude Desktop / Antigravity / Cursor / Windsurf

Add `schemanix` to your client's MCP JSON configuration (`claude_desktop_config.json`, `mcp_config.json`, or `.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "schemanix": {
      "command": "node",
      "args": ["C:/git/schemanix/packages/mcp/dist/bin.js"]
    }
  }
}
```

#### With AI Dungeon Auth + Locked Read-Only Wiki Example

```json
{
  "mcpServers": {
    "schemanix-aid": {
      "command": "node",
      "args": ["C:/git/schemanix/packages/mcp/dist/bin.js"],
      "env": {
        "AID_TOKEN": "your-firebase-token"
      }
    },
    "schemanix-wiki-ro": {
      "command": "node",
      "args": [
        "C:/git/schemanix/packages/mcp/dist/bin.js",
        "--site", "wikipedia",
        "--lock-site",
        "--read-only"
      ]
    }
  }
}
```

### VS Code (`.vscode/mcp.json`)

```json
{
  "servers": {
    "schemanix": {
      "type": "stdio",
      "command": "node",
      "args": ["C:/git/schemanix/packages/mcp/dist/bin.js"]
    }
  }
}
```

### Claude Code CLI

```bash
claude mcp add schemanix -- node C:/git/schemanix/packages/mcp/dist/bin.js
```

---

## 2. MCP Tools, `snx://` Resources & Prompts

### Tools

1. **`snx_exec`** — Executes a POSIX or JSON-tree command/pipeline inside a stateful per-site `ShellSession`.
   * **`command`** *(required)*: Shell command or pipeline (`ls -l /pages`, `cat '/pages/Alan Turing/summary'`, `json '.claims' /wikidata/Q7251`).
   * **`site`** *(optional)*: Target site preset, driver ID, or wiki URL (`"wikipedia"`, `"fr.wikipedia"`, `"wikidata"`, `"uesp"`, `"aid"`, `"https://coppermind.net"`).
   * **`cwd`** *(optional)*: Working directory to switch to before running `command`.
   * **`stdin`** *(optional)*: Standard input text piped into `command` (ideal for clean multi-line `cat > file`, `patch`, or `json` writes without shell escaping).
   * **`timeoutMs`** *(optional)*: Per-call timeout in ms (`25`–`120000`, default `30000`).
2. **`snx_sites`** — Inspects active pooled sessions, `/local` mode & quota usage, safety flags (`lockSite`, `readOnly`, `allowPublicEdit`), registered drivers, and root VFS `scopeDescriptions`.

### `snx://` Resources (`snx://{site}/{+path}`)

MCP clients can `@`-mention or read any VFS node directly:
* `snx://wikipedia/pages/Alan%20Turing/summary` (`text/markdown`)
* `snx://wikipedia/pages/Alan%20Turing/source` (`text/x-wiki`)
* `snx://wikidata/wikidata/Q7251` (`application/json`)
* `snx://aid/home/<user>/adventures/active/storyCards/Molly` (`application/json`)
* `snx://local/notes.md` or JSON-tree subpaths like `snx://local/card.json/keys`
* Plain directories (`d:dir`) return a clean listing preview with clickable child `snx://` URIs.

### Prompts

* **`schemanix-quickstart`**: Agent cheatsheet for progressive disclosure (`sections/`, `head`, `grep`, `json`, `toon`, `gron -b | grep`, `SNX_FORMAT` / `printenv`), `j:*` dual file+dir nodes, `stdin` piping, and `/local` cross-site transfers.
* **`driver-guide`**, **`mediawiki-guide`**, **`aid-guide`**: Dynamically generated from each driver's `scopeDescriptions`, `statColumns`, `flagBadges`, and `manualTopics`.

---

## 3. Multi-Site Agent Workflows

### Example 1: Wikipedia + Wikidata ➔ Shared `/local` ➔ AI Dungeon Story Card
All in one MCP server without touching the host disk:

```text
1. snx_exec(site: "wikipedia", command: "cat '/pages/Alan Turing/summary' > /local/turing.md")
2. snx_exec(site: "wikidata",  command: "json '.claims' /wikidata/Q7251 > /local/turing-claims.json")
3. snx_exec(site: "aid",       command: "cat /local/turing.md && json -i -s .keys='alan turing, enigma, bletchley' ~/adventures/active/storyCards/Turing")
```

### Example 2: Safe MediaWiki `~/sandbox` Drafting via `stdin`

```json
{
  "name": "snx_exec",
  "arguments": {
    "site": "wikipedia",
    "command": "export SNX_EDIT_SUMMARY=\"Draft via MCP\" && cat > ~/sandbox",
    "stdin": "== Draft Notes ==\nUpdated cleanly without shell-quoting headaches.\n"
  }
}
```

---

## 4. Security, Sandboxing & CLI Flags

`@schemanix/mcp` is hardened for autonomous AI tool calls:

1. **Operator-Locked Privilege Escalation:** MediaWiki public namespace edits (`EROFS` outside `~/sandbox`, `~/source`, `~/subpages`, `~/watchlist`) can **only** be unlocked by passing `--allow-public-edit` at server startup. Running `export SNX_MW_ALLOW_PUBLIC_EDIT=1` inside `snx_exec` is ignored.
2. **Isolated `/local` RAM Scratchpad Default:** MCP hosts often spawn stdio servers with `cwd` set to `$HOME` or a system directory. `@schemanix/mcp` **never** mounts `process.cwd()` automatically — `/local` defaults to a `32 MB` `InMemoryLocalFsDriver` unless `--local <dir>` is explicitly passed.
3. **Site Locking & Hard Read-Only Mode:** `--lock-site` blocks cross-site access (`EACCES`), and `-r / --read-only` rejects every mutation across all drivers and `/local` with `EROFS`.
4. **Timeout & Context-Window Bounding:** Unbounded loops (`watch`, `tail -f`) abort cleanly at `--timeout-ms` (`exitCode: 124`), interactive commands (`nano`, `rm` without `-f`) refuse non-interactively instead of hanging, and outputs exceeding `--max-output-bytes` (`65536` default) are truncated at clean UTF-8 boundaries with narrowing hints.

### CLI Flags Reference (`schemanix-mcp` / `snx-mcp` / `snx mcp`)

| Flag | Default | Description |
| --- | --- | --- |
| `--site <preset\|url>` | `aid` (if `AID_TOKEN`) else `wikipedia` | Default target site preset, driver, or wiki URL. |
| `--driver <id>` | Auto | Explicit default driver ID (`aid`, `mediawiki`). |
| `--lock-site` | Off | Restrict all tool/resource/prompt access to the default site. |
| `-r`, `--read-only` | Off | Hard-lock all writes across every driver and `/local` (`EROFS`). |
| `--allow-public-edit` | Off | Unlock MediaWiki public namespace writes (operator-only). |
| `-l`, `--local <dir>` | In-memory (`32 MB`) | Mount an explicit host directory at `/local`. |
| `--no-local` | Off | Disable `/local` completely. |
| `--local-max-bytes <n>` | `33554432` (`32 MB`) | Byte quota for the in-memory `/local` scratchpad. |
| `--max-output-bytes <n>` | `65536` (`64 KB`) | Max UTF-8 bytes returned per `stdout`, `stderr`, or resource read. |
| `--timeout-ms <ms>` | `30000` (`30s`) | Default `snx_exec` timeout in milliseconds (max `120000`). |
| `--max-sessions <n>` | `8` | Max LRU-cached pooled site sessions. |
| `-a`, `--adventure <id>` | Auto | Override active adventure shortId (`aid` driver). |
| `--page <title>` | Unbound | Bind `/pages/active` to a wiki page (`mediawiki` driver). |
| `--endpoint <url>` | Auto | Custom GraphQL or `api.php` endpoint URL. |
| `--token <tok>` | From env | Explicit auth/Bearer token. |
| `-h`, `--help` | — | Display CLI help and exit. |
| `-v`, `--version` | — | Display `schemanix-mcp` version and exit. |
