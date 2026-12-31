# steph-tv-tracker

Steph's TV Log — a tracker built for Jonny's wife. `index.html` is the whole app: no build
step, no dependencies, no framework. A push to `main` goes live in two places:

- **https://family-holocron.pages.dev/steph-tv-tracker/** is the one she uses. Face ID (passkeys) is
  tied to this address, so it is the only place that can save. A timer on the VM copies `main` there
  every 10 minutes (home-hub, `pages/deploy.sh`; browser files only, headers from home-hub's
  `pages/_headers`).
- https://conflagarationman.github.io/steph-tv-tracker/ (GitHub Pages, ~30s) is a copy for looking.
  Nothing can be saved there, so its buttons point to the real page (`VIEW_ONLY_SITE` in `index.html`).

**She uses the live site day to day.** Treat pushes to `main` as outward-facing: verified,
low-risk fixes still wait for an explicit "push it," they don't go live just because they're
correct. That "push it" comes from Jonny, or from Steph herself for the page (next section). This file is reference material only; nothing here is secret, but the Worker's
GitHub PAT and Cloudflare account are not documented beyond what's needed to work on the code.

## When Steph is the one asking

It's her tracker, so for anything on the page **her yes is enough**. You don't need Jonny. She isn't a
programmer: use everyday words, ask one thing at a time, and never hand her a command to run.

**She can change:** anything she sees. Looks, wording, buttons, order, a wrong poster or service, a new card,
and bugs in how the page behaves (`index.html`, `tonight.*`, `calendar.js`, `season.js`, `westley.js`,
`tvlogic.js`, `wrapped.*`).

1. Ask what she tapped and what she expected, or ask for a screenshot. Then make it happen yourself, on a local
   copy with made-up progress (`scripts/safety.browser.mjs` shows how). Never on the live site: it is her data.
2. Fix it on a branch, with a test that fails without the fix. Run everything under "Tests".
3. Show her a before and after picture at phone size (390 px wide), made with the made-up progress.
4. Open a pull request and wait until both checks on its newest commit are green: **tests** and
   **jonny-only-files**. Red, missing or still running means it doesn't ship, however small it looks.
5. Ask: "Want me to put it on your page?" Merge only on her yes, with a normal merge. Tell her it shows up within
   about 10 minutes, after she closes and reopens the page.
6. **"Undo it"** means: revert that merge in a new pull request, the same way. That brings the old page back, not
   her progress. If episodes she marked look wrong or gone, stop, change nothing else and open an issue for Jonny:
   there is a dated copy of her progress for every night.

**Leave these to Jonny's Claude**, even if the fix looks easy. The `jonny-only-files` check stops them:

- `worker/` and `family-auth.js`: saving and Face ID. The Worker doesn't go live from this repo, so a change here
  would do nothing or make the two halves disagree. `family-auth.js` and `worker/auth.mjs` must also stay
  identical to the copies in game-tracker, or every family page stops updating.
- `tmdb.mjs` and `scripts/check-new-seasons.mjs`: the Worker uses the first, and the nightly job that can write to
  `main` runs both.
- `shows.json`, `.github/`, and the Jellyfin auto-log files in `scripts/`.
- The `data` branch: that's everything she has marked. Never push to it, reset it or delete it. No check can stop
  this one, so it's on you.
- Everything in `index.html` that stores, merges or sends her progress (`storeProgress`, `joinCopies`, `pushSync`,
  undo and removals), and what a saved show looks like (`progress.json` below). The Worker and the Home Hub follow
  the same rules. No check stops this one either.
- Never force-push or rewrite history on `main`.

For those, open an issue titled "For Jonny: ..." with what she saw, when, and what you found. Tell her plainly
that this one needs Jonny.

