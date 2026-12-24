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

// ── nothing changed, bad values, rate limits ────────────────────────────────────────────
const STORED = () => ({ version: 1, updatedAt: T1, overrides: { 9: { ep: 4, season: 1, updatedAt: T1 } }, customShows: {}, history: [{ id: 9, at: T1, action: 'watched' }], dismissed: ['9:1:4'], historyRemoved: [] });

await test('a save that changes nothing is answered without a commit', async () => {
  const gh = fakeGitHub({ file: JSON.stringify(STORED()) });
  // The same record with its keys in another order, as a browser may send it.
  const res = await post({ historyRemoved: [], dismissed: ['9:1:4'], history: [{ action: 'watched', at: T1, id: 9 }], customShows: {}, overrides: { 9: { updatedAt: T1, season: 1, ep: 4 } }, updatedAt: T2, version: 1 });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), STORED(), 'the page still gets the stored copy, with its own save time');
  assert.equal(gh.writes, 0);
});

await test('an older or emptier copy of the same record is also no commit', async () => {
  const gh = fakeGitHub({ file: JSON.stringify(STORED()) });
  assert.deepEqual(await (await post({ overrides: {}, history: [] })).json(), STORED());
  assert.equal(gh.writes, 0);
});

await test('any real change still commits', async () => {
  for (const change of [
    { overrides: { 9: { ep: 5, season: 1, updatedAt: T2 } } },
    { history: [{ id: 9, at: T2, action: 'watched' }] },
    { dismissed: ['9:1:5'] },
    { historyRemoved: [`9@${T1}`] },
    { customShows: { 77: { id: 77, t: 'New', updatedAt: T1 } } }
  ]) {
    const gh = fakeGitHub({ file: JSON.stringify(STORED()) });
    assert.equal((await post(change)).status, 200);
    assert.equal(gh.writes, 1, JSON.stringify(change));
  }
});

await test('the first save and a repair are written even when the record is empty', async () => {
  const first = fakeGitHub({ file: null });
  await post({});
  assert.equal(first.writes, 1);
  const repair = fakeGitHub({ file: 'not json{{' });
  await post({});
  assert.equal(repair.writes, 1);
});

await test('markup in a number field is never stored', async () => {
  const gh = fakeGitHub({ file: JSON.stringify(STORED()) });
  const res = await post({ overrides: { 5: { ep: 3, epsWatched: '<img src=x onerror=alert(1)>', updatedAt: T1 } } });
  assert.equal((await res.json()).overrides[5].ep, 3);
  assert.doesNotMatch(gh.file, /onerror/);
});

const limiter = (allow) => ({ keys: [], async limit({ key }) { this.keys.push(key); return { success: this.keys.length <= allow }; } });
const call = (limits, init = {}, path = 'progress') => worker.fetch(new Request(`https://w.dev/${path}`, {
  ...init, headers: { Origin: ORIGIN, 'X-Sync-Key': 'k', 'CF-Connecting-IP': '203.0.113.7', ...(init.headers || {}) }
}), { ...env, ...limits });

await test('one visitor over the limit gets a readable 429 and GitHub is not asked', async () => {
  fakeGitHub({ file: JSON.stringify(STORED()) });
  const PER_VISITOR = limiter(1);
  assert.equal((await call({ PER_VISITOR })).status, 200);
  globalThis.fetch = async () => { throw new Error('must not reach GitHub'); };
  for (const path of ['progress', 'tmdb-lookup?title=X', 'tmdb-episodes?tmdbId=1&seasons=1', 'auth/me', 'autolog']) {
    const res = await call({ PER_VISITOR }, {}, path);
    assert.equal(res.status, 429, path);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), ORIGIN, 'the page must be able to read it');
    assert.equal(res.headers.get('Retry-After'), '60');
  }
  assert.ok(PER_VISITOR.keys.every((k) => k === '203.0.113.7'));
});

await test('reads of the stored copy share one limit; her saves are not counted in it', async () => {
  const gh = fakeGitHub({ file: JSON.stringify(STORED()) });
  const ALL_READS = limiter(1);
  assert.equal((await call({ ALL_READS })).status, 200);
  assert.equal((await call({ ALL_READS }, { headers: { 'CF-Connecting-IP': '198.51.100.9' } })).status, 429);
  const save = await call({ ALL_READS }, { method: 'POST', body: JSON.stringify({ dismissed: ['9:1:5'] }) });
  assert.equal(save.status, 200, 'a flood of readers must not block a save');
  assert.equal(gh.writes, 1);
});

await test('browsing episode lists can not use up the count her saves have', async () => {
  fakeGitHub({ file: JSON.stringify(STORED()) });
  const counts = {}, PER_VISITOR = { async limit({ key }) { counts[key] = (counts[key] || 0) + 1; return { success: counts[key] <= 2 }; } };
  for (let i = 0; i < 5; i++) await call({ PER_VISITOR }, {}, 'tmdb-episodes?tmdbId=x');
  assert.equal((await call({ PER_VISITOR }, {}, 'tmdb-episodes?tmdbId=x')).status, 429);
  assert.equal((await call({ PER_VISITOR }, { method: 'POST', body: '{}' })).status, 200);
});

