import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { merge, pruneTombstones } from './worker/merge.mjs';

// What the page does with synced data before drawing it, with a full phone, and on a device that
// is locked. Runs the page's own code; no browser, no network. The same things in a real browser:
// scripts/safety.browser.mjs.
const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const between = (a, b) => html.slice(html.indexOf(a), html.indexOf(b));
const T1 = '2026-12-01T10:00:00.000Z', T2 = '2026-12-02T10:00:00.000Z';
const BAD = '<img src=x onerror=alert(1)>';

function run(source, ctx) {
  const c = vm.createContext({ console: { warn() {} }, ...ctx });
  vm.runInContext(source, c);
  return c;
}

const drawing = (progress, SH) => run(between('function loadCustomShows', '// A show she adds herself') + between('const NUMBER_FIELDS', 'function todayStr'),
  { progress, overrides: progress.overrides, SH, isLive: x => x && !x.__deleted, withHold: g => g }).liveShows();

test('synced fields the page writes as numbers are numbers, and good records are left alone', () => {
  const base = [{ id: 3, t: 'Bluey', s: 'watching', season: 1, ep: 1, epsWatched: 10, cy: null, cm: null }, { id: 4, t: 'Dark', s: 'done', season: 3, ep: 8, epsWatched: 26, cy: 2025, cm: 4 }];
  const [bad, good] = drawing({ customShows: {}, overrides: { 3: { id: BAD, season: BAD, ep: '7', epsWatched: BAD, cy: BAD, cm: BAD } } }, base);
  assert.deepEqual({ ...bad }, { id: 3, t: 'Bluey', s: 'watching', season: null, ep: 7, epsWatched: null, cy: null, cm: null });
  assert.equal(good, base[1], 'the same object, not a copy');
});

test('a show whose id is not a number is left out: the id is written into its buttons', () => {
  const shows = drawing({ overrides: {}, customShows: { a: { id: BAD, t: 'X' }, 1784868196939: { id: 1784868196939, t: 'Real' }, 5: { id: 5, t: 'Gone', __deleted: true } } }, []);
  assert.deepEqual([...shows].map(g => g.t), ['Real']);
});

const store = (size) => {
  const data = {}, used = () => Object.values(data).join('').length;
  return {
    data, getItem: k => data[k] ?? null, removeItem: k => { delete data[k]; },
    setItem(k, v) { if (used() - (data[k] || '').length + v.length > size) throw new Error('QuotaExceededError'); data[k] = v; }
  };
};
const saving = (localStorage) => run(between('let lastLocalEdit=', 'function saveProgress'), { localStorage, PROGRESS_KEY: 'tvtracker-progress', progress: { overrides: { 3: { ep: 9 } } } });

test('a full device drops cached episode titles rather than her progress', () => {
  const ls = store(200);
  ls.data['tvtracker-ep-titles'] = 'x'.repeat(190);
  saving(ls).storeProgress();
  assert.equal(JSON.parse(ls.data['tvtracker-progress']).overrides[3].ep, 9);
  assert.equal('tvtracker-ep-titles' in ls.data, false);
});

test('titles are kept when there is room, and a device with no room at all does not crash', () => {
  const ls = store(500);
  ls.data['tvtracker-ep-titles'] = 'x'.repeat(100);
  saving(ls).storeProgress();
  assert.equal(ls.data['tvtracker-ep-titles'].length, 100);
  saving(store(5)).storeProgress();
});

// A locked device: no POST, only a read of the stored copy.
async function locked(local, stored, { edited = 0, fail = false, fromStore = false } = {}) {
  const localStorage = store(1e6);
  if (fromStore) localStorage.setItem('tv_view_copy', '1');
  const out = { adopted: null, state: null };
  const ctx = run(between("const VIEW_COPY_KEY='tv_view_copy';", 'async function pushSync'), {
    SYNC: { url: '/progress', key: 'k' }, progress: local, lastLocalEdit: edited, localStorage,
    adoptProgress: d => { out.adopted = d; }, setSyncState: s => { out.state = s; },
    fetch: async () => { if (fail) throw new Error('offline'); return { ok: true, json: async () => stored }; }
  });
  await ctx.pullOnly();
  return out;
}
const doc = (overrides, customShows = {}) => ({ overrides, customShows, history: [], historyRemoved: [] });

test('locked: a change that never saved is still called out after a reload, and is not overwritten', async () => {
  for (const local of [doc({ 3: { ep: 9, updatedAt: T2 } }), doc({ 3: { ep: 8, updatedAt: T1 }, 4: { ep: 1, updatedAt: T1 } }), doc({ 3: { ep: 8, updatedAt: T1 } }, { 77: { id: 77, updatedAt: T1 } }), doc({ 3: { __deleted: true, updatedAt: T2 } }), doc({}, { 78: { id: 78, t: 'No time on it' } })]) {
    const out = await locked(local, doc({ 3: { ep: 8, updatedAt: T1 } }));
    assert.deepEqual(out, { adopted: null, state: 'viewonly' }, JSON.stringify(local));
  }
});

test('locked: with nothing unsaved it shows the stored copy and no warning', async () => {
  const stored = doc({ 3: { ep: 9, updatedAt: T2 } });
  for (const local of [doc({}), doc({ 3: { ep: 8, updatedAt: T1 } }), doc({ 3: { ep: 9, updatedAt: T2 } }), doc({ 3: { ep: 9, updatedAt: T2 }, 5: { __deleted: true, updatedAt: T1 } })]) {
    const out = await locked(local, stored);
    assert.deepEqual(out, { adopted: stored, state: '' }, JSON.stringify(local));
  }
});

test('locked: a tap in this visit always counts as unsaved, also when the read fails', async () => {
  const same = doc({ 3: { ep: 9, updatedAt: T2 } });
  assert.deepEqual(await locked(same, same, { edited: 1 }), { adopted: null, state: 'viewonly' });
  assert.deepEqual(await locked(same, same, { edited: 1, fail: true }), { adopted: null, state: 'viewonly' });
  assert.deepEqual(await locked(same, same, { fail: true }), { adopted: null, state: 'offline' });
});

test('locked: a copy that came from the store follows it, even back in time after a restore by hand', async () => {
  const stored = doc({ 3: { ep: 8, updatedAt: T1 } });
  assert.deepEqual(await locked(doc({ 3: { ep: 9, updatedAt: T2 } }), stored, { fromStore: true }), { adopted: stored, state: '' });
});

test('locked: showing the stored copy never loses a show change the merge would have kept', async () => {
  // Whatever hasUnsaved calls "nothing to save" must merge to exactly the stored shows.
  const stamps = [T1, T2], make = (i) => (i === 0 ? null : { ...(i > 2 ? { __deleted: true } : { ep: i }), updatedAt: stamps[(i - 1) % 2] });
  for (let a = 0; a < 5; a++) for (let b = 0; b < 5; b++) {
    const local = doc(make(a) ? { 3: make(a) } : {}), stored = doc(make(b) ? { 3: make(b) } : {});
    const out = await locked(local, stored);
    if (!out.adopted) continue;
    const live = (d) => Object.entries(d.overrides).filter(([, v]) => !v.__deleted);
    const now = Date.parse(T2);
    // Two different changes to one show in the same millisecond can't happen, so skip those pairs.
    if (a === b || make(a)?.updatedAt !== make(b)?.updatedAt) assert.deepEqual(live(pruneTombstones(merge(local, stored), now)), live(stored), `${a} ${b}`);
  }
});
