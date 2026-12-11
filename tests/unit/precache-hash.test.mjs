import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePrecacheHash, readBuild, readRecorded } from '../../tools/precache-hash.mjs';

test('precache-hash: app files match the recorded hash (else the offline cache would go stale)', () => {
  const rec = readRecorded();
  const now = computePrecacheHash();
  assert.equal(now, rec.hash,
    'Precached files changed since precache.hash was recorded: bump BUILD in js/version.js (and sw.js) and run `node tools/update-precache-hash.mjs`');
  assert.equal(rec.build, readBuild(), 'precache.hash was recorded for another BUILD: run `node tools/update-precache-hash.mjs`');
});
