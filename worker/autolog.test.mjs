// Jellyfin auto-log: the rules (autolog.mjs), the duplicate-dropping merge rule (merge.mjs)
// and the /autolog route (index.mjs) against a stubbed GitHub. Offline.
import { applyAutolog, localDate } from './autolog.mjs';
import { merge } from './merge.mjs';
import worker from './index.mjs';
import assert from 'node:assert/strict';

let pass = 0, fail = 0;
const test = async (name, fn) => {
  try { await fn(); pass++; console.log(`PASS  ${name}`); }
  catch (e) { fail++; console.log(`FAIL  ${name}\n        ${e.message}`); }
};

// Real shapes: Eternally Yours is a show she added (custom), SNL is from her export.
const EY = 1792244655056;
const doc = () => ({
  version: 1,
  overrides: {
    194: { season: 52, ep: 5, epsWatched: 900, s: 'watching', updatedAt: '2026-11-10T04:41:22.235Z' }
  },
  customShows: {
    [EY]: { id: EY, t: 'Eternally Yours', s: 'watching', season: 1, ep: 4, epsWatched: 4, custom: true, updatedAt: '2026-10-17T13:44:16.035Z' }
  },
  history: [{ id: 194, title: 'Saturday Night Live', action: 'watched', season: 52, ep: 5, at: '2026-11-10T04:41:22.235Z' }],
  dismissed: [],
  historyRemoved: []
});
const bases = { 194: { id: 194, t: 'Saturday Night Live', s: 'watching', season: 50, ep: 1, epsWatched: 880 } };

await test('a finished episode past her position is marked, timed when it ended', () => {
  const r = applyAutolog(doc(), [{ id: EY, season: 1, ep: 5, playedAt: '2026-11-09T04:06:15.370Z' }], bases);
  assert.equal(r.applied.length, 1);
  const o = r.doc.overrides[EY];
  assert.equal(o.season, 1); assert.equal(o.ep, 5); assert.equal(o.epsWatched, 5);
  assert.equal(o.updatedAt, '2026-11-09T04:06:15.370Z');
  assert.equal(o.lastWatched, '2026-11-08', 'local date, not UTC');
  assert.deepEqual(r.doc.history.find((h) => h.src), { id: EY, title: 'Eternally Yours', action: 'watched', season: 1, ep: 5, at: '2026-11-09T04:06:15.370Z', src: 'jellyfin' });
});

await test('several plays in one run apply in order, one row and one count each', () => {
  const plays = [8, 6, 7, 5].map((ep, i) => ({ id: EY, season: 1, ep, playedAt: `2026-11-${10 + ep}T04:00:00.000Z` }));
  const r = applyAutolog(doc(), plays, bases);
  assert.deepEqual(r.applied.map((p) => p.ep), [5, 6, 7, 8]);
  assert.equal(r.doc.overrides[EY].ep, 8);
  assert.equal(r.doc.overrides[EY].epsWatched, 8);
  assert.equal(r.doc.history.filter((h) => h.src === 'jellyfin').length, 4);
});

await test('her tap after the episode ended wins: nothing changes', () => {
  // SNL S52E7 ended 04:16:36, she tapped 04:16:40 (real data from 2026-12-08).
  const d = doc();
  d.overrides[194] = { ...d.overrides[194], ep: 6, updatedAt: '2026-12-08T04:16:40.211Z' };
  const r = applyAutolog(d, [{ id: 194, season: 52, ep: 7, playedAt: '2026-12-08T04:16:36.780Z' }], bases);
  assert.equal(r.applied.length, 0);
  assert.equal(r.skipped[0].reason, 'changed-after-play');
  assert.equal(r.doc.overrides[194].ep, 6);
});

await test('never moves her backwards or repeats where she already is', () => {
  const r = applyAutolog(doc(), [
    { id: 194, season: 52, ep: 5, playedAt: '2026-11-20T00:00:00Z' },
    { id: 194, season: 51, ep: 9, playedAt: '2026-11-20T00:00:00Z' }
  ], bases);
  assert.equal(r.applied.length, 0);
  assert.deepEqual(r.skipped.map((s) => s.reason), ['already-there', 'already-there']);
});

