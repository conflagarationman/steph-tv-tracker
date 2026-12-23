import { cleanDoc } from './clean.mjs';
import { merge } from './merge.mjs';
import assert from 'node:assert/strict';

let pass = 0, fail = 0;
const test = (name, fn) => {
  try { fn(); pass++; console.log(`PASS  ${name}`); }
  catch (e) { fail++; console.log(`FAIL  ${name}\n        ${e.message}`); }
};
const T1 = '2026-07-15T11:00:00.000Z';
const HTML = '<img src=x onerror=alert(1)>';

// One of everything the page writes today.
const good = () => ({
  version: 1,
  updatedAt: T1,
  overrides: {
    3: { season: 3, ep: 37, epsWatched: 135, lastWatched: '2026-07-16', start: '2026-07-01', queued: null, dormant: false, s: 'watching', updatedAt: T1 },
    9: { __deleted: true, updatedAt: T1 },
    12: { s: 'done', cy: 2026, cm: 7, updatedAt: T1 }
  },
  customShows: {
    1784868196939: {
      id: 1784868196939, t: 'Tom & Jerry <3', s: 'queue', custom: true, season: null, ep: null, epsWatched: 0, cy: null, cm: null,
      lastWatched: null, start: null, queued: '2026-07-24', dormant: false, updatedAt: T1,
      tmdb: { tmdbId: 241609, matchedName: 'Tom & Jerry', poster: '/lcp63INKEsVHUly9eayx7gEEOcG.jpg', epCounts: { 1: 9, 2: 10 }, meta: { status: 'Ended' } }
    }
  },
  history: [
    { id: 3, title: 'Bluey (2018)', action: 'watched', season: 3, ep: 37, at: T1, src: 'jellyfin' },
    { id: 4, title: 'X', action: 'added, watching', season: 1, ep: 1, at: '2026-07-15T11:00:00Z' }
  ],
  dismissed: [114, '114:7:15'],
  historyRemoved: ['3@2026-07-18T12:49:50.869Z']
});

test('a real document comes through unchanged, and the input is not modified', () => {
  const doc = good();
  assert.deepEqual(cleanDoc(doc), good());
  assert.deepEqual(doc, good());
});

test('a value that is not a number is dropped from a number field, the show stays', () => {
  for (const f of ['season', 'ep', 'epsWatched', 'cy', 'cm']) {
    const doc = good();
    doc.overrides[3][f] = HTML;
    const out = cleanDoc(doc).overrides[3];
    assert.equal(f in out, false, f);
    assert.equal(out.lastWatched, '2026-07-16');
    assert.equal(out.updatedAt, T1);
  }
});

test('bad dates, statuses and flags are dropped', () => {
  const doc = good();
  Object.assign(doc.overrides[3], { lastWatched: HTML, start: 5, queued: 'soon', s: HTML, dormant: HTML });
  assert.deepEqual(cleanDoc(doc).overrides[3], { season: 3, ep: 37, epsWatched: 135, updatedAt: T1 });
});

test('an entry under a key that is not a show id is dropped, including __proto__', () => {
  const doc = good();
  doc.overrides[`1');alert(1)//`] = { ep: 1, updatedAt: T1 };
  doc.overrides[5] = 'nope';
  const raw = JSON.parse(JSON.stringify(doc).replace('"overrides":{', '"overrides":{"__proto__":{"ep":1},'));
  const out = cleanDoc(raw);
  assert.deepEqual(Object.keys(out.overrides), ['3', '9', '12']);
  assert.equal(Object.getPrototypeOf(out.overrides), Object.prototype);
});

test('a custom show keeps its odd title but not a bad id, poster or episode count', () => {
  const doc = good();
  const show = doc.customShows[1784868196939];
  Object.assign(show, { id: HTML, t: HTML });
  show.tmdb.poster = '/x.jpg" onerror="alert(1)';
  show.tmdb.tmdbId = HTML;
  show.tmdb.epCounts = { 1: 9, 2: HTML, [HTML]: 3 };
  const out = cleanDoc(doc).customShows[1784868196939];
  assert.equal('id' in out, false);
  assert.equal(out.t, HTML, 'a title is text; the page escapes it');
  assert.deepEqual(out.tmdb, { matchedName: 'Tom & Jerry', epCounts: { 1: 9 }, meta: { status: 'Ended' } });
});

test('history rows need a show id and a time; bad fields in a good row are dropped', () => {
  const doc = good();
  doc.history = [null, 'x', { id: HTML, at: T1 }, { id: 3, at: HTML }, { id: 3 }, { id: 3, at: T1, season: HTML, ep: 2, action: 'watched' }];
  assert.deepEqual(cleanDoc(doc).history, [{ id: 3, at: T1, ep: 2, action: 'watched' }]);
});

test('dismissed and historyRemoved keep only their own key shapes', () => {
  const doc = good();
  doc.dismissed = ['1:2:3', 7, HTML, `1:2:3');alert(1)`, null, ['1:2:3']];
  doc.historyRemoved = [`3@${T1}`, `3@${HTML}`, HTML, 4, null];
  const out = cleanDoc(doc);
  assert.deepEqual(out.dismissed, ['1:2:3', 7]);
  assert.deepEqual(out.historyRemoved, [`3@${T1}`]);
});

test('a field this file has never heard of is kept, so a newer page loses nothing', () => {
  const doc = good();
  doc.overrides[3].rating = 'loved it';
  doc.history[0].mood = 'happy';
  const out = cleanDoc(doc);
  assert.equal(out.overrides[3].rating, 'loved it');
  assert.equal(out.history[0].mood, 'happy');
});

test('sections of the wrong type become empty instead of crashing the merge', () => {
  const out = cleanDoc({ overrides: [], customShows: 'x', history: {}, dismissed: 'abc', historyRemoved: 5 });
  assert.deepEqual(out, { overrides: {}, customShows: {}, history: [], dismissed: [], historyRemoved: [] });
  assert.deepEqual(cleanDoc({}), {}, 'a missing section is left to merge()');
});

test('losing a bad field never beats the stored show: a stripped updatedAt counts as oldest', () => {
  const stored = { overrides: { 3: { ep: 5, updatedAt: T1 } } };
  const out = merge(cleanDoc({ overrides: { 3: { ep: 1, updatedAt: HTML } } }), stored);
  assert.equal(out.overrides[3].ep, 5);
});

console.log(`\n${pass}/${pass + fail} passing`);
process.exit(fail ? 1 : 0);
