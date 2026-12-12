# 04 API, auth & security detailed design
ADR-025–037; Managed OAuth revision and MCP boundaries take precedence.

## Contract and auth
Base https://link.shoug.org/api/v1, Web internal /internal/api/* uses Access cookie + CSRF. Public s.shoug.org isolated. Cloudflare Access validates opaque OAuth access token; Admin Worker validates Cf-Access-Jwt-Assertion signature, trusted issuer, exact audience, expiry, expected subject and permissions. No trust in caller headers alone. Google owner only. OAuth authorization code PKCE S256, RFC8707 resource, OS browser, allowlisted redirect URI, state, short token (15m proposal), auth session (14d), Web (24h). Secure refresh; don't store server-side OAuth access/refresh tokens. Separate Service Tokens for unattended clients with least scope. Static API keys off; do not introduce fallback bypass. Trust client identity only from verified claims or distinct Access applications/audiences (admin, client, MCP, automation); until proven don't pretend device granularity. MCP dedicated audience; tokens cannot be reused for full admin API. Verify disabled principals/revocation. 
Permissions: links:read/create/update/delete/restore, analytics:read, domains:manage, webhooks:manage, tokens:manage, backup:read, settings:manage. Additional permissions for new actions documented. Owner full web; limited automation read/create or backup as configured; system jobs separately scoped.

JSON camelCase, ISO8601 UTC, UUIDv7, cursor default 50 max 200 stable tie-breaker ID. OpenAPI 3.1/Zod canonical contract; version path v1. Config ETag and If-Match (428 missing, 412 stale), 409 slug or idempotency conflict. Idempotency-Key scoped principal+operation+request hash, same payload returns same result for ~24h; no secret-bearing response storage. RFC9457 application/problem+json with type/title/status/code/detail/requestId; 400 malformed, 401 unauth, 403 forbidden, 404 missing, 409 conflict, 412 stale, 413 too large, 415 format, 422 validation, 428 missing condition, 429 rate, 500 unexpected, 503 temporary. Access/WAF responses may be non-JSON. no-store.
Minimal POST /links {"destinationUrl":"https://example.com/article"} -> 201 + Location API resource; id, shortUrl, slug, destinationUrl, status, revision, createdAt. Optional title/domainId/slug/description/folderId/tagIds/startsAt/expiresAt/usageLimit/settings; schema validation. PATCH only allowed fields; revision returned. List q,folderId,tagIds,domainId,status,favorite,health,sort,limit,cursor -> items,nextCursor. Exact schemas developed via contract in each Issue.

## Endpoint catalog (relative to /api/v1)
| Method | Path |
|---|---|
| GET POST | /links |
| GET PATCH DELETE | /links/:id |
| POST | /links/:id/restore; /links/:id/duplicate |
| GET POST | /links/:id/aliases |
| PATCH DELETE | /links/:id/aliases/:aliasId |
| GET PUT | /links/:id/rules |
| POST | /links/:id/rules/evaluate |
| PUT DELETE | /links/:id/password; /links/:id/usage-limit |
| POST | /links/:id/usage-limit/reset |
| GET POST | /folders; /tags |
| PATCH DELETE | /folders/:id; /tags/:id |
| PUT | /links/:id/tags |
| GET | /links/:id/versions; /links/:id/versions/:version; /audit-logs |
| POST | /links/:id/versions/:version/restore |
| GET | /analytics/overview; /analytics/timeseries; /analytics/dimensions; /analytics/top-links; /analytics/quality; /links/:id/analytics |
| POST | /analytics/exports |
| GET | /links/:id/metadata; /health/links; /links/:id/health; /links/:id/health/checks; /links/:id/qr-presets |
| POST | /links/:id/metadata/refresh; /links/:id/health/check |
| PUT DELETE | /links/:id/qr-presets/:presetId |
| GET POST | /domains |
| PATCH DELETE | /domains/:id |
| POST | /domains/:id/verify; /links/bulk; /imports; /imports/:id/commit; /exports |
| GET | /jobs/:id |
| POST | /jobs/:id/cancel |
| GET POST | /webhooks |
| PATCH DELETE | /webhooks/:id |
| POST | /webhooks/:id/test; /webhooks/:id/rotate-secret; /webhook-deliveries/:id/retry |
| GET | /webhooks/:id/deliveries; /me; /principals; /settings; /system/health; /system/usage |
| PATCH | /settings |
| GET POST | /backups |
Approval routes: admin-only Web/internal API, GET pending details + explicit approve/reject, no MCP authority to approve. MCP status query scoped to requesting principal. Design exact schema in #24. Async jobs return job ID (202); progress/partial failures; cancel only where safe. QR generated client-side; native APIs may return bounded generated file via appropriate contract. Domain changes to Cloudflare DNS via approved infrastructure tooling, no broad Cloudflare token in Admin.

## Public routes and security
GET/HEAD /:slug; POST /_/unlock/:slug; POST /_/continue/:slug; GET / and /robots.txt. Reserve internal namespace and root routes. HTTP statuses 200 form, 302 normal, 303 POST, 400 invalid, 404 unknown, 405 other method, 410 unavailable, 429 rate, 503 failure. HEAD non-consuming and does not leak destination for protected link. For one-use link explicit confirmation POST, authenticated grant bound to link/revision/nonce/expiry, CSRF; combined password+confirmation flow cannot double-consume or bypass. Initial password success directly 303 where no separate confirmation required. No long-lived unlock cookie initially. 302 no-store. Query discard default, allowlist, merge preserves destination values, overwrite explicit; never arbitrary target from query. HTTP(S) URL only, reject invalid schemes/header injection/credentials in URL where unsafe; avoid self loops. 
Password Argon2id preferred, PBKDF2-HMAC-SHA256 fallback if strong vetted parameters under actual CPU; random salt, versioned parameters. Never lower to fit free quota; feature remains off or approved paid plan. Rate-limit before expensive hash; distributed guessing controls needed, approximate edge limit not sufficient alone.
Initial adjustable limits per minute: normal 600/IP, unknown 60/IP, password 5/IP+link, admin reads 300/principal writes 60, manual health 10, webhook test 5, import 3. Strict usage limit independent of rate limiter. Block enum/abuse within account quotas.
SSRF: OGP/health/webhook shared outbound validator, only HTTP(S) allowed ports; reject private/loopback/link-local/reserved/cloud metadata/internal own admin targets, normalize IPv4/IPv6 and redirects. Pre-DNS check alone insufficient: prove actual connection destination safety including rebinding; fail closed otherwise. Redirect every hop revalidated max 5; webhook no redirects. Timeouts 10s, HTML512KB/image2MB/health256KB/webhook64KB streaming bounds; no auth secrets forwarded. Sanitize metadata and validate content type/image. OGP/health/webhooks off until proven.
Webhook signing HMAC-SHA256 over timestamp + delimiter + exact raw body (specify encoding), X-Shoug-Link-Event/Delivery/Timestamp/Signature v1=...; event ID stable across retry, fresh timestamp on send, receiver checks 5m and constant-time signature, dedup event. 6 attempts exponential backoff, AES-GCM encrypted secret with versioned key in Workers Secrets, rotate, destination excluded by default.
CSP frame-ancestors 'none', no-store, nosniff, no-referrer, DENY; HSTS only after domain impact check. XSS escaped React and sanitized external content, SQL bound params, CSRF Origin/token for cookie and public forms, IDOR checks per action, secrets redacted, CSV formula escaping, no protected destination rendered before auth. No raw body/headers/URL query indiscriminately logged. 
