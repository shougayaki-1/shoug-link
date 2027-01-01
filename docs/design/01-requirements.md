# 01 Requirements & user scenarios
Status: approved baseline, updated through Phase 08. FR-01–16 are in scope across releases, not all required for v0.1.

## Purpose
Single-owner high-function link management. Public redirects require no login by default. Admin/API/MCP are authenticated and data private. Public MIT source, free-first. Daily URL shortening should be paste + create, copy in one action. Advanced settings progressively disclosed. Owner should not manage routine development, CI or releases.

| ID | Behavior and edge cases | Issue |
|---|---|---|
| FR-01 | Auto 6 lowercase alphanumeric chars, cryptographically secure unbiased random; custom ASCII letters/digits/hyphen/underscore normalized lowercase; reserve service routes. Collision retry with unique DB constraint. Title manual/metadata, notes, favorite, duplicate. Default 302, no-store; destination editable. Pause, logical deletion, trash restoration. Never reassign a previously reserved URL to another link. | #4–7, #10 |
| FR-02 | Successful redirect event counts, time/link/alias/rule/destination revision, country/region, OS/browser/device, referrer domain. Approximate human/bot/unique values labeled; no long-lived tracking. Daily pseudonymous ID; no raw IP/UA/full referrer/query. Daily/hourly/weekly/monthly/year/custom display as available, recent detail ~3 months, long-term aggregates. Daily unique sums not monthly unique. No analytics failure blocks ordinary redirect. | #13 |
| FR-03 | Encode short URL, not destination; PNG/SVG 256–2048px initial choices, colors/background/logo/margin/error correction, optional URL label, presets. Verify actual scan after decoration. QR attribution only via explicit dedicated alias. | #14, #16 |
| FR-04 | One folder per link, nested folder tree, multiple tags, favorites, search title/slug/destination/note/tag, filters/sort/bulk move. Prevent folder cycles and duplicate names within a parent including root. | #9, #12 |
| FR-05 | Default unlimited; optional start/end, max count, pause, one-use, fallback where compatible. Count granted redirects, even if network disconnects; HEAD/auth failure/expired not counted. One-use requires explicit confirmation. Strict atomic limit; unknown status fails closed. Fallback cannot bypass protection. | #11 |
| FR-06 | REST v1 covering management features; OpenAPI, shared SDK, scopes/permissions, conditional updates, idempotency, consistent errors. Managed OAuth default, Service Token unattended, fixed API keys off. | #6 |
| FR-07 | Every configuration mutation versions full non-secret snapshot. Restore creates new revision, preserves history. Do not restore credentials, used counts or analytics; review if restoration weakens protection. | #10 |
| FR-08 | PWA, iOS/iPadOS share extension/App Intents, CLI on Mac/Windows/Linux, Raycast, Chrome/Edge, optional macOS helper. Shared API contract, native credential stores. | #7, #22–27 |
| FR-09 | Async metadata title/description/site name/favicon/OGP image. Manual title wins; failure doesn't block creation. External fetch disabled until SSRF controls proven. | #15 |
| FR-10 | Multiple verified domains, default s.shoug.org. Primary URL and aliases use same link ID, settings, count and statistics; same slug allowed across hosts. Never change distributed URLs inadvertently. Domain activation only after ownership/routing/HTTPS verification. | #16 |
| FR-11 | 24h default health checks, staggered by capacity. Manual check, history, retries, classify healthy/broken/unconfirmed/timeout; 401/403/anti-bot != definitely broken. Never automatically pause because unhealthy. | #19 |
| FR-12 | CSV/JSON/newline URL import, preview duplicate/invalid rows, explicit commit, partial success reporting, safe retry; bulk tags/folder/pause/delete/expiry; JSON/CSV export with CSV injection protection. | #12 |
| FR-13 | Webhook events link.created/updated/deleted/expired/limit_reached/unhealthy/recovered/clicked. Click disabled by default, others durable outbox. HMAC signing, retry/dedup/logs/secret rotation; destination excluded by default. | #20 |
| FR-14 | Ordered enabled rules, first match; AND/OR conditions for OS/device/language/country/region/day/time/period/query; percentage split per access, no tracking. Required default destination. Visual editor with simulation and warnings. | #17 |
| FR-15 | Link password, strong salted adaptive hash, rate limit/distributed guessing defense, form CSRF, direct 303 after successful POST. No destination before auth; no long-lived grant initially. Protection covers short URL only. | #18 |
| FR-16 | Remote MCP for search/get/list/analytics/create/QR; a separate explicitly granted metadata scope permits only name, favorite and existing folder/tag assignment edits directly (2027-01-01 owner decision); changes to public routing, publication period, status and reversible logical trash/restore require owner approval in admin web; permanent deletion and high-risk operations absent. Dedicated Worker/Access audience; no direct DB access. | #23–24 |

## Core scenarios
- Create: paste HTTP(S) destination, click create, receive short URL immediately; copy/share/QR. Metadata later. No mandatory folder/title/slug.
- Manage: search by title/short code or destination, edit destination without breaking the published URL; pause and undo; trash restore and version comparison.
- Distribute: print QR; later change destination; use start/end or limited usage if needed. Test protected links without leaking destination.
- Analyze: choose period, compare links/tags/folders, inspect device/referrer and data quality; distinguish exact quota count from estimates.
- Automate: CLI login without pasting API keys; share from mobile; MCP search/create, direct metadata with a separate grant, and request approval for public-facing link changes.
- Operate: automatic routine releases after verified gates, owner approves sensitive changes once, backup/restore practiced, no paid change without consent.

## Targets (not measured guarantees)
10k managed links / 10k redirects per day; redirect server-side P95 ≤100ms, ordinary admin operation ≤1s, availability 99.9%, RPO 24h/RTO 1h. WCAG 2.2 AA target; Japanese UI with English/Japanese public errors, responsive 320–2560px, light/dark/system. Prefer functionality and real UX over numeric coverage; test by risk. Use synthetic data in public repo.
