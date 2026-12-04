# Planned Public-Knowledge & Archival VFS Drivers

> **Thesis:** Extend Schemanix's zero-auth public-knowledge stack (alongside [`@schemanix/driver-mediawiki`](../MANUAL-MEDIAWIKI.md) for Wikipedia, Wikidata, and MediaWiki) so human researchers, desktop shells, WebDAV mounts, and `@schemanix/mcp` AI agents can browse scholarly preprints, digital libraries, historical web captures, and national archives with standard Unix pipelines — reducing token usage by **90%–99%** compared to full PDF, OCR, or raw HTML dumps.

---

## Governance & Prioritization

All planned drivers follow two rules:
1. **Strict Golden Rules Compliance ([`GOLDEN_RULES.md`](../GOLDEN_RULES.md)):** Schema drivers live cleanly in `drivers/<name>/` (Rule 1), avoid Node-exclusive imports (Rule 4 — portable across Node CLI, MCP, WebDAV, Workers, and Tampermonkey), send polite `User-Agent` headers, and enforce LRU inode caching, `AbortSignal` support, and conservative token-bucket throttling matching each archive's API etiquette (Rule 6).
2. **Demand-Driven Implementation:** As a solo-maintained open-source project, implementation order is guided by community `👍` upvotes in **[GitHub Discussions → Ideas](https://github.com/viosca/schemanix/discussions/categories/ideas)** and issue sponsorships.

---

## Summary Comparison

| Package (`drivers/<name>`) | Target Source | Auth Required | Primary Token-Saving Mechanism | Key Workflows |
| --- | --- | :---: | :--- | :--- |
| **`@schemanix/driver-arxiv`** | **arXiv** (`export.arxiv.org`, `ar5iv`) | None *(read)* | Section-level VFS slicing instead of multi-megabyte PDFs | Paper outline, `grep` across Methods, `diff` v1 vs. v2 abstracts |
| **`@schemanix/driver-archive`** | **Internet Archive** (`archive.org`) | None *(read)* | Lazy per-page OCR slices (`_hocr_pageindex`) instead of full book dumps | Targeted historical book/manual lookups, metadata & collection queries |
| **`@schemanix/driver-wayback`** | **Wayback Machine** (`web.archive.org`) | None *(read)* | CDX digest deduplication + cleaned `text` vs. raw HTML | `diff -u` across historical website snapshots by timestamp |
| **`@schemanix/driver-loc`** | **Library of Congress** (`loc.gov`) | None *(read)* | `?fo=json` bibliographic nodes + IIIF/per-page OCR text | Chronicling America newspaper search, structured citations, primary sources |
| **`@schemanix/driver-public-media`** | **Public Radio & TV** (AAPB, IA TV News, PBS/NPR/PRX) | None *(catalog)* / Optional `AAPB_TOKEN` | Time-sliced transcript segments (`00m-05m`) instead of 60-minute audio/video or huge VTT dumps | Historical broadcast discovery, quote `grep`, station/series lookups |

---

## 1. `@schemanix/driver-arxiv` — arXiv Scholarly Preprints

### Backend APIs & Etiquette
* **Query & Metadata:** arXiv Atom Query API (`https://export.arxiv.org/api/query`), token-bucket throttled strictly to ≤ 1 request per 3 seconds with a descriptive `User-Agent` per [arXiv API Terms of Use](https://info.arxiv.org/help/api/tou.html).
* **Structured Section Text:** `ar5iv` HTML5 / TeX section extraction so agents never have to base64-decode or OCR a 40-page PDF just to read *Methodology* or *Related Work*.

### Proposed Virtual Filesystem Layout
```text
/
├── papers/
│   └── <arXivId>/                   # e.g. 1706.03762 (j:ro metadata node)
│       ├── abstract                 # Plain-text abstract
│       ├── bibtex                   # Ready-to-paste BibTeX entry
│       ├── sections/                # Lazy per-section reading (like Wikipedia)
│       │   ├── 00 Abstract
│       │   ├── 01 Introduction
│       │   ├── 02 Background
│       │   └── ...
│       └── versions/                # Revision snapshots (v1/, v2/, ...)
├── categories/                      # e.g. cs.AI/, cs.CL/, math.CO/, quant-ph/
└── search/                          # Live Atom query results (ti:, au:, abs:, cat:)
```

### Example Workflows
```bash
# Inspect metadata as TOON or BibTeX:
cat -t /papers/1706.03762
cat /papers/1706.03762/bibtex

# Read only the Architecture section without downloading PDF figures:
ls -1N /papers/1706.03762/sections
cat '/papers/1706.03762/sections/03 Model Architecture' | grep -i attention

# Compare abstract changes across preprint revisions:
diff -u /papers/2401.00001/versions/v1/abstract /papers/2401.00001/versions/v2/abstract
```

---

## 2. `@schemanix/driver-archive` — Internet Archive Digital Library

### Backend APIs & Etiquette
* **Discovery & Item Metadata:** Internet Archive Metadata API (`https://archive.org/metadata/<identifier>`) and Advanced Search / Scrape API (`https://archive.org/advancedsearch.php`), backed by aggressive LRU caching on immutable archival metadata.
* **Lazy Page Access:** Uses `_hocr_pageindex.json.gz` + HTTP `Range` requests (or segmented `_djvu.txt` streams) so reading page 142 of an out-of-print 500-page engineering manual fetches kilobytes instead of hundreds of megabytes.

### Proposed Virtual Filesystem Layout
```text
/
├── items/
│   └── <identifier>/                # j:ro item metadata (title, creator, date, licenseurl)
│       ├── description              # Plain-text description
│       ├── files/                   # Constituent files with sizes, formats & checksums
│       └── pages/                   # Lazy OCR text per page (0001, 0002, ...)
├── collections/                     # Virtual browse dirs (bitsavers, texts, opensource, ...)
└── search/                          # Metadata search (creator:, subject:, mediatype:, year:)
```

### Example Workflows
```bash
# Search historical manuals cleanly as a compact table:
json -t '.[] | {identifier, title, year}' /search/mediatype:texts+unix+1979

# Inspect files and jump straight to page 42 OCR without downloading a 200 MB PDF:
ls -lH /items/<identifier>/files
cat /items/<identifier>/pages/0042 | grep -i pipeline
```

---

## 3. `@schemanix/driver-wayback` — Wayback Machine Temporal Web VFS

### Backend APIs & Etiquette
* **Snapshot Indexing:** Wayback CDX Server API (`https://web.archive.org/cdx/search/cdx?output=json`) with `collapse=digest` / `statuscode:200` filtering to skip identical consecutive crawls and error pages.
* **Capture Retrieval:** Memento idempotent capture endpoints (`https://web.archive.org/web/<timestamp>id_/<url>`), strictly rate-limited and LRU cached (historical captures are immutable!).

### Proposed Virtual Filesystem Layout ("Time as a Directory")
```text
/
└── sites/
    └── <domain>/
        └── <normalized-path>/
            ├── snapshots/
            │   ├── earliest -> 20140312T081500Z
            │   ├── latest   -> 20261130T192210Z
            │   ├── 20140312T081500Z/
            │   │   ├── meta         # j:ro (status, mime, sha1 digest, capture timestamp)
            │   │   ├── text         # Extracted clean readable text / markdown
            │   │   └── raw          # Original captured HTML/payload
            │   └── 20261130T192210Z/
            └── digest-index         # Deduplicated timeline of unique content revisions
```

### Example Workflows
```bash
# List unique historical snapshots of a documentation page (deduplicated by content digest):
ls -1 /sites/example.com/docs/api/snapshots

# Diff ten years of historical changes in one POSIX command:
diff -u /sites/example.com/docs/api/snapshots/earliest/text /sites/example.com/docs/api/snapshots/latest/text
```

---

## 4. `@schemanix/driver-loc` — Library of Congress Digital Collections

### Backend APIs & Etiquette
* **Bibliographic & Newspaper APIs:** Library of Congress JSON API (`https://www.loc.gov/.../?fo=json`) across collections, items, and *Chronicling America* historic newspapers, respecting `loc.gov` crawl/burst thresholds via token-bucket pacing.
* **Primary Source Text:** Structured IIIF Presentation manifests + lazy per-page OCR text retrieval without triggering multi-megabyte archival TIFF image downloads.

### Proposed Virtual Filesystem Layout
```text
/
├── collections/                     # chronicling-america/, manuscripts/, maps/, photographs/
├── items/
│   └── <locItemId>/                 # j:ro bibliographic metadata, subjects, dates, rights
│       ├── citation                 # Structured bibliographic citation
│       └── pages/                   # Lazy per-page OCR text & IIIF canvas metadata
└── search/                          # Faceted JSON queries across LoC & Chronicling America
```

### Example Workflows
```bash
# Search Chronicling America for historical coverage and project compact citations:
json -t '.[].{id, title, date}' /search/chronicling-america/transcontinental+railroad

# Read OCR text for a single newspaper page and copy formatted citation into /local staging:
cat /items/<locItemId>/pages/0001 | grep -i telegraph
cp /items/<locItemId>/citation /local/research/sources/
```

---

## 5. `@schemanix/driver-public-media` — Public Radio & Public Television Archives & Transcripts

### Backend APIs & Etiquette
* **American Archive of Public Broadcasting (AAPB — Library of Congress & GBH, `americanarchive.org`):** Public JSON / PBCore catalog & metadata search spanning historic US public radio and television broadcasts back to the 1940s, plus optional Transcripts Research Access (`AAPB_TOKEN`) for full time-aligned transcripts.
* **Internet Archive TV News & Public Radio Collections (`archive.org`):** Time-indexed closed-caption (`SRT`/JSON) broadcast transcripts.
* **Public Program & Transcript Feeds (PBS / NPR / PRX / APM / local stations):** Series/episode catalogs, chapter markers, and public episode transcripts retrieved without downloading 60-minute audio or video files.

### Proposed Virtual Filesystem Layout (`drivers/public-media`)
```text
/
├── programs/
│   └── <series-slug>/
│       └── episodes/
│           └── <date-or-id>/        # j:ro PBCore/episode metadata (station, airDate, guests, duration, mediaType)
│               ├── summary          # Episode synopsis, credits & broadcast date
│               ├── transcript       # Full transcript when needed
│               └── segments/        # Time-sliced 5-minute windows (00m-05m, 05m-10m, ...)
├── stations/                        # Station callsigns (wgbh/, wnyc/, kqed/, ...)
├── aapb/                            # Direct GUID resolution (cpb-aacip-...)
└── search/                          # Program, topic & broadcast transcript queries
```

### Example Workflows
```bash
# Search public media episodes cleanly as a compact TOON table:
json -t '.[].{id, series, airDate, station, duration}' /search/watergate+hearings

# Grep across a 60-minute broadcast transcript and read only the matching 5-minute segment (~400 tokens vs. 15,000+):
grep -in "architecture" /programs/fresh-air/episodes/2024-06-12/segments/*
cat /programs/fresh-air/episodes/2024-06-12/segments/15m-20m
```

---

## Related Reading

* [`MANUAL-MEDIAWIKI.md`](../MANUAL-MEDIAWIKI.md) — Current reference architecture for zero-auth public-knowledge drivers (`wikipedia`, `wikidata`, MediaWiki)
* [`MANUAL-MCP.md`](../MANUAL-MCP.md) — Exposing VFS drivers to AI agents over MCP
* [`PLANNING.md`](../PLANNING.md) — Completed Phase 0–6 implementation milestones
