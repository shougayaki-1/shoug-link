# SL-012 — bounded current-page export (local candidate)

Partial #12: the already authorized admin list now offers CSV and JSON for the **currently displayed page only**, with an explicit count. No fetch, pagination crawl, upload, write, new API, persistent app cache, data migration, or deployment is performed by exporting. The result is an in-browser snapshot, not a fresh server authorization or a global backup. A new query, refresh/creation generation, page or list provider invalidates the prior snapshot immediately; a denied, failed, empty or loading list offers no export.

The file projects title, description, short URL, full destination URL, stored link status, favorite setting and configured UTC start/end. It does not export ETag, internal ID, cursor, audit or future arbitrary properties. The client already receives those user-facing values from the admitted list. The UI warns that the full destination may contain query or fragment information. CSV quotes every cell, escapes embedded quote/line-break boundaries, and prefixes spreadsheet-formula candidates (including leading whitespace, controls and full-width leaders); UTF-8 BOM supports Japanese text. JSON retains original text and distinguishes missing/null settings from explicit false where the list contract supports them. Neither file represents derived live redirect state, consumed limits, reservations, history or restoration evidence. CSV is a spreadsheet-oriented view; JSON is the lossless representation of this projection, not a complete import format.

## Evidence

- Locked offline dependencies; no new dependency or package-lock changes.
- Unit: admin-web 9/9 including 3 export tests (fixed projection, Japanese/quotes/multiline, formula candidates, exact JSON).
- Admin-contract build, admin-web typecheck and Vite build succeeded. Existing dependency directives/chunk-size warnings remain.
- Isolated synthetic Chromium fixture, widths 1280 and 320: actual CSV/JSON downloads; first/next page isolation; query pending, deny and empty-list export absence; no app storage or remote requests; 48px export button and no horizontal overflow. No real Access, D1, Safari/iPhone hardware, public deployment or production data used.

Remaining #12: selected/all results export with independent server scope and safe bounds, import preview/duplicates/commit/idempotency, CSV/JSON/text import and bulk edits with partial results/retry. Do not claim a full release or enable live publication.
