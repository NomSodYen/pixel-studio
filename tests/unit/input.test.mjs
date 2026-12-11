import test from 'node:test';
import assert from 'node:assert/strict';
import { screenToPixel, zoomAt, fitView } from '../../js/core/viewmath.js';
import { Stabilizer } from '../../js/core/stabilizer.js';
import { GestureMachine } from '../../js/core/gestures.js';

const ev = (type, id, pointerType, x, y, t, extra = {}) => ({ type, id, pointerType, x, y, t, ...extra });
function run(gm, events) {
  const all = [];
  for (const e of events) all.push(...gm.handle(e));
  return all;
}
const kinds = (a) => a.map((x) => x.kind);

test('screenToPixel floors', () => {
  assert.deepEqual(screenToPixel({ zoom: 8, panX: 100, panY: 50 }, 108, 58), [1, 1]);
  assert.deepEqual(screenToPixel({ zoom: 8, panX: 100, panY: 50 }, 99, 49), [-1, -1]);
});

test('zoomAt keeps pixel under cursor and clamps to int', () => {
  const v = { zoom: 8, panX: 100, panY: 50 };
  const before = screenToPixel(v, 144, 84);
  const v2 = zoomAt(v, 16, 144, 84);
  assert.equal(v2.zoom, 16);
  assert.deepEqual(screenToPixel(v2, 144, 84), before);
  assert.equal(zoomAt(v, 999, 0, 0).zoom, 64);
  assert.equal(zoomAt(v, 0.2, 0, 0).zoom, 1);
  assert.equal(zoomAt(v, 2.6, 0, 0).zoom, 3);
  assert.ok(Number.isInteger(zoomAt(v, 5, 33, 71).panX));
});

test('fitView', () => {
  const v = fitView(32, 32, 1180, 820);
  assert.equal(v.zoom, 24);
  assert.equal(v.panX, Math.floor((1180 - 32 * 24) / 2));
  assert.equal(v.panY, Math.floor((820 - 32 * 24) / 2));
  assert.equal(fitView(256, 256, 100, 100).zoom, 1);
});

test('stabilizer', () => {
  const s0 = new Stabilizer(0);
  assert.deepEqual(s0.push(5, 7), [5, 7]);
  assert.deepEqual(s0.push(10.5, 1), [10.5, 1]);
  const s = new Stabilizer(3);
  assert.deepEqual(s.push(0, 0), [0, 0]);
  assert.deepEqual(s.push(8, 4), [2, 1]);
  s.reset();
  assert.deepEqual(s.push(100, 100), [100, 100]);
});

test('pen stroke ignores touches entirely (palm)', () => {
  const gm = new GestureMachine({});
  const a = run(gm, [
    ev('down', 1, 'pen', 10, 10, 0),
    ev('down', 2, 'touch', 200, 200, 5),
    ev('move', 2, 'touch', 280, 200, 10),
    ev('move', 1, 'pen', 12, 10, 15),
    ev('up', 1, 'pen', 12, 10, 20),
  ]);
  assert.deepEqual(kinds(a), ['stroke-start', 'stroke-move', 'stroke-end']);
  // palm that began during the stroke stays ignored after the pen lifts
  const b = run(gm, [ev('move', 2, 'touch', 300, 200, 30), ev('up', 2, 'touch', 300, 200, 40)]);
  assert.deepEqual(b, []);
});

test('pen landing while a finger pans drops that finger', () => {
  const gm = new GestureMachine({});
  const a = run(gm, [
    ev('down', 2, 'touch', 200, 200, 0),
    ev('down', 1, 'pen', 10, 10, 5),
    ev('move', 2, 'touch', 250, 200, 10),
    ev('up', 1, 'pen', 10, 10, 20),
    ev('move', 2, 'touch', 260, 200, 30),
  ]);
  assert.deepEqual(kinds(a), ['stroke-start', 'stroke-end']);
});

test('one finger pans incrementally', () => {
  const gm = new GestureMachine({});
  const a = run(gm, [
    ev('down', 1, 'touch', 100, 100, 0),
    ev('move', 1, 'touch', 130, 110, 20),
    ev('move', 1, 'touch', 140, 110, 40),
    ev('up', 1, 'touch', 140, 110, 60),
  ]);
  assert.deepEqual(a, [{ kind: 'pan', dx: 30, dy: 10 }, { kind: 'pan', dx: 10, dy: 0 }]);
});

