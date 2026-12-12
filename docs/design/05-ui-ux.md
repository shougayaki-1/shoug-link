# 05 UI/UX and flows
ADR-038–050. Design priority: outcome first, ordinary use quick, complex settings discoverable. Prototype was illustrative, not a working app or mandatory pixel-perfect spec.
Material 3 Expressive custom MUI theme: initial primary #3859C8, secondary #575E79, tertiary #007C83, primary container #DDE3FF, surface #F6F7FC, on surface #1A1B24. Dark bg #12131A, surface #20212B, primary #B8C6FF, foreground #E5E4ED. Light/dark/system default system. Noto Sans JP + system fallback, monospace URL/code, headings 28–32/20–24px, text 14–16px, helper 12–14px, spacing 4px base, card radius 16–24px, buttons pill/20px, 48px touch targets, 150–300ms motion reduced-motion support, Material Symbols Outlined. Palette/logo/font details initial proposals; refine actual UI rather than enforce pixel tests.
Width: <600 bottom nav single; 600–839 rail; 840–1199 rail/compact sidebar optional detail; 1200–1599 sidebar/list+detail; >=1600 three panes. Validate 320–2560, keyboard/focus/contrast/screen reader, no color-only status. 
## Routes and main surfaces
| Route | Key behavior |
|---|---|
| / | Quick Create input + create, registered links/today and period access, recent/popular links, alerts |
| /links | Search/filter/sort, desktop table / mobile cards, copy always visible, favorite, QR, quick edit, context menu, bulk selection |
| /links/new | URL required, domain/slug blank auto, title optional; accordion advanced settings |
| /links/:id | Header title/short URL/status/health, copy/QR/open/favorite; overview/settings/analytics/history/health tabs |
| /links/:id/edit | Grouped form + validation, save/revision/unsaved changes |
| /links/:id/analytics | Individual analytics |
| /links/:id/history | Version timeline, diff, restore preview |
| /links/:id/qr | Valid QR preview, decoration, PNG/SVG |
| /favorites; /folders/:id; /tags/:id | List filters and tree/tag management |
| /analytics | Period/date compare, filters, timeseries/rankings/dimensions/hour-day heatmap, quality + export |
| /health | Current health / failures / unknown / check history, manual recheck |
| /domains | Verify/status/default, guidance on DNS/HTTPS, affected count before disabling |
| /integrations; /integrations/webhooks | OAuth/setup/client permission info, webhook subscriptions/signature/delivery/retry |
| /approvals/:id | Owner-only pending MCP action preview, before/after, approve/reject, expiry/status |
| /settings; /settings/backups | Theme/account/system usage/backup history/download/restore guidance |
| /trash | Deleted links and restore |
Desktop navigation: dashboard, links/favorites/folders/tags, analytics/health, domains/integrations/settings/trash. Mobile Home/Links/Analytics/More, create always reachable. Search/filter/sort in URL query; maintain state on back/reload. Persist column density/theme only, no sensitive persistent data. 
## Create/edit flows
Quick create: paste URL → create → immediate result, explicit copy, QR/share/detail; metadata in background, no waiting. Auto slug/standard domain/unlimited/no password. Do not force advanced fields. Allow copy failure feedback. Duplicate slug validation suggests alternatives; server final uniqueness.
Detailed form: basic destination/title/domain/slug; grouping (folder/tags/notes/favorite); period/count; password; rules; advanced query/fallback/redirect settings. Accordion collapsed with summary, expand error sections and focus first invalid. Preview actual resulting URL. Rule editor ordered cards up/down + accessible drag alternative, enabled, conditions AND/OR, target, default; warn overshadowed/unconditional, invalid percentage, loop, missing default. Simulation calls shared evaluator with context; no side effects; random branch show distribution/seeded example. 
List row: title/slug/destination/truncated safe text, state distinct from health, count estimate, folder/tag. Batch selection explicit range and affected count; tag/move/pause/delete/export; report partial failure. Preserve selection/query state sensibly. 
History: show before/after, restore new version, clarify password/used count/analytics unchanged. No password display. Pause/delete/restore distinction; logical delete confirm or undo, bulk delete/limit reset/domain disable/secret rotate confirm. Ordinary changes no redundant modal.
Analytics: clearly label estimates/sampling/gaps; no false zero; human estimate vs exact limit; QR attribution dedicated alias only. Daily uniqueness not monthly. Graphs accessible table alternative, time labels JST.
## UX behavior
Loading skeleton, useful empty states, offline/retry, auth expired login; keep non-secret edits in memory or narrowly scoped safe draft, never store password/token. 409 slug error, 412 show latest and local values/no silent overwrite, 422 field errors, 429 wait, 503 retry, network failure retry same idempotency key. Disable duplicate submits. Keyboard command palette Cmd/Ctrl+K, / search, N new, G then L/A, Esc, Cmd/Ctrl+Enter; single-key disable option, never fire in input. PWA manifest/icons/install, only static asset cache; no authenticated data in Service Worker; no offline mutation initially. 
Public pages: normal direct redirect; password/one-use confirm/expired/not found/unavailable, generic bilingual text, no admin metadata, no destination pre-auth, no third-party resources, basic HTML form works without JS.
Implementation: feature directories; reusable AppShell, QuickCreate, LinkCard/Table, FilterBar, RuleEditor, AnalyticsCard, ConfirmDialog, Empty/Error states. API data TanStack Query, forms React Hook Form/Zod, router for navigable state, simple React for local state; no premature global state. Test with actual desktop/mobile operation and screenshot evidence when possible; no screenshot of real sensitive data in public repo.
