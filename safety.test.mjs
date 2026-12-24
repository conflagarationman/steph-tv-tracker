import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { merge } from './worker/merge.mjs';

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

test('a show without a plain id or a title is left out: buttons and cards need them', () => {
  const BAD_TITLE = { not: 'text' };
  const shows = drawing({ overrides: {}, customShows: { a: { id: BAD, t: 'X' }, 1784868196939: { id: 1784868196939, t: 'Real' }, 5: { id: 5, t: 'Gone', __deleted: true }, 6: { id: 6 }, 7: { id: 7, t: BAD_TITLE } } }, []);
  assert.deepEqual([...shows].map(g => g.t), ['Real']);
});

const store = (size) => {
  const data = {}, used = () => Object.values(data).join('').length;
  return {
    data, getItem: k => data[k] ?? null, removeItem: k => { delete data[k]; },
    setItem(k, v) { if (used() - (data[k] || '').length + v.length > size) throw new Error('QuotaExceededError'); data[k] = v; }
  };
};
test('new-episode banner: only whole records from synced TMDB data, and the button is safe', () => {
  const at = (lastAired) => run(between('function releaseKey', 'function dismissReleases') + between('// Anything TMDB has aired', 'function renderNewReleases'),
    { SHOW_META: { 1: { lastAired } }, loadDismissed: () => [], liveShows: () => [] }).unwatchedReleases([{ id: 1, t: 'A', s: 'watching', season: 1, ep: 1 }]).length;
  assert.equal(at({ season: 2, ep: 1, airDate: '2026-12-01' }), 1);
  assert.equal(at({ season: 2, ep: "1'onclick='alert(1)", airDate: '2026-12-01' }), 0);
  assert.equal(at({ season: '9', ep: 1 }), 0);
  assert.match(html, /onclick="dismissReleases\(\$\{esc\(JSON\.stringify/);
});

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
});

const label = (ctx, s) => { ctx.setSyncState(s); return ctx.el.textContent; };
test('a device with no room at all never claims the change is safe on it', () => {
  const el = {};
  const ctx = (size) => run(between('let lastLocalEdit=', 'function saveProgress') + between('function setSyncState', '// The Worker returns the merged truth'),
    { localStorage: store(size), PROGRESS_KEY: 'p', progress: { overrides: {} }, SYNC: { url: 'x' }, VIEW_ONLY_SITE: false, el, document: { getElementById: () => el } });
  const full = ctx(5), roomy = ctx(500);
  full.storeProgress(); roomy.storeProgress();
  for (const s of ['offline', 'viewonly']) assert.equal(label(full, s), 'Not saved: this device is out of storage');
  assert.equal(label(full, 'saved'), '✓ Backed up', 'backed up is still true');
  assert.equal(label(roomy, 'offline'), 'Saved on this device, will back up when online');
});

// A locked device: no POST, only a read of the stored copy. `local` is what this tab holds, `onDisk`
// what is on the device when the read comes back (another tab may have written it).
const syncCode = between('const PROGRESS_KEY=', 'let progress=') + between('let lastLocalEdit=', '// The id is written into buttons') +
  between('const HISTORY_CAP=', '// Returns the entry') + between('const histKey=', 'function loadHistory') + between("const VIEW_COPY_KEY='tv_view_copy';", 'async function pushSync');
function tab(local, localStorage, more = {}) {
  const out = { adopted: null, state: null, drawn: 0 };
  const ctx = run(syncCode, {
    SYNC: { url: '/progress', key: 'k' }, progress: local, overrides: local.overrides, localStorage, SH: [1],
    window: { addEventListener(name, fn) { out[name] = fn; } }, FamilyAuth: { canWrite: () => false }, queueSync() {},
    hydrateCustomTmdbData() {}, renderKeepingPosition() { out.drawn++; },
    adoptProgress: d => { out.adopted = JSON.parse(JSON.stringify(d)); }, setSyncState: s => { out.state = s; }, ...more
  });
  return { ctx, out };
}
async function locked(local, stored, { pending = false, fail = false, fromStore = false, onDisk = local } = {}) {
  const localStorage = store(1e6);
  if (fromStore) localStorage.setItem('tv_view_copy', '1');
  if (onDisk) localStorage.setItem('tvtracker-progress', JSON.stringify(local));
  const { ctx, out } = tab(local, localStorage, { fetch: async () => { if (fail) throw new Error('offline'); return { ok: true, json: async () => stored }; } });
  if (pending) vm.runInContext('syncPending=true', ctx);
  if (onDisk !== local && onDisk) localStorage.setItem('tvtracker-progress', JSON.stringify(onDisk));   // another tab, after this one loaded
  await ctx.pullOnly();
  return { adopted: out.adopted, state: out.state };
}
const doc = (overrides, more = {}) => ({ overrides, customShows: {}, history: [], dismissed: [], historyRemoved: [], ...more });
const row = (id, at, more = {}) => ({ id, at, action: 'watched', ...more });
const kept = { adopted: null, state: 'viewonly' };

