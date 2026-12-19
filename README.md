# Shoug Link

Self-hosted, single-owner link management on Cloudflare Workers and D1. Public source code, private management and data.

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
may use a separate toolchain. The first package is repository tooling,
not a runnable link service. No Cloudflare account, credentials, or deploy
steps are needed for these checks.

Design baseline: `docs/MASTER_SPEC.md`, `docs/ADR_INDEX.md`, `docs/IMPLEMENTATION_PLAN.md`. Follow `AGENTS.md`. Start with SL-001–003; no production deployment until release gates are verified.

License: MIT.

Status: planning / bootstrap; not yet deployed.

## Detailed design

See [docs/design/README.md](docs/design/README.md) for the full phase-by-phase implementation handoff, decision rationale, and verification backlog. Read the relevant design before working on an issue.
