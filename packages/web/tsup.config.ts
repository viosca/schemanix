import { defineConfig } from "tsup";

const USERSCRIPT_BANNER = `// ==UserScript==
// @name         Schemanix Terminal for AI Dungeon
// @version      0.6.0
// @description  Lazy-loaded scoped Xterm.js POSIX & JSON-tree virtual filesystem shell over AI Dungeon (companion to AID-QoL-Tool or standalone).
// @author       Randy Viosca
// @match        https://aidungeon.com/*
// @match        https://*.aidungeon.com/*
// @grant        unsafeWindow
// @grant        GM_registerMenuCommand
// @license      MIT
// @namespace    https://github.com/viosca/schemanix
// @downloadURL  https://github.com/viosca/schemanix/raw/main/dist/schemanix.user.js
// @updateURL    https://github.com/viosca/schemanix/raw/main/dist/schemanix.user.js
// @run-at       document-idle
// ==/UserScript==
`;

export default defineConfig([
  {
    entry: ["src/index.ts"],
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
      schemanix: "src/userscript.ts"
    },
    format: ["iife"],
    platform: "browser",
    noExternal: [/.*/],
    clean: false,
    outExtension: () => ({ js: ".user.js" }),
    banner: {
      js: USERSCRIPT_BANNER
    }
  }
]);
