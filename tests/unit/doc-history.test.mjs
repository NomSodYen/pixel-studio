import test from 'node:test';
import assert from 'node:assert/strict';
import { rgba, unpack } from '../../js/core/image.js';
import { createDoc, addLayer, removeLayer, moveLayer, setLayerProp, flatten } from '../../js/core/doc.js';
import { StrokeBuffer, History } from '../../js/core/history.js';

const RED = rgba(255, 0, 0);
const BLUE = rgba(0, 0, 255);

function stroke(doc, color, pts) {
  const sb = new StrokeBuffer(doc.layers[doc.active]);
  for (const [x, y] of pts) sb.set(x, y, color);
  return sb.toPatch();
}

test('createDoc has one named layer', () => {
  const d = createDoc({ w: 4, h: 4, name: 'a' });
  assert.equal(d.layers.length, 1);
  assert.equal(d.layers[0].name, 'เลเยอร์ 1');
  assert.equal(d.active, 0);
  assert.notEqual(d.id, d.layers[0].id);
});

test('stroke undo/redo', () => {
  const d = createDoc({ w: 4, h: 4 });
  const h = new History();
  h.push(stroke(d, RED, [[1, 1], [2, 1]]));
  assert.equal(d.layers[0].img.get(1, 1), RED);
  assert.ok(h.undo(d));
  assert.equal(d.layers[0].img.get(1, 1), 0);
  assert.equal(d.layers[0].img.get(2, 1), 0);
  assert.ok(h.canRedo);
  assert.ok(h.redo(d));
  assert.equal(d.layers[0].img.get(2, 1), RED);
});

test('StrokeBuffer keeps first before, revert, changed', () => {
  const d = createDoc({ w: 4, h: 4 });
  d.layers[0].img.set(0, 0, BLUE);
  const sb = new StrokeBuffer(d.layers[0]);
  sb.set(0, 0, RED);
  sb.set(0, 0, 5);
  assert.equal(sb.changed, 1);
  const p = sb.toPatch();
  assert.equal(p.before[0], BLUE);
  assert.equal(p.after[0], 5);
  sb.set(-1, 0, RED); // out of bounds ignored
  sb.revert();
  assert.equal(d.layers[0].img.get(0, 0), BLUE);
  assert.equal(sb.changed, 0);
});

test('no-change stroke is null; push(null) ignored; painting same color is null', () => {
  const d = createDoc({ w: 4, h: 4 });
  const sb = new StrokeBuffer(d.layers[0]);
  assert.equal(sb.toPatch(), null);
  sb.set(1, 1, 0);
  assert.equal(sb.toPatch(), null);
  const h = new History();
  h.push(null);
  assert.equal(h.canUndo, false);
});

test('push clears redo; onChange fires', () => {
  const d = createDoc({ w: 4, h: 4 });
  const h = new History();
  let n = 0;
  h.onChange = () => n++;
  h.push(stroke(d, RED, [[0, 0]]));
  h.undo(d);
  assert.ok(h.canRedo);
  h.push(stroke(d, BLUE, [[1, 0]]));
  assert.equal(h.canRedo, false);
  assert.equal(n, 3);
});

test('Review Focus 4: remove layer 2 with pixels, undo restores layer at same index', () => {
  const d = createDoc({ w: 4, h: 4 });
  const h = new History();
  h.push(addLayer(d));
  const l2 = d.layers[1];
  h.push(stroke(d, RED, [[2, 2]]));
  h.push(removeLayer(d, 1));
  assert.equal(d.layers.length, 1);
  assert.equal(d.active, 0);
  assert.ok(h.undo(d));
  assert.equal(d.layers.length, 2);
  assert.equal(d.layers[1], l2);
  assert.equal(d.active, 1);
  assert.equal(d.layers[1].img.get(2, 2), RED);
  assert.ok(h.undo(d)); // pixels gone
  assert.equal(d.layers[1].img.get(2, 2), 0);
  assert.ok(h.undo(d)); // layer-add undone
  assert.equal(d.layers.length, 1);
  assert.equal(d.active, 0);
  assert.ok(h.redo(d));
  assert.equal(d.layers[1], l2);
  assert.equal(d.active, 1);
});

test('removeLayer on the only layer returns null', () => {
  const d = createDoc({ w: 2, h: 2 });
  assert.equal(removeLayer(d, 0), null);
  assert.equal(d.layers.length, 1);
});

test('addLayer inserts above active and activates', () => {
  const d = createDoc({ w: 2, h: 2 });
  addLayer(d, 'b');
  d.active = 0;
  const p = addLayer(d, 'c');
  assert.deepEqual(d.layers.map((l) => l.name), ['เลเยอร์ 1', 'c', 'b']);
  assert.equal(d.active, 1);
  assert.equal(p.type, 'layer-add');
});

