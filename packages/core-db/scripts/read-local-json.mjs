// Accept bounded, redacted JSON only on stdin. Never echo a parse error or input.
export async function readLocalJson() {
  if (process.argv.length !== 2 || process.stdin.isTTY) throw Error('Expected stdin');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw Error('Oversized input');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