**"It isn't saving":** her taps are normally kept on her phone too, and the page keeps trying. That copy can fail
if the phone is out of space, so ask her to leave the page open and take a screenshot of what she marked. She
should not clear Safari's website data or remove the page. Check that she's on the family-holocron address (the
github.io copy can't save) and that Face ID went through, then open the issue.

This repo is public. No names of the kids, addresses or other private things in code, commits, pull requests,
issues or pictures.

## Layout

| Branch/file | Holds | Notes |
|---|---|---|
| `main` | Code + static JSON (`shows.json`, `show-meta.json`, `posters.json`, `episode-counts.json`, `tmdb-map.json`, `upcoming.json`) | A commit here rebuilds Pages. `shows.json` is a **frozen export** from her original TV Time import, not live data. |
| `data` branch, `progress.json` | Her actual live progress | Deliberately kept off `main` so marking an episode doesn't trigger a Pages rebuild. |
| `worker/` | Cloudflare Worker (`steph-tv-tracker-sync.jonny-wilczynski.workers.dev`) | The only thing holding the GitHub PAT. Read-merge-commit with sha-based optimistic locking, union-biased merge, tombstones for deletes. |
| `scripts/check-new-seasons.mjs` | Daily GitHub Action | Refreshes posters/episode-counts/tmdb-map/show-meta and writes `upcoming.json`. Shares `tmdb.mjs`. |

## `progress.json` — override semantics, not a replacement record

It's a patch on top of `shows.json`, not a parallel copy:
```jsonc
{ "version": 1, "updatedAt": "...", "overrides": { "<showId>": {...changed fields, updatedAt} },
  "customShows": {...shows she added herself, id = Date.now() timestamp} }
```
- A base record + a live (non-tombstone) override merges as `{...base, ...override}`.
- `__deleted: true` on an override is a **tombstone** (she removed the show), not a real field
  update — check `isLive()` before trusting an override.
- `customShows` entries use the same record shape; their `id` is a timestamp so it can never
  collide with a real `shows.json` id. That's intentional, not a bug if you see a huge id.
- This merge logic exists in exactly one place client-side and is mirrored in the Worker —
  if you change one, change both, or the page and the Worker will disagree about what a
  tombstone means.
- **There is a third copy outside this repo.** The Home Hub (`conflagarationman/home-hub`,
  `get_steph_shows()` in `status_server.py`) reads `shows.json` from `main` over
  raw.githubusercontent.com and her progress from the Worker's `GET /progress`, and repeats the
  base + override + `__deleted` + `customShows` merge itself, for Steph's card on the dashboard,
  the Sunday digest email and the Claude connector. Change the merge shape, a file name, or
  either branch name, and that card breaks without any test here noticing. Update it in the
  same change.
- **The hub also pushes new seasons to her phone** (`get_steph_new_seasons()` in home-hub's
  `status_server.py`), using the same rule as `unwatchedReleases()` here, narrowed to new
  seasons aired in the last 14 days, and skipping anything in `progress.dismissed`. Change
  that rule, the `dismissed` key format (`"id:season:ep"`), or `show-meta.json`'s
  `lastAired`, and update the hub too.

## Two looks, both kept (`tonight.js` + `tonight.css`, 2026-12)

"tonight" (default) is a poster deck of what's ready, one big button, a finale curtain, and a dimmer palette
from 9 PM to 5 AM on the dark theme. "classic" is the page as it was, untouched. **Roll back** one device with
the button at the foot of the page, everyone with `EVERYONE = 'classic'` in `tonight.js`, one visit with
`?look=classic`. It only draws: every tap goes through the same functions as the old cards, so progress, sync,
the Worker and the hub's copy of the merge are untouched. Numbers only, no episode titles. The love notes live
in Westley's bubble there. Checks: `node --test tonight.test.mjs`, `node scripts/tonight.browser.mjs`; the older
browser scripts drive classic on purpose, so the way back stays tested.

## Westley and "Previously on…"

`westley.js` (DOM-free, `node westley.test.mjs`) holds the farm-boy host: his original lines ("As you wish…"
on watching / starting / opening a recap, "Inconceivable!" once per new season drop, "mostly finished" for a
show at 90%+), the pixel sprite and its mask look (unlocked by finishing a show), and **`recap()`**, which
returns the overview of *only the episode she last watched* (`g.season`, `g.ep`). `index.html` paints him
and fetches. **Spoiler rule:** never read or request anything past her position; the page asks
`/tmdb-episodes` for her current season only, and `scripts/westley.browser.mjs` asserts the next episode's
overview never appears. His look and what he has reacted to live in this browser's localStorage
(`westley:mask`, `westley:drops`); the recap is derived and cached with the episode titles
(`tvtracker-ep-titles`). Nothing new is synced, so the three-place merge and the hub are untouched.

## TV Tracker Wrapped (`wrapped.html`)

`wrapped.html` + `wrapped.js` (DOM-free, `node wrapped.test.mjs`) are Steph's year in review: story
cards (a fan of her top five, episodes, month chart, top show, binge, streak, prime time, services, finished, caught
up, a Westley persona, all-time hours, and a note from Jonny, `NOTE`/`?from=` at the top of the page's
script), a summary page (`?cards=0`) and a hand-drawn 1080x1920 share image (no posters on the canvas, so
it never taints). Shipped 2026-12-06; unlinked from `index.html`, Jonny sends her the link.

- **Real posters.** `pic()` draws a show's TMDB poster (w154; w500 for the big ones) over its first letter,
  `back()` puts one poster blurred, or a wall of `s.watched`, behind each card, and `LOGOS` holds TMDB's app
  icon per service (a service without one shows its name). Posters stay out of the share image's canvas.
- **Read only.** It reads this browser's `tvtracker-progress` and the Worker's `GET /progress`, merges them
  like the Worker does, and never POSTs.
- **Two sources, one seam.** Jan to mid-July 2026 is TV Time's monthly counters (`PACE`, the same numbers
  as `MONTHLY_PACE`); from 2026-07-15 it's her log. Per-show, per-day and per-hour cards say "since July".
  Log episodes are `watched`/`started` rows, **one per show+S·E** (a mistap she corrected with `edited` and
  re-marked would otherwise count twice), and the log's first day gets no binge credit (catch-up taps).
