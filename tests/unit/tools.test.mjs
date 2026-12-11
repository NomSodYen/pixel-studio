import test from 'node:test';
import assert from 'node:assert/strict';
import { rgba, TRANSPARENT } from '../../js/core/image.js';
import { createDoc, setLayerProp } from '../../js/core/doc.js';
import { History } from '../../js/core/history.js';
import { TOOLS, selectionApi, installSelectionGuard } from '../../js/core/tools.js';

const RED = rgba(255, 0, 0);
const BLUE = rgba(0, 0, 255);

function setup(w = 8, h = 8, extra = {}) {
  const doc = createDoc({ w, h });
  const history = new History();
  const picked = [];
  const ctx = { doc, history, color: RED, mirror: false, filled: false, setColor: (c) => picked.push(c), ...extra };
  return { doc, history, ctx, picked, img: () => doc.layers[doc.active].img };
}
const lit = (img) => { const o = []; for (let i = 0; i < img.data.length; i++) if (img.data[i]) o.push([i % img.w, (i / img.w) | 0]); return o; };

test('pen stroke is one undo step', () => {
  const { doc, history, ctx, img } = setup();
  const t = TOOLS.pen;
  t.down(ctx, 0, 0); t.move(ctx, 1, 1); t.move(ctx, 2, 2); t.up(ctx, 3, 3);
  assert.equal(history.undoStack.length, 1);
  for (let i = 0; i < 4; i++) assert.equal(img().get(i, i), RED);
  history.undo(doc);
  assert.equal(lit(img()).length, 0);
});

test('pen drops L-corner pixels', () => {
  const { ctx, img } = setup();
  const t = TOOLS.pen;
  t.down(ctx, 0, 0); t.move(ctx, 1, 0); t.move(ctx, 1, 1); t.up(ctx);
  assert.equal(img().get(1, 0), TRANSPARENT);
  assert.equal(img().get(0, 0), RED);
  assert.equal(img().get(1, 1), RED);
});

test('mirror paints the opposite pixel', () => {
  const { ctx, img } = setup(32, 8, { mirror: true });
  TOOLS.pen.down(ctx, 2, 3); TOOLS.pen.up(ctx);
  assert.equal(img().get(2, 3), RED);
  assert.equal(img().get(29, 3), RED);
});

test('locked / hidden layer is blocked', () => {
  const { doc, history, ctx, img } = setup();
  setLayerProp(doc, 0, 'locked', true);
  assert.deepEqual(TOOLS.pen.down(ctx, 1, 1), { blocked: 'locked' });
  TOOLS.pen.move(ctx, 2, 2); TOOLS.pen.up(ctx);
  assert.equal(history.undoStack.length, 0);
  assert.equal(lit(img()).length, 0);
  setLayerProp(doc, 0, 'locked', false);
  setLayerProp(doc, 0, 'visible', false);
  assert.deepEqual(TOOLS.fill.down(ctx, 1, 1), { blocked: 'hidden' });
});

test('move/up without down are no-ops; double down commits previous', () => {
  const { ctx, history } = setup();
  TOOLS.pen.move(ctx, 1, 1); TOOLS.pen.up(ctx, 1, 1);
  assert.equal(history.undoStack.length, 0);
  TOOLS.pen.down(ctx, 0, 0); TOOLS.pen.down(ctx, 5, 5); TOOLS.pen.up(ctx);
  assert.equal(history.undoStack.length, 2);
});

test('non-integer coords do not hang', () => {
  const { ctx, img } = setup();
  TOOLS.pen.down(ctx, 0.5, 0.5); TOOLS.pen.move(ctx, 3.7, 2.2); TOOLS.pen.up(ctx);
  assert.equal(img().get(3, 2), RED);
});

test('eraser clears', () => {
  const { ctx, img, history } = setup();
  TOOLS.pen.down(ctx, 1, 1); TOOLS.pen.up(ctx);
  TOOLS.eraser.down(ctx, 1, 1); TOOLS.eraser.up(ctx);
  assert.equal(img().get(1, 1), TRANSPARENT);
  assert.equal(history.undoStack.length, 2);
});

test('fill: same color pushes nothing; 256x256 is one undo step', () => {
  const { doc, ctx, history, img } = setup(256, 256);
  TOOLS.fill.down(ctx, 10, 10);
  assert.equal(history.undoStack.length, 1);
  assert.equal(img().get(255, 255), RED);
  TOOLS.fill.down(ctx, 10, 10);
  assert.equal(history.undoStack.length, 1);
  history.undo(doc);
  assert.equal(img().get(255, 255), TRANSPARENT);
});

