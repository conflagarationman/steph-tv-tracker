// Checks the values a device sends before they are merged and stored. Every page that shows
// progress.json (the tracker, Wrapped, the hub) reads what is stored here, so a value that isn't
// what the field is for ("epsWatched": "<img ...>") must never get in.
//
// Biased toward keeping her data, like merge.mjs: only the bad VALUE is dropped, never the show
// it sits in, and a field this file has never heard of passes through untouched, so a newer page
// can add fields without the Worker eating them. An entry goes only when it can't be used at all
// (no usable show id, or a history row with no time). Every version of progress.json ever
// committed up to 2026-12-23 (926 of them) comes through this unchanged.
//
// Pure: no I/O, no clock, and the input is not modified.

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const ID = /^\d{1,16}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const DAY = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

const orNull = (ok) => (v) => v === null || ok(v);
const num = orNull((v) => typeof v === 'number' && Number.isFinite(v));
const day = orNull((v) => typeof v === 'string' && DAY.test(v));
const text = (max) => orNull((v) => typeof v === 'string' && v.length <= max);
const flag = (v) => typeof v === 'boolean';
const id = (v) => ID.test(String(v)) && (typeof v === 'number' || typeof v === 'string');
const iso = (v) => typeof v === 'string' && ISO.test(v);

const SHOW = {
  id, t: text(300), s: (v) => ['watching', 'done', 'queue', 'dropped'].includes(v),
  season: num, ep: num, epsWatched: num, cy: num, cm: num,
  lastWatched: day, start: day, queued: day,
  dormant: flag, custom: flag, __deleted: flag, updatedAt: iso
};
const ROW = { title: text(300), action: text(80), season: num, ep: num, src: text(40) };
const TMDB = {
  tmdbId: orNull((v) => Number.isInteger(v) && v > 0),
  poster: orNull((v) => typeof v === 'string' && /^\/[\w.-]+$/.test(v)),
  matchedName: text(300)
};

// Copy of `obj` without the fields whose rule says no. Fields with no rule are kept.
const keep = (obj, rules) => Object.fromEntries(
  Object.entries(obj).filter(([k, v]) => !Object.hasOwn(rules, k) || rules[k](v)));

function cleanTmdb(tmdb) {
  const out = keep(tmdb, TMDB);
  if ('epCounts' in out) {
    if (isObj(out.epCounts)) out.epCounts = Object.fromEntries(Object.entries(out.epCounts).filter(([k, v]) => ID.test(k) && num(v)));
    else if (out.epCounts !== null) delete out.epCounts;
  }
  if ('meta' in out && out.meta !== null && !isObj(out.meta)) delete out.meta;
  return out;
}

function cleanShow(show) {
  const out = keep(show, SHOW);
  if ('tmdb' in out && out.tmdb !== null) {
    if (isObj(out.tmdb)) out.tmdb = cleanTmdb(out.tmdb);
    else delete out.tmdb;
  }
  return out;
}

const cleanShows = (map) => Object.fromEntries(
  Object.entries(isObj(map) ? map : {}).filter(([k, v]) => ID.test(k) && isObj(v)).map(([k, v]) => [k, cleanShow(v)]));
const list = (v) => (Array.isArray(v) ? v : []);

export function cleanDoc(doc) {
  const out = { ...doc };
  if ('overrides' in out) out.overrides = cleanShows(out.overrides);
  if ('customShows' in out) out.customShows = cleanShows(out.customShows);
  if ('history' in out) out.history = list(out.history).filter((h) => isObj(h) && id(h.id) && iso(h.at)).map((h) => keep(h, ROW));
  // A release key is "id:season:ep"; the first July entries are bare show ids (numbers).
  if ('dismissed' in out) out.dismissed = list(out.dismissed).filter((k) => (typeof k === 'string' || typeof k === 'number') && /^\d+(:\d+:\d+)?$/.test(String(k)));
  if ('historyRemoved' in out) out.historyRemoved = list(out.historyRemoved).filter((k) => typeof k === 'string' && /^\d+@/.test(k) && iso(k.slice(k.indexOf('@') + 1)));
  return out;
}
