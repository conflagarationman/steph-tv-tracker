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
      tmdb: { tmdbId: 241609, matchedName: 'Tom & Jerry', poster: '/lcp63INKEsVHUly9eayx7gEEOcG.jpg', epCounts: { 1: 9, 2: 10 }, meta: { status: 'Ended', lastAired: { season: 2, ep: 10, airDate: '2025-01-02' }, nextAir: null, watch: { on: ['Hulu'], link: 'https://www.themoviedb.org/tv/1/watch' } } }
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
  show.tmdb.epCounts = { 1: 9, 2: HTML };
  Object.assign(show.tmdb.meta, { lastAired: { season: 9, ep: `1'onclick='alert(1)`, airDate: '2025-01-02' }, nextAir: HTML, watch: { on: [HTML, 5], link: 'javascript:alert(1)' } });
  const out = cleanDoc(doc).customShows[1784868196939];
  assert.equal(out.id, 1784868196939, 'the key is the id');
  assert.equal(out.t, HTML, 'a title is text; the page escapes it');
  assert.deepEqual(out.tmdb, { matchedName: 'Tom & Jerry', meta: { status: 'Ended', watch: {} } });
});

test('a bad value on a newer record keeps the stored one instead of wiping it', () => {
  const stored = good();
  const sent = good();
  Object.assign(sent.overrides[3], { ep: 38, epsWatched: HTML, lastWatched: '2026-13-45', updatedAt: '2026-08-01T00:00:00.000Z' });
  Object.assign(sent.customShows[1784868196939], { t: '', updatedAt: '2026-08-01T00:00:00.000Z' });
  sent.customShows[1784868196939].tmdb.poster = HTML;
  sent.customShows[1784868196939].tmdb.meta.lastAired = HTML;
  const out = merge(cleanDoc(sent, stored), stored);
  assert.deepEqual([out.overrides[3].ep, out.overrides[3].epsWatched, out.overrides[3].lastWatched], [38, 135, '2026-07-16']);
  assert.deepEqual(out.customShows[1784868196939], { ...good().customShows[1784868196939], updatedAt: '2026-08-01T00:00:00.000Z' });
  assert.deepEqual(stored, good(), 'the stored copy is not modified');
});

test('a record with a broken time never beats the stored one, live or removed', () => {
  for (const stored of [{ overrides: { 3: { ep: 5, updatedAt: T1 } } }, { overrides: { 3: { __deleted: true, updatedAt: T1 } } }]) {
    const sent = { overrides: { 3: { ep: 1, updatedAt: HTML } } };
    assert.deepEqual(merge(cleanDoc(sent, stored), stored).overrides[3], stored.overrides[3]);
  }
});

test('a show she added needs a title, from the device or from the store', () => {
  const sent = { customShows: { 77: { id: 77, t: HTML.repeat(20), updatedAt: '2026-08-01T00:00:00.000Z' }, 78: { __deleted: true, updatedAt: T1 } } };
  assert.deepEqual(Object.keys(cleanDoc(sent).customShows), ['78']);
  const stored = { customShows: { 77: { id: 77, t: 'Real', updatedAt: T1 } } };
  assert.equal(merge(cleanDoc(sent, stored), stored).customShows[77].t, 'Real');
});

test('streaming names and link survive a bad update', () => {
  const stored = good(), sent = good();
  sent.customShows[1784868196939].tmdb.meta.watch = { on: HTML, link: 'javascript:alert(1)' };
  assert.deepEqual(cleanDoc(sent, stored).customShows, good().customShows);
});

test('a stored value that is itself bad is not brought back', () => {
  const out = cleanDoc({ overrides: { 3: { ep: HTML, updatedAt: T1 } } }, { overrides: { 3: { ep: HTML } } });
  assert.deepEqual(out.overrides[3], { updatedAt: T1 });
});

test('counts are whole and not negative, months are real, dates exist', () => {
  const bad = { season: -1, ep: 2.5, epsWatched: 1e9, cy: -2026, cm: 12, lastWatched: '2026-13-01', updatedAt: '2026-07-99T11:00:00.000Z' };
  assert.deepEqual(cleanDoc({ overrides: { 3: bad } }).overrides[3], {});
  const edge = { season: 0, ep: 0, epsWatched: 0, cy: 2026, cm: 0, lastWatched: '2024-02-29', start: '2026-12-31', queued: '2026-04-30' };
  assert.deepEqual(cleanDoc({ overrides: { 3: edge } }).overrides[3], edge);
});

test('dates that do not exist are refused', () => {
  for (const d of ['2026-02-30', '2026-02-29', '2026-04-31', '2026-00-10', '2026-01-00', '2026-13-01']) {
    assert.deepEqual(cleanDoc({ overrides: { 3: { lastWatched: d, updatedAt: `${d}T10:00:00.000Z` } } }).overrides[3], {}, d);
  }
});

test('an object where text belongs can not crash the check', () => {
  const trap = { toString: 1, valueOf: 1 };
  const out = cleanDoc({ overrides: { 3: { s: trap, ep: 1 } }, history: [{ id: trap, at: T1 }, { id: 3, at: trap }], dismissed: [trap], historyRemoved: [trap] });
  assert.deepEqual(out, { overrides: { 3: { ep: 1 } }, history: [], dismissed: [], historyRemoved: [] });
});

test('history rows need a show id and a time; bad fields in a good row are dropped', () => {
  const doc = good();
  doc.history = [null, 'x', { id: HTML, at: T1 }, { id: 3, at: HTML }, { id: 3 }, { id: 3, at: T1, season: HTML, ep: 2, action: 'watched' }];
  assert.deepEqual(cleanDoc(doc).history, [{ id: 3, at: T1, ep: 2, action: 'watched' }]);
});

test('ids are stored as numbers, which is how the page compares them', () => {
  const out = cleanDoc({ customShows: { 77: { id: '77', t: 'X', updatedAt: T1 } }, history: [{ id: '3', at: T1, action: 'watched' }] });
  assert.deepEqual([out.customShows[77].id, out.history[0].id], [77, 3]);
});

test('a record can not point at another show, and a broken removal mark never wipes one', () => {
  const stored = { overrides: { 3: { ep: 5, updatedAt: T1 }, 4: { id: 4, ep: 2, updatedAt: T1 } } };
  const out = cleanDoc({ overrides: { 3: { __deleted: 'yes', updatedAt: '2026-12-22T00:00:00.000Z' }, 4: { id: 9, ep: 3, updatedAt: T1 } } }, stored);
  assert.deepEqual(out.overrides, { 4: { id: 4, ep: 3, updatedAt: T1 } });
  assert.equal(merge(out, stored).overrides[3].ep, 5);
  assert.deepEqual(cleanDoc({ overrides: { 3: { __deleted: null, updatedAt: T1 }, '003': { ep: 1, updatedAt: T1 } } }).overrides, {});
});

test('a log label that every object already has a value for is dropped', () => {
  const rows = ['__proto__', 'constructor', 'toString', 'added, up next'].map((action) => ({ id: 3, at: T1, action }));
  assert.deepEqual(cleanDoc({ history: rows }).history.map((h) => h.action), [undefined, undefined, undefined, 'added, up next']);
  const watch = (on) => ({ customShows: { 77: { id: 77, t: 'X', tmdb: { meta: { watch: { on } } } } } });
  assert.equal('on' in cleanDoc(watch(['Constructor'])).customShows[77].tmdb.meta.watch, false);
  assert.deepEqual(cleanDoc(watch(['Netflix'])).customShows[77].tmdb.meta.watch.on, ['Netflix']);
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
