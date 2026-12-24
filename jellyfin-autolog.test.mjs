// The Linux-beast side of Jellyfin auto-log: mapping Jellyfin plays to tracker shows and
// deciding which plays to send. Offline; shapes copied from her real Jellyfin and progress data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { trackerIndex, toPlays, playKey, pruneSeen, windowStart, GRACE_MIN, FIRST_RUN_DAYS } from './scripts/jellyfin-autolog.mjs';

const EY = 1792244655056;
const shows = [
  { id: 194, t: 'Saturday Night Live', s: 'watching', season: 50, ep: 1 },
  { id: 3, t: 'Bluey (2018)', s: 'done', season: 3, ep: 49 }
];
const tmdbMap = { 194: { tmdbId: 1667 }, 3: { tmdbId: 82728 } };
const progress = {
  overrides: { 194: { season: 52, ep: 6, updatedAt: '2026-12-08T04:16:40.211Z' } },
  customShows: { [EY]: { id: EY, t: 'Eternally Yours', s: 'watching', custom: true, tmdb: { tmdbId: 313630 } } }
};
const series = { sEY: '313630', sSNL: '1667', sX: '99999' };
const now = Date.parse('2026-12-08T09:00:00Z');
const ep = (id, seriesId, name, s, e, ended, played = true) => ({
  Id: id, SeriesId: seriesId, SeriesName: name, ParentIndexNumber: s, IndexNumber: e,
  UserData: { Played: played, LastPlayedDate: ended }
});

test('maps by TMDB id, to export shows and to shows she added', () => {
  const idx = trackerIndex({ shows, tmdbMap, progress });
  assert.equal(idx.pick(1667).id, 194);
  assert.equal(idx.pick('313630').id, EY);
  assert.equal(idx.pick(5), null);
});

test('two tracker shows with one TMDB id: the one she is watching, else skip', () => {
  const dup = [...shows, { id: 50, t: 'SNL old', s: 'done' }];
  const idx = trackerIndex({ shows: dup, tmdbMap: { ...tmdbMap, 50: { tmdbId: 1667 } }, progress });
  assert.equal(idx.pick(1667).id, 194);
  const both = [...shows, { id: 50, t: 'SNL again', s: 'watching' }];
  assert.equal(trackerIndex({ shows: both, tmdbMap: { ...tmdbMap, 50: { tmdbId: 1667 } }, progress }).pick(1667), null);
});

test('removed custom shows are not mapped', () => {
  const p = { ...progress, customShows: { [EY]: { __deleted: true, updatedAt: 'x' } } };
  assert.equal(trackerIndex({ shows, tmdbMap, progress: p }).pick(313630), null);
});

test('sends finished episodes, with base records only for export shows', () => {
  const idx = trackerIndex({ shows, tmdbMap, progress });
  const items = [
    ep('a', 'sSNL', 'Saturday Night Live', 52, 7, '2026-12-08T04:16:36.780Z'),
    ep('b', 'sEY', 'Eternally Yours', 1, 8, '2026-12-07T13:38:42.067Z')
  ];
  const r = toPlays(items, series, idx, { now, since: now - 30 * 864e5, seen: {} });
  assert.deepEqual(r.plays.map((p) => [p.id, p.season, p.ep, p.playedAt]), [
    [194, 52, 7, '2026-12-08T04:16:36.780Z'], [EY, 1, 8, '2026-12-07T13:38:42.067Z']
  ]);
  assert.deepEqual(Object.keys(r.bases), ['194']);
  assert.equal(r.keys.length, 2);
});

test('waits out the grace period so her own quick tap lands first', () => {
  const idx = trackerIndex({ shows, tmdbMap, progress });
  const justNow = new Date(now - (GRACE_MIN - 1) * 60e3).toISOString();
  const r = toPlays([ep('a', 'sEY', 'Eternally Yours', 1, 9, justNow)], series, idx, { now, since: 0, seen: {} });
  assert.equal(r.plays.length, 0);
  assert.equal(r.keys.length, 0, 'not marked handled, so the next run sends it');
});

