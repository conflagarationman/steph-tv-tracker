// Checks the values a device sends before they are merged and stored. Every page that shows
// progress.json (the tracker, Wrapped, the hub) reads what is stored here, so a value that isn't
// what the field is for ("epsWatched": "<img ...>") must never get in.
//
// Biased toward keeping her data, like merge.mjs. A bad value is replaced by the stored one for that
// same field, or dropped if there is none; the show it sits in always stays. A field this file has
// never heard of passes through untouched, so a newer page can add fields without the Worker eating
// them. An entry goes only when it can't be used at all (no usable show id, or a history row with no
// time). Every version of progress.json ever committed up to 2026-12-23 (926 of them) comes through
// this unchanged.
//
// Pure: no I/O, no clock, and the inputs are not modified.

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const ID = /^\d{1,16}$/;
const real = (v) => Number.isFinite(Date.parse(v));   // a date that exists, not 2026-13-45

const orNull = (ok) => (v) => v === null || ok(v);
const count = (max) => orNull((v) => Number.isInteger(v) && v >= 0 && v <= max);
const day = orNull((v) => isStr(v) && /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(v) && real(v));
const iso = (v) => isStr(v) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(v) && real(v);
const text = (max) => orNull((v) => isStr(v) && v.length <= max);
const flag = (v) => typeof v === 'boolean';
const id = (v) => (typeof v === 'number' || isStr(v)) && ID.test(String(v));
const episode = orNull((v) => isObj(v) && count(1e4)(v.season ?? null) && count(1e5)(v.ep ?? null) && day(v.airDate ?? null));

const SHOW = {
  id, t: (v) => isStr(v) && v.length > 0 && v.length <= 300, s: (v) => ['watching', 'done', 'queue', 'dropped'].includes(v),
  season: count(1e4), ep: count(1e5), epsWatched: count(1e6), cy: count(9999), cm: count(11),
  lastWatched: day, start: day, queued: day,
  dormant: flag, custom: flag, __deleted: flag, updatedAt: iso, tmdb: orNull(isObj)
};
const ROW = { title: text(300), action: text(80), season: count(1e4), ep: count(1e5), src: text(40) };
const TMDB = {
  tmdbId: orNull((v) => Number.isInteger(v) && v > 0),
  poster: orNull((v) => isStr(v) && /^\/[\w.-]+$/.test(v)),
  matchedName: text(300),
  epCounts: orNull((v) => isObj(v) && Object.entries(v).every(([k, n]) => ID.test(k) && count(1e5)(n))),
  meta: orNull(isObj)
};
const META = { status: text(80), lastAired: episode, nextAir: episode, watch: orNull(isObj) };
const WATCH = { on: orNull((v) => Array.isArray(v) && v.every((n) => isStr(n) && n.length <= 120)), link: orNull((v) => isStr(v) && /^https:\/\//.test(v)) };

// Copy of `obj` where a field that breaks its rule takes the stored value `was` has for it, if that
// one is good, and is left out otherwise. Without this, a bad value on a newer record would win the
// merge as a missing one and wipe, say, a lifetime episode count.
function keep(obj, rules, was) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!Object.hasOwn(rules, k) || rules[k](v)) out[k] = v;
    else if (isObj(was) && Object.hasOwn(was, k) && rules[k](was[k])) out[k] = was[k];
  }
  return out;
}

function cleanShow(show, was) {
  const out = keep(show, SHOW, was);
  if (!isObj(out.tmdb)) return out;
  const before = isObj(was) && isObj(was.tmdb) ? was.tmdb : {};
  out.tmdb = keep(out.tmdb, TMDB, before);
  if (!isObj(out.tmdb.meta)) return out;
  out.tmdb.meta = keep(out.tmdb.meta, META, before.meta);
  if (isObj(out.tmdb.meta.watch)) out.tmdb.meta.watch = keep(out.tmdb.meta.watch, WATCH);
  return out;
}

const cleanShows = (map, was) => Object.fromEntries(Object.entries(isObj(map) ? map : {})
  .filter(([k, v]) => ID.test(k) && isObj(v)).map(([k, v]) => [k, cleanShow(v, isObj(was) ? was[k] : null)]));
const list = (v) => (Array.isArray(v) ? v : []);

// `stored` is the copy the document is about to be merged into.
export function cleanDoc(doc, stored = {}) {
  const out = { ...doc };
  if ('overrides' in out) out.overrides = cleanShows(out.overrides, stored.overrides);
  if ('customShows' in out) {
    out.customShows = cleanShows(out.customShows, stored.customShows);
    // Shows she added are stored under their own id, so a lost one is simply the key.
    for (const [k, v] of Object.entries(out.customShows)) if (!v.__deleted && String(v.id) !== k) v.id = Number(k);
  }
  if ('history' in out) out.history = list(out.history).filter((h) => isObj(h) && id(h.id) && iso(h.at)).map((h) => keep(h, ROW));
  // A release key is "id:season:ep"; the first July entries are bare show ids (numbers).
  if ('dismissed' in out) out.dismissed = list(out.dismissed).filter((k) => (isStr(k) || typeof k === 'number') && /^\d+(:\d+:\d+)?$/.test(String(k)));
  if ('historyRemoved' in out) out.historyRemoved = list(out.historyRemoved).filter((k) => isStr(k) && /^\d+@/.test(k) && iso(k.slice(k.indexOf('@') + 1)));
  return out;
}
