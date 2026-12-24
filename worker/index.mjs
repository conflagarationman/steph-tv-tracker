import { merge, pruneTombstones, emptyDoc } from './merge.mjs';
import { cleanDoc } from './clean.mjs';
import { corsOrigin, writeGate, handleAuth } from './auth.mjs';
import { lookupShow, lookupEpisodes } from '../tmdb.mjs';
import { applyAutolog } from './autolog.mjs';

// Sync endpoint for the tracker. The page can't commit to GitHub itself: doing that needs
// a token, and anything the page holds is public because the site is a static public repo.
// So the token lives here as a Worker secret and the browser never sees it.
//
// Progress is committed to a separate `data` branch, NOT main — a commit to main would
// trigger a GitHub Pages rebuild on every episode marked watched.
//
// POST /progress     body: the device's local copy -> checked (clean.mjs), merged with the
//                    stored copy, committed if that changed anything, and the merged result
//                    returned for the device to adopt. Needs a Face ID session (X-Session)
//                    when REQUIRE_AUTH is on; see auth.mjs.
// POST /auth/*       Face ID sign-in, invites and devices (auth.mjs).
// POST /autolog      body: {plays:[{id,season,ep,playedAt}], bases:{id: shows.json record}} from
//                    the Jellyfin watcher on Linux-beast (scripts/jellyfin-autolog.mjs). Marks
//                    episodes she finished in Jellyfin, under the rules in autolog.mjs. Server to
//                    server only: needs X-Autolog-Key = the AUTOLOG_KEY secret, refuses browsers.
// GET  /progress     the stored copy: what a locked (view-only) page shows, and for restoring
//                    by hand.
// GET  /tmdb-lookup  ?title=<show title> -> poster/episode-counts/watch-provider data, same
//                    shape check-new-seasons.mjs writes per-show in its nightly batch, but
//                    resolved on demand. Lets a show she adds herself (not part of the
//                    original TV Time export, so never covered by that nightly job) get a
//                    poster and streaming badges immediately instead of never. TMDB_API_KEY
//                    is a Worker secret for the same reason GITHUB_TOKEN is — the page must
//                    never hold it.
// GET  /tmdb-episodes ?tmdbId=<id>&seasons=1,2,3 -> {"1":[{ep,name,overview,airDate},...],...}
//                    Episode titles/synopses, resolved on demand when she opens a show's
//                    episode list — nightly batch never fetches this for all 339 shows, it'd
//                    be a lot of TMDB calls for data she'll only look at for a handful of
//                    shows at a time. The page already knows tmdbId (from tmdb-map.json or a
//                    custom show's cached tmdb lookup) and which seasons exist (from
//                    episode-counts.json), so this skips the title-search step entirely.

const FILE = 'progress.json';
const UA = 'steph-tv-tracker-sync';
// Most seasons one /tmdb-episodes call may ask for (5 TMDB calls). Saturday Night Live has 52.
const MAX_SEASONS = 100;

const json = (body, status, origin) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin',
    'Cache-Control': 'no-store'
  }
});