test('cancel mid-stroke leaves pixels and history unchanged', () => {
  const { ctx, history, img } = setup();
  TOOLS.pen.down(ctx, 0, 0); TOOLS.pen.move(ctx, 4, 4);
  TOOLS.pen.cancel(ctx);
  assert.equal(lit(img()).length, 0);
  assert.equal(history.undoStack.length, 0);
  TOOLS.rect.down(ctx, 0, 0); TOOLS.rect.move(ctx, 4, 4); TOOLS.rect.cancel(ctx);
  assert.equal(lit(img()).length, 0);
  assert.equal(history.undoStack.length, 0);
});

test('shapes: preview then one patch; filled flag', () => {
  const { ctx, history, img } = setup();
  TOOLS.rect.down(ctx, 1, 1); TOOLS.rect.move(ctx, 5, 5); TOOLS.rect.move(ctx, 3, 3); TOOLS.rect.up(ctx);
  assert.equal(history.undoStack.length, 1);
  assert.equal(lit(img()).length, 8); // 3x3 outline
  ctx.filled = true;
  TOOLS.ellipse.down(ctx, 0, 0); TOOLS.ellipse.up(ctx, 6, 6);
  assert.equal(img().get(3, 3), RED);
  assert.equal(history.undoStack.length, 2);
  TOOLS.line.down(ctx, 0, 7); TOOLS.line.up(ctx, 7, 7);
  assert.equal(img().get(4, 7), RED);
});

test('picker gives alpha 255 even from a half-opaque layer or a semi-transparent pixel', () => {
  const { doc, ctx, picked } = setup();
  doc.layers[0].img.set(1, 1, rgba(10, 20, 30, 100));
  doc.layers[0].img.set(2, 2, RED);
  doc.layers[0].opacity = 0.4;
  TOOLS.picker.down(ctx, 1, 1); TOOLS.picker.up(ctx);
  TOOLS.picker.down(ctx, 2, 2); TOOLS.picker.up(ctx);
  assert.deepEqual(picked, [rgba(10, 20, 30, 255), RED]);
});

test('picker samples flattened doc; transparent does not call setColor', () => {
  const { ctx, picked } = setup();
  TOOLS.pen.down(ctx, 2, 2); TOOLS.pen.up(ctx);
  TOOLS.picker.down(ctx, 5, 5); TOOLS.picker.up(ctx);
  assert.equal(picked.length, 0);
  TOOLS.picker.down(ctx, 2, 2); TOOLS.picker.up(ctx);
  assert.deepEqual(picked, [RED]);
});

function selectRect(ctx, x0, y0, x1, y1) {
  TOOLS.select.down(ctx, x0, y0); TOOLS.select.move(ctx, x1, y1); TOOLS.select.up(ctx, x1, y1);
}

test('select-move 2x2 block by +3 then commit: one undo restores both', () => {
  const { doc, ctx, history, img } = setup();
  ctx.color = BLUE; ctx.filled = true;
  TOOLS.rect.down(ctx, 1, 1); TOOLS.rect.up(ctx, 2, 2);
  assert.equal(history.undoStack.length, 1);
  selectRect(ctx, 1, 1, 2, 2);
  TOOLS.select.down(ctx, 1, 1); TOOLS.select.move(ctx, 3, 1); TOOLS.select.move(ctx, 4, 1); TOOLS.select.up(ctx, 4, 1);
  assert.equal(selectionApi.isFloating(), true);
  assert.equal(img().get(1, 1), TRANSPARENT); // lifted
  assert.equal(history.undoStack.length, 1);
  selectionApi.commitSelection(ctx);
  assert.equal(history.undoStack.length, 2);
  for (const [x, y] of [[4, 1], [5, 1], [4, 2], [5, 2]]) assert.equal(img().get(x, y), BLUE);
  for (const [x, y] of [[1, 1], [2, 1], [1, 2], [2, 2]]) assert.equal(img().get(x, y), TRANSPARENT);
  history.undo(doc);
  for (const [x, y] of [[1, 1], [2, 1], [1, 2], [2, 2]]) assert.equal(img().get(x, y), BLUE);
  assert.equal(lit(img()).length, 4);
  selectionApi.clearSelection(ctx);
});

