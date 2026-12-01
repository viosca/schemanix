# Supported MediaWiki & Wikibase Sites Directory

Schemanix's universal MediaWiki driver (**`@schemanix/driver-mediawiki`**) speaks the standard **MediaWiki Action API (`api.php`)** and **Wikibase EntityData API** — meaning it works out of the box with **30,000+ public MediaWiki installations**, **hundreds of thousands of farm-hosted wikis**, and any private or self-hosted corporate/lab MediaWiki instance.

> [!TIP]
> **No API key or account is required to browse!** Reading pages, inspecting `sections/`, querying `/wikidata`, running `toon`/`gron` views, and mounting a wiki as a local drive (`snx mount`) all work anonymously.

---

## Quick Connection Cheatsheet

| Method | How to Connect | Best For |
| :--- | :--- | :--- |
| **Built-in Preset** | `npx snx --site wikipedia`<br>`npx snx --site fr.wikipedia`<br>`npx snx --site wikidata`<br>`npx snx --site uesp` | Fast access to Wikimedia sister projects and UESP |
| **Any Wiki URL** | `npx snx --site https://coppermind.net`<br>`npx snx --site https://wiki.archlinux.org` | Auto-probes `/w/api.php` and `/api.php` on any MediaWiki site (CLI, WebDAV, or MCP `site:` param) |
| **Explicit Endpoint** | `npx snx --driver mediawiki --endpoint https://example.org/w/api.php` | Non-standard subpaths or private intranet wikis |
| **Browser Userscript** | Install [dist/schemanix-mediawiki.user.js](../dist/schemanix-mediawiki.user.js) and press **`Alt+Ctrl+\``** | Zero-setup in-page terminal; **automatically inherits browser cookies & bypasses Cloudflare bot checks** |

---

## 1. Built-in Presets & Default Userscript `@match` Coverage

### Built-in CLI / MCP Presets ([presets.ts](../packages/driver-mediawiki/src/presets.ts))

| Preset (`--site <name>`) | Resolved `api.php` Endpoint |
| :--- | :--- |
| `wikipedia` / `<lang>.wikipedia` | `https://en.wikipedia.org/w/api.php` (`https://<lang>.wikipedia.org/w/api.php`) |
| `wiktionary` / `<lang>.wiktionary` | `https://en.wiktionary.org/w/api.php` |
| `wikisource` / `<lang>.wikisource` | `https://en.wikisource.org/w/api.php` |
| `wikibooks` / `<lang>.wikibooks` | `https://en.wikibooks.org/w/api.php` |
| `wikiversity` / `<lang>.wikiversity` | `https://en.wikiversity.org/w/api.php` |
| `wikidata` | `https://www.wikidata.org/w/api.php` |
| `commons` | `https://commons.wikimedia.org/w/api.php` |
| `mediawiki` | `https://www.mediawiki.org/w/api.php` |
| `uesp` | `https://en.uesp.net/w/api.php` |

### Pre-Matched Domains in `dist/schemanix-mediawiki.user.js`
The Tampermonkey userscript activates automatically on all **20** wildcard/domain patterns below (and can be enabled on *any* other wiki in 5 seconds via Tampermonkey **Settings → User matches**):

* **Wikimedia:** `*.wikipedia.org`, `*.wiktionary.org`, `*.wikisource.org`, `*.wikibooks.org`, `*.wikiversity.org`, `*.wikiquote.org`, `*.wikivoyage.org`, `*.wikinews.org`, `*.wikidata.org`, `*.wikimedia.org`, `*.mediawiki.org`
* **Gaming, Lore & Tech:** `*.uesp.net`, `*.wiki.gg`, `*.miraheze.org`, `*.fandom.com`, `bulbapedia.bulbagarden.net`, `coppermind.net`, `liquipedia.net`, `www.pcgamingwiki.com`, `wiki.archlinux.org`

---

## 2. Wikimedia Foundation Projects (1,000+ Language & Sister Wikis)

