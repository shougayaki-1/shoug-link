# Shoug Link

Self-hosted, single-owner link management on Cloudflare Workers and D1. Public source code, private management and data.

日常の使い方は管理画面の「設定」→「使い方」から確認できます。
利用できる操作に合わせて表示され、リンク作成、検索、QR、入出力、キー操作
などの手順を開けます。未接続の画面でも利用できる説明だけを表示します。

## Development

Use Node 24 LTS (24.12.0 or newer in the 24.x series) and the exact pnpm
version from `package.json` (`corepack enable` enables the `pnpm` command
when Corepack is available). From a fresh Git clone:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
```

`pnpm check` runs workspace type checking, build and tests. To run the
steps separately: `pnpm typecheck`, `pnpm build`, then `pnpm test`.
New TypeScript packages go in `apps/*`, `packages/*` or `clients/*`;
add their build/check scripts when they contain real code. Native clients
may use a separate toolchain. The workspace contains Admin, Redirect,
Jobs and MCP Workers, the management UI, shared packages and clients.
The checks use synthetic fixtures and require no Cloudflare account.

Run the signed management and redirect flows in Chromium on a clean
checkout after the checks above. Install Chromium if necessary.

```sh
pnpm --filter @shoug-link/admin-web exec playwright install chromium
pnpm --filter @shoug-link/admin-web test:browser
pnpm build:evidence
```

See the [PR inventory and acceptance record](docs/verification/integrated-prs.md)
for dependencies, test scope, rollout constraints and pending owner decisions.

## Recovery and capacity

Start with the [incident guide](docs/operations/README.md) to identify
the affected service, decide when to stop, and check readiness to resume.

Run `node packages/core-db/scripts/drill-recovery.mjs` for a self-contained
recovery rehearsal with synthetic Core and Analytics data. See the
[operations guide](docs/operations/recovery.md) for daily backup checks,
D1 usage warnings and the steps for investigating data loss.

Design baseline: `docs/MASTER_SPEC.md`, `docs/ADR_INDEX.md`, `docs/IMPLEMENTATION_PLAN.md`. Follow `AGENTS.md`. Start with SL-001–003; no production deployment until release gates are verified.

License: MIT.

Status: integration candidate. Production release, live Access/OAuth
acceptance and hosted D1 recovery remain pending. Keep gated features off.

## Detailed design

See [docs/design/README.md](docs/design/README.md) for the full phase-by-phase implementation handoff, decision rationale, and verification backlog. Read the relevant design before working on an issue.
