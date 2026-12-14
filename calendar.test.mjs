// "Coming up" calendar rules (calendar.js). Offline, made-up shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const C = createRequire(import.meta.url)('./calendar.js');

const today = '2026-12-08';
const shows = [
  { id: 1, t: 'Alpha', s: 'watching', season: 3, ep: 4 },
  { id: 2, t: 'Beta', s: 'watching', season: 5, ep: 10 },
  { id: 3, t: 'Gamma', s: 'queue', season: null, ep: null },
  { id: 4, t: 'Delta', s: 'done', season: 2, ep: 8 },
  { id: 5, t: 'Echo', s: 'watching', dormant: true, season: 1, ep: 2 },
  { id: 6, t: 'Foxtrot', s: 'dropped' },
  { id: 7, t: 'Golf', s: 'watching', season: 1, ep: 3 }
];
const upcoming = {
  from: '2026-12-07', to: '2026-12-29',
  shows: {
    1: [{ season: 3, ep: 5, airDate: '2026-12-08' }, { season: 3, ep: 6, airDate: '2026-12-15', type: 'finale' }],
    2: [{ season: 6, ep: 1, airDate: '2026-12-10' }, { season: 6, ep: 2, airDate: '2026-12-17' }],
    3: [{ season: 1, ep: 1, airDate: '2026-12-21' }],
    4: [{ season: 3, ep: 1, airDate: '2026-12-09' }],
    5: [{ season: 2, ep: 1, airDate: '2026-12-09' }],
    6: [{ season: 9, ep: 1, airDate: '2026-12-09' }],
    7: [{ season: 2, ep: 4, airDate: '2026-12-11' }, { season: 2, ep: 3, airDate: '2026-12-07' }]
  }
};
const counts = { 2: { 5: 10, 6: 10 }, 7: { 1: 8, 2: 10 } };
const base = { shows, upcoming, meta: {}, counts, today };

test('only shows she is watching (not on hold) and her Up next list', () => {
  const ids = [...new Set(C.episodes(base).map((e) => e.id))].sort();
  assert.deepEqual(ids, [1, 2, 3, 7], 'Up next premiere on day 14 counts');
});

test('window is today through 13 days out, sorted by date then title', () => {
  const eps = C.episodes(base);
  assert.ok(eps.every((e) => e.airDate >= today && e.airDate <= '2026-12-21'));
  assert.deepEqual(eps.map((e) => e.airDate), [...eps.map((e) => e.airDate)].sort());
  assert.ok(!eps.some((e) => e.airDate === '2026-12-07'), 'yesterday dropped');
});

test('premiere, finale and behind flags', () => {
  const eps = C.episodes(base);
  const f = (id, ep) => eps.find((e) => e.id === id && e.ep === ep);
  assert.equal(f(2, 1).premiere, true);
  assert.equal(f(1, 6).finale, true);
  assert.equal(f(2, 2).behind, false, 'finished S5, so S6 is hers next');
  assert.equal(f(7, 4).behind, true, 'still in S1 while S2 airs');
  assert.equal(f(1, 5).behind, false);
});

test('falls back to show-meta nextAir, and when upcoming.json is stale', () => {
  const meta = { 1: { nextAir: { season: 3, ep: 5, airDate: '2026-12-08' } } };
  assert.deepEqual(C.episodes({ shows, meta, today }).map((e) => [e.id, e.ep]), [[1, 5]]);
  const stale = { ...upcoming, to: '2026-12-01' };
  assert.deepEqual(C.episodes({ shows, upcoming: stale, meta, today }).map((e) => [e.id, e.ep]), [[1, 5]]);
});

test('the same episode from both sources appears once', () => {
  const meta = { 1: { nextAir: { season: 3, ep: 5, airDate: '2026-12-08' } } };
  assert.equal(C.episodes({ ...base, meta }).filter((e) => e.id === 1 && e.ep === 5).length, 1);
});

test('two rolling weeks, labelled from today', () => {
  const w = C.weeks(base);
  assert.equal(w[0].length, 7); assert.equal(w[1].length, 7);
  assert.equal(w[0][0].date, today); assert.equal(w[0][0].label, 'Tonight'); assert.ok(w[0][0].isToday);
  assert.equal(w[0][1].label, 'Tomorrow');
  assert.equal(w[0][2].label, 'Thu, Dec 10');
  assert.equal(w[1][0].date, '2026-12-15');
  assert.equal(w[0][0].items[0].t, 'Alpha');
});

test('opens on tonight if busy, else the next busy day', () => {
  const w = C.weeks(base);
  assert.equal(C.firstBusy(w[0]), 0);
  const quietTonight = C.weeks({ ...base, today: '2026-12-09' });
  assert.equal(C.firstBusy(quietTonight[0]), 1);
  assert.equal(C.firstBusy(C.weeks({ shows: [], today })[0]), 0);
});

test('summary and warm empty states', () => {
  const w = C.weeks(base);
  assert.equal(C.summary(w[0]), '3 new episodes');
  assert.equal(C.summary(w[1]), '3 new episodes');
  assert.equal(C.summary(C.weeks({ shows: [], today })[0]), 'A quiet week');
  const twoFromOne = C.weeks({ shows: [shows[0]], upcoming: { ...upcoming, shows: { 1: [{ season: 3, ep: 5, airDate: today }, { season: 3, ep: 6, airDate: today }] } }, today });
  assert.equal(C.summary(twoFromOne[0]), '2 new episodes across 1 show');
  assert.ok(C.quietLine('2026-12-14').length > 10);
  assert.ok(C.QUIET_WEEK.length > 10);
});

test('month and year boundaries', () => {
  const w = C.weeks({ shows: [], today: '2026-12-28' });
  assert.equal(w[0][4].date, '2027-01-01');
  assert.equal(w[0][4].label, 'Fri, Jan 1');
  assert.equal(C.addDays('2027-03-07', 1), '2027-03-08', 'DST weekend');
});
