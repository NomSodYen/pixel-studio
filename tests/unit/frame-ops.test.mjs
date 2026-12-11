import test from 'node:test';
import assert from 'node:assert/strict';
import { rgba, flipH } from '../../js/core/image.js';
import { SHEET } from '../../js/core/sheet-spec.js';
import {
  createCharacter, makeCharLayer, setCelData, peekCel, frameImage, frameKeys, poseKeys, linkSource,
  isEmptyData, parseFrameKey, setFrame, resolvedCel,
} from '../../js/core/anim.js';
import { History } from '../../js/core/history.js';
import {
  copyPrevFrame, swapFrame, clearFrame, alignFeet, feetOffset, opaqueBounds, unlinkDir, setDirMode,
} from '../../js/core/frame-ops.js';

const RED = rgba(255, 0, 0);
const BLUE = rgba(0, 0, 255);
const GREEN = rgba(0, 255, 0);

function paint(layer, key, pts, color = RED) {
  const d = new Uint32Array(32 * 32);
  for (const [x, y] of pts) d[y * 32 + x] = color;
  setCelData(layer, key, d);
}
function rect(x0, y0, x1, y1) {
  const p = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) p.push([x, y]);
  return p;
}
function twoLayers() {
  const d = createCharacter({});
  d.frame = 'walk/down/0';
  const a = d.layers[0];
  const b = makeCharLayer(d, 'two');
  d.layers.push(b);
  b.visible = false;
  a.locked = true;
  return { d, a, b };
}
function snapshot(d) {
  const imgs = frameKeys(d.sheet.template).map((k) => [k, [...frameImage(d, k).data].join(',')]);
  const own = d.layers.map((L) => [...L.cels.entries()].filter(([, c]) => !isEmptyData(c.data)).map(([k, c]) => [k, [...c.data].join(',')]).sort());
  return JSON.stringify({ imgs, own, mode: d.sheet.dirMode, un: [...d.sheet.unlinked].sort() });
}
function imagesOnly(d) {
  return JSON.stringify(frameKeys(d.sheet.template).map((k) => [...frameImage(d, k).data].join(',')));
}
// Every layer (hidden included), every key: the resolved cel, links applied.
function layerImages(d) {
  return JSON.stringify(d.layers.map((L) => frameKeys(d.sheet.template).map((k) => {
    const c = resolvedCel(d, L, k);
    return c ? [...c.data].join(',') : '';
  })));
}
function checkInvariant(d) {
  for (const dir of SHEET.dirs) {
    if (!linkSource(d, dir)) continue;
    for (const L of d.layers) for (const [k, c] of L.cels) {
      if (parseFrameKey(k).dir === dir) assert.ok(isEmptyData(c.data), `linked ${k} holds pixels`);
    }
  }
}
const lowest = (d, k) => opaqueBounds(frameImage(d, k)).maxY;

test('copyPrevFrame: first frame is blocked', () => {
  const { d } = twoLayers();
  setFrame(d, 'walk/down/0');
  assert.deepEqual(copyPrevFrame(d), { patch: null, blocked: 'first' });
});

test('copyPrevFrame copies every layer exactly and undoes', () => {
  const { d, a, b } = twoLayers();
  paint(a, 'walk/down/1', [[3, 3]], RED);
  paint(b, 'walk/down/1', [[4, 4]], BLUE);
  paint(a, 'walk/down/2', [[9, 9]], GREEN);
  setFrame(d, 'walk/down/2');
  const before = snapshot(d);
  const r = copyPrevFrame(d);
  assert.ok(r.patch);
  assert.equal(peekCel(a, 'walk/down/2').data[3 * 32 + 3], RED);
  assert.equal(peekCel(a, 'walk/down/2').data[9 * 32 + 9], 0);
  assert.equal(peekCel(b, 'walk/down/2').data[4 * 32 + 4], BLUE);
  assert.notEqual(peekCel(a, 'walk/down/2'), peekCel(a, 'walk/down/1'));
  const h = new History();
  h.push(r.patch);
  const after = snapshot(d);
  h.undo(d);
  assert.equal(snapshot(d), before);
  h.redo(d);
  assert.equal(snapshot(d), after);
  checkInvariant(d);
});

test('copyPrevFrame with missing source clears the target; no change gives null patch', () => {
  const { d, a } = twoLayers();
  paint(a, 'walk/down/2', [[1, 1]]);
  setFrame(d, 'walk/down/2');
  const r = copyPrevFrame(d);
  assert.ok(r.patch);
  assert.equal(peekCel(a, 'walk/down/2'), null);
  assert.equal(copyPrevFrame(d).patch, null);
});

