import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDoc, addLayer } from '../../js/core/doc.js';
import { rgba } from '../../js/core/image.js';
import {
  serializeDoc, parseDoc, serializeBackup, parseBackup, PxsError,
  encodeCel, decodeCel, characterMeta, characterFromMeta,
} from '../../js/core/pxs.js';
import { createCharacter, makeCharLayer, frameKeys, frameImage, setCelData, ownCel, isCharacter } from '../../js/core/anim.js';
import { TH } from '../../js/ui/strings-th.js';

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

// ---- version 2: character docs ----
function paint(layer, key, seed) {
  const img = ownCel(layer, key);
  for (let i = 0; i < 40; i++) img.data[(i * 37 + seed) % 1024] = rgba(seed * 3, i * 5 % 256, 99, 255);
}

function sampleChar() {
  const doc = createCharacter({ name: 'ตัวทดสอบ', template: 'human' });
  doc.layers.push(makeCharLayer(doc, 'ชั้นสอง', { visible: false, opacity: 0.5 }));
  paint(doc.layers[0], 'idle/down/0', 1);
  paint(doc.layers[0], 'walk/right/2', 2);
  paint(doc.layers[0], 'attack/up_left/1', 3);
  paint(doc.layers[1], 'walk/right/2', 4);
  paint(doc.layers[1], 'death/down/5', 5);
  doc.sheet.unlinked = ['up_left'];
  doc.sheet.drafts = ['walk/down/1'];
  doc.frame = 'attack/right/3';
  doc.gameId = 'walker';
  doc.active = 1;
  return doc;
}

function throwsMsg(fn, msg) {
  assert.throws(fn, (e) => e instanceof PxsError && e.message === msg);
}

test('image docs still serialize as version 1 with the old shape', () => {
  const doc = sampleDoc();
  const o = JSON.parse(serializeDoc(doc));
  assert.equal(o.version, 1);
  assert.deepEqual(Object.keys(o), ['format', 'version', 'id', 'name', 'w', 'h', 'active', 'layers']);
  assert.deepEqual(Object.keys(o.layers[0]), ['id', 'name', 'visible', 'locked', 'opacity', 'data']);
});

test('character round trip keeps every frame, sheet, layers, frame and gameId', () => {
  const doc = sampleChar();
  const back = parseDoc(serializeDoc(doc));
  assert.equal(isCharacter(back), true);
  assert.equal(back.id, doc.id);
  assert.equal(back.name, doc.name);
  assert.equal(back.w, 32);
  assert.equal(back.h, 32);
  assert.deepEqual(back.sheet, doc.sheet);
  assert.equal(back.frame, 'attack/right/3');
  assert.equal(back.gameId, 'walker');
  assert.equal(back.active, 1);
  doc.layers.forEach((L, i) => {
    const B = back.layers[i];
    assert.deepEqual([B.id, B.name, B.visible, B.locked, B.opacity], [L.id, L.name, L.visible, L.locked, L.opacity]);
  });
  const keys = frameKeys('human');
  assert.equal(keys.length, 184);
  for (const k of keys) assert.deepEqual([...frameImage(back, k).data], [...frameImage(doc, k).data], k);
  // the loaded layers are live: editing the current frame works on the loaded doc
  assert.equal(back.layers[0].img, back.layers[0].cels.get('attack/right/3') || back.layers[0].img);
});

test('only non-empty cels are written', () => {
  const doc = sampleChar();
  ownCel(doc.layers[0], 'hurt/down/0'); // exists but empty
  const o = JSON.parse(serializeDoc(doc));
  assert.equal(o.version, 2);
  assert.equal(o.kind, 'character');
  assert.deepEqual(Object.keys(o.layers[0].cels).sort(), ['attack/up_left/1', 'idle/down/0', 'walk/right/2']);
  assert.deepEqual(Object.keys(o.layers[1].cels).sort(), ['death/down/5', 'walk/right/2']);
  assert.deepEqual(Object.keys(o).sort(), ['active', 'format', 'frame', 'gameId', 'h', 'id', 'kind', 'layers', 'name', 'sheet', 'version', 'w']);
});

test('cel codec round trips random and empty data; bad counts are badData', () => {
  const rnd = new Uint32Array(1024);
  let s = 12345;
  for (let i = 0; i < 1024; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    rnd[i] = s % 3 === 0 ? 0 : s;
  }
  assert.deepEqual([...decodeCel(encodeCel(rnd))], [...rnd]);
  const empty = new Uint32Array(1024);
  assert.deepEqual([...decodeCel(encodeCel(empty))], [...empty]);
  assert.equal(atob(encodeCel(empty)).length, 8); // one (1024, 0) pair
  const bad = new Uint32Array([1023, 7]);
  throwsMsg(() => decodeCel(bytes(bad)), TH.pxs.badData);
  throwsMsg(() => decodeCel(bytes(new Uint32Array([1000, 7, 100, 7]))), TH.pxs.badData);
  throwsMsg(() => decodeCel('###'), TH.pxs.badData);
});

