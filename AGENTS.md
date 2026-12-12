# AGENTS.md

## Purpose and source of truth
Deliver a genuinely useful personal link manager, not green tests for their own sake. Read docs/MASTER_SPEC.md, docs/IMPLEMENTATION_PLAN.md and docs/ADR_INDEX.md before work. Use approved requirements as baseline; document meaningful changes and conflicts. Ask only when a consequential choice cannot be safely inferred.

## Engineering
- Solve root causes, inspect actual behavior, and keep changes maintainable. Avoid premature abstractions and placeholder features presented as complete.
- For UI work, launch and exercise the app at representative desktop/mobile widths where possible. Check the real workflow, not only snapshots. Report what was actually observed; disclose limitations.
- Test proportionally to risk. No fixed coverage gate; no redundant tests solely to raise coverage. Do not weaken assertions to hide a bug. Security, persistence, redirect semantics and concurrency require meaningful negative and integration tests.
- Fast local checks during work, affected PR checks, broader regression on integration/release. Do not create a separate Issue or PR for every trivial change. Use worktree for isolated/parallel work; avoid overwriting user changes.
- Follow pnpm locked dependencies, TypeScript validation, shared contracts and migration compatibility. Never rewrite applied migrations. Avoid unnecessary infrastructure and libraries.

## Security and public repository
- Never commit real registered URLs, personal data, credentials, access logs, backups, private deployment configuration or unredacted screenshots. Use synthetic fixtures. Do not run untrusted PR code with secrets or on home runners.
- Access JWT and authorization checks are mandatory; no bypass to make tests pass. Fixed API keys disabled unless explicitly approved. MCP cannot access DB directly or bypass approval.
- Do not enable arbitrary outbound fetch, password protection or strict limit features until corresponding PoC/security gates pass. Fail closed for unverified access constraints; analytics is best effort.
- Use official current documentation for Cloudflare, OAuth, GitHub and libraries. Record evidence and any deviations; do not claim unrun tests or real deployment success.

## Delivery and owner burden
- Handle implementation, appropriate tests, PR preparation, review, documentation, staging and eligible releases automatically within configured permissions. Combine small changes. Report outcomes, not exhaustive process logs.
- R0/R1 automatic only after verified trusted release route. R2 owner approval once for exact release commit. R3 (DNS, billing, destructive production operations, privilege/secret changes) explicit approval. Initial public deployment needs approval. No automated DB restore or billing upgrade. Never grant yourself elevated access or modify gates to bypass approval.
- If blocked by login/secret/approval, provide the smallest exact owner action needed without requesting secret values in chat. Continue independent local work.
- Done means user outcome achieved, actual behavior checked, proportionate tests pass, risks/residual issues disclosed. State commit/PR and deployment status accurately.

## Detailed design handoff
Read docs/design/README.md and the relevant phase detail before starting each issue. The GitHub repository is the design source of truth; do not assume access to the original chat. Record significant implementation decisions, actual PoC evidence and deviations in the repository. Later approved revisions override earlier proposals. Keep public documentation free of personal data and live credentials.
