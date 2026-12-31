import fs from 'node:fs/promises';
import { findTmdbId, watchProviders, parseTitleYear, plausible, tmdbGet, upcomingEpisodes } from '../tmdb.mjs';

// Matches every show in shows.json to a TMDB id (cached in tmdb-map.json so repeat runs
// only search once per show), then writes what TMDB knows about each one:
//   posters.json         id -> poster_path, for real thumbnails
//   episode-counts.json  id -> {season: episodeCount}, so "watched next" rolls over
//   show-meta.json       id -> {status, lastAired, nextAir}
//   upcoming.json        {from, to, shows: {id: [{season, ep, airDate, type?}]}}: every episode
//                        airing in the next UPCOMING_DAYS, for the page's "Coming up" calendar.
//                        Covers the shows she added herself too (read from the data branch),
//                        since their show-meta snapshot is never refreshed.
//
// show-meta.json is what lets the page tell "this show has ENDED" apart from "she's
// caught up and the next episode hasn't aired yet" — without it we offered to
// "Mark finished" Saturday Night Live.
//
// Note this job deliberately does NOT decide what's new any more. It used to compare
// TMDB against shows.json, but shows.json is a frozen export — her real progress now
// lives in the data branch and changes daily, so anything computed here was stale the
// moment she watched something. The page does the comparison against live progress.
//
// The actual TMDB matching/fetch logic (findTmdbId, watchProviders, etc.) lives in
// ../tmdb.mjs, shared with the Worker's on-demand /tmdb-lookup endpoint (used for shows she
// adds herself) — one copy so a future fix to the matching heuristic can't silently apply to
// only one of the two callers.

const API_KEY = process.env.TMDB_API_KEY;
if (!API_KEY) {
  console.error('Missing TMDB_API_KEY env var (set it as a repo secret).');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const UPCOMING_DAYS = 21;
const PROGRESS_URL = 'https://raw.githubusercontent.com/conflagarationman/steph-tv-tracker/data/progress.json';
const day = (offset) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);
// Yesterday as the floor: an airDate is the US broadcast date, and this runs at 13:00 UTC.
const UP_FROM = day(-1);
const UP_TO = day(UPCOMING_DAYS);

// One extra TMDB call, only for a show whose next episode lands inside the window.
async function upcomingFor(details) {
  const next = details && details.next_episode_to_air;
  if (!next || !next.air_date || next.air_date > UP_TO) return null;
  const season = await tmdbGet(`/tv/${details.id}/season/${next.season_number}`, API_KEY);
  await sleep(250);
  const list = upcomingEpisodes(season, UP_FROM, UP_TO);
  return list.length ? list : null;
}

const readJson = async (path, fallback) => {
  try {
    return JSON.parse(await fs.readFile(path, 'utf8'));
  } catch {
    return fallback; // first run, or the file was hand-edited into something invalid
  }
};

function mapEntry(title, found) {
  return found.tmdbId
    ? { tmdbId: found.tmdbId, title, matchedName: found.matchedName }
    : { tmdbId: null, title, reason: 'not-found', rejected: found.rejected };
}

