import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import jsQR from 'jsqr';

export function decodeQR(image) {
  assert.equal(image.type,'image');
  assert.equal(image.mimeType,'image/png');
  const png=Buffer.from(image.data,'base64');
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  const width=png.readUInt32BE(16);
  assert.equal(width,png.readUInt32BE(20));
  assert.equal(png[24],1);
  const bytes=inflateSync(png.subarray(41,41+png.readUInt32BE(33)));
  const scanline=1+width/8;
  assert.equal(bytes.length,scanline*width);
  const rgba=new Uint8ClampedArray(width*width*4).fill(255);
  for(let y=0;y<width;y++) {
    assert.equal(bytes[y*scanline],0);
    for(let x=0;x<width;x++) {
      const index=4*(y*width+x);
      const white=bytes[y*scanline+1+(x>>3)]&(128>>(x%8));
      if(!white) rgba.fill(0,index,index+3);
    }
  }
  return jsQR(rgba,width,width)?.data;
}
