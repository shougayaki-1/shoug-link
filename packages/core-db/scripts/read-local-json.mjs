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
  const text = new TextDecoder('utf-8', { fatal:true, ignoreBOM:true }).decode(Buffer.concat(chunks));
  let retained = 0;
  const data = JSON.parse(text, (_, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) retained += Object.keys(value).length;
    return value;
  });

  // In valid JSON each colon outside a string introduces one object member.
  // JSON.parse keeps only the last value for a repeated (even escaped) name.
  let declared = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === '\\') i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ':') declared++;
  }
  if (retained !== declared) throw Error('Duplicate JSON key');
  return data;
}