test('two-finger tap -> exactly one undo, net pan 0', () => {
  const gm = new GestureMachine({});
  const a = run(gm, [
    ev('down', 1, 'touch', 100, 100, 0),
    ev('down', 2, 'touch', 200, 100, 40),
    ev('move', 1, 'touch', 103, 100, 100),
    ev('move', 2, 'touch', 203, 101, 110),
    ev('up', 1, 'touch', 103, 100, 180),
    ev('up', 2, 'touch', 203, 101, 200),
  ]);
  assert.equal(a.filter((x) => x.kind === 'undo').length, 1);
  assert.equal(a.filter((x) => x.kind === 'redo').length, 0);
  assert.equal(a.at(-1).kind, 'undo');
  const pans = a.filter((x) => x.kind === 'pan' || x.kind === 'pinch');
  const sx = pans.reduce((s, x) => s + x.dx, 0);
  const sy = pans.reduce((s, x) => s + x.dy, 0);
  assert.ok(Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9);
  const reset = a.find((x) => x.reset);
  assert.ok(reset && reset.scale === 1);
});

test('two-finger move of 40px -> no undo', () => {
  const gm = new GestureMachine({});
  const a = run(gm, [
    ev('down', 1, 'touch', 100, 100, 0),
    ev('down', 2, 'touch', 200, 100, 40),
    ev('move', 1, 'touch', 140, 100, 100),
    ev('up', 1, 'touch', 140, 100, 180),
    ev('up', 2, 'touch', 200, 100, 200),
  ]);
  assert.ok(!kinds(a).includes('undo'));
});

test('slow two-finger touch (> 300 ms) -> no undo', () => {
  const gm = new GestureMachine({});
  const a = run(gm, [
    ev('down', 1, 'touch', 100, 100, 0),
    ev('down', 2, 'touch', 200, 100, 40),
    ev('up', 1, 'touch', 100, 100, 280),
    ev('up', 2, 'touch', 200, 100, 320),
  ]);
  assert.deepEqual(a, []);
});

test('three-finger tap -> redo', () => {
  const gm = new GestureMachine({});
  const a = run(gm, [
    ev('down', 1, 'touch', 100, 100, 0),
    ev('down', 2, 'touch', 200, 100, 20),
    ev('down', 3, 'touch', 300, 100, 40),
    ev('up', 1, 'touch', 100, 100, 150),
    ev('up', 2, 'touch', 200, 100, 160),
    ev('up', 3, 'touch', 300, 100, 170),
  ]);
  assert.deepEqual(kinds(a), ['redo']);
});

test('pinch 100 -> 200 gives last scale 2 (cumulative)', () => {
  const gm = new GestureMachine({});
  const a = run(gm, [
    ev('down', 1, 'touch', 100, 100, 0),
    ev('down', 2, 'touch', 200, 100, 10),
    ev('move', 2, 'touch', 250, 100, 500),
    ev('move', 2, 'touch', 300, 100, 520),
    ev('up', 1, 'touch', 100, 100, 900),
    ev('up', 2, 'touch', 300, 100, 910),
  ]);
  const pinches = a.filter((x) => x.kind === 'pinch');
  assert.equal(pinches.length, 2);
  assert.equal(pinches[0].begin, true);
  assert.equal(pinches[1].scale, 2);
  assert.equal(pinches[1].cx, 200);
  assert.equal(pinches[0].dx + pinches[1].dx, 50);
  assert.ok(!kinds(a).includes('undo'));
});

test('fingerDraw: 1 finger strokes; second finger cancels stroke before pinch', () => {
  const gm = new GestureMachine({ fingerDraw: true });
  const a = run(gm, [
    ev('down', 1, 'touch', 100, 100, 0),
    ev('move', 1, 'touch', 110, 100, 400),
    ev('down', 2, 'touch', 200, 100, 800),
    ev('move', 2, 'touch', 260, 100, 900),
    ev('up', 1, 'touch', 110, 100, 1200),
    ev('up', 2, 'touch', 260, 100, 1210),
  ]);
  assert.deepEqual(kinds(a).slice(0, 4), ['stroke-start', 'stroke-move', 'stroke-cancel', 'pinch']);
  assert.ok(!kinds(a).includes('stroke-end'));
});

