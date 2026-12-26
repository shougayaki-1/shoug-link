# SL-018 — password protection and admission limits

Local synthetic evidence, 2026-12-26. FR-15 and ADR-032. **Off.** This work does not satisfy the live CPU, abuse, capacity or security acceptance gates. No Cloudflare account, DNS, secret, live grant, deployed feature flag, paid plan or real link was changed.

## Enrollment and recovery

- Migration 0012 adds one credential per link, including its revision, random salt, versioned verifier and a bounded list of challenge reservations. The primary URL and every alias share it. No existing links acquire a credential.
- The owner can create a protected URL in one D1 batch using `POST /links` with the optional write-only `password` field. Requires `links:create`, `links:read` and the separate `links:password` grant. A missing protection or limit insert aborts the reservation. No implicit grants are added.
- `GET /links/{id}/password` requires `links:read` and returns only the link ID, revision and boolean protection status. `PUT` with a password and bodyless `DELETE` additionally require `links:update` and `links:password`, the parent's If-Match and an Idempotency-Key. These rights are checked before expensive work and at the guarded write. External Access admission and verified owner assertion or internal Web Access with same-origin CSRF remain mandatory. No MCP route.
- The D1 transaction advances the link version, replaces or removes the credential and records an audit, event and receipt. The credential revision must advance on replacement. Suppressed writes and late errors roll back the batch. The idempotency record uses HMAC-SHA256 with a separate Admin-only key, scoped to the actor, request key, operation, normalized settings and normalized password. No plain request digest of the password is retained. Key rotation makes a pending password-bearing retry conflict. Keep this key separate from D1 backups.
- Passwords and verifiers are excluded from configuration snapshots, audit payloads, outbox and response bodies. Protected URLs cannot be duplicated into a public copy. Trash, recovery and historical restore preserve current protection. Replacing or removing a password invalidates outstanding forms. The Web UI clears submitted inputs and requires re-entry for an ambiguous retry with the same key. Recipients must protect the destination separately if they also need to restrict direct access.

## Public path

The [one-use confirmation](sl011-usage-limits.md) form now has a distinct unlock purpose. GET renders a script-free bilingual HTML form, HEAD has no destination and neither consumes capacity. The five-minute signed form binds a host-only cookie, nonce, URL, link, revision, credential revision and current settings. When explicit confirmation is required, the signature also binds the observed count and the form requires consent. A normal password form stays valid after another visitor's grant while capacity remains.

`POST /_/unlock/{slug}` checks the origin, same-origin Fetch Metadata, bounded URL-encoded fields, signed form and cookie. Only a valid password and any required explicit consent can produce a direct 303. No persistent unlock cookie is issued. The final SQL read or conditional grant rechecks protection, link revision, state, destination, domain, time and expiration. Ordinary requests also recheck that no credential was introduced between lookup and resolution. Storage failures and unsupported settings produce no Location. Suspended protection never exposes the destination.

### Distributed attempts and limits

A single conditional D1 update reserves a slot before password verification and returns the verifier. One rolling window allows five verified-form submissions per link per minute, **across all sources, aliases and locations**. This is more restrictive than the design's initial per-IP/link proposal. It avoids IP retention and cross-location multiplying of budgets. [Cloudflare's rate-limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) is approximate and local to a location. It cannot supply a strict global bound by itself.

Every admitted submission consumes a slot, including valid passwords, verification failures and interrupted responses. Only a random nonce and D1 time are kept. The latest five minutes fit 25 records. Stale records are pruned at the next successful reservation or cleared on rotation/removal. An idle link can retain its bounded records for longer. Duplicate nonces are rejected. D1 time must be within the signed lifetime, including the upper bound, so a valid nonce cannot be pruned too soon. Denied reservations return 429 with Retry-After 60, including a state race during admission.

