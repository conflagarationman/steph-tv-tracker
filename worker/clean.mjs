// Checks the values a device sends before they are merged and stored. Every page that shows
// progress.json (the tracker, Wrapped, the hub) reads what is stored here, so a value that isn't
// what the field is for ("epsWatched": "<img ...>") must never get in.
//
// Biased toward keeping her data, like merge.mjs. A bad value is replaced by the stored one for that
// same field, or dropped if there is none; the show it sits in always stays. A field this file has
// never heard of passes through untouched, so a newer page can add fields without the Worker eating
// them. An entry goes only when it can't be used at all (no usable show id, a show she added with no
// title anywhere, or a history row with no time). Every version of progress.json committed up to
// 2026-12-23 (926 of them) comes through this unchanged.
//
// Pure: no I/O, no clock, and the inputs are not modified.

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const ID = /^(0|[1-9]\d{0,14})$/;   // as Number prints it: "003" would be a second record for show 3
// A date that exists. Date.parse alone turns February 30 into March 2.
const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function real(v) {
  const y = +v.slice(0, 4), m = +v.slice(5, 7), d = +v.slice(8, 10);
  if (!(d >= 1 && d <= DAYS[m - 1]) || (m === 2 && d === 29 && (y % 4 || (!(y % 100) && y % 400)))) return false;
  return Number.isFinite(Date.parse(v));
}

const orNull = (ok) => (v) => v === null || ok(v);
const count = (max) => orNull((v) => Number.isInteger(v) && v >= 0 && v <= max);
const day = orNull((v) => isStr(v) && /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(v) && real(v));
const iso = (v) => isStr(v) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(v) && real(v);
const text = (max) => orNull((v) => isStr(v) && v.length <= max);
const flag = (v) => typeof v === 'boolean';
const id = (v) => Number.isSafeInteger(v) && v >= 0;
// Log labels and streaming names are looked up by name on the page; ones every object already has
// ("constructor") would find something that isn't a label.
const label = (max) => orNull((v) => text(max)(v) && !(v in {}) && !(v.toLowerCase() in {}));
const episode = orNull((v) => isObj(v) && count(9999)(v.season ?? null) && count(1e5)(v.ep ?? null) && day(v.airDate ?? null));

const SHOW = {
  id, t: (v) => isStr(v) && v.length > 0 && v.length <= 300, s: (v) => ['watching', 'done', 'queue', 'dropped'].includes(v),
  season: count(9999), ep: count(1e5), epsWatched: count(1e6), cy: count(9999), cm: count(11),
  lastWatched: day, start: day, queued: day,
  dormant: flag, custom: flag, __deleted: flag, updatedAt: iso, tmdb: orNull(isObj)
};
const ROW = { title: text(300), action: label(80), season: count(9999), ep: count(1e5), src: text(40) };
const TMDB = {
  tmdbId: orNull((v) => Number.isInteger(v) && v > 0),
  poster: orNull((v) => isStr(v) && /^\/[\w.-]+$/.test(v)),
  matchedName: text(300),
  epCounts: orNull((v) => isObj(v) && Object.entries(v).every(([k, n]) => ID.test(k) && count(1e5)(n))),
  meta: orNull(isObj)
};
const META = { status: text(80), lastAired: episode, nextAir: episode, watch: orNull(isObj) };
const WATCH = { on: orNull((v) => Array.isArray(v) && v.every((n) => n !== null && label(120)(n))), link: orNull((v) => isStr(v) && /^https:\/\//.test(v)) };

// Copy of `obj` where a field that breaks its rule takes the stored value `was` has for it, if that
// one is good, and is left out otherwise. Without this, a bad value on a newer record would win the
// merge as a missing one and wipe, say, a lifetime episode count. Never for updatedAt: a record that
// borrowed the stored time would tie with the stored one and beat it. Without a time it loses.
// A good record, which is nearly all of them, is returned as it is: a full history has 2,000 rows.
function keep(obj, rules, was) {
  let good = true;
  for (const k in rules) if (Object.hasOwn(obj, k) && !rules[k](obj[k])) { good = false; break; }
  if (good) return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!Object.hasOwn(rules, k) || rules[k](v)) out[k] = v;
    else if (k !== 'updatedAt' && isObj(was) && Object.hasOwn(was, k) && rules[k](was[k])) out[k] = was[k];
  }
  return out;
}

function cleanShow(show, was) {
  const out = { ...keep(show, SHOW, was) };
  if (!isObj(out.tmdb)) return out;
  const before = isObj(was) && isObj(was.tmdb) ? was.tmdb : {};
  out.tmdb = { ...keep(out.tmdb, TMDB, before) };
  if (!isObj(out.tmdb.meta)) return out;
  out.tmdb.meta = { ...keep(out.tmdb.meta, META, before.meta) };
  if (isObj(out.tmdb.meta.watch)) out.tmdb.meta.watch = keep(out.tmdb.meta.watch, WATCH, isObj(before.meta) ? before.meta.watch : null);
  return out;
}

const cleanShows = (map, was) => Object.fromEntries(Object.entries(isObj(map) ? map : {})
  // A removal mark that isn't true or false can't be read either way, so that record is not used.
  .filter(([k, v]) => ID.test(k) && isObj(v) && (!Object.hasOwn(v, '__deleted') || flag(v.__deleted))).map(([k, v]) => {
    const show = cleanShow(v, isObj(was) ? was[k] : null);
    if (Object.hasOwn(show, 'id') && show.id !== Number(k)) show.id = Number(k);   // never another show's
    return [k, show];
  }));
const list = (v) => (Array.isArray(v) ? v : []);

// `stored` is the copy the document is about to be merged into.
export function cleanDoc(doc, stored = {}) {
  const out = { ...doc };
  if ('overrides' in out) out.overrides = cleanShows(out.overrides, stored.overrides);
  if ('customShows' in out) {
    out.customShows = cleanShows(out.customShows, stored.customShows);
    for (const [k, v] of Object.entries(out.customShows)) {
      if (v.__deleted) continue;
      if (!v.t) delete out.customShows[k];              // no title here or in the store: nothing to show
      else v.id = Number(k);                            // stored under its own id, so a lost one is the key
    }
  }
  if ('history' in out) out.history = list(out.history).filter((h) => isObj(h) && (typeof h.id === 'number' || isStr(h.id)) && ID.test(h.id) && iso(h.at))
    .map((h) => keep(typeof h.id === 'number' ? h : { ...h, id: Number(h.id) }, ROW));   // the page compares ids as numbers
  // A release key is "id:season:ep"; the first July entries are bare show ids (numbers).
  if ('dismissed' in out) out.dismissed = list(out.dismissed).filter((k) => (isStr(k) || typeof k === 'number') && /^\d+(:\d+:\d+)?$/.test(String(k)));
  if ('historyRemoved' in out) out.historyRemoved = list(out.historyRemoved).filter((k) => isStr(k) && /^\d+@/.test(k) && iso(k.slice(k.indexOf('@') + 1)));
  return out;
}
