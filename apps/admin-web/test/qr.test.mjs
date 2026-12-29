import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeQr, presets, svgUrl } from '../src/features/links/qr/qr.ts';
import { readStyle, writeStyle } from '../src/features/links/qr/saved-style.ts';

test('only supported visual settings round trip through the local style slot', () => {
  const style = presets.カード;
  assert.equal(readStyle(null), undefined);
  const privateFields = { name:'draft', logo:'private.png', url:'https://short.test/example', showUrl:true };
  assert.deepEqual(JSON.parse(writeStyle({ ...style, ...privateFields })), style);
  assert.deepEqual(readStyle(writeStyle(style)), style);
  for (const patch of [privateFields, { ink:[style.ink] }, { paper:'constructor' }, { ink:'red' },
    { border:3 }, { ecc:'q' }, { pixels:'1024' }, { pixels:16384 }]) {
    assert.throws(()=>readStyle(JSON.stringify({ ...style, ...patch })));
  }
  assert.throws(()=>readStyle('broken'));
  assert.throws(()=>writeStyle({ ...style, ink:'private' }));
});

test('QR rejects credentialed, noncanonical and unbounded inputs', () => {
  for (const input of [
    'https://owner@short.test/code', 'http://short.test/code',
    'https://short.test/code?token=secret', 'https://short.test/code#fragment',
    'https://short.test/<script>', 'https://' + 'x'.repeat(4096) + '/a',
    'https://short&copy.test/a', 'https://short"host.test/a',
  ]) assert.equal(makeQr(input), null);
});

test('the label uses the encoded public URL and adds rows outside the unchanged QR square', () => {
  const domain = [63,63,63,56].map(n=>'d'.repeat(n)).join('.')+'.test';
  const url = 'https://'+domain+'/'+'a-b_'.repeat(16);
  assert.equal(url.length,326);
  for (const shortUrl of ['https://print.test/poster', 'https://print.test/poster-01', url]) {
    const qr = makeQr(shortUrl,12,'H');
    for (const pixels of [256,512,1024,2048]) {
      const render = show=>decodeURIComponent(svgUrl(qr,pixels,'#53274B','#E5F5FF',undefined,show));
      const square = render(false), labeled = render(true);
      assert.doesNotMatch(square,/<text|print\.test/);
      assert.equal(labeled.match(/<g transform=.*?<\/g>/)[0], square.match(/<g transform=.*?<\/g>/)[0]);
      const lines = [...labeled.matchAll(/<text .*?y="(\d+)" textLength="([\d.]+)".*?>([^<]+)<\/text>/g)];
      assert.equal(lines.map(([, , ,text])=>text).join(''),shortUrl);
      const height = Number(labeled.match(/height="(\d+)"/)[1]);
      for (const [,y,length] of lines) {
        assert.ok(Number(y) > pixels && Number(y) < height);
        assert.ok(Number(length) < pixels*0.9);
      }
    }
  }
});

test('long public slug produces a graphics-only SVG with a four-module quiet zone', () => {
  const url = 'https://short.test/' + 'a'.repeat(64);
  const qr = makeQr(url);
  assert.ok(qr);
  const modules = [...qr.path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)];
  assert.ok(modules.length > 0);
  for (const [, x, y] of modules) {
    assert.ok(Number(x) >= 4 && Number(x) < qr.size - 4);
    assert.ok(Number(y) >= 4 && Number(y) < qr.size - 4);
  }
  const svg = decodeURIComponent(svgUrl(qr, 2048, '#000000'));
  assert.match(svg, /width="2048" height="2048"/);
  assert.doesNotMatch(svg, /short\.test|<script|href=/i);
});

test('QR decoration validates margins and keeps externally supplied references out of SVG', () => {
  const short = 'https://short.test/custom';
  for (const margin of [0,3,-1,1000]) assert.equal(makeQr(short,margin),null);
  const qr = makeQr(short,8,'H');
  assert.ok(qr);
  const svg = decodeURIComponent(svgUrl(qr,512,'#00483D','#FFF7E3'));
  assert.match(svg,/fill="#FFF7E3"/);
  assert.match(svg,/fill="#00483D"/);
  for (const [,x,y] of qr.path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
    assert.ok(Number(x)>=8 && Number(x)<qr.size-8);
    assert.ok(Number(y)>=8 && Number(y)<qr.size-8);
  }
  for (const logo of ['https://example.test/image.png','data:image/svg+xml,<svg/>','data:image/png;base64,abc" onload="x']) {
    assert.throws(()=>svgUrl(qr,512,'#000000','#FFFFFF',logo),/Invalid QR logo/);
  }
  assert.throws(()=>svgUrl(qr,512,'#000000" onload="invalid'),/Unsupported QR style/);
  assert.throws(()=>svgUrl(makeQr(short),512,'#000000','#FFFFFF','data:image/png;base64,YQ=='),/Invalid QR logo/);
});
