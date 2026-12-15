// Exercises the Worker against a stubbed GitHub contents API, so the read-merge-write
// path and its conflict retry are covered without needing a token or a network.
import worker from './index.mjs';
import assert from 'node:assert/strict';

let pass = 0, fail = 0;
const test = async (name, fn) => {
  try { await fn(); pass++; console.log(`PASS  ${name}`); }
  catch (e) { fail++; console.log(`FAIL  ${name}\n        ${e.message}`); }
};

const ORIGIN = 'https://conflagarationman.github.io';
const env = {
  REPO: 'conflagarationman/steph-tv-tracker',
  BRANCH: 'data',
  GITHUB_TOKEN: 'fake',
  ALLOWED_ORIGIN: ORIGIN,
  SYNC_KEY: 'k'
};

const b64 = (s) => btoa(unescape(encodeURIComponent(s)));

// Minimal in-memory stand-in for the contents API, including sha-based optimistic locking.
function fakeGitHub({ file = null, failWrites = 0 } = {}) {
  const state = { file, sha: file != null ? 'sha0' : null, commits: [], writes: 0 };
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (method === 'GET') {
      if (state.file == null) return new Response('missing', { status: 404 });
      if (state.tooBig) return new Response(JSON.stringify({ content: '', encoding: 'none', size: 1048577, sha: state.sha }), { status: 200 });
      return new Response(JSON.stringify({ content: b64(state.file), encoding: 'base64', size: state.file.length, sha: state.sha }), { status: 200 });
    }
    if (method === 'PUT') {
      state.writes++;
      const body = JSON.parse(init.body);
      if (state.writes <= failWrites) return new Response('conflict', { status: 409 });
      if (state.sha && body.sha !== state.sha) return new Response('sha mismatch', { status: 409 });
      state.file = decodeURIComponent(escape(atob(body.content)));
      state.sha = 'sha' + state.writes;
      state.commits.push(body.message);
      return new Response('{}', { status: 200 });
    }
    return new Response('nope', { status: 405 });
  };
  return state;
}

const post = (body, headers = {}) => worker.fetch(new Request('https://w.dev/progress', {
  method: 'POST',
  headers: { Origin: ORIGIN, 'X-Sync-Key': 'k', 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body)
}), env);

const T1 = '2026-07-15T11:00:00.000Z';
const T2 = '2026-07-15T12:00:00.000Z';

await test('first ever sync creates the file', async () => {
  const gh = fakeGitHub({ file: null });
  const res = await post({ overrides: { 5: { ep: 3, updatedAt: T1 } } });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.overrides[5].ep, 3);
  assert.ok(gh.file, 'file was committed');
  assert.equal(JSON.parse(gh.file).overrides[5].ep, 3);
});

await test('sync merges with what is already stored', async () => {
  fakeGitHub({ file: JSON.stringify({ overrides: { 9: { ep: 1, updatedAt: T1 } } }) });
  const res = await post({ overrides: { 5: { ep: 3, updatedAt: T1 } } });
  const out = await res.json();
  assert.equal(out.overrides[5].ep, 3, 'incoming kept');
  assert.equal(out.overrides[9].ep, 1, 'stored kept');
});

await test('a browser with wiped storage does not blank the stored copy', async () => {
  const stored = JSON.stringify({ overrides: { 9: { ep: 4, updatedAt: T1 } }, history: [{ id: 9, at: T1 }] });
  fakeGitHub({ file: stored });
  const res = await post({ overrides: {}, history: [], dismissed: [] });
  const out = await res.json();
  assert.equal(out.overrides[9].ep, 4, 'her progress survives an empty POST');
  assert.equal(out.history.length, 1);
});

await test('a losing race is retried and neither side is lost', async () => {
  // First PUT 409s, as if the other device committed in between.
  const gh = fakeGitHub({ file: JSON.stringify({ overrides: { 9: { ep: 1, updatedAt: T1 } } }), failWrites: 1 });
  const res = await post({ overrides: { 5: { ep: 3, updatedAt: T2 } } });
  assert.equal(res.status, 200, 'recovers rather than failing the user');
  const out = await res.json();
  assert.equal(out.overrides[5].ep, 3);
  assert.equal(out.overrides[9].ep, 1);
  assert.equal(gh.writes, 2, 'retried exactly once');
});

