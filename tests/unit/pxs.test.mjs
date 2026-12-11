import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDoc, addLayer } from '../../js/core/doc.js';
import { rgba } from '../../js/core/image.js';
import { serializeDoc, parseDoc, serializeBackup, parseBackup, PxsError } from '../../js/core/pxs.js';

function sampleDoc(name = 'ภาพทดสอบ') {
  const doc = createDoc({ w: 7, h: 5, name });
  doc.layers[0].img.set(1, 2, rgba(10, 20, 30, 255));
  doc.layers[0].img.set(6, 4, rgba(255, 0, 128, 77));
  addLayer(doc, 'ชั้นสอง');
  doc.layers[1].img.set(0, 0, rgba(1, 2, 3, 4));
  doc.layers[1].visible = false;
  doc.layers[1].locked = true;
  doc.layers[1].opacity = 0.5;
  doc.active = 0;
  return doc;
}

test('round-trip keeps pixels, layer props, active, ids and Thai names', () => {
  const doc = sampleDoc();
  const back = parseDoc(serializeDoc(doc));
  assert.equal(back.id, doc.id);
  assert.equal(back.name, 'ภาพทดสอบ');
  assert.equal(back.w, 7);
  assert.equal(back.h, 5);
  assert.equal(back.active, 0);
  assert.equal(back.layers.length, 2);
  doc.layers.forEach((L, i) => {
    const B = back.layers[i];
    assert.equal(B.id, L.id);
    assert.equal(B.name, L.name);
    assert.equal(B.visible, L.visible);
    assert.equal(B.locked, L.locked);
    assert.equal(B.opacity, L.opacity);
    assert.equal(B.img.w, 7);
    assert.deepEqual([...B.img.data], [...L.img.data]);
  });
});

test('256x256 round-trip works (no call-stack overflow)', () => {
  const doc = createDoc({ w: 256, h: 256 });
  doc.layers[0].img.data.fill(rgba(9, 8, 7, 255));
  const back = parseDoc(serializeDoc(doc));
  assert.equal(back.layers[0].img.data[65535], rgba(9, 8, 7, 255));
});

test('serialized form has the documented shape', () => {
  const o = JSON.parse(serializeDoc(sampleDoc()));
  assert.equal(o.format, 'pxs');
  assert.equal(o.version, 1);
  assert.equal(typeof o.layers[0].data, 'string');
});

test('tampered base64 length throws PxsError', () => {
  const o = JSON.parse(serializeDoc(sampleDoc()));
  o.layers[0].data = o.layers[0].data.slice(0, -8);
  assert.throws(() => parseDoc(JSON.stringify(o)), PxsError);
});

test('invalid base64 throws PxsError', () => {
  const o = JSON.parse(serializeDoc(sampleDoc()));
  o.layers[0].data = '!!!not base64!!!';
  assert.throws(() => parseDoc(JSON.stringify(o)), PxsError);
});

test('version 2 throws PxsError', () => {
  const o = JSON.parse(serializeDoc(sampleDoc()));
  o.version = 2;
  assert.throws(() => parseDoc(JSON.stringify(o)), (e) => e instanceof PxsError && /อัปเดต/.test(e.message));
});

test('wrong format, bad JSON, bad size throw PxsError', () => {
  const o = JSON.parse(serializeDoc(sampleDoc()));
  assert.throws(() => parseDoc(JSON.stringify({ ...o, format: 'png' })), PxsError);
  assert.throws(() => parseDoc('{nope'), PxsError);
  assert.throws(() => parseDoc('null'), PxsError);
  assert.throws(() => parseDoc(JSON.stringify({ ...o, w: 0 })), PxsError);
  assert.throws(() => parseDoc(JSON.stringify({ ...o, w: 257 })), PxsError);
  assert.throws(() => parseDoc(JSON.stringify({ ...o, h: 1.5 })), PxsError);
  assert.throws(() => parseDoc(JSON.stringify({ ...o, layers: [] })), PxsError);
});

test('active is clamped into range', () => {
  const o = JSON.parse(serializeDoc(sampleDoc()));
  assert.equal(parseDoc(JSON.stringify({ ...o, active: 99 })).active, 1);
  assert.equal(parseDoc(JSON.stringify({ ...o, active: -3 })).active, 0);
  assert.equal(parseDoc(JSON.stringify({ ...o, active: 'x' })).active, 0);
});

test('backup round-trip with 3 projects preserves order and updatedAt', () => {
  const entries = [
    { doc: sampleDoc('หนึ่ง'), updatedAt: 3000 },
    { doc: sampleDoc('two'), updatedAt: 1000 },
    { doc: sampleDoc('三'), updatedAt: 2000 },
  ];
  const text = serializeBackup(entries);
  assert.equal(JSON.parse(text).format, 'pxs-backup');
  const { projects, skipped } = parseBackup(text);
  assert.deepEqual(skipped, []);
  assert.equal(projects.length, 3);
  projects.forEach((b, i) => {
    assert.equal(b.updatedAt, entries[i].updatedAt);
    assert.equal(b.doc.name, entries[i].doc.name);
    assert.deepEqual([...b.doc.layers[0].img.data], [...entries[i].doc.layers[0].img.data]);
  });
});

test('parseBackup skips a corrupt project and reports it', () => {
  const entries = [
    { doc: sampleDoc('A'), updatedAt: 1 },
    { doc: sampleDoc('ชื่อเสีย'), updatedAt: 2 },
    { doc: sampleDoc('C'), updatedAt: 3 },
  ];
  const o = JSON.parse(serializeBackup(entries));
  o.projects[1].doc.layers[0].data = o.projects[1].doc.layers[0].data.slice(0, -8);
  const { projects, skipped } = parseBackup(JSON.stringify(o));
  assert.deepEqual(projects.map((p) => p.doc.name), ['A', 'C']);
  assert.deepEqual(projects.map((p) => p.updatedAt), [1, 3]);
  assert.deepEqual(skipped, [{ index: 1, name: 'ชื่อเสีย', reason: 'ข้อมูลภาพในไฟล์เสียหาย' }]);
});

test('parseBackup skips non-object entries with empty name', () => {
  const o = JSON.parse(serializeBackup([{ doc: sampleDoc('A'), updatedAt: 1 }]));
  o.projects.push(null, { updatedAt: 'x', doc: {} });
  const { projects, skipped } = parseBackup(JSON.stringify(o));
  assert.equal(projects.length, 1);
  assert.deepEqual(skipped.map((s) => [s.index, s.name]), [[1, ''], [2, '']]);
  assert.ok(skipped.every((s) => s.reason.length > 0));
});

test('empty backup and serializeBackup([]) round-trip', () => {
  assert.deepEqual(parseBackup(serializeBackup([])), { projects: [], skipped: [] });
  assert.deepEqual(parseBackup(JSON.stringify({ format: 'pxs-backup', version: 1, projects: [] })), { projects: [], skipped: [] });
});

test('parseBackup rejects bad envelope', () => {
  assert.throws(() => parseBackup('{x'), PxsError);
  assert.throws(() => parseBackup(JSON.stringify({ format: 'pxs', version: 1, projects: [] })), PxsError);
  assert.throws(() => parseBackup(JSON.stringify({ format: 'pxs-backup', version: 2, projects: [] })), PxsError);
  assert.throws(() => parseBackup(JSON.stringify({ format: 'pxs-backup', version: 1 })), PxsError);
});
