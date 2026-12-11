import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rgba, unpack, TRANSPARENT, PixelImage, linePoints, pixelPerfect,
  rectPoints, ellipsePoints, floodFill, flipH, flipV, rotate90,
} from '../../js/core/image.js';

const key = (pts) => new Set(pts.map(([x, y]) => `${x},${y}`));

test('rgba/unpack round trip', () => {
  assert.deepEqual(unpack(rgba(255, 0, 0)), [255, 0, 0, 255]);
  assert.deepEqual(unpack(rgba(1, 2, 3, 4)), [1, 2, 3, 4]);
  assert.equal(TRANSPARENT, 0);
  assert.ok(rgba(0, 0, 0, 255) > 0);
});

test('PixelImage get/set/bounds/clone', () => {
  const img = new PixelImage(3, 2);
  assert.equal(img.data.length, 6);
  img.set(1, 1, 7);
  assert.equal(img.get(1, 1), 7);
  assert.equal(img.get(-1, 0), TRANSPARENT);
  assert.equal(img.get(3, 0), TRANSPARENT);
  img.set(9, 9, 5);
  assert.ok(img.inBounds(2, 1));
  assert.ok(!img.inBounds(2, 2));
  const c = img.clone();
  c.set(0, 0, 9);
  assert.equal(img.get(0, 0), 0);
  assert.equal(c.get(1, 1), 7);
});

test('linePoints', () => {
  const p = linePoints(0, 0, 3, 1);
  assert.equal(p.length, 4);
  assert.deepEqual(p[0], [0, 0]);
  assert.deepEqual(p[3], [3, 1]);
  assert.deepEqual(linePoints(2, 2, 2, 2), [[2, 2]]);
  assert.deepEqual(linePoints(3, 0, 0, 0)[0], [3, 0]);
});

test('pixelPerfect removes L corners', () => {
  assert.deepEqual(pixelPerfect([[0, 0], [1, 0], [1, 1], [2, 1]]), [[0, 0], [1, 1], [2, 1]]);
  assert.deepEqual(pixelPerfect([[0, 0], [1, 0]]), [[0, 0], [1, 0]]);
});

test('rectPoints', () => {
  const o = rectPoints(0, 0, 2, 2, false);
  assert.equal(key(o).size, 8);
  assert.equal(o.length, 8);
  assert.equal(rectPoints(0, 0, 2, 2, true).length, 9);
  assert.equal(key(rectPoints(2, 2, 0, 0, true)).size, 9);
});

test('ellipsePoints', () => {
  const o = ellipsePoints(0, 0, 4, 4, false);
  const k = key(o);
  for (const p of ['2,0', '0,2', '4,2', '2,4']) assert.ok(k.has(p), p);
  assert.ok(!k.has('2,2'));
  assert.equal(k.size, o.length);
  const f = key(ellipsePoints(0, 0, 4, 4, true));
  assert.ok(f.has('2,2'));
  assert.ok(!f.has('0,0'));
});

test('floodFill', () => {
  const big = new PixelImage(256, 256);
  const t0 = performance.now();
  const r = floodFill(big, 0, 0, rgba(1, 2, 3));
  assert.equal(r.length, 65536);
  assert.ok(performance.now() - t0 < 200);
  assert.equal(floodFill(big, 0, 0, TRANSPARENT).length, 0);
  assert.equal(floodFill(big, -1, 0, 5).length, 0);

  const img = new PixelImage(5, 5);
  for (let i = 0; i < 5; i++) { img.set(2, i, 9); }
  const left = floodFill(img, 0, 0, 5);
  assert.equal(left.length, 10);
  for (const idx of left) assert.ok(idx % 5 < 2);
});

test('flip and rotate', () => {
  const img = new PixelImage(2, 1, new Uint32Array([1, 2]));
  assert.deepEqual([...flipH(img).data], [2, 1]);
  assert.deepEqual([...flipV(img).data], [1, 2]);
  const r = rotate90(img);
  assert.equal(r.w, 1);
  assert.equal(r.h, 2);
  assert.deepEqual([...r.data], [1, 2]); // clockwise: left pixel ends on top
  const sq = new PixelImage(2, 2, new Uint32Array([1, 2, 3, 4]));
  assert.deepEqual([...rotate90(sq).data], [3, 1, 4, 2]);
});
