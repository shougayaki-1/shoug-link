# SL-011 — managing usage limits

This extends the [redirect-only proof](sl011-usage-limits.md) with authenticated management. The feature remains off. Local synthetic tests were run on 2026-12-26.

## API and ownership

Each route is relative to the existing external or internal API. External OAuth and the verified owner assertion still apply. The Web routes require a verified, matching Access session and same-origin CSRF protection for writes. Only the owner can mutate limits. Reading requires `links:read`, edits additionally require `links:update`. Creating a restricted link requires `links:create` and `links:read`.

| Operation | Effect |
| --- | --- |
| POST /links with usageLimit | Set maxCount and requiresConfirmation in the same transaction as the URL reservation. A one-use link always needs confirmation. |
| GET /links/{id}/usage-limit | Return the parent revision, nullable usageLimit and live usedCount. While unlimited, usedCount reports retained past grants. |
| PUT /links/{id}/usage-limit | Set or replace the limit, preserving prior usage. If the proposed maximum is already reached, require confirmExhausted=true. |
| DELETE /links/{id}/usage-limit | Resume unlimited transfers, removing the confirmation and retaining the used count. Unlimited visits do not increment it. |
| POST /links/{id}/usage-limit/reset | Require an active limit, confirmReset=true and expectedUsedCount equal to the latest observed usedCount. Clear the counter only if it still matches. |

**The ETag belongs to the parent settings.** Use it as If-Match for PUT, DELETE and reset. A grant increments usedCount without changing the ETag. Reset therefore also requires expectedUsedCount. A stale parent gives 412. A stale count gives 409 and requires a fresh read and confirmation. All writes take Idempotency-Key. A retried successful reset returns the original settings receipt and preserves later grants.

A guarded audit entry anchors each settings mutation, link revision, version, outbox entry and idempotency receipt in a [D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch). A suppressed limit change aborts the transaction. History contains settings only. Restoring a past version or restoring from trash preserves both current protection and current grants. Creating an unrestricted duplicate of a limited link is refused.

## Local checks and restart

- `pnpm check` passed the build, type checks and 144 tests covering signed Access, individual permissions, CSRF, replay, stale settings, concurrent grants, transaction rollback, old migration data and historical snapshots.
- The full Chromium run passed 29/29. `node --test apps/admin-web/test/usage.browser.mjs` exercises a test build at widths 320 and 1280 over loopback TLS. It covers one-use creation, raising and lowering the limit, immediate exhaustion, removal and reapplication, an interrupted reset response followed by a new grant, and conflicts with a new grant or a different owner edit. The retry uses the same key. The page and dialog fit the viewport.
- With the existing verified local Wrangler and external network access denied, run `node packages/core-db/test/local-d1.mjs <absolute-verified-miniflare-entry>` after building. The isolated Miniflare D1 check passed creation, concurrent removal/replay, reapplication, explicit exhaustion and stale-count reset handling.

Deploy migrations 0007 and 0011 before the corresponding code. The latter retains previous usage on the link when a limit is removed. Neither admin nor redirect binding `STRICT_LIMITS_ENABLED` is configured here. The UI additionally checks `VITE_STRICT_LIMITS_ENABLED` and the existing web API gate. Test-only values are confined to fixtures. Disable management and keep the limit-aware redirect Worker in place when suspending. Preserve both active and retained counts. Do not restore an older redirect implementation while protected links are reachable.

Protected staging, remote D1 capacity, real Access and device acceptance remain open. Keep combined conditional routing or password protection unavailable until the integrated checks pass. No provisioning, credentials, production rollout or billing changes were made.
