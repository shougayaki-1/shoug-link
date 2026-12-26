// Opt-in local capacity measurement. Generates unrelated random inputs, never
// accepts a password or verifier, and reports only aggregate CPU/wall time.
import { argon2Sync, randomBytes } from 'node:crypto';
import { cpuUsage } from 'node:process';

const samples = 12;
const implementations = {
  argon2id: (message, nonce) => argon2Sync('argon2id', {
    message, nonce, parallelism: 1, memory: 19 * 1024, passes: 2, tagLength: 32,
  }),
  async pbkdf2Sha256(message, salt) {
    const key = await crypto.subtle.importKey('raw', message, 'PBKDF2', false, ['deriveBits']);
    return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600_000 }, key, 256);
  },
};

function summary(values) {
  values.sort((a, b) => a - b);
  const ms = x => Number(x.toFixed(2));
  return { min: ms(values[0]), median: ms((values[5] + values[6]) / 2), max: ms(values.at(-1)) };
}

for (const [name, derive] of Object.entries(implementations)) {
  const cpu = [], wall = [];
  await derive(randomBytes(32), randomBytes(16));
  for (let sample = 0; sample < samples; sample++) {
    const message = randomBytes(32), salt = randomBytes(16);
    const before = cpuUsage(), start = performance.now();
    const value = await derive(message, salt);
    const duration = performance.now() - start;
    const elapsed = cpuUsage(before);
    if (value.byteLength !== 32) throw Error('Unexpected derivation size');
    wall.push(duration);
    cpu.push((elapsed.user + elapsed.system) / 1000);
  }
  console.log(JSON.stringify({ runtime: process.version, name, samples, cpuMs: summary(cpu), wallMs: summary(wall) }));
}
