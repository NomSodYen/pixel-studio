import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { encodePng, crc32 } from '../../js/core/png.js';
import { PixelImage, rgba } from '../../js/core/image.js';

test('crc32 of "123456789" is cbf43926', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('encodePng: every byte comes back exact, incl. alpha 0,1,37,128,254,255', async () => {
  const img = new PixelImage(3, 2);
  const px = [
    [0, 0, rgba(10, 20, 30, 0)], [1, 0, rgba(255, 0, 0, 1)], [2, 0, rgba(0, 255, 0, 37)],
    [0, 1, rgba(0, 0, 255, 128)], [1, 1, rgba(201, 77, 3, 254)], [2, 1, rgba(1, 2, 3, 255)],
  ];
  for (const [x, y, c] of px) img.set(x, y, c);
  const png = await encodePng(img);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const dv = new DataView(png.buffer, png.byteOffset);
  let o = 8;
  const chunks = {};
  const idat = [];
  while (o < png.length) {
    const len = dv.getUint32(o);
    const type = String.fromCharCode(...png.subarray(o + 4, o + 8));
    const data = png.subarray(o + 8, o + 8 + len);
    assert.equal(dv.getUint32(o + 8 + len), crc32(png.subarray(o + 4, o + 8 + len)), `crc ${type}`);
    if (type === 'IDAT') idat.push(data); else chunks[type] = data;
    o += 12 + len;
  }
  assert.ok('IEND' in chunks);
  const ih = new DataView(chunks.IHDR.buffer, chunks.IHDR.byteOffset);
  assert.equal(ih.getUint32(0), 3); assert.equal(ih.getUint32(4), 2);
  assert.deepEqual([...chunks.IHDR.subarray(8)], [8, 6, 0, 0, 0]);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  assert.equal(raw.length, 2 * (1 + 12));
  const want = [];
  for (let y = 0; y < 2; y++) {
    want.push(0);
    for (let x = 0; x < 3; x++) { const c = img.get(x, y); want.push(c & 255, (c >>> 8) & 255, (c >>> 16) & 255, c >>> 24); }
  }
  assert.deepEqual([...raw], want);
  assert.deepEqual([...raw.subarray(1 + 4 * 2, 1 + 4 * 3)], [0, 255, 0, 37]); // alpha 37 untouched
});
