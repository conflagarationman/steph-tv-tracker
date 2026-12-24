#!/usr/bin/env node
// Jellyfin -> Steph's TV Log. Runs on Linux-beast every 15 minutes (systemd user timer, see
// scripts/systemd/). Finds episodes Steph's Jellyfin account finished, maps each to a show in
// her tracker by TMDB id, and sends them to the Worker's POST /autolog, which decides what to
// mark under the rules in worker/autolog.mjs (her own taps always win, forward only, no
// duplicates). This script only finds and maps plays; it never edits progress itself.
//
//   node scripts/jellyfin-autolog.mjs             normal run
//   node scripts/jellyfin-autolog.mjs --dry-run   show what would be sent; needs only the Jellyfin key
//
// Keys are read from chmod-600 files Jonny places; their values are never printed or logged:
//   ~/.config/steph-tv-autolog/jellyfin.key   a Jellyfin API key (Dashboard > API Keys)
//   ~/.config/steph-tv-autolog/autolog.key    same value as the Worker's AUTOLOG_KEY secret
// State (which plays were already handled): ~/.local/state/steph-tv-autolog/seen.json
//
// Waits GRACE_MIN after an episode ends before sending it, so a tap she makes right away
// (her habit: within seconds) lands first and auto-log simply sees it and backs off.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const GRACE_MIN = 15;
export const FIRST_RUN_DAYS = 30;
const SEEN_TTL_DAYS = 90;

const CFG = {
  jellyfin: process.env.JELLYFIN_URL || 'http://127.0.0.1:8096',
  user: process.env.JELLYFIN_USER || 'Steph.wilc',
  worker: process.env.AUTOLOG_URL || 'https://steph-tv-tracker-sync.jonny-wilczynski.workers.dev/autolog',
  // The public key from index.html, for reading the stored progress through the Worker.
  syncKey: '17a6060922fbcb9bea48c3a0efde3033',
  raw: process.env.TRACKER_RAW || 'https://raw.githubusercontent.com/conflagarationman/steph-tv-tracker',
  keyDir: path.join(os.homedir(), '.config/steph-tv-autolog'),
  stateFile: path.join(os.homedir(), '.local/state/steph-tv-autolog/seen.json')
};

// ---- pure helpers (tested in jellyfin-autolog.test.mjs) ------------------------------------

const isLive = (o) => !!o && !o.__deleted;

// tmdbId -> tracker show id. Ambiguous (two tracker shows with one TMDB id) prefers the one
// she is watching; still ambiguous means skip, never guess.
export function trackerIndex({ shows, tmdbMap, progress }) {
  const overrides = (progress && progress.overrides) || {};
  const byTmdb = new Map();
  const add = (tmdbId, rec) => {
    if (!tmdbId) return;
    const k = String(tmdbId);
    if (!byTmdb.has(k)) byTmdb.set(k, []);
    byTmdb.get(k).push(rec);
  };
  const baseById = {};
  for (const g of shows || []) {
    baseById[g.id] = g;
    const m = tmdbMap && tmdbMap[g.id];
    const live = isLive(overrides[g.id]) ? { ...g, ...overrides[g.id] } : g;
    add(m && m.tmdbId, { id: g.id, s: live.s, custom: false });
  }
  for (const c of Object.values((progress && progress.customShows) || {})) {
    if (!isLive(c)) continue;
    const live = isLive(overrides[c.id]) ? { ...c, ...overrides[c.id] } : c;
    add(c.tmdb && c.tmdb.tmdbId, { id: c.id, s: live.s, custom: true });
  }
  const pick = (tmdbId) => {
    const list = byTmdb.get(String(tmdbId)) || [];
    if (list.length === 1) return list[0];
    const watching = list.filter((r) => r.s === 'watching');
    return watching.length === 1 ? watching[0] : null;
  };
  return { pick, baseById };
}

export const playKey = (item) => `${item.Id}@${item.UserData && item.UserData.LastPlayedDate}`;