test('locked: a change that never saved is still called out after a reload, and is not overwritten', async () => {
  const stored = doc({ 3: { ep: 8, updatedAt: T1 } }, { history: [row(3, T1)] });
  for (const local of [
    doc({ 3: { ep: 9, updatedAt: T2 } }), doc({ 3: { ep: 8, updatedAt: T1 }, 4: { ep: 1, updatedAt: T1 } }), doc({ 3: { __deleted: true, updatedAt: T2 } }),
    doc({}, { customShows: { 77: { id: 77, updatedAt: T1 } } }), doc({}, { customShows: { 78: { id: 78, t: 'No time on it' } } }),
    doc({ 3: { ep: 8, updatedAt: T1 } }, { history: [row(3, T1), row(3, T2)] }), doc({ 3: { ep: 8, updatedAt: T1 } }, { historyRemoved: [`3@${T1}`] })
  ]) assert.deepEqual(await locked(local, stored), kept, JSON.stringify(local));
});

test('locked: with nothing unsaved it shows the stored copy and no warning', async () => {
  const stored = doc({ 3: { ep: 9, updatedAt: T2 } }, { history: [row(3, T2)], historyRemoved: [`4@${T1}`] });
  for (const local of [doc({}), doc({ 3: { ep: 8, updatedAt: T1 } }), doc({ 3: { ep: 9, updatedAt: T2 }, 5: { __deleted: true, updatedAt: T1 } }),
    doc({}, { history: [row(4, T1), row(3, T1, { src: 'jellyfin' })] })]) {
    assert.deepEqual(await locked(local, stored), { adopted: stored, state: '' }, JSON.stringify(local));
  }
});

test('locked: a dismissed banner is kept without counting as unsaved', async () => {
  const out = await locked(doc({}, { dismissed: ['1:2:3'] }), doc({}, { dismissed: ['4:5:6'] }));
  assert.deepEqual([out.adopted.dismissed, out.state], [['4:5:6', '1:2:3'], '']);
});

test('locked: a tap saved by another open tab is seen and not overwritten', async () => {
  const same = doc({ 3: { ep: 9, updatedAt: T1 } }), other = doc({ 3: { ep: 10, updatedAt: T2 } });
  assert.deepEqual(await locked(same, same, { onDisk: other }), kept);
  assert.deepEqual(await locked(same, same, { onDisk: other, pending: true }), kept);
  assert.deepEqual((await locked(same, same, { onDisk: { ...same, dismissed: ['1:2:3'] } })).adopted.dismissed, ['1:2:3']);
});

test('two tabs taking turns on a locked device, one of them asleep: every tap is kept', () => {
  const localStorage = store(1e6), start = JSON.stringify(doc({}));
  const a = tab(JSON.parse(start), localStorage), b = tab(JSON.parse(start), localStorage);
  const tap = ({ ctx }, id, ep, day) => {
    const at = `2026-12-${day}T10:00:00.000Z`;
    ctx.progress.history = [row(id, at), ...ctx.progress.history];
    ctx.overrides[id] = { ep, updatedAt: at };
    ctx.saveProgress();
  };
  // No storage events here: a phone doesn't deliver them to a tab in the background.
  tap(a, 3, 1, 10); tap(b, 4, 1, 11); tap(a, 3, 2, 12); tap(b, 3, 3, 13); tap(a, 5, 1, 14);
  const disk = JSON.parse(localStorage.getItem('tvtracker-progress'));
  assert.deepEqual(Object.fromEntries(Object.entries(disk.overrides).map(([id, v]) => [id, v.ep])), { 3: 3, 4: 1, 5: 1 });
  assert.deepEqual(disk.history.map((h) => h.id), [5, 3, 3, 4, 3]);
  // An undo in one tab is not brought back by the other one's copy.
  const undone = `5@2026-12-14T10:00:00.000Z`;
  b.out.storage({ key: 'tvtracker-progress' });
  assert.equal(b.out.drawn, 1);
  a.ctx.progress.historyRemoved = [undone]; a.ctx.progress.history = a.ctx.progress.history.filter((h) => h.id !== 5);
  a.ctx.overrides[5] = { __deleted: true, updatedAt: '2026-12-15T10:00:00.000Z' };
  a.ctx.saveProgress(); tap(b, 4, 2, 16);
  const last = JSON.parse(localStorage.getItem('tvtracker-progress'));
  assert.deepEqual([last.overrides[5].__deleted, last.history.map((h) => h.id)], [true, [4, 3, 3, 4, 3]]);
});

