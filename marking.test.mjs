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
const calendar = (...episodes) => ({ to: '2026-12-31', shows: { [id]: episodes } });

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
    watchEl: blank, epsPill: blank, startEl: blank, lastWatchedEl: blank, fmtDateShort: date => date
  };
  vm.runInNewContext(source, ctx);
  ctx.todayStr = () => '2026-12-14';
  ctx.hydrateCustomTmdbData();
  ctx.current = () => ctx.liveShows()[0];
  return ctx;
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

test('calendar dates at or behind a Jellyfin override do not block later taps on air day', () => {
  const upcoming = calendar(
    { season: 1, ep: 4, airDate: '2026-12-14' },
    { season: 1, ep: 5, airDate: '2026-12-14' }
  );
  const app = tracker({ autolog: true, upcoming });
  assert.equal(app.current().ep, 5);
  assert.equal(app.progress.history[0].src, 'jellyfin');
  app.markWatched(id);
  assert.equal(app.current().season, 1);
  assert.equal(app.current().ep, 6);
  assert.equal(app.current().epsWatched, 6);
  app.markWatched(id);
  assert.equal(app.current().ep, 7);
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

test('a later calendar episode blocks Watch only once it is next', () => {
  const app = tracker({ upcoming: calendar({ season: 1, ep: 6, airDate: '2026-12-15' }) });
  app.markWatched(id);
  assert.equal(app.current().ep, 5);
  app.markWatched(id);
  assert.equal(app.current().ep, 5);
});

test('fresh upcoming dates block custom Watch through air day, even without snapshot metadata', () => {
  const nextAir = { season: 1, ep: 5, airDate: '2026-12-15' };
  for (const [airDate, expected] of [['2026-12-15', 4], ['2026-12-14', 4], ['2026-12-13', 5]]) {
    const upcoming = calendar({ ...nextAir, airDate });
    for (const meta of [null, snapshot.meta, { nextAir }]) {
      const app = tracker({ upcoming, tmdb: { ...snapshot, meta } });
      assert.equal(app.nowC(app.current()).includes('onclick="markWatched('), expected === 5);
      app.markWatched(id);
      assert.equal(app.current().ep, expected);
    }
  }
});

test('batch shows ignore upcoming.json and custom shows ignore expired or missing calendars', () => {
  const nextAir = { season: 1, ep: 5, airDate: '2026-12-15' };
  const upcoming = calendar(nextAir);
  const batch = tracker({ custom: false, upcoming, tmdb: { epCounts: { 1: 8 } } });
  batch.markWatched(id);
  assert.equal(batch.current().ep, 5);
  for (const data of [null, { ...upcoming, to: '2026-12-13' }]) {
    const app = tracker({ upcoming: data, tmdb: { ...snapshot, meta: { nextAir } } });
    assert.doesNotMatch(app.nowC(app.current()), /next-pill/);
    app.markWatched(id);
    assert.equal(app.current().ep, 5);
  }
});

test('a dated S2 premiere never skips S1E5–9 when the snapshot stops at four', () => {
  for (const airDate of ['2026-12-15', '2026-12-13']) {
    const app = tracker({ upcoming: calendar({ season: 2, ep: 1, airDate }) });
    for (let ep = 5; ep <= 9; ep++) {
      assert.match(app.nowC(app.current()), /onclick="markWatched\(/);
      app.markWatched(id);
      assert.equal(app.current().season, 1);
      assert.equal(app.current().ep, ep);
    }
  }
});

test('only a known S2 count preserves rollover across nightly calendar refreshes', () => {
  const premiere = { season: 2, ep: 1, airDate: '2026-12-14' };
  for (const known of [true, false]) {
    const epCounts = known ? { 1: 9, 2: 8 } : { 1: 4 };
    const app = tracker({ tmdb: { epCounts }, upcoming: calendar(premiere) });
    app.overrides[id] = { season: 1, ep: 9 };
    assert.equal(app.isCaughtUp(app.current()), known);
    for (const day of ['2026-12-15', '2026-12-16']) {
      app.todayStr = () => day;
      app.UPCOMING = day === '2026-12-15' ? calendar(premiere) : calendar();
      const next = app.nextEpisode(app.current());
      assert.deepEqual([next.season, next.ep], known ? [2, 1] : [1, 10]);
    }
    app.markWatched(id);
    assert.deepEqual(Array.from(app.progress.history, h => [h.season, h.ep]), known ? [[2, 1]] : [[1, 10]]);
  }
});

test('the custom pill and Watch use the rescheduled date together', () => {
  const nextAir = { season: 1, ep: 5, airDate: '2026-12-15' };
  const tmdb = { ...snapshot, meta: { nextAir } };
  const app = tracker({ tmdb, upcoming: calendar({ ...nextAir, airDate: '2026-12-19' }) });
  const card = app.nowC(app.current());
  assert.match(card, /S1·E5 2026-12-19/);
  assert.doesNotMatch(card, /2026-12-15|onclick="markWatched\(/);
  app.todayStr = () => '2026-12-16';
  app.markWatched(id);
  assert.equal(app.current().ep, 4);
});

test('removing a rescheduled episode from the calendar never restores the frozen date', () => {
  const nextAir = { season: 1, ep: 5, airDate: '2026-12-15' };
  const tmdb = { epCounts: { 1: 9 }, meta: { nextAir } };
  const app = tracker({ tmdb, days: 46, upcoming: calendar({ ...nextAir, airDate: '2026-12-19' }) });
  assert.equal(app.isCaughtUp(app.current()), true);
  app.UPCOMING = { to: '2026-12-31', shows: {} };
  assert.doesNotMatch(app.nowC(app.current()), /next-pill/);
  assert.equal(app.current().dormant, true);
  assert.deepEqual(TvCalendar.episodes({
    shows: [show], upcoming: app.UPCOMING, meta: app.SHOW_META, today: app.todayStr()
  }), []);
  app.markWatched(id);
  assert.equal(app.current().ep, 5);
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

test('a fresh calendar episode in the current season stops a stale count from rolling over', () => {
  const tmdb = { ...snapshot, epCounts: { 1: 4, 2: 8 } };
  for (const [airDate, expected] of [['2026-12-15', [1, 4]], ['2026-12-13', [1, 5]]]) {
    const app = tracker({ tmdb, upcoming: calendar({ season: 1, ep: 5, airDate }) });
    assert.deepEqual(Object.values(app.nextEpisode(app.current())), [1, 5]);
    app.markWatched(id);
    assert.deepEqual([app.current().season, app.current().ep], expected);
  }
  const app = tracker({ tmdb, upcoming: calendar() });
  app.markWatched(id);
  assert.deepEqual([app.current().season, app.current().ep], [2, 1]);
});
