# Schemanix Terminal for Wikipedia & MediaWiki — Greasy Fork Additional Info

![Schemanix Hero Banner](https://raw.githubusercontent.com/viosca/schemanix/main/assets/schemanix-banner.jpg)

A lazy-loaded, scoped **Xterm.js** POSIX & JSON-tree virtual filesystem shell over Wikipedia, Wikidata, Wiktionary, UESP, Fandom, Miraheze, and MediaWiki sites. **Zero-auth browsing works out of the box.**

### How to Open
* **Hotkey:** Press **`Alt+Ctrl+\``** on any supported wiki page.
* **Tampermonkey Menu:** Extension icon → **Toggle Schemanix Terminal**.

### Quick Start
```sh
ls /
cd /pages/active
ls -l
cat summary.md
cat /site
cd /wikidata/Q42
help
```

### Highlights
* **Filesystem Mapping:** Browse `/pages` (articles, sections, `.wiki`/`.md`/`.json`, `#REDIRECT` symlinks), `/categories`, `/namespaces`, `/search`, `/site`, `/wikidata/<QID>`, and `/home/<user>`.
* **POSIX Builtins & Pipes:** `ls`, `cd`, `cat`, `grep`, `find`, `json`, `idof`, `pathof`, `originof`, `cp`, pipes (`|`), and redirection (`>`).
* **Safe by Default:** Read-only browsing requires no token; authenticated `~/sandbox` and `~/watchlist` writes stay isolated from mainspace unless explicitly enabled.

* **Draggable & 8-Way Resizable:** Resize the terminal modal from any corner or edge with tight corners and corner hover highlights.

### Links
* **Source & Docs:** https://github.com/viosca/schemanix
* **MediaWiki Manual:** https://github.com/viosca/schemanix/blob/main/MANUAL-MEDIAWIKI.md
