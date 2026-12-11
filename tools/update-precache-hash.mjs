// Records "BUILD hash" in precache.hash. Refuses unless BUILD changed since the last record, so
// the offline cache can never keep serving changed files under an old cache name.
// Usage: node tools/update-precache-hash.mjs
import fs from 'node:fs';
import { computePrecacheHash, readBuild, readRecorded, HASH_FILE } from './precache-hash.mjs';

const build = readBuild();
const swBuild = /const BUILD = '([^']+)'/.exec(fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8'))[1];
if (swBuild !== build) {
  console.error(`sw.js BUILD (${swBuild}) differs from js/version.js BUILD (${build}). Make them equal first.`);
  process.exit(1);
}
const rec = readRecorded();
if (rec.build === build) {
  console.error(`BUILD is still ${build}, the same as the last recorded one. Bump BUILD in js/version.js and sw.js first.`);
  process.exit(1);
}
fs.writeFileSync(HASH_FILE, `${build} ${computePrecacheHash()}\n`);
console.log(`recorded ${build}`);