async function main() {
  const shows = JSON.parse(await fs.readFile('shows.json', 'utf8'));
  const map = await readJson('tmdb-map.json', {});
  const posters = await readJson('posters.json', {});
  const episodeCounts = await readJson('episode-counts.json', {});
  const meta = await readJson('show-meta.json', {});
  const upcoming = {};
  // Yesterday's calendar: a show whose lookup fails tonight keeps its known dates, instead of vanishing for a day.
  const before = (await readJson('upcoming.json', {})).shows || {};
  // When only the season lookup failed, tonight's own next episode is known: if yesterday's list disagrees with it, it wins.
  const keepUpcoming = (id, details) => {
    let known = (Array.isArray(before[id]) ? before[id] : []).filter((e) => e && e.airDate >= UP_FROM && e.airDate <= UP_TO);
    const next = details && details.next_episode_to_air;
    if (next && next.air_date >= UP_FROM && next.air_date <= UP_TO && !known.some((e) => e.season === next.season_number && e.ep === next.episode_number && e.airDate === next.air_date)) {
      known = [{ season: next.season_number, ep: next.episode_number, airDate: next.air_date }];
    }
    if (known.length) upcoming[id] = known;
  };

  let matched = 0;
  let searched = 0;
  let retried = 0;
  let revalidated = 0;
  let stillUnmatched = [];

  for (const g of shows) {
    let entry = map[g.id];

    // Re-search when we have no entry, or when the last attempt failed for a reason that
    // might not repeat. Previously ANY failure — a rate limit, a 500, a dropped
    // connection — was cached as {tmdbId: null} forever and never retried, which is
    // indistinguishable from "this show genuinely isn't on TMDB".
    const shouldSearch = !entry || (entry.tmdbId == null && entry.reason !== 'not-found');
    if (shouldSearch) {
      if (entry) retried++;
      searched++;
      try {
        const found = await findTmdbId(g.t, API_KEY);
        entry = mapEntry(g.t, found);
      } catch (e) {
        // Transient: leave it retryable. Permanent: mark it so we stop hammering TMDB.
        entry = { tmdbId: null, title: g.t, reason: e.transient ? 'error' : 'not-found', error: e.message };
        console.error(`Search failed for "${g.t}": ${e.message}${e.transient ? ' (will retry next run)' : ''}`);
      }
      map[g.id] = entry;
      await sleep(250);
    }

    if (!entry.tmdbId) {
      posters[g.id] = null;
      stillUnmatched.push(`${g.t}${entry.rejected ? ` (rejected: ${entry.rejected.join(', ')})` : ''}`);
      continue;
    }

    try {
      // append_to_response bundles watch providers into the same request, so knowing
      // where to stream every show costs zero extra API calls.
      const details = await tmdbGet(`/tv/${entry.tmdbId}`, API_KEY, { append_to_response: 'watch/providers' });

      // Matches cached before the plausibility check existed were never verified. Don't
      // re-check all of them — a false reject would break a show that works today, and
      // the check can't be perfect. Only question a match that yielded nothing usable:
      // no poster and no seasons means it's a stub or the wrong show, so there's nothing
      // to lose by discarding it.
      const usable = !!details.poster_path || (details.seasons || []).some((s) => s.season_number > 0 && s.episode_count);
      if (!usable && !entry.matchedName && !plausible(details, parseTitleYear(g.t).query)) {
        console.error(`Cached match for "${g.t}" looks wrong (tmdb ${entry.tmdbId} = "${details.name}", no poster/seasons) — re-searching.`);
        const found = await findTmdbId(g.t, API_KEY);
        entry = mapEntry(g.t, found);
        map[g.id] = entry;
        revalidated++;
        await sleep(250);
        if (!entry.tmdbId) {
          posters[g.id] = null;
          delete episodeCounts[g.id];
          delete meta[g.id];
          stillUnmatched.push(`${g.t}${entry.rejected ? ` (rejected: ${entry.rejected.join(', ')})` : ''}`);
          continue;
        }
        // The re-search found something different; fall through and fetch it next run.
        continue;
      }
      // Record what we matched so future runs know this was verified.
      if (!entry.matchedName && details.name) { entry.matchedName = details.name; map[g.id] = entry; }

      posters[g.id] = details.poster_path || null;
      matched++;

      const counts = {};
      for (const s of details.seasons || []) {
        if (s.season_number > 0 && s.episode_count) counts[s.season_number] = s.episode_count;
      }
      episodeCounts[g.id] = counts;

      const ep = (e) => (e ? { season: e.season_number, ep: e.episode_number, airDate: e.air_date } : null);
      meta[g.id] = {
        // "Returning Series" | "Ended" | "Canceled" | "In Production" | "Planned"
        status: details.status || null,
        lastAired: ep(details.last_episode_to_air),
        nextAir: ep(details.next_episode_to_air),
        watch: watchProviders(details)
      };
      try {
        const up = await upcomingFor(details);
        if (up) upcoming[g.id] = up;
      } catch (e) {
        console.error(`Upcoming lookup failed for "${g.t}": ${e.message}`);
        keepUpcoming(g.id, details);
      }
    } catch (e) {
      console.error(`Details lookup failed for "${g.t}" (tmdb ${entry.tmdbId}): ${e.message}`);
      // Leave any existing poster/counts/meta in place — a transient failure shouldn't
      // blank data that was good yesterday.
      keepUpcoming(g.id);
    }
    await sleep(250);
  }

  // Shows she added herself live in progress.json on the data branch, not shows.json.
  let customCount = 0;
  try {
    const res = await fetch(PROGRESS_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const progress = await res.json();
    for (const c of Object.values(progress.customShows || {})) {
      const tmdbId = c && !c.__deleted && c.tmdb && c.tmdb.tmdbId;
      if (!tmdbId) continue;
      let details;
      try {
        details = await tmdbGet(`/tv/${tmdbId}`, API_KEY);
        const up = await upcomingFor(details);
        if (up) { upcoming[c.id] = up; customCount++; }
      } catch (e) {
        console.error(`Upcoming lookup failed for added show "${c.t}": ${e.message}`);
        keepUpcoming(c.id, details);
      }
      await sleep(250);
    }
  } catch (e) {
    console.error(`Could not read progress.json for added shows: ${e.message}`);
    const listed = new Set(shows.map((g) => String(g.id)));
    for (const id of Object.keys(before)) if (!listed.has(id)) keepUpcoming(id);
  }
  await fs.writeFile('upcoming.json', JSON.stringify({ from: UP_FROM, to: UP_TO, shows: upcoming }, null, 1) + '\n');

  await fs.writeFile('tmdb-map.json', JSON.stringify(map, null, 2) + '\n');
  await fs.writeFile('posters.json', JSON.stringify(posters, null, 2) + '\n');
  await fs.writeFile('episode-counts.json', JSON.stringify(episodeCounts, null, 2) + '\n');
  await fs.writeFile('show-meta.json', JSON.stringify(meta, null, 2) + '\n');

  const entries = Object.values(meta);
  const ended = entries.filter((m) => m.status === 'Ended' || m.status === 'Canceled').length;
  const returning = entries.filter((m) => m.status === 'Returning Series').length;
  const dated = entries.filter((m) => m.nextAir).length;
  const streamable = entries.filter((m) => m.watch && m.watch.on.length).length;
  const tally = {};
  for (const m of entries) for (const p of (m.watch && m.watch.on) || []) tally[p] = (tally[p] || 0) + 1;
  const top = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 8);

  console.log(`Matched ${matched}/${shows.length} shows (${searched} searched, ${retried} retried after an earlier failure, ${revalidated} re-checked for a bad cached match).`);
  console.log(`Status: ${ended} ended/canceled, ${returning} returning, ${dated} with a next episode dated.`);
  console.log(`Coming up: ${Object.keys(upcoming).length} shows air ${UP_FROM}..${UP_TO} (${customCount} of them added by her).`);
  console.log(`Streaming: ${streamable} shows available on a subscription she may have.`);
  if (top.length) console.log(`  top services: ${top.map(([n, c]) => `${n} (${c})`).join(', ')}`);
  if (stillUnmatched.length) {
    console.log(`Unmatched (${stillUnmatched.length}):`);
    for (const t of stillUnmatched) console.log(`  - ${t}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
