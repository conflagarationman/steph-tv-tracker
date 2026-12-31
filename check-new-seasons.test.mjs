import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSync, closeSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Run the actual job in an isolated folder, with only fixture data and no network.
const job = new URL('./scripts/check-new-seasons.mjs', import.meta.url).href;
const bootstrap = `
  Date.now = () => Date.UTC(2026, 11, 14, 13);
  globalThis.setTimeout = fn => queueMicrotask(fn);
  globalThis.fetch = async url => {
    const path = new URL(url).pathname;
    if (path.endsWith('/progress.json')) return process.env.PROGRESS === 'down' ? new Response(null, {status: 500})
      : Response.json(process.env.PROGRESS ? JSON.parse(process.env.PROGRESS) : {});
    if (path === '/3/tv/10') return Response.json({id: 10, name: 'Delta', status: 'Returning Series', poster_path: '/d.jpg', seasons: [],
      next_episode_to_air: {season_number: 2, episode_number: 5, air_date: '2026-12-18'}});
    if (path === '/3/tv/10/season/2') return new Response(null, {status: 503});
    if (path === '/3/search/tv') return Response.json({results: [{id: 7, name: 'Alpha'}]});
    if (path === '/3/tv/7') return Response.json({
      name: 'Alpha', status: 'Ended', poster_path: '/a.jpg',
      seasons: [{season_number: 1, episode_count: 3}],
      'watch/providers': {results: {US: {flatrate: [{provider_name: 'Hulu'}]}}}
    });
    if (path === '/3/tv/8') return Response.json({name: 'Wrong'});
    if (path === '/3/tv/9') return new Response(null, {status: 503});
    throw new Error('unexpected request: ' + path);
  };
  await import(${JSON.stringify(job)});
`;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'seasons-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = name => join(dir, name + '.json');
  const put = (name, value) => writeFile(file(name), JSON.stringify(value));
  function run(progress = '') {
    // File descriptors also work in offline sandboxes where child process pipes are unavailable.
    const stdout = openSync(join(dir, 'stdout'), 'w');
    const stderr = openSync(join(dir, 'stderr'), 'w');
    try {
      const result = spawnSync(process.execPath, ['--input-type=module', '--eval', bootstrap], {
        cwd: dir, env: { TMDB_API_KEY: 'offline-fixture', PROGRESS: progress }, stdio: ['ignore', stdout, stderr]
      });
      if (result.error) throw result.error;
      return {
        status: result.status,
        stdout: readFileSync(join(dir, 'stdout'), 'utf8'),
        stderr: readFileSync(join(dir, 'stderr'), 'utf8')
      };
    } finally {
      closeSync(stdout);
      closeSync(stderr);
    }
  }
  return { file, put, run };
}

test('nightly search, rejected recheck and failed details preserve exact files and reporting', async t => {
  const { file, put, run } = await fixture(t);
  const saved = { status: 'Returning Series', nextAir: { season: 2, ep: 1, airDate: '2027-02-10' } };
  await put('shows', [{ id: 1, t: 'Alpha' }, { id: 2, t: 'Beta' }, { id: 3, t: 'Gamma' }]);
  await put('tmdb-map', { 2: { tmdbId: 8 }, 3: { tmdbId: 9 } });
  await put('posters', { 3: '/old.jpg' });
  await put('episode-counts', { 2: { 1: 1 }, 3: { 1: 8 } });
  await put('show-meta', { 2: { status: 'Ended' }, 3: saved });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, [
    'Cached match for "Beta" looks wrong (tmdb 8 = "Wrong", no poster/seasons) — re-searching.',
    'Details lookup failed for "Gamma" (tmdb 9): TMDB /tv/9 -> 503', ''
  ].join('\n'));
  assert.equal(result.stdout, [
    'Matched 1/3 shows (1 searched, 0 retried after an earlier failure, 1 re-checked for a bad cached match).',
    'Status: 1 ended/canceled, 1 returning, 1 with a next episode dated.',
    'Coming up: 0 shows air 2026-12-13..2027-01-04 (0 of them added by her).',
    'Streaming: 1 shows available on a subscription she may have.',
    '  top services: Hulu (1)', 'Unmatched (1):', '  - Beta (rejected: Alpha)', ''
  ].join('\n'));
  const expected = {
    'tmdb-map': { 1: { tmdbId: 7, title: 'Alpha', matchedName: 'Alpha' },
      2: { tmdbId: null, title: 'Beta', reason: 'not-found', rejected: ['Alpha'] }, 3: { tmdbId: 9 } },
    posters: { 1: '/a.jpg', 2: null, 3: '/old.jpg' },
    'episode-counts': { 1: { 1: 3 }, 3: { 1: 8 } },
    'show-meta': { 1: { status: 'Ended', lastAired: null, nextAir: null, watch: { on: ['Hulu'], link: null } }, 3: saved },
    upcoming: { from: '2026-12-13', to: '2027-01-04', shows: {} }
  };
  for (const [name, data] of Object.entries(expected)) {
    assert.equal(await readFile(file(name), 'utf8'), JSON.stringify(data, null, name === 'upcoming' ? 1 : 2) + '\n');
  }
});

