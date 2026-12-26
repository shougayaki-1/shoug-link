import { deepEqual, equal, notEqual, throws } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { buildEvidence } from '../dist/build-evidence.js';

test('build evidence is stable, tracks bytes and rejects ambiguous checkouts', t => {
  const root = mkdtempSync(join(tmpdir(), 'shoug-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(path, content) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const commit = message => git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', 'commit', '--quiet', '-m', message);
  git('init', '--quiet');
  write('.gitignore', 'dist/\n');
  write('pnpm-lock.yaml', 'lockfileVersion: "9.0"');
  write('packages/core-db/migrations/0001_base.sql', 'SELECT 1;');
  write('packages/analytics-db/migrations/0001_rollups.sql', 'SELECT 2;');
  git('add', '.');
  commit('synthetic fixture');
  const sha = git('rev-parse', 'HEAD');
  write('apps/admin-web/dist/index.html', '<main>Example</main>');
  write('apps/admin-web/dist/assets/app.js', 'first');
  for (const path of ['apps/admin-worker', 'apps/redirect-worker', 'apps/jobs-worker', 'apps/mcp-worker',
    'packages/access', 'packages/outbound-policy', 'packages/webhooks', 'packages/core-db', 'packages/analytics-db']) {
    write(path + '/dist/index.js', 'export {};');
  }
  write('packages/admin-contract/dist/links.js', 'export {};');
  const original = buildEvidence(root, sha);
  equal(original.commit, sha);
  equal(original.inputs.coreMigrations.version, '0001');
  equal(original.inputs.analyticsMigrations.version, '0001');
  notEqual(original.inputs.coreMigrations.sha256, original.inputs.analyticsMigrations.sha256);
  deepEqual(buildEvidence(root), original);
  throws(() => buildEvidence(root, '0'.repeat(40)), /SHA mismatch/);
  write('apps/admin-web/dist/assets/app.js', 'other');
  const changed = buildEvidence(root);
  notEqual(changed.inputsSha256, original.inputsSha256);
  notEqual(changed.inputs.adminWeb.sha256, original.inputs.adminWeb.sha256);
  deepEqual(changed.inputs.adminWorker, original.inputs.adminWorker);
  write('apps/mcp-worker/dist/index.js', 'export const version = 2;');
  notEqual(buildEvidence(root).inputs.mcpWorker.sha256, original.inputs.mcpWorker.sha256);
  for (const [stream, name] of [['core-db','0003_gap.sql'], ['analytics-db','0001_duplicate.sql']]) {
    const bad = 'packages/' + stream + '/migrations/' + name;
    write(bad, 'SELECT 1;');
    git('add', bad);
    commit('synthetic journal drift');
    throws(() => buildEvidence(root), new RegExp('migration version in ' + stream));
    git('rm', '--quiet', bad);
    commit('restore synthetic journal');
  }
  const entry = join(root, 'apps/admin-worker/dist/index.js');
  rmSync(entry);
  throws(() => buildEvidence(root), /Missing entry point/);
  symlinkSync(join(root, 'pnpm-lock.yaml'), entry);
  throws(() => buildEvidence(root), /symlink/);
  write('pnpm-lock.yaml', 'uncommitted');
  throws(() => buildEvidence(root), /Uncommitted/);
});