test('select: clipped at edge, flip/rotate/delete one patch each, safe when empty', () => {
  const { ctx, history, img } = setup();
  selectionApi.clearSelection(ctx);
  selectionApi.commitSelection(ctx);
  selectionApi.selectionFlipH(ctx);
  selectionApi.deleteSelection(ctx);
  assert.equal(history.undoStack.length, 0);
  TOOLS.pen.down(ctx, 0, 0); TOOLS.pen.up(ctx, 0, 0);
  assert.equal(history.undoStack.length, 1);
  selectRect(ctx, 0, 0, 1, 0);
  selectionApi.selectionFlipH(ctx);
  assert.equal(history.undoStack.length, 2);
  assert.equal(img().get(1, 0), RED);
  selectionApi.selectionRotate90(ctx);
  assert.equal(history.undoStack.length, 3);
  assert.deepEqual(selectionApi.getSelection(), { x: 0, y: 0, w: 1, h: 2 });
  assert.equal(img().get(0, 1), RED);
  selectionApi.deleteSelection(ctx);
  assert.equal(history.undoStack.length, 4);
  assert.equal(lit(img()).length, 0);
  // clipped move
  TOOLS.pen.down(ctx, 6, 6); TOOLS.pen.up(ctx, 7, 6);
  selectRect(ctx, 6, 6, 7, 6);
  TOOLS.select.down(ctx, 6, 6); TOOLS.select.up(ctx, 7, 6);
  selectionApi.commitSelection(ctx);
  assert.equal(img().get(7, 6), RED);
  assert.equal(img().get(6, 6), TRANSPARENT);
  selectionApi.clearSelection(ctx);
});

test('select on locked layer: move blocked, delete blocked', () => {
  const { doc, ctx } = setup();
  selectRect(ctx, 0, 0, 2, 2);
  setLayerProp(doc, 0, 'locked', true);
  assert.deepEqual(TOOLS.select.down(ctx, 1, 1), { blocked: 'locked' });
  assert.deepEqual(selectionApi.deleteSelection(ctx), { blocked: 'locked' });
  selectionApi.clearSelection(ctx);
});

test('undo while floating cancels the move ONLY; the next undo undoes the rect; redo restores', () => {
  const { doc, ctx, history, img } = setup();
  selectionApi.clearSelection(ctx);
  installSelectionGuard(history, () => ctx);
  ctx.color = BLUE; ctx.filled = true;
  TOOLS.rect.down(ctx, 1, 1); TOOLS.rect.up(ctx, 2, 2);
  selectRect(ctx, 1, 1, 2, 2);
  TOOLS.select.down(ctx, 1, 1); TOOLS.select.move(ctx, 4, 1); TOOLS.select.up(ctx, 4, 1);
  assert.equal(selectionApi.isFloating(), true);
  history.undo(doc); // one undo: only the move goes away
  assert.equal(selectionApi.isFloating(), false);
  assert.equal(lit(img()).length, 4);
  assert.equal(img().get(1, 1), BLUE);
  assert.equal(history.undoStack.length, 1);
  history.undo(doc); // the next one removes the rect
  assert.equal(lit(img()).length, 0);
  history.redo(doc);
  assert.equal(lit(img()).length, 4);
  assert.equal(img().get(1, 1), BLUE);
  selectionApi.clearSelection(ctx);
});

test('redo while floating cancels the move only and keeps the redo stack', () => {
  const { doc, ctx, history, img } = setup();
  selectionApi.clearSelection(ctx);
  installSelectionGuard(history, () => ctx);
  ctx.filled = true;
  TOOLS.rect.down(ctx, 1, 1); TOOLS.rect.up(ctx, 2, 2);
  history.undo(doc);
  assert.equal(history.canRedo, true);
  TOOLS.pen.down(ctx, 6, 6); TOOLS.pen.up(ctx, 6, 6); // new action clears redo, so rebuild one
  history.undo(doc);
  selectRect(ctx, 6, 6, 6, 6); // empty-area selection, nothing changes when it floats
  TOOLS.select.down(ctx, 6, 6); TOOLS.select.up(ctx, 6, 6);
  assert.equal(selectionApi.isFloating(), true);
  history.redo(doc); // float changed nothing: behaves like before, the redo happens
  assert.equal(img().get(6, 6), RED);
  selectionApi.clearSelection(ctx);
});

test('stroke A, select, drag, one undo: A is still there and the move is gone', () => {
  const { doc, ctx, history, img } = setup();
  selectionApi.clearSelection(ctx);
  installSelectionGuard(history, () => ctx);
  TOOLS.pen.down(ctx, 1, 1); TOOLS.pen.up(ctx, 2, 1); // stroke A
  selectRect(ctx, 1, 1, 2, 1);
  TOOLS.select.down(ctx, 1, 1); TOOLS.select.move(ctx, 4, 3); TOOLS.select.up(ctx, 4, 3);
  history.undo(doc);
  assert.equal(img().get(1, 1), RED);
  assert.equal(img().get(2, 1), RED);
  assert.equal(img().get(4, 3), TRANSPARENT);
  assert.equal(history.undoStack.length, 1);
  selectionApi.clearSelection(ctx);
});

