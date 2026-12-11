# Release Checklist

Run through these steps before pushing a release commit to `main` and tagging.

## 1. Submodule & Dependencies
* [ ] If `aid-connector` changed, bump/commit/push `viosca/aid-connector` and run `npm publish` inside `aid-connector` first.
* [ ] Update `submodules/aid-connector` in `schemanix` to the pushed `aid-connector` commit (`git -C submodules/aid-connector pull origin main`).
* [ ] Bump `"aid-connector"` dependency ranges in `drivers/aid/package.json` and `packages/cli/package.json` if a new version was published.

## 2. Version Bumps & Docs
* [ ] Bump version in root `package.json` and all workspace `package.json` files (`packages/*`, `drivers/*`, and internal `@schemanix/*` dependency ranges).
* [ ] Update `CLI_VERSION` in `packages/cli/src/index.ts`.
* [ ] Update version references in `server.json`, `packages/mcp/src/server.ts`, `packages/mcp/test/mcp.test.ts`, `packages/web/src/index.ts`, `packages/web/tsup.config.ts`, `packages/web/test/web.test.ts`, and `scripts/benchmark-tokens.mjs`.
* [ ] Update the version badge in `README.md`.
* [ ] Add a release entry to `CHANGELOG.md` summarizing user-facing changes and bug fixes.

## 3. Typecheck, Build & Verification
* [ ] Run `npm run typecheck` (`tsc -b --force`).
* [ ] Run `npm run build` (ensures all `dist/` bundles and `dist/schemanix-aid.user.js` / `dist/schemanix-mediawiki.user.js` are up to date).
* [ ] Run `npm test` (`vitest run`) and confirm 100% pass.

## 4. Commit, Tag, Push & Publish
* [ ] Stage all release files (`git add -A`) and commit on `main`.
* [ ] Create annotated or lightweight tag (`git tag vX.Y.Z`).
* [ ] Push `main` and the release tag (`git push origin main; git push origin vX.Y.Z`).
* [ ] Publish all workspace packages from repo root in dependency order:
  ```powershell
  npm publish -w @schemanix/core -w @schemanix/shell -w @schemanix/driver-aid -w @schemanix/driver-mediawiki -w @schemanix/cli -w @schemanix/mcp -w @schemanix/web -w schemanix --access public
  ```
* [ ] Create the GitHub Release (`gh release create vX.Y.Z --notes-from-tag` or summary from `CHANGELOG.md`).
* [ ] Confirm GitHub Actions workflows (`Auto-Sync and Build Distribution Files`, `Publish to Official MCP Registry`) and GreasyFork webhook complete cleanly.
