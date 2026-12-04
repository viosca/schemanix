# `@schemanix/cli`

[![npm version](https://img.shields.io/npm/v/@schemanix/cli.svg)](https://www.npmjs.com/package/@schemanix/cli)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/viosca/schemanix/blob/main/LICENSE)

**Standalone Node.js CLI (`snx` / `schemanix`), interactive REPL, and WebDAV / `rclone` mount server for [Schemanix](https://github.com/viosca/schemanix).**

## Install & Run

```bash
# Run without installing globally (zero-auth Wikipedia / Wikidata):
npx -y @schemanix/cli --site wikipedia -c "ls -1N '/pages/Alan Turing/sections'"

# Or install globally:
npm install -g @schemanix/cli
snx --site wikipedia
snx --site wikidata -c "json '.claims' /wikidata/Q7251"
snx mount W: --site wikipedia -p 8766 --page "Alan Turing"
```

*(You can also install the unscoped meta package via `npm install -g schemanix` for both `snx` and `snx-mcp` binaries.)*

## Documentation

* [Main README](https://github.com/viosca/schemanix#readme)
* [AI Dungeon Manual (`MANUAL-AID.md`)](https://github.com/viosca/schemanix/blob/main/MANUAL-AID.md)
* [MediaWiki Manual (`MANUAL-MEDIAWIKI.md`)](https://github.com/viosca/schemanix/blob/main/MANUAL-MEDIAWIKI.md)
* [MCP Server Guide (`MANUAL-MCP.md`)](https://github.com/viosca/schemanix/blob/main/MANUAL-MCP.md)

## License

MIT — Copyright (c) 2026 Randy Viosca