test('linked frames are blocked by every op except unlinkDir/setDirMode', () => {
  const { d } = twoLayers();
  setFrame(d, 'walk/left/1');
  for (const r of [copyPrevFrame(d), swapFrame(d, 1), clearFrame(d), alignFeet(d), alignFeet(d, { wholePose: true })]) {
    assert.deepEqual(r, { patch: null, blocked: 'linked' });
  }
});

test('swapFrame swaps all layers, frame follows content, undo restores', () => {
  const { d, a, b } = twoLayers();
  paint(a, 'walk/down/1', [[1, 1]], RED);
  paint(b, 'walk/down/1', [[2, 2]], BLUE);
  paint(a, 'walk/down/2', [[5, 5]], GREEN);
  setFrame(d, 'walk/down/1');
  const before = snapshot(d);
  const r = swapFrame(d, 1);
  assert.equal(d.frame, 'walk/down/2');
  assert.equal(peekCel(a, 'walk/down/2').data[1 * 32 + 1], RED);
  assert.equal(peekCel(b, 'walk/down/2').data[2 * 32 + 2], BLUE);
  assert.equal(peekCel(a, 'walk/down/1').data[5 * 32 + 5], GREEN);
  assert.equal(peekCel(b, 'walk/down/1'), null);
  const h = new History();
  h.push(r.patch);
  const after = snapshot(d);
  h.undo(d);
  assert.equal(d.frame, 'walk/down/1');
  assert.equal(snapshot(d), before);
  h.redo(d);
  assert.equal(d.frame, 'walk/down/2');
  assert.equal(snapshot(d), after);
});

test('swapFrame ends', () => {
  const { d } = twoLayers();
  setFrame(d, 'walk/down/3');
  assert.deepEqual(swapFrame(d, 1), { patch: null, blocked: 'last' });
  setFrame(d, 'walk/down/0');
  assert.deepEqual(swapFrame(d, -1), { patch: null, blocked: 'first' });
});

test('clearFrame empties all layers; second call is empty', () => {
  const { d, a, b } = twoLayers();
  paint(a, 'walk/down/1', [[1, 1]]);
  paint(b, 'walk/down/1', [[2, 2]]);
  setFrame(d, 'walk/down/1');
  const before = snapshot(d);
  const r = clearFrame(d);
  assert.equal(peekCel(a, 'walk/down/1'), null);
  assert.equal(peekCel(b, 'walk/down/1'), null);
  assert.deepEqual(clearFrame(d), { patch: null, blocked: 'empty' });
  const h = new History();
  h.push(r.patch);
  h.undo(d);
  assert.equal(snapshot(d), before);
});

test('feetOffset values', () => {
  assert.deepEqual(feetOffset({ minX: 5, maxX: 8, maxY: 25 }), { dx: 9, dy: 4 });
  assert.deepEqual(feetOffset({ minX: 10, maxX: 21, maxY: 29 }), { dx: 0, dy: 0 });
  assert.equal(feetOffset({ minX: 10, maxX: 20, maxY: 29 }).dx, 0);
  assert.equal(feetOffset({ minX: 11, maxX: 21, maxY: 29 }).dx, 0);
  assert.ok(Object.is(feetOffset({ minX: 11, maxX: 21, maxY: 29 }).dx, 0));
});

test('opaqueBounds', () => {
  const { d, a } = twoLayers();
  assert.equal(opaqueBounds(frameImage(d, 'walk/down/0')), null);
  paint(a, 'walk/down/0', [[3, 4], [7, 9]]);
  assert.deepEqual(opaqueBounds(frameImage(d, 'walk/down/0')), { minX: 3, minY: 4, maxX: 7, maxY: 9 });
});

test('alignFeet one frame shifts both layers', () => {
  const { d, a, b } = twoLayers();
  paint(a, 'walk/down/0', rect(5, 20, 8, 25));
  paint(b, 'walk/down/0', [[6, 10]], BLUE);
  const before = snapshot(d);
  const r = alignFeet(d);
  assert.equal(r.moved, 1);
  assert.equal(r.skipped, 0);
  assert.equal(peekCel(a, 'walk/down/0').data[24 * 32 + 14], RED);
  assert.equal(peekCel(b, 'walk/down/0').data[14 * 32 + 15], BLUE);
  assert.equal(lowest(d, 'walk/down/0'), 29);
  const h = new History();
  h.push(r.patch);
  h.undo(d);
  assert.equal(snapshot(d), before);
});

test('alignFeet leaves an aligned frame alone', () => {
  const { d, a } = twoLayers();
  paint(a, 'walk/down/0', rect(10, 20, 21, 29));
  const r = alignFeet(d);
  assert.equal(r.moved, 0);
  assert.equal(r.patch, null);
});

