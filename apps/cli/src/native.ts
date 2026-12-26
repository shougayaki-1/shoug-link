import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, open, readFile, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createSession, profile } from './oauth.js';
import { CliError } from './errors.js';

function invoke(executable: string, args: string[], input?: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      shell: false, windowsHide: true, timeout: 15_000,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore'],
    });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error()));
    child.stdin?.once('error', reject);
    if (input !== undefined) child.stdin?.end(input);
  });
}

function openBrowser(url: string) {
  if (process.platform === 'darwin') return invoke('/usr/bin/open', [url]);
  if (process.platform === 'linux') return invoke('/usr/bin/xdg-open', [url]);
  if (process.platform === 'win32') return invoke('C:\\Windows\\explorer.exe', [url]);
  return Promise.reject(new CliError('callback'));
}

export async function copy(shortUrl: string) {
  if (process.platform === 'darwin') return invoke('/usr/bin/pbcopy', [], shortUrl);
  if (process.platform === 'win32') return invoke('C:\\Windows\\System32\\clip.exe', [], shortUrl);
  if (process.platform === 'linux') {
    return process.env.WAYLAND_DISPLAY ? invoke('/usr/bin/wl-copy', [], shortUrl) :
      invoke('/usr/bin/xclip', ['-selection', 'clipboard'], shortUrl);
  }
  throw new CliError('clipboard');
}

export async function stdin() {
  const chunks: Buffer[] = [];
  let remaining = 16386;
  for await (const chunk of process.stdin) {
    remaining -= chunk.length;
    if (remaining < 0) throw new CliError('usage');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)).replace(/\r?\n$/, '');
}

async function load(directory: string) {
  try {
    const path = join(directory, 'client.json');
    const dir = await lstat(directory);
    const file = await lstat(path);
    if (!dir.isDirectory() || !file.isFile() || file.size > 8192) throw new CliError('profile');
    if (process.getuid && [dir, file].some(entry => entry.uid !== process.getuid!() || (entry.mode & 0o022))) {
      throw new CliError('profile');
    }
    return profile(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    throw new CliError('profile');
  }
}

// Keep the whole command exclusive: never perform a replay under another login.
// A crash leaves an empty sentinel, never credentials. Do not automatically steal locks.
export async function exclusive<T>(directory: string, operation: () => Promise<T>): Promise<T> {
  const path = join(directory, 'session.lock');
  const lock = await open(path, 'wx', 0o600).catch(() => { throw new CliError('locked'); });
  try {
    return await operation();
  } finally {
    await lock.close();
    await unlink(path);
  }
}

export async function withSession(task: (session: ReturnType<typeof createSession>) => Promise<void>) {
  const directory = join(homedir(), '.shoug-link');
  const p = await load(directory);
  await exclusive(directory, async () => {
    const account = createHash('sha256').update(JSON.stringify(p)).digest('hex');
    const store = await import('@napi-rs/keyring')
      .then(({ AsyncEntry }) => new AsyncEntry('org.shoug.link.cli.staging', account,
        { linux: { store: 'secret-service' } }))
      .catch(() => { throw new CliError('store'); });
    await task(createSession(p, store, openBrowser));
  });
}
