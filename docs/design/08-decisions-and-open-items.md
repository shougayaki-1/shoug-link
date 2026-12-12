# 08 Decision rationale, revisions and evidence gaps

## Why the chosen architecture
| ADR group | Alternatives and rationale |
|---|---|
| 001–014 | Workers/D1 vs self-hosting: no always-on personal computer, free-first managed infrastructure. Public/admin/jobs/MCP separate for exposure and independent failures. D1 authoritative avoids stale KV changes; Analytics Engine offloads click logging, R2 for backup. DO/cache only after measured need; no duplicated source of truth. |
| 015–024 | Stable UUID rather than slug identity preserves history and aliases. One public_urls reservation table rather than two competing unique constraints. Snapshots rather than diff-only for simple trustworthy restoration. Optimistic revision and atomic SQL avoid concurrency loss. Outbox rather than DB then best-effort send for important events. |
| 025–037 | Cloudflare Managed OAuth rather than self-hosted auth/fixed API keys: owner convenience, refresh and policy managed externally. Worker validates trusted Access JWT, app authz still necessary. Standard HTTP/OpenAPI/errors/retry; no security weakening for free CPU. SSRF is feature gate not just URL regex. |
| 038–050 | Simple frequent action, progressive disclosure, adaptive responsive UI; Material 3 Expressive chosen, not identical MUI default. Actual usability matters more than mock fidelity. |
| 051–065 | Shared contracts + native OS integration; MCP dedicated boundary and constrained RPC vs full REST exposure; server approval independent of AI client; high-risk tools excluded. |
| 066–087 | Initial private/manual/coverage-heavy plan explicitly superseded by Public/MIT, risk-based testing and trusted auto release. Avoid owner's repetitive approvals/CLI and tests for test counts; security/data correctness not relaxed. |
 
## Explicit supersessions
- Private -> Public/MIT; never publish production data.
- API keys standard -> Managed OAuth standard, Service Token for unattended; fixed fallback disabled.
- 3 Workers -> 4 (MCP); separate mcp.shoug.org and staging host.
- links(domain_id,slug)+aliases logical model -> unified public_urls physical reservation. No duplicate columns.
- 409 stale revision -> 412 If-Match mismatch, 428 if absent; 409 remains actual conflict.
- Every release manual -> risk-based after validated protected deployment path; R2 one approval, R3 explicit, first production approved.
- Numeric coverage gate removed; risk and actual outcome determine evidence.
- Initial design prototypes illustrative (sample statistics/QR/URLs); not actual service or required hardcoded data.

## Verification backlog (do not misstate as confirmed)
| Issue | Question / pass evidence |
|---|---|
| #2 | Actual Access Managed OAuth discovery, RFC8707, PKCE, refresh, revocation, exact issuer/audience/subject, Service Token claims, route/static asset/preview bypass. Confirm separate apps or path/host routing; no false client identity. DNS conflicts/plan/current limits. |
| #2/#8 | Staging and prod IAM scope; trusted release policy protected from agent/fork modifications; exact commit approval; credentials never accessible to build/untrusted code; disable automatic release if boundaries not proven. |
| #3 | Real D1 concurrent limited grants, transaction zero-row side effects, ID reservations, indexes, performance/free CPU/quota, migration compatibility. Backup snapshot consistency; recover reservations/counters after rollback. |
| #13 | Analytics Engine actual sampling/weights, privacy-preserving daily estimates, late event aggregation and quality, long-term size/cost. |
| #15/#19/#20 | SSRF actual connection safety incl DNS rebinding/redirects; runtime support; no arbitrary outbound until proven. Queue ops/retention, at-least-once dedupe. |
| #18 | Strong password hashing CPU, rate/distributed guessing and HEAD/confirmation protection. No weaker hash to fit free. |
| #21 | Consistent export, encryption/key rotation/separate storage, restore proof, external monitoring provider and account-wide quota measurement. |
| #22–27 | OAuth clients RFC8707/callback/secure storage, iOS share/keychain/signing distribution; MCP stable SDK & Codex actual connection, ChatGPT plan availability. |
 
## Record new work
For each relevant PoC, record date, environment/versions, method, observed results, limits, decision and linked Issue. Clearly distinguish local mocks from staging and production proof. User-facing decisions requiring approval: changes to cost, DNS, privilege/secret policy, destructive operations, material scope/safety; other implementation choices can be made autonomously with documented rationale. Keep public docs redacted. For later ADRs include context, options, decision, consequences, verification or revisit trigger and superseded ADR. Don't create dozens of empty files just for numbering.