await test('an episode already in her history is not logged twice', () => {
  const d = doc();
  d.overrides[194].ep = 3; // she edited back, but S52E5 is still in her log
  d.overrides[194].updatedAt = '2026-11-01T00:00:00Z';
  const r = applyAutolog(d, [{ id: 194, season: 52, ep: 5, playedAt: '2026-11-20T00:00:00Z' }], bases);
  assert.equal(r.skipped[0].reason, 'already-in-history');
});

await test('a row she removed with undo stays removed', () => {
  const d = doc();
  d.historyRemoved = [`${EY}@2026-11-09T04:06:15.370Z`];
  const r = applyAutolog(d, [{ id: EY, season: 1, ep: 5, playedAt: '2026-11-09T04:06:15.370Z' }], bases);
  assert.equal(r.skipped[0].reason, 'undone');
});

await test('shows she is not watching are left alone', () => {
  const d = doc();
  d.overrides[194] = { ...d.overrides[194], s: 'done' };
  d.customShows[EY] = { ...d.customShows[EY], s: 'dropped' };
  const r = applyAutolog(d, [
    { id: 194, season: 52, ep: 6, playedAt: '2026-11-20T00:00:00Z' },
    { id: EY, season: 1, ep: 5, playedAt: '2026-11-20T00:00:00Z' },
    { id: 999, season: 1, ep: 1, playedAt: '2026-11-20T00:00:00Z' }
  ], bases);
  assert.deepEqual(r.skipped.map((s) => s.reason), ['not-watching', 'not-watching', 'not-in-tracker']);
});

await test('a show she reset after watching stays reset', () => {
  const d = doc();
  d.overrides[194] = { __deleted: true, updatedAt: '2026-12-01T00:00:00Z' };
  const r = applyAutolog(d, [{ id: 194, season: 52, ep: 6, playedAt: '2026-11-20T00:00:00Z' }], bases);
  assert.equal(r.skipped[0].reason, 'changed-after-play');
});

await test('bad plays are skipped, not thrown', () => {
  const r = applyAutolog(doc(), [{ id: 194, season: 0, ep: 1, playedAt: 'x' }, null, { id: EY, season: 1, ep: 2.5, playedAt: '2026-11-20T00:00:00Z' },
    { id: EY, season: 10000, ep: 1, playedAt: '2026-11-20T00:00:00Z' }, { id: EY, season: 1, ep: 100001, playedAt: '2026-11-20T00:00:00Z' }], bases);
  assert.equal(r.applied.length, 0);
  assert.deepEqual(r.skipped.map((p) => p.reason), Array(5).fill('invalid'));
});

await test('the input record is not mutated', () => {
  const d = doc();
  const before = JSON.stringify(d);
  applyAutolog(d, [{ id: EY, season: 1, ep: 5, playedAt: '2026-11-09T04:06:15.370Z' }], bases);
  assert.equal(JSON.stringify(d), before);
});

await test('merge: her own tap on the same episode replaces the automatic row', () => {
  const auto = { id: EY, title: 'Eternally Yours', action: 'watched', season: 1, ep: 5, at: '2026-11-09T04:06:15.370Z', src: 'jellyfin' };
  const mine = { id: EY, title: 'Eternally Yours', action: 'watched', season: 1, ep: 5, at: '2026-11-09T04:30:00.000Z' };
  const m = merge({ history: [mine] }, { history: [auto] });
  assert.deepEqual(m.history, [mine]);
});

await test('merge: her tap on the same episode wins the override too', () => {
  const autoOv = { season: 1, ep: 5, epsWatched: 5, updatedAt: '2026-11-09T04:06:15.370Z' };
  const tapOv = { season: 1, ep: 5, epsWatched: 5, updatedAt: '2026-11-09T04:30:00.000Z' };
  assert.equal(merge({ overrides: { [EY]: tapOv } }, { overrides: { [EY]: autoOv } }).overrides[EY], tapOv);
  // ...and a stale device copy from before the episode loses to the automatic one.
  const stale = { season: 1, ep: 4, updatedAt: '2026-10-17T13:44:16.035Z' };
  assert.equal(merge({ overrides: { [EY]: stale } }, { overrides: { [EY]: autoOv } }).overrides[EY], autoOv);
});

await test('localDate uses the household time zone', () => {
  assert.equal(localDate('2026-12-08T04:16:36Z'), '2026-12-07');
  assert.equal(localDate('2026-07-01T12:00:00Z'), '2026-07-01');
});