test('commit in the middle of a drag leaves later select moves harmless (no TypeError)', () => {
  const { ctx, img } = setup();
  selectionApi.clearSelection(ctx);
  ctx.filled = true;
  TOOLS.rect.down(ctx, 1, 1); TOOLS.rect.up(ctx, 2, 2);
  selectRect(ctx, 1, 1, 2, 2);
  TOOLS.select.down(ctx, 1, 1); TOOLS.select.move(ctx, 3, 1);
  selectionApi.commitSelection(ctx); // e.g. a tool switch mid-drag
  assert.doesNotThrow(() => { TOOLS.select.move(ctx, 4, 1); TOOLS.select.up(ctx, 4, 1); });
  selectRect(ctx, 6, 6, 7, 7);
  TOOLS.select.down(ctx, 6, 6); TOOLS.select.move(ctx, 6, 7);
  selectionApi.cancelFloat(ctx);
  assert.doesNotThrow(() => { TOOLS.select.move(ctx, 7, 7); TOOLS.select.up(ctx, 7, 7); });
  selectionApi.clearSelection(ctx);
  assert.ok(img());
});

test('cancelFloat restores pixels, no patch, keeps selection; no-op when not floating', () => {
  const { ctx, history, img } = setup();
  selectionApi.clearSelection(ctx);
  selectionApi.cancelFloat(ctx);
  ctx.filled = true;
  TOOLS.rect.down(ctx, 1, 1); TOOLS.rect.up(ctx, 2, 2);
  selectRect(ctx, 1, 1, 2, 2);
  TOOLS.select.down(ctx, 1, 1); TOOLS.select.up(ctx, 3, 1);
  selectionApi.cancelFloat(ctx);
  assert.equal(history.undoStack.length, 1);
  assert.equal(lit(img()).length, 4);
  assert.deepEqual(selectionApi.getSelection(), { x: 1, y: 1, w: 2, h: 2 });
  selectionApi.clearSelection(ctx);
});

test('zero-offset lift + commit pushes nothing', () => {
  const { ctx, history } = setup();
  selectionApi.clearSelection(ctx);
  ctx.filled = true;
  TOOLS.rect.down(ctx, 1, 1); TOOLS.rect.up(ctx, 2, 2);
  selectRect(ctx, 1, 1, 2, 2);
  TOOLS.select.down(ctx, 1, 1); TOOLS.select.up(ctx, 1, 1);
  assert.equal(selectionApi.isFloating(), true);
  selectionApi.commitSelection(ctx);
  assert.equal(history.undoStack.length, 1);
  selectionApi.clearSelection(ctx);
});

test('mirror stroke crossing the axis (9 wide) is one undo step', () => {
  const { doc, ctx, history, img } = setup(9, 4, { mirror: true });
  TOOLS.pen.down(ctx, 2, 1); TOOLS.pen.move(ctx, 4, 1); TOOLS.pen.up(ctx, 6, 1);
  assert.equal(history.undoStack.length, 1);
  assert.equal(img().get(4, 1), RED);
  history.undo(doc);
  assert.equal(lit(img()).length, 0);
});

test('eraser blocked on locked layer; picker ignores hidden layer', () => {
  const { doc, ctx, picked } = setup();
  TOOLS.pen.down(ctx, 1, 1); TOOLS.pen.up(ctx);
  setLayerProp(doc, 0, 'visible', false);
  TOOLS.picker.down(ctx, 1, 1); TOOLS.picker.up(ctx);
  assert.equal(picked.length, 0);
  setLayerProp(doc, 0, 'visible', true);
  setLayerProp(doc, 0, 'locked', true);
  assert.deepEqual(TOOLS.eraser.down(ctx, 1, 1), { blocked: 'locked' });
});

// ---- linked frames are read-only (release 2a, task 2) ----
import { createCharacter, setFrame, peekCel } from '../../js/core/anim.js';

function charSetup() {
  const doc = createCharacter({});
  const history = new History();
  const picked = [];
  const ctx = { doc, history, color: RED, mirror: false, filled: false, setColor: (c) => picked.push(c) };
  return { doc, history, ctx, picked };
}