test('skips handled, unplayed, too-old, specials and unknown shows', () => {
  const idx = trackerIndex({ shows, tmdbMap, progress });
  const old = '2026-10-01T00:00:00Z';
  const items = [
    ep('seen', 'sEY', 'Eternally Yours', 1, 7, '2026-11-23T04:37:29.282Z'),
    ep('unplayed', 'sEY', 'Eternally Yours', 1, 9, '2026-12-01T00:00:00Z', false),
    ep('old', 'sEY', 'Eternally Yours', 1, 2, old),
    ep('special', 'sSNL', 'Saturday Night Live', 0, 3, '2026-12-01T00:00:00Z'),
    ep('other', 'sX', 'Not Hers', 1, 1, '2026-12-01T00:00:00Z'),
    ep('noid', 'sNone', 'No Ids', 1, 1, '2026-12-01T00:00:00Z')
  ];
  const seen = { [playKey(items[0])]: now - 864e5 };
  const r = toPlays(items, series, idx, { now, since: Date.parse('2026-11-08T00:00:00Z'), seen });
  assert.equal(r.plays.length, 0);
  assert.deepEqual(r.skipped.map((s) => s.reason), ['special or unnumbered', 'not in her tracker', 'no TMDB id in Jellyfin']);
});

test('a double episode counts as its last number', () => {
  const idx = trackerIndex({ shows, tmdbMap, progress });
  const it = { ...ep('d', 'sEY', 'Eternally Yours', 1, 9, '2026-12-01T00:00:00Z'), IndexNumberEnd: 10 };
  assert.equal(toPlays([it], series, idx, { now, since: 0, seen: {} }).plays[0].ep, 10);
});

test('a rewatch is a new play key, so it gets offered (the Worker then skips it)', () => {
  const a = ep('a', 'sEY', 'x', 1, 8, '2026-12-07T13:38:42Z');
  const b = ep('a', 'sEY', 'x', 1, 8, '2026-12-08T01:00:00Z');
  assert.notEqual(playKey(a), playKey(b));
});

test('the look-back window is fixed by the first run and never reaches past it', () => {
  const first = windowStart({}, now);
  assert.equal(first, now - FIRST_RUN_DAYS * 864e5);
  const later = now + 20 * 864e5;
  assert.equal(windowStart({ since: new Date(first).toISOString() }, later), first);
  const muchLater = now + 200 * 864e5;
  assert.ok(windowStart({ since: new Date(first).toISOString() }, muchLater) > first);
});

test('old handled keys are pruned', () => {
  const out = pruneSeen({ a: now - 100 * 864e5, b: now - 864e5 }, now);
  assert.deepEqual(Object.keys(out), ['b']);
});