// Finished, past the grace period, inside the window and not handled before.
export function isNewPlay(it, { now, since, seen }) {
  const ud = it.UserData || {};
  const ended = Date.parse(ud.LastPlayedDate);
  return !!ud.Played && Number.isFinite(ended) && ended <= now - GRACE_MIN * 60e3 && ended >= since && !seen[playKey(it)];
}

// Jellyfin items -> plays for the Worker. `series` maps Jellyfin SeriesId -> TMDB id.
export function toPlays(items, series, index, { now, since, seen }) {
  const plays = [], bases = {}, skipped = [], keys = [];
  for (const it of items || []) {
    if (!isNewPlay(it, { now, since, seen })) continue;
    const ended = Date.parse(it.UserData.LastPlayedDate);
    const key = playKey(it);
    const label = `${it.SeriesName || '?'} S${it.ParentIndexNumber}E${it.IndexNumber}`;
    const season = it.ParentIndexNumber, ep = it.IndexNumberEnd || it.IndexNumber;
    if (!Number.isInteger(season) || season < 1 || !Number.isInteger(ep) || ep < 1) {
      skipped.push({ label, reason: 'special or unnumbered' }); keys.push(key); continue;
    }
    const tmdbId = series[it.SeriesId];
    const rec = tmdbId && index.pick(tmdbId);
    if (!rec) {
      skipped.push({ label, reason: tmdbId ? 'not in her tracker' : 'no TMDB id in Jellyfin' }); keys.push(key); continue;
    }
    plays.push({ id: rec.id, season, ep, playedAt: new Date(ended).toISOString(), label });
    if (!rec.custom && index.baseById[rec.id]) bases[rec.id] = index.baseById[rec.id];
    keys.push(key);
  }
  return { plays, bases, skipped, keys };
}

// Oldest play worth looking at. The first run looks back FIRST_RUN_DAYS and records that as a
// floor, so later runs never reach further back than the first one did. Older than SEEN_TTL
// minus a margin is never reconsidered either, so pruning `seen` can't cause a resend.
export function windowStart(state, now) {
  const floor = Date.parse(state && state.since) || now - FIRST_RUN_DAYS * 864e5;
  return Math.max(floor, now - (SEEN_TTL_DAYS - 10) * 864e5);
}

export function pruneSeen(seen, now) {
  const out = {};
  for (const [k, v] of Object.entries(seen || {})) if (now - v < SEEN_TTL_DAYS * 864e5) out[k] = v;
  return out;
}

// ---- I/O ----------------------------------------------------------------------------------

function readKey(name) {
  const file = path.join(CFG.keyDir, name);
  let st;
  try { st = fs.statSync(file); } catch { return { error: `missing ${file}` }; }
  if (st.mode & 0o077) return { error: `${file} must be chmod 600 (it is ${(st.mode & 0o777).toString(8)})` };
  const value = fs.readFileSync(file, 'utf8').trim();
  return value ? { value } : { error: `${file} is empty` };
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`${new URL(url).pathname} -> ${res.status}`);
  return res.json();
}