- Its service ranking is a copy of `canonicalService()`; drift only changes the Wrapped card.
- Days run to 4 AM and are bucketed in America/New_York.

## Coming up (calendar)

`calendar.js` (DOM-free, `node --test calendar.test.mjs`) decides which of her shows have a new episode in
the next two rolling weeks; `renderCalendar()` in `index.html` paints the card above Ready to watch (a
7-day strip with posters, This week / Next week, tonight in gold with "New tonight", warm empty states).
It follows shows she is watching and not on hold, plus Up next. Data: `upcoming.json` (nightly, every
episode airing in the next 21 days, including shows she added, which the job reads from the data
branch), else `show-meta.json` nextAir. Numbers and dates only, never episode titles or overviews.
Display-only: no new synced field, the hub is untouched. `node scripts/calendar.browser.mjs [--shot dir]`
checks it in Chromium offline.

No subscribable .ics feed on purpose: it would need a fourth copy of the progress merge (or a new Worker
route) to know which shows she follows, and it would publish her watchlist at a stable URL. Her
progress is already public on the data branch, so it would not be a new leak, but that is Jonny's call.

## Koroks and Hestu

`korok.js` is **loaded from game-tracker's live site** (`<script src="../game-tracker/korok.js">`
near the end of `index.html`), so there is no copy here to keep in sync. Edit and test it in
game-tracker (`node scripts/korok.test.mjs` there). The trade-off, chosen on purpose: a korok.js
change merged in game-tracker goes live on this page too, without a PR here. It keeps one
localStorage key, `korok:all`, shared with game-tracker (same origin); this page holds
2 of the 12 spots (`data-total="12"`). Hestu dances at 3, 6 and all seeds, and six unlock a
"Korok Forest" theme toggle in the seed counter at the foot of the page. If game-tracker is ever
unreachable, the Koroks simply don't appear; nothing else on the page depends on them.

## Streaming pills

TMDB returns ~72 distinct provider names across her 339 shows — every plan tier and reseller
counts as its own "provider." `canonicalService()` / `watchServices()` in `index.html` collapse
that to ~31: strip reseller suffixes (`X Amazon Channel`), strip ad-tier suffixes (`with Ads`),
alias plan names, dedupe, then show only the best tier per bucket
(subscription > free > network > live-TV).

- **This lives in the page, not the fetch job, on purpose.** It's a display judgment that
  will want tuning; keeping the raw provider list in `show-meta.json` means retuning never
  requires re-fetching 339 shows.
- **Check aliases against the raw name first.** The reseller-stripping regex turns "The Roku
  Channel" into "The" if alias resolution runs after it instead of before.

## TMDB matching

`nameMatches()` in `tmdb.mjs` accepts a TMDB result only if it **equals** ours, is a **prefix**
of ours (TMDB dropped a qualifier: "Ghosts (US)" -> "Ghosts"), or **every word** of it appears
in ours. It is deliberately **not** `candidate.startsWith(query)` — that accepted "Dark Matter"
for a query of "Dark", and "Citadel: Honey Bunny" for "Citadel". If you're tempted to loosen
this for a stubborn unmatched show, don't — loosen the specific show's title instead.