async function gh(env, path, init = {}) {
  return fetch(`https://api.github.com/repos/${env.REPO}/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': UA,
      ...(init.headers || {})
    }
  });
}

// The last answer GitHub gave this running copy of the Worker. Sending its ETag back makes GitHub
// answer 304 "unchanged", which does not count against the hourly allowance (measured 2026-12-23),
// so reads only cost something when her progress has actually changed. GitHub is still asked every
// time, so this can never serve an old copy.
let last = null;

// Returns the stored doc plus the blob sha needed to write over it. A missing file is a
// normal first-run state, not an error.
async function read(env) {
  const path = `contents/${FILE}?ref=${env.BRANCH}`;
  const known = last && last.key === `${env.REPO}/${path}` ? last : null;
  const res = await gh(env, path, known ? { headers: { 'If-None-Match': known.etag } } : {});
  if (res.status === 404) return { doc: emptyDoc(), sha: null };
  if (!res.ok && !(known && res.status === 304)) throw new Error(`read ${res.status}: ${await res.text()}`);
  const meta = res.status === 304 ? known.meta : await res.json();
  const etag = res.headers.get('ETag');
  if (res.status !== 304) last = etag ? { key: `${env.REPO}/${path}`, etag, meta } : null;
  // The contents API only inlines files up to 1 MB; past that `content` is empty and
  // `encoding` is "none". Reading that as an empty doc would let the next save overwrite
  // real progress, so fail instead: the caller answers 502 and the page keeps its copy.
  if (meta.encoding === 'none' || typeof meta.content !== 'string' || (!meta.content && meta.size > 0)) {
    throw new Error(`read: ${FILE} content not returned (size ${meta.size}, encoding ${meta.encoding})`);
  }
  // atob is fine here: the payload is ASCII JSON, and Workers has no Buffer.
  const decoded = decodeURIComponent(escape(atob(meta.content.replace(/\n/g, ''))));
  // Unparseable or non-object content is treated as corrupt: the incoming save wins (as
  // before), and `corrupt` labels that commit so the old version is easy to find in the data
  // branch's history and restore.
  let doc, corrupt = false;
  try { doc = JSON.parse(decoded); } catch { doc = null; }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) { doc = emptyDoc(); corrupt = true; }
  return { doc, sha: meta.sha, corrupt };
}

async function write(env, doc, sha, note) {
  const body = {
    message: `Sync progress${note ? ` (${note})` : ''}`,
    content: btoa(unescape(encodeURIComponent(JSON.stringify(doc, null, 2) + '\n'))),
    branch: env.BRANCH,
    committer: { name: 'tv-tracker-sync', email: 'actions@users.noreply.github.com' }
  };
  if (sha) body.sha = sha;
  const res = await gh(env, `contents/${FILE}`, { method: 'PUT', body: JSON.stringify(body) });
  return res;
}

// Equal JSON values? Key order is ignored: GitHub's copy and a merge can list the same shows in a
// different order. Stops at the first difference and builds nothing, because the free plan gives a
// request 10 ms of CPU and a full history has 2,000 rows (numbers: docs/history-limit-plan.md).
function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}

// Read-merge-write against a sha. If another device committed in between, GitHub rejects
// the write and we start over from its version — the merge is what makes that safe to
// retry, since replaying our copy against newer data can't lose either side.
async function syncWithRetry(env, incoming, attempts = 4) {
  let failure;
  for (let i = 0; i < attempts; i++) {
    const { doc, sha, corrupt } = await read(env);
    const merged = pruneTombstones(merge(cleanDoc(incoming, doc), doc));
    // Opening the page sends her copy even when nothing changed (71% of saves up to 2026-12-23).
    // There is nothing to store then, so answer with what is stored and skip the commit.
    if (sha && !corrupt && same({ ...merged, updatedAt: doc.updatedAt }, { updatedAt: undefined, ...doc })) return doc;
    const note = `${Object.keys(merged.overrides).length} shows` +
      (corrupt ? `; replaced unreadable ${FILE}, previous version is in this branch's history` : '');
    const res = await write(env, merged, sha, note);
    if (res.ok) return merged;
    failure = `${res.status}: ${await res.text()}`;
    // 409 conflict / 422 stale sha -> someone else won the race; re-read and retry.
    if (res.status !== 409 && res.status !== 422) throw new Error(`write ${failure}`);
    await new Promise(r => setTimeout(r, 120 * (i + 1)));
  }
  throw new Error(`write failed after ${attempts} attempts: ${failure}`);
}

// Same read-apply-write loop as syncWithRetry, but the change is computed against the stored
// copy itself on every attempt, so a race with her phone re-runs the rules on her newest data.
async function autologWithRetry(env, plays, bases, attempts = 4) {
  let failure;
  for (let i = 0; i < attempts; i++) {
    const { doc, sha, corrupt } = await read(env);
    // Never auto-log onto a store we couldn't read: Jellyfin plays can wait for a person.
    if (corrupt) throw new Error(`read: stored ${FILE} is unreadable; autolog skipped`);
    const result = applyAutolog({ ...emptyDoc(), ...doc }, plays, bases);
    if (!result.applied.length) return result;
    const merged = pruneTombstones(merge(cleanDoc(result.doc, doc), doc));
    const res = await write(env, merged, sha, `Jellyfin: ${result.applied.length} episode${result.applied.length === 1 ? '' : 's'}`);
    if (res.ok) return result;
    failure = `${res.status}: ${await res.text()}`;
    if (res.status !== 409 && res.status !== 422) throw new Error(`write ${failure}`);
    await new Promise(r => setTimeout(r, 120 * (i + 1)));
  }
  throw new Error(`write failed after ${attempts} attempts: ${failure}`);
}

// ---- Rate limits (wrangler.toml [[ratelimits]]) ----
// The key in the page is public, so anyone can call this Worker, and every read of the stored
// copy spends Jonny's GitHub API allowance (5,000 calls an hour, shared with all his own tools).
// PER_VISITOR stops one address looping; ALL_READS is one shared count for reads of the stored
// copy, so many addresses together can't use the allowance up either (nor can many Cloudflare
// locations, which each keep their own count: see `last` above). Her saves are never counted in
// ALL_READS, and have a PER_VISITOR count of their own, so neither a flood of readers nor a long
// browse through episode lists can block one.
//
// A limiter that is missing or broken lets the request through: this protects a quota, and must
// never be the reason an episode doesn't save.
async function overLimit(limiter, key) {
  if (!limiter) return false;
  try { return (await limiter.limit({ key })).success === false; } catch { return false; }
}
const tooMany = (origin) => {
  const res = json({ error: 'too many requests, try again in a minute' }, 429, origin);
  res.headers.set('Retry-After', '60');
  return res;
};

