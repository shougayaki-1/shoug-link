# SL-011 — limited redirects and one-use confirmation

Local evidence from 2026-12-26. References #3, #11, #16 and FR-05. No remote D1, domain, Access, secret, rollout or billing changes.

## Enforcement

- Migration 0007 adds one indexed counter per restricted link. No row means unlimited. A one-use limit requires a confirmation. Existing links and URL reservations are untouched.
- Ordinary redirects still avoid writes. The final read also checks that the link is still unlimited. Limited links require the explicit Worker binding `STRICT_LIMITS_ENABLED` set to the exact string `true`. Without it, active restricted URLs return 503 and no grant can be issued. The repository supplies no deployed binding.
- The grant is a [conditional atomic D1 update](https://developers.cloudflare.com/d1/best-practices/query-d1/#conditional-atomic-updates) with RETURNING. All aliases share the same counter. The statement rechecks the link, revision, destination, active domain and URL, window using database time, self-loop guard, current limit, confirmation requirements and remaining capacity. A rejected grant has no Location. Failed storage checks return 503. Once issued, a grant is retained even if the response is lost. Regular reads and grants leave the link revision untouched.
- Restricted HEAD never returns a Location. Confirmation GET and reload do not write. The five-minute [HMAC](https://developers.cloudflare.com/workers/examples/signing-requests/) form binds a random nonce, expiry, [host-only cookie](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie), hostname, slug, public URL, link, revision, maximum and observed count. The key comes from `CONFIRMATION_SECRET` (32 random bytes encoded as 64 lowercase hex characters, supplied only by local tests here). Rotation invalidates outstanding forms. The database compares the signed count and checks expiry during the grant. Competing forms for that count become stale after one success.
- POST requires a matching [Origin](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Origin), same-origin Fetch Metadata and a bounded single-field body. Chromium sent a null Origin under no-referrer. Only form HTML uses strict-origin, which withholds paths and query strings. The 303 restores no-referrer. Clients missing cookies or required security headers fail closed. The page requires no script or third-party resource.

## Local verification

- `pnpm check` passed TypeScript, build and 135 tests, including 23 redirect tests. Cases cover concurrent requests, duplicate and tampered submissions, stale revision and expiry, late restrictions, alias and domain changes, read-only D1 simulation, lost responses and fallback suppression.
- The complete Chromium suite passed 28/28. `node --test apps/admin-web/test/confirmation.browser.mjs` exercised both 320 and 1280 px Chromium viewports without JavaScript using loopback TLS, synthetic hosts and a temporary pinned certificate. Refresh left the count at zero. Click produced a same-origin POST and a 303 to a GET with no Referer or cookie. Returning to the short URL gave 410. No horizontal overflow.
- After a build, run `node apps/redirect-worker/test/local-usage.mjs <absolute-verified-miniflare-entry>` in a scratch copy with a verified local Wrangler installation, empty environment and external networking denied. Copy the Worker dist and test files plus Core migrations with the same relative paths. The test launches workerd and an in-memory Miniflare D1. The local transport overwrites Host with its loopback port, so the **test entry only** supplies the matching Host for two fixed synthetic URLs. The production handler retains the same host checks.
- Local workerd returned 10 HTTP 302s out of 100 mixed main/alias GETs at limit 10, then 1 HTTP 303 out of 100 identical POSTs at limit 1. All other attempts returned 410. Stored counts were 10 and 1 respectively. HEAD and the form GET consumed zero.

## Rollout and remaining gates

Apply 0007 before deploying this Worker. A missing table closes resolution. Keep limits off until protected staging D1 concurrency, latency, usage, security and rollback checks pass. Verify other restrictions together before enabling combinations. Administrative updates and resets must change the link revision atomically. Ordinary history restore must preserve usage. This slice covers redirect enforcement only.

To suspend the feature, keep the limit-aware Worker in place and disable the binding. Preserve all counter rows. Never roll back to a Worker that ignores limits while restricted URLs are reachable. If counters cannot be reconciled after recovery, keep affected URLs unavailable. No remote performance, browser coverage beyond local Chromium or live DNS/TLS claims.
