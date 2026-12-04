import { defineConfig } from "tsup";

const AID_USERSCRIPT_BANNER = `// ==UserScript==
// @name         Schemanix Terminal for AI Dungeon
// @version      0.6.2
// @description  Lazy-loaded scoped Xterm.js POSIX & JSON-tree virtual filesystem shell over AI Dungeon (companion to AID-QoL-Tool or standalone).
// @author       Randy Viosca
// @match        https://aidungeon.com/*
// @match        https://*.aidungeon.com/*
// @grant        unsafeWindow
// @grant        GM_registerMenuCommand
// @license      MIT
// @namespace    https://github.com/viosca/schemanix
// @downloadURL  https://github.com/viosca/schemanix/raw/main/dist/schemanix-aid.user.js
// @updateURL    https://github.com/viosca/schemanix/raw/main/dist/schemanix-aid.user.js
// @run-at       document-idle
// ==/UserScript==
`;

const MEDIAWIKI_USERSCRIPT_BANNER = `// ==UserScript==
// @name         Schemanix Terminal for Wikipedia & MediaWiki
// @version      0.6.2
// @description  Lazy-loaded scoped Xterm.js POSIX & JSON-tree virtual filesystem shell over Wikipedia and MediaWiki sites.
// @author       Randy Viosca
// @match        https://*.wikipedia.org/*
// @match        https://*.wiktionary.org/*
// @match        https://*.wikisource.org/*
// @match        https://*.wikibooks.org/*
// @match        https://*.wikiversity.org/*
// @match        https://*.wikiquote.org/*
// @match        https://*.wikivoyage.org/*
// @match        https://*.wikinews.org/*
// @match        https://*.wikidata.org/*
// @match        https://*.wikimedia.org/*
// @match        https://*.mediawiki.org/*
// @match        https://*.uesp.net/*
// @match        https://*.wiki.gg/*
// @match        https://*.miraheze.org/*
// @match        https://*.fandom.com/*
// @match        https://bulbapedia.bulbagarden.net/*
// @match        https://coppermind.net/*
// @match        https://liquipedia.net/*
// @match        https://www.pcgamingwiki.com/*
// @match        https://wiki.archlinux.org/*
// @grant        unsafeWindow
// @grant        GM_registerMenuCommand
// @license      MIT
// @namespace    https://github.com/viosca/schemanix
// @downloadURL  https://github.com/viosca/schemanix/raw/main/dist/schemanix-mediawiki.user.js
// @updateURL    https://github.com/viosca/schemanix/raw/main/dist/schemanix-mediawiki.user.js
// @run-at       document-idle
// ==/UserScript==
`;

export default defineConfig([
  {
    entry: {
      index: "src/index.ts",
      "aid-bridge": "src/aid-bridge.ts",
      "mediawiki-bridge": "src/mediawiki-bridge.ts"
    },
    format: ["esm"],
    dts: {
      compilerOptions: {
        composite: false,
        incremental: false
      }
    },
    clean: false
  },
  {
    entry: ["src/index.ts"],
    format: ["iife"],
    globalName: "SchemanixWeb",
    platform: "browser",
    noExternal: [/.*/],
    clean: false
  },
  {
    entry: {
      "schemanix-aid": "src/userscript-aid.ts"
    },
    format: ["iife"],
    platform: "browser",
    noExternal: [/.*/],
    clean: false,
    outExtension: () => ({ js: ".user.js" }),
    banner: {
      js: AID_USERSCRIPT_BANNER
    }
  },
  {
    entry: {
      "schemanix-mediawiki": "src/userscript-mediawiki.ts"
    },
    format: ["iife"],
    platform: "browser",
    noExternal: [/.*/],
    clean: false,
    outExtension: () => ({ js: ".user.js" }),
    banner: {
      js: MEDIAWIKI_USERSCRIPT_BANNER
    }
  }
]);
