# `schemanix`

[![npm version](https://img.shields.io/npm/v/schemanix.svg)](https://www.npmjs.com/package/schemanix)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/viosca/schemanix/blob/main/LICENSE)

![Schemanix Hero Banner](https://raw.githubusercontent.com/viosca/schemanix/main/assets/schemanix-banner.jpg)

**The Schema-Native Virtual Operating System & POSIX Filesystem** — bundled CLI (`snx`, `schemanix`) and Model Context Protocol server (`snx-mcp`, `schemanix-mcp`).

> *"In Unix, everything is a file. In Schemanix, every schema node is an operating system entity."*

## Quick Start

### Desktop CLI (`snx` / `schemanix`)

```bash
# Zero-auth Wikipedia / Wikidata shell:
npx -y schemanix --site wikipedia

# One-shot query:
npx -y schemanix --site wikipedia -c "cat '/pages/Alan Turing/summary'"

# Mount Wikipedia / MediaWiki as a WebDAV drive:
npx -y schemanix mount W: --site wikipedia -p 8766 --page "Alan Turing"

# Global install (exposes snx, schemanix, snx-mcp, schemanix-mcp):
npm install -g schemanix
```

### MCP Server (`@schemanix/mcp` or `schemanix-mcp`)

Add to Claude Desktop, Antigravity, Cursor, VS Code Copilot, Windsurf, or Claude Code:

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

Or run `npx -y schemanix mcp` from any terminal.

## Included Packages

* [`@schemanix/core`](https://www.npmjs.com/package/@schemanix/core) — VFS kernel, POSIX syscall contracts, `j:*` JSON-tree traversal, LRU inode cache, and token-bucket throttler
* [`@schemanix/shell`](https://www.npmjs.com/package/@schemanix/shell) — Pluggable POSIX shell interpreter (`unbash`, `picomatch`, `ungetopt`), `json`/`yaml`/`toon`/`gron`, `sed`, `diff`, `patch`, `watch`
* [`@schemanix/driver-mediawiki`](https://www.npmjs.com/package/@schemanix/driver-mediawiki) — Universal MediaWiki / Wikipedia + Wikidata / Wikibase VFS driver
* [`@schemanix/driver-aid`](https://www.npmjs.com/package/@schemanix/driver-aid) — AI Dungeon GraphQL & Story Card YAML VFS driver
* [`@schemanix/cli`](https://www.npmjs.com/package/@schemanix/cli) — Node.js CLI, interactive REPL, and WebDAV/`rclone` mount server
* [`@schemanix/mcp`](https://www.npmjs.com/package/@schemanix/mcp) — Model Context Protocol stdio server (`snx_exec`, `snx_sites`, `snx://` resources)

## Documentation

* [Main Repository & Docs](https://github.com/viosca/schemanix#readme)
* [MCP Server & AI Agent Guide (`MANUAL-MCP.md`)](https://github.com/viosca/schemanix/blob/main/MANUAL-MCP.md)
* [Wikipedia, Wikidata & MediaWiki Manual (`MANUAL-MEDIAWIKI.md`)](https://github.com/viosca/schemanix/blob/main/MANUAL-MEDIAWIKI.md)
* [AI Dungeon Manual (`MANUAL-AID.md`)](https://github.com/viosca/schemanix/blob/main/MANUAL-AID.md)

## License

MIT — Copyright (c) 2026 Randy Viosca