Cached matches are only re-verified when they produced **no poster AND no seasons** — re-checking
all 335 good matches on every run risks false-rejecting shows that currently work. 4 shows are
legitimately unmatched (`Ink & Paint`, `Star Wars: Lando`, `Armor Wars`,
`Rangers of the New Republic`) — announced, never produced, no TMDB entry exists. Don't "fix"
these; `tmdb-map.json` already records why via `reason`/`rejected`.

## Undo

Mark/finish/start/edit push onto a per-session `undoStack` (not synced — this is for "I just
tapped wrong," not cross-device history) and show a 12s bottom bar. Undo restores the **whole**
prior override, because `epsWatched` is a lifetime counter carried over from her TV Time export
and can't be derived from season/episode — there's no delta between "S3E37" and "S1E5," so a
partial correction is impossible and a full-override restore is the only correct undo.

History entries are an array, not a keyed object, so they can't carry a tombstone the way
overrides do — a removed history entry goes into a parallel `historyRemoved` set (key
`<id>@<isoTimestamp>`), which the merge subtracts from the union. `pruneTombstones` ages these
out after 90 days.

## On hold, monthly pace, stale tabs (`tvlogic.js`)

`tvlogic.js` (DOM-free, `node tvlogic.test.mjs`) holds two display-time rules. Neither writes anything,
so the three-place merge and the hub are untouched.

- **On hold.** `dormant` in `shows.json` is the export's frozen per-show flag; in-app actions only ever
  write `dormant:false`. `liveShows()` therefore derives it for any show she has touched (live override
  or custom show) via `TvLogic.isOnHold`: `watching`, last watched more than `ONHOLD_DAYS` (45) ago, and
  not waiting on a new season or a dated upcoming episode. Untouched shows keep the export's flag. The
  hub does not read `dormant`.
- **Monthly pace.** `MONTHLY_PACE` is the export and ends 2026-07. Later months come from
  `progress.history` ('watched' entries, local time) via `TvLogic.paceFromHistory`: episodes only, hours
  are `null` (never invented). History is capped at `HISTORY_CAP` (2000) entries in the page and `worker/merge.mjs`,
  about three years at her pace (`docs/history-limit-plan.md`; `history-cap.test.mjs` keeps the two equal).
- **Stale open tab.** When the tab becomes visible, regains focus or is restored from the bfcache and the
  last refresh is an hour or more old, the page refetches the six static JSON files and runs the normal
  sync pull. It skips while a dialog is open, keeps her scroll position (`renderKeepingPosition`), and
  fails quietly offline (retry no more than every 5 minutes).
- **Resume / Drop.** Archived cards have Resume (a position-less one says Start watching); Drop lives in
  the edit dialog. Both use the normal override + history + undo path and only existing fields.
- **Phone layout.** At 600px and under, `#overview` (stat tiles + breakdown bar) is moved below the
  watch lists by `placeOverview()`, so Ready to watch is near the top.

## Safety rules for synced data

- **Synced values are drawn as HTML.** Text goes through `esc()`; `season`, `ep`, `epsWatched`, `cy` and
  `cm` go in as numbers, which `liveShows()` guarantees (`plainNumbers`) and the Worker also checks on the
  way in (`worker/clean.mjs`). A new synced field needs a rule there and `esc()` or a number check here.
- **A locked device never overwrites its own unsaved taps** (`hasUnsaved`), and keeps saying they are not
  backed up until it is unlocked, also after a reload.
- **When a device's storage is full, cached episode titles go before her progress** (`storeProgress`).
- Only the first two posters of the deck load straight away (`EAGER` in `tonight.js`). Bump `?v=` on
  `tonight.js` in `index.html` when it changes; `tonight.css` has its own, tied to `--look-css`.

## Deploy order matters when the merge shape changes

**Deploy the Worker before the page.** The old Worker code silently drops fields it doesn't
recognize — if the page starts sending a new field before the Worker knows about it, that
field is quietly lost on every sync until the Worker catches up.

## Verifying locally

- `fetch()` needs the page served over `http://`, not opened as `file://`.
- `ALLOWED_ORIGINS` locks the Worker to the two real addresses and saving needs Face ID, so a local
  server can render the page but can't sync. `scripts/safety.browser.mjs` serves this folder under the
  real addresses with a stub Worker instead. Never test by tapping on the live site: it is her data.
- The in-app browser sandbox used for verification can't reach `image.tmdb.org`; poster images
  hang and `computer{screenshot}` will time out waiting on them. Use `javascript_tool` against
  the live DOM instead — it's also better evidence than a screenshot for this kind of check.
- A **brand-new** `workers.dev` subdomain fails TLS (`alert 40`) until Cloudflare's edge cert
  propagates. Wait and retry; this has been wrongly blamed on local security software before.
- Windows blocks `npx` under default PowerShell execution policy — use `npx.cmd`.

## Tests

```
node tmdb.test.mjs        # repo root
node westley.test.mjs     # repo root (27)
node tvlogic.test.mjs     # repo root (30): the on-hold rule and the monthly-pace maths
node wrapped.test.mjs     # repo root (28)
node --test *.test.mjs    # all of the repo root at once
node scripts/safety.browser.mjs    # needs playwright; synced markup, the view-only copy, locked devices
node scripts/westley.browser.mjs   # needs playwright; see the file's header
node scripts/wrapped.browser.mjs   # needs playwright; every Wrapped card at 390/360/1280px
cd worker && npm test     # merge, clean, index, autolog and auth tests
```
No token or network needed for any of them. `.github/workflows/tests.yml` runs all of them, browser checks
included, on every pull request and every push to `main`. (Commits by the nightly tv-tracker-bot don't trigger it:
they only touch the JSON it refreshes.)

## Known state as of 2026-09-23

The 4 bugs noted previously (stale `NOW` module const feeding date math, `esc()` allocating a
DOM node per call across hundreds of shows every render, `pushSync()` unconditionally adopting
a server response even if a newer local edit landed mid-flight, missing poster `width`/`height`
causing layout shift) are confirmed fixed and live on `main`.

The episode browser (browse past episodes per show — titles, synopses — not just current
position) has shipped: commit 6df7909 added the browser itself, commit 2ccf798 added the
episode-title hover tooltip on the main show list. Both build on TMDB's `/tv/{id}/season/{n}`
via the `/tmdb-episodes` Worker route, called on demand rather than pre-fetched for all 339 shows.

## Jellyfin auto-log

When Steph (Jellyfin user `Steph.wilc`) finishes an episode in Jellyfin on Linux-beast, it marks
itself watched here. Two halves:

- `scripts/jellyfin-autolog.mjs` on Beast (systemd user timer every 15 min, installed by
  `scripts/install-autolog.sh` as a copy under `~/.local/lib/steph-tv-autolog/`). Finds played
  episodes, maps each to a tracker show by TMDB id (`tmdb-map.json`, or a custom show's
  `tmdb.tmdbId`), waits 15 minutes after the episode ends, and POSTs to the Worker. Remembers
  handled plays in `~/.local/state/steph-tv-autolog/seen.json`. `--dry-run` shows what it would send.
  Reads her progress through the Worker. If any download fails the run fails and remembers nothing, so
  the next one retries; `job-watch.sh` on Beast reports a last run that failed.
- Backups of `progress.json` are not in this repo: `~/steph-tv-tools/backup.sh` on Beast keeps one dated
  copy a day in `~/backups/steph-tv-tracker`, which the nightly backup takes to the USB drive and the VM.
- `POST /autolog` in the Worker (`worker/autolog.mjs`) decides, against the stored record: only
  shows she is watching, only forward, never if she changed the show after the episode ended, never
  an episode already in her history or one she undid. The override's `updatedAt` is the moment the
  episode ended, so any later tap of hers wins the merge. Rows carry `src:'jellyfin'`, and the merge
  (Worker and `wrapped.js`) drops such a row when she also tapped that episode: no duplicates.

Keys live only in chmod-600 files Jonny places: `~/.config/steph-tv-autolog/jellyfin.key` (a Jellyfin
API key) and `~/.config/steph-tv-autolog/autolog.key` (same value as the Worker secret `AUTOLOG_KEY`).
The page only adds a "from Jellyfin" note to those rows in What you've watched. The hub doesn't read
history, so nothing changes there.
