import test from 'node:test';
import assert from 'node:assert/strict';
import { rgba } from '../../js/core/image.js';
import { SHEET } from '../../js/core/sheet-spec.js';
import { createCharacter, ownCel, makeCharLayer } from '../../js/core/anim.js';
import { validGameId, gameStrip, buildGameSheet, metaText, gameFileName } from '../../js/core/sheet-export.js';
import { encodePng, crc32 } from '../../js/core/png.js';
import { BUILD } from '../../js/version.js';

const RED = rgba(255, 0, 0);
const BLUE = rgba(0, 0, 255);
const mk = (name = 'walker', opts = {}) => createCharacter({ name, ...opts });
const draw = (doc, key, x, y, c = RED, layer = 0) => ownCel(doc.layers[layer], key).set(x, y, c);
const at = (img, x, y) => img.get(x, y);
const opaqueCount = (img, x0, y0, w, h) => {
  let n = 0;
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if ((img.get(x, y) >>> 24) !== 0) n++;
  return n;
};

test('row order of the metadata', () => {
  const { meta } = buildGameSheet([{ doc: mk(), id: 'walker' }]);
  assert.equal(meta.rows.length, 40);
  assert.equal(meta.rows[0], 'idle_down');
  assert.equal(meta.rows[10], 'walk_right');
  assert.equal(meta.rows[39], 'death_down_left');
  assert.equal(meta.format, 'pixel-studio-sheet');
  assert.equal(meta.version, 1);
  assert.equal(meta.app, BUILD);
  assert.equal(meta.frame, 32);
  assert.equal(meta.cols, 6);
  assert.deepEqual(meta.origin, [16, 29]);
  assert.deepEqual(meta.dirs, SHEET.dirs);
  assert.deepEqual(meta.anims, SHEET.anims);
});

test('a pixel lands at its cell, and a linked direction is an exact x -> 31 - x flip', () => {
  const doc = mk();
  draw(doc, 'walk/right/1', 3, 4);
  const s = gameStrip(doc);
  assert.equal(s.w, 192);
  assert.equal(s.h, 1280);
  assert.equal(at(s, 35, 324), RED);
  assert.equal(at(s, 60, 452), RED); // left (row 14) = right flipped: 1*32 + 28, 14*32 + 4
  assert.equal(opaqueCount(s, 0, 0, 192, 1280), 2);
  const { meta } = buildGameSheet([{ doc, id: 'walker' }]);
  assert.ok(meta.strips[0].mirrored.includes('left'));
  assert.deepEqual(meta.strips[0].mirrored, ['up_left', 'left', 'down_left']);
});

test('an unlinked direction exports its own pixels and is not listed as mirrored', () => {
  const doc = mk();
  doc.sheet.unlinked = ['up_left'];
  draw(doc, 'idle/up_right/0', 3, 4);
  draw(doc, 'idle/up_left/0', 9, 9, BLUE);
  const s = gameStrip(doc);
  const row = SHEET.anims.indexOf('idle') * 8 + SHEET.dirs.indexOf('up_left');
  assert.equal(at(s, 9, row * 32 + 9), BLUE);
  assert.equal(opaqueCount(s, 0, row * 32, 32, 32), 1);
  const { meta } = buildGameSheet([{ doc, id: 'walker' }]);
  assert.deepEqual(meta.strips[0].mirrored, ['left', 'down_left']);
});

test('all8 documents list no mirrored directions', () => {
  const doc = mk('x', { dirMode: 'all8' });
  assert.deepEqual(buildGameSheet([{ doc, id: 'x' }]).meta.strips[0].mirrored, []);
});

test('a hidden layer is absent and opacity is ignored', () => {
  const doc = mk();
  doc.layers.push(makeCharLayer(doc, 'two'));
  doc.layers.push(makeCharLayer(doc, 'three'));
  draw(doc, 'idle/down/0', 1, 1, RED, 0);
  draw(doc, 'idle/down/0', 2, 2, BLUE, 1);
  draw(doc, 'idle/down/0', 3, 3, RED, 2);
  doc.layers[1].visible = false;
  doc.layers[2].opacity = 0.5;
  const s = gameStrip(doc);
  assert.equal(at(s, 2, 2), 0);
  assert.equal(at(s, 3, 3), RED);
  assert.equal(s.data[3 * 192 + 3] >>> 24, 255);
});