// ---- the route ----
const env = { REPO: 'x/y', BRANCH: 'data', GITHUB_TOKEN: 'fake', ALLOWED_ORIGINS: 'https://conflagarationman.github.io', SYNC_KEY: 'k', AUTOLOG_KEY: 'test-autolog-key' };
const b64 = (s) => btoa(unescape(encodeURIComponent(s)));
function fakeGitHub(file) {
  const state = { file, sha: 'sha0', writes: 0, messages: [] };
  globalThis.fetch = async (url, init = {}) => {
    if ((init.method || 'GET') === 'GET') return new Response(JSON.stringify({ content: b64(state.file), sha: state.sha }), { status: 200 });
    state.writes++;
    const body = JSON.parse(init.body);
    if (body.sha !== state.sha) return new Response('sha mismatch', { status: 409 });
    state.file = decodeURIComponent(escape(atob(body.content)));
    state.sha = 'sha' + state.writes;
    state.messages.push(body.message);
    return new Response('{}', { status: 200 });
  };
  return state;
}
const call = (body, headers = {}) => worker.fetch(new Request('https://w.dev/autolog', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Autolog-Key': 'test-autolog-key', ...headers }, body: JSON.stringify(body)
}), env);
const play = { id: EY, season: 1, ep: 5, playedAt: '2026-11-09T04:06:15.370Z' };

await test('route: applies and commits one write', async () => {
  const gh = fakeGitHub(JSON.stringify(doc()));
  const res = await call({ plays: [play], bases });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.applied.length, 1);
  assert.equal(gh.writes, 1);
  assert.match(gh.messages[0], /Jellyfin: 1 episode\)/);
  assert.equal(JSON.parse(gh.file).overrides[EY].ep, 5);
});

await test('route: nothing to apply means no commit', async () => {
  const gh = fakeGitHub(JSON.stringify(doc()));
  const res = await call({ plays: [{ ...play, ep: 4 }], bases });
  assert.equal((await res.json()).skipped[0].reason, 'already-there');
  assert.equal(gh.writes, 0);
});

await test('route: an unreadable store is never auto-logged onto', async () => {
  const gh = fakeGitHub('not json{{');
  const res = await call({ plays: [play], bases });
  assert.equal(res.status, 502);
  assert.equal(gh.writes, 0);
});

await test('route: wrong or missing key is refused before reading anything', async () => {
  globalThis.fetch = async () => { throw new Error('must not reach GitHub'); };
  assert.equal((await call({ plays: [play] }, { 'X-Autolog-Key': 'nope' })).status, 401);
  assert.equal((await worker.fetch(new Request('https://w.dev/autolog', { method: 'POST', body: '{}' }), env)).status, 401);
});

await test('route: browsers are refused even with the key', async () => {
  globalThis.fetch = async () => { throw new Error('must not reach GitHub'); };
  assert.equal((await call({ plays: [play] }, { Origin: 'https://conflagarationman.github.io' })).status, 403);
});

await test('route: not configured is a clear 503', async () => {
  const res = await worker.fetch(new Request('https://w.dev/autolog', { method: 'POST', headers: { 'X-Autolog-Key': 'x' }, body: '{}' }), { ...env, AUTOLOG_KEY: '' });
  assert.equal(res.status, 503);
});

await test('route: a race with her phone re-runs the rules on her newer copy', async () => {
  const gh = fakeGitHub(JSON.stringify(doc()));
  let first = true;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if ((init.method || 'GET') === 'PUT' && first) {
      // Her phone commits a tap on E5 first.
      first = false;
      const d = doc();
      d.customShows[EY] = { ...d.customShows[EY], ep: 5, updatedAt: '2026-11-09T04:10:00.000Z' };
      gh.file = JSON.stringify(d); gh.sha = 'phone';
    }
    return realFetch(url, init);
  };
  const res = await call({ plays: [play], bases });
  const out = await res.json();
  assert.equal(out.applied.length, 0, 'second attempt sees her tap and backs off');
  assert.equal(out.skipped[0].reason, 'changed-after-play');
});

console.log(`\n${pass}/${pass + fail} passing`);
process.exit(fail ? 1 : 0);
