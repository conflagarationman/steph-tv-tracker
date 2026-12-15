import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import TvCalendar from './calendar.js';

// Run the real list, calendar, panel and release code with plain objects for DOM nodes.
const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const section = (start, end) => html.slice(html.indexOf(start), html.indexOf(end));
const source = section('const histKey=', '// Only upcoming.json') +
  section('function renderCaughtUp(', '// ─── Undo bar') +
  section('function renderResults(', 'const cardFor=');

function page(shows, history = []) {
  const nodes = {};
  const el = id => nodes[id] ??= { style: {}, setAttribute() {} };
  const checks = [];
  const app = {
    document: { getElementById: el }, el, open: { cu: true }, TvCalendar,
    progress: { history, dismissed: [] }, EPISODE_COUNTS: {}, SHOW_META: {}, UPCOMING: {},
    filterState: { query: '', status: 'all' }, M: ['Jan', 'Feb'],
    todayStr: () => '2026-12-14', effectiveDate: Date.parse, esc: String,
    reads: 0, liveShows() { app.reads++; return shows.slice(); },
    checks, isCaughtUp(g) { checks.push(g.id); return g.caught; },
    renderBreakdown() {}, renderChips() {}, westleyDrops() {},
    POSTERS: {}, posterColor: () => '#000000', posterEl: () => '', watchEl: () => '',
    resultCard: g => g.t, nowC: g => g.t, aC: g => g.t, qC: g => g.t
  };
  vm.runInNewContext(source, app);
  return app;
}

test('one merged list per render, preserving order and separating caught-up shows even on hold', () => {
  const shows = ['A', 'B', 'C', 'D', 'E'].map((t, id) => ({
    id, t, s: 'watching', season: 1, ep: 1, lastWatched: `2026-12-0${id + 1}`,
    dormant: id === 1 || id === 4, caught: id === 2 || id === 4
  }));
  const app = page(shows);
  app.SHOW_META[0] = { lastAired: { season: 1, ep: 2 } };
  app.renderAll();
  assert.equal(app.reads, 1);
  assert.deepEqual(app.checks, [3, 2, 0, 4, 1]);
  assert.equal(app.el('now').innerHTML, 'DA');
  assert.equal(app.el('onhold-list').innerHTML, 'B');
  assert.match(app.el('cu-panel').innerHTML, />CE</);
  assert.match(app.el('new-releases').innerHTML, /A — S1·E2/);

  shows[0].ep++;
  shows[0].caught = true;
  app.renderAll();
  assert.equal(app.reads, 2);
  assert.equal(app.el('now').innerHTML, 'D');
  assert.equal(app.el('new-releases').style.display, 'none');
});

test('switching weeks redraws the next episode with current progress', () => {
  const shows = [{ id: 1, t: 'Alpha', s: 'watching', season: 1, ep: 2 }];
  const app = page(shows);
  app.UPCOMING = { to: '2026-12-27', shows: {
    1: [{ season: 3, ep: 1, airDate: '2026-12-21' }]
  } };
  app.renderAll();
  assert.doesNotMatch(app.el('cal-day').innerHTML, /Alpha/);

  shows[0] = { ...shows[0], season: 2, ep: 1 };
  app.calWeek(1);
  assert.equal(app.reads, 2);
  assert.match(app.el('cal-day').innerHTML, /Dec 21.*Alpha.*S3 · E1.*you're on S2/s);
});

test('closed panels count visible rows without sorting, open panels sort copies newest first', () => {
  let yearReads = 0;
  const shows = [2024, 2026].map(year => ({
    s: 'done', t: 'show' + year, get cy() { yearReads++; return year; }
  }));
  const history = [1, 3, 2].map(id => ({
    id, title: 'row' + id, action: 'started', at: `2026-01-0${id}T12:00:00Z`
  }));
  const app = page(shows, history);
  app.progress.historyRemoved = ['3@' + history[1].at];
  let dates = 0;
  app.Date = class extends Date { constructor(...args) { super(...args); dates++; } };
  app.renderPanels(shows);
  assert.equal(app.el('ar-lbl').textContent, 'Archive (2)');
  assert.match(app.el('wh-lbl').textContent, /\(2\)$/);
  assert.equal(dates, 0);
  assert.equal(yearReads, 0);

  app.open.wh = app.open.ar = true;
  app.renderPanels(shows);
  assert.match(app.el('ar-panel').innerHTML, /show2026.*show2024/s);
  assert.match(app.el('wh-panel').innerHTML, /row2.*row1/s);
  assert.doesNotMatch(app.el('wh-panel').innerHTML, /row3/);
  assert.deepEqual(history.map(h => h.id), [1, 3, 2]);
  assert.equal(shows[0].t, 'show2024');
});

test('search filters the results but leaves the calendar, archive and banner on the full list', () => {
  const app = page([
    { id: 1, t: 'Alpha', s: 'queue' },
    { id: 2, t: 'Beta', s: 'watching', season: 1, ep: 1 },
    { id: 3, t: 'Gamma', s: 'done' }
  ]);
  app.filterState.query = 'alpha';
  app.SHOW_META[2] = {
    lastAired: { season: 1, ep: 2 },
    nextAir: { season: 2, ep: 1, airDate: app.todayStr() }
  };
  app.renderAll();
  assert.equal(app.reads, 1);
  assert.equal(app.el('results-list').innerHTML, 'Alpha');
  assert.match(app.el('cal-day').innerHTML, /Beta.*Season premiere.*New tonight/);
  assert.equal(app.el('ar-lbl').textContent, 'Archive (1)');
  assert.match(app.el('new-releases').innerHTML, /Beta — S1·E2/);
});