await test('GitHub is asked every time, but an unchanged copy comes back as a free 304', async () => {
  const file = (ep) => JSON.stringify({ ...STORED(), overrides: { 9: { ep, season: 1, updatedAt: T1 } } });
  let now = { body: file(4), etag: '"a"' }; const asked = [], codes = [];
  globalThis.fetch = async (url, init = {}) => {
    if (init.method === 'PUT') return new Response('{}', { status: 200 });
    asked.push(init.headers['If-None-Match']);
    const same = init.headers['If-None-Match'] === now.etag;
    codes.push(same ? 304 : 200);
    if (same) return new Response(null, { status: 304, headers: { ETag: now.etag } });
    return new Response(JSON.stringify({ content: b64(now.body), encoding: 'base64', size: now.body.length, sha: now.etag }), { status: 200, headers: { ETag: now.etag } });
  };
  const ep = async (repo = 'a/b') => (await (await worker.fetch(new Request('https://w.dev/progress', { headers: { Origin: ORIGIN, 'X-Sync-Key': 'k' } }), { ...env, REPO: repo })).json()).overrides[9].ep;
  assert.equal(await ep(), 4);
  assert.equal(await ep(), 4);
  now = { body: file(5), etag: '"b"' };
  assert.equal(await ep(), 5, 'a change is seen on the very next read');
  assert.equal(await ep(), 5);
  assert.equal(await ep('c/d'), 5);
  assert.deepEqual(asked, [undefined, '"a"', '"a"', '"b"', undefined], 'another repo never gets this one\'s tag');
  assert.deepEqual(codes, [200, 304, 200, 304, 200]);
});

await test('a save made on top of a remembered copy writes over the right version', async () => {
  const puts = [];
  const body = JSON.stringify(STORED());
  globalThis.fetch = async (url, init = {}) => {
    if (init.method === 'PUT') { puts.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); }
    if (init.headers['If-None-Match'] === '"s"') return new Response(null, { status: 304 });
    return new Response(JSON.stringify({ content: b64(body), encoding: 'base64', size: body.length, sha: 'sha-s' }), { status: 200, headers: { ETag: '"s"' } });
  };
  await getProgress();
  const out = await (await post({ dismissed: ['9:1:5'] })).json();
  assert.deepEqual(out.dismissed, ['9:1:4', '9:1:5']);
  assert.equal(puts[0].sha, 'sha-s');
});

await test('someone else saves between her read and her write: the new copy is fetched and both changes are kept', async () => {
  const file = (dismissed) => JSON.stringify({ ...STORED(), dismissed });
  let now = { body: file(['9:1:4']), tag: '"a"', sha: 'sha-a' }; const puts = [], codes = [];
  globalThis.fetch = async (url, init = {}) => {
    if (init.method === 'PUT') {
      const body = JSON.parse(init.body); puts.push(body);
      if (puts.length === 1) now = { body: file(['9:1:4', '8:1:1']), tag: '"b"', sha: 'sha-b' };   // the other device gets in first
      return body.sha === now.sha ? new Response('{}', { status: 200 }) : new Response('conflict', { status: 409 });
    }
    const same = init.headers['If-None-Match'] === now.tag; codes.push(same ? 304 : 200);
    if (same) return new Response(null, { status: 304 });
    return new Response(JSON.stringify({ content: b64(now.body), encoding: 'base64', size: now.body.length, sha: now.sha }), { status: 200, headers: { ETag: now.tag } });
  };
  await getProgress();
  const out = await (await post({ dismissed: ['9:1:5'] })).json();
  assert.deepEqual(out.dismissed, ['8:1:1', '9:1:4', '9:1:5']);
  assert.deepEqual([codes, puts.map((p) => p.sha)], [[200, 304, 200], ['sha-a', 'sha-b']]);
});

await test('a missing or broken limiter lets requests through', async () => {
  fakeGitHub({ file: JSON.stringify(STORED()) });
  const broken = { limit: async () => { throw new Error('down'); } };
  assert.equal((await call({})).status, 200);
  assert.equal((await call({ PER_VISITOR: broken, ALL_READS: broken })).status, 200);
  assert.equal((await call({ PER_VISITOR: { limit: async () => ({}) } })).status, 200);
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

await test('tmdb-episodes refuses an absurd number of seasons, and asks for each season once', async () => {
  const many = Array.from({ length: 101 }, (_, i) => i + 1).join(',');
  assert.equal((await episodes(`tmdbId=42&seasons=${many}`)).status, 400);
  let asked;
  globalThis.fetch = async (url) => { asked = new URL(String(url)).searchParams.get('append_to_response'); return new Response('{}', { status: 200 }); };
  assert.equal((await episodes('tmdbId=42&seasons=1,1,2')).status, 200);
  assert.equal(asked, 'season/1,season/2');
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