The global cap can temporarily block legitimate visitors. Form reads and rejected traffic still cost requests and D1 reads. This does not prove a global account-level abuse budget, availability under load or real edge behavior. Confirm trusted edge controls, owner-side write throttling, cost and lockout policy before activation. See [OWASP throttling guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html#login-throttling).

## Strength and CPU

Use 15–128 Unicode code points after NFC with significant spaces, rejecting blank-only input, control characters and unpaired surrogates. Before normalization both endpoints accept up to 512 UTF-16 units. The bounded form also accommodates percent-encoded decomposed Japanese text. See [NIST password guidance](https://pages.nist.gov/800-63-4/sp800-63b.html#passwords). This is a short-link policy, with no claim of standards certification.

[OWASP storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) informs both profiles. Argon2id remains preferred. Version 1 exercises the [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/) PBKDF2-HMAC-SHA256 fallback at 600,000 iterations with a random 16-byte salt. The derived 256-bit non-exportable HMAC key signs a fixed purpose. Verification uses subtle.verify. Unknown versions fail closed. No cheaper profile, runtime-selected parameters or automatic downgrade exists.

Run `node docs/poc/sl-018/hash-cpu.mjs` with [Node 24.12.0](https://nodejs.org/download/release/v24.12.0/docs/api/crypto.html). It uses fresh random material and one warmup followed by 12 samples per profile. The local process CPU timer includes user and system time.

| Profile | CPU min / median / max (ms) | Wall min / median / max (ms) |
| --- | --- | --- |
| Argon2id, 19 MiB, two passes, parallelism 1 | 32.51 / 34.83 / 40.45 | 33.59 / 37.41 / 48.72 |
| PBKDF2-HMAC-SHA256, 600,000 | 49.12 / 49.89 / 57.67 | 50.70 / 55.70 / 63.30 |

The local workerd probe also supported 600,000 iterations. Run `node docs/poc/sl-018/local-crypto.mjs <verified-Miniflare-entry>` and its `--baseline` variant in isolated scratch directories with external networking denied. Each runs 12 independent synthetic loopback requests. The baseline performs key import only. Three paired runs measured aggregate process-tree user + system CPU using `/usr/bin/time -p`, including scratch setup, Node, Miniflare and workerd.

| Run | Baseline (s) | With derivation (s) | Difference per derivation (ms) |
| --- | --- | --- | --- |
| 1 | 0.57 | 1.03 | 38.3 |
| 2 | 0.50 | 1.01 | 42.5 |
| 3 | 0.54 | 1.04 | 41.7 |

These local estimates include scheduling and startup noise. They exceed the [Workers Free CPU allowance](https://developers.cloudflare.com/workers/platform/limits/) of 10 ms per HTTP request even before the rest of the application. Actual Cloudflare CPU accounting, latency and production capacity remain unverified. Keep the feature off. Do not weaken the hash or upgrade billing automatically.

## Verification and resumption

- `pnpm check` covers type checks, build and 159 tests. Focused suites include `apps/admin-worker/test/password.test.mjs` and `apps/redirect-worker/test/password.test.mjs`. They exercise signed Access, CSRF, CAS, permission withdrawal, transaction failures, ordinary and restricted races, replay, rotation, aliases, restoration, Unicode, disabled gates and secret-free responses.
- `node --test apps/admin-web/test/*.browser.mjs` passed 29/29. Local Chromium at widths 320 and 1280 covered protected one-use creation, dropped success responses and re-entry, duplicate refusal, removal confirmation, re-enrollment and stale settings. Script-free loopback HTTPS exercised consent and 303 without leaking the destination before access, cookies or a Referer to the destination.
- After building, use an independently verified installed Miniflare entry in a disposable clean environment with external networking denied. Run `node packages/core-db/test/local-d1.mjs <entry>` and `node apps/redirect-worker/test/local-usage.mjs <entry>` with the respective test fixtures, package metadata, compiled modules and Core migrations in their repository-relative paths. Follow the [redirect bundle instructions](sl011-usage-limits.md) for the public test. The test adapter handles only two synthetic loopback hosts.
- Local D1 passed combined password/limit/tag creation, rotation, idempotent retries, suppressed delete rollback and removal. Local workerd granted 10/100 mixed regular GETs and 1/100 identical one-use POSTs. Protected one-use confirmation produced one 303 and the alias then returned 410. With four synthetic reservations already in the minute, two valid forms on different hosts yielded one 303 and one 429. Exactly one visit was consumed. No real guesses, external load or live credential tests were used.
- Apply 0012 before any compatible Worker. Keep both `PASSWORD_PROTECTION_ENABLED` bindings and `VITE_PASSWORD_PROTECTION_ENABLED` unset. Future activation also requires a protected Admin-only `PASSWORD_INTENT_SECRET` and a different redirect-only `CONFIRMATION_SECRET`, each 32 random bytes represented as 64 lowercase hex characters. All proof values were synthetic. Existing Access and strict-limit gates still apply.
- Before any rollout verify the combined rule, capture, monitoring and backup paths, actual CPU and quota, real Access and a rollback drill in an authorized environment. Keep unverified combinations unavailable. To suspend, leave the credential-aware redirect code and records in place, disable management and block protected redirects. Never roll back to a Worker that ignores credentials. After recovery reconcile credentials, revisions, replay windows and usage before reopening affected links. A database rewind can otherwise restore an old password or remove newer protection.