test('moveLayer undo/redo, active follows layer', () => {
  const d = createDoc({ w: 2, h: 2 });
  const h = new History();
  h.push(addLayer(d, 'b'));
  h.push(addLayer(d, 'c'));
  const [a, b, c] = d.layers;
  assert.equal(d.active, 2);
  h.push(moveLayer(d, 2, 0));
  assert.deepEqual(d.layers, [c, a, b]);
  assert.equal(d.active, 0);
  h.undo(d);
  assert.deepEqual(d.layers, [a, b, c]);
  assert.equal(d.active, 2);
  h.redo(d);
  assert.deepEqual(d.layers, [c, a, b]);
  assert.equal(moveLayer(d, 1, 1), null);
  assert.equal(moveLayer(d, 0, 9), null);
});

test('layer-prop undo/redo', () => {
  const d = createDoc({ w: 2, h: 2 });
  const h = new History();
  h.push(setLayerProp(d, 0, 'opacity', 0.5));
  h.push(setLayerProp(d, 0, 'visible', false));
  assert.equal(setLayerProp(d, 0, 'visible', false), null);
  assert.equal(setLayerProp(d, 0, 'bogus', 1), null);
  h.undo(d);
  assert.equal(d.layers[0].visible, true);
  h.undo(d);
  assert.equal(d.layers[0].opacity, 1);
  h.redo(d);
  assert.equal(d.layers[0].opacity, 0.5);
});

test('pixels patch follows layer after reorder', () => {
  const d = createDoc({ w: 2, h: 2 });
  const h = new History();
  h.push(addLayer(d, 'b'));
  h.push(stroke(d, RED, [[0, 0]]));
  const top = d.layers[1];
  h.push(moveLayer(d, 1, 0));
  h.undo(d); // move
  h.undo(d); // pixels, on layer found by id
  assert.equal(top.img.get(0, 0), 0);
});

test('pixels patch for a missing layer does not throw and returns false', () => {
  const d = createDoc({ w: 2, h: 2 });
  const h = new History();
  h.push(addLayer(d, 'b'));
  h.push(stroke(d, RED, [[0, 0]]));
  d.layers.splice(1, 1); // layer vanishes without history
  assert.equal(h.undo(d), false);
  assert.equal(h.redo(d), false);
  assert.equal(d.layers.length, 1);
});

test('flatten: opacity 0.5 red over transparent gives alpha ~128', () => {
  const d = createDoc({ w: 2, h: 1 });
  d.layers[0].img.set(0, 0, RED);
  d.layers[0].opacity = 0.5;
  const [r, g, b, a] = unpack(flatten(d).get(0, 0));
  assert.ok(Math.abs(a - 128) <= 1);
  assert.equal(r, 255);
  assert.equal(g, 0);
  assert.equal(b, 0);
  assert.equal(flatten(d).get(1, 0), 0);
});

test('flatten useOpacity:false ignores layer opacity (export / picker / thumbnails)', () => {
  const d = createDoc({ w: 2, h: 1 });
  d.layers[0].img.set(0, 0, RED);
  d.layers[0].opacity = 0.4;
  assert.equal(unpack(flatten(d, { useOpacity: false }).get(0, 0))[3], 255);
  assert.ok(unpack(flatten(d, { useOpacity: true }).get(0, 0))[3] < 120);
  assert.ok(unpack(flatten(d).get(0, 0))[3] < 120); // default is the on-screen look
  addLayer(d);
  d.layers[1].img.set(0, 0, BLUE);
  d.layers[1].opacity = 0.5;
  assert.equal(flatten(d, { useOpacity: false }).get(0, 0), BLUE);
});

test('flatten: stacking, hidden layers, opaque top wins', () => {
  const d = createDoc({ w: 1, h: 1 });
  d.layers[0].img.set(0, 0, RED);
  addLayer(d);
  d.layers[1].img.set(0, 0, BLUE);
  assert.equal(flatten(d).get(0, 0), BLUE);
  d.layers[1].visible = false;
  assert.equal(flatten(d).get(0, 0), RED);
  d.layers[1].visible = true;
  d.layers[1].opacity = 0.5;
  const [r, , b, a] = unpack(flatten(d).get(0, 0));
  assert.equal(a, 255);
  assert.ok(Math.abs(r - 128) <= 1 && Math.abs(b - 128) <= 1);
});

test('history limit 3 drops the oldest', () => {
  const d = createDoc({ w: 4, h: 1 });
  const h = new History(3);
  for (let x = 0; x < 4; x++) h.push(stroke(d, RED, [[x, 0]]));
  let n = 0;
  while (h.undo(d)) n++;
  assert.equal(n, 3);
  assert.equal(d.layers[0].img.get(0, 0), RED); // oldest stroke could not be undone
  assert.equal(d.layers[0].img.get(1, 0), 0);
});

test('full sequence: add, draw, remove, undo x3, redo x3', () => {
  const d = createDoc({ w: 4, h: 4 });
  const h = new History();
  h.push(addLayer(d));
  const l2 = d.layers[1];
  h.push(stroke(d, RED, [[2, 2]]));
  h.push(removeLayer(d, 1));
  assert.ok(h.undo(d) && h.undo(d) && h.undo(d));
  assert.equal(d.layers.length, 1);
  assert.equal(d.active, 0);
  assert.ok(h.redo(d)); // add
  assert.equal(d.layers[1], l2);
  assert.equal(l2.img.get(2, 2), 0);
  assert.ok(h.redo(d)); // pixels
  assert.equal(l2.img.get(2, 2), RED);
  assert.ok(h.redo(d)); // remove
  assert.equal(d.layers.length, 1);
  assert.equal(d.active, 0);
  assert.equal(h.canRedo, false);
});