test('alignFeet skips a frame that would leave the canvas', () => {
  const { d, a } = twoLayers();
  paint(a, 'walk/down/0', [[10, 0], [12, 31]]);
  const before = snapshot(d);
  const r = alignFeet(d);
  assert.equal(r.skipped, 1);
  assert.equal(r.moved, 0);
  assert.equal(r.patch, null);
  assert.equal(snapshot(d), before);
});

test('alignFeet ignores hidden layer when measuring but shifts it too', () => {
  const { d, a, b } = twoLayers();
  paint(a, 'walk/down/0', rect(10, 20, 21, 25)); // dx 0, dy 4
  paint(b, 'walk/down/0', [[0, 31]], BLUE); // hidden; would be pushed out -> skip
  const r = alignFeet(d);
  assert.equal(r.skipped, 1);
  paint(b, 'walk/down/0', [[2, 28]], BLUE); // moves to y 32? 28+4 = 32 -> out
  assert.equal(alignFeet(d).skipped, 1);
  paint(b, 'walk/down/0', [[2, 3]], BLUE);
  const r3 = alignFeet(d);
  assert.equal(r3.moved, 1);
  assert.equal(peekCel(b, 'walk/down/0').data[7 * 32 + 2], BLUE);
  assert.equal(lowest(d, 'walk/down/0'), 29);
});

test('alignFeet whole pose: feet row per frame, dx shared', () => {
  const { d, a, b } = twoLayers();
  const keys = poseKeys('human', 'walk', 'down');
  const boxes = [
    [4, 10, 9, 24], [8, 10, 13, 26], [12, 10, 17, 27], [6, 10, 11, 22],
  ];
  keys.forEach((k, i) => paint(a, k, rect(...boxes[i])));
  paint(b, keys[0], [[5, 5]], BLUE);
  const gaps = keys.map((k) => opaqueBounds(frameImage(d, k)).minX - 4);
  const before = snapshot(d);
  const r = alignFeet(d, { wholePose: true });
  assert.equal(r.moved, 4);
  const union = { minX: 4, maxX: 17 };
  const dx = Math.trunc((31 - union.minX - union.maxX) / 2);
  const minXs = keys.map((k) => opaqueBounds(frameImage(d, k)).minX);
  keys.forEach((k, i) => {
    assert.equal(lowest(d, k), 29);
    assert.equal(minXs[i] - minXs[0], gaps[i] - gaps[0]);
  });
  assert.equal(minXs[0], 4 + dx);
  const h = new History();
  h.push(r.patch);
  h.undo(d);
  assert.equal(snapshot(d), before);
  h.redo(d);
  keys.forEach((k) => assert.equal(lowest(d, k), 29));
});

function drawAll(d, layers) {
  // deterministic content in the source dirs of every frame
  let n = 1;
  for (const L of layers) {
    for (const dir of SHEET.dirs) {
      if (Object.hasOwn(SHEET.mirror, dir)) continue;
      for (const anim of SHEET.anims) {
        for (const k of poseKeys('human', anim, dir)) {
          n++;
          paint(L, k, [[n % 29, (n * 3) % 29], [(n * 5) % 29, 2]], rgba(n % 250 + 1, 7, 9));
        }
      }
    }
  }
}

test('unlinkDir materialises mirrored frames', () => {
  const { d, a, b } = twoLayers();
  drawAll(d, [a, b]);
  const before = imagesOnly(d);
  const r = unlinkDir(d, 'left');
  assert.deepEqual(d.sheet.unlinked, ['left']);
  let count = 0;
  for (const L of d.layers) {
    for (const anim of SHEET.anims) for (const k of poseKeys('human', anim, 'left')) {
      const src = peekCel(L, k.replace('/left/', '/right/'));
      assert.deepEqual([...peekCel(L, k).data], [...flipH(src).data]);
      count++;
    }
  }
  assert.equal(count, 46);
  assert.equal(imagesOnly(d), before);
  const h = new History();
  h.push(r.patch);
  h.undo(d);
  assert.deepEqual(d.sheet.unlinked, []);
  for (const L of d.layers) for (const [k, c] of L.cels) {
    if (parseFrameKey(k).dir === 'left') assert.ok(isEmptyData(c.data));
  }
  checkInvariant(d);
  assert.equal(unlinkDir(d, 'down').blocked, 'mode');
  assert.equal(unlinkDir(d, 'down').patch, null);
});

