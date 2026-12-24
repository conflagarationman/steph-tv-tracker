// Browser check for the 2026-12 safety and speed fixes, in headless Chromium at phone size. The Worker
// is stubbed, the site is served from this folder under its real addresses, and every other request is
// aborted, so nothing reaches the live site.
//   PLAYWRIGHT_MODULE=... node scripts/safety.browser.mjs [--shot dir]
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/json" };
const shot = process.argv.includes("--shot") ? process.argv[process.argv.indexOf("--shot") + 1] : null;
const PIXEL = await readFile(join(ROOT, "icon-192.png"));
const REAL = "https://family-holocron.pages.dev/steph-tv-tracker/", COPY = "https://conflagarationman.github.io/steph-tv-tracker/";
let pass = 0, fail = 0;
const test = async (name, fn) => { try { await fn(); pass++; console.log("PASS  " + name); } catch (e) { fail++; console.log(`FAIL  ${name}\n        ${String(e.message).split("\n")[0]}`); } };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m || "not equal"}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`); };
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const T1 = "2026-12-20T02:00:00.000Z", T2 = "2026-12-21T02:00:00.000Z";
const EMPTY = { version: 1, updatedAt: T1, overrides: {}, customShows: {}, history: [], dismissed: [], historyRemoved: [] };

async function open(site, { stored = EMPTY, ls = {}, query = "", unlocked = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce", timezoneId: "America/New_York" });
  const page = await ctx.newPage(), errors = [], posts = [], images = [], asked = [];
  page.on("pageerror", e => errors.push(e.message));
  await ctx.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url());
    if (req.url().startsWith(site)) {
      const path = normalize(decodeURIComponent(url.pathname.slice(new URL(site).pathname.length))).replace(/^([/\\.])+/, "") || "index.html";
      try { return await route.fulfill({ body: await readFile(join(ROOT, path)), contentType: TYPES[extname(path)] || "application/octet-stream" }); } catch { return route.fulfill({ status: 404 }); }
    }
    if (/workers\.dev$/.test(url.hostname)) {
      const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (url.pathname === "/tmdb-episodes") {
        asked.push(url.searchParams.get("seasons"));
        return route.fulfill({ status: 200, headers, json: Object.fromEntries(url.searchParams.get("seasons").split(",").map(n => [n, Array.from({ length: 60 }, (_, i) => ({ ep: i + 1, name: `Fresh ${n}x${i + 1}` }))])) });
      }
      if (url.pathname === "/auth/me") return route.fulfill({ status: 200, headers, json: { sites: ["steph"] } });
      if (req.method() === "POST") { posts.push(req.postDataJSON()); return route.fulfill({ status: 200, headers, json: req.postDataJSON() }); }
      return route.fulfill({ status: 200, headers, json: stored });
    }
    if (url.hostname === "image.tmdb.org" && url.pathname !== "/") { images.push(url.pathname); return route.fulfill({ body: PIXEL, contentType: "image/png" }); }
    return route.abort();
  });
  const seed = { "tvtracker-theme": "dark", ...(unlocked ? { fh_session: "test", fh_sites: '["steph"]' } : {}), ...ls };
  await ctx.addInitScript(o => { for (const k in o) if (localStorage.getItem(k) == null) localStorage.setItem(k, o[k]); }, seed);
  const visit = async p => { await p.goto(site + query, { waitUntil: "commit" }); await p.waitForSelector("html[data-ready]"); await p.waitForTimeout(500); return p; };
  const load = () => visit(page), second = async () => { const p = await ctx.newPage(); p.on("pageerror", e => errors.push(e.message)); return visit(p); };
  await load();
  return { page, errors, posts, images, asked, ctx, load, second };
}
const saved = p => p.evaluate(() => localStorage.getItem("tvtracker-progress"));
const status = p => p.locator("#sync-status").textContent();

for (const query of ["", "?look=classic"]) await test(`markup in synced values never runs, ${query || "tonight"}`, async () => {
  const bad = "<img src=x onerror=window.ran=1>", js = "javascript:window.ran=1";
  const fields = { season: bad, ep: bad, epsWatched: bad, cy: bad, cm: bad, lastWatched: bad, start: bad, queued: bad, updatedAt: T1 };
  const custom = (id, s) => ({ ...fields, id, t: bad, s, custom: true, season: 1, ep: 1, tmdb: { tmdbId: 5, poster: '/x.jpg" onerror="window.ran=1', epCounts: { 1: 9 }, meta: { status: bad, watch: { on: [bad], link: js }, lastAired: { season: 2, ep: "1'onmouseover='window.ran=1' x='", airDate: bad } } } });
  const stored = { ...EMPTY, overrides: { 3: { ...fields, id: bad }, 4: { ...fields, s: "done" }, 5: { ...fields, s: "done", season: 1, ep: 1 }, 6: { ...fields, s: "queue" } },
    customShows: { 901: custom(901, "watching"), 902: custom(902, "done"), 903: { ...custom(903, "watching"), id: `1);window.ran=1;(` } },
    history: [{ id: 3, title: bad, action: bad, season: bad, ep: bad, at: T1, src: bad }, { id: 3, title: "x", action: "watched", season: bad, ep: bad, at: T2 }, { id: 3, title: "x", action: "__proto__", at: "2026-12-22T02:00:00.000Z" }], dismissed: [bad, "1');window.ran=1;('"] };
  const { page, errors, ctx } = await open(REAL, { stored, query });
  await page.evaluate(() => { for (const k of ["cu", "wh", "ar", "yl", "vs"]) tog(k); });
  if (!query) await page.click("#all-toggle");
  for (const f of ["active", "onhold", "queue", "done", "dropped", "all"]) await page.evaluate(f => setStatusFilter(f), f);
  await page.waitForTimeout(300);
  eq(await page.evaluate(() => [window.ran ?? null, document.querySelectorAll('[href^="javascript"], img[src="x"], img[src$="/x"], [onmouseover]').length]), [null, 0]);
  eq(errors, [], "the page broke, so what is on screen may be from before");
  eq(await page.evaluate(() => [901, 902, 903].map(id => liveShows().some(g => g.id === id))), [true, true, false]);
  eq(await page.evaluate(() => [901, 902].map(id => !!document.querySelector(`.card[data-show="${id}"]`))), [true, true], "the shows with markup were not drawn");
  await ctx.close();
});

for (const query of ["", "?look=classic"]) await test(`the github.io copy: taps save nothing and point to the real page, ${query || "tonight"}`, async () => {
  const { page, errors, posts, ctx } = await open(COPY, { query });
  eq([await page.locator("#real-site").isVisible(), await page.locator("#real-site a").getAttribute("href")], [true, REAL]);
  if (shot) await page.screenshot({ path: join(shot, `copy${query ? "-classic" : ""}.png`) });
  const before = await saved(page);
  await page.locator(query ? "#now .action-btn.primary" : "#tn-big").first().click();
  eq([await page.locator("#real-site-dialog").isVisible(), await page.locator("#real-site-dialog a").getAttribute("href")], [true, REAL]);
  if (shot) await page.screenshot({ path: join(shot, `copy-tap${query ? "-classic" : ""}.png`) });
  await page.locator("#real-site-dialog button").click();
  await page.evaluate(() => openAddDialog());
  eq([await page.locator("#real-site-dialog").isVisible(), await page.locator("#add-dialog").isVisible()], [true, false]);
  await page.locator("#real-site-dialog button").click();
  eq(await saved(page), before, "something was saved on the copy");
  eq(await page.locator("#undo-bar").isVisible(), false, "an undo bar for something that didn't happen");
  await page.waitForTimeout(1800);
  eq([posts.length, errors], [0, []]);
  await ctx.close();
});

await test("the github.io copy keeps up with her record, unless it holds a change that never saved", async () => {
  const stored = { ...EMPTY, overrides: { 3: { season: 2, ep: 7, updatedAt: T2 } } };
  const behind = await open(COPY, { stored, ls: { "tvtracker-progress": JSON.stringify({ ...EMPTY, overrides: { 3: { season: 2, ep: 1, updatedAt: T1 } } }) } });
  eq([JSON.parse(await saved(behind.page)).overrides[3].ep, await status(behind.page)], [7, ""]);
  await behind.ctx.close();
  const stuck = await open(COPY, { stored, ls: { "tvtracker-progress": JSON.stringify({ ...EMPTY, overrides: { 4: { season: 1, ep: 1, updatedAt: T1 } } }) } });
  eq([Object.keys(JSON.parse(await saved(stuck.page)).overrides), await status(stuck.page)], [["4"], "Changes made on this copy were not saved"]);
  await stuck.ctx.close();
});

await test("a locked device on the real page still says a tap isn't backed up after a reload", async () => {
  const { page, errors, posts, ctx, load } = await open(REAL);
  eq([await page.locator("#real-site").isVisible(), await status(page)], [false, ""]);
  await page.click("#tn-big"); await page.waitForTimeout(1800);
  const warning = "View only: changes stay on this device until it is unlocked";
  eq(await status(page), warning, "after the tap");
  const kept = JSON.parse(await saved(page)).history.length;
  await load();
  eq([await status(page), JSON.parse(await saved(page)).history.length, posts.length], [warning, kept, 0], "after the reload");
  if (shot) await page.screenshot({ path: join(shot, "locked-after-reload.png") });
  eq(errors, []); await ctx.close();
});

await test("two open tabs on one device: a tap in one is not lost when the other unlocks", async () => {
  const { page, errors, posts, ctx, second } = await open(REAL);
  const other = await second();
  await page.click("#tn-big"); await page.waitForTimeout(400);
  const tapped = JSON.parse(await saved(page)).history;
  eq(await other.evaluate(() => progress.history.length), 1, "the other tab didn't notice");
  await other.evaluate(() => { localStorage.setItem("fh_session", "test"); localStorage.setItem("fh_sites", '["steph"]'); return pushSync(); });
  await other.waitForTimeout(300);
  eq([posts.at(-1).history, JSON.parse(await saved(page)).history], [tapped, tapped]);
  eq(errors, []); await ctx.close();
});

await test("two locked tabs taking turns: every tap is kept, and both show them", async () => {
  const { page, errors, ctx, second } = await open(REAL);
  const other = await second();
  for (const p of [page, other, page]) { await p.click("#tn-big"); await p.waitForTimeout(600); }
  eq([JSON.parse(await saved(page)).history.length, ...await Promise.all([page, other].map(p => p.evaluate(() => progress.history.length)))], [3, 3, 3]);
  eq(errors, []); await ctx.close();
});

await test("a tab that slept through another tab's taps catches up as it wakes, before she can tap an old episode", async () => {
  const { page, errors, ctx, second } = await open(REAL);
  const other = await second();
  const shown = p => p.evaluate(() => JSON.stringify(liveShows().filter(g => isLive(overrides[g.id])).map(g => [g.id, g.season, g.ep])));
  await other.evaluate(() => { window.joinOtherTab = (real => () => window.asleep ? false : real())(joinOtherTab); window.asleep = true; });
  await page.click("#tn-big"); await page.waitForTimeout(1800);
  eq(await shown(other), "[]", "the test's sleeping tab was awake");
  await other.evaluate(() => { window.asleep = false; document.dispatchEvent(new Event("visibilitychange")); });
  eq(await shown(other), await shown(page));
  await other.waitForTimeout(1900);
  eq(await status(other), "View only: changes stay on this device until it is unlocked");
  eq(errors, []); await ctx.close();
});

await test("an unlocked device saves exactly as before", async () => {
  const { page, errors, posts, ctx } = await open(REAL, { unlocked: true });
  const first = posts.length;
  await page.click("#tn-big"); await page.waitForTimeout(1800);
  eq([posts.length, posts.at(-1).history.length, await status(page), await page.locator("#real-site").isVisible()], [first + 1, 1, "✓ Backed up", false]);
  eq(errors, []); await ctx.close();
});

await test("episode titles: a season that has grown since it was cached is fetched again, the others are not", async () => {
  const id = await (async () => { const { page, ctx } = await open(REAL); const v = await page.evaluate(() => liveShows().find(g => g.season && g.ep && getTmdbId(g.id) && Object.keys(EPISODE_COUNTS[g.id] || {}).length >= 3).id); await ctx.close(); return v; })();
  const counts = JSON.parse(await readFile(join(ROOT, "episode-counts.json"), "utf8"))[id], seasons = Object.keys(counts), newest = seasons.at(-1);
  const cached = Object.fromEntries(seasons.map(n => [n, Array.from({ length: counts[n] - (n === newest ? 1 : 0) }, (_, i) => ({ ep: i + 1, name: `Old ${n}x${i + 1}` }))]));
  const { page, errors, asked, ctx } = await open(REAL, { ls: { "tvtracker-ep-titles": JSON.stringify({ [id]: cached }) } });
  await page.evaluate(i => openEpisodes(i), id); await page.waitForTimeout(300);
  const text = await page.locator("#episodes-body").textContent();
  eq([asked, text.includes(`Fresh ${newest}x1`), text.includes(`Old ${newest}x1`), text.includes(`Old ${seasons[0]}x1`)], [[newest], true, false, true]);
  eq(errors, []); await ctx.close();
});

await test("the poster she sees and the next one load first; the rest are left for later", async () => {
  const { page, errors, images, ctx } = await open(REAL);
  const how = await page.evaluate(() => [...document.querySelectorAll("#tn-deck img")].map(i => [i.getAttribute("fetchpriority"), i.getAttribute("loading")].join()));
  eq(how, ["high,", "high,", ...Array(6).fill("low,lazy")]);
  const first = await page.evaluate(() => [...document.querySelectorAll("#tn-deck img")].slice(0, 2).map(i => new URL(i.src).pathname));
  eq(images.filter(p => p.includes("/w342/")).slice(0, 2).sort(), first.sort(), "the first two asked for");
  eq(errors, []); await ctx.close();
});

await browser.close();
console.log(`\n${pass}/${pass + fail} passing`);
process.exit(fail ? 1 : 0);
