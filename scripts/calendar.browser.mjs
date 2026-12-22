// Browser check for the "Coming up" calendar: index.html in headless Chromium at phone and desktop
// width, offline and write-free like westley.browser.mjs. The clock is pinned to an evening, the
// Worker is stubbed, and both calendar sources have fixed air dates so the nightly refresh
// can't move the premiere out of the test week. Posters are aborted (letter fallback).
//   node scripts/calendar.browser.mjs                  checks (PLAYWRIGHT_MODULE, CHROMIUM_PATH as usual)
//   node scripts/calendar.browser.mjs --shot <dir>     also saves phone screenshots (2x) there
// With PROGRESS_FILE=<path to a progress.json> and REAL_POSTERS=1 the shots use that progress and
// real TMDB posters at today's real date instead (for a PR screenshot; never commit those files).
import { readFile, mkdir } from "node:fs/promises";
import { join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const SHOT = args.includes("--shot") ? args[args.indexOf("--shot") + 1] : null;
const REAL = !!process.env.PROGRESS_FILE;

const META = JSON.parse(await readFile(join(ROOT, "show-meta.json"), "utf8"));
const NOW = REAL ? new Date() : new Date("2026-12-08T19:30:00-05:00");
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (s, n) => { const d = new Date(s + "T12:00:00"); d.setDate(d.getDate() + n); return ymd(d); };
const TODAY = ymd(NOW);
if (!REAL) {
  for (const m of Object.values(META)) m.nextAir = null;
  // Only Murders in the Building in the frozen export. Metadata says tomorrow, but upcoming.json says tonight.
  META[63] = { ...META[63], nextAir: { season: 6, ep: 1, airDate: addDays(TODAY, 1) } };
}
function fixtureUpcoming() {
  const shows = {};
  for (const [id, m] of Object.entries(META)) {
    const n = m && m.nextAir;
    if (!n || !n.airDate || n.airDate < TODAY || n.airDate > addDays(TODAY, 13)) continue;
    shows[id] = [{ season: n.season, ep: n.ep, airDate: n.airDate }, { season: n.season, ep: n.ep + 1, airDate: addDays(n.airDate, 7) }];
  }
  if (!REAL) {
    shows[63][0].airDate = TODAY;
    shows[8] = [{ season: 3, ep: 7, airDate: addDays(TODAY, 3) }];
  }
  return { from: addDays(TODAY, -1), to: addDays(TODAY, 21), shows };
}
const PROGRESS = REAL ? await readFile(process.env.PROGRESS_FILE, "utf8") : JSON.stringify({ version: 1, overrides: {}, customShows: {}, history: [], dismissed: [], historyRemoved: [] });

const BASE = "https://calendar.test";
async function serveLocal(route, missingUpcoming) {
  const path = normalize(decodeURIComponent(new URL(route.request().url()).pathname)).replace(/^[/]+/, "");
  if (path === "upcoming.json") return route.fulfill(missingUpcoming ? { status: 404 } : { json: fixtureUpcoming() });
  if (!REAL && path === "show-meta.json") return route.fulfill({ json: META });
  return route.fulfill({ path: join(ROOT, path || "index.html") }).catch(() => route.fulfill({ status: 404 }));
}
let pass = 0, fail = 0;
const test = async (name, fn) => { try { await fn(); pass++; console.log("PASS  " + name); } catch (e) { fail++; console.log(`FAIL  ${name}\n        ${String(e.message).split("\n")[0]}`); } };
const ok = (c, m) => { if (!c) throw new Error(m); };
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});