| Project | Domain / Pattern | `--site` / MCP `site` | Notes | Userscript Pre-Matched |
| :--- | :--- | :--- | :--- | :---: |
| **Wikipedia** *(300+ languages)* | `https://<lang>.wikipedia.org` | `wikipedia`, `fr.wikipedia`, `ja.wikipedia`, `de.wikipedia` | Free encyclopedia + linked `/wikidata` Q-IDs | Yes |
| **Wikidata** | `https://www.wikidata.org` | `wikidata` | Structured Wikibase knowledge graph (`/wikidata/<QID>`) | Yes |
| **Wiktionary** | `https://<lang>.wiktionary.org` | `wiktionary`, `es.wiktionary` | Multilingual dictionary & etymologies | Yes |
| **Wikimedia Commons** | `https://commons.wikimedia.org` | `commons` | Media repository & structured file metadata | Yes |
| **Wikisource** | `https://<lang>.wikisource.org` | `wikisource`, `de.wikisource` | Public-domain primary source texts | Yes |
| **Wikibooks** | `https://<lang>.wikibooks.org` | `wikibooks` | Open-content textbooks & manuals | Yes |
| **Wikiversity** | `https://<lang>.wikiversity.org` | `wikiversity` | Open learning resources & projects | Yes |
| **Wikiquote** | `https://<lang>.wikiquote.org` | `https://en.wikiquote.org` | Quotations compendium | Yes |
| **Wikivoyage** | `https://<lang>.wikivoyage.org` | `https://en.wikivoyage.org` | Worldwide travel guide | Yes |
| **Wikinews** | `https://<lang>.wikinews.org` | `https://en.wikinews.org` | Collaborative news | Yes |
| **Wikispecies** | `https://species.wikimedia.org` | `https://species.wikimedia.org` | Taxonomy & species directory | Yes |
| **Wikifunctions** | `https://www.wikifunctions.org` | `https://www.wikifunctions.org` | Abstract functions catalog | Add User match |
| **Meta-Wiki** | `https://meta.wikimedia.org` | `https://meta.wikimedia.org` | Global Wikimedia coordination | Yes |
| **MediaWiki.org** | `https://www.mediawiki.org` | `mediawiki` | Official MediaWiki & Action API docs | Yes |

---

## 3. Multi-Wiki Hosting Farms (100,000s of Hosted Wikis)

Every individual wiki hosted on these farms runs MediaWiki and exposes its own `api.php` endpoint:

| Wiki Farm | URL Pattern | Example `--site` | Notes | Userscript Pre-Matched |
| :--- | :--- | :--- | :--- | :---: |
| **wiki.gg** | `https://<name>.wiki.gg` | `https://terraria.wiki.gg`, `https://noita.wiki.gg`, `https://ark.wiki.gg` | Independent gaming wikis (Terraria, ARK, Noita, Calamity, etc.) | Yes (`*.wiki.gg`) |
| **Miraheze** | `https://<name>.miraheze.org` | `https://meta.miraheze.org` | Non-profit ad-free MediaWiki farm (thousands of wikis) | Yes (`*.miraheze.org`) |
| **Fandom / Gamepedia** | `https://<name>.fandom.com` | `https://ai-dungeon.fandom.com`, `https://starwars.fandom.com`, `https://memory-alpha.fandom.com` | Massive entertainment & gaming farm (includes AI Dungeon Wiki) | Yes (`*.fandom.com`) |
| **Liquipedia** | `https://liquipedia.net/<game>` | `https://liquipedia.net/dota2`, `https://liquipedia.net/starcraft2` | Esports wikis (pass full subpath URL so `/<game>/api.php` is probed) | Yes (`liquipedia.net`) |
| **ShoutWiki** | `https://<name>.shoutwiki.com` | `https://www.shoutwiki.com` | Free ad-supported MediaWiki farm | Add User match |

---

## 4. Independent Gaming, Lore & Fiction Wikis