async function main() {
  const dry = process.argv.includes('--dry-run');
  const now = Date.now();
  const jf = readKey('jellyfin.key');
  if (jf.error) { console.error(`Not running: ${jf.error}`); process.exit(2); }
  const wk = dry ? { value: null } : readKey('autolog.key');
  if (wk.error) { console.error(`Not running: ${wk.error}`); process.exit(2); }

  const auth = { Authorization: `MediaBrowser Client="steph-tv-autolog", Device="Linux-beast", DeviceId="steph-tv-autolog", Version="1", Token="${jf.value}"` };
  const users = await getJson(`${CFG.jellyfin}/Users`, auth);
  const user = users.find((u) => u.Name === CFG.user);
  if (!user) throw new Error(`no Jellyfin user named ${CFG.user}`);

  let state = {};
  try { state = JSON.parse(fs.readFileSync(CFG.stateFile, 'utf8')); } catch {}
  const since = windowStart(state, now);

  const q = new URLSearchParams({ userId: user.Id, IncludeItemTypes: 'Episode', Recursive: 'true', Filters: 'IsPlayed', SortBy: 'DatePlayed', SortOrder: 'Descending', Limit: '100', EnableUserData: 'true' });
  const { Items: all } = await getJson(`${CFG.jellyfin}/Items?${q}`, auth);
  if (!Array.isArray(all)) throw new Error('Jellyfin answered without a list of episodes');
  // Nearly every run finds nothing new, so stop here rather than fetch her tracker 96 times a day.
  const items = all.filter((it) => isNewPlay(it, { now, since, seen: state.seen || {} }));
  if (!items.length && state.since) { console.log('nothing new'); return; }
  const seriesIds = [...new Set(items.map((i) => i.SeriesId).filter(Boolean))];
  const series = {};
  if (seriesIds.length) {
    const sq = new URLSearchParams({ userId: user.Id, Ids: seriesIds.join(','), Fields: 'ProviderIds' });
    const { Items: ss } = await getJson(`${CFG.jellyfin}/Items?${sq}`, auth);
    if (!Array.isArray(ss)) throw new Error('Jellyfin answered without a list of shows');
    for (const s of ss) if (s.ProviderIds && s.ProviderIds.Tmdb) series[s.Id] = s.ProviderIds.Tmdb;
  }

  // All three must arrive. Without her progress, a show she added herself would look like "not in
  // her tracker" and the episode would be marked handled and lost for good. A failure here ends the
  // run before anything is remembered, so the next one, 15 minutes later, tries again.
  const [shows, tmdbMap, progress] = await Promise.all([
    getJson(`${CFG.raw}/main/shows.json`),
    getJson(`${CFG.raw}/main/tmdb-map.json`),
    getJson(CFG.worker.replace(/\/autolog$/, '/progress'), { 'X-Sync-Key': CFG.syncKey })
  ]);
  // The Worker answers with an empty record, without updatedAt, if the stored file is missing.
  const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!Array.isArray(shows) || !shows.length || !isMap(tmdbMap) || !Object.values(tmdbMap).some((m) => m && m.tmdbId) || !isMap(progress) || !progress.updatedAt || !isMap(progress.overrides) || !isMap(progress.customShows)) {
    throw new Error('the tracker data came back incomplete');
  }
  const index = trackerIndex({ shows, tmdbMap, progress });
  const { plays, bases, skipped, keys } = toPlays(items, series, index, { now, since, seen: state.seen || {} });

  for (const s of skipped) console.log(`skip  ${s.label}: ${s.reason}`);
  if (dry) {
    for (const p of plays) console.log(`would send  ${p.label} (tracker show ${p.id}) ended ${p.playedAt}`);
    console.log(`dry run: ${plays.length} to send, ${skipped.length} skipped, nothing written`);
    return;
  }

  if (plays.length) {
    const res = await fetch(CFG.worker, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Autolog-Key': wk.value },
      body: JSON.stringify({ plays: plays.map(({ label, ...p }) => p), bases })
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`worker -> ${res.status} ${out.error || ''}`);
    for (const a of out.applied || []) console.log(`marked  ${a.title} S${a.season}E${a.ep}`);
    for (const s of out.skipped || []) console.log(`left alone  show ${s.id} S${s.season}E${s.ep}: ${s.reason}`);
  }
  const seen = pruneSeen(state.seen, now);
  for (const k of keys) seen[k] = now;
  fs.mkdirSync(path.dirname(CFG.stateFile), { recursive: true });
  fs.writeFileSync(CFG.stateFile, JSON.stringify({ since: state.since || new Date(since).toISOString(), seen, lastRun: new Date(now).toISOString() }, null, 1));
  console.log(`done: ${plays.length} sent, ${skipped.length} skipped`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(`failed: ${e.message}`); process.exit(1); });
}