test('fingerDraw: single finger ends stroke; raw float coords pass through', () => {
  const gm = new GestureMachine({ fingerDraw: true });
  const a = run(gm, [
    ev('down', 1, 'touch', 10.5, 20.25, 0),
    ev('up', 1, 'touch', 11.5, 20.25, 50),
  ]);
  assert.deepEqual(a, [
    { kind: 'stroke-start', x: 10.5, y: 20.25 },
    { kind: 'stroke-end', x: 11.5, y: 20.25 },
  ]);
});

test('mouse: left strokes, middle or space pans, cancel cancels', () => {
  const gm = new GestureMachine({});
  assert.deepEqual(kinds(run(gm, [
    ev('down', 1, 'mouse', 5, 5, 0, { button: 0 }),
    ev('move', 1, 'mouse', 6, 5, 1),
    ev('up', 1, 'mouse', 6, 5, 2),
  ])), ['stroke-start', 'stroke-move', 'stroke-end']);
  const p = run(gm, [
    ev('down', 1, 'mouse', 5, 5, 10, { button: 1 }),
    ev('move', 1, 'mouse', 9, 8, 11),
    ev('up', 1, 'mouse', 9, 8, 12),
  ]);
  assert.deepEqual(p, [{ kind: 'pan', dx: 4, dy: 3 }]);
  gm.spaceHeld = true;
  const q = run(gm, [
    ev('down', 1, 'mouse', 5, 5, 20, { button: 0 }),
    ev('move', 1, 'mouse', 7, 5, 21),
    ev('up', 1, 'mouse', 7, 5, 22),
  ]);
  assert.deepEqual(q, [{ kind: 'pan', dx: 2, dy: 0 }]);
  gm.spaceHeld = false;
  assert.deepEqual(kinds(run(gm, [
    ev('down', 1, 'mouse', 5, 5, 30, { button: 0 }),
    ev('cancel', 1, 'mouse', 5, 5, 31),
  ])), ['stroke-start', 'stroke-cancel']);
});

test('pen cancel -> stroke-cancel', () => {
  const gm = new GestureMachine({});
  assert.deepEqual(kinds(run(gm, [
    ev('down', 1, 'pen', 1, 1, 0),
    ev('cancel', 1, 'pen', 1, 1, 5),
  ])), ['stroke-start', 'stroke-cancel']);
});

// ---- final review wave: stuck ids, 3->2 jump, dead pen, tap-after-pen, reset ----
test('F1: a touch id whose up was lost during a pen stroke pans normally when it comes back', () => {
  const gm = new GestureMachine({});
  run(gm, [
    ev('down', 1, 'pen', 10, 10, 0),
    ev('down', 3, 'touch', 200, 200, 5), // palm: ignored for its whole life
    ev('up', 1, 'pen', 10, 10, 20),
    // touch id 3 up never arrives (lost)
  ]);
  const a = run(gm, [
    ev('down', 3, 'touch', 100, 100, 1000),
    ev('move', 3, 'touch', 130, 100, 1020),
    ev('up', 3, 'touch', 130, 100, 1040),
  ]);
  assert.deepEqual(a, [{ kind: 'pan', dx: 30, dy: 0 }]);
});

test('F1: a duplicate touch-down for a tracked id cancels the stale finger stroke first', () => {
  const gm = new GestureMachine({ fingerDraw: true });
  const a = run(gm, [ev('down', 1, 'touch', 10, 10, 0), ev('down', 1, 'touch', 12, 10, 500)]);
  assert.deepEqual(kinds(a), ['stroke-start', 'stroke-cancel', 'stroke-start']);
});