// ---- a whole run against stub servers: what is remembered when something is down ------------
// Runs the real script as the timer does, with its own HOME, so nothing on this machine is touched.
const stored = { version: 1, updatedAt: '2026-12-08T04:16:40.211Z', history: [], ...progress };
const minutesAgo = (m) => new Date(Date.now() - m * 6e4).toISOString();
async function wholeRun({ progress: progressReply = [stored, 200], map = [tmdbMap, 200], shows: showsReply = [shows, 200], state, items }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autolog-'));
  const keys = path.join(home, '.config/steph-tv-autolog'), stateFile = path.join(home, '.local/state/steph-tv-autolog/seen.json');
  fs.mkdirSync(keys, { recursive: true });
  for (const k of ['jellyfin.key', 'autolog.key']) fs.writeFileSync(path.join(keys, k), 'test\n', { mode: 0o600 });
  if (state) { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(state)); }
  const asked = [], sent = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    asked.push(url.pathname);
    const reply = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname === '/Users') return reply([{ Id: 'u', Name: 'Steph.wilc' }]);
    if (url.pathname === '/Items' && url.searchParams.get('Ids')) return reply(items === 'no series' ? { error: 'busy' } : { Items: [{ Id: 'sEY', ProviderIds: { Tmdb: '313630' } }] });
    if (url.pathname === '/Items') return reply(items === 'broken' ? { error: 'busy' } : { Items: Array.isArray(items) ? items : [ep('e5', 'sEY', 'Eternally Yours', 1, 5, minutesAgo(60))] });
    if (url.pathname === '/main/shows.json') return reply(...showsReply);
    if (url.pathname === '/main/tmdb-map.json') return reply(...map);
    if (url.pathname === '/progress') return req.method === 'GET' && req.headers['x-sync-key'] ? reply(...progressReply) : reply({ error: 'bad key' }, 401);
    if (url.pathname === '/autolog') { let b = ''; req.on('data', (c) => { b += c; }); return req.on('end', () => { sent.push(JSON.parse(b)); reply({ applied: [], skipped: [] }); }); }
    reply({}, 404);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const child = spawn(process.execPath, [fileURLToPath(new URL('./scripts/jellyfin-autolog.mjs', import.meta.url))],
      { env: { HOME: home, PATH: process.env.PATH, JELLYFIN_URL: base, TRACKER_RAW: base, AUTOLOG_URL: `${base}/autolog` } });
    const code = await new Promise((ok, no) => child.on('close', ok).on('error', no));
    return { code, asked, sent, after: fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null };
  } finally {
    server.close();
    fs.rmSync(home, { recursive: true });
  }
}

const before = { since: '2026-11-08T00:00:00.000Z', seen: { 'old@x': Date.now() }, lastRun: '2026-12-08T00:00:00.000Z' };

test('anything missing or broken ends the run and leaves its memory exactly as it was', async () => {
  const empty = { version: 1, overrides: {}, customShows: {}, history: [], dismissed: [], historyRemoved: [] };
  for (const bad of [
    { progress: [{ error: 'down' }, 502] }, { progress: [{ error: 'busy' }, 429] }, { progress: [{}, 200] }, { progress: [null, 200] },
    { progress: [empty, 200] }, { progress: [{ ...stored, customShows: null }, 200] }, { progress: [{ ...stored, customShows: [] }, 200] }, { progress: [{ ...stored, overrides: null }, 200] },
    { items: 'broken' }, { items: 'no series' }, { shows: [[], 200] }, { shows: [{}, 200] }, { shows: [null, 503] }, { map: [{ error: 'down' }, 500] }, { map: [null, 200] }, { map: [[], 200] }, { map: [{}, 200] }, { map: [{ error: 'busy' }, 200] }
  ]) {
    const run = await wholeRun({ ...bad, state: before });
    assert.deepEqual([run.code, run.sent, run.after], [1, [], before], JSON.stringify(bad));
  }
});

test('the next run sends the episode and remembers it next to the old ones', async () => {
  const run = await wholeRun({ state: before });
  assert.equal(run.code, 0);
  assert.deepEqual(run.sent[0].plays.map((p) => [p.id, p.season, p.ep]), [[EY, 1, 5]]);
  assert.equal(Object.keys(run.after.seen).length, 2);
  assert.ok('old@x' in run.after.seen);
});

test('nothing new: her tracker is not downloaded and the memory is left alone', async () => {
  const handled = ep('e4', 'sEY', 'Eternally Yours', 1, 4, minutesAgo(120)), justEnded = ep('e5', 'sEY', 'Eternally Yours', 1, 5, minutesAgo(5));
  const state = { ...before, seen: { ...before.seen, [playKey(handled)]: Date.now() } };
  for (const items of [[], [handled], [justEnded], [handled, justEnded]]) {
    const run = await wholeRun({ state, items });
    assert.deepEqual([run.code, run.asked, run.sent, run.after], [0, ['/Users', '/Items'], [], state], `${items.length} items`);
  }
});