async function open(width, { theme = "dark", scale = 1, writable = false, missingUpcoming = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: scale, hasTouch: width < 500, isMobile: width < 500 });
  const page = await ctx.newPage();
  const errors = [], writes = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.clock.install({ time: NOW });
  await page.addInitScript(([t, p]) => {
    localStorage.setItem("tvtracker-theme", t);
    localStorage.setItem("westley:drops", "[]");
    if (p) localStorage.setItem("tvtracker-progress", p);
  }, [theme, REAL ? PROGRESS : null]);
  await page.route("**/*", route => {
    const url = route.request().url();
    if (writable && url === BASE + "/family-auth.js") {
      return route.fulfill({ contentType: "text/javascript", body:
        "window.FamilyAuth = { init() {}, canWrite: () => true, headers: h => h };" });
    }
    if (url.startsWith(BASE + "/")) return serveLocal(route, missingUpcoming);
    if (REAL && process.env.REAL_POSTERS && /^https:\/\/image\.tmdb\.org\//.test(url)) return route.continue();
    if (/workers\.dev/.test(url)) {
      if (route.request().method() === "POST") writes.push(url);
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: PROGRESS });
    }
    return route.abort();
  });
  await page.goto(BASE + "/index.html?look=classic");
  await page.waitForSelector("#now .card");
  await page.evaluate(() => document.fonts.ready);
  return { page, ctx, errors, writes };
}

for (const width of [390, 1280]) {
  await test(`${width}px: Coming up sits above Ready to watch, tonight is selected and highlighted, no sideways scroll`, async () => {
    const { page, ctx, errors } = await open(width);
    ok(await page.isVisible("#coming-up"), "calendar hidden");
    const cal = await page.locator("#coming-up").boundingBox(), now = await page.locator("#now").boundingBox();
    ok(cal.y < now.y, "calendar is below Ready to watch");
    ok(await page.locator(".cal-d").count() === 7, "not 7 days");
    const first = page.locator(".cal-d").first();
    ok(/is-today/.test(await first.getAttribute("class")), "first day is not today");
    if (!REAL) ok(await first.getAttribute("aria-pressed") === "true", "tonight is not selected");
    ok(await page.locator(".cal-d.is-sel").count() === 1, "expected one selected day");
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "page scrolls sideways");
    ok(errors.length === 0, errors.join(" | "));
    await ctx.close();
  });
}

