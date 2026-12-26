import { writeFile } from 'node:fs/promises';
import { crc32, deflateSync } from 'node:zlib';
import { encode, renderSVG } from 'uqr';
import { CliError } from './errors.js';

const options = { ecc: 'M', border: 4 } as const;

function chunk(type: string, data: Buffer) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4, 'ascii');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

// A grayscale PNG with integer module widths. Avoid a native rasterizer for a binary matrix.
function png(text: string) {
  const { size, data } = encode(text, options);
  const scale = Math.floor(512 / size);
  const pixels = scale * size;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(pixels);
  header.writeUInt32BE(pixels, 4);
  header[8] = 8;
  const stride = pixels + 1;
  const image = Buffer.alloc(pixels * stride);
  for (const [y, row] of data.entries()) {
    for (const [x, dark] of row.entries()) {
      if (dark) continue;
      for (let i = 0; i < scale; i++) {
        const index = (y * scale + i) * stride + 1 + x * scale;
        image.fill(255, index, index + scale);
      }
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(image)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

export async function saveQr(shortUrl: string, path: string) {
  if (!/\.(png|svg)$/i.test(path)) throw new CliError('usage');
  try {
    const content = /\.png$/i.test(path) ? png(shortUrl) : renderSVG(shortUrl, options);
    await writeFile(path, content, { flag: 'wx', mode: 0o600 });
  } catch {
    throw new CliError('file');
  }
}
