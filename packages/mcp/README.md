# `@schemanix/mcp`

[![npm version](https://img.shields.io/npm/v/@schemanix/mcp.svg)](https://www.npmjs.com/package/@schemanix/mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/viosca/schemanix/blob/main/LICENSE)

![Schemanix Hero Banner](https://raw.githubusercontent.com/viosca/schemanix/main/assets/schemanix-banner.jpg)

**Model Context Protocol (MCP) server for [Schemanix](https://github.com/viosca/schemanix)** — mount **Wikipedia**, **Wikidata**, any **MediaWiki** site, and **AI Dungeon** as a navigable POSIX & JSON-tree Virtual Filesystem for Claude Desktop, Antigravity, Cursor, VS Code Copilot, Windsurf, and Claude Code.

Instead of registering dozens of brittle endpoint-specific tools that bloat your agent's context window, `@schemanix/mcp` exposes every Schemanix driver through **2 compact tools** (`snx_exec` and `snx_sites`), **`snx://` MCP Resources**, driver-aware **MCP Prompts**, and a shared `/local` scratchpad.

---

## Quick Setup (Zero Config for Wikipedia & Wikidata)

Add `schemanix` to your MCP client configuration (`claude_desktop_config.json`, `mcp_config.json`, `.cursor/mcp.json`, or Claude Code):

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

### Multi-Site + AI Dungeon Auth & Read-Only Wiki Lock Example

```json
{
  "mcpServers": {
    "schemanix-aid": {
      "command": "npx",
      "args": ["-y", "@schemanix/mcp"],
      "env": {
        "AID_TOKEN": "your-firebase-token"
      }
    },
    "schemanix-wiki-ro": {
      "command": "npx",
      "args": [
        "-y",
        "@schemanix/mcp",
        "--site", "wikipedia",
        "--lock-site",
        "--read-only"
      ]
    }
  }
}
```

---

## What Your Agent Gets

* **`snx_exec`**: Runs POSIX shell pipelines (`ls`, `cat`, `grep`, `find`, `json`, `yaml`, `toon`, `gron`, `diff`, `patch`, `sed`, `cp`, `mv`) against mounted backends or `/local`.
* **`snx_sites`**: Lists configured drivers/sites, active capabilities, and mount status.
* **`snx://{site}/{+path}` Resources**: Direct MCP resource reads across live VFS nodes.
* **Compact Token Output**: Supports `cat -t` / `json -t` (TOON) and `gron` path flattening so agents read structured schema trees with minimal token overhead.
* **Security Flags**: `--site <id>`, `--lock-site`, `--read-only`, and isolated `32 MB` RAM `/local` scratchpad by default unless `--local <dir>` is explicitly passed.

---

## Documentation

* [Schemanix MCP Server Guide (`MANUAL-MCP.md`)](https://github.com/viosca/schemanix/blob/main/MANUAL-MCP.md)
* [MediaWiki / Wikipedia / Wikidata Manual (`MANUAL-MEDIAWIKI.md`)](https://github.com/viosca/schemanix/blob/main/MANUAL-MEDIAWIKI.md)
* [Supported MediaWiki Sites Directory](https://github.com/viosca/schemanix/blob/main/docs/MEDIAWIKI-SITES.md)
* [AI Dungeon User Manual (`MANUAL-AID.md`)](https://github.com/viosca/schemanix/blob/main/MANUAL-AID.md)
* [Full Repository & Source](https://github.com/viosca/schemanix)

## License

MIT — Copyright (c) 2026 Randy Viosca
