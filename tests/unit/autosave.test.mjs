import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutosave } from '../../js/ui/autosave.js';
import { relativeThai, thaiDate } from '../../js/ui/home.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeStore({ failWith = null, gate = null } = {}) {
  const s = { saves: [], active: 0, maxActive: 0, persisted: 0, failWith, gate };
  s.saveProject = async (doc, thumb) => {
    s.active++;
    s.maxActive = Math.max(s.maxActive, s.active);
    if (s.gate) await s.gate;
    s.active--;
    if (s.failWith) throw s.failWith;
    s.saves.push({ rev: doc.rev, thumb });
  };
  s.requestPersist = async () => { s.persisted++; };
  return s;
}

test('debounces many schedules into one save', async () => {
  const doc = { rev: 0 };
  const store = fakeStore();
  const a = createAutosave({ store, getDoc: () => doc, makeThumb: () => 'T', delay: 30 });
  for (let i = 0; i < 5; i++) { doc.rev = i; a.schedule(); await sleep(5); }
  assert.equal(store.saves.length, 0);
  await sleep(80);
  assert.equal(store.saves.length, 1);
  assert.equal(store.saves[0].rev, 4);
  assert.equal(store.saves[0].thumb, 'T');
});

test('never two saves in flight; latest change is queued and saved', async () => {
  const doc = { rev: 1 };
  let open;
  const store = fakeStore({ gate: new Promise((r) => { open = r; }) });
  const a = createAutosave({ store, getDoc: () => doc, makeThumb: () => null, delay: 10 });
  a.schedule();
  await sleep(30); // first save is now blocked in flight
  doc.rev = 2; a.schedule();
  await sleep(30);
  assert.equal(store.maxActive, 1);
  store.gate = null; open();
  await a.flush();
  assert.equal(store.maxActive, 1);
  assert.equal(store.saves.at(-1).rev, 2);
});

test('flush saves immediately and resolves after the save', async () => {
  const doc = { rev: 7 };
  const store = fakeStore();
  const a = createAutosave({ store, getDoc: () => doc, makeThumb: () => null, delay: 5000 });
  a.schedule();
  const ok = await a.flush();
  assert.equal(ok, true);
  assert.equal(store.saves.length, 1);
});

test('flush with nothing pending does not save', async () => {
  const store = fakeStore();
  const a = createAutosave({ store, getDoc: () => ({ rev: 0 }), makeThumb: () => null, delay: 10 });
  assert.equal(await a.flush(), true);
  assert.equal(store.saves.length, 0);
});

test('requestPersist runs once, after the first successful save', async () => {
  const doc = { rev: 0 };
  const store = fakeStore();
  const a = createAutosave({ store, getDoc: () => doc, makeThumb: () => null, delay: 5 });
  a.schedule(); await a.flush();
  doc.rev = 1; a.schedule(); await a.flush();
  assert.equal(store.persisted, 1);
});

test('failed save reports the error, keeps work dirty, does not loop, and flush retries once', async () => {
  const doc = { rev: 0 };
  const err = Object.assign(new Error('full'), { kind: 'quota' });
  const store = fakeStore({ failWith: err });
  const errors = [];
  const a = createAutosave({ store, getDoc: () => doc, makeThumb: () => null, delay: 5, onError: (e) => errors.push(e.kind) });
  a.schedule();
  await sleep(60);
  assert.deepEqual(errors, ['quota']);
  assert.equal(store.persisted, 0);
  const ok = await a.flush();
  assert.equal(ok, false);
  assert.equal(errors.length, 2);
  store.failWith = null;
  assert.equal(await a.flush(), true);
  assert.equal(store.saves.length, 1);
});

test('beforeFlush (commit selection) runs on flush', async () => {
  const doc = { rev: 0 };
  let called = 0;
  const store = fakeStore();
  const a = createAutosave({ store, getDoc: () => doc, makeThumb: () => null, delay: 5000, beforeFlush: () => { called++; } });
  await a.flush({ commit: true });
  assert.equal(called, 1);
});

test('relativeThai', () => {
  const now = new Date(2026, 11, 11, 15, 0, 0).getTime();
  const ago = (ms) => now - ms;
  const M = 60000, H = 3600000, D = 86400000;
  assert.equal(relativeThai(ago(10000), now), 'เมื่อสักครู่');
  assert.equal(relativeThai(ago(5 * M), now), '5 นาทีที่แล้ว');
  assert.equal(relativeThai(ago(2 * H), now), '2 ชั่วโมงที่แล้ว');
  assert.equal(relativeThai(ago(D), now), 'เมื่อวาน');
  assert.equal(relativeThai(ago(3 * D), now), '3 วันที่แล้ว');
  assert.equal(relativeThai(new Date(2026, 10, 20, 9, 0).getTime(), now), '20/11/2569');
  assert.equal(relativeThai(now + 5000, now), 'เมื่อสักครู่');
  assert.equal(thaiDate(new Date(2026, 0, 3).getTime()), '3/1/2569');
});
