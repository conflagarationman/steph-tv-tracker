// Browser check for the Tonight look (tonight.js): headless Chromium at phone and desktop width, a made-up
// set of shows, the Worker stubbed and every other off-site request aborted. Nothing is written.
//   PLAYWRIGHT_MODULE=... node scripts/tonight.browser.mjs
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css" };
const server = http.createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^([/\\])+/, "");
  try { const body = await readFile(join(ROOT, path || "index.html")); res.writeHead(200, { "Content-Type": TYPES[extname(path)] || "application/octet-stream" }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;
let pass = 0, fail = 0;
const test = async (name, fn) => { try { await fn(); pass++; console.log("PASS  " + name); } catch (e) { fail++; console.log(`FAIL  ${name}\n        ${String(e.message).split("\n")[0]}`); } };
const eq = (a, b, m) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m || "not equal"}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`); };
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});

const show = (id, t, season, ep, lastWatched) => ({ id, t, s: "watching", season, ep, lastWatched, epsWatched: 5 });
const SHOWS = [show(1, "Middle", 2, 3, "2026-12-20"), show(2, "Finale", 1, 7, "2026-12-19"), show(3, "Weekly", 4, 2, "2026-12-18"),
  show(4, "Last Ever", 3, 5, "2026-12-17"), ...Array.from({ length: 8 }, (_, i) => show(10 + i, `Extra ${i}`, 1, 1, `2026-12-0${8 - i}`))];
const COUNTS = { 1: { 2: 10 }, 2: { 1: 8, 2: 6 }, 3: { 4: 3 }, 4: { 3: 6 } };
const aired = (season, ep, airDate) => ({ season, ep, airDate });
const META = { 1: { status: "Returning Series", lastAired: aired(2, 6, "2026-12-21") }, 2: { status: "Returning Series", lastAired: aired(2, 1, "2026-11-01") },
  3: { status: "Returning Series", lastAired: aired(4, 3, "2026-12-15"), nextAir: aired(4, 4, "2026-12-29") }, 4: { status: "Ended", lastAired: aired(3, 6, "2020-01-01") } };
for (let i = 0; i < 8; i++) { COUNTS[10 + i] = { 1: 5 }; META[10 + i] = { status: "Ended", lastAired: aired(1, 5, "2020-01-01") }; }

async function open(width, { hour = 14, query = "", reducedMotion = "reduce", shows = SHOWS, ls = {}, routes = null, stored = null, init = null, ready = "html[data-ready]" } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: width < 500, isMobile: width < 500, reducedMotion, timezoneId: "America/New_York" });
  const page = await ctx.newPage(), errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const json = o => r => r.fulfill({ json: o });
  await page.route("**/*", route => {
    const url = route.request().url();
    if (url.startsWith(BASE)) return route.continue();
    if (/workers\.dev/.test(url)) return route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify({ version: 1, updatedAt: null, overrides: {}, customShows: {}, history: [], ...stored }) });
    return route.abort();
  });
  await page.route("**/shows.json*", json(shows)); await page.route("**/episode-counts.json*", json(COUNTS));
  await page.route("**/show-meta.json*", json(META)); await page.route("**/upcoming.json*", json({})); await page.route("**/tmdb-map.json*", json({}));
  if (routes) await routes(page);
  await page.clock.setFixedTime(new Date(`2026-12-22T${String(hour).padStart(2, "0")}:00:00-05:00`));
  await page.addInitScript(o => { for (const k in o) if (localStorage.getItem(k) == null) localStorage.setItem(k, o[k]); }, { "tvtracker-theme": "dark", ...ls });
  if (init) await page.addInitScript(init);
  await page.goto(`${BASE}/index.html${query}`, { waitUntil: "commit" });
  await page.waitForSelector(ready);
  await page.waitForTimeout(300);
  return { page, errors, ctx };
}
const at = (p, sel) => p.locator(sel).innerText();
const bring = async (p, id) => { await p.evaluate(i => Tonight.go(i), id); await p.waitForTimeout(150); };

for (const width of [390, 1280]) await test(`${width}px: deck, big button and rows; centred; no sideways scroll; long lists folded and not built`, async () => {
  const { page, errors, ctx } = await open(width);
  eq(await page.locator(".tn-p").count(), 8, "posters");
  eq(await at(page, "#tn-title"), "Middle"); eq(await at(page, "#tn-ep"), "Next: S2 E4");
  eq(await page.locator("#tn-dots i.on").count(), 3, "dots");
  eq(await at(page, '.tn-p[data-id="1"] .tn-new'), "New yesterday");
  eq(await page.locator(".tn-row").count(), 3, "rows");
  eq(await page.locator("#now .card").count(), 0, "cards built while folded");
  const off = await page.evaluate(() => { const r = document.querySelector('.tn-p[data-id="1"]').getBoundingClientRect(); return Math.abs(r.x + r.width / 2 - document.documentElement.clientWidth / 2); });
  if (off > 3) throw new Error(`first poster is ${off}px off centre`);
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) throw new Error("scrolls sideways");
  if (width < 500 && (await page.locator("#tn-big").boundingBox()).y + 62 > 844) throw new Error("the big button is below the fold");
  await page.click("#all-toggle");
  eq(await page.locator("#now .card").count(), 12, "the full list");
  eq(errors, []); await ctx.close();
});

await test("watched: logs the episode, keeps the deck still, and Undo puts it back", async () => {
  const { page, errors, ctx } = await open(390);
  await bring(page, 3 - 1);
  const order = () => page.locator(".tn-p").evaluateAll(e => e.map(x => x.dataset.id).join());
  await bring(page, 1); const before = await order();
  const row = await page.locator(".tn-row").first().elementHandle();
  await page.click("#tn-big");
  eq(await at(page, "#tn-ep"), "Next: S2 E5"); eq(await order(), before, "deck moved");
  eq(await page.evaluate(() => [overrides[1].season, overrides[1].ep, progress.history[0].action]), [2, 4, "watched"]);
  await page.waitForFunction(() => document.querySelector("#total-eps").textContent === "61");
  eq(await row.evaluate(el => el.isConnected), true, "regular episode rebuilt the rows");
  await page.click(".undo-btn");
  eq(await at(page, "#tn-ep"), "Next: S2 E4"); eq(await page.evaluate(() => progress.history.length), 0);
  eq(errors, []); await ctx.close();
});

await test("finale: the curtain closes, Undo opens it, and Next show moves on", async () => {
  const { page, errors, ctx } = await open(390);
  await bring(page, 2);
  eq(await at(page, "#tn-ep"), "Next: S1 E8, the finale");
  await page.click("#tn-big");
  eq(await page.locator('.tn-p.fin').getAttribute("data-id"), "2"); eq(await at(page, "#tn-ep"), "Season 1 finished"); eq(await at(page, "#tn-big"), "Next show");
  await page.click(".undo-btn");
  eq(await page.locator(".tn-p.fin").count(), 0, "curtain after undo");
  await page.click("#tn-big"); await page.click("#tn-big"); await page.waitForTimeout(150);
  eq(await at(page, "#tn-title"), "Weekly");
  await bring(page, 2); await page.locator('.tn-p[data-id="2"]').click();
  eq(await at(page, "#tn-ep"), "Next: S2 E1", "a tap opens the curtain on the next season");
  eq(errors, []); await ctx.close();
});

await test("caught up mid-season says when the next one airs, with no curtain; a show that is over offers Mark finished", async () => {
  const { page, errors, ctx } = await open(390);
  await bring(page, 3);
  const poster = await page.locator('.tn-p[data-id="3"]').elementHandle();
  await page.click("#tn-big");
  await page.waitForFunction(() => document.querySelectorAll(".tn-p").length === 9);
  eq(await poster.evaluate(el => el.isConnected), true, "lost the snap target");
  eq(await at(page, "#tn-ep"), "Caught up S4 E4 airs Dec 29"); eq(await page.locator(".tn-p.fin").count(), 0, "curtain");
  await bring(page, 4); await page.click("#tn-big");
  eq(await at(page, "#tn-big"), "✓ Mark finished");
  await page.click("#tn-big");
  eq(await page.evaluate(() => overrides[4].s), "done"); eq(await page.locator('.tn-p[data-id="4"]').count(), 0, "finished show left the deck");
  eq(errors, []); await ctx.close();
});

await test("night: dims after 9 PM on the dark theme only", async () => {
  const bg = p => p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
  const day = await open(390), night = await open(390, { hour: 22 }), light = await open(390, { hour: 22, ls: { "tvtracker-theme": "light" } });
  eq([await bg(day.page), await bg(night.page), await bg(light.page)], ["#12141c", "#07080d", "#eef0f5"]);
  for (const x of [day, night, light]) { eq(x.errors, []); await x.ctx.close(); }
});

await test("rolling back: the foot button brings the whole old page back and it sticks; ?look=classic works too", async () => {
  const { page, errors, ctx } = await open(390);
  await page.click("#look-switch");
  eq([await page.locator("#tonight").isVisible(), await page.locator("#now .card").count(), await page.locator("#love-banner").isVisible(), await page.locator(".toolbar").isVisible()], [false, 12, true, true]);
  await page.reload(); await page.waitForSelector("#now .card");
  eq(await page.locator("#tonight").isVisible(), false);
  const link = await open(390, { query: "?look=classic", hour: 22 });
  eq([await link.page.locator("#tonight").isVisible(), await link.page.evaluate(() => document.documentElement.hasAttribute("data-night"))], [false, false]);
  eq([...errors, ...link.errors], []); await ctx.close(); await link.ctx.close();
});

await test("find: opens the search, results replace the deck, closing brings it back", async () => {
  const { page, errors, ctx } = await open(390);
  await page.click("#find-toggle"); await page.fill("#search", "weekly"); await page.waitForTimeout(250);
  eq([await page.locator("#tonight").isVisible(), await page.locator("#results-list .card").count()], [false, 1]);
  await page.click("#find-toggle"); await page.waitForTimeout(150);
  eq([await page.locator("#tonight").isVisible(), await at(page, "#tn-title")], [true, "Middle"]);
  eq(errors, []); await ctx.close();
});

await test("nothing ready: says so, with no dead button", async () => {
  const { page, errors, ctx } = await open(390, { shows: [] });
  eq([await at(page, "#tn-title"), await page.locator("#tn-big").isVisible()], ["You're all caught up", false]);
  eq(errors, []); await ctx.close();
});

await test("both Tonight files not loading: the old page, no dead buttons", async () => {
  const { page, errors, ctx } = await open(390, { routes: p => p.route(/tonight\.(js|css)/, r => r.abort()) });
  eq([await page.locator("#tonight").isVisible(), await page.locator("#find-toggle").isVisible(), await page.locator("#all-toggle").isVisible(), await page.locator("#now .card").count()], [false, false, false, 12]);
  eq(errors, []); await ctx.close();
});

await test("tonight.js not loading leaves the whole old page, working", async () => {
  const { page, errors, ctx } = await open(390, { routes: p => p.route("**/tonight.js*", r => r.abort()) });
  eq([await page.locator("#tonight").isVisible(), await page.locator("#now .card").count(), await page.locator("#look-switch").isVisible()], [false, 12, false]);
  eq(errors, []); await ctx.close();
});

await test("tonight.css not loading means the old page, with its lists built", async () => {
  const { page, errors, ctx } = await open(390, { routes: p => p.route("**/tonight.css*", r => r.abort()) });
  eq([await page.locator("#tonight").isVisible(), await page.locator("#now .card").count(), await page.locator("#look-switch").isVisible()], [false, 12, false]);
  eq(errors, []); await ctx.close();
});

await test("only one show ready: after its finale the button starts the next season", async () => {
  const { page, errors, ctx } = await open(390, { shows: [SHOWS[1]] });
  await page.click("#tn-big"); eq(await at(page, "#tn-big"), "Start the next season");
  await page.click("#tn-big"); eq(await at(page, "#tn-ep"), "Next: S2 E1"); eq(await page.locator(".tn-p.fin").count(), 0);
  eq(errors, []); await ctx.close();
});

await test("long titles and thirty dots keep the button and following rows still", async () => {
  const shows = SHOWS.map(g => g.id === 2 ? { ...g, t: "A very long title ".repeat(8) } : g);
  const { page, errors, ctx } = await open(390, { shows, routes: p => p.route("**/episode-counts.json*", r => r.fulfill({ json: { ...COUNTS, 2: { 1: 30 } } })) });
  const positions = () => page.evaluate(() => ["#tn-big", "#tn-also"].map(s => document.querySelector(s).getBoundingClientRect().top));
  const before = await positions();
  await bring(page, 2);
  eq(await page.locator("#tn-dots i").count(), 30);
  eq(await positions(), before);
  await page.setViewportSize({ width: 320, height: 700 });
  const tops = []; for (const id of [1, 2, 3]) { await bring(page, id); tops.push((await positions())[0]); }
  eq(new Set(tops).size, 1, `button moves at 320px: ${tops}`);
  eq(errors, []); await ctx.close();
});

await test("a tap mid-swipe logs the show on screen; a sync that lands mid-swipe never makes a tap skip an episode", async () => {
  const { page, errors, ctx } = await open(390, { reducedMotion: "no-preference" });
  const box = await page.locator("#tn-deck").boundingBox(), y = box.y + box.height / 2, cdp = await ctx.newCDPSession(page);
  const t = (type, x) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: x == null ? [] : [{ x, y }] });
  const drag = async to => { await t("touchStart", 300); for (let x = 285; x >= to; x -= 15) { await t("touchMove", x); await page.waitForTimeout(16); } };
  const press = sel => page.evaluate(s => document.querySelector(s).click(), sel);
  await drag(250);                                                  // Middle still on screen, deck moving
  await page.evaluate(() => adoptProgress({ version: 1, history: [], customShows: {}, overrides: { 1: { season: 2, ep: 4, updatedAt: "2026-12-22T12:00:00Z" } } }));
  eq(await at(page, "#tn-ep"), "Next: S2 E4", "sync redrew mid-swipe");
  await press("#tn-big");
  eq(await page.evaluate(() => [overrides[1].ep, progress.history.length]), [4, 0], "logged an episode she never saw");
  eq(await at(page, "#tn-ep"), "Next: S2 E5", "the sync still isn't shown");
  await press("#tn-big");
  eq(await page.evaluate(() => [overrides[1].ep, progress.history.length]), [5, 1]);
  // The season's count can change what is next while her own spot stays the same.
  await drag(270);
  await page.evaluate(() => { adoptProgress({ version: 1, history: progress.history, customShows: {}, overrides: { ...overrides, 11: { s: "done" } } }); EPISODE_COUNTS[1] = { 2: 5, 3: 6 }; });
  await press("#tn-big");
  eq(await page.evaluate(() => [overrides[1].season, overrides[1].ep]), [2, 5], "a new count changed what the tap logged");
  await t("touchMove", 90); await page.waitForTimeout(150);
  eq(await at(page, "#tn-title"), "Finale", "the same swipe stopped updating the words");
  await page.evaluate(() => { EPISODE_COUNTS[1] = { 2: 10 }; });
  await t("touchEnd"); await page.waitForTimeout(900);
  await bring(page, 1); await page.waitForTimeout(700);
  await drag(90);                                                   // past the middle: the words say Finale
  const [title, id] = await page.evaluate(() => { const n = document.querySelector("#tn-title").textContent; return [n, SH.find(g => g.t === n).id]; });
  eq(title, "Finale");
  await press("#tn-big"); eq(await page.evaluate(i => overrides[i].ep, id), 8, "logged another show");
  await t("touchEnd"); eq(errors, []); await ctx.close();
});

await test("older Safari (no scrollend): a held swipe keeps sync waiting, letting go shows it; Undo is never blocked", async () => {
  const { page, errors, ctx } = await open(390, { reducedMotion: "no-preference", init: () => { for (let p = HTMLElement.prototype; p; p = Object.getPrototypeOf(p)) delete p.onscrollend; } });
  eq(await page.evaluate(() => "onscrollend" in document.querySelector("#tn-deck")), false);
  const box = await page.locator("#tn-deck").boundingBox(), y = box.y + box.height / 2, cdp = await ctx.newCDPSession(page);
  const t = (type, x) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: x == null ? [] : [{ x, y }] });
  await page.click("#tn-big"); await page.waitForTimeout(100);
  await t("touchStart", 300); for (let x = 285; x >= 250; x -= 7) { await t("touchMove", x); await page.waitForTimeout(16); }
  await page.waitForTimeout(400);
  await page.evaluate(() => adoptProgress({ ...progress, overrides: { ...overrides, 3: { s: "done" } } }));
  eq(await page.locator('.tn-p[data-id="3"]').count(), 1, "redrew under a held finger");
  await page.evaluate(() => document.querySelector(".undo-btn").click());
  eq(await page.evaluate(() => progress.history.length), 0, "Undo was blocked");
  await t("touchEnd"); await page.waitForFunction(() => !document.querySelector('.tn-p[data-id="3"]'), null, { timeout: 4000 });
  eq(errors, []); await ctx.close();
});

await test("with motion on, a real swipe picks the next show and the button logs that one", async () => {
  const { page, errors, ctx } = await open(390, { reducedMotion: "no-preference" });
  const box = await page.locator("#tn-deck").boundingBox(), y = box.y + box.height / 2, cdp = await ctx.newCDPSession(page);
  const t = (type, x) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: x == null ? [] : [{ x, y }] });
  await t("touchStart", 300);
  for (let x = 280; x >= 100; x -= 20) { await t("touchMove", x); await page.waitForTimeout(16); }
  await page.waitForTimeout(200);
  if (await page.locator("#tn-deck").evaluate(d => d.scrollLeft < 130)) throw new Error("did not cross the midpoint");
  await page.evaluate(() => adoptProgress({ version: 1, history: [], customShows: {}, overrides: { 3: { s: "done" } } }));
  eq(await page.locator('.tn-p[data-id="3"]').count(), 1, "sync rebuilt the deck during drag");
  eq(await at(page, "#tn-title"), "Finale", "the words wait for the swipe to end");
  await t("touchEnd");
  await page.waitForFunction(() => !document.querySelector('.tn-p[data-id="3"]'), null, { timeout: 4000 });
  eq(await at(page, "#tn-title"), "Finale");
  eq(await page.locator('.tn-p[data-id="3"]').count(), 0, "sync still pending after snap");
  await page.click("#tn-big");
  eq(await page.evaluate(() => [overrides[2].ep, overrides[1]]), [8, null]);
  eq(errors, []); await ctx.close();
});

await test("a synced poster path that isn't a TMDB path never reaches the page", async () => {
  const bad = '/x"><img src=x onerror="window.__bad=1">';
  const { page, errors, ctx } = await open(390, { ls: { "tvtracker-progress": JSON.stringify({ version: 1, overrides: {}, history: [], dismissed: [], historyRemoved: [], customShows: { 900: { id: 900, t: "Custom", s: "watching", season: 1, ep: 1, lastWatched: "2026-12-21", tmdb: { id: 5, poster: bad } } } }) } });
  eq(await page.evaluate(() => [Object.values(POSTERS).some(p => /[<>"]/.test(p)), window.__bad]), [false, null]);
  eq(errors, []); await ctx.close();
});

await test("sync: another device's edits land in the deck, and the selected show stays selected", async () => {
  const { page, errors, ctx } = await open(390);
  await bring(page, 2);
  await page.evaluate(() => adoptProgress({ version: 1, history: [], customShows: {}, overrides: { 1: { season: 2, ep: 5 }, 3: { s: "done" } } }));
  eq([await at(page, "#tn-title"), await page.locator('.tn-p[data-id="3"]').count()], ["Finale", 0]);
  await bring(page, 1); eq(await at(page, "#tn-ep"), "Next: S2 E6");
  eq(errors, []); await ctx.close();
  const first = await open(390, { stored: { overrides: { 1: { season: 2, ep: 5 } } } });   // the pull on load
  await bring(first.page, 1); eq(await at(first.page, "#tn-ep"), "Next: S2 E6");
  eq(first.errors, []); await first.ctx.close();
});

await test("a synced record with markup where a number belongs is not drawn", async () => {
  const { page, errors, ctx } = await open(390);
  await page.evaluate(() => { const x = '1"><img src=x onerror="window.__bad=1">'; const real = liveShows();
    Tonight.paint([{ ...real[0], ep: x }, { ...real[1], id: x }, real[2]], [], [{ ...real[0], ep: x }, { ...real[1], id: x }, real[2]], false); });
  await page.waitForTimeout(200);
  eq([await page.locator(".tn-p").count(), await page.evaluate(() => window.__bad || 0)], [1, 0]);
  eq(errors, []); await ctx.close();
});

await test("a custom show past its last known count is no finale", async () => {
  const custom = { 900: { id: 900, t: "Custom", custom: true, s: "watching", season: 1, ep: 4, lastWatched: "2026-12-21", tmdb: { tmdbId: 5, epCounts: { 1: 5 } } } };
  const { page, errors, ctx } = await open(390, { ls: { "tvtracker-progress": JSON.stringify({ version: 1, overrides: {}, history: [], dismissed: [], historyRemoved: [], customShows: custom }) } });
  eq(await page.evaluate(() => liveShows().find(g => g.id === 900).custom), true);
  await bring(page, 900); eq(await at(page, "#tn-ep"), "Next: S1 E5");
  await page.click("#tn-big"); eq(await page.locator(".tn-p.fin").count(), 0);
  eq(errors, []); await ctx.close();
});

await test("the buttons work while a script from elsewhere hangs", async () => {
  const { page, ctx } = await open(390, { ready: "#tonight", routes: p => p.route(/korok/, () => {}) });
  await page.waitForSelector(".tn-p"); await page.click("#look-switch", { noWaitAfter: true });
  await page.waitForSelector("#now .card"); await ctx.close();
});

await test("a slow connection shows waiting posters and says so, then the shows", async () => {
  let go; const held = new Promise(r => { go = r; });
  const { page, errors, ctx } = await open(390, { ready: "#tn-title", routes: p => p.route("**/shows.json*", async r => { await held; await r.fulfill({ json: SHOWS }); }) });
  eq([await page.locator(".tn-wait").count(), await page.locator(".tn-wait").first().isVisible(), await at(page, "#tn-title")], [2, true, "Getting your shows…"]);
  go(); await page.waitForSelector("html[data-ready]"); await page.waitForTimeout(200);
  eq([await page.locator(".tn-wait").count(), await page.locator(".tn-p").count(), await at(page, "#tn-title")], [0, 8, "Middle"]);
  eq(errors, []); await ctx.close();
});

await test("shows not arriving: the message is on the page, not folded away", async () => {
  const { page, ctx } = await open(390, { ready: "body.load-failed", routes: p => p.route("**/shows.json*", r => r.abort()) });
  eq([await page.locator("#now .load-error").isVisible(), await page.locator("#tonight").isVisible()], [true, false]);
  await ctx.close();
});

await test("a show put on hold leaves the deck, even one she just marked; coming back later with nothing ready clears it", async () => {
  const { page, errors, ctx } = await open(390);
  await bring(page, 1); await page.click("#tn-big");
  await page.evaluate(() => { const real = liveShows; window.liveShows = () => real().map(g => g.id === 1 ? { ...g, dormant: true } : g); render(); });
  eq(await page.locator('.tn-p[data-id="1"]').count(), 0, "on hold but still in the deck");
  await page.evaluate(() => { window.liveShows = () => []; });
  const see = v => page.evaluate(v => { Object.defineProperty(document, "visibilityState", { value: v, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); }, v);
  await see("hidden"); await page.clock.setFixedTime(new Date("2026-12-22T15:00:00-05:00")); await see("visible");
  eq([await page.locator(".tn-p").count(), await at(page, "#tn-title")], [0, "You're all caught up"]);
  eq(errors, []); await ctx.close();
});

await test("a release dismissed in the old look has no badge here", async () => {
  const { page, errors, ctx } = await open(390);
  eq(await at(page, '.tn-p[data-id="1"] .tn-new'), "New yesterday");
  await page.evaluate(() => { progress.dismissed = ["1:2:6"]; render(); });
  eq(await at(page, '.tn-p[data-id="1"] .tn-new'), "");
  eq(errors, []); await ctx.close();
});

// What is under the middle of each of these, for a finger.
const hit = (page, sels) => page.evaluate(sels => sels.map(sel => { const e = document.querySelector(sel), r = e.getBoundingClientRect(), pill = document.querySelector(".fh-pill").getBoundingClientRect();
  return !(pill.left < r.right && pill.right > r.left && pill.top < r.bottom && pill.bottom > r.top); }), sels);
const unlocked = { fh_session: "t", fh_sites: '["steph"]' };
for (const height of [664, 844]) await test(`phone ${height}px tall, unlocked: the Face ID button covers no button and not the undo bar, and is still at the end of the page`, async () => {
  const { page, errors, ctx } = await open(390, { ls: unlocked, routes: async p => {
    await p.route("**/auth/me", r => r.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, json: { sites: ["steph"] } }));
    await p.route("**/tmdb-map.json*", r => r.fulfill({ json: { 1: { tmdbId: 101 } } }));   // only then is there a "Previously on"
  } });
  await page.setViewportSize({ width: 390, height });
  await bring(page, 1);
  eq(await page.locator(".fh-pill").innerText(), "🔓 Editing on");
  await page.locator("#tn-recap").waitFor();
  eq(await hit(page, ["#tn-recap", "#tn-big", '[data-tool="episodes"]', '[data-tool="edit"]']), [true, true, true, true], "covered");
  await page.click("#tn-big"); await page.locator("#undo-bar").waitFor();
  eq(await hit(page, ["#undo-bar"]), [true], "the undo bar is covered");
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  eq(await hit(page, ["#undo-bar", "#look-switch"]), [true, true], "covered at the end of the page");
  await page.click(".fh-pill"); eq(await page.locator(".fh-menu button").count(), 2, "its menu");
  eq(await hit(page, [".fh-menu"]), [true], "its menu covers it");
  const m = await page.locator(".fh-menu").boundingBox(), b = await page.locator(".fh-pill").boundingBox();
  if (m.y < 0 || b.y - m.y - m.height > 24 || m.x < 0 || m.x + m.width > 390) throw new Error("its menu is out of place: " + JSON.stringify([m, b]));
  await page.click(".fh-pill"); eq([await page.locator(".fh-menu").count(), await page.locator(".fh-pill.on").count()], [0, 1], "a second tap closes the menu and nothing else");
  eq(errors, []); await ctx.close();
});
await test("phone, locked: Unlock keeps floating, clear of the undo bar and of the last button on the page", async () => {
  const { page, errors, ctx } = await open(390);
  eq(await page.evaluate(() => getComputedStyle(document.querySelector(".fh-pill")).position), "fixed");
  await bring(page, 1); await page.click("#tn-big"); await page.locator("#undo-bar").waitFor();
  eq(await hit(page, ["#undo-bar"]), [true], "the undo bar is covered");
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  eq(await hit(page, ["#look-switch"]), [true], "the last button is covered");
  const last = await page.locator("#look-switch").boundingBox(), undo = await page.locator("#undo-bar").boundingBox();
  if (last.y + last.height > undo.y) throw new Error("the undo bar covers the last button");
  eq(errors, []); await ctx.close();
});

await browser.close(); server.close();
console.log(`\n${pass}/${pass + fail} passing`);
process.exit(fail ? 1 : 0);
