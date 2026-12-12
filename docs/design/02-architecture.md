# 02 System architecture
ADR-001–014, revised by ADR-057–060 and Phase 07 v0.2.

## Components and boundaries
| Worker | Route / entry | Responsibility | Bindings |
|---|---|---|---|
| redirect | s.shoug.org/* (verified additional domains) | public GET/HEAD, password/confirmation forms, host/slug resolution, state/expiry/rule/limit checks, 302/303, best-effort analytics | D1 Core, Analytics Engine write, queue producer only as needed |
| admin | link.shoug.org | Static Assets React/Vite + Hono internal and REST API, configuration, authz, QR presets, reports, approvals, narrow internal RPC | D1 Core, Analytics DB read, R2, jobs producer, analytics query credentials scoped if required |
| jobs | no public HTTP route | Cron/Queues, OGP/health/notification/rollup/backup | D1 Core/Analytics, R2, queues, analytics query access |
| mcp | mcp.shoug.org/mcp | stateless Streamable HTTP, dedicated Access audience, MCP schemas, tool permissions, risk gating | restricted Admin Service Binding only; no D1/R2 |

D1 Core is sole source of truth; D1 Analytics separate for aggregates (account quota shared). Analytics Engine events ~3 months; R2 private backups and optional validated images. Queues at-least-once, durable jobs/outbox for important changes. Cron schedules maintenance and redispatch. KV/DO/Workflows deferred until measured need. No Pages, Workers AI, Tunnel. No initial cache or read replica: stale pause/password/destination data unacceptable. D1 direct, indexed host+slug resolution; evaluate performance before optimization. D1 bindings are not table-specific IAM; repository code constrains writes. Keep admin credentials out of public Worker. Disable/protect workers.dev and preview routes. Host allowlist, HTTPS. Static assets must also be behind Access on admin host.

## Redirect pipeline
1. Validate allowed host, method, canonical one-segment slug; reserved paths.
2. Fetch public_urls + link/domain state and required rule/credential config from authoritative DB. 404 unknown, 410 unavailable, 503 inability to verify. Explicit fallback policy must preserve security.
3. Check active/start/end, password and confirmation. HEAD doesn't consume or expose restricted Location.
4. Match enabled ordered rules (first match), default destination if none; validate query forwarding and URL.
5. For limited link, conditional atomic count update verifying current state, revision, credential revision/expiry and remaining count. If configuration changed, re-evaluate/reject safely; never use obsolete authorization. Unlimited links avoid per-click DB writes.
6. Return 302 (GET) / 303 (successful form POST), Cache-Control: no-store; no analytics dependency. Count consumed on grant, not downstream page load.
7. Best-effort analytics and optional click webhook; exact counters remain DB data. No redirect loops.

## Background and failure behavior
metadata, health, webhook, maintenance queues (separate DLQs where supported). Durable job state/lease/attempt count in Core. Worker commits business mutation + outbox; publisher re-dispatches unsent events; consumer deduplicates. Recover after free queue retention expires. OGP refresh on create/change, health ~24h staggered, rollup hourly/daily, backup daily, expiration event detection periodic. Expiration enforcement on every redirect, not dependent on cron.
Admin/Jobs/MCP/Analytics/R2 failure should not stop ordinary redirect. D1 Core failure returns 503; uncertain password or usage limits fail closed. Quota shared across environments; shed optional work first. No guarantee of continued redirect after platform quota exhaustion.

## Environments
Local uses simulated resources and clearly isolated development authentication (never deploy bypass). Staging: s-dev.shoug.org, link-dev.shoug.org, mcp-dev.shoug.org; protect staging redirects. Production: s.shoug.org, link.shoug.org, mcp.shoug.org. Worker names shoug-link-{redirect,admin,jobs,mcp} with -dev for staging, Core and Analytics DB similarly. Separate databases, queues, datasets, buckets, secrets, Access applications, test-only external endpoints. Names and routes are plans, not evidence of provisioned resources. DNS and HTTPS check prior to activation.

## Technology and layout
TypeScript, pnpm workspaces, Hono, Drizzle/SQLite + direct SQL, Zod, OpenAPI 3.1, React/Vite/MUI customized Material 3 Expressive, React Router, TanStack Query, React Hook Form, Recharts. Vitest, Cloudflare runtime integration, Playwright, ESLint/Prettier. Use current supported official tooling (cf CLI preferred for new projects; validate before pinning). 
apps/{admin-web,admin-worker,redirect-worker,jobs-worker,mcp-worker}; packages/{core,database,api-contracts,api-client,oauth-client,ui,security}; clients/{cli,ios,raycast,browser-extension,macos}; infra/, scripts/, tests/, docs/, .github/. Swift outside pnpm. Pure core has no React or Cloudflare runtime dependency. No unnecessary directories/stubs before actual work. Exact dependencies/pins and SDK compatibility verified in PoCs.
