# Debugging & Inspecting Schemanix WebDAV Traffic

When troubleshooting Windows Explorer responsiveness, `folder.jpg` thumbnails, or disk cache hit/miss behavior, there are **two separate HTTP legs**:

```text
Windows Explorer ─► WinFsp (S:\) ─► rclone ──[Leg 1: Local WebDAV]──► Schemanix CLI ──[Leg 2: Outbound API/CDN]──► AI Dungeon / CDN
                                                  (mitmweb)          ▲                  (Chrome DevTools)
                                                                     │
                                                          DiskCachedHttpTransport
                                                     (~/.config/schemanix/cache/images)
```

* **Leg 1 (`rclone` ↔ Schemanix WebDAV):** Local `PROPFIND`, `HEAD`, and `GET` (including `Range:` slice reads) on `127.0.0.1`. Inspect with **`mitmweb` (`mitmproxy`)**.
* **Leg 2 (Schemanix → AI Dungeon / CDN):** Outbound `fetch()` calls to `api.aidungeon.com/graphql` and `images.aidungeon.com`. Inspect with **Chrome DevTools (`node --inspect --experimental-network-inspection`)**.

> [!TIP]
> `DiskCachedHttpTransport` intercepts cached `HEAD` and `GET` requests *before* `fetch()` runs. If you see local WebDAV traffic in `mitmweb` while Chrome DevTools' Node **Network** tab stays empty, Schemanix is serving everything from local disk with zero AI Dungeon network hits.

---

## 1. Outbound AID & CDN Traffic (Chrome DevTools)

Node.js v22+ includes built-in Network tab inspection for `fetch()`.

1. Stop any running `snx mount` / `snx serve` instance, then start Schemanix with the inspector enabled:
   ```powershell
   node --inspect --experimental-network-inspection C:\git\schemanix\packages\cli\dist\bin.js serve -p 8765
   ```
   *(You can also pass `mount S:` instead of `serve -p 8765` if you don't need `mitmweb` in the middle.)*
2. Open a new Chrome tab and go to **`chrome://inspect`** (or **`edge://inspect`** in Edge).
3. Under **Remote Target**, find the `C:\git\schemanix\packages\cli\dist\bin.js` Node target and click **`inspect`**.
   * *Note:* Make sure you click **inspect** on the Node target (title bar starts with `DevTools - Node.js: ...`) rather than pressing `F12` inside a regular browser tab.
4. Switch to the **Network** tab and ensure **`All`** is selected.
   * Only `fetch()` calls made **after** DevTools attaches are recorded. Wait `30s` (default `SNX_AID_CACHE_TTL_MS`) or open an unvisited directory (`~/scenarios`) if you want to verify live GraphQL traffic appears.

---

## 2. Local `rclone` ↔ WebDAV Traffic (`mitmweb`)

Because `rclone` talks to Schemanix over loopback HTTP (`127.0.0.1`), placing `mitmweb` between them gives you a browser waterfall of every `PROPFIND`, `HEAD`, `GET`, and `404` probe.

### Install & Configure `mitmweb`
1. Install mitmproxy (once):
   ```powershell
   winget install mitmproxy.mitmproxy
   ```
2. Launch `mitmweb` (opens the web UI at `http://127.0.0.1:8081`):
   ```powershell
   mitmweb
   ```
3. On the **Capture** tab (`http://127.0.0.1:8081/#/capture`):
   * **Uncheck `Local Applications` (`explorer.exe`):** Explorer talks to WinFsp (`S:\`), not HTTP directly. Leaving `explorer.exe` checked adds unrelated Windows/TLS noise.
   * **Enable `Reverse Proxy`:** Forward **`http`** traffic to **`127.0.0.1:8765`** (listens on `*:8080`).

### Run `snx serve` + `rclone` Through Port `8080`
Make sure `S:` and port `8765` are free, then use two terminals:

1. **Terminal 1** — Start Schemanix WebDAV on `8765` (with Node DevTools attached if inspecting both legs):
   ```powershell
   node --inspect --experimental-network-inspection C:\git\schemanix\packages\cli\dist\bin.js serve -p 8765
   ```
2. **Terminal 2** — Mount `S:` via `rclone` pointing at `mitmweb` (`8080`):
   ```powershell
   rclone mount :webdav: S: --webdav-url http://127.0.0.1:8080 --webdav-vendor other --vfs-cache-mode full --volname Schemanix-AID --dir-cache-time 60s
   ```
   *(Adjust `--vfs-cache-mode` and `--dir-cache-time` to match what you want to test; standalone `rclone` does not read `~/.config/schemanix/.env`.)*
3. Click **Flow List** in `mitmweb` (`http://127.0.0.1:8081`) and browse `S:\` in File Explorer.

---

## 3. Reading the Results

* **Healthy disk cache (`SNX_IMAGE_CACHE=full` or `meta` + `SNX_RCLONE_CACHE_MODE=full`):**
  * `mitmweb` shows `GET .../folder.jpg` (`200`) returning in a few milliseconds (`~5–20 ms`), while Node DevTools stays empty for those URLs.
* **Explorer switching between views (e.g. `images/files/` → `images/generated/files/`):**
  * Windows Explorer keys `%LocalAppData%\Microsoft\Windows\Explorer\thumbcache_*.db` by **full path**, so entering a symlink view for the first time causes Explorer to read and decode the files again locally to build thumbnails for that path.
* **Chunked `Range:` requests (`Range: bytes=...`):**
  * When `rclone` uses `--vfs-cache-mode writes`, it reads larger images in `32 KB` `Range:` `GET` slices over WebDAV. Switching `SNX_RCLONE_CACHE_MODE=full` (with `SNX_IMAGE_CACHE=meta` to avoid storing two full byte caches on disk) lets `rclone` buffer complete files locally.
* **Frequent `PROPFIND` repeats:**
  * Increasing `SNX_RCLONE_DIR_CACHE_TIME` (e.g. `5s` → `60s`) reduces how often `rclone` re-lists directories while Explorer is decoding thumbnails.
