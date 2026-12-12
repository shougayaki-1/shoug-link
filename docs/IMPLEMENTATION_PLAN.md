# Implementation plan — Phase 08
Plan IDs SL-001–028 correspond to GitHub issues #1–28. Native milestones are pending; milestone groups below and in issue bodies are canonical until assigned. Related work may share one PR. Tests proportionate to risk; actual outcome and UX matter.

| Release | Issues | Outcome |
|---|---|---|
| M0 | #1–3 | Bootstrap, OAuth/permissions, D1 PoCs |
| v0.1 | #4–8 | Working URL creation/edit/copy/redirect, admin, initial release |
| v0.2 | #9–12 | Classification, history, expiry/count, bulk |
| v0.3 | #13–15 | Analytics, QR, safe outbound jobs/OGP |
| v0.4 | #16–18 | Domains/aliases, conditional redirects, password |
| v0.5 | #19–21 | Health, webhooks, backups/operations |
| v0.6 | #22–27 | CLI/MCP/iOS/Raycast/browser/macOS |
| v1.0 | #28 | Integrated real-world evaluation |

- SL-001: [#1 Repository bootstrap](https://github.com/shougayaki-1/shoug-link/issues/1)
- SL-002: [#2 Cloudflare/Managed OAuth/permissions PoC](https://github.com/shougayaki-1/shoug-link/issues/2)
- SL-003: [#3 D1 integrity/quota/recovery PoC](https://github.com/shougayaki-1/shoug-link/issues/3)
- SL-004: [#4 Core schema/public URL reservations](https://github.com/shougayaki-1/shoug-link/issues/4)
- SL-005: [#5 Redirect Worker](https://github.com/shougayaki-1/shoug-link/issues/5)
- SL-006: [#6 Admin API/auth/SDK](https://github.com/shougayaki-1/shoug-link/issues/6)
- SL-007: [#7 Admin UI/PWA](https://github.com/shougayaki-1/shoug-link/issues/7)
- SL-008: [#8 Release pipeline/monitoring/first deployment](https://github.com/shougayaki-1/shoug-link/issues/8)
- SL-009: [#9 Folders/tags/search/favorites](https://github.com/shougayaki-1/shoug-link/issues/9)
- SL-010: [#10 History/diff/restore/duplicate](https://github.com/shougayaki-1/shoug-link/issues/10)
- SL-011: [#11 Expiry/exact limits](https://github.com/shougayaki-1/shoug-link/issues/11)
- SL-012: [#12 Bulk/import/export](https://github.com/shougayaki-1/shoug-link/issues/12)
- SL-013: [#13 Analytics](https://github.com/shougayaki-1/shoug-link/issues/13)
- SL-014: [#14 QR](https://github.com/shougayaki-1/shoug-link/issues/14)
- SL-015: [#15 SSRF/jobs/OGP](https://github.com/shougayaki-1/shoug-link/issues/15)
- SL-016: [#16 Domains/aliases](https://github.com/shougayaki-1/shoug-link/issues/16)
- SL-017: [#17 Conditional rules](https://github.com/shougayaki-1/shoug-link/issues/17)
- SL-018: [#18 Password protection](https://github.com/shougayaki-1/shoug-link/issues/18)
- SL-019: [#19 Health monitoring](https://github.com/shougayaki-1/shoug-link/issues/19)
- SL-020: [#20 Webhook](https://github.com/shougayaki-1/shoug-link/issues/20)
- SL-021: [#21 Backup/operations](https://github.com/shougayaki-1/shoug-link/issues/21)
- SL-022: [#22 CLI](https://github.com/shougayaki-1/shoug-link/issues/22)
- SL-023: [#23 MCP](https://github.com/shougayaki-1/shoug-link/issues/23)
- SL-024: [#24 MCP approval](https://github.com/shougayaki-1/shoug-link/issues/24)
- SL-025: [#25 iOS](https://github.com/shougayaki-1/shoug-link/issues/25)
- SL-026: [#26 Raycast/browser](https://github.com/shougayaki-1/shoug-link/issues/26)
- SL-027: [#27 macOS](https://github.com/shougayaki-1/shoug-link/issues/27)
- SL-028: [#28 Integration and release](https://github.com/shougayaki-1/shoug-link/issues/28)

Critical path: #1 → #2/#3 → #4 → #5/#6 → #7 → #8. CLI/MCP can start after API stabilization; SSRF PoC can be moved earlier. See individual issues for explicit dependencies and acceptance evidence.
PoCs: OAuth discovery, RFC8707, PKCE, refresh/revocation, wrong audience, host/preview bypass; D1 unique reservation, atomic batch and zero-row side effects, 100 concurrent limits, 10k seed/quota/recovery; SSRF and password CPU without weakening security; separate release credentials and protected trusted workflow; consistent encrypted export and isolated recovery including URL reservations and usage counts. Keep unverified affected features off.
R0/R1 trusted auto release after gates verified. R2 one owner approval for exact commit/artifact; R3 separate owner decision. No production deployment, DNS, billing, elevated privileges or destructive production operations in bootstrap. No untrusted fork code with deploy credentials. No auto DB restore.
