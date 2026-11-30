// ==UserScript==
// @name         Schemanix Terminal for Wikipedia & MediaWiki (Local Dev)
// @version      0.6.1-dev
// @description  Local-dev Tampermonkey loader that pulls dist/schemanix-mediawiki.user.js directly from your local git checkout via file://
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
// @require      file:///C:/git/schemanix/dist/schemanix-mediawiki.user.js
// @license      MIT
// @run-at       document-idle
// ==/UserScript==

// Setup for local development:
// 1. Run `npm install` and `npm run build` (or `npm run build -w @schemanix/web`) in your checkout (or `git pull` to use the prebuilt git-tracked `dist/`).
// 2. Enable "Allow access to file URLs" and "Allow User Scripts" in Tampermonkey's browser extension Details.
// 3. Update the `@require` path above if your repository is cloned somewhere other than C:/git/schemanix.
// 4. Disable any non-dev "Schemanix Terminal for Wikipedia & MediaWiki" script in Tampermonkey to avoid duplicate registration.