test('a failed output write still fails the job before the summary, even for empty data', async t => {
  const { file, put, run } = await fixture(t);
  await put('shows', []);
  await mkdir(file('posters'));
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /EISDIR.*posters\.json/);
  assert.equal(result.stdout, '');
});

test('malformed cached metadata still fails at the first status count after writing files', async t => {
  const { file, put, run } = await fixture(t);
  await put('shows', []);
  await put('show-meta', { 1: { watch: {} }, 2: null });
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TypeError.*null.*status/);
  assert.equal(result.stdout, '');
  assert.equal(await readFile(file('episode-counts'), 'utf8'), '{}\n');
});

test('a failed lookup keeps the dates the calendar already had, and drops the ones that have passed', async t => {
  const { file, put, run } = await fixture(t);
  const ep = (n, airDate) => ({ season: 2, ep: n, airDate });
  await put('shows', [{ id: 1, t: 'Alpha' }, { id: 3, t: 'Gamma' }]);
  await put('tmdb-map', { 1: { tmdbId: 7, matchedName: 'Alpha' }, 3: { tmdbId: 9 } });   // 9 answers 503
  await put('upcoming', { shows: { 1: [ep(9, '2026-12-20')], 3: [ep(1, '2026-12-08'), ep(2, '2026-12-15')], 44: [ep(1, '2026-12-16')] } });
  assert.equal(run().status, 0);
  // Alpha answered and has nothing coming, so it goes. 44 is one she added, and she has since removed it.
  assert.deepEqual(JSON.parse(await readFile(file('upcoming'), 'utf8')).shows, { 3: [ep(2, '2026-12-15')] });
});

test('her added shows keep their dates when her list, or one of them, cannot be read', async t => {
  const { file, put, run } = await fixture(t);
  const kept = [{ season: 1, ep: 4, airDate: '2026-12-16' }];
  const shows = async () => JSON.parse(await readFile(file('upcoming'), 'utf8')).shows;
  await put('shows', []);
  await put('upcoming', { shows: { 44: kept, 45: 'broken', 46: [null] } });
  assert.equal(run('down').status, 0);
  assert.deepEqual(await shows(), { 44: kept });
  assert.equal(run(JSON.stringify({ customShows: { 44: { id: 44, t: 'Hers', tmdb: { tmdbId: 9 } } } })).status, 0);
  assert.deepEqual(await shows(), { 44: kept });
});

test('when only the season lookup fails, a changed air date beats the old list', async t => {
  const { file, put, run } = await fixture(t);
  const ep = (n, airDate) => ({ season: 2, ep: n, airDate });
  const shows = async () => JSON.parse(await readFile(file('upcoming'), 'utf8')).shows;
  await put('shows', [{ id: 4, t: 'Delta' }]);
  await put('tmdb-map', { 4: { tmdbId: 10, matchedName: 'Delta' } });
  await put('upcoming', { shows: { 4: [ep(5, '2026-12-18'), ep(6, '2026-12-25')] } });
  run(); assert.deepEqual(await shows(), { 4: [ep(5, '2026-12-18'), ep(6, '2026-12-25')] });
  await put('upcoming', { shows: { 4: [ep(5, '2026-12-16'), ep(6, '2026-12-23')] } });
  run(); assert.deepEqual(await shows(), { 4: [ep(5, '2026-12-18')] });
  // The same for a show she added herself.
  await put('shows', []);
  await put('upcoming', { shows: { 44: [ep(5, '2026-12-16')] } });
  run(JSON.stringify({ customShows: { 44: { id: 44, t: 'Hers', tmdb: { tmdbId: 10 } } } }));
  assert.deepEqual(await shows(), { 44: [ep(5, '2026-12-18')] });
});
