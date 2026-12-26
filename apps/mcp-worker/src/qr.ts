import {encode} from 'uqr';

const u32=(n:number)=>[n>>>24,(n>>>16)&255,(n>>>8)&255,n&255];

// PNG uses a CRC over the four-byte chunk name followed by its bytes.
function chunk(name:string,bytes:number[]) {
  const data=[...new TextEncoder().encode(name),...bytes];
  let crc=0xffffffff;
  for (const byte of data) {
    crc^=byte;
    for (let i=0;i<8;i++) crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  return [...u32(bytes.length),...data,...u32(~crc)];
}

// Only a canonical public reservation can reach this function. A fixed
// eight-pixel module fits a one-bit grayscale PNG without scanline padding.
export async function qrPng(shortUrl:string) {
  const {data,size}=encode(shortUrl,{ecc:'M',border:4});
  const width=size*8;
  const pixels=new Uint8Array((size+1)*width);
  for (let y=0;y<width;y++) {
    const row=data[Math.floor(y/8)]!;
    for (let x=0;x<size;x++) pixels[y*(size+1)+x+1]=row[x]?0:255;
  }
  const compressed=new Response(pixels).body!.pipeThrough(new CompressionStream('deflate'));
  const png=[
    137,80,78,71,13,10,26,10,
    ...chunk('IHDR',[...u32(width),...u32(width),1,0,0,0,0]),
    ...chunk('IDAT',Array.from(new Uint8Array(await new Response(compressed).arrayBuffer()))),
    ...chunk('IEND',[]),
  ];
  return btoa(String.fromCharCode(...png));
}