await test('persistent conflict gives up with an error, never a false success', async () => {
  fakeGitHub({ file: '{}', failWrites: 99 });
  const res = await post({ overrides: { 5: { ep: 3, updatedAt: T1 } } });
  assert.equal(res.status, 502, 'page must keep its local copy and retry');
});

await test('GitHub outage surfaces as an error, not silent data loss', async () => {
  globalThis.fetch = async () => new Response('boom', { status: 500 });
  const res = await post({ overrides: { 5: { ep: 3, updatedAt: T1 } } });
  assert.equal(res.status, 502);
});

await test('corrupt stored JSON does not throw away the incoming sync, and the commit says so', async () => {
  const gh = fakeGitHub({ file: 'not json at all{{{' });
  const res = await post({ overrides: { 5: { ep: 3, updatedAt: T1 } } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).overrides[5].ep, 3);
  assert.match(gh.commits.at(-1), /replaced unreadable progress\.json/);
});

for (const bad of ['null', '[]', '"text"', '7']) {
  await test(`non-object stored JSON (${bad}) is treated as corrupt, not crashed on`, async () => {
    const gh = fakeGitHub({ file: bad });
    const res = await post({ overrides: { 5: { ep: 3, updatedAt: T1 } } });
    assert.equal(res.status, 200);
    assert.match(gh.commits.at(-1), /replaced unreadable/);
  });
}

const getProgress = () => worker.fetch(new Request('https://w.dev/progress', { headers: { Origin: ORIGIN, 'X-Sync-Key': 'k' } }), env);

for (const bad of ['', 'null', 'not json{{']) {
  await test(`GET on an unreadable store (${JSON.stringify(bad)}) is a 502, never an empty doc`, async () => {
    const gh = fakeGitHub({ file: bad });
    const res = await getProgress();
    assert.equal(res.status, 502);
    assert.equal(gh.writes, 0);
  });
}

await test('a zero-byte stored file is repaired by the next save, labelled', async () => {
  const gh = fakeGitHub({ file: '' });
  const res = await post({ overrides: { 5: { ep: 3, updatedAt: T1 } } });
  assert.equal(res.status, 200);
  assert.match(gh.commits.at(-1), /replaced unreadable/);
  assert.equal((await getProgress()).status, 200);
});

await test('a readable store gets an ordinary commit message', async () => {
  const gh = fakeGitHub({ file: JSON.stringify({ version: 1, overrides: {}, customShows: {}, history: [], dismissed: [], historyRemoved: [] }) });
  await post({ overrides: { 5: { ep: 3, updatedAt: T1 } } });
  assert.doesNotMatch(gh.commits.at(-1), /unreadable/);
});

await test('a file too big for the contents API fails the save instead of overwriting it', async () => {
  const gh = fakeGitHub({ file: '{}' });
  gh.tooBig = true;
  const res = await post({ overrides: { 5: { ep: 3, updatedAt: T1 } } });
  assert.equal(res.status, 502, 'page must keep its local copy');
  assert.equal(gh.writes, 0, 'nothing may be written over a file we could not read');
  const get = await worker.fetch(new Request('https://w.dev/progress', { headers: { Origin: ORIGIN, 'X-Sync-Key': 'k' } }), env);
  assert.equal(get.status, 502);
});

await test('progress is written to the data branch, never main', async () => {
  fakeGitHub({ file: null });
  let seen;
  const inner = globalThis.fetch;
  globalThis.fetch = async (u, i = {}) => { if (i.method === 'PUT') seen = JSON.parse(i.body).branch; return inner(u, i); };
  await post({ overrides: { 5: { ep: 1, updatedAt: T1 } } });
  assert.equal(seen, 'data', 'a commit to main would rebuild Pages on every click');
});