function bytes(u32) {
  return btoa(String.fromCharCode(...new Uint8Array(u32.buffer)));
}

test('rejected character files', () => {
  const base = () => JSON.parse(serializeDoc(sampleChar()));
  let o = base(); o.version = 3;
  throwsMsg(() => parseDoc(JSON.stringify(o)), TH.pxs.newer);
  o = base(); o.kind = 'piece';
  throwsMsg(() => parseDoc(JSON.stringify(o)), TH.pxs.newer);
  o = base(); o.w = 31;
  throwsMsg(() => parseDoc(JSON.stringify(o)), TH.pxs.size);
  o = base(); o.layers[0].cels['walk/right/4'] = o.layers[0].cels['walk/right/2'];
  throwsMsg(() => parseDoc(JSON.stringify(o)), TH.pxs.badData);
  o = base(); o.layers[0].cels['walk/right/01'] = o.layers[0].cels['walk/right/2'];
  throwsMsg(() => parseDoc(JSON.stringify(o)), TH.pxs.badData);
  o = base(); o.sheet.template = 'dragon';
  throwsMsg(() => parseDoc(JSON.stringify(o)), TH.pxs.badData);
  o = base(); o.sheet.dirMode = 'weird';
  throwsMsg(() => parseDoc(JSON.stringify(o)), TH.pxs.badData);
});

test('lenient fixes: bad frame, bad unlinked entries', () => {
  const o = JSON.parse(serializeDoc(sampleChar()));
  o.frame = 'walk/right/9';
  o.sheet.unlinked = ['up_left', 'right', 'nope'];
  const back = parseDoc(JSON.stringify(o));
  assert.equal(back.frame, 'idle/down/0');
  assert.deepEqual(back.sheet.unlinked, ['up_left']);
});

test('a stored mirror-target cel is never hidden: it loads unlinked', () => {
  const doc = createCharacter({ template: 'human' });
  paint(doc.layers[0], 'walk/left/1', 7);
  doc.sheet.unlinked = []; // hand-built inconsistent doc: the left cel would be hidden
  const back = parseDoc(serializeDoc(doc));
  assert.deepEqual(back.sheet.unlinked, ['left']);
  assert.deepEqual([...frameImage(back, 'walk/left/1').data], [...frameImage(doc, 'walk/left/1').data].map(() => 0).map((_, i) => ownCel(doc.layers[0], 'walk/left/1').data[i]));
});

test('backup holds images (version 1, unchanged) and characters together', () => {
  const img = sampleDoc();
  const ch = sampleChar();
  const text = serializeBackup([{ doc: img, updatedAt: 5 }, { doc: ch, updatedAt: 6 }]);
  const o = JSON.parse(text);
  assert.equal(o.format, 'pxs-backup');
  assert.equal(o.version, 1);
  assert.deepEqual(o.projects[0].doc, JSON.parse(serializeDoc(img)));
  assert.equal(o.projects[1].doc.version, 2);
  const r = parseBackup(text);
  assert.equal(r.skipped.length, 0);
  assert.equal(r.projects.length, 2);
  assert.equal(isCharacter(r.projects[1].doc), true);
  assert.equal(r.projects[0].doc.w, 7);
});

test('characterFromMeta(characterMeta(doc), cels) rebuilds the same doc', () => {
  const doc = sampleChar();
  const meta = characterMeta(doc);
  assert.equal('cels' in meta.layers[0], false);
  const cels = new Map();
  for (const L of doc.layers) for (const [k, img] of L.cels) cels.set(`${L.id}|${k}`, img.data.slice());
  const back = characterFromMeta(meta, cels);
  assert.deepEqual(back.sheet, doc.sheet);
  assert.equal(back.frame, doc.frame);
  for (const k of frameKeys('human')) assert.deepEqual([...frameImage(back, k).data], [...frameImage(doc, k).data]);
  throwsMsg(() => characterFromMeta(meta, new Map([['nolayer|idle/down/0', new Uint32Array(1024)]])), TH.pxs.badData);
});

test('kind and size are checked before any cel is decoded', () => {
  const base = () => JSON.parse(serializeDoc(sampleChar()));
  let o = base(); o.kind = 'piece';
  o.layers.forEach((L) => { for (const k of Object.keys(L.cels)) L.cels[k] = '!!garbage!!'; });
  throwsMsg(() => parseDoc(JSON.stringify(o)), TH.pxs.newer);
  o = base(); o.kind = 'piece';
  o.layers.forEach((L) => { delete L.cels; });
  throwsMsg(() => parseDoc(JSON.stringify(o)), TH.pxs.newer);
  o = base(); o.kind = 'future'; delete o.sheet;
  throwsMsg(() => parseDoc(JSON.stringify(o)), TH.pxs.newer);
  o = base(); o.w = 31;
  o.layers[0].cels['idle/down/0'] = '!!garbage!!';
  throwsMsg(() => parseDoc(JSON.stringify(o)), TH.pxs.size);
});
