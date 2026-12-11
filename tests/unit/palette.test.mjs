import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unpack, rgba } from '../../js/core/image.js';
import { hexToColor, colorToHex, luminance, makeRamp, loadGamePalette } from '../../js/core/palette.js';

function hue([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
  if (d === 0) return 0;
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}
const dist = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };

test('hex round trip and alpha', () => {
  assert.equal(colorToHex(hexToColor('#3a5a9a')), '#3a5a9a');
  assert.equal(hexToColor('#112233'), rgba(0x11, 0x22, 0x33, 255));
  assert.equal(colorToHex(hexToColor('#11223380')), '#11223380');
});

test('hexToColor throws on bad input', () => {
  for (const bad of ['zzz', '#12', '#12345g', '', null, 42]) {
    assert.throws(() => hexToColor(bad));
  }
});

test('luminance range', () => {
  assert.equal(luminance(hexToColor('#000000')), 0);
  assert.ok(Math.abs(luminance(hexToColor('#ffffff')) - 1) < 1e-9);
});

test('makeRamp basics', () => {
  const c = hexToColor('#3a9a5a');
  const r = makeRamp(c);
  assert.equal(r.length, 5);
  assert.equal(r[2], c);
  for (let i = 1; i < r.length; i++) assert.ok(luminance(r[i]) > luminance(r[i - 1]));
  const h = hue(unpack(c));
  assert.ok(dist(hue(unpack(r[0])), 240) < dist(h, 240));
  assert.ok(dist(hue(unpack(r[4])), 60) < dist(h, 60));
});

test('makeRamp black and white stay in range', () => {
  for (const hex of ['#000000', '#ffffff']) {
    const r = makeRamp(hexToColor(hex), 7);
    assert.equal(r.length, 7);
    for (const c of r) assert.ok(Number.isInteger(c) && c >= 0 && c <= 0xffffffff);
  }
});

test('loadGamePalette validates and fetches relative url', async () => {
  const good = { name: 'x', colors: ['#000000'], ramps: [], skin: [] };
  let url;
  const ok = await loadGamePalette(async (u) => { url = u; return { ok: true, json: async () => good }; });
  assert.equal(url, 'data/palette-zombie.json');
  assert.deepEqual(ok, good);
  await assert.rejects(loadGamePalette(async () => ({ ok: false, status: 404 })), /palette/i);
  await assert.rejects(loadGamePalette(async () => ({ ok: true, json: async () => ({ colors: ['nope'] }) })), /palette/i);
  await assert.rejects(loadGamePalette(async () => ({ ok: true, json: async () => ({}) })), /palette/i);
});

test('makeRamp is luminance-monotonic over a 6x6x6 RGB grid', () => {
  const vals = [0, 51, 102, 153, 204, 255];
  const bad = [];
  for (const r of vals) for (const g of vals) for (const b of vals) {
    const c = rgba(r, g, b);
    const ramp = makeRamp(c);
    const L = ramp.map(luminance);
    const lum = luminance(c);
    const strict = lum > 0.02 && lum < 0.9;
    const ok = ramp[2] === c && L.every((x, i) => i === 0 || (strict ? x > L[i - 1] : x >= L[i - 1]));
    if (!ok) bad.push(colorToHex(c));
  }
  assert.deepEqual(bad, []);
});

test('makeRamp of a grey stays grey', () => {
  for (const c of makeRamp(hexToColor('#808080'))) {
    const [r, g, b] = unpack(c);
    assert.ok(r === g && g === b, colorToHex(c));
  }
});

test('makeRamp shadow hue near 0 moves toward 240 along the short arc', () => {
  const r = makeRamp(hexToColor('#ff0010'));
  const h0 = hue(unpack(r[2]));
  const h1 = hue(unpack(r[1]));
  const h2 = hue(unpack(r[0]));
  assert.ok(dist(h1, 240) < dist(h0, 240));
  assert.ok(dist(h2, 240) < dist(h1, 240));
});