await test('rejects a foreign origin', async () => {
  fakeGitHub({ file: null });
  const res = await worker.fetch(new Request('https://w.dev/progress', {
    method: 'POST', headers: { Origin: 'https://evil.example', 'X-Sync-Key': 'k' }, body: '{}'
  }), env);
  assert.equal(res.status, 403);
});

await test('rejects a missing or wrong sync key', async () => {
  fakeGitHub({ file: null });
  const res = await post({}, { 'X-Sync-Key': 'wrong' });
  assert.equal(res.status, 401);
});

await test('rejects a non-object body instead of corrupting the file', async () => {
  const gh = fakeGitHub({ file: JSON.stringify({ overrides: { 9: { ep: 1, updatedAt: T1 } } }) });
  for (const bad of ['["a"]', '"str"', '42', 'null']) {
    const res = await worker.fetch(new Request('https://w.dev/progress', {
      method: 'POST', headers: { Origin: ORIGIN, 'X-Sync-Key': 'k' }, body: bad
    }), env);
    assert.equal(res.status, 400, `body ${bad} must be rejected`);
  }
  assert.equal(JSON.parse(gh.file).overrides[9].ep, 1, 'stored file untouched');
});

await test('CORS preflight is answered', async () => {
  const res = await worker.fetch(new Request('https://w.dev/progress', {
    method: 'OPTIONS', headers: { Origin: ORIGIN }
  }), env);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), ORIGIN);
});

await test('GET returns the stored copy for hand-restoring', async () => {
  fakeGitHub({ file: JSON.stringify({ overrides: { 9: { ep: 4, updatedAt: T1 } } }) });
  const res = await worker.fetch(new Request('https://w.dev/progress', {
    method: 'GET', headers: { Origin: ORIGIN, 'X-Sync-Key': 'k' }
  }), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).overrides[9].ep, 4);
});

// ── /tmdb-lookup ─────────────────────────────────────────────────────────────────────────
// lookupShow() itself (matching heuristic, provider parsing) is covered in ../tmdb.test.mjs —
// these only exercise the route: param validation, missing-secret handling, method/origin/
// key checks still applying to the new path.

const lookup = (params, headers = {}) => worker.fetch(new Request(`https://w.dev/tmdb-lookup?${params}`, {
  method: 'GET',
  headers: { Origin: ORIGIN, 'X-Sync-Key': 'k', ...headers }
}), { ...env, TMDB_API_KEY: 'fake-tmdb-key' });

await test('tmdb-lookup returns show data for a found title', async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/search/tv')) {
      return new Response(JSON.stringify({ results: [{ id: 7, name: 'Ted Lasso', original_name: 'Ted Lasso' }] }), { status: 200 });
    }
    if (u.includes('/tv/7')) {
      return new Response(JSON.stringify({
        name: 'Ted Lasso', status: 'Ended', poster_path: '/tedlasso.jpg',
        seasons: [{ season_number: 1, episode_count: 10 }],
        last_episode_to_air: { season_number: 1, episode_number: 10, air_date: '2020-10-02' },
        next_episode_to_air: null,
        'watch/providers': { results: { US: { flatrate: [{ provider_name: 'Apple TV+' }] } } }
      }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
  const res = await lookup('title=Ted+Lasso');
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.tmdbId, 7);
  assert.equal(out.poster, '/tedlasso.jpg');
  assert.deepEqual(out.epCounts, { 1: 10 });
});

await test('tmdb-lookup requires a title', async () => {
  const res = await lookup('');
  assert.equal(res.status, 400);
});

await test('tmdb-lookup fails cleanly (502, not a crash) when the server has no TMDB key configured', async () => {
  const res = await worker.fetch(new Request('https://w.dev/tmdb-lookup?title=Anything', {
    method: 'GET', headers: { Origin: ORIGIN, 'X-Sync-Key': 'k' }
  }), env); // env here has no TMDB_API_KEY
  assert.equal(res.status, 502);
});

await test('tmdb-lookup only allows GET', async () => {
  const res = await worker.fetch(new Request('https://w.dev/tmdb-lookup?title=X', {
    method: 'POST', headers: { Origin: ORIGIN, 'X-Sync-Key': 'k' }
  }), { ...env, TMDB_API_KEY: 'fake-tmdb-key' });
  assert.equal(res.status, 405);
});