test('linked frame blocks every drawing tool', () => {
  const { doc, history, ctx, picked } = charSetup();
  const L = doc.layers[0];
  setFrame(doc, 'idle/right/0');
  L.cels.get('idle/right/0') || L.img; // create own cel on the source frame
  L.img.set(4, 4, BLUE);
  setFrame(doc, 'idle/left/0');
  assert.equal(L.readOnly, true);
  for (const id of ['pen', 'eraser', 'fill', 'rect']) {
    assert.deepEqual(TOOLS[id].down(ctx, 4, 4), { blocked: 'linked' }, id);
    TOOLS[id].move(ctx, 5, 5); TOOLS[id].up(ctx);
  }
  selectionApi.clearSelection(ctx);
  TOOLS.select.down(ctx, 0, 0); TOOLS.select.move(ctx, 8, 8); TOOLS.select.up(ctx, 8, 8);
  assert.deepEqual(TOOLS.select.down(ctx, 2, 2), { blocked: 'linked' });
  assert.deepEqual(selectionApi.deleteSelection(ctx), { blocked: 'linked' });
  assert.equal(history.undoStack.length, 0);
  assert.equal(peekCel(L, 'idle/left/0'), null);
  assert.equal(L.cels.get('idle/right/0').get(4, 4), BLUE);
  // picker still sees the mirrored colour (x 4 -> 27)
  TOOLS.picker.down(ctx, 27, 4); TOOLS.picker.up();
  assert.deepEqual(picked, [BLUE]);
  selectionApi.clearSelection(ctx);
});

test('a committed move stays on the frame it was lifted from', () => {
  const { doc, history, ctx } = charSetup();
  const L = doc.layers[0];
  selectionApi.clearSelection(ctx);
  L.img.set(2, 2, RED);
  TOOLS.select.down(ctx, 0, 0); TOOLS.select.move(ctx, 4, 4); TOOLS.select.up(ctx, 4, 4);
  TOOLS.select.down(ctx, 2, 2); TOOLS.select.move(ctx, 6, 6); // drag by (4,4)
  assert.equal(selectionApi.isFloating(), true);
  selectionApi.commitSelection(ctx);
  setFrame(doc, 'walk/down/0');
  const a = peekCel(L, 'idle/down/0');
  assert.equal(a.get(6, 6), RED);
  assert.equal(a.get(2, 2), 0);
  assert.equal(peekCel(L, 'walk/down/0'), null);
  assert.equal(history.undoStack.length, 1);
  assert.equal(history.undoStack[0].frame, 'idle/down/0');
  selectionApi.clearSelection(ctx);
});

function liftAndDragOnA() {
  const env = charSetup();
  const L = env.doc.layers[0];
  selectionApi.clearSelection(env.ctx);
  L.img.set(2, 2, RED);
  L.img.set(3, 2, BLUE);
  const snapA = Uint32Array.from(L.img.data);
  TOOLS.select.down(env.ctx, 0, 0); TOOLS.select.move(env.ctx, 4, 4); TOOLS.select.up(env.ctx, 4, 4);
  TOOLS.select.down(env.ctx, 2, 2); TOOLS.select.move(env.ctx, 6, 6); // drag by (4,4)
  assert.equal(selectionApi.isFloating(), true);
  return { ...env, L, snapA };
}

test('a live float keeps its own frame when the frame switches before commit', () => {
  const { doc, history, ctx, L } = liftAndDragOnA();
  assert.equal(setFrame(doc, 'walk/down/0'), true);
  TOOLS.select.move(ctx, 7, 7); // drag on, now by (5,5)
  selectionApi.commitSelection(ctx);
  const a = peekCel(L, 'idle/down/0');
  const expected = new Uint32Array(32 * 32);
  expected[7 * 32 + 7] = RED;
  expected[7 * 32 + 8] = BLUE;
  assert.deepEqual([...a.data], [...expected]);
  assert.equal(peekCel(L, 'walk/down/0'), null);
  assert.equal(history.undoStack.length, 1);
  assert.equal(history.undoStack[0].frame, 'idle/down/0');
  selectionApi.clearSelection(ctx);
});

test('undo with a live float on another frame restores the lifted frame exactly', () => {
  const { doc, history, ctx, L, snapA } = liftAndDragOnA();
  installSelectionGuard(history, () => ctx);
  assert.equal(setFrame(doc, 'walk/down/0'), true);
  assert.ok(history.undo(doc));
  assert.deepEqual([...peekCel(L, 'idle/down/0').data], [...snapA]);
  assert.equal(peekCel(L, 'walk/down/0'), null);
  assert.equal(selectionApi.isFloating(), false);
  assert.equal(history.undoStack.length, 0);
  history.beforeUndoRedo = null;
  selectionApi.clearSelection(ctx);
});