test('F1: ghost finger from a lost up does not turn a later two-finger tap into a redo', () => {
  const gm = new GestureMachine({});
  run(gm, [ev('down', 5, 'touch', 50, 50, 0)]); // up for id 5 lost
  const a = run(gm, [
    ev('down', 5, 'touch', 60, 60, 1000), // same id again: the stale entry is replaced
    ev('up', 5, 'touch', 60, 60, 1020),
    ev('down', 21, 'touch', 100, 100, 2000),
    ev('down', 22, 'touch', 200, 100, 2010),
    ev('up', 21, 'touch', 100, 100, 2050),
    ev('up', 22, 'touch', 200, 100, 2060),
  ]);
  assert.deepEqual(kinds(a), ['undo']);
});

test('F2: lifting one of three fingers re-baselines the pinch (no scale/pan jump)', () => {
  const gm = new GestureMachine({});
  run(gm, [
    ev('down', 1, 'touch', 100, 100, 0),
    ev('down', 2, 'touch', 200, 100, 10),
    ev('down', 3, 'touch', 100, 300, 20),
    ev('up', 1, 'touch', 100, 100, 700),
  ]);
  const a = run(gm, [ev('move', 2, 'touch', 202, 100, 720)]);
  assert.equal(a.length, 1);
  assert.equal(a[0].kind, 'pinch');
  assert.equal(a[0].begin, true);
  assert.ok(Math.abs(a[0].scale - 1) < 0.02, `scale ${a[0].scale}`);
  assert.ok(Math.abs(a[0].dx - 1) < 1e-9 && Math.abs(a[0].dy) < 1e-9, `pan ${a[0].dx},${a[0].dy}`);
});

test('F3: a pen-down after a lost pen-up cancels the old stroke and starts the new one', () => {
  const gm = new GestureMachine({});
  const a = run(gm, [
    ev('down', 7, 'pen', 10, 10, 0),
    ev('down', 8, 'pen', 40, 40, 900), // up/cancel for 7 never came
    ev('move', 8, 'pen', 44, 40, 910),
    ev('up', 8, 'pen', 44, 40, 920),
  ]);
  assert.deepEqual(kinds(a), ['stroke-start', 'stroke-cancel', 'stroke-start', 'stroke-move', 'stroke-end']);
  assert.equal(gm.penId, null);
});

test('F3: same for the mouse', () => {
  const gm = new GestureMachine({});
  const a = run(gm, [
    ev('down', 1, 'mouse', 10, 10, 0, { button: 0 }),
    ev('down', 1, 'mouse', 20, 20, 900, { button: 0 }),
    ev('up', 1, 'mouse', 20, 20, 920, { button: 0 }),
  ]);
  assert.deepEqual(kinds(a), ['stroke-start', 'stroke-cancel', 'stroke-start', 'stroke-end']);
});

test('tap suppression: a two-finger tap within 300 ms after pen activity does nothing', () => {
  const gm = new GestureMachine({});
  run(gm, [ev('down', 1, 'pen', 10, 10, 0), ev('move', 1, 'pen', 20, 10, 50), ev('up', 1, 'pen', 20, 10, 100)]);
  const tap = (t0) => run(gm, [
    ev('down', 21, 'touch', 100, 100, t0),
    ev('down', 22, 'touch', 200, 100, t0 + 10),
    ev('up', 21, 'touch', 100, 100, t0 + 40),
    ev('up', 22, 'touch', 200, 100, t0 + 50),
  ]);
  assert.ok(!kinds(tap(150)).includes('undo'), 'tap 50 ms after the pen lifted is a palm');
  assert.ok(kinds(tap(1000)).includes('undo'), 'a later tap still undoes');
});

test('reset() drops every tracked pointer and cancels an open stroke', () => {
  const gm = new GestureMachine({});
  run(gm, [ev('down', 7, 'pen', 10, 10, 0)]);
  const a = gm.reset();
  assert.deepEqual(kinds(a), ['stroke-cancel']);
  assert.equal(gm.penId, null);
  const b = run(gm, [ev('down', 7, 'pen', 10, 10, 10)]);
  assert.deepEqual(kinds(b), ['stroke-start']);
  gm.reset();
  run(gm, [ev('down', 1, 'touch', 1, 1, 0), ev('down', 2, 'touch', 9, 9, 5)]);
  assert.deepEqual(gm.reset(), []);
  assert.equal(gm.touches.size, 0);
});