await test('tmdb-lookup still enforces the sync key like every other route', async () => {
  globalThis.fetch = async () => { throw new Error('must not reach TMDB — auth should fail first'); };
  const res = await lookup('title=X', { 'X-Sync-Key': 'wrong' });
  assert.equal(res.status, 401);
});

await test('tmdb-lookup still enforces origin like every other route', async () => {
  const res = await worker.fetch(new Request('https://w.dev/tmdb-lookup?title=X', {
    method: 'GET', headers: { Origin: 'https://evil.example', 'X-Sync-Key': 'k' }
  }), { ...env, TMDB_API_KEY: 'fake-tmdb-key' });
  assert.equal(res.status, 403);
});

// ── /tmdb-episodes ───────────────────────────────────────────────────────────────────────
// lookupEpisodes() itself is covered in ../tmdb.test.mjs — these only exercise the route.

const episodes = (params, headers = {}) => worker.fetch(new Request(`https://w.dev/tmdb-episodes?${params}`, {
  method: 'GET',
  headers: { Origin: ORIGIN, 'X-Sync-Key': 'k', ...headers }
}), { ...env, TMDB_API_KEY: 'fake-tmdb-key' });

await test('tmdb-episodes returns episode titles for the requested seasons', async () => {
  globalThis.fetch = async (url) => {
    assert.ok(String(url).includes('/tv/42'));
    return new Response(JSON.stringify({
      'season/1': { episodes: [{ episode_number: 1, name: 'Pilot', overview: 'It begins.', air_date: '2020-01-01' }] }
    }), { status: 200 });
  };
  const res = await episodes('tmdbId=42&seasons=1');
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.deepEqual(out['1'], [{ ep: 1, name: 'Pilot', overview: 'It begins.', airDate: '2020-01-01' }]);
});

await test('tmdb-episodes requires a valid numeric tmdbId', async () => {
  assert.equal((await episodes('tmdbId=nope&seasons=1')).status, 400);
  assert.equal((await episodes('seasons=1')).status, 400);
});

await test('tmdb-episodes requires at least one valid season', async () => {
  assert.equal((await episodes('tmdbId=42')).status, 400);
  assert.equal((await episodes('tmdbId=42&seasons=abc')).status, 400);
});

await test('tmdb-episodes fails cleanly (502, not a crash) when the server has no TMDB key configured', async () => {
  const res = await worker.fetch(new Request('https://w.dev/tmdb-episodes?tmdbId=42&seasons=1', {
    method: 'GET', headers: { Origin: ORIGIN, 'X-Sync-Key': 'k' }
  }), env); // env here has no TMDB_API_KEY
  assert.equal(res.status, 502);
});

await test('tmdb-episodes only allows GET', async () => {
  const res = await worker.fetch(new Request('https://w.dev/tmdb-episodes?tmdbId=42&seasons=1', {
    method: 'POST', headers: { Origin: ORIGIN, 'X-Sync-Key': 'k' }
  }), { ...env, TMDB_API_KEY: 'fake-tmdb-key' });
  assert.equal(res.status, 405);
});

await test('tmdb-episodes still enforces the sync key like every other route', async () => {
  globalThis.fetch = async () => { throw new Error('must not reach TMDB — auth should fail first'); };
  const res = await episodes('tmdbId=42&seasons=1', { 'X-Sync-Key': 'wrong' });
  assert.equal(res.status, 401);
});

await test('tmdb-episodes still enforces origin like every other route', async () => {
  const res = await worker.fetch(new Request('https://w.dev/tmdb-episodes?tmdbId=42&seasons=1', {
    method: 'GET', headers: { Origin: 'https://evil.example', 'X-Sync-Key': 'k' }
  }), { ...env, TMDB_API_KEY: 'fake-tmdb-key' });
  assert.equal(res.status, 403);
});

console.log(`\n${pass}/${pass + fail} passing`);
process.exit(fail ? 1 : 0);
