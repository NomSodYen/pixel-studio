import { test } from 'node:test';
import assert from 'node:assert/strict';
import { celKey, planCelWrites } from '../../js/core/celstore.js';
import { createCharacter, makeCharLayer, setCelData, setFrame } from '../../js/core/anim.js';
import { removeLayer } from '../../js/core/doc.js';
import { clearFrame } from '../../js/core/frame-ops.js';

const px = (n) => { const d = new Uint32Array(1024); d[n] = 0xff0000ff; return d; };

function sample() {
  const doc = createCharacter({ name: 't' });
  doc.layers.push(makeCharLayer(doc, 'two'));
  setCelData(doc.layers[0], 'idle/down/0', px(1));
  setCelData(doc.layers[0], 'walk/down/1', px(2));
  setCelData(doc.layers[1], 'idle/down/0', px(3));
  return doc;
}

test('celKey joins project, layer and frame', () => {
  assert.equal(celKey('p', 'L', 'walk/right/2'), 'p|L|walk/right/2');
});

test('fresh plan puts every non-empty cel and deletes nothing', () => {
  const doc = sample();
  setCelData(doc.layers[1], 'walk/down/0', new Uint32Array(1024)); // empty cel: not stored
  const plan = planCelWrites(undefined, doc);
  assert.equal(plan.fresh, true);
  assert.equal(plan.puts.length, 3);
  assert.deepEqual(plan.deletes, []);
  assert.equal(plan.next.size, 3);
  assert.ok(plan.puts.every((p) => p.k.startsWith(doc.id + '|') && p.data.length === 1024));
});

test('an unchanged doc has nothing to write', () => {
  const doc = sample();
  const saved = planCelWrites(undefined, doc).next;
  const plan = planCelWrites(saved, doc);
  assert.equal(plan.fresh, false);
  assert.equal(plan.puts.length, 0);
  assert.equal(plan.deletes.length, 0);
  for (const [k, v] of plan.next) assert.equal(v, saved.get(k), 'unchanged cel reuses its copy');
});

test('one stroke = 1 put, 0 deletes', () => {
  const doc = sample();
  const saved = planCelWrites(undefined, doc).next;
  doc.layers[0].cels.get('idle/down/0').data[40] = 0xff00ff00;
  const plan = planCelWrites(saved, doc);
  assert.equal(plan.puts.length, 1);
  assert.equal(plan.puts[0].k, celKey(doc.id, doc.layers[0].id, 'idle/down/0'));
  assert.equal(plan.deletes.length, 0);
});

test('a new cel is a put', () => {
  const doc = sample();
  const saved = planCelWrites(undefined, doc).next;
  setCelData(doc.layers[1], 'walk/up/0', px(9));
  const plan = planCelWrites(saved, doc);
  assert.equal(plan.puts.length, 1);
  assert.equal(plan.deletes.length, 0);
});

test('clearFrame on a frame drawn on 2 layers = 2 deletes', () => {
  const doc = sample();
  const saved = planCelWrites(undefined, doc).next;
  assert.ok(setFrame(doc, 'idle/down/0'));
  assert.ok(clearFrame(doc).patch);
  const plan = planCelWrites(saved, doc);
  assert.equal(plan.puts.length, 0);
  assert.deepEqual(plan.deletes.sort(), [
    celKey(doc.id, doc.layers[0].id, 'idle/down/0'),
    celKey(doc.id, doc.layers[1].id, 'idle/down/0'),
  ].sort());
});

test('removing a layer deletes that layer\'s keys', () => {
  const doc = sample();
  const saved = planCelWrites(undefined, doc).next;
  const gone = doc.layers[0].id;
  removeLayer(doc, 0);
  const plan = planCelWrites(saved, doc);
  assert.equal(plan.puts.length, 0);
  assert.deepEqual(plan.deletes.sort(), [celKey(doc.id, gone, 'idle/down/0'), celKey(doc.id, gone, 'walk/down/1')].sort());
});

test('changing the doc after planning does not change next', () => {
  const doc = sample();
  const plan = planCelWrites(undefined, doc);
  const k = celKey(doc.id, doc.layers[0].id, 'idle/down/0');
  const before = plan.next.get(k).slice();
  doc.layers[0].cels.get('idle/down/0').data.fill(7);
  assert.deepEqual(plan.next.get(k), before);
});
