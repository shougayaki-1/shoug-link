# 03 Database detailed design
ADR-015–024; revised public_urls model from Phase 08; MCP tables added in Phase 06.
Use SQLite/D1, Drizzle schema plus versioned SQL migrations. TEXT UUIDv7 internal IDs; UTC INTEGER epoch milliseconds; API ISO8601. Booleans INTEGER 0/1 CHECK; enum CHECK; required NOT NULL unless otherwise stated. JSON TEXT validated with version. FK within DB; no cross-DB FK. Logical deletion; no slug reuse.

## Core columns (logical schema; migration SQL must enforce constraints)
PK id TEXT unless indicated. created_at/updated_at integer for mutable records; optional values marked ?.

| Table | Columns and constraints |
|---|---|
| domains | id, hostname UNIQUE canonical, status pending/active/disabled, is_default, verified_at?, created_at, updated_at. Partial UNIQUE default=1. Only verified active domain can serve. |
| links | id, destination_url, title, description?, folder_id? FK, status active/paused/deleted, redirect_status, is_favorite, starts_at?, expires_at?, fallback_url?, query_policy, revision>=1, created_at, updated_at, deleted_at?. starts_at < expires_at when both set. No duplicate slug/domain columns. |
| public_urls | id, link_id FK, domain_id FK, normalized_slug, is_primary, enabled, created_at, deleted_at?. UNIQUE(domain_id, normalized_slug) including deleted; partial unique primary per link. No physical purge that permits reassignment. |
| folders | id, parent_id? self FK, name, normalized_name, sort_order, created_at, updated_at. Unique parent/name including null-root special index; reject cycles transactionally. |
| tags | id, name, normalized_name UNIQUE, color?, created_at. |
| link_tags | link_id FK, tag_id FK, created_at; composite PK. |
| redirect_rules | id, link_id FK, name, priority, enabled, conditions_json, destination_url, created_at, updated_at. UNIQUE(link_id,priority). |
| link_usage_limits | link_id PK/FK, max_count>0, used_count>=0, requires_confirmation, updated_at. No record = unlimited; lower limit below used_count must be explicit and immediately exhausted (validate operation semantics). |
| link_credentials | link_id PK/FK, password_hash (includes salt/params or separate fields), hash_version, updated_at. Credential version used for TOCTOU checks. |
| link_versions | id, link_id FK, version, snapshot_json, schema_version, change_type, change_summary, actor_id FK, restored_from_version?, created_at. UNIQUE(link_id,version). |
| link_metadata | link_id PK/FK, source_url, title?, description?, site_name?, favicon/image_key?, fetched_at?, status. Match source/revision to avoid stale job overwrites; manual title preserved. |
| qr_presets | id, link_id FK, settings_json, created_at, updated_at. Generate image on demand. |
| link_health | id, link_id FK, target_url, status, consecutive_failures, checked_at?; unique target per link; allow rule/fallback targets where applicable. |
| health_checks | id, health_id FK, status_code?, latency_ms?, result, checked_at. |
| principals | id, type owner/service/api_token/system, external_issuer?, external_subject?, display_name, enabled, created_at, last_seen_at?. Unique trusted issuer/subject/type when present. No auto-provision untrusted owners. |
| principal_permissions | principal_id FK, permission, created_at; composite PK. |
| api_tokens | id, principal_id FK, name, token_hash UNIQUE, token_prefix, expires_at, last_used_at?, revoked_at?, created_at. Disabled initially; no plaintext. |
| audit_logs | id, actor_id FK, action, resource_id?, result, request_id?, created_at. Redacted. |
| webhooks | id, name, endpoint_url, encrypted_secret (nonce/key version), enabled, timestamps. |
| webhook_subscriptions | webhook_id FK, event_type; composite PK. |
| webhook_deliveries | id, webhook_id FK, event_id, status, attempts, next_retry_at?, created_at, updated_at; unique webhook/event. |
| jobs | id, type, payload_json, status, attempts, scheduled_at, lease_until?, timestamps. Dedupe/lease token as required. |
| outbox_events | id, event_type, resource_id, payload_json, created_at, published_at?. Important events durable. |
| idempotency_keys | principal_id, operation, key, request_hash, response_json, expires_at; composite PK; no plaintext secrets. |
| settings | key PK, value_json, updated_at. Schema-validated. |
| pending_actions | id, actor_id, issuer/subject/resource, link_id, expected_revision, kind, intent_key/hash, payload_json, status, created/expires/resolved, applied_revision/version_id. One exact existing-link action, 10-minute expiry, owner-only approval; single-use consumption in the same mutation batch. Clear payload on terminal state. |
| mcp_operation_logs | id, actor_id, tool_name, result, request_id, created_at. No secret payload. |

