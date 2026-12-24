import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Run the page's save and sync code with a manual debounce and a stub Worker.
const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const source = html.slice(html.indexOf('let lastLocalEdit='), html.indexOf('function loadCustomShows')) +
  html.slice(html.indexOf('let syncTimer='), html.indexOf("window.addEventListener('focus'"));
const settle = () => new Promise(resolve => setImmediate(resolve));

function tracker() {
  const requests = [], status = {}, listeners = {};
  let timer;
  const document = {
    visibilityState: 'visible',
    getElementById: () => status,
    addEventListener(name, fn) { listeners[name] = fn; }
  };
  const ctx = {
    document, window: document, console: { warn() {} },
    SYNC: { url: '/progress', key: 'test' }, VIEW_ONLY_SITE: false,
    FamilyAuth: { canWrite: () => true, headers: h => ({ ...h, 'X-Session': 'test-session' }) },
    progress: {}, overrides: {}, emptyProgress: () => ({}),
    HISTORY_CAP: 2000, PROGRESS_KEY: 'progress', localStorage: { setItem() {}, removeItem() {} },
    hydrateCustomTmdbData() {}, renderKeepingPosition() {}, refreshIfStale() {},
    Date: { now: () => 1000 }, // Two taps can land in the same millisecond.
    setTimeout(fn) { timer = fn; return fn; },
    clearTimeout(id) { if (id === timer) timer = null; },
    fetch(url, options) {
      return new Promise((resolve, reject) => requests.push({
        ...options, reject,
        respond(status = 200) { resolve({ status, ok: status === 200, json: () => JSON.parse(options.body) }); }
      }));
    }
  };
  vm.runInNewContext(source, ctx);
  return {
    requests, status,
    edit(ep) { ctx.overrides.ep = ep; ctx.saveProgress(); },
    fireTimer() { const fn = timer; timer = null; fn(); },
    visibility(state) { document.visibilityState = state; listeners.visibilitychange(); }
  };
}

test('switching apps flushes the pending edit with the authenticated POST headers', async () => {
  const app = tracker();
  app.edit(1);
  app.visibility('hidden');
  const [req] = app.requests;
  assert.equal(req.method, 'POST');
  assert.equal(req.keepalive, true);
  assert.deepEqual({ ...req.headers }, {
    'Content-Type': 'application/json', 'X-Sync-Key': 'test', 'X-Session': 'test-session'
  });
  req.respond();
  await settle();
  app.visibility('visible');
  assert.equal(app.requests.length, 1);
});

test('failed background saves retry on return even in a fresh tab, until acknowledged', async () => {
  const app = tracker();
  app.edit(2);
  app.visibility('hidden');
  app.requests[0].respond(503);
  await settle();
  app.visibility('visible');
  assert.equal(app.requests.length, 2);
  assert.equal(app.requests[1].body, app.requests[0].body);
  app.requests[1].respond();
  await settle();
  app.visibility('hidden');
  app.visibility('visible');
  assert.equal(app.requests.length, 2);
});

test('returning before the background request fails still retries the edit', async () => {
  const app = tracker();
  app.edit(3);
  app.visibility('hidden');
  app.visibility('visible');
  app.requests[0].reject(new Error('offline'));
  await settle();
  app.fireTimer();
  assert.equal(app.requests[1].body, app.requests[0].body);
  app.requests[1].respond();
  await settle();
  assert.match(app.status.textContent, /Backed up/);
});

test('a stale response cannot overwrite or claim to back up a newer tap', async () => {
  const app = tracker();
  app.edit(1);
  app.fireTimer();
  app.edit(2);
  app.requests[0].respond();
  await settle();
  assert.doesNotMatch(app.status.textContent, /Backed up/);
  app.fireTimer();
  assert.equal(JSON.parse(app.requests[1].body).overrides.ep, 2);
  app.requests[1].respond();
  await settle();
  assert.match(app.status.textContent, /Backed up/);
  app.edit(3);
  assert.doesNotMatch(app.status.textContent, /Backed up/);
});
