import test from 'node:test';
import assert from 'node:assert/strict';
import { PixelImage, rgba, flipH } from '../../js/core/image.js';
import { SHEET } from '../../js/core/sheet-spec.js';
import {
  HOME_FRAME, framesIn, frameKeys, isFrameKey, createCharacter, setFrame, frameImage, prevFrameKey,
  cellState, setCelData, ownCel, peekCel, linkSource, isLinkedFrame, isCharacter, parseFrameKey, poseKeys,
} from '../../js/core/anim.js';
import { createDoc, addLayer, flatten } from '../../js/core/doc.js';

const RED = rgba(255, 0, 0);

test('sheet spec is deep-frozen', () => {
  assert.ok(Object.isFrozen(SHEET) && Object.isFrozen(SHEET.templates.human.walk) && Object.isFrozen(SHEET.dirs));
  assert.deepEqual(SHEET.origin, [16, 29]);
});

test('counts and keys', () => {
  assert.equal(framesIn('human', 'walk'), 4);
  assert.equal(framesIn('animal', 'walk'), 6);
  assert.equal(frameKeys('human').length, 184);
  assert.equal(frameKeys('animal').length, 200);
  assert.equal(frameKeys('human')[0], 'idle/down/0');
  assert.equal(frameKeys('human')[23], 'idle/down_right/0');
  assert.equal(isFrameKey('human', 'walk/right/4'), false);
  assert.equal(isFrameKey('animal', 'walk/right/5'), true);
  assert.equal(isFrameKey('human', 'walk/sideways/0'), false);
  assert.deepEqual(parseFrameKey('walk/right/2'), { anim: 'walk', dir: 'right', index: 2 });
  assert.equal(parseFrameKey('nope'), null);
  assert.equal(isFrameKey('human', 'walk/right/01'), false);
  assert.equal(isFrameKey('human', 'walk/right/1'), true);
  assert.deepEqual(poseKeys('human', 'hurt', 'up'), ['hurt/up/0', 'hurt/up/1', 'hurt/up/2']);
});

test('createCharacter shape', () => {
  const d = createCharacter({});
  assert.equal(typeof d.id, 'string');
  assert.equal(d.name, 'Untitled');
  assert.equal(d.kind, 'character');
  assert.equal(isCharacter(d), true);
  assert.equal(d.w, 32);
  assert.equal(d.h, 32);
  assert.equal(d.layers.length, 1);
  assert.equal(d.layers[0].name, 'เลเยอร์ 1');
  assert.equal(d.active, 0);
  assert.equal(d.frame, HOME_FRAME);
  assert.equal(d.gameId, '');
  assert.deepEqual(d.sheet, { template: 'human', dirMode: 'mirror', unlinked: [], drafts: [] });
  assert.deepEqual(Object.keys(d.layers[0]).sort(), ['cels', 'id', 'locked', 'name', 'opacity', 'visible']);
});

test('per-frame cels', () => {
  const d = createCharacter({});
  const L = d.layers[0];
  L.img.set(3, 4, RED);
  assert.ok(setFrame(d, 'idle/down/1'));
  assert.equal(L.img.get(3, 4), 0);
  setFrame(d, HOME_FRAME);
  assert.equal(L.img.get(3, 4), RED);
});

test('linked directions', () => {
  const d = createCharacter({});
  const L = d.layers[0];
  setFrame(d, 'walk/right/1');
  L.img.set(3, 4, RED);
  assert.equal(L.readOnly, false);
  setFrame(d, 'walk/left/1');
  assert.equal(L.readOnly, true);
  assert.equal(L.frameKey, 'walk/left/1');
  assert.equal(L.img.get(28, 4), RED);
  assert.equal(L.img.get(3, 4), 0);
  assert.equal(peekCel(L, 'walk/left/1'), null);

  d.sheet.dirMode = 'all8';
  assert.equal(L.readOnly, false);
  assert.equal(L.img.get(28, 4), 0);
  L.img.set(1, 1, RED);
  assert.equal(peekCel(L, 'walk/left/1').get(1, 1), RED);

  d.sheet.dirMode = 'mirror';
  d.sheet.unlinked = ['left'];
  assert.equal(linkSource(d, 'left'), null);
  assert.equal(isLinkedFrame(d, 'walk/left/1'), false);
  assert.equal(linkSource(d, 'down_left'), 'down_right');
  assert.equal(linkSource(d, 'right'), null);
});

