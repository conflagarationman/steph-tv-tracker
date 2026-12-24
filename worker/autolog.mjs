// Jellyfin auto-log: when Steph finishes an episode in Jellyfin, mark it watched in her
// tracker. Runs inside the Worker (POST /autolog), against the stored progress.json, so the
// rules below are checked against the real record, not a device's possibly stale copy.
//
// Her own taps always win. Concretely, a play is skipped when:
//   - the show isn't in her tracker, or isn't 'watching' (finished, dropped, watchlist): we
//     never start, resume or reopen a show for her;
//   - her record for the show was changed AFTER the episode ended (a tap, an edit, an undo):
//     whatever she did since is the truth;
//   - she is already at or past that episode (she tapped it herself, or numbering puts her
//     ahead): auto-log only ever moves her forward;
//   - the same episode already has a 'watched' row in her history, or this exact row was
//     removed by an undo (historyRemoved).
//
// An applied play writes the override with updatedAt = the moment Jellyfin says the episode
// ended, not "now". That is what makes the merge settle every race in her favour: any tap she
// made after watching carries a later updatedAt and beats it, any stale copy from before loses.
// The history row carries src:'jellyfin' so the merge can drop it if she also tapped the same
// episode (see mergeHistory in merge.mjs), which is what keeps the log free of duplicates.
//
// Pure: no I/O, no clock reads (the caller passes everything in).

import { histKey } from './merge.mjs';

const t = (v) => {
  const n = Date.parse(v);
  return Number.isFinite(n) ? n : 0;
};
const epCmp = (a, b) => (a.season !== b.season ? a.season - b.season : a.ep - b.ep);
const isLive = (o) => !!o && !o.__deleted;

// Local calendar date (America/New_York, the household's zone) for lastWatched, which the page
// writes as a local YYYY-MM-DD. Intl is available in both Node and Workers.
export function localDate(iso, timeZone = 'America/New_York') {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
}

// A play from Jellyfin: {id, season, ep, playedAt} where id is the tracker's show id.
export function validPlay(p) {
  return !!p && p.id != null && Number.isInteger(p.season) && p.season > 0 && p.season <= 9999 &&
    Number.isInteger(p.ep) && p.ep > 0 && p.ep <= 1e5 && t(p.playedAt) > 0;   // same limits as clean.mjs
}

// doc: stored progress. plays: [{id, season, ep, playedAt}]. bases: {id: shows.json record}
// for shows from her original export (custom shows live in doc.customShows already).
// Returns {doc, applied: [...], skipped: [{...play, reason}]}. doc is a new object; the input
// is not mutated.
export function applyAutolog(doc, plays, bases = {}) {
  const out = {
    ...doc,
    overrides: { ...(doc.overrides || {}) },
    history: [...(doc.history || [])]
  };
  const removed = new Set(doc.historyRemoved || []);
  const applied = [];
  const skipped = [];
  const skip = (p, reason) => skipped.push({ ...p, reason });

  const ordered = [...(plays || [])].filter((p) => {
    if (validPlay(p)) return true;
    skip(p, 'invalid');
    return false;
  }).sort((a, b) => t(a.playedAt) - t(b.playedAt));

  for (const p of ordered) {
    const id = String(p.id);
    const custom = (out.customShows || {})[id];
    const base = isLive(custom) ? custom : bases[id];
    if (!base) { skip(p, 'not-in-tracker'); continue; }
    const ov = out.overrides[id];
    if (ov && ov.__deleted && !isLive(custom) && t(ov.updatedAt) > t(p.playedAt)) {
      // She reset this show after watching; leave it reset.
      skip(p, 'changed-after-play'); continue;
    }
    const g = isLive(ov) ? { ...base, ...ov } : base;
    if (g.s !== 'watching') { skip(p, 'not-watching'); continue; }

    const editedAt = Math.max(isLive(ov) ? t(ov.updatedAt) : 0, isLive(custom) ? t(custom.updatedAt) : 0);
    if (editedAt > t(p.playedAt)) { skip(p, 'changed-after-play'); continue; }

    if (g.season != null && g.ep != null && epCmp(p, { season: g.season, ep: g.ep }) <= 0) {
      skip(p, 'already-there'); continue;
    }
    const same = (h) => String(h.id) === id && h.action === 'watched' && h.season === p.season && h.ep === p.ep;
    if (out.history.some(same)) { skip(p, 'already-in-history'); continue; }

    const at = new Date(t(p.playedAt)).toISOString();
    const row = { id: base.id ?? p.id, title: g.t, action: 'watched', season: p.season, ep: p.ep, at, src: 'jellyfin' };
    if (removed.has(histKey(row))) { skip(p, 'undone'); continue; }

    out.history.unshift(row);
    out.overrides[id] = {
      ...(isLive(ov) ? ov : {}),
      season: p.season,
      ep: p.ep,
      epsWatched: (g.epsWatched || 0) + 1,
      lastWatched: localDate(at),
      dormant: false,
      updatedAt: at
    };
    applied.push({ ...p, title: g.t });
  }
  out.history.sort((a, b) => t(b.at) - t(a.at));
  return { doc: out, applied, skipped };
}