| Wiki | URL | `--site` Argument | Userscript Pre-Matched |
| :--- | :--- | :--- | :---: |
| **UESP (Unofficial Elder Scrolls Pages)** | `https://en.uesp.net` | `uesp` | Yes (`*.uesp.net`) |
| **The Coppermind (Cosmere / Brandon Sanderson)** | `https://coppermind.net` | `https://coppermind.net` | Yes (`coppermind.net`) |
| **Bulbapedia (Pokémon)** | `https://bulbapedia.bulbagarden.net` | `https://bulbapedia.bulbagarden.net` | Yes |
| **PCGamingWiki** | `https://www.pcgamingwiki.com` | `https://www.pcgamingwiki.com` | Yes |
| **Minecraft Wiki** | `https://minecraft.wiki` | `https://minecraft.wiki` | Add User match |
| **Old School RuneScape Wiki** | `https://oldschool.runescape.wiki` | `https://oldschool.runescape.wiki` | Add User match |
| **RuneScape Wiki** | `https://runescape.wiki` | `https://runescape.wiki` | Add User match |
| **Guild Wars 2 Wiki** | `https://wiki.guildwars2.com` | `https://wiki.guildwars2.com` | Add User match |
| **Official Team Fortress 2 Wiki** | `https://wiki.teamfortress.com` | `https://wiki.teamfortress.com` | Add User match |
| **Factorio Wiki** | `https://wiki.factorio.com` | `https://wiki.factorio.com` | Add User match |
| **Stardew Valley Wiki** | `https://stardewvalleywiki.com` | `https://stardewvalleywiki.com` | Add User match |
| **Dwarf Fortress Wiki** | `https://dwarffortresswiki.org` | `https://dwarffortresswiki.org` | Add User match |
| **RimWorld Wiki** | `https://rimworldwiki.com` | `https://rimworldwiki.com` | Add User match |
| **Paradox Wikis** *(EU4, Stellaris, HOI4, CK3, Vic3)* | `https://<game>.paradoxwikis.com` | `https://stellaris.paradoxwikis.com` | Add User match |
| **Halopedia** | `https://www.halopedia.org` | `https://www.halopedia.org` | Add User match |
| **Destinypedia** | `https://www.destinypedia.com` | `https://www.destinypedia.com` | Add User match |
| **Super Mario Wiki** | `https://www.mariowiki.com` | `https://www.mariowiki.com` | Add User match |
| **Zelda Wiki** | `https://zeldawiki.wiki` | `https://zeldawiki.wiki` | Add User match |
| **SmashWiki** | `https://www.ssbwiki.com` | `https://www.ssbwiki.com` | Add User match |
| **Nookipedia (Animal Crossing)** | `https://nookipedia.com` | `https://nookipedia.com` | Add User match |
| **WiKirby** | `https://wikirby.com` | `https://wikirby.com` | Add User match |
| **Doom Wiki** | `https://doomwiki.org` | `https://doomwiki.org` | Add User match |
| **The Cutting Room Floor (TCRF)** | `https://tcrf.net` | `https://tcrf.net` | Add User match |
| **StrategyWiki** | `https://strategywiki.org` | `https://strategywiki.org` | Add User match |
| **Tolkien Gateway** | `https://tolkiengateway.net` | `https://tolkiengateway.net` | Add User match |
| **A Wiki of Ice and Fire** | `https://awoiaf.westeros.org` | `https://awoiaf.westeros.org` | Add User match |
| **TARDIS Wiki (Doctor Who)** | `https://tardis.wiki` | `https://tardis.wiki` | Add User match |
| **Warhammer 40k Lexicanum** | `https://wh40k.lexicanum.com` | `https://wh40k.lexicanum.com` | Add User match |
| **Transformers Wiki (TFWiki)** | `https://tfwiki.net` | `https://tfwiki.net` | Add User match |
| **JoJo's Bizarre Encyclopedia** | `https://jojowiki.com` | `https://jojowiki.com` | Add User match |
| **Touhou Wiki** | `https://en.touhouwiki.net` | `https://en.touhouwiki.net` | Add User match |

---

## 5. Linux, Open-Source, Programming & Hardware Wikis