test('mirror resolves exact flip on all pixels', () => {
  const d = createCharacter({});
  const L = d.layers[0];
  const src = new PixelImage(32, 32);
  for (let i = 0; i < 1024; i++) src.data[i] = (Math.random() * 0xffffffff) >>> 0 || 1;
  setCelData(L, 'attack/down_right/2', src.data);
  setFrame(d, 'attack/down_left/2');
  assert.deepEqual(L.img.data, flipH(src).data);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) assert.equal(L.img.get(x, y), src.get(31 - x, y));
});

test('setCelData copies and null deletes', () => {
  const d = createCharacter({});
  const L = d.layers[0];
  const data = new Uint32Array(1024).fill(RED);
  setCelData(L, 'idle/up/0', data);
  data[0] = 0;
  assert.equal(peekCel(L, 'idle/up/0').data[0], RED);
  setCelData(L, 'idle/up/0', null);
  assert.equal(peekCel(L, 'idle/up/0'), null);
});

test('frameImage composite', () => {
  const d = createCharacter({});
  ownCel(d.layers[0], HOME_FRAME).set(0, 0, RED);
  setFrame(d, HOME_FRAME);
  d.layers[0].visible = false;
  assert.equal(frameImage(d, HOME_FRAME).get(0, 0), 0);
  d.layers[0].visible = true;
  d.layers[0].opacity = 0.5;
  assert.ok(Math.abs((frameImage(d, HOME_FRAME, { useOpacity: true }).get(0, 0) >>> 24) - 128) <= 1);
  assert.equal(frameImage(d, HOME_FRAME).get(0, 0) >>> 24, 255);
});

test('setFrame rejects bad keys', () => {
  const d = createCharacter({});
  assert.equal(setFrame(d, 'walk/right/9'), false);
  assert.equal(d.frame, HOME_FRAME);
});

test('cellState values', () => {
  const d = createCharacter({});
  assert.equal(cellState(d, 'walk/left/1'), 'mirrored');
  assert.equal(cellState(d, 'walk/right/1'), 'empty');
  d.sheet.drafts.push('walk/right/1');
  assert.equal(cellState(d, 'walk/right/1'), 'draft');
  ownCel(d.layers[0], 'walk/right/2').set(0, 0, RED);
  assert.equal(cellState(d, 'walk/right/2'), 'drawn');
  ownCel(d.layers[0], 'walk/right/3');
  assert.equal(cellState(d, 'walk/right/3'), 'empty');
});

test('addLayer and flatten', () => {
  const c = createCharacter({});
  const patch = addLayer(c, 'x');
  const L = c.layers[patch.index];
  assert.equal(Object.getOwnPropertyDescriptor(L, 'img').enumerable, false);
  assert.ok(L.cels instanceof Map);
  L.img.set(2, 2, RED);
  assert.equal(peekCel(L, HOME_FRAME).get(2, 2), RED);
  assert.deepEqual({ ...L }.img, undefined);
  assert.deepEqual(flatten(c).data, frameImage(c, c.frame, { useOpacity: true }).data);

  const i = createDoc({ w: 8, h: 8 });
  const p = addLayer(i, 'y');
  assert.ok(Object.getOwnPropertyDescriptor(i.layers[p.index], 'img').value instanceof PixelImage);
});

test('prevFrameKey', () => {
  const d = createCharacter({});
  assert.equal(prevFrameKey(d, 'idle/down/0'), 'idle/down/3');
  assert.equal(prevFrameKey(d, 'attack/down/0'), null);
  assert.equal(prevFrameKey(d, 'walk/up/2'), 'walk/up/1');
});
