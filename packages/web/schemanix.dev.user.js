// ==UserScript==
// @name         Schemanix Terminal for AI Dungeon (Local Dev)
// @version      0.6.0-dev
// @description  Local-dev Tampermonkey loader that pulls packages/web/dist/schemanix.user.js directly from your local git checkout via file://
// @author       Randy Viosca
// @match        https://aidungeon.com/*
// @match        https://*.aidungeon.com/*
// @grant        unsafeWindow
// @grant        GM_registerMenuCommand
// @require      file:///C:/git/schemanix/packages/web/dist/schemanix.user.js
// @license      MIT
// @run-at       document-idle
// ==/UserScript==

// Setup for local development:
// 1. Run `npm install` and `npm run build` (or `npm run build -w @schemanix/web`) in your checkout.
// 2. Enable "Allow access to file URLs" and "Allow User Scripts" in Tampermonkey's browser extension Details.
// 3. Update the `@require` path above if your repository is cloned somewhere other than C:/git/schemanix.
// 4. Disable any non-dev "Schemanix Terminal for AI Dungeon" script in Tampermonkey to avoid duplicate registration.