test('mode switches: identical images, exact one-step undo', () => {
  for (const order of [['all8', 'mirror'], ['all8', 'mirror', 'all8']]) {
    const { d, a, b } = twoLayers();
    drawAll(d, [a, b]);
    unlinkDir(d, 'left');
    // half-drawn left: drop some own left frames
    for (const k of poseKeys('human', 'walk', 'left')) { a.cels.delete(k); b.cels.delete(k); }
    paint(a, 'attack/left/2', [[1, 1]], GREEN);
    const baseImgs = imagesOnly(d);
    const baseLayers = layerImages(d);
    const h = new History();
    for (const mode of order) {
      const before = snapshot(d);
      const r = setDirMode(d, mode);
      assert.ok(r.patch, mode);
      h.push(r.patch);
      checkInvariant(d);
      const after = snapshot(d);
      if (mode === 'all8' || order.length === 3) assert.equal(imagesOnly(d), baseImgs, mode);
      assert.equal(layerImages(d), baseLayers, `${mode}: per-layer pixels incl. hidden`);
      h.undo(d);
      checkInvariant(d);
      assert.equal(snapshot(d), before);
      assert.equal(layerImages(d), baseLayers);
      h.redo(d);
      checkInvariant(d);
      assert.equal(snapshot(d), after);
      assert.equal(layerImages(d), baseLayers);
    }
    assert.equal(setDirMode(d, d.sheet.dirMode).patch, null);
  }
});

test('mode switch round trip keeps images (mirror -> all8 -> mirror)', () => {
  const { d, a, b } = twoLayers();
  drawAll(d, [a, b]);
  const base = imagesOnly(d);
  setDirMode(d, 'all8');
  assert.equal(imagesOnly(d), base);
  setDirMode(d, 'mirror');
  assert.equal(imagesOnly(d), base);
  checkInvariant(d);
});

test('invariant holds after ops on source and mirrored dirs', () => {
  const { d, a } = twoLayers();
  paint(a, 'walk/right/1', [[3, 3]]);
  setFrame(d, 'walk/right/1');
  alignFeet(d);
  swapFrame(d, 1);
  copyPrevFrame(d);
  clearFrame(d);
  checkInvariant(d);
});

test('all8 -> mirror: linking rule, nothing lost, exact undo', () => {
  const d = createCharacter({ dirMode: 'all8' });
  d.frame = 'walk/down/0';
  const a = d.layers[0];
  const b = makeCharLayer(d, 'two');
  d.layers.push(b);
  b.visible = false;
  a.locked = true;
  drawAll(d, [a, b]);
  // left: half drawn on the visible layer only
  paint(a, 'walk/left/1', [[4, 4]], GREEN);
  paint(a, 'attack/left/2', [[6, 5]], GREEN);
  // up_left: pixels only on the hidden layer
  paint(b, 'idle/up_left/0', [[8, 8]], BLUE);
  // down_left: fully empty
  assert.ok(![...a.cels.keys(), ...b.cels.keys()].some((k) => k.includes('/down_left/')));
  const baseLayers = layerImages(d);
  const before = snapshot(d);
  const r = setDirMode(d, 'mirror');
  assert.ok(r.patch);
  checkInvariant(d);
  assert.deepEqual([...d.sheet.unlinked].sort(), ['left', 'up_left']);
  assert.equal(linkSource(d, 'down_left'), 'down_right');
  assert.equal(linkSource(d, 'left'), null);
  assert.equal(linkSource(d, 'up_left'), null);
  // empty target now shows its source's mirror, on every layer
  let seen = 0;
  for (const L of d.layers) {
    for (const k of poseKeys('human', 'walk', 'down_left').concat(poseKeys('human', 'idle', 'down_left'))) {
      const src = peekCel(L, k.replace('/down_left/', '/down_right/'));
      const got = resolvedCel(d, L, k);
      assert.deepEqual(got && [...got.data], src && !isEmptyData(src.data) ? [...flipH(src).data] : null);
      if (got) seen++;
    }
  }
  assert.ok(seen > 0);
  // unlinked targets keep their pixels, hidden layer included
  assert.equal(peekCel(b, 'idle/up_left/0').data[8 * 32 + 8], BLUE);
  assert.equal(peekCel(a, 'walk/left/1').data[4 * 32 + 4], GREEN);
  // pixels on every layer's non-linked frames are unchanged
  const nowLayers = JSON.parse(layerImages(d));
  const was = JSON.parse(baseLayers);
  const keys = frameKeys('human');
  d.layers.forEach((L, li) => keys.forEach((k, ki) => {
    if (parseFrameKey(k).dir !== 'down_left') assert.equal(nowLayers[li][ki], was[li][ki], `${L.name} ${k}`);
  }));
  const h = new History();
  h.push(r.patch);
  const after = snapshot(d);
  h.undo(d);
  checkInvariant(d);
  assert.equal(snapshot(d), before);
  assert.equal(d.sheet.dirMode, 'all8');
  h.redo(d);
  checkInvariant(d);
  assert.equal(snapshot(d), after);
});
