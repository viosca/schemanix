# Changelog

All notable changes to Schemanix are documented in this file.

## [0.6.6] - 2026-12-21

### Added
* **Shell byte-slicing & match-only `grep -o`** (`@schemanix/shell`):
  * Added `head -c <N>` and `tail -c <N|+N>` byte-level slicing in `live-tools.ts` for single-line/minified files exceeding line output caps.
  * Added `cat --offset <N> --bytes <N>` slice support and `grep -o` (`--only-matching`) in `builtins.ts`.
* **`scripts/` symlink lane** (`@schemanix/driver-aid`):
  * Exposed `/home/<user>/scripts/` as symlinks into `../scenarios/<dirName>` in `AidDriver`.

## [0.6.5] - 2026-12-10

### Added
* **`/users` alias & `mkdir` autofs pinning** (`@schemanix/driver-mediawiki`):
  * Added `/users` at the root alongside `/home` (both resolve the same contributor directory tree with case-insensitive deduplication).
  * Enabled anonymous `mkdir` pinning on `/pages/<Title>`, `/categories/<Cat>`, `/users/<Username>`, and `/home/<Username>` (validating existence first and returning `ENOENT` if missing).
  * Added `extraPages`, `extraCategories`, and `extraUsers` options; pinning a `#REDIRECT` page pins both the redirect symlink in `/pages` and its canonical target page.
  * Automatically seeds mainspace (`ns === 0`) watchlist entries on `readdir("/pages")` when authenticated.
* **CLI/WebDAV env vars & documentation** (`@schemanix/cli`, [MANUAL-MEDIAWIKI.md](./MANUAL-MEDIAWIKI.md)):
  * Wired `SNX_MW_CACHE_TTL_MS` (falling back to `SNX_CACHE_TTL_MS`), `SNX_MW_PAGES`, `SNX_MW_CATEGORIES`, and `SNX_MW_USERS` into `MediaWikiDriver`.
  * Documented WebDAV pinning and `SNX_MW_*` configuration in [MANUAL-MEDIAWIKI.md](./MANUAL-MEDIAWIKI.md).

## [0.6.4] - 2026-12-10

### Added
* **`~/images/` Option A layout & per-view `files/` + `meta/`** (`@schemanix/driver-aid`):
  * Clean top-level `~/images/` split into `collections/`, `facets`, `favorites/`, `files/`, `generated/`, `meta/`, and `uploaded/`.
  * Collision-safe binary filenames in `files/`, metadata/scalar folders in `meta/<Title>/`, and symlinked `files/` + `meta/` pairs inside each category and collection view.
* **Explorer `folder.jpg` thumbnails & gated Shield** (`@schemanix/driver-aid`, `@schemanix/cli`):
  * Added read-only `folder.jpg` binary covers on `~/images/meta/<Title>/`, `scenarios/<Title>/`, and `adventures/<Title>/` (using `SearchMyContent.image` fast path and `lstat`-only shallow traversal to avoid per-item detail GraphQL calls).
  * Updated WebDAV Explorer Shield (`shield.ts` / `projection.ts`) to allow `folder.jpg` only when explicitly exposed, while keeping non-cover folders and unconditional OS probes (`desktop.ini`, `Thumbs.db`, etc.) blocked.
* **Configurable CDN disk cache & `rclone` options** (`@schemanix/cli`):
  * Added `DiskCachedHttpTransport` (`SNX_IMAGE_CACHE=off|meta|full`, `SNX_IMAGE_CACHE_DIR`, `SNX_IMAGE_CACHE_TTL_MS`, `SNX_IMAGE_CACHE_NEGATIVE_TTL_MS`) and `SNX_AID_CACHE_TTL_MS` / `SNX_AID_CACHE_MAX_ENTRIES`.
  * Wired `SNX_RCLONE_CACHE_MODE` and `SNX_RCLONE_DIR_CACHE_TIME` into `snx mount`.
* **`/home/` creator discovery & content rating filters** (`aid-connector@0.2.3`, `@schemanix/driver-aid`):
  * Auto-populates `/home/` from `user.followingUsernames`, `user.followers`, and optional `SNX_AID_CREATORS`, plus `mkdir /home/<username>` pinning.
  * Applies the user's AI Dungeon `user.settings` content ratings automatically (with `SNX_AID_CONTENT_RATINGS` / `AID_CONTENT_RATINGS` override) in creator catalogs and search lanes.
* **Documentation:** Added [DEBUGGING-WEBDAV.md](./DEBUGGING-WEBDAV.md) (`mitmweb` + Chrome DevTools inspection guide), Desktop Explorer shortcut instructions in [MANUAL-AID.md](./MANUAL-AID.md), and [RELEASING.md](./RELEASING.md).

### Fixed
* Resolved real CDN `HEAD` byte lengths for WebDAV binary `file.jpg` / `files/` entries when `imageLibrary` returns `bytes: null`.
* Unified `InodeCache` RAM keys by resolved URL across `~/images/` and scenario/adventure `folder.jpg` covers, and cached `dirMap` per `listLibrary` snapshot.

## [0.6.3] - 2026-12-08

### Added
* `~/images/<name>` binary uploads, `scenarios|adventures/<Title>/image` uploads, and `act/see` + `getImage` regeneration (`aid-connector@0.2.2`).
* 8-way edge/corner modal resizing in `@schemanix/web`.