test('history limit: undo then redo reapplies the pixel', () => {
  const d = createDoc({ w: 4, h: 1 });
  const h = new History(3);
  for (let x = 0; x < 4; x++) h.push(stroke(d, RED, [[x, 0]]));
  assert.ok(h.undo(d));
  assert.equal(d.layers[0].img.get(3, 0), 0);
  assert.ok(h.canRedo);
  assert.ok(h.redo(d));
  assert.equal(d.layers[0].img.get(3, 0), RED);
});

test('flatten: semi-transparent source over semi-transparent backdrop', () => {
  const d = createDoc({ w: 1, h: 1 });
  d.layers[0].img.set(0, 0, rgba(0, 0, 255, 128));
  addLayer(d);
  d.layers[1].img.set(0, 0, rgba(255, 0, 0, 128));
  const [r, g, b, a] = unpack(flatten(d).get(0, 0));
  // sa=.502, ba=.502 -> a=.752 (192); r=255*.502/.752=170; b=255*.502*.498/.752=85
  assert.ok(Math.abs(a - 192) <= 1, `a=${a}`);
  assert.ok(Math.abs(r - 170) <= 1, `r=${r}`);
  assert.equal(g, 0);
  assert.ok(Math.abs(b - 85) <= 1, `b=${b}`);
});

// ---- frame-aware history (release 2a, task 2) ----
import { createCharacter, setFrame, ownCel, peekCel, setCelData } from '../../js/core/anim.js';

test('undo jumps back to the frame the stroke was drawn on', () => {
  const d = createCharacter({});
  const h = new History();
  h.push(stroke(d, RED, [[3, 4]]));
  assert.equal(h.undoStack[0].frame, 'idle/down/0');
  setFrame(d, 'walk/up/2');
  assert.ok(h.undo(d));
  assert.equal(d.frame, 'idle/down/0');
  assert.equal(ownCel(d.layers[0], 'idle/down/0').get(3, 4), 0);
  assert.ok(h.redo(d));
  assert.equal(d.frame, 'idle/down/0');
  assert.equal(ownCel(d.layers[0], 'idle/down/0').get(3, 4), RED);
});

test('StrokeBuffer keeps writing into the frame it started on', () => {
  const d = createCharacter({});
  const sb = new StrokeBuffer(d.layers[0]);
  sb.set(1, 1, RED);
  setFrame(d, 'walk/up/2');
  sb.set(2, 2, RED);
  assert.equal(peekCel(d.layers[0], 'idle/down/0').get(2, 2), RED);
  assert.equal(peekCel(d.layers[0], 'walk/up/2'), null);
  const p = sb.toPatch();
  assert.equal(p.frame, 'idle/down/0');
  assert.equal(p.idx.length, 2);
});

test('image-doc patches carry frame null', () => {
  const d = createDoc({ w: 4, h: 4 });
  assert.equal(stroke(d, RED, [[0, 0]]).frame, null);
});

test('cels patch undoes and redoes cels, sheet and frame', () => {
  const d = createCharacter({});
  const L = d.layers[0];
  const a = 'idle/down/0', b = 'walk/right/1';
  const dataA = new Uint32Array(32 * 32); dataA[5] = RED;
  const dataB = new Uint32Array(32 * 32); dataB[9] = BLUE;
  setCelData(L, a, dataA);
  const beforeA = Uint32Array.from(dataA);
  const sheetBefore = { dirMode: d.sheet.dirMode, unlinked: [...d.sheet.unlinked] };
  // mutate by hand
  setCelData(L, a, null);
  setCelData(L, b, dataB);
  d.sheet.dirMode = 'all8';
  d.sheet.unlinked = ['left'];
  setFrame(d, b);
  const h = new History();
  h.push({
    type: 'cels',
    changes: [
      { layerId: L.id, frame: a, before: beforeA, after: null },
      { layerId: L.id, frame: b, before: null, after: dataB },
    ],
    frameBefore: a, frameAfter: b,
    sheetBefore, sheetAfter: { dirMode: 'all8', unlinked: ['left'] },
  });
  assert.ok(h.undo(d));
  assert.deepEqual([...peekCel(L, a).data], [...beforeA]);
  assert.equal(peekCel(L, b), null);
  assert.equal(d.sheet.dirMode, 'mirror');
  assert.deepEqual(d.sheet.unlinked, []);
  assert.equal(d.frame, a);
  assert.ok(h.redo(d));
  assert.equal(peekCel(L, a), null);
  assert.equal(peekCel(L, b).data[9], BLUE);
  assert.equal(d.sheet.dirMode, 'all8');
  assert.deepEqual(d.sheet.unlinked, ['left']);
  assert.equal(d.frame, b);
});
