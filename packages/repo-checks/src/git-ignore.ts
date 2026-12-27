import { execFileSync } from 'node:child_process';

/** Evaluate repository ignore rules against synthetic paths, not file contents. */
export function ignoredPaths(cwd: string, paths: readonly string[]): Set<string> {
  if (paths.length === 0) return new Set();

  try {
    const output = execFileSync(
      'git',
      ['-c', 'core.excludesFile=', 'check-ignore', '--no-index', '-z', '--stdin'],
      { cwd, encoding: 'utf8', input: paths.join('\0') + '\0' },
    );
    return new Set(output.split('\0').filter(Boolean));
  } catch (error) {
    // git check-ignore exits 1 when no path matched. Other failures are errors.
    if (typeof error === 'object' && error !== null && 'status' in error && error.status === 1) {
      return new Set();
    }
    throw error;
  }
}