Foreign key deletion policies explicit (restrict reservations/history; cascade only safe dependent associations). Rules conditions JSON v1 example:
    {"version":1,"operator":"AND","conditions":[{"field":"device.os","operator":"equals","value":"ios"},{"field":"geo.country","operator":"in","value":["JP"]}]}
Rules allow nested bounded AND/OR, typed operands, stable evaluation order. No executable code. Define exact schema in shared contracts.

## Transactions
Create: link + public URL reservation + version + audit/outbox + idempotency in one transaction. Edit/delete/restore: optimistic revision condition + related settings + version + event. D1 batch transactional but UPDATE affecting zero rows is not error: enforce transaction abort or condition all effects, verify real D1. History full configuration snapshot, excludes password hashes/secrets/usage counters/analytics; restore new revision, don't resurrect removed protection automatically. Tags/rules/alias changes increment relevant revision. Limited grant atomically UPDATE used_count=used_count+1 WHERE used_count<max_count AND current link/domain/alias state, time, expected revision and auth context valid; RETURNING. Reject/retry fresh on no match. Reset explicit owner operation. Confirm POST replay handling; one-use strict maximum. Counts survive successful grant even if response lost. Do not reset on ordinary restore. Time Travel may rewind reservations/counters; reconcile against external evidence or disable affected links/reservations until safe.
Folder moves cycle/root unique checks; jobs claim via lease/atomic update; outbox at least once, consumers dedupe; approval exact payload+revision and status transition atomic with mutation.

## Analytics Engine event mapping (initial schema v1)
index1=link ID; blob1 domain ID, 2 public URL ID, 3 country, 4 region, 5 OS, 6 browser, 7 device, 8 referrer domain, 9 rule ID, 10 daily rotating pseudonymous ID (optional after privacy check), 11 bot classification, 12 schema version. double1=1 count, double2=processing ms, double3=HTTP status. Timestamp provider; destination attribution by rule/revision rather than raw URL. Do not persist raw IP/UA/query. Unknown explicit. Sampling weights and gaps surfaced; exact quota uses Core. Daily uniques not additive across periods. 
| Aggregate table | Columns / keys |
|---|---|
| analytics_daily | link_id,date,clicks,unique_estimate,bot_clicks; PK(link_id,date) |
| analytics_hourly | link_id,hour,clicks,bot_clicks; PK(link_id,hour) |
| analytics_dimensions | link_id,date,dimension,value,clicks; PK all dimensions before clicks |
| analytics_checkpoints | dataset PK,last_completed_at |
| analytics_quality | date,status,sampling_detected,notes; dataset/period scope as needed |
| analytics_rollup_runs | id,period_start,period_end,status,started_at,completed_at |
Rollup replace/upsert by period, not additive retry. Do not multiply all dimensions into cross-product. Extend for domain/alias/rule filtering with measured cardinality. D1 Analytics cannot enforce Core FKs; use stable IDs.

## Indexes & retention
Indexes: public_urls(domain_id,normalized_slug), links(folder_id,status),(status,updated_at,id), expires_at; redirect_rules(link_id,priority); versions(link_id,version); tags reverse lookup; folders(parent_id,normalized_name); principals trusted identity; token_hash; jobs(status,scheduled_at), outbox(published_at,created_at), deliveries(status,next_retry_at); analytics composite PK and period lookup as measured. Index writes consume D1 quota. EXPLAIN and realistic 10k seed before extra indexes. 
Event detail ~3 months; hourly and health checks 90d; completed jobs and delivery logs 30d (never drop pending/failed required recovery); audit 365d; idempotency 24h; URL reservation, config history, daily/dimension aggregate no scheduled deletion (archive if needed). D1 free capacity target warning 80%; verify actual service limits. 
Migrations: domains/principals/settings; core links/public_urls/version; permission/audit; folder/tag; rules/limits/credential; metadata/QR; jobs/outbox/idempotency; webhooks; health; optional tokens; MCP approvals. Actual dependency order must ensure referenced tables exist (folders before links FK or add FK in compatible migration); don't create unused tables prematurely. Core/analytics separate streams. Never edit applied migration. 
