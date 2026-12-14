import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import TvCalendar from './calendar.js';
import TvLogic from './tvlogic.js';
import Westley from './westley.js';
import { applyAutolog } from './worker/autolog.mjs';

// Exercise the page's actual hydration, card and tap handler without a browser or sync.
const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const source = html.slice(html.indexOf('function loadCustomShows'), html.indexOf('function markFinished')) +
  html.slice(html.indexOf('function nowC('), html.indexOf('function qC('));
const id = 1792244655056;
const show = { id, t: 'Eternally Yours', s: 'watching', season: 1, ep: 4, epsWatched: 4 };
const snapshot = { tmdbId: 313630, epCounts: { 1: 4 }, meta: { lastAired: { season: 1, ep: 2 } } };
const blank = () => '';

function tracker({ custom = true, tmdb = snapshot, autolog = false, upcoming = {}, days = 0 } = {}) {
  const customShows = custom ? { [id]: { ...show, custom, tmdb } } : {};
  let progress = { overrides: {}, customShows, history: [] };
  if (autolog) {
    const play = { id, season: 1, ep: 5, playedAt: '2026-11-09T04:06:15.370Z' };
    progress = applyAutolog(progress, [play]).doc;
  }
  const ctx = {
    progress, overrides: progress.overrides, SH: custom ? [] : [show], TvLogic, Westley,
    EPISODE_COUNTS: custom ? {} : { [id]: tmdb.epCounts }, SHOW_META: custom ? {} : { [id]: tmdb.meta },
    UPCOMING: upcoming,
    isLive: x => x && !x.__deleted, nowIso: () => new Date().toISOString(), daysSince: () => days,
    saveProgress() {}, render() {}, westleySay() {}, showUndoBar() {},
    getTmdbId: () => tmdb.tmdbId, esc: s => s, posterEl: blank, seasonEpEl: blank,
    watchEl: blank, epsPill: blank, startEl: blank, lastWatchedEl: blank, fmtDateShort: blank
  };
  vm.runInNewContext(source, ctx);
  ctx.todayStr = () => '2026-12-14';
  ctx.hydrateCustomTmdbData();
  return { ...ctx, current: () => ctx.liveShows()[0] };
}

test('a custom show at the cached count keeps both watch and stop actions and advances in season', () => {
  const app = tracker();
  const card = app.nowC(app.current());
  assert.match(card, /onclick="markWatched\(/);
  assert.match(card, /onclick="markFinished\(/);
  app.markWatched(id);
  app.markWatched(id);
  assert.deepEqual(Array.from(app.progress.history, h => [h.season, h.ep]), [[1, 6], [1, 5]]);
  assert.equal(app.current().epsWatched, 6);
});

test('Jellyfin can pass the snapshot and the next manual tap continues from its override', () => {
  const app = tracker({ autolog: true });
  assert.equal(app.current().ep, 5);
  assert.equal(app.progress.history[0].src, 'jellyfin');
  app.markWatched(id);
  assert.equal(app.current().season, 1);
  assert.equal(app.current().ep, 6);
  assert.equal(app.current().epsWatched, 6);
});

test('a custom show with no count or a missing season can still advance', () => {
  for (const epCounts of [null, {}, { 2: 8 }]) {
    const app = tracker({ tmdb: { epCounts } });
    app.markWatched(id);
    assert.equal(app.current().ep, 5);
  }
  const app = tracker();
  app.overrides[id] = { season: 2, ep: 1 };
  app.markWatched(id);
  assert.equal(app.current().season, 2);
  assert.equal(app.current().ep, 2);
});

test('known next seasons still roll over for custom and exported shows', () => {
  for (const custom of [true, false]) {
    const app = tracker({ custom, tmdb: { epCounts: { 1: 4, 2: 8 } } });
    app.markWatched(id);
    assert.equal(app.current().season, 2);
    assert.equal(app.current().ep, 1);
  }
});

test('both the final count and lastAired still cap an exported show', () => {
  for (const tmdb of [{ epCounts: { 1: 4 } }, { ...snapshot, epCounts: { 1: 8 } }]) {
    const app = tracker({ custom: false, tmdb });
    assert.equal(app.isCaughtUp(app.current()), true);
    app.markWatched(id);
    assert.equal(app.progress.history.length, 0);
  }
});

test('a dated future episode still blocks marking, without inventing a season at the snapshot', () => {
  for (const ep of [5, 6]) {
    const meta = { nextAir: { season: 1, ep, airDate: '2999-01-01' } };
    const app = tracker({ tmdb: { ...snapshot, meta } });
    app.markWatched(id);
    assert.equal(app.current().ep, ep === 5 ? 4 : 5);
  }
});

test('fresh upcoming dates block custom Watch through air day, even without snapshot metadata', () => {
  const nextAir = { season: 1, ep: 5, airDate: '2026-12-15' };
  for (const [airDate, expected] of [['2026-12-15', 4], ['2026-12-14', 4], ['2026-12-13', 5]]) {
    const upcoming = { to: '2026-12-31', shows: { [id]: [{ ...nextAir, airDate }] } };
    for (const meta of [null, snapshot.meta, { nextAir }]) {
      const app = tracker({ upcoming, tmdb: { ...snapshot, meta } });
      assert.equal(app.nowC(app.current()).includes('onclick="markWatched('), expected === 5);
      app.markWatched(id);
      assert.equal(app.current().ep, expected);
    }
  }
});

test('expired calendars and batch shows keep their existing marking rules', () => {
  const upcoming = { to: '2026-12-31', shows: { [id]: [{ season: 1, ep: 5, airDate: '2026-12-15' }] } };
  const batch = tracker({ custom: false, upcoming, tmdb: { epCounts: { 1: 8 } } });
  const stale = tracker({ upcoming: { ...upcoming, to: '2026-12-13' } });
  for (const app of [batch, stale]) {
    app.markWatched(id);
    assert.equal(app.current().ep, 5);
  }
});

test('a dated next-season premiere blocks Watch until it airs, then records S2E1', () => {
  for (const [airDate, expected] of [['2026-12-15', []], ['2026-12-13', [[2, 1]]]]) {
    const nextAir = { season: 2, ep: 1, airDate };
    const tmdb = { ...snapshot, meta: { nextAir } };
    const upcoming = { to: '2026-12-31', shows: { [id]: [nextAir] } };
    for (const app of [tracker({ tmdb }), tracker({ upcoming })]) {
      app.markWatched(id);
      assert.deepEqual(Array.from(app.progress.history, h => [h.season, h.ep]), expected);
    }
  }
});

test('waiting at the custom count stays active and watchable past the 45-day cutoff', () => {
  for (const days of [45, 46]) {
    const app = tracker({ days });
    assert.equal(app.isWaiting(app.current()), true);
    assert.equal(TvCalendar.follows(app.current()), true);
    app.markWatched(id);
    assert.equal(app.current().ep, 5);

    const behind = tracker({ days, tmdb: { epCounts: { 1: 8 } } });
    assert.equal(!!behind.current().dormant, days > 45);
  }
});