test('two copies on one device are joined by the same rules the Worker uses', () => {
  const { ctx } = tab(doc({}), store(1e6));
  const plain = (d) => { const { updatedAt, version, ...rest } = JSON.parse(JSON.stringify(d)); return { ...rest, dismissed: rest.dismissed.sort(), historyRemoved: rest.historyRemoved.sort() }; };
  const shows = [{}, { 3: { ep: 1, updatedAt: T1 } }, { 3: { ep: 2, updatedAt: T2 } }, { 3: { __deleted: true, updatedAt: '2026-12-01T12:00:00.000Z' } }];
  shows.push({ 3: { __deleted: true, updatedAt: T1 } });
  const logs = [{}, { history: [row(3, T1, { season: 1, ep: 1 })], dismissed: ['1:1:1'] }, { history: [row(3, T2, { season: 1, ep: 1, src: 'jellyfin' }), row(3, T1, { season: 1, ep: 1 })] }, { history: [row(3, T2, { season: 1, ep: 1, src: 'jellyfin' })] }, { historyRemoved: [`3@${T1}`] }];
  const all = shows.flatMap((o) => shows.flatMap((c) => logs.map((l) => doc(o, { customShows: c, ...l }))));
  for (const x of all) for (const y of all) assert.deepEqual(plain(ctx.joinCopies(x, y)), plain(merge(x, y)), JSON.stringify([x, y]));
});

test('an empty record in either copy can not stop a save', () => {
  const localStorage = store(1e6), { ctx } = tab(doc({ 3: null, 4: { ep: 1, updatedAt: T1 } }, { history: [null] }), localStorage);
  localStorage.setItem('tvtracker-progress', JSON.stringify(doc({ 3: { ep: 2, updatedAt: T1 }, 4: null })));
  ctx.saveProgress();
  assert.deepEqual(JSON.parse(localStorage.getItem('tvtracker-progress')).overrides, { 3: { ep: 2, updatedAt: T1 }, 4: { ep: 1, updatedAt: T1 } });
});

test('one tab alone: a save never reads its own copy back in', () => {
  const localStorage = store(1e6), only = tab(doc({}), localStorage);
  only.ctx.overrides[3] = { ep: 1, updatedAt: T2 }; only.ctx.saveProgress();
  const held = only.ctx.progress;
  only.ctx.overrides[3] = { ep: 0, updatedAt: T1 }; only.ctx.saveProgress();
  assert.equal(only.ctx.progress, held);
  assert.equal(JSON.parse(localStorage.getItem('tvtracker-progress')).overrides[3].ep, 0);
});

test('another tab writes while this one waits for an answer: the answer is not taken over it', async () => {
  const localStorage = store(1e6), first = doc({ 3: { ep: 1, updatedAt: T1 } }), other = doc({ 3: { ep: 1, updatedAt: T1 }, 4: { ep: 9, updatedAt: T2 } });
  localStorage.setItem('tvtracker-progress', JSON.stringify(first)); localStorage.setItem('tv_view_copy', '1');
  let asked = 0;
  const { ctx, out } = tab(JSON.parse(JSON.stringify(first)), localStorage, { fetch: async () => {
    if (++asked === 1) { localStorage.setItem('tvtracker-progress', JSON.stringify(other)); out.storage({ key: 'tvtracker-progress' }); return { ok: true, json: async () => first }; }
    return { ok: true, json: async () => other };
  } });
  await ctx.pullOnly();
  assert.deepEqual([asked, out.adopted.overrides[4].ep], [2, 9]);
});