| Wiki | URL | `--site` Argument | Userscript Pre-Matched |
| :--- | :--- | :--- | :---: |
| **ArchWiki** | `https://wiki.archlinux.org` | `https://wiki.archlinux.org` | Yes |
| **Gentoo Wiki** | `https://wiki.gentoo.org` | `https://wiki.gentoo.org` | Add User match |
| **NixOS Wiki** | `https://wiki.nixos.org` | `https://wiki.nixos.org` | Add User match |
| **postmarketOS Wiki** | `https://wiki.postmarketos.org` | `https://wiki.postmarketos.org` | Add User match |
| **Fedora Project Wiki** | `https://fedoraproject.org/wiki` | `https://fedoraproject.org/wiki` | Add User match |
| **KDE UserBase & Community Wiki** | `https://userbase.kde.org`, `https://community.kde.org` | `https://userbase.kde.org` | Add User match |
| **Mozilla Wiki** | `https://wiki.mozilla.org` | `https://wiki.mozilla.org` | Add User match |
| **Proxmox VE Wiki** | `https://pve.proxmox.com/wiki` | `https://pve.proxmox.com/wiki` | Add User match |
| **OSDev Wiki** | `https://wiki.osdev.org` | `https://wiki.osdev.org` | Add User match |
| **OpenStreetMap Wiki** | `https://wiki.openstreetmap.org` | `https://wiki.openstreetmap.org` | Add User match |
| **FreeCAD Wiki** | `https://wiki.freecad.org` | `https://wiki.freecad.org` | Add User match |
| **HaskellWiki** | `https://wiki.haskell.org` | `https://wiki.haskell.org` | Add User match |
| **Rosetta Code** | `https://rosettacode.org` | `https://rosettacode.org` | Add User match |
| **Esolang** | `https://esolangs.org` | `https://esolangs.org` | Add User match |

---

## 6. Science, Mathematics, Music & General Reference Wikis

| Wiki | URL | `--site` Argument | Userscript Pre-Matched |
| :--- | :--- | :--- | :---: |
| **ProofWiki** | `https://proofwiki.org` | `https://proofwiki.org` | Add User match |
| **Encyclopedia of Mathematics** | `https://encyclopediaofmath.org` | `https://encyclopediaofmath.org` | Add User match |
| **Scholarpedia** | `https://www.scholarpedia.org` | `https://www.scholarpedia.org` | Add User match |
| **IMSLP / Petrucci Music Library** | `https://imslp.org` | `https://imslp.org` | Add User match |
| **ChoralWiki (CPDL)** | `https://www.cpdl.org` | `https://www.cpdl.org` | Add User match |
| **Ballotpedia** | `https://ballotpedia.org` | `https://ballotpedia.org` | Add User match |
| **Appropedia** | `https://www.appropedia.org` | `https://www.appropedia.org` | Add User match |
| **OpenWetWare** | `https://openwetware.org` | `https://openwetware.org` | Add User match |
| **RationalWiki** | `https://rationalwiki.org` | `https://rationalwiki.org` | Add User match |
| **Lost Media Wiki** | `https://lostmediawiki.com` | `https://lostmediawiki.com` | Add User match |

---

## 7. Testing Any Wiki & Common Non-MediaWiki Lookalikes

### How to Check If Any Site Works
Run a single read-only `/site` check from the CLI (or inspect `/wiki/Special:Version` in your browser):
```powershell
npx snx --site https://example.org -c "cat -y /site"
```
If it prints `sitename`, `generator: MediaWiki ...`, and `namespaces`, the site is fully compatible with `snx`, `schemanix-mcp`, WebDAV (`snx mount`), and `dist/schemanix-mediawiki.user.js`.

> [!NOTE]
> **Cloudflare / Anti-Bot Gated Wikis:** Some independent gaming wikis put Cloudflare browser challenges in front of `api.php`, which can block headless `npx snx` / `schemanix-mcp` HTTP requests. On those sites, use **`dist/schemanix-mediawiki.user.js`** inside your browser tab (add the domain to **User matches** in Tampermonkey if not pre-matched) — it executes inside the authenticated page session automatically.

### Popular Wiki Sites That Do *Not* Run MediaWiki
These sites look like wikis, but run different software and do **not** expose a MediaWiki `api.php`:
* **SCP Wiki** *(runs Wikidot)*
* **TV Tropes** *(custom engine)*
* **Fextralife** *(custom engine)*
* **Debian Wiki** & **Ubuntu Wiki** *(run MoinMoin)*
* **DokuWiki**, **BookStack**, **Wiki.js**, **Notion**, **GitBook**, and **help.aidungeon.com** *(Latitude's official AI Dungeon Guidebook — use `https://ai-dungeon.fandom.com` for the MediaWiki community wiki)* sites

### External Directories
To discover tens of thousands more public MediaWiki installations:
* **[WikiApiary](https://wikiapiary.com/)** — live registry of public MediaWiki sites, extensions, and API endpoints.
* **[MediaWiki.org — Sites using MediaWiki](https://www.mediawiki.org/wiki/Sites_using_MediaWiki)** — official curated directory.
