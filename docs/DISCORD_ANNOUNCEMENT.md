# Discord Release Announcement — `schemanix` (`v0.6.6`)

## Title
```text
schemanix v0.6.6 — POSIX Shell, Virtual Filesystem & MCP Server for AI Dungeon
```

## Body (< 2,000 chars)
```markdown
🐚 **schemanix v0.6.6 — POSIX Shell & MCP Server for AI Dungeon (MIT)**

Inspect and edit live AI Dungeon scenarios, adventures, Story Cards, and scripts like local files — from your terminal, browser userscript, or AI coding agent (`@schemanix/mcp`).

**Highlights:**
• **Virtual Filesystem over GraphQL:** Browse `~/adventures/`, `~/scenarios/`, `~/scripts/`, and `storyCards/` using `ls`, `cat`, `grep`, `head`/`tail -c`, `cat --offset/--bytes`, and redirection (`>`, `>>`).
• **Token-Compact MCP Server (`@schemanix/mcp`):** Gives AI coding assistants compact shell + `j:*` JSON-tree inspection (`snx_exec`, `snx_sites`) without dumping huge GraphQL payloads into context.
• **Multi-Driver:** Ships with drivers for **AI Dungeon** (`@schemanix/driver-aid`) and **MediaWiki/Wikipedia** (`@schemanix/driver-mediawiki`).

**Try via CLI:**
`npx -y schemanix --site aid`

🔗 **GitHub:** <https://github.com/viosca/schemanix>
🔗 **npm:** <https://www.npmjs.com/package/schemanix>
```