test('streaming names that every object already has do not break a card', () => {
  const { canonicalService } = run(between('const RESELLER_RE', 'function serviceTier'), {});
  assert.deepEqual(['constructor', '__proto__', 'Tubi TV'].map(canonicalService), ['constructor', '__proto__', 'Tubi']);
});

test('locked: an answer overtaken by a later read is ignored', async () => {
  const answers = [], old = doc({ 3: { ep: 1, updatedAt: T1 } }), now = doc({ 3: { ep: 2, updatedAt: T2 } });
  const { ctx, out } = tab(doc({}), store(1e6), { fetch: () => new Promise((ok) => answers.push((d) => ok({ ok: true, json: async () => d }))) });
  const first = ctx.pullOnly(), second = ctx.pullOnly();
  answers[1](now); await second; answers[0](old); await first;
  assert.equal(out.adopted.overrides[3].ep, 2);
});

test('locked: with a full log, a missing recent row still counts and one that aged out does not', async () => {
  const at = (i) => new Date(Date.parse(T2) - i * 6e4).toISOString();
  const full = Array.from({ length: 2000 }, (_, i) => row(3, at(i)));
  const stored = doc({}, { history: full });
  assert.deepEqual(await locked(doc({}, { history: [row(4, at(0.5)), ...full] }), stored), kept);
  assert.equal((await locked(doc({}, { history: [...full, row(4, at(5000))] }), stored)).state, '');
});

test('locked: a pending tap always counts; once backed up it no longer does', async () => {
  const same = doc({ 3: { ep: 9, updatedAt: T2 } });
  assert.deepEqual(await locked(same, same, { pending: true }), kept);
  assert.deepEqual(await locked(same, same), { adopted: same, state: '' });
});

test('locked and offline: no promise to back up by itself', async () => {
  const same = doc({ 3: { ep: 9, updatedAt: T2 } });
  assert.deepEqual(await locked(same, same, { fail: true, pending: true }), kept);
  assert.deepEqual(await locked(same, same, { fail: true }), kept, 'after a reload it can not know, so it keeps the warning');
  assert.deepEqual(await locked(same, same, { fail: true, fromStore: true }), { adopted: null, state: 'noread' });
  assert.deepEqual(await locked(doc({}), same, { fail: true, onDisk: null }), { adopted: null, state: 'noread' }, 'a first visit has nothing to lose');
});

test('locked: a copy that came from the store follows it, even back in time after a restore by hand', async () => {
  const stored = doc({ 3: { ep: 8, updatedAt: T1 } });
  assert.deepEqual(await locked(doc({ 3: { ep: 9, updatedAt: T2 } }), stored, { fromStore: true }), { adopted: stored, state: '' });
});

test('locked: whenever it takes the stored copy, merging its own first would have changed nothing', async () => {
  // Every combination of one show, one custom show and two log rows, on the device and in the store.
  const shows = [null, { ep: 1, updatedAt: T1 }, { ep: 2, updatedAt: T2 }, { __deleted: true, updatedAt: T1 }, { __deleted: true, updatedAt: T2 }];
  const logs = [{}, { history: [row(3, T1)] }, { history: [row(3, T2), row(3, T1)] }, { historyRemoved: [`3@${T1}`] }, { history: [row(3, T2)], historyRemoved: [`3@${T1}`] }];
  const make = (o, c, l) => doc(shows[o] ? { 3: shows[o] } : {}, { customShows: shows[c] ? { 77: { id: 77, ...shows[c] } } : {}, ...logs[l] });
  const seen = (d) => { const live = (m) => Object.entries(m).filter(([, v]) => !v.__deleted); return [live(d.overrides), live(d.customShows), d.history]; };
  let took = 0, refused = 0;
  for (let a = 0; a < 125; a++) for (let b = 0; b < 125; b++) {
    const [i, j] = [a, b].map((n) => [n % 5, Math.floor(n / 5) % 5, Math.floor(n / 25)]);
    const mine = make(...i), stored = make(...j);
    const out = await locked(mine, stored);
    if (!out.adopted) { refused++; continue; }
    took++;
    assert.deepEqual(seen(merge(mine, stored)), seen(stored), JSON.stringify([mine, stored]));
  }
  assert.ok(took > 1000 && refused > 1000, `${took} taken, ${refused} kept`);
});