// Constant-time compare, so the key can't be guessed a character at a time from response timing.
function sameKey(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function handleAutolog(request, env) {
  const reply = (body, status) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  if (request.headers.get('Origin')) return reply({ error: 'not for browsers' }, 403);
  if (!env.AUTOLOG_KEY) return reply({ error: 'auto-log is not set up on this server' }, 503);
  if (!sameKey(request.headers.get('X-Autolog-Key'), env.AUTOLOG_KEY)) return reply({ error: 'bad key' }, 401);
  if (request.method !== 'POST') return reply({ error: 'method not allowed' }, 405);
  let body;
  try { body = await request.json(); } catch { return reply({ error: 'body must be JSON' }, 400); }
  if (!body || !Array.isArray(body.plays) || body.plays.length > 200) return reply({ error: 'body must have plays (at most 200)' }, 400);
  const bases = body.bases && typeof body.bases === 'object' && !Array.isArray(body.bases) ? body.bases : {};
  try {
    const { applied, skipped } = await autologWithRetry(env, body.plays, bases);
    return reply({ applied, skipped }, 200);
  } catch (e) {
    return reply({ error: String(e.message || e) }, 502);
  }
}

export default {
  async fetch(request, env) {
    const reqOrigin = request.headers.get('Origin');
    const cors = corsOrigin(env, reqOrigin);
    const origin = cors.header;

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-Sync-Key, X-Session',
          'Access-Control-Max-Age': '86400',
          'Vary': 'Origin'
        }
      });
    }

    // Only the sites may call this from a browser. Not a security boundary (a non-browser
    // client can send any Origin it likes), but it stops other pages using the endpoint. The
    // boundary for writes is the Face ID session checked by writeGate below.
    if (!cors.ok) return json({ error: 'origin not allowed' }, 403, origin);

    const url = new URL(request.url);
    const saving = request.method === 'POST' && url.pathname.endsWith('/progress');
    const visitor = (request.headers.get('CF-Connecting-IP') || 'unknown') + (saving ? ' saving' : '');
    if (await overLimit(env.PER_VISITOR, visitor)) return tooMany(origin);

    if (url.pathname.endsWith('/autolog')) return handleAutolog(request, env);
    const authRes = await handleAuth(request, env, url, json, origin);
    if (authRes) return authRes;

    // The page is public, so this key is public too: it deters drive-by writes, it does not
    // authenticate anyone. The real safety net is that every write is a git commit on the
    // data branch — anything unwanted is recoverable with git revert.
    if (env.SYNC_KEY && request.headers.get('X-Sync-Key') !== env.SYNC_KEY) {
      return json({ error: 'bad key' }, 401, origin);
    }

    if (url.pathname.endsWith('/tmdb-lookup')) {
      if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405, origin);
      const title = url.searchParams.get('title');
      if (!title || !title.trim()) return json({ error: 'missing title' }, 400, origin);
      if (!env.TMDB_API_KEY) return json({ error: 'TMDB not configured on this server' }, 502, origin);
      try {
        const result = await lookupShow(title.trim(), env.TMDB_API_KEY);
        return json(result, 200, origin);
      } catch (e) {
        return json({ error: String(e.message || e) }, 502, origin);
      }
    }

    if (url.pathname.endsWith('/tmdb-episodes')) {
      if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405, origin);
      const tmdbId = url.searchParams.get('tmdbId');
      if (!tmdbId || !/^\d+$/.test(tmdbId)) return json({ error: 'missing or invalid tmdbId' }, 400, origin);
      const seasonNums = [...new Set((url.searchParams.get('seasons') || '').split(',').map((s) => s.trim()).filter((s) => /^\d{1,4}$/.test(s)))];
      if (!seasonNums.length) return json({ error: 'missing seasons' }, 400, origin);
      if (seasonNums.length > MAX_SEASONS) return json({ error: `too many seasons (at most ${MAX_SEASONS})` }, 400, origin);
      if (!env.TMDB_API_KEY) return json({ error: 'TMDB not configured on this server' }, 502, origin);
      try {
        const result = await lookupEpisodes(tmdbId, seasonNums, env.TMDB_API_KEY);
        return json(result, 200, origin);
      } catch (e) {
        return json({ error: String(e.message || e) }, 502, origin);
      }
    }

    if (!url.pathname.endsWith('/progress')) return json({ error: 'not found' }, 404, origin);

    try {
      if (request.method === 'GET') {
        if (await overLimit(env.ALL_READS, 'progress')) return tooMany(origin);
        const { doc, corrupt } = await read(env);
        // Never hand the page an empty doc for a store we couldn't read: a device would adopt
        // it and blank its view and cached copy. A save (POST) is what repairs the file.
        if (corrupt) return json({ error: `stored ${FILE} is unreadable` }, 502, origin);
        return json(doc, 200, origin);
      }
      if (request.method === 'POST') {
        const locked = await writeGate(request, env, json, origin);
        if (locked) return locked;
        let incoming;
        try { incoming = await request.json(); }
        catch { return json({ error: 'body must be JSON' }, 400, origin); }
        if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
          return json({ error: 'body must be a progress object' }, 400, origin);
        }
        const merged = await syncWithRetry(env, incoming);
        return json(merged, 200, origin);
      }
      return json({ error: 'method not allowed' }, 405, origin);
    } catch (e) {
      // Never 200 on a failed write: the page must keep its local copy and retry, not
      // assume the data is safely stored.
      return json({ error: String(e.message || e) }, 502, origin);
    }
  }
};