if (!REAL) {
  await test("upcoming.json wins the date conflict and tonight's premiere has spoiler-free badges", async () => {
    const { page, ctx } = await open(390);
    const rows = page.locator("#cal-day .cal-ep");
    ok(await rows.count() >= 1, "nothing tonight in the fixture");
    ok(await page.locator("#cal-day .cal-ep.tonight .cal-new").count() === await rows.count(), "tonight rows missing the badge");
    const txt = await page.textContent("#cal-day");
    ok(/Only Murders in the Building/.test(txt) && /Season premiere/.test(txt), "premiere row wrong: " + txt.slice(0, 200));
    ok(!/overview|RECAP/i.test(txt), "episode text leaked");
    await page.locator(".cal-d").nth(1).click();
    ok(!/Only Murders/.test(await page.textContent("#cal-day")), "metadata duplicated the premiere tomorrow");
    await ctx.close();
  });

  await test("tapping a day shows that day; a quiet day says so kindly", async () => {
    const { page, ctx } = await open(390);
    const days = await page.$$eval(".cal-d", (els) => els.map((e) => e.querySelectorAll(".cal-thumb").length));
    const quiet = days.findIndex((n) => n === 0), busy = days.findIndex((n, i) => i > 0 && n > 0);
    ok(busy > 0, "no busy later day");
    await page.locator(".cal-d").nth(busy).click();
    ok(await page.locator("#cal-day .cal-ep").count() >= 1, "busy day shows nothing");
    ok(await page.locator("#cal-day .cal-ep.tonight").count() === 0, "a later day is marked tonight");
    ok(quiet >= 0, "no quiet day");
    await page.locator(".cal-d").nth(quiet).click();
    ok(await page.locator("#cal-day .cal-quiet").count() === 1, "quiet day has no empty state");
    await ctx.close();
  });

  await test("Next week tab swaps the strip and summary", async () => {
    const { page, ctx } = await open(390);
    const before = await page.textContent(".cal-strip");
    await page.click("#cal-tab-1");
    ok(/next week/i.test(await page.textContent("#cal-sum")), "summary not switched");
    ok(await page.textContent(".cal-strip") !== before, "strip did not change");
    ok(await page.locator(".cal-d.is-today").count() === 0, "next week shows a today");
    await ctx.close();
  });

  await test("falls back to tomorrow's metadata premiere when upcoming.json is missing", async () => {
    const { page, ctx } = await open(390, { missingUpcoming: true });
    ok(await page.isVisible("#coming-up"), "calendar hidden without upcoming.json");
    ok(/Tomorrow.*Only Murders/s.test(await page.textContent("#cal-day")), "fallback lost tomorrow's premiere");
    await ctx.close();
  });

  for (const writable of [false, true]) {
    await test(`calendar taps leave progress untouched (${writable ? "writable" : "view only"})`, async () => {
      const { page, ctx, writes } = await open(390, { writable });
      // Wait for the initial pull or POST to finish before measuring tap effects.
      if (writable) await page.getByText("✓ Backed up", { exact: true }).waitFor();
      else await page.waitForFunction(() => localStorage.getItem("tv_view_copy") === "1");
      const before = writes.length;
      ok(before === (writable ? 1 : 0), "unexpected startup POST count: " + before);
      const stored = () => page.evaluate(() => localStorage.getItem("tvtracker-progress"));
      const progress = await stored();
      ok(progress !== null, "missing initial progress");
      for (const tap of [page.locator("#cal-tab-1"), page.locator("#cal-tab-0"), page.locator(".cal-d").nth(2)]) {
        await tap.click();
        ok(await stored() === progress, "calendar tap changed stored progress");
      }
      // Even saving identical JSON clears the view-only marker or queues a POST.
      if (!writable) ok(await page.evaluate(() => localStorage.getItem("tv_view_copy")) === "1", "view copy marked edited");
      await page.clock.fastForward(2000);
      await page.waitForFunction(() => !syncing);
      ok(writes.length === before, "calendar taps caused a sync write");
      await ctx.close();
    });
  }
}

if (SHOT) {
  await mkdir(SHOT, { recursive: true });
  for (const theme of ["dark", "light"]) {
    const { page, ctx } = await open(390, { theme, scale: 2 });
    await page.waitForTimeout(REAL ? 2500 : 300);
    // The corner "View only" pill shows because this browser is not signed in; her devices are.
    await page.addStyleTag({ content: ".fh-pill{display:none!important}" });
    await page.locator("#coming-up").screenshot({ path: join(SHOT, `calendar-${theme}.png`) });
    await page.screenshot({ path: join(SHOT, `phone-top-${theme}.png`) });
    if (theme === "dark") {
      const days = await page.$$eval(".cal-d", (els) => els.map((e) => e.querySelectorAll(".cal-thumb").length));
      const busy = days.findIndex((n, i) => i > 0 && n > 0);
      if (busy > 0) {
        await page.locator(".cal-d").nth(busy).click();
        await page.waitForTimeout(REAL ? 1500 : 100);
        await page.locator("#coming-up").screenshot({ path: join(SHOT, "calendar-later-day.png") });
      }
      const quiet = days.findIndex((n) => n === 0);
      if (quiet >= 0) {
        await page.locator(".cal-d").nth(quiet).click();
        await page.waitForTimeout(REAL ? 1200 : 100);
        await page.locator("#coming-up").screenshot({ path: join(SHOT, "calendar-quiet-day.png") });
      }
      await page.click("#cal-tab-1");
      await page.waitForTimeout(REAL ? 1500 : 100);
      await page.locator("#coming-up").screenshot({ path: join(SHOT, "calendar-next-week.png") });
    }
    await ctx.close();
  }
  console.log("screenshots in " + SHOT);
}

await browser.close();
console.log(`\n${pass}/${pass + fail} passing`);
process.exit(fail ? 1 : 0);
