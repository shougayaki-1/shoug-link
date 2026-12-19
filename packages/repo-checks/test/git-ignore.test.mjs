import { deepEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ignoredPaths } from '../dist/git-ignore.js';

const repository = fileURLToPath(new URL('../../../', import.meta.url));

test('credential files, local database and generated artifacts stay ignored', () => {
  const privateOrGenerated = [
    '.env',
    '.env.local',
    'apps/admin-worker/.dev.vars.staging',
    'apps/redirect-worker/.wrangler/state/core.sqlite',
    'packages/database/local.sqlite-wal',
    'backups/synthetic-core.sql',
    'private/synthetic-links.json',
    'fixture.pem',
    'packages/repo-checks/dist/git-ignore.js',
    'node_modules/.modules.yaml',
  ];
  const templates = ['.env.example', 'apps/admin-worker/.dev.vars.example', 'pnpm-lock.yaml'];
  deepEqual(ignoredPaths(repository, [...privateOrGenerated, ...templates]), new Set(privateOrGenerated));
});

test('git reporting no matches is a normal outcome', () => {
  deepEqual(ignoredPaths(repository, ['.env.example', 'pnpm-lock.yaml']), new Set());
});
