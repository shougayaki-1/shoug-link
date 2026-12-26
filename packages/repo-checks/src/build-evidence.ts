import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function sha256(input: Buffer | string) {
  return createHash('sha256').update(input).digest('hex');
}

// Use repository-relative paths with fixed separators and binary file hashes.
// Keep filenames and file contents out of the public summary.
function inventory(root: string, directory: string) {
  const files: [string, string][] = [];
  function visit(path: string) {
    const absolute = join(root, path);
    const stat = lstatSync(absolute);
    if (stat.isDirectory()) {
      for (const name of readdirSync(absolute).sort()) visit(path + '/' + name);
    } else if (stat.isFile()) {
      files.push([path, sha256(readFileSync(absolute))]);
    } else {
      throw new Error('Unexpected symlink or special file in build inputs');
    }
  }
  visit(directory);
  return files;
}

function artifact(root: string, directory: string, entry: string) {
  const files = inventory(root, directory);
  if (!files.some(([path]) => path === directory + '/' + entry)) {
    throw new Error('Missing entry point for ' + directory);
  }
  return { files: files.length, sha256: sha256(JSON.stringify(files)) };
}

export function buildEvidence(root: string, expectedSha?: string) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const commit = git('rev-parse', '--verify', 'HEAD');
  if (expectedSha !== undefined && expectedSha !== commit) throw new Error('Checkout SHA mismatch');
  if (git('status', '--porcelain', '--untracked-files=normal')) throw new Error('Uncommitted source changes');

  const migrations = inventory(root, 'packages/core-db/migrations');
  const versions = migrations.map(([path]) => /^packages\/core-db\/migrations\/(\d{4})_[a-z0-9_]+\.sql$/.exec(path)?.[1]);
  if (!versions.length || versions.includes(undefined) || new Set(versions).size !== versions.length) {
    throw new Error('Missing or ambiguous Core migration version');
  }
  const inputs = {
    adminWeb: artifact(root, 'apps/admin-web/dist', 'index.html'),
    adminWorker: artifact(root, 'apps/admin-worker/dist', 'index.js'),
    redirectWorker: artifact(root, 'apps/redirect-worker/dist', 'index.js'),
    adminContract: artifact(root, 'packages/admin-contract/dist', 'links.js'),
    coreDb: artifact(root, 'packages/core-db/dist', 'index.js'),
    coreMigrations: { version: versions.at(-1), sha256: sha256(JSON.stringify(migrations)) },
    lockfile: sha256(readFileSync(join(root, 'pnpm-lock.yaml'))),
  };
  return { schemaVersion: 1, kind: 'build-evidence', commit, inputs, inputsSha256: sha256(JSON.stringify(inputs)) };
}

if (import.meta.main) {
  console.log(JSON.stringify(buildEvidence(process.cwd(), process.env.GITHUB_SHA), null, 2));
}