test('unused cells are transparent: human walk has 4 frames, animal walk 6', () => {
  const human = mk('h');
  const animal = mk('a', { template: 'animal' });
  for (let i = 0; i < 6; i++) { draw(human, `walk/down/${i}`, 0, 0); draw(animal, `walk/down/${i}`, 0, 0); }
  const hs = gameStrip(human);
  const as = gameStrip(animal);
  const row = 1 * 8;
  for (let c = 0; c < 4; c++) assert.equal(at(hs, c * 32, row * 32), RED);
  assert.equal(opaqueCount(hs, 4 * 32, row * 32, 64, 32), 0);
  assert.equal(opaqueCount(hs, 0, row * 32, 192, 32), 4);
  assert.equal(opaqueCount(as, 0, row * 32, 192, 32), 6);
  const { meta } = buildGameSheet([{ doc: human, id: 'h' }, { doc: animal, id: 'a' }]);
  assert.deepEqual(meta.strips[0].frames, { idle: 4, walk: 4, attack: 6, hurt: 3, death: 6 });
  assert.deepEqual(meta.strips[1].frames, { idle: 4, walk: 6, attack: 6, hurt: 3, death: 6 });
  assert.equal(meta.strips[0].template, 'human');
  assert.equal(meta.strips[1].template, 'animal');
});

test('several strips go left to right in entry order', () => {
  const a = mk('a');
  const b = mk('b');
  draw(a, 'idle/down/0', 5, 6, RED);
  draw(b, 'idle/down/0', 5, 6, BLUE);
  const { img, meta } = buildGameSheet([{ doc: a, id: 'aa' }, { doc: b, id: 'bb' }]);
  assert.equal(img.w, 384);
  assert.equal(img.h, 1280);
  assert.equal(at(img, 5, 6), RED);
  assert.equal(at(img, 192 + 5, 6), BLUE);
  assert.deepEqual(meta.strips.map((s) => [s.id, s.x, s.name]), [['aa', 0, 'a'], ['bb', 192, 'b']]);
});

test('validGameId', () => {
  for (const ok of ['walker', 'brute_magic', 'a', 'z9_', 'a'.repeat(32)]) assert.ok(validGameId(ok), ok);
  for (const bad of ['Walker', '9a', 'a-b', '', 'a'.repeat(33), '_a', 'a b', 'ก', null, undefined]) assert.ok(!validGameId(bad), String(bad));
});

test('metaText is pure ASCII JSON that parses back to the Thai name', () => {
  const { meta } = buildGameSheet([{ doc: mk('ซอมบี้ 😀'), id: 'walker' }]);
  const t = metaText(meta);
  assert.ok(/^[\x00-\x7e]*$/.test(t));
  assert.ok(t.includes('\\u0e0b'));
  assert.deepEqual(JSON.parse(t), JSON.parse(JSON.stringify(meta)));
  assert.equal(JSON.parse(t).strips[0].name, 'ซอมบี้ 😀');
  assert.equal(metaText({ x: '\x7f' }), '{"x":"\\u007f"}');
});

test('gameFileName', () => {
  const d = new Date(2026, 11, 5, 13, 0);
  assert.equal(gameFileName([{ id: 'walker' }], d), 'walker.png');
  assert.equal(gameFileName([{ id: 'a' }, { id: 'b' }], d), 'pixel-studio-game-20261205.png');
});

// ---- PNG tEXt ----
function chunksOf(png) {
  const dv = new DataView(png.buffer, png.byteOffset);
  const out = [];
  let o = 8;
  while (o < png.length) {
    const len = dv.getUint32(o);
    const type = String.fromCharCode(...png.subarray(o + 4, o + 8));
    assert.equal(dv.getUint32(o + 8 + len), crc32(png.subarray(o + 4, o + 8 + len)), `crc ${type}`);
    out.push({ type, data: png.subarray(o + 8, o + 8 + len) });
    o += 12 + len;
  }
  return out;
}

test('encodePng with text: IHDR, tEXt, IDAT, IEND, valid CRCs', async () => {
  const { img, meta } = buildGameSheet([{ doc: mk('ซอมบี้'), id: 'walker' }]);
  const png = await encodePng(img, { text: { 'pixel-studio': metaText(meta) } });
  const cs = chunksOf(png);
  assert.deepEqual(cs.map((c) => c.type), ['IHDR', 'tEXt', 'IDAT', 'IEND']);
  const t = cs[1].data;
  const zero = t.indexOf(0);
  assert.equal(String.fromCharCode(...t.subarray(0, zero)), 'pixel-studio');
  assert.equal(JSON.parse(String.fromCharCode(...t.subarray(zero + 1))).strips[0].id, 'walker');
});

test('encodePng without text writes no tEXt chunk and is unchanged', async () => {
  const { img } = buildGameSheet([{ doc: mk(), id: 'walker' }]);
  const a = await encodePng(img);
  const b = await encodePng(img, {});
  const c = await encodePng(img, { text: {} });
  assert.deepEqual(chunksOf(a).map((x) => x.type), ['IHDR', 'IDAT', 'IEND']);
  assert.deepEqual(b, a);
  assert.deepEqual(c, a);
});

test('encodePng throws on non-Latin-1 text or keyword', async () => {
  const { img } = buildGameSheet([{ doc: mk(), id: 'walker' }]);
  await assert.rejects(() => encodePng(img, { text: { k: 'ซอม' } }));
  await assert.rejects(() => encodePng(img, { text: { 'ก': 'x' } }));
  await assert.rejects(() => encodePng(img, { text: { '': 'x' } }));
});
