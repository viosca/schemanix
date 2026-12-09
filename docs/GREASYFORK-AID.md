# Schemanix Terminal for AI Dungeon — Greasy Fork Additional Info

![Schemanix Hero Banner](https://raw.githubusercontent.com/viosca/schemanix/main/assets/schemanix-banner.jpg)

A lazy-loaded, scoped **Xterm.js** POSIX & JSON-tree virtual filesystem shell running inside AI Dungeon over its GraphQL API. Works standalone or paired with **AID-QoL-Tool** (`__AID_QOL_BRIDGE__`).

### How to Open
* **Hotkey:** Press **`Alt+Ctrl+\``** on any AI Dungeon page.
* **Tampermonkey Menu:** Extension icon → **Toggle Schemanix Terminal**.
* **Via AID-QoL-Tool:** **`🛠️` Settings → Dev Bridge → Toggle Schemanix Terminal**.

### Quick Start
```sh
ls /
cd /adventures
ls -l
cd <adventure>/cards
cat <card>.yaml
help
```

### Highlights
* **Filesystem Mapping:** Browse and edit `/adventures`, `/scenarios`, Story Cards (`.yaml`), Plot Essentials, Author's Note, AI Instructions, Story History, and Scenario Scripts (`sharedLibrary`, `onInput`, `onModelContext`, `onOutput`).
* **POSIX Builtins & Pipes:** `ls`, `cd`, `cat`, `grep`, `find`, `cp`, `mv`, `rm`, `mkdir`, `echo`, pipes (`|`), and redirection (`>`).
* **Safe by Default:** Scenario edits target drafts (`viewPublished: false`) without auto-publishing, and bulk mutations are rate-limited.

* **Draggable & 8-Way Resizable:** Resize the terminal modal from any corner or edge with tight corners and corner hover highlights.

### Links
* **Source & Docs:** https://github.com/viosca/schemanix
* **AI Dungeon Manual:** https://github.com/viosca/schemanix/blob/main/MANUAL-AID.md
